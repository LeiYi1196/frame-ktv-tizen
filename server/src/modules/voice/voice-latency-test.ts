// TVLab（2026-11-13）：拍手测延迟 —— 量「嘴里出声 → 电视喇叭出声」的真实端到端延迟
//
// 电视那行「延迟检测」只看得到中间几段（缓冲、浏览器输出），手机采集和电视音频后级有多少没有读数。
// 办法：手机举到电视喇叭前拍一下手。手机麦克风先录到拍手本身，过一会儿又录到电视放出来的那一下，
// 两次都走同一路麦克风，所以间隔就是整条链路的延迟（含手机采集、网络、电视缓冲、电视喇叭），不用对表。
// 只在手机上算，不改电视；要在唱歌 / 暂停页（手机麦克风开着、人声回放连着）时才能测。
import { loadWorklet } from '~/modules/voice/voice-pcm';

/** 每个点 = 64 个采样里的最大幅度（44.1kHz 下约 1.45ms 一个点），每 32 个点发一次 */
const SUB = 64;
const ENV_WORKLET = `
class TvlabEnv extends AudioWorkletProcessor {
  constructor() { super(); this.batch = new Float32Array(32); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let o = 0; o + ${SUB} <= ch.length; o += ${SUB}) {
      let peak = 0;
      for (let i = 0; i < ${SUB}; i++) { const v = Math.abs(ch[o + i]); if (v > peak) peak = v; }
      this.batch[this.n++] = peak;
      if (this.n === this.batch.length) { this.port.postMessage(this.batch.slice(0)); this.n = 0; }
    }
    return true;
  }
}
registerProcessor('tvlab-env', TvlabEnv);
`;

/** 检测细节（只用于上报日志，方便事后核对）：各个幅度是满幅 = 1；candidates = 找到的各次突起 [毫秒, 突起倍数] */
export interface EchoDetail {
  clapPeak: number;
  echoPeak: number;
  floor: number;
  ratio: number;
  candidates: Array<[number, number]>;
}

export type EchoResult =
  | { ok: true; ms: number; detail?: EchoDetail }
  /** no-clap = 没录到够响的拍手；no-echo = 录到拍手但没找到电视放出的那一下；wait = 拍手后的数据还不够长 */
  | { ok: false; reason: 'no-clap' | 'no-echo' | 'wait' };

/** 拍手至少要这么响（满幅 = 1）；手机就在手边，正常拍手远超这个值 */
const CLAP_MIN = 0.15;
/** 回声只在拍手后这段时间里找（毫秒） */
const ECHO_FROM_MS = 60;
const ECHO_TO_MS = 1200;

/**
 * 从幅度包络里找「拍手」和「电视放出的拍手」，返回两者间隔。
 * 拍手 = 第一个接近全局最大值的突起；回声 = 之后窗口里「比前 30ms 突然高出一截」的点里属于第一遍的那个
 * （拍手自己的余响是一路衰减的，不会突然变高；电视放出来的那一下会）。
 * 为什么取最早的而不是最明显的（2026-11-13 真机教训）：电视放出的那一下又会被手机录到、再放一遍，
 * 每隔一个延迟重复一次。第二遍落在更安静的背景上，「突起倍数」反而可能比第一遍大，
 * 取最明显的就会量成两倍延迟（真机同一状态下量出 594 / 350 / 315ms，566 / 594 很可能是 2 × 约 290ms，待上报的包络核实）。
 * 所以先找出所有突起，如果最明显那个的 1/2、1/3、1/4 处也有突起，就取那个最早的。
 * 两次都取「升到各自峰值一半」的时刻，同样的规则，偏差互相抵消。
 */
export const analyzeEcho = (env: Float32Array, dtMs: number, final = true): EchoResult => {
  const n = env.length;
  const pts = (ms: number) => Math.max(1, Math.round(ms / dtMs));
  let top = 0;
  for (let i = 0; i < n; i++) if (env[i] > top) top = env[i];
  if (top < CLAP_MIN) return { ok: false, reason: 'no-clap' };

  // 升到峰值一半的时刻：从 from 起第一个 ≥ 0.5×峰值的点（峰值在 [peakFrom, peakFrom+20ms] 里取）
  const onset = (from: number, peakFrom: number) => {
    let peak = 0;
    for (let i = peakFrom; i < Math.min(n, peakFrom + pts(20)); i++) if (env[i] > peak) peak = env[i];
    for (let i = Math.max(0, from); i < n; i++) if (env[i] >= 0.5 * peak) return { at: i, peak };
    return { at: peakFrom, peak };
  };

  let first = 0;
  while (env[first] < 0.5 * top) first++;
  const clap = onset(first - pts(30), first);
  if (n - clap.at < pts(ECHO_TO_MS + 100) && !final) return { ok: false, reason: 'wait' };

  // 底噪：拍手前那段的中位数（拍手前不够长就用整段的 20% 分位）
  const before = Array.from(env.subarray(0, Math.max(0, clap.at - pts(40)))).sort((a, b) => a - b);
  const all = before.length >= pts(100) ? before : Array.from(env).sort((a, b) => a - b);
  const floor = (before.length >= pts(100) ? all[all.length >> 1] : all[Math.floor(all.length * 0.2)]) + 0.002;

  const from = clap.at + pts(ECHO_FROM_MS);
  const to = Math.min(n - 3, clap.at + pts(ECHO_TO_MS));
  const baseLen = pts(24);
  const baseGap = pts(6);
  let bestRatio = 0;
  let bestAt = -1;
  const ratios = new Float32Array(Math.max(0, to));
  for (let i = from; i < to; i++) {
    const now = Math.max(env[i], env[i + 1], env[i + 2]);
    let sum = 0;
    for (let j = i - baseGap - baseLen; j < i - baseGap; j++) sum += env[j];
    const ratio = now >= 4 * floor ? now / (sum / baseLen + floor) : 0; // 比底噪高不了多少的不算
    ratios[i] = ratio;
    if (ratio > bestRatio) {
      bestRatio = ratio;
      bestAt = i;
    }
  }
  if (bestAt < 0 || bestRatio < 3) return { ok: false, reason: 'no-echo' };
  // 把各次突起找出来（突起倍数 ≥ 3；每次取峰值，相隔 60ms 以上才算新的一次），各自量出离拍手多少毫秒
  const hits: Array<{ ms: number; ratio: number; peak: number }> = [];
  for (let i = from; i < to && hits.length < 8; i++) {
    if (ratios[i] < 3) continue;
    let top = i;
    const end = Math.min(to, i + pts(60));
    for (let j = i; j < end; j++) if (ratios[j] > ratios[top]) top = j;
    const o = onset(i - pts(25), i);
    hits.push({ ms: (o.at - clap.at) * dtMs, ratio: ratios[top], peak: o.peak });
    i = end;
  }
  // 最明显的那一次，以及它前面有没有「它的 1/2、1/3、1/4 处」的突起：有就说明最明显的是第 2、3、4 遍，取最早那一遍
  let best = hits[0];
  hits.forEach((h) => h.ratio > best.ratio && (best = h));
  let echo = best;
  for (const h of hits) {
    if (h === best) break;
    const k = Math.round(best.ms / h.ms);
    if (k >= 2 && k <= 4 && Math.abs(best.ms - k * h.ms) <= 0.06 * best.ms + 8) {
      echo = h;
      break;
    }
  }
  // 和拍手一样响的多半是又拍了一下，不算
  if (echo.peak > 0.8 * clap.peak) return { ok: false, reason: 'no-echo' };
  const candidates = hits.map((h): [number, number] => [Math.round(h.ms), Math.round(h.ratio * 10) / 10]);
  const round = (v: number) => Math.round(v * 1000) / 1000;
  return {
    ok: true,
    ms: Math.round(echo.ms),
    detail: { clapPeak: round(clap.peak), echoPeak: round(echo.peak), floor: round(floor), ratio: Math.round(echo.ratio * 10) / 10, candidates },
  };
};

/**
 * 开始听：最长 timeoutMs；录到拍手并且之后的数据够长就提前结束。
 * ctx / stream 用打分那一套（SimplifiedMic），不另开麦克风。
 */
export const measureEcho = async (
  ctx: AudioContext,
  stream: MediaStream,
  timeoutMs = 8000,
  onEnvelope?: (env: Float32Array, dtMs: number) => void,
): Promise<EchoResult> => {
  await loadWorklet(ctx, 'env', ENV_WORKLET);
  const source = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, 'tvlab-env', {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    channelCount: 1,
    channelCountMode: 'explicit',
  });
  // 节点要接到输出上才会被拉动；过一个 0 增益，手机不出声
  const mute = ctx.createGain();
  mute.gain.value = 0;
  source.connect(node).connect(mute).connect(ctx.destination);
  const dtMs = (SUB / ctx.sampleRate) * 1000;
  const env = new Float32Array(Math.ceil((timeoutMs + 500) / dtMs));
  let len = 0;
  try {
    return await new Promise<EchoResult>((resolve) => {
      const timer = setTimeout(() => resolve(analyzeEcho(env.subarray(0, len), dtMs, true)), timeoutMs);
      let sinceCheck = 0;
      node.port.onmessage = (e) => {
        const batch = e.data as Float32Array;
        if (len + batch.length > env.length) return;
        env.set(batch, len);
        len += batch.length;
        if ((sinceCheck += batch.length * dtMs) < 250) return; // 每 250ms 看一次够不够了
        sinceCheck = 0;
        const result = analyzeEcho(env.subarray(0, len), dtMs, false);
        if (result.ok || result.reason === 'no-echo') {
          clearTimeout(timer);
          resolve(result);
        }
      };
    });
  } finally {
    onEnvelope?.(env.subarray(0, len), dtMs);
    try {
      node.port.onmessage = null;
      source.disconnect();
      node.disconnect();
      mute.disconnect();
    } catch {
      /* AudioContext 已关闭时忽略 */
    }
  }
};

/** 包络压成 base64（每点 1 字节，开方后量化：小声音也留得住分辨率）；只有幅度，没有声音内容 */
export const packEnvelope = (env: Float32Array) => {
  let bin = '';
  for (let i = 0; i < env.length; i++) bin += String.fromCharCode(Math.round(255 * Math.sqrt(Math.min(1, env[i]))));
  return btoa(bin);
};

