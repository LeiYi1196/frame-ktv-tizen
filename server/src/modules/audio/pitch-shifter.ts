// TVLab：变调不变速（SoundTouch，soundtouchjs 0.3.0，LGPL-2.1；ScriptProcessor 方案）。
// 为什么不用 AudioWorklet：Tizen 浏览器（旧 Chromium）不一定支持，ScriptProcessor 老版本也有，所以直接用它（主线程跑，块大小 2048）。
// 为什么不用 playbackRate：会变速。
//
// 延迟：ScriptProcessor 本身延迟一个块；SoundTouch 刚启动 / 跳转后要攒够一段输入才出声，这段时间我们输出静音（pad）。
// 变调后听到的声音比 <audio>.currentTime 晚 D = (pad + 块大小) / 采样率，游戏时钟要减去 D（见 PitchChannel.delaySec）。
// 跳转 / 清空后重新计 pad，所以不会越跳越晚。
import { SoundTouch } from 'soundtouchjs';

export const PITCH_BLOCK = 2048;
/** SoundTouch 算法本身的内部延迟（秒）：Mac Chrome 实测 ±1..6 半音，(pad + 块) 模型比实测少 28–45ms，取 35ms 补上（电视上要再实测） */
export const ALGO_DELAY_SEC = 0.035;

/** 纯计算部分（不依赖 WebAudio，node 里也能测） */
export class PitchProcessor {
  private st = new SoundTouch();
  private inter = new Float32Array(PITCH_BLOCK * 2);
  private outInter = new Float32Array(PITCH_BLOCK * 2);
  /** 起播 / 跳转后输出的静音帧数（用来算延迟） */
  padFrames = 0;
  /** 暖机完成后的稳态静音帧数（跨 clear 保留；还没测到时按一个块估计），延迟补偿用它，免得每次跳转后时钟抖一下 */
  steadyPad = PITCH_BLOCK;
  private warmed = false;

  constructor(sampleRate: number) {
    // sequence / seekWindow / overlap 传 0 = 自动（随变调幅度调整）
    this.st.stretch.setParameters(sampleRate, 0, 0, 0);
  }

  set semitones(n: number) {
    this.st.pitchSemitones = n;
  }

  clear() {
    this.st.clear();
    this.padFrames = 0;
    this.warmed = false;
  }

  /** 处理一个块：输入左右声道 → 输出左右声道（长度相同）。SoundTouch 还没攒够时输出静音。 */
  process(inL: Float32Array, inR: Float32Array, outL: Float32Array, outR: Float32Array) {
    const n = inL.length;
    if (this.inter.length < n * 2) {
      this.inter = new Float32Array(n * 2);
      this.outInter = new Float32Array(n * 2);
    }
    const inter = this.inter;
    for (let i = 0; i < n; i++) {
      inter[i * 2] = inL[i];
      inter[i * 2 + 1] = inR[i];
    }
    this.st.inputBuffer.putSamples(inter, 0, n);
    this.st.process();
    if (this.st.outputBuffer.frameCount >= n) {
      if (!this.warmed) {
        this.warmed = true;
        this.steadyPad = this.padFrames;
      }
      this.st.outputBuffer.receiveSamples(this.outInter, n);
      for (let i = 0; i < n; i++) {
        outL[i] = this.outInter[i * 2];
        outR[i] = this.outInter[i * 2 + 1];
      }
    } else {
      // 不够一块：整块静音，数据留着下次用（比输出半块 + 补零干净，没有爆音）
      outL.fill(0);
      outR.fill(0);
      this.padFrames += n;
    }
  }
}

/** 一个 <audio> 的变调通道：MediaElementSource →（变调 ScriptProcessor）→ 输出 */
export class PitchChannel {
  private src: MediaElementAudioSourceNode;
  private sp: ScriptProcessorNode | null = null;
  private proc: PitchProcessor;
  private shifted = false;
  /** 输入总能量（看门狗用：音轨在播却长期全零 = 这台设备上 MediaElementSource 没声音） */
  energy = 0;

  constructor(
    private ctx: AudioContext,
    el: HTMLAudioElement,
  ) {
    this.src = ctx.createMediaElementSource(el);
    this.proc = new PitchProcessor(ctx.sampleRate);
    this.src.connect(ctx.destination); // 0 调：直通
  }

  /** 设定半音数；0 = 绕过处理（不耗 CPU、没有延迟） */
  setSemitones(n: number) {
    if (n === 0) {
      if (this.shifted) {
        this.src.disconnect();
        this.sp?.disconnect();
        if (this.sp) this.sp.onaudioprocess = null;
        this.sp = null;
        this.src.connect(this.ctx.destination);
        this.shifted = false;
      }
      return;
    }
    this.proc.semitones = n;
    if (!this.shifted) {
      this.proc.clear();
      const sp = this.ctx.createScriptProcessor(PITCH_BLOCK, 2, 2);
      sp.onaudioprocess = (ev) => {
        const inb = ev.inputBuffer;
        const l = inb.getChannelData(0);
        const r = inb.numberOfChannels > 1 ? inb.getChannelData(1) : l;
        for (let i = 0; i < l.length; i += 64) this.energy += Math.abs(l[i]);
        this.proc.process(l, r, ev.outputBuffer.getChannelData(0), ev.outputBuffer.getChannelData(1));
      };
      this.src.disconnect();
      this.src.connect(sp);
      sp.connect(this.ctx.destination);
      this.sp = sp;
      this.shifted = true;
    }
  }

  /** 跳转后调用：丢掉 SoundTouch 里的旧数据 */
  flush() {
    if (this.shifted) this.proc.clear();
  }

  get isShifted() {
    return this.shifted;
  }

  /** 变调带来的额外延迟（秒）：听到的比 <audio>.currentTime 晚这么多。没变调 = 0 */
  get delaySec() {
    return this.shifted ? (Math.max(this.proc.steadyPad, this.proc.padFrames) + PITCH_BLOCK) / this.ctx.sampleRate + ALGO_DELAY_SEC : 0;
  }

  destroy() {
    try {
      this.sp?.disconnect();
      this.src.disconnect();
    } catch {
      /* 已经断开 */
    }
  }
}

/** 变调在这台设备上被判定不可用（看门狗写入）后，不再尝试 */
export const PITCH_BROKEN_KEY = 'tvlab-pitch-broken';

/** 这台设备能不能做 ScriptProcessor 变调（没有 WebAudio / 没有 ScriptProcessor / 之前被看门狗判过不可用 → 不能） */
export const pitchUsable = () => {
  try {
    if (localStorage.getItem(PITCH_BROKEN_KEY) === '1') return false;
  } catch {
    /* ignore */
  }
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  return !!Ctor && typeof Ctor.prototype.createScriptProcessor === 'function';
};
