// TVLab：伴奏音轨（消原唱）
// 每首歌两个普通立体声 Opus：/stems/<songId>.inst.webm（伴奏，含和声）和 /stems/<songId>.voc.webm（主唱），
// 时间轴已对齐到原 YouTube 视频（视频时间 = 音轨时间），所以谱子不用改。有音轨的歌不加载 YouTube，只放封面 + 音轨。
// 有哪些歌有音轨见 /stems/index.json（{ "<songId>": { "v": 版本号 } }），没有的歌照旧播 YouTube 原声。
//
// 为什么是两个文件 + 两个 <audio>，而不是一个 4 声道文件 + WebAudio 拆声道：
// 2026-11-08 电视实测，Tizen 的播放器把 4 声道混成了立体声，主唱拆不出来（Mac Chrome 上没问题）。
// 现在只用 <audio> 自己的 volume，不经过 WebAudio，电视上最稳。

import { PITCH_BROKEN_KEY, PitchChannel, pitchUsable } from '~/modules/audio/pitch-shifter';
import { getEffectiveShift, subscribePitchShift } from '~/modules/audio/pitch-shift';
import { getAccompFactor, getVocalFactor, setMixMode, subscribeMix } from '~/modules/audio/mix';

export type StemMode = 'inst' | 'guide' | 'orig';

/** 三种模式下主唱的音量：伴奏 = 0（主唱那路直接不放），导唱 = 小声带一点，原唱 = 原样 */
const VOCAL_GAIN: Record<StemMode, number> = { inst: 0, guide: 0.3, orig: 1 };
export const STEM_MODE_LABEL: Record<StemMode, string> = { inst: '伴奏', guide: '导唱', orig: '原唱' };
const MODE_ORDER: StemMode[] = ['inst', 'guide', 'orig'];
const MODE_KEY = 'tvlab-stem-mode';

// ---------- 模式（全局，记在 localStorage，默认伴奏） ----------
let mode: StemMode = (() => {
  try {
    const v = localStorage.getItem(MODE_KEY);
    return v === 'guide' || v === 'orig' ? v : 'inst';
  } catch {
    return 'inst';
  }
})();
setMixMode(mode);
const modeListeners = new Set<(m: StemMode) => void>();
export const getStemMode = () => mode;
export const setStemMode = (m: StemMode) => {
  mode = m;
  setMixMode(m);
  try {
    localStorage.setItem(MODE_KEY, m);
  } catch {
    /* 隐私模式等写不进去就算了 */
  }
  modeListeners.forEach((l) => l(m));
};
export const cycleStemMode = () => setStemMode(MODE_ORDER[(MODE_ORDER.indexOf(mode) + 1) % MODE_ORDER.length]);
export const subscribeStemMode = (l: (m: StemMode) => void) => {
  modeListeners.add(l);
  return () => {
    modeListeners.delete(l);
  };
};

// ---------- 音轨索引 ----------
type StemIndex = Record<string, { v?: string | number }>;
export interface StemUrls {
  inst: string;
  voc: string;
}
let indexPromise: Promise<StemIndex> | null = null;
let indexCache: StemIndex | null = null;
export const loadStemIndex = () => {
  indexPromise ??= fetch('/stems/index.json', { cache: 'no-cache' })
    .then((r) => (r.ok ? r.json() : {}))
    .catch(() => ({}))
    .then((d: StemIndex) => (indexCache = d));
  return indexPromise;
};
/** 已加载时同步返回：对象 = 有音轨，null = 没有，undefined = 索引还没加载完 */
export const getStemUrlSync = (songId?: string): StemUrls | null | undefined => {
  if (!songId) return null;
  if (!indexCache) return undefined;
  const e = indexCache[songId];
  if (!e) return null;
  const base = `/stems/${encodeURIComponent(songId)}`;
  const q = e.v ? `?v=${e.v}` : '';
  return { inst: `${base}.inst.webm${q}`, voc: `${base}.voc.webm${q}` };
};

// ---------- 播放引擎 ----------
export class StemEngine {
  /** 伴奏：主时钟，播放状态也看它 */
  readonly audio: HTMLAudioElement;
  /** 主唱：跟着伴奏走，伴奏模式下暂停不放 */
  readonly vocal: HTMLAudioElement;
  private volume = 1;
  private rate = 1;
  /** 主唱从暂停起播的延迟补偿（秒），每次起播后按实测自动调整 */
  private lead = 0.05;
  private justStarted = false;
  private vocalPlayingAt = 0;
  private unsubMode: () => void;
  private syncTimer: ReturnType<typeof setInterval>;
  // ---- 升降调（变调不变速）。0 调时完全不碰 WebAudio，和原来一模一样；非 0 才把两个 <audio> 接进 SoundTouch ----
  private chans: PitchChannel[] | null = null;
  private pitchCtx: AudioContext | null = null;
  private unsubPitch: () => void;
  private unsubMix: () => void;
  private pitchSince = 0; // 开始变调的时间，看门狗用
  failed = false;
  onFail?: (why: string) => void;

  constructor(urls: StemUrls) {
    const make = (src: string) => {
      const a = new Audio();
      a.preload = 'auto';
      a.src = src;
      return a;
    };
    this.audio = make(urls.inst);
    this.vocal = make(urls.voc);
    this.applyVolumes();
    // 手机混音面板：伴奏音量 / 人声比例变了立刻重算两路 <audio>.volume
    this.unsubMix = subscribeMix(() => this.applyVolumes());
    this.unsubPitch = subscribePitchShift(() => this.applyPitch());
    this.applyPitch();
    // 切模式只调音量、按需起停主唱，不强制跳（导唱 → 原唱时主唱本来就在播）
    this.unsubMode = subscribeStemMode(() => {
      this.applyVolumes();
      this.followVocal(false);
    });
    this.vocal.addEventListener('playing', () => (this.vocalPlayingAt = performance.now()));
    this.audio.addEventListener('error', () => this.fail(`伴奏加载失败（${this.audio.error?.code ?? '?'}）`));
    // 主唱加载失败不致命：只是切不了原唱，伴奏照常
    this.vocal.addEventListener('error', () => console.warn('[stems] 主唱加载失败', this.vocal.error?.code));
    // 伴奏暂停 / 缓冲时主唱也停；伴奏开始播 / 跳转后主唱跟上
    this.audio.addEventListener('pause', () => this.vocal.pause());
    this.audio.addEventListener('waiting', () => this.vocal.pause());
    this.audio.addEventListener('playing', () => this.followVocal(true));
    this.audio.addEventListener('seeked', () => {
      this.chans?.[0].flush(); // 跳转后丢掉变调器里的旧数据
      this.followVocal(true);
    });
    this.vocal.addEventListener('seeked', () => this.chans?.[1].flush());
    // 每 250ms 看一眼两路是否对齐（主唱跟着伴奏：差一点微调速度，差 > 0.3 秒直接跳）
    this.syncTimer = setInterval(() => {
      this.followVocal(false);
      this.pitchWatchdog();
    }, 250);
    // 调试用：控制台里 window.__tvlabStem 看当前音轨状态
    (window as unknown as { __tvlabStem?: StemEngine }).__tvlabStem = this;
  }

  private fail(why: string) {
    if (this.failed) return;
    this.failed = true;
    console.warn('[stems]', why);
    this.onFail?.(why);
  }

  private applyVolumes() {
    // 混音面板（mix.ts）：伴奏音量乘在两路上，人声比例只乘主唱；this.volume 已含电视总音量（遥控器音量键）
    const acc = this.volume * getAccompFactor();
    this.audio.volume = acc;
    this.vocal.volume = Math.min(1, acc * VOCAL_GAIN[mode] * getVocalFactor());
  }

  /** 让主唱跟着伴奏：伴奏模式或伴奏没在播 → 主唱停；否则对齐时间并播放 */
  private followVocal(force: boolean) {
    const a = this.audio;
    const v = this.vocal;
    if (VOCAL_GAIN[mode] === 0 || a.paused || a.ended) {
      if (!v.paused) v.pause();
      return;
    }
    const d = v.currentTime - a.currentTime; // 正 = 主唱跑在前面
    let r = this.rate;
    if (force || v.paused || Math.abs(d) > 0.3) {
      // 刚开始放 / 差太多：直接跳到伴奏的时间，提前 lead 秒补上起播延迟
      if (v.paused) {
        this.justStarted = true;
        this.vocalPlayingAt = 0;
      }
      v.currentTime = a.currentTime + (v.paused ? this.lead : 0);
    } else {
      if (this.justStarted && this.vocalPlayingAt && performance.now() - this.vocalPlayingAt > 400) {
        // 主唱真正出声 0.4 秒后量一次：按实际差值修正下次的提前量（0–0.3 秒）
        this.justStarted = false;
        this.lead = Math.max(0, Math.min(0.3, this.lead - d));
      }
      // 差一点：微调速度慢慢追（听不出来，也不会有跳转的咔哒声）
      if (Math.abs(d) > 0.06) r = this.rate * (d > 0 ? 0.95 : 1.05);
      else if (Math.abs(d) > 0.025) r = this.rate * (d > 0 ? 0.98 : 1.02);
    }
    if (v.playbackRate !== r) v.playbackRate = r;
    if (v.paused) void v.play().catch(() => undefined);
  }

  /** 按当前有效调（getEffectiveShift）建 / 调 / 拆变调通道。立即生效 */
  private applyPitch() {
    const n = getEffectiveShift();
    if (n === 0 && !this.chans) return; // 默认路径：什么都不做
    if (!this.chans) {
      if (this.failed) return;
      if (!pitchUsable()) {
        console.warn('[stems] 这台设备不支持变调，忽略');
        return;
      }
      try {
        const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        this.pitchCtx = new Ctor();
        void this.pitchCtx.resume().catch(() => undefined);
        // createMediaElementSource 一旦调用，<audio> 的声音就只走 WebAudio 图（所以只在真要变调时才建）
        this.chans = [new PitchChannel(this.pitchCtx, this.audio), new PitchChannel(this.pitchCtx, this.vocal)];
      } catch (e) {
        this.fail(`变调初始化失败：${(e as Error)?.message ?? e}`);
        return;
      }
    }
    if (this.pitchCtx?.state === 'suspended') void this.pitchCtx.resume().catch(() => undefined);
    this.pitchSince = performance.now();
    for (const c of this.chans) c.setSemitones(n);
  }

  /** 变调带来的额外延迟（秒），游戏时钟要减掉它；暂停时不减 */
  get pitchLatency() {
    if (!this.chans || this.audio.paused) return 0;
    return this.chans[0].delaySec;
  }

  /** 看门狗：变调后音轨在播却连续 8 秒输入全零 = 这台设备上 MediaElementSource 出不了声 → 记下来，退回 YouTube，以后不再变调 */
  private pitchWatchdog() {
    const c = this.chans?.[0];
    if (!c || !c.isShifted || this.audio.paused || this.audio.volume === 0) {
      this.pitchSince = performance.now();
      return;
    }
    if (c.energy > 0) {
      this.pitchSince = Infinity; // 已确认有声音，不再检查
      return;
    }
    if (performance.now() - this.pitchSince > 8000) {
      try {
        localStorage.setItem(PITCH_BROKEN_KEY, '1');
      } catch {
        /* ignore */
      }
      this.fail('变调后没有声音，已停用变调');
    }
  }

  /** 0–1，已乘过总音量 */
  setVolume(v: number) {
    this.volume = Math.max(0, Math.min(1, v));
    this.applyVolumes();
  }

  setRate(r: number) {
    this.rate = r;
    this.audio.playbackRate = r;
    this.vocal.playbackRate = r;
  }

  async play(at: number) {
    if (this.failed) return;
    if (Math.abs(this.audio.currentTime - at) > 0.05) this.audio.currentTime = at;
    try {
      await this.audio.play();
    } catch (e) {
      // 自动播放被拦等：退回 YouTube 原声
      this.fail(`音轨无法播放：${(e as Error)?.name ?? e}`);
    }
  }

  pause() {
    this.audio.pause();
    this.vocal.pause();
  }

  seek(t: number) {
    this.audio.currentTime = t;
    this.chans?.[0].flush();
  }

  destroy() {
    this.unsubMode();
    this.unsubPitch();
    this.unsubMix();
    clearInterval(this.syncTimer);
    for (const a of [this.audio, this.vocal]) {
      a.pause();
      a.removeAttribute('src');
      a.load();
    }
    this.chans?.forEach((c) => c.destroy());
    void this.pitchCtx?.close().catch(() => undefined);
  }
}
