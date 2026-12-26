// TVLab（2026-11-10）：人声「直传」通道 —— 绕开电视浏览器的 WebRTC 抖动缓冲
//
// 背景：真机实测网络很好（往返 6ms、抖动 3ms），但电视（Tizen 9 / Chromium 120）的 WebRTC 音频
// 抖动缓冲自己涨到 450ms 以上，而且这个内核不支持 jitterBufferTarget，调不下来。
// 做法：同一条 RTCPeerConnection 上再开一条数据通道（不排序、不重传），手机用 AudioWorklet 采集
// 原始 PCM（16 位单声道，约 9ms 一包）直接发；电视用 AudioWorklet 自己做一个几十毫秒的小缓冲播放。
// 任何一步不支持 / 握手不上，手机自动退回原来的 WebRTC 音轨方式。
//
// 数据通道上的消息：
//   手机 → 电视：字符串 'hello'（每 300ms 一次，直到收到 'ok'）
//   电视 → 手机：字符串 'ok'（电视的播放节点已就绪）
//   手机 → 电视：二进制帧 = 8 字节头（uint32 序号、uint32 采样率，小端）+ int16 采样

import { DEPLOSIVE_SRC } from '~/modules/voice/deplosive';

export const PCM_CHANNEL_LABEL = 'tvlab-pcm';
/** 手机等电视回 'ok' 的最长时间，超过就退回 WebRTC 音轨 */
export const PCM_HANDSHAKE_TIMEOUT_MS = 3000;
/** 每包采样数：3 个渲染块（128×3），44.1kHz 下约 8.7ms，加头 776 字节，一个网络包装得下 */
const FRAME_SAMPLES = 384;

// ---- 手机端采集（跑在音频线程）：攒够一包就把带头的 ArrayBuffer 交给主线程发送 ----
const CAPTURE_WORKLET = `${DEPLOSIVE_SRC}
class TvlabPcmCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.n = ${FRAME_SAMPLES};
    this.seq = 0;
    this.fill = 0;
    this.clean = new TvlabDeplosive(sampleRate); // 去喷麦（deplosive.ts）
    this.out = null;                  // 直通 Worker 的端口（中转直传）；没有就发给主线程
    this.port.onmessage = (e) => {
      if (e.data && e.data.port) { this.out = e.data.port; this.port.postMessage({ ported: true }); }
    };
    this.newFrame();
  }
  newFrame() {
    this.buf = new ArrayBuffer(8 + this.n * 2);
    this.view = new DataView(this.buf);
    this.fill = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      let s = this.clean.step(ch[i]);
      s = s > 1 ? 1 : s < -1 ? -1 : s;
      this.view.setInt16(8 + this.fill * 2, s * 32767, true);
      if (++this.fill === this.n) {
        this.view.setUint32(0, this.seq++, true);
        this.view.setUint32(4, sampleRate, true);
        (this.out || this.port).postMessage(this.buf, [this.buf]);
        this.newFrame();
      }
    }
    return true;
  }
}
registerProcessor('tvlab-pcm-capture', TvlabPcmCapture);
`;

// ---- 电视端播放（跑在音频线程）：环形缓冲 + 自适应目标水位 + 微调速度追水位 ----
// 目标水位从 40ms 起：每次卡顿断流（250ms 内又续上的欠载）+10ms（上限 150ms），连续 10 秒不欠载 −5ms（下限 30ms）。
// 水位偏离目标时用 ±0.5% 的速度慢慢追（也顺带抵消手机和电视的时钟漂移），积压太多直接跳到目标。
const PLAYER_WORKLET = `
class TvlabPcmPlayer extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = 1 << 17;              // 环形缓冲（约 2.7 秒，够用）
    this.ring = new Float32Array(this.size);
    this.w = 0;                       // 已写入的采样总数
    this.r = 0;                       // 读位置（带小数，线性插值重采样）
    this.rate = 44100;                // 手机的采样率（从包头读）
    this.lastSeq = -1;
    this.target = 0.04;               // 目标水位（秒）
    this.playing = false;
    this.playedFor = 0;               // 本次连续播放了多久（秒）
    this.cleanFor = 0;                // 多久没欠载了（秒）
    this.idle = 0;                    // 多久没收到包了（秒）
    this.gapFor = 0;                  // 本次断流持续了多久（秒）
    this.pendingBump = false;         // 断流前是否已经播了一阵（是才可能算卡顿）
    this.underruns = 0;
    this.lost = 0;
    this.lastPush = -1;               // 上一个包到达的时刻（墙上时钟，毫秒）
    this.maxGap = 0;                  // 本统计周期内相邻两包到达的最大间隔（毫秒）
    this.lastRender = -1;             // 上一次被叫去出声的时刻（墙上时钟，毫秒）
    this.maxRender = 0;               // 本统计周期内两次出声之间的最大间隔（毫秒）= 电视一次渲染多大一块
    this.levelSum = 0;
    this.levelN = 0;
    this.sinceReport = 0;
    this.port.onmessage = (e) => {
      const d = e.data;
      // 中转直传：主线程递进来一个端口，另一头在 Worker 里，声音包从那边直接进来，不经过主线程
      if (d && d.port) { d.port.onmessage = (ev) => this.push(ev.data); this.port.postMessage({ ported: true }); }
      else this.push(d);
    };
  }
  push(buf) {
    if (!(buf instanceof ArrayBuffer) || buf.byteLength < 10) return;
    const view = new DataView(buf);
    const seq = view.getUint32(0, true);
    const rate = view.getUint32(4, true);
    if (rate < 8000 || rate > 96000) return;
    // 停了一阵又来包 = 歌手重新开唱，手机那边序号从 0 重新数，这里也重新认
    if (this.idle > 0.2) this.lastSeq = -1;
    this.idle = 0;
    // 用墙上时钟量：音频时钟是一块一块跳的（电视一次渲染几十毫秒），拿它量间隔会把渲染块大小算进去
    const now = Date.now();
    if (this.lastPush >= 0 && now - this.lastPush < 500) this.maxGap = Math.max(this.maxGap, now - this.lastPush);
    this.lastPush = now;
    if (this.lastSeq >= 0) {
      const gap = seq - this.lastSeq;
      if (gap <= 0 && gap > -1000) return;        // 迟到 / 重复的包，丢掉
      if (gap > 1 && gap < 1000) this.lost += gap - 1;
    }
    this.lastSeq = seq;
    if (rate !== this.rate) { this.rate = rate; this.r = this.w; this.playing = false; }
    const n = (buf.byteLength - 8) >> 1;
    const mask = this.size - 1;
    for (let i = 0; i < n; i++) this.ring[(this.w + i) & mask] = view.getInt16(8 + i * 2, true) / 32768;
    this.w += n;
  }
  process(_inputs, outputs) {
    const out = outputs[0][0];
    const len = out.length;
    const dt = len / sampleRate;
    const mask = this.size - 1;
    let avail = this.w - this.r;
    const wall = Date.now();
    if (this.lastRender >= 0) this.maxRender = Math.max(this.maxRender, wall - this.lastRender);
    this.lastRender = wall;
    this.idle += dt;
    let targetS = this.target * this.rate;
    this.sinceReport += dt;
    if (this.sinceReport >= 1) {
      this.port.postMessage({
        level: this.levelN ? Math.round((this.levelSum / this.levelN / this.rate) * 1000) : 0,
        target: Math.round(this.target * 1000),
        underruns: this.underruns,
        lost: this.lost,
        gap: Math.round(this.maxGap),
        render: Math.round(this.maxRender),
      });
      this.maxGap = 0;
      this.maxRender = 0;
      this.sinceReport = 0; this.levelSum = 0; this.levelN = 0;
    }
    if (!this.playing) {
      this.gapFor += dt;
      if (avail < targetS) return true;                       // 还没攒够，输出静音
      // 很快又续上了 = 网络抖动 / 电视卡顿造成的断流 → 把水位抬高一点；
      // 隔了很久才续上 = 歌手停唱，不算（否则每唱一段水位就涨一截）
      if (this.pendingBump && this.gapFor < 0.25) {
        this.underruns++;
        this.target = Math.min(0.15, this.target + 0.01);
        this.cleanFor = 0;
        targetS = this.target * this.rate;
      }
      this.pendingBump = false;
      if (avail > targetS + 0.02 * this.rate) this.r = this.w - targetS; // 攒多了，从目标水位开始放
      this.playing = true; this.playedFor = 0;
      avail = this.w - this.r;
    }
    // 积压太多（比如电视主线程卡了一下，一次涌进来一堆）：直接跳到目标水位
    if (avail > targetS + 0.08 * this.rate) { this.r = this.w - targetS; avail = targetS; }
    let speed = 1;
    if (avail > targetS * 1.3) speed = 1.005; else if (avail < targetS * 0.7) speed = 0.995;
    const step = (this.rate / sampleRate) * speed;
    if (avail < step * len + 2) {
      // 欠载：断流了。是不是卡顿造成的，等续上的时候再判断（见上）
      this.playing = false;
      this.pendingBump = this.playedFor > 0.3;
      this.gapFor = 0;
      this.r = this.w;
      return true;
    }
    let r = this.r;
    for (let i = 0; i < len; i++) {
      const i0 = Math.floor(r);
      const f = r - i0;
      const a = this.ring[i0 & mask];
      out[i] = a + (this.ring[(i0 + 1) & mask] - a) * f;
      r += step;
    }
    this.r = r;
    this.playedFor += dt;
    this.cleanFor += dt;
    if (this.cleanFor > 10) { this.cleanFor = 0; this.target = Math.max(0.03, this.target - 0.005); }
    this.levelSum += avail; this.levelN++;
    return true;
  }
}
registerProcessor('tvlab-pcm-player', TvlabPcmPlayer);
`;

export interface PcmPlayerStats {
  /** 最近 1 秒平均缓冲（毫秒） */
  level: number;
  /** 当前目标水位（毫秒） */
  target: number;
  underruns: number;
  lost: number;
  /** 最近 1 秒内相邻两包到达播放节点的最大间隔（毫秒，墙上时钟）；正常应接近 9ms，经常几十上百说明包是成团到的 */
  gap?: number;
  /** 最近 1 秒内电视两次渲染之间的最大间隔（毫秒）：电视一次要一大块声音时，缓冲至少得有这么多 */
  render?: number;
}

const loaded = new WeakMap<BaseAudioContext, Map<string, Promise<void>>>();
/** 每个 AudioContext 只加载一次（用 Blob 地址，不用改打包配置）；不支持 AudioWorklet 时 reject */
export const loadWorklet = (ctx: BaseAudioContext, name: string, code: string): Promise<void> => {
  if (!ctx.audioWorklet || typeof AudioWorkletNode === 'undefined') return Promise.reject(new Error('无 AudioWorklet'));
  let byName = loaded.get(ctx);
  if (!byName) loaded.set(ctx, (byName = new Map()));
  let promise = byName.get(name);
  if (!promise) {
    const url = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
    promise = ctx.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url));
    byName.set(name, promise);
  }
  return promise;
};

/** 电视端：建一个播放节点（调用方负责 connect 到增益 / 总线）。push 喂数据通道收到的二进制帧 */
export const createPcmPlayer = async (ctx: AudioContext, onStats: (stats: PcmPlayerStats) => void) => {
  await loadWorklet(ctx, 'player', PLAYER_WORKLET);
  const node = new AudioWorkletNode(ctx, 'tvlab-pcm-player', {
    numberOfInputs: 0,
    numberOfOutputs: 1,
    outputChannelCount: [1],
  });
  let onPorted: (() => void) | null = null;
  node.port.onmessage = (e) => {
    if (e.data?.ported) onPorted?.();
    else onStats(e.data as PcmPlayerStats);
  };
  return {
    node,
    push: (frame: ArrayBuffer) => node.port.postMessage(frame, [frame]),
    /**
     * 中转直传：把一个 MessagePort 递给播放节点（另一头交给 Worker）。
     * 节点确认收到返回 true；浏览器不支持往音频线程递端口（或超时）返回 false，调用方改回主线程转交。
     */
    attachPort: (port: MessagePort) =>
      new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => {
          onPorted = null;
          resolve(false);
        }, 800);
        onPorted = () => {
          clearTimeout(timer);
          onPorted = null;
          resolve(true);
        };
        try {
          node.port.postMessage({ port }, [port]);
        } catch {
          clearTimeout(timer);
          onPorted = null;
          resolve(false);
        }
      }),
  };
};
export type PcmPlayer = Awaited<ReturnType<typeof createPcmPlayer>>;

/**
 * 手机端：从麦克风流采集 PCM，每攒够一包调一次 onFrame。返回停止函数。
 * direct（中转直传）：通到 Worker 的 MessagePort，采集节点接受后包直接从音频线程发给 Worker，不再调 onFrame；
 * 节点不接受（浏览器不支持）时照旧走 onFrame，由调用方转交。onDirect 在节点确认接受时调一次（只用于显示）。
 */
export const startPcmCapture = async (
  ctx: AudioContext,
  stream: MediaStream,
  onFrame: (frame: ArrayBuffer) => void,
  direct?: MessagePort,
  onDirect?: () => void,
) => {
  await loadWorklet(ctx, 'capture', CAPTURE_WORKLET);
  const source = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, 'tvlab-pcm-capture', {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    channelCount: 1,
    channelCountMode: 'explicit',
  });
  node.port.onmessage = (e) => {
    if (e.data instanceof ArrayBuffer) onFrame(e.data);
    else if (e.data?.ported) onDirect?.();
  };
  if (direct) {
    try {
      node.port.postMessage({ port: direct }, [direct]);
    } catch {
      /* 递不进去就留在主线程转交 */
    }
  }
  // 节点要接到输出上才会被音频线程拉动；过一个 0 增益，手机不出声
  const mute = ctx.createGain();
  mute.gain.value = 0;
  source.connect(node).connect(mute).connect(ctx.destination);
  return () => {
    try {
      node.port.onmessage = null;
      source.disconnect();
      node.disconnect();
      mute.disconnect();
    } catch {
      /* AudioContext 已关闭时忽略 */
    }
  };
};
