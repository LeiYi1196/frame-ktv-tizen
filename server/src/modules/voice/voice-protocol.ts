// TVLab（2026-11-09）：手机人声实时回放到电视 —— 协议与公共常量
//
// 传输：手机 ↔ 电视之间直接建一条 WebRTC（RTCPeerConnection）音频连接，不经过 SFU。
// 信令：复用现有房间消息通道（手机 sendEvent / 电视 sender.send），只多两种消息：
//   { t:'voice-sig', k:'offer',  gen, sdp }   手机 → 电视（非 trickle：ICE 收集完再发，所以没有 ice 消息）
//   { t:'voice-sig', k:'answer', gen, sdp }   电视 → 手机
//   { t:'voice-sig', k:'bye',    gen }        任意一方：关闭
// gen 是手机每次新建连接时自增的代数，电视只认最新的，过期的 answer 手机直接丢弃。

/** 人声模块的版本号：每次改人声相关代码就改一下。延迟检测那行会显示手机和电视各自的版本，一眼看出哪头还开着旧页面 */
export const VOICE_BUILD = '1223a';

export interface NetworkVoiceSignalMessage {
  t: 'voice-sig';
  k: 'offer' | 'answer' | 'bye';
  gen: number;
  sdp?: string;
  /** offer 里带：中转直传的口令（见 voice-relay.ts）；旧版电视页不认识，会被忽略，手机超时后退回直传 */
  relay?: string;
}

/** 电视 → 所有手机（订阅频道 'voice-state'）：回放总开关 / 音量 / 谁的声音正在传过来 */
export interface VoiceState {
  enabled: boolean;
  /** 0–VOICE_VOLUME_MAX，百分比 */
  volume: number;
  /** 当前已连上且在出声通道的手机 id */
  live: string[];
  /** 延迟检测（电视每 2 秒算一次，手机混音面板显示）：抖动缓冲 / 往返 / 连接类型 / 输出延迟 */
  diag?: string;
}

/** 防啸叫：音量上限。100 对应增益 VOICE_GAIN_AT_100，再大不给调 */
export const VOICE_VOLUME_MAX = 100;
export const VOICE_VOLUME_DEFAULT = 50;
/** 混音面板里「我的人声」每部手机自己的音量上限（百分比，100 = 原样，最高 150% 只作用于自己那路；总线限幅器兜底） */
export const MIC_VOLUME_MAX = 150;
export const VOICE_GAIN_AT_100 = 1.5;
/** 电视遥控器 / 暂停菜单循环切换的档位（0 = 关） */
export const VOICE_VOLUME_STEPS = [0, 20, 40, 60, 80];

export const volumeToGain = (volume: number) =>
  (Math.max(0, Math.min(VOICE_VOLUME_MAX, volume)) / 100) * VOICE_GAIN_AT_100;

/**
 * 给 Opus 低延迟参数：单声道、10ms 最小包长、关 DTX、开 CBR（避免静音时发包间隔变大）、
 * 码率 40kbps 足够人声。FEC 关掉（局域网几乎不丢包，开了会增加延迟）。
 * 手机的 offer 和电视的 answer 都要过一遍：编码端用的是对端 answer 里声明的 fmtp。
 */
export const tuneOpusSdp = (sdp: string): string => {
  const match = sdp.match(/a=rtpmap:(\d+) opus\/48000\/2/);
  if (!match) return sdp;
  const pt = match[1];
  const params = 'minptime=10;maxptime=20;stereo=0;sprop-stereo=0;useinbandfec=0;usedtx=0;cbr=1;maxaveragebitrate=40000';
  const fmtp = new RegExp(`a=fmtp:${pt} [^\\r\\n]*`);
  if (fmtp.test(sdp)) return sdp.replace(fmtp, `a=fmtp:${pt} ${params}`);
  return sdp.replace(match[0], `${match[0]}\r\na=fmtp:${pt} ${params}`);
};

/** 等 ICE 候选收集完（局域网不配 STUN，一般几十毫秒；超时就带着已有的候选发） */
export const waitIceComplete = (pc: RTCPeerConnection, timeoutMs = 1500) =>
  new Promise<void>((resolve) => {
    if (pc.iceGatheringState === 'complete') return resolve();
    const done = () => {
      clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', check);
      resolve();
    };
    const check = () => pc.iceGatheringState === 'complete' && done();
    const timer = setTimeout(done, timeoutMs);
    pc.addEventListener('icegatheringstatechange', check);
  });

/** 局域网内直连：不依赖外网 STUN，只用 host 候选 */
export const VOICE_RTC_CONFIG: RTCConfiguration = { iceServers: [] };
