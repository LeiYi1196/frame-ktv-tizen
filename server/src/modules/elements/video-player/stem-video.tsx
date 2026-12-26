// TVLab：有伴奏音轨的歌不加载 YouTube——只放封面（缩略图模糊背景）+ 自己的音轨（伴奏 + 主唱两个文件），歌词和打分照常。
// 用户 2026-11-08：「视频其实不重要，放一张封面就可以了，只要有歌词和打分器就行」。
// 好处：不受 YouTube 嵌入限制 / 广告 / 缓冲影响，没有音画对时问题，电视省下 YouTube 播放器的内存。
// 游戏时钟 = 音轨时间（音轨已对齐到原视频时间轴，所以谱子、videoGap 都不用改）。
// 没有音轨、或音轨加载 / 播放失败 → 退回原来的 YouTube 播放器。
import { ComponentProps, ForwardedRef, ReactNode, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';

import { subscribeToMasterGain } from '~/modules/audio/master-volume';
import { setMixStems } from '~/modules/audio/mix';
import { attachPitchSong, detachPitchSong, formatShift, getPitchShift, stepPitchShift, subscribePitchShift, usePitchShift } from '~/modules/audio/pitch-shift';
import {
  cycleStemMode,
  getStemUrlSync,
  loadStemIndex,
  STEM_MODE_LABEL,
  StemEngine,
  StemMode,
  StemUrls,
  subscribeStemMode,
} from '~/modules/audio/stems';
import { VideoState } from '~/modules/elements/video-player/video-state';

import YoutubeVideoPlayer, { VideoPlayerRef } from './youtube';

const DEFAULT_VOLUME = 0.5; // 和 usePlayerVolume 一致：歌曲默认音量 0.5 ≈ 音轨原始响度

type Props = ComponentProps<typeof YoutubeVideoPlayer> & { songId?: string; backdrop?: ReactNode; ref?: ForwardedRef<VideoPlayerRef> };

/** 对象 = 有音轨，null = 没有，undefined = 索引还在加载 */
function useStemUrl(songId?: string) {
  const [url, setUrl] = useState(() => getStemUrlSync(songId));
  useEffect(() => {
    let alive = true;
    // 地址没变就不换对象，免得播放器被重建
    loadStemIndex().then(() => alive && setUrl((old) => {
      const n = getStemUrlSync(songId);
      return old && n && old.inst === n.inst && old.voc === n.voc ? old : n;
    }));
    return () => {
      alive = false;
    };
  }, [songId]);
  return url;
}

export default function StemVideoPlayer({ songId, backdrop, ...props }: Props) {
  const url = useStemUrl(songId);
  const [failed, setFailed] = useState(false);
  // 音轨失败时，如果游戏已经要求开始播放，YouTube 一就绪就接着播
  const wantPlay = useRef(false);
  const fallback = useRef<VideoPlayerRef | null>(null);

  if (url === undefined) {
    // 索引还没到（一般几十毫秒）：先什么都不放，免得 YouTube 先出原声
    return null;
  }
  if (!url || failed) {
    return (
      <YoutubeVideoPlayer
        {...props}
        ref={(r) => {
          fallback.current = r;
          if (typeof props.ref === 'function') props.ref(r);
          else if (props.ref) props.ref.current = r;
        }}
        onReady={() => {
          props.onReady?.();
          if (wantPlay.current) fallback.current?.playVideo();
        }}
      />
    );
  }
  return <StemAudioPlayer {...props} backdrop={backdrop} songId={songId} urls={url} onFail={() => setFailed(true)} wantPlay={wantPlay} />;
}

type AudioProps = Omit<Props, 'songId'> & {
  songId?: string;
  urls: StemUrls;
  onFail: () => void;
  wantPlay: React.RefObject<boolean>;
};

function StemAudioPlayer({ songId, backdrop, urls, onFail, wantPlay, video, autoplay, startAt, volume, width, height, onStateChange, onReady, ref }: AudioProps) {
  const engineRef = useRef<StemEngine | null>(null);
  const [status, setStatus] = useState(VideoState.UNSTARTED);
  const statusRef = useRef(status);
  statusRef.current = status;
  const [requested, setRequested] = useState<number>(volume ?? DEFAULT_VOLUME);
  useEffect(() => setRequested(volume ?? DEFAULT_VOLUME), [volume]);

  // 建 / 拆音轨引擎，把 <audio> 事件翻译成播放器状态
  useEffect(() => {
    // 先登记「这首歌能变调」并读出上次的调，再建引擎（引擎建好就按这个调接 SoundTouch）
    attachPitchSong(songId);
    setMixStems(true);
    const e = new StemEngine(urls);
    engineRef.current = e;
    const a = e.audio;
    const on = (ev: string, s: VideoState) => {
      const h = () => setStatus(s);
      a.addEventListener(ev, h);
      return () => a.removeEventListener(ev, h);
    };
    const offs = [
      on('playing', VideoState.PLAYING),
      on('pause', VideoState.PAUSED),
      on('waiting', VideoState.BUFFERING),
      on('ended', VideoState.ENDED),
    ];
    e.onFail = onFail;
    const onMeta = () => {
      if (startAt) a.currentTime = startAt;
      setStatus((s) => (s === VideoState.UNSTARTED ? VideoState.CUED : s));
      onReady?.();
      if (autoplay) void e.play(a.currentTime);
    };
    a.addEventListener('loadedmetadata', onMeta, { once: true });
    return () => {
      offs.forEach((f) => f());
      a.removeEventListener('loadedmetadata', onMeta);
      e.destroy();
      detachPitchSong();
      setMixStems(false);
      if (engineRef.current === e) engineRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只随音轨地址重建
  }, [urls.inst, urls.voc]);

  useEffect(() => {
    onStateChange?.(status);
  }, [status, onStateChange]);

  // 音量 = 歌曲音量 × 2 × 总音量（歌曲默认 0.5 → 原始响度）
  useEffect(() => subscribeToMasterGain((g) => engineRef.current?.setVolume(Math.min(1, requested * 2) * g)), [requested]);

  // 切换提示（屏幕上方显示 1.5 秒）
  const [toast, setToast] = useState<string | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = subscribeStemMode((m: StemMode) => {
      setToast(STEM_MODE_LABEL[m]);
      clearTimeout(timer);
      timer = setTimeout(() => setToast(null), 1500);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, []);

  // 遥控器绿键（404）/ 黄键（405）/ 键盘 v：伴奏 → 导唱 → 原唱 循环
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.keyCode === 404 || e.keyCode === 405 || e.key === 'v') {
        e.preventDefault();
        cycleStemMode();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // 遥控器红键（403）降调、蓝键（406）升调；键盘 [ ] 或 - =。每按一次 ±1 个半音，立即生效
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const down = e.keyCode === 403 || e.key === '[' || e.key === '-';
      const up = e.keyCode === 406 || e.key === ']' || e.key === '=';
      if (!down && !up) return;
      e.preventDefault();
      stepPitchShift(up ? 1 : -1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // 调变了 → 提示一下（1.5 秒）；角落常驻显示当前调（非 0 时）
  const pitch = usePitchShift();
  const [pitchToast, setPitchToast] = useState<string | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last = getPitchShift();
    const off = subscribePitchShift(() => {
      const v = getPitchShift();
      if (v === last) return;
      last = v;
      setPitchToast(`调：${formatShift(v)}`);
      clearTimeout(timer);
      timer = setTimeout(() => setPitchToast(null), 1500);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, []);

  const api = useMemo<VideoPlayerRef>(
    () => ({
      getStatus: () => statusRef.current,
      seekTo: (t) => engineRef.current?.seek(t),
      setPlaybackSpeed: (s) => engineRef.current?.setRate(s),
      setVolume: (v) => setRequested(v / 100),
      // 变调有固定处理延迟：听到的比 currentTime 晚 pitchLatency 秒，游戏时钟（歌词 / 打分）要跟着听到的走
      getCurrentTime: () => Promise.resolve(Math.max(0, (engineRef.current?.audio.currentTime ?? 0) - (engineRef.current?.pitchLatency ?? 0))),
      loadVideoById: () => undefined,
      setSize: () => undefined,
      playVideo: () => {
        wantPlay.current = true;
        const e = engineRef.current;
        if (e) void e.play(e.audio.currentTime);
      },
      pauseVideo: () => {
        wantPlay.current = false;
        engineRef.current?.pause();
      },
      getDuration: () => Promise.resolve(engineRef.current?.audio.duration || 0),
    }),
    [wantPlay],
  );
  useImperativeHandle(ref, () => api, [api]);

  return (
    <div data-test="stem-player" className="relative overflow-hidden bg-black" style={{ width, height }}>
      {/* 封面：原视频缩略图（mqdefault 是 16:9、没有黑边）放大模糊 + 压暗，当背景 */}
      {backdrop ?? (
        <>
          <div
            className="absolute inset-[-5%] scale-110 bg-cover bg-center blur-[24px]"
            style={{ backgroundImage: `url('https://i3.ytimg.com/vi/${video}/mqdefault.jpg')` }}
          />
          <div className="absolute inset-0 bg-gradient-to-b from-black/40 via-black/30 to-black/70" />
        </>
      )}
      {/* 新播放页（传了 backdrop）自己在歌名旁显示调，不再叠这个角标 */}
      {!backdrop && pitch.shift !== 0 && (
        <div
          data-test="pitch-badge"
          className="pointer-events-none absolute right-[2vw] bottom-[3vh] z-40 rounded-full bg-black/50 px-[1.4vw] py-[0.6vh] text-[1.6vw] font-semibold text-white backdrop-blur">
          调 {formatShift(pitch.shift)}
        </div>
      )}
      {pitchToast && (
        <div
          data-test="pitch-toast"
          className="pointer-events-none absolute top-[14vh] left-1/2 z-50 -translate-x-1/2 rounded-full bg-black/60 px-[2vw] py-[1vh] text-[2.2vw] font-semibold text-white backdrop-blur">
          {pitchToast}
        </div>
      )}
      {toast && (
        <div
          data-test="stem-mode-toast"
          className="pointer-events-none absolute top-[6vh] left-1/2 z-50 -translate-x-1/2 rounded-full bg-black/60 px-[2vw] py-[1vh] text-[2.2vw] font-semibold text-white backdrop-blur">
          {toast}
        </div>
      )}
    </div>
  );
}
