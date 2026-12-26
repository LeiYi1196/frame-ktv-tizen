import events from '~/modules/game-events/game-events';
import SimplifiedMic from '~/modules/game-engine/input/simplified-mic';
import Listener from '~/modules/utils/listener';
import storage from '~/modules/utils/storage';
import { PCM_CHANNEL_LABEL, PCM_HANDSHAKE_TIMEOUT_MS, startPcmCapture } from '~/modules/voice/voice-pcm';
import {
  NetworkVoiceSignalMessage,
  tuneOpusSdp,
  VOICE_RTC_CONFIG,
  waitIceComplete,
} from '~/modules/voice/voice-protocol';
import {
  createRelayWorker,
  newRelayToken,
  RELAY_HANDSHAKE_TIMEOUT_MS,
  RELAY_TX_WORKER,
  relayUrl,
} from '~/modules/voice/voice-relay';

// TVLab：手机端人声推流。
// - 开关打开后与电视建一条 WebRTC 连接（sendonly 音频），但人声来自「打分用的同一路麦克风流」
//   （SimplifiedMic 的 stream）：唱歌（电视开启监听）时 replaceTrack 接上，停止监听时摘掉。
//   好处：不再多开一次 getUserMedia（iOS Safari 第二次采集会把第一路掐断，影响打分），
//   打分仍然用本地算出的音高数据，完全不受影响。
// - 开关默认开（2026-11-09 起）；关着时这个模块什么都不做。

const ENABLED_KEY = 'tvlab-voice-send-enabled';
const WARNED_KEY = 'tvlab-voice-warned';

export type VoiceSendStatus = 'off' | 'connecting' | 'on' | 'error';

class VoiceSender extends Listener<[VoiceSendStatus]> {
  // 2026-11-09 根因修复：原来默认关、要去设置页深处手动打开，用户根本不知道，唱歌时电视自然没有自己的声音。
  // 现在默认开（电视回放音量默认 50%、有高通 + 限幅，防啸叫提示在混音面板里）；用户手动关过的会记住。
  private enabled = storage.getItem<boolean>(ENABLED_KEY) ?? true;
  private status: VoiceSendStatus = 'off';
  private pc: RTCPeerConnection | null = null;
  private rtpSender: RTCRtpSender | null = null;
  // 从当前时间起编，不从 0 起：手机刷新页面后编号必须仍比上一页大，否则电视（voice-receiver.ts）
  // 会把新请求当成过期的一直丢掉，怎么刷新都没有人声（2026-12-23 真机遇到）
  private gen = Date.now();
  private roomUp = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private signal: ((msg: NetworkVoiceSignalMessage) => void) | null = null;
  // 人声走哪条通道，按优先级：'relay' = 中转直传（voice-relay.ts，收发都在后台线程）；
  // 'pcm' = 数据通道直传（voice-pcm.ts）；'track' = WebRTC 音轨；'pending' = 还在握手。
  // 两个握手同时进行：中转成了就用中转；中转不成（超时 / 旧版电视页）才看数据通道，再不成才退回音轨。
  private mode: 'pending' | 'relay' | 'pcm' | 'track' = 'pending';
  private relayState: 'pending' | 'ok' | 'failed' = 'failed';
  private dcState: 'pending' | 'ok' | 'failed' = 'pending';
  private relayWorker: Worker | null = null;
  /** 采集节点是否已经直连 Worker（否 = 经主线程转交，只用于显示） */
  private captureDirect = false;
  private dc: RTCDataChannel | null = null;
  private stopCapture: (() => void) | null = null;
  private captureGen = 0;
  private helloTimer: ReturnType<typeof setInterval> | null = null;

  /** 调试 / 混音面板：当前人声走哪条通道 */
  public getMode = () => this.mode;
  public getModeLabel = () =>
    ({
      pending: '协商中',
      relay: this.captureDirect ? '中转（后台线程）' : '中转',
      pcm: '直连数据通道',
      track: '通话音轨',
    })[this.mode];

  /** 由 NetworkClient 注入：通过房间通道把信令发给电视 */
  public setSignalSender = (send: (msg: NetworkVoiceSignalMessage) => void) => {
    this.signal = send;
  };

  public isEnabled = () => this.enabled;
  public getStatus = () => this.status;
  public hasBeenWarned = () => storage.getItem<boolean>(WARNED_KEY) === true;
  public markWarned = () => storage.setItem(WARNED_KEY, true);

  private setStatus = (status: VoiceSendStatus) => {
    if (this.status === status) return;
    this.status = status;
    this.onUpdate(status);
  };

  public init = () => {
    // 监听开始 / 结束 → 接上 / 摘掉麦克风轨道
    events.micMonitoringStarted.subscribe(this.attachTrack);
    events.micMonitoringStopped.subscribe(this.detachTrack);
    if (this.enabled && this.roomUp) void this.start();
  };

  /** NetworkClient 在连上 / 断开房间时调用；断线重连后自动重新建立语音连接 */
  public onRoomState = (up: boolean) => {
    this.roomUp = up;
    if (!up) {
      this.teardown(false);
      this.setStatus(this.enabled ? 'connecting' : 'off');
    } else if (this.enabled) {
      void this.start();
    }
  };

  public setEnabled = (enabled: boolean) => {
    this.enabled = enabled;
    storage.setItem(ENABLED_KEY, enabled);
    if (enabled) {
      this.setStatus('connecting');
      if (this.roomUp) void this.start();
    } else {
      this.teardown(true);
      this.setStatus('off');
    }
  };

  private start = async () => {
    this.teardown(false);
    if (!this.enabled || !this.signal) return;
    const gen = ++this.gen;
    this.setStatus('connecting');
    try {
      const pc = new RTCPeerConnection(VOICE_RTC_CONFIG);
      this.pc = pc;
      // 先建 sendonly 的音频 transceiver（暂时没有轨道），唱歌时再 replaceTrack，无需重新协商
      const transceiver = pc.addTransceiver('audio', { direction: 'sendonly' });
      this.rtpSender = transceiver.sender;
      this.setupPcmChannel(pc);
      const relayToken = this.setupRelay(pc);
      pc.onconnectionstatechange = () => {
        if (this.pc !== pc) return;
        if (pc.connectionState === 'connected') this.setStatus('on');
        else if (pc.connectionState === 'failed' || pc.connectionState === 'closed') this.scheduleRetry();
      };
      const offer = await pc.createOffer();
      await pc.setLocalDescription({ type: 'offer', sdp: tuneOpusSdp(offer.sdp ?? '') });
      await waitIceComplete(pc);
      if (this.pc !== pc || gen !== this.gen) return;
      this.signal({ t: 'voice-sig', k: 'offer', gen, sdp: pc.localDescription?.sdp, ...(relayToken ? { relay: relayToken } : {}) });
      // 电视收到 offer 才会去连中转，所以从这里开始计时
      setTimeout(() => this.relayFailed(pc), RELAY_HANDSHAKE_TIMEOUT_MS);
      this.attachTrack();
      // 15 秒内没连上就重试
      setTimeout(() => {
        if (this.pc === pc && pc.connectionState !== 'connected') this.scheduleRetry();
      }, 15_000);
    } catch (e) {
      console.warn('voice: 推流初始化失败', e);
      this.setStatus('error');
      this.scheduleRetry();
    }
  };

  private scheduleRetry = () => {
    if (this.retryTimer || !this.enabled) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.enabled && this.roomUp) void this.start();
    }, 2000);
  };

  /** 电视的 answer */
  public handleSignal = async (msg: NetworkVoiceSignalMessage) => {
    if (msg.k !== 'answer' || msg.gen !== this.gen || !this.pc || !msg.sdp) return;
    try {
      await this.pc.setRemoteDescription({ type: 'answer', sdp: tuneOpusSdp(msg.sdp) });
    } catch (e) {
      console.warn('voice: 应用 answer 失败', e);
      this.scheduleRetry();
    }
  };

  /** 两个握手任何一个有了结果就来这里定通道（只定一次） */
  private decide = (pc: RTCPeerConnection) => {
    if (this.pc !== pc || this.mode !== 'pending') return;
    let mode: 'relay' | 'pcm' | 'track' | null = null;
    if (this.relayState === 'ok') mode = 'relay';
    else if (this.relayState === 'failed') {
      if (this.dcState === 'ok') mode = 'pcm';
      else if (this.dcState === 'failed') mode = 'track';
    }
    if (!mode) return;
    this.mode = mode;
    if (this.helloTimer) clearInterval(this.helloTimer);
    this.helloTimer = null;
    if (mode !== 'relay') this.closeRelay();
    this.attachTrack(); // 已经在唱了就立刻接上
  };

  private relayFailed = (pc: RTCPeerConnection) => {
    if (this.pc !== pc || this.relayState !== 'pending') return;
    this.relayState = 'failed';
    this.decide(pc);
  };

  private closeRelay = () => {
    this.relayWorker?.postMessage({ cmd: 'close' }); // Worker 自己关连接并退出
    this.relayWorker = null;
    this.captureDirect = false;
  };

  /**
   * 中转直传握手（见 voice-relay.ts）：起一个 Worker 连 NAS 中转，它每 300ms 发 hello，电视回 ok 就走中转。
   * 返回要放进 offer 的口令；这台手机起不了 Worker 时返回 null（直接算失败）。
   */
  private setupRelay = (pc: RTCPeerConnection): string | null => {
    this.relayState = 'failed';
    try {
      const token = newRelayToken();
      const worker = createRelayWorker(RELAY_TX_WORKER);
      this.relayWorker = worker;
      this.relayState = 'pending';
      worker.onmessage = (e) => {
        if (this.pc !== pc || this.relayWorker !== worker) return;
        if (e.data?.ok && this.relayState === 'pending') {
          this.relayState = 'ok';
          this.decide(pc);
        } else if (e.data?.closed) {
          // 已经在用中转时断了：整条连接重建；还在握手就算中转失败
          if (this.mode === 'relay') this.scheduleRetry();
          else this.relayFailed(pc);
        }
      };
      worker.onerror = () => this.relayWorker === worker && this.relayFailed(pc);
      worker.postMessage({ cmd: 'open', url: relayUrl(token, 'phone') });
      return token;
    } catch (e) {
      console.warn('voice: 起不了中转 Worker，用数据通道直传', e);
      this.relayWorker = null;
      this.relayState = 'failed';
      return null;
    }
  };

  /**
   * 直传通道握手：数据通道一开就每 300ms 发 hello，电视回 ok → 数据通道可用；
   * 超时没回（电视是旧版 / 不支持 AudioWorklet）→ 不可用。最后用哪条由 decide 定。
   */
  private setupPcmChannel = (pc: RTCPeerConnection) => {
    this.mode = 'pending';
    this.dcState = 'pending';
    const result = (ok: boolean) => {
      if (this.pc !== pc || this.dcState !== 'pending') return;
      this.dcState = ok ? 'ok' : 'failed';
      this.decide(pc);
    };
    let dc: RTCDataChannel;
    try {
      // 不排序、不重传：迟到的声音没有用，重传只会堆延迟
      dc = pc.createDataChannel(PCM_CHANNEL_LABEL, { ordered: false, maxRetransmits: 0 });
    } catch {
      this.dcState = 'failed';
      return;
    }
    dc.binaryType = 'arraybuffer';
    this.dc = dc;
    dc.onopen = () => {
      const hello = () => dc.readyState === 'open' && dc.send('hello');
      hello();
      this.helloTimer = setInterval(hello, 300);
      setTimeout(() => result(false), PCM_HANDSHAKE_TIMEOUT_MS);
    };
    dc.onmessage = (m) => m.data === 'ok' && result(true);
    dc.onclose = () => {
      // 直传中途通道断了：整条连接重建
      if (this.pc === pc && this.mode === 'pcm') this.scheduleRetry();
    };
    // 连接都建好 10 秒了通道还没开（极少见）→ 也算不可用
    setTimeout(() => result(false), 10_000);
  };

  private attachTrack = () => {
    const stream = SimplifiedMic.getStream();
    const track = stream?.getAudioTracks()[0];
    if (!track || !this.rtpSender || this.mode === 'pending') return;
    if (this.mode === 'pcm' || this.mode === 'relay') {
      void this.startCapture(stream!);
      return;
    }
    void this.rtpSender.replaceTrack(track).catch((e) => console.warn('voice: replaceTrack 失败', e));
  };

  /** 直传 / 中转直传：用打分那个 AudioContext 采集 PCM，经数据通道或中转 Worker 发给电视；失败就退回音轨 */
  private startCapture = async (stream: MediaStream) => {
    const ctx = SimplifiedMic.getContext();
    const pc = this.pc;
    const dc = this.dc;
    const relay = this.mode === 'relay' ? this.relayWorker : null;
    if (!ctx || !pc || (!relay && !dc)) return;
    this.stopCapture?.();
    this.stopCapture = null;
    this.captureDirect = false;
    const gen = ++this.captureGen;
    try {
      // 中转：给采集节点和 Worker 之间拉一条直通的端口，声音包不经过主线程
      let direct: MessagePort | undefined;
      if (relay) {
        const channel = new MessageChannel();
        relay.postMessage({ cmd: 'port', port: channel.port2 }, [channel.port2]);
        direct = channel.port1;
      }
      const stop = await startPcmCapture(
        ctx,
        stream,
        (frame) => {
          // 采集节点不接受直通端口时才会走到这里（中转），或者本来就是数据通道直传
          if (relay) relay.postMessage({ cmd: 'frame', frame }, [frame]);
          // 发不出去（通道拥塞）就丢，不排队——排队就是延迟
          else if (dc && dc.readyState === 'open' && dc.bufferedAmount < 16_000) dc.send(frame);
        },
        direct,
        () => gen === this.captureGen && (this.captureDirect = true),
      );
      if (gen !== this.captureGen || this.pc !== pc) return stop();
      this.stopCapture = stop;
      // 记一行采集参数到 NAS（只有数字）：低延迟采集开没开、手机自己的音频延迟
      const { baseLatency, sampleRate } = ctx;
      const { echoCancellation, noiseSuppression } = stream.getAudioTracks()[0]?.getSettings?.() ?? {};
      const body = JSON.stringify({ kind: 'phone', raw: SimplifiedMic.isRawCapture(), mode: this.mode, baseLatency, sampleRate, echoCancellation, noiseSuppression });
      void fetch('/stems/voice-diag', { method: 'POST', body }).catch(() => undefined);
    } catch (e) {
      console.warn('voice: 直传采集失败，退回音轨', e);
      if (this.pc !== pc) return;
      this.mode = 'track';
      this.closeRelay();
      this.attachTrack();
    }
  };

  private detachTrack = () => {
    this.captureGen++;
    this.stopCapture?.();
    this.stopCapture = null;
    void this.rtpSender?.replaceTrack(null).catch(() => undefined);
  };

  private teardown = (notifyTv: boolean) => {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const pc = this.pc;
    this.pc = null;
    this.rtpSender = null;
    this.captureGen++;
    this.stopCapture?.();
    this.stopCapture = null;
    if (this.helloTimer) clearInterval(this.helloTimer);
    this.helloTimer = null;
    this.dc = null;
    this.closeRelay();
    this.mode = 'pending';
    if (notifyTv) this.signal?.({ t: 'voice-sig', k: 'bye', gen: this.gen });
    if (pc) {
      pc.onconnectionstatechange = null;
      pc.close();
    }
  };
}

const voiceSender = new VoiceSender();
if (typeof window !== 'undefined') (window as any).__tvlabVoiceSender = voiceSender;
export default voiceSender;
