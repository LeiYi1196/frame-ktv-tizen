import {
  NetworkVoiceSignalMessage,
  tuneOpusSdp,
  VOICE_BUILD,
  VOICE_RTC_CONFIG,
  VOICE_VOLUME_DEFAULT,
  VOICE_VOLUME_MAX,
  VOICE_VOLUME_STEPS,
  MIC_VOLUME_MAX,
  VoiceState,
  volumeToGain,
  waitIceComplete,
} from '~/modules/voice/voice-protocol';
import { createPcmPlayer, PCM_CHANNEL_LABEL, PcmPlayer, PcmPlayerStats } from '~/modules/voice/voice-pcm';
import { createRelayWorker, isRelayToken, RELAY_RX_WORKER, relayUrl } from '~/modules/voice/voice-relay';
import Listener from '~/modules/utils/listener';
import storage from '~/modules/utils/storage';

// TVLab：电视端人声接收与混音。
// 每部手机一条 RTCPeerConnection → MediaStream → WebAudio：
//   source → 本人增益 → 总线（总音量，有上限）→ 高通 → 压缩器（当限幅器）→ 喇叭
// 没有手机开回放时，这个模块什么都不创建（连 AudioContext 都没有），电视行为和原来完全一样。

const VOLUME_KEY = 'tvlab-voice-volume';
const ENABLED_KEY = 'tvlab-voice-enabled';

interface Peer {
  id: string;
  gen: number;
  pc: RTCPeerConnection;
  /** Chrome 的老毛病：远端流不挂到 <audio> 上，WebAudio 里收不到数据 */
  sink: HTMLAudioElement;
  source?: MediaStreamAudioSourceNode;
  gain?: GainNode;
  analyser?: AnalyserNode;
  live: boolean;
  /** 直传通道（见 voice-pcm.ts）：播放节点和它每秒报的缓冲统计；有它就说明这部手机没走 WebRTC 音轨 */
  pcmNode?: AudioWorkletNode;
  pcmStats?: PcmPlayerStats;
  /** 播放节点只建一次，直传（数据通道）和中转直传（Worker）共用 */
  player?: Promise<PcmPlayer>;
  /** 中转直传（见 voice-relay.ts）：在 Worker 里的连接编号；'worker' = 包从 Worker 直进播放节点，'main' = 经主线程转交 */
  relayId?: string;
  relayPath?: 'worker' | 'main';
  /** 手机的握手已经从中转到了（之后手机会改走中转发声音） */
  relayLive?: boolean;
  /** 中转 Worker 每秒报的网络到包间隔峰值（毫秒） */
  netGap?: number;
}

type Sender = { peer: string; send: (m: any) => void };

class VoiceReceiver extends Listener<[VoiceState]> {
  private peers = new Map<string, Peer>();
  private ctx: AudioContext | null = null;
  private bus: GainNode | null = null;
  private volume: number = storage.getItem<number>(VOLUME_KEY) ?? VOICE_VOLUME_DEFAULT;
  private enabled: boolean = storage.getItem<boolean>(ENABLED_KEY) ?? true;
  private publisher: ((state: VoiceState) => void) | null = null;
  /** 混音面板：每部手机自己的人声音量（百分比，默认 100；只在内存里，手机重连后由手机自己重发） */
  private micVolumes = new Map<string, number>();
  /** 歌曲暂停中：总线静音（手机照常发，继续唱时立刻有声） */
  private held = false;
  /** 拍手测延迟要在暂停时听到回声：这个时刻之前不静音 */
  private openUntil = 0;
  private reportedAt = 0;
  /** 延迟检测文本（见 VoiceState.diag） */
  private diag = '';
  /** 中转直传的收包 Worker（所有手机共用一个，第一次用到才建；建不起来记 null 不再试） */
  private relayWorker: Worker | null | undefined;
  private relayPeers = new Map<string, { peer: Peer; push: (frame: ArrayBuffer) => void }>();

  /** 由 NetworkServer 注入：把状态发布到 'voice-state' 频道（避免循环 import） */
  public setPublisher = (publisher: (state: VoiceState) => void) => {
    this.publisher = publisher;
    publisher(this.getState()); // 立刻发一次初始状态，手机混音面板的总音量滑块一连上就有值
  };

  public getState = (): VoiceState => ({
    enabled: this.enabled,
    volume: this.volume,
    live: [...this.peers.values()].filter((p) => p.live).map((p) => p.id),
    diag: this.diag || undefined,
  });

  /** 调试 / 验证：电视端 AudioContext 状态（suspended = 被自动播放策略挂起，无声） */
  public getContextState = () => this.ctx?.state ?? null;

  /**
   * 延迟检测：从 WebRTC 统计里读「抖动缓冲平均延迟 / 往返时间 / 连接类型」，加上 WebAudio 的输出延迟，
   * 看那半秒到底卡在哪一段。控制台也能手动调 `await __tvlabVoice.getLatencyReport()`。
   */
  // 诊断：10 秒内到包间隔的峰值，和电视页面主线程长任务（>50ms 的卡顿）。用来分清延迟是网络造成的还是电视页面卡造成的
  private gaps: Array<[number, number]> = [];
  private netGaps: Array<[number, number]> = [];
  private renders: Array<[number, number]> = [];
  /** 电视音频输出档位探测结果（见 ensureContext） */
  private hintInfo = '';
  private longTasks: Array<[number, number]> = [];
  private observer?: PerformanceObserver;
  /** 往一个 10 秒窗口里记一个数，返回窗口内的最大值 */
  private peak = (list: Array<[number, number]>, value: number) => {
    const now = Date.now();
    list.push([now, value]);
    while (list.length && now - list[0][0] >= 10000) list.shift();
    return Math.max(...list.map(([, v]) => v));
  };
  private longTaskSummary = () => {
    if (!this.observer && typeof PerformanceObserver !== 'undefined') {
      try {
        this.observer = new PerformanceObserver((list) => {
          const now = Date.now();
          list.getEntries().forEach((e) => this.longTasks.push([now, e.duration]));
          this.longTasks = this.longTasks.filter(([t]) => now - t < 10000);
        });
        this.observer.observe({ entryTypes: ['longtask'] });
      } catch {
        return '不支持';
      }
      return '开始统计';
    }
    const now = Date.now();
    this.longTasks = this.longTasks.filter(([t]) => now - t < 10000);
    if (!this.longTasks.length) return '0次';
    return `${this.longTasks.length}次 最长${Math.round(Math.max(...this.longTasks.map(([, d]) => d)))}ms`;
  };

  public getLatencyReport = async (): Promise<string> => {
    const peer = [...this.peers.values()].find((p) => p.live);
    if (!peer) return '';
    const parts: string[] = [];
    try {
      const stats = await peer.pc.getStats();
      const byId = new Map<string, any>();
      stats.forEach((r: any) => byId.set(r.id, r));
      if (peer.pcmNode) {
        const st = peer.pcmStats;
        const via = !peer.relayLive ? '直传' : peer.relayPath === 'worker' ? '中转(后台线程)' : '中转(主线程)';
        parts.push(st ? `${via} 缓冲 ${st.level}ms（目标 ${st.target}ms）` : `${via} 等待声音`);
        if (st?.underruns) parts.push(`断流 ${st.underruns}`);
        if (st?.gap != null) parts.push(`到包间隔峰值(10秒) ${this.peak(this.gaps, st.gap)}ms`);
        if (peer.netGap != null) parts.push(`其中网络 ${this.peak(this.netGaps, peer.netGap)}ms`);
        if (st?.render != null) parts.push(`电视渲染块 ${this.peak(this.renders, st.render)}ms`);
        parts.push(`页面卡顿(10秒) ${this.longTaskSummary()}`);
        if (st?.lost) parts.push(`丢包 ${st.lost}`);
      }
      let pairDone = false;
      stats.forEach((r: any) => {
        if (!peer.pcmNode && r.type === 'inbound-rtp' && r.kind === 'audio') {
          if (r.jitterBufferEmittedCount > 0 && r.jitterBufferDelay != null) {
            parts.push(`抖动缓冲 ${Math.round((r.jitterBufferDelay / r.jitterBufferEmittedCount) * 1000)}ms`);
          } else {
            parts.push('抖动缓冲 未知（电视不报告）');
          }
          if (r.jitter != null) parts.push(`抖动 ${Math.round(r.jitter * 1000)}ms`);
          if (r.packetsLost) parts.push(`丢包 ${r.packetsLost}`);
        }
        if (
          !pairDone &&
          r.type === 'candidate-pair' &&
          (r.nominated || r.state === 'succeeded') &&
          r.currentRoundTripTime != null
        ) {
          pairDone = true;
          const local = byId.get(r.localCandidateId)?.candidateType;
          const remote = byId.get(r.remoteCandidateId)?.candidateType;
          parts.push(`往返 ${Math.round(r.currentRoundTripTime * 1000)}ms`, `连接 ${local ?? '?'}/${remote ?? '?'}`);
        }
      });
    } catch {
      parts.push('统计读取失败');
    }
    const ctx = this.ctx as any;
    if (ctx) {
      const base = Math.round((ctx.baseLatency ?? 0) * 1000);
      const out = Math.round((ctx.outputLatency ?? 0) * 1000);
      parts.push(`电视输出延迟 ${base + out}ms（浏览器 ${base} + 设备 ${out}）`);
      if (this.hintInfo) parts.push(this.hintInfo);
      parts.push(`电视版本 ${VOICE_BUILD}`);
    }
    if (!peer.pcmNode) {
      // 没走直传（手机 / 电视不支持 AudioWorklet 或握手失败）：电视是否支持把抖动缓冲压到 0
      const proto: any = typeof RTCRtpReceiver !== 'undefined' ? RTCRtpReceiver.prototype : null;
      parts.push(`旧通道 · jitterBufferTarget ${proto && 'jitterBufferTarget' in proto ? '支持' : '不支持'}`);
    }
    return parts.join(' · ');
  };

  private emit = () => {
    const state = this.getState();
    this.publisher?.(state);
    this.onUpdate(state);
  };

  public setVolume = (volume: number) => {
    this.volume = Math.round(Math.max(0, Math.min(VOICE_VOLUME_MAX, Number(volume) || 0)));
    storage.setItem(VOLUME_KEY, this.volume);
    this.applyBus();
    this.emit();
  };

  public setEnabled = (enabled: boolean) => {
    this.enabled = !!enabled;
    storage.setItem(ENABLED_KEY, this.enabled);
    this.applyBus();
    this.emit();
  };

  /** 总音量按档位上下调，返回调完的值（0 = 关）；wrap = 到头后绕回去 */
  public stepVolume = (dir: 1 | -1, wrap = false) => {
    const steps = VOICE_VOLUME_STEPS;
    const now = this.enabled ? this.volume : 0;
    // 手机可以调成档位之外的数，先靠到最近的一档再动
    const at = steps.indexOf(steps.reduce((a, b) => (Math.abs(b - now) < Math.abs(a - now) ? b : a))) + dir;
    const next = steps[wrap ? (at + steps.length) % steps.length : Math.max(0, Math.min(steps.length - 1, at))];
    this.setEnabled(next > 0);
    if (next > 0) this.setVolume(next);
    return next;
  };

  public setHeld = (held: boolean) => {
    this.held = held;
    this.applyBus();
  };
  public openForTest = () => {
    this.openUntil = Date.now() + 9000;
    this.applyBus();
    setTimeout(this.applyBus, 9100);
  };

  /** 唱歌时每 15 秒往 NAS 记一行延迟读数（只有数字），省得靠截图对数 */
  private reportDiag = () => {
    const singing = [...this.peers.values()].some((p) => p.pcmStats?.level);
    if (!singing || this.held || Date.now() - this.reportedAt < 15_000) return;
    this.reportedAt = Date.now();
    void fetch('/stems/voice-diag', { method: 'POST', body: JSON.stringify({ kind: 'tv', tv: this.diag }) }).catch(() => undefined);
  };

  /** 某部手机只调自己的人声（0–150%，100 = 原样）。立即生效，不影响别人 */
  public setMicVolume = (id: string, pct: number) => {
    const v = Math.round(Math.max(0, Math.min(MIC_VOLUME_MAX, Number(pct) || 0)));
    this.micVolumes.set(id, v);
    const peer = this.peers.get(id);
    if (peer?.gain && this.ctx) peer.gain.gain.setTargetAtTime(v / 100, this.ctx.currentTime, 0.02);
    if (peer) this.sendNativeGain(peer);
  };
  public getMicVolume = (id: string) => this.micVolumes.get(id) ?? 100;

  /** 关闭 / 音量 0 / 暂停中 → 0 */
  private busGain = () =>
    this.enabled && (!this.held || Date.now() < this.openUntil) ? volumeToGain(this.volume) : 0;
  /** 原生播放程序在线时，NAS 按这个倍数放大；默认音量、我的声音 100% 时 = 1 */
  private nativeGain = (id: string) =>
    +((this.busGain() / volumeToGain(VOICE_VOLUME_DEFAULT)) * (this.getMicVolume(id) / 100)).toFixed(3);
  private sendNativeGain = (peer: Peer) => {
    if (peer.relayId) this.relayWorker?.postMessage({ cmd: 'gain', id: peer.relayId, gain: this.nativeGain(peer.id) });
  };

  private applyBus = () => {
    this.peers.forEach(this.sendNativeGain);
    if (!this.bus || !this.ctx) return;
    const target = this.busGain(); // 平滑过渡避免爆音
    this.bus.gain.setTargetAtTime(target, this.ctx.currentTime, 0.02);
  };

  private ensureContext = () => {
    if (!this.ctx) {
      const Ctx = window.AudioContext || (window as any).webkitAudioContext;
      // 输出档位：'interactive' 是浏览器默认的低延迟档，但有的平台给数字 0 能拿到更小的块（硬件允许的最小值）。
      // 真机读数：这台电视 interactive 档浏览器缓冲 50ms。所以先各建一个临时的看 baseLatency，哪个小用哪个；
      // 一样大就照旧用 interactive。结果写进延迟检测那一行。
      const probe = (hint: AudioContextLatencyCategory | number) => {
        try {
          const tmp = new Ctx({ latencyHint: hint });
          const base = tmp.baseLatency;
          void tmp.close().catch(() => undefined);
          return typeof base === 'number' ? base : null;
        } catch {
          return null;
        }
      };
      const baseInteractive = probe('interactive');
      const baseMin = probe(0);
      const useMin = baseInteractive != null && baseMin != null && baseMin < baseInteractive - 0.002;
      const ms = (v: number | null) => (v == null ? '?' : `${Math.round(v * 1000)}`);
      this.hintInfo = `输出档位 默认 ${ms(baseInteractive)} / 最小 ${ms(baseMin)}（用${useMin ? '最小' : '默认'}）`;
      this.ctx = new Ctx({ latencyHint: useMin ? 0 : 'interactive' });
      this.bus = this.ctx.createGain();
      const highpass = this.ctx.createBiquadFilter(); // 100Hz 高通：去掉低频轰鸣，也减少低频啸叫
      highpass.type = 'highpass';
      highpass.frequency.value = 100;
      const limiter = this.ctx.createDynamicsCompressor(); // 当限幅器用，防止突然的大声
      limiter.threshold.value = -12;
      limiter.knee.value = 6;
      limiter.ratio.value = 12;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.15;
      this.bus.connect(highpass).connect(limiter).connect(this.ctx.destination);
      this.applyBus();
      // 浏览器自动播放策略：第一次按键 / 点击后恢复
      const resume = () => void this.ctx?.resume();
      ['keydown', 'pointerdown', 'click'].forEach((e) => window.addEventListener(e, resume, { passive: true }));
      // Tizen / 自动播放策略：没有用户手势时 AudioContext 会一直 suspended，整条人声通道无声。
      // 有手机连着期间每秒重试 resume（电视只靠手机点歌时没人碰遥控器，所以不能只靠按键事件）
      this.ctx.onstatechange = () => this.emit();
      // 有手机连着时每 2 秒刷新一次延迟检测文本，变了才推给手机
      setInterval(() => {
        if (this.peers.size === 0) return;
        void this.getLatencyReport().then((d) => {
          if (d && d !== this.diag) {
            this.diag = d;
            this.emit();
          }
          this.reportDiag();
        });
      }, 2000);
      setInterval(() => {
        if (this.ctx && this.ctx.state !== 'running' && this.peers.size > 0) void this.ctx.resume().catch(() => undefined);
      }, 1000);
    }
    void this.ctx.resume().catch(() => undefined);
    return this.ctx;
  };

  /** 手机的信令：offer → 建连接并回 answer；bye → 关闭 */
  public handleSignal = async (sender: Sender, msg: NetworkVoiceSignalMessage) => {
    if (msg.k === 'bye') {
      const peer = this.peers.get(sender.peer);
      if (peer && peer.gen <= msg.gen) this.closePeer(sender.peer);
      return;
    }
    if (msg.k !== 'offer' || !msg.sdp) return;
    const existing = this.peers.get(sender.peer);
    if (existing && existing.gen > msg.gen) return; // 过期的 offer
    this.closePeer(sender.peer, false);

    const ctx = this.ensureContext();
    const pc = new RTCPeerConnection(VOICE_RTC_CONFIG);
    const sink = new Audio();
    sink.muted = true; // 只为让 WebAudio 能拿到流；真正出声走 WebAudio
    const peer: Peer = { id: sender.peer, gen: msg.gen, pc, sink, live: false };
    this.peers.set(sender.peer, peer);
    // 本人增益 + 电平分析：WebRTC 音轨和直传通道共用这一段
    const gain = ctx.createGain();
    gain.gain.value = this.getMicVolume(peer.id) / 100; // 混音面板里这部手机自己的音量
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    gain.connect(this.bus!);
    gain.connect(analyser); // 只用来观察信号电平（调试 / 页面状态）
    peer.gain = gain;
    peer.analyser = analyser;

    // 直传通道：手机开了数据通道就建播放节点，就绪后才回 'ok'（手机收到 ok 才走直传，否则退回音轨）
    pc.ondatachannel = (ev) => {
      const channel = ev.channel;
      if (channel.label !== PCM_CHANNEL_LABEL) return;
      channel.binaryType = 'arraybuffer';
      let push: ((frame: ArrayBuffer) => void) | null = null;
      this.ensurePlayer(peer, ctx, gain)
        .then((player) => {
          if (this.peers.get(peer.id) !== peer) return; // 等待期间连接已被关掉 / 顶掉
          push = player.push;
        })
        .catch((e) => console.warn('voice: 直传播放节点建不起来，手机会退回音轨', e));
      channel.onmessage = (m) => {
        if (typeof m.data === 'string') {
          if (m.data === 'hello' && push && channel.readyState === 'open') channel.send('ok');
        } else if (push && m.data instanceof ArrayBuffer) {
          push(m.data);
        }
      };
    };

    // 中转直传：手机在 offer 里带了口令 → 后台线程去连 NAS 中转（建不起来手机会超时退回上面的直传）
    if (isRelayToken(msg.relay)) {
      void this.startRelay(peer, msg.relay, ctx, gain).catch((e) => console.warn('voice: 中转直传建不起来，手机会退回直传', e));
    }

    pc.ontrack = (ev) => {
      const stream = ev.streams[0] ?? new MediaStream([ev.track]);
      sink.srcObject = stream;
      void sink.play().catch(() => undefined);
      // 低延迟：把抖动缓冲压到最小（不支持的浏览器忽略；Tizen 老内核大概率不支持）
      const receiver = ev.receiver as any;
      try {
        if ('jitterBufferTarget' in receiver) receiver.jitterBufferTarget = 0;
        if ('playoutDelayHint' in receiver) receiver.playoutDelayHint = 0;
      } catch {
        /* 忽略 */
      }
      void ctx.resume().catch(() => undefined);
      peer.source = ctx.createMediaStreamSource(stream);
      peer.source.connect(gain);
    };
    pc.onconnectionstatechange = () => {
      const live = pc.connectionState === 'connected';
      if (peer.live !== live) {
        peer.live = live;
        this.emit();
      }
      // failed / closed 时丢掉，手机侧会重新发 offer
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        if (this.peers.get(peer.id) === peer) this.closePeer(peer.id);
      }
    };

    try {
      await pc.setRemoteDescription({ type: 'offer', sdp: msg.sdp });
      const answer = await pc.createAnswer();
      await pc.setLocalDescription({ type: 'answer', sdp: tuneOpusSdp(answer.sdp ?? '') });
      await waitIceComplete(pc);
      if (this.peers.get(sender.peer) !== peer) return; // 等待期间被新连接顶掉
      sender.send({ t: 'voice-sig', k: 'answer', gen: msg.gen, sdp: pc.localDescription?.sdp });
    } catch (e) {
      console.warn('voice: 建立接收失败', e);
      this.closePeer(sender.peer);
    }
  };

  /** 这部手机的播放节点（直传 / 中转共用），第一次要用时才建并接到本人增益上 */
  private ensurePlayer = (peer: Peer, ctx: AudioContext, gain: GainNode) =>
    (peer.player ??= createPcmPlayer(ctx, (stats) => (peer.pcmStats = stats)).then((player) => {
      if (this.peers.get(peer.id) === peer) {
        player.node.connect(gain);
        peer.pcmNode = player.node;
      }
      return player;
    }));

  private getRelayWorker = () => {
    if (this.relayWorker === undefined) {
      try {
        const worker = createRelayWorker(RELAY_RX_WORKER);
        worker.onmessage = (e) => {
          const entry = this.relayPeers.get(e.data?.id);
          if (!entry) return;
          if (e.data.hello) entry.peer.relayLive = true;
          else if (typeof e.data.netGap === 'number') entry.peer.netGap = e.data.netGap;
          else if (e.data.frame instanceof ArrayBuffer) entry.push(e.data.frame); // 只有递不进端口时才走这里
        };
        this.relayWorker = worker;
      } catch (e) {
        console.warn('voice: 这台电视起不了 Worker，不用中转直传', e);
        this.relayWorker = null;
      }
    }
    return this.relayWorker;
  };

  /** 中转直传：播放节点就绪 → 给它接一个直通 Worker 的端口 → 让 Worker 去连中转（连上后才会回手机 ok） */
  private startRelay = async (peer: Peer, token: string, ctx: AudioContext, gain: GainNode) => {
    const worker = this.getRelayWorker();
    if (!worker) return;
    const player = await this.ensurePlayer(peer, ctx, gain);
    if (this.peers.get(peer.id) !== peer) return;
    const channel = new MessageChannel();
    const direct = await player.attachPort(channel.port1);
    if (this.peers.get(peer.id) !== peer) return;
    const id = `${peer.id}#${peer.gen}`;
    peer.relayId = id;
    peer.relayPath = direct ? 'worker' : 'main';
    this.relayPeers.set(id, { peer, push: player.push });
    const url = relayUrl(token, 'tv');
    const volume = this.nativeGain(peer.id);
    if (direct) worker.postMessage({ cmd: 'open', id, url, gain: volume, port: channel.port2 }, [channel.port2]);
    else worker.postMessage({ cmd: 'open', id, url, gain: volume });
  };

  public closePeer = (id: string, notify = true) => {
    const peer = this.peers.get(id);
    if (!peer) return;
    this.peers.delete(id);
    if (peer.relayId) {
      this.relayPeers.delete(peer.relayId);
      this.relayWorker?.postMessage({ cmd: 'close', id: peer.relayId });
    }
    try {
      peer.source?.disconnect();
      peer.pcmNode?.disconnect();
      peer.pc.ondatachannel = null;
      peer.gain?.disconnect();
      peer.analyser?.disconnect();
      peer.sink.srcObject = null;
      peer.pc.ontrack = null;
      peer.pc.onconnectionstatechange = null;
      peer.pc.close();
    } catch {
      /* 忽略 */
    }
    if (notify) this.emit();
  };

  /** 调试 / 验证：某部手机当前的信号电平（0–1 的 RMS），没有则 null */
  public getLevel = (id?: string): number | null => {
    const peers = id ? [this.peers.get(id)] : [...this.peers.values()];
    let max: number | null = null;
    peers.forEach((p) => {
      if (!p?.analyser) return;
      const data = new Float32Array(p.analyser.fftSize);
      p.analyser.getFloatTimeDomainData(data);
      const rms = Math.sqrt(data.reduce((s, v) => s + v * v, 0) / data.length);
      max = Math.max(max ?? 0, rms);
    });
    return max;
  };

  /** 调试 / 验证：某部手机人声通道当前的增益值 */
  public getPeerGain = (id: string): number | null => this.peers.get(id)?.gain?.gain.value ?? null;

  public getPeerIds = () => [...this.peers.keys()];
  public getContext = () => this.ctx;
}

const voiceReceiver = new VoiceReceiver();
// 调试入口（控制台 / 自动化验证用）
if (typeof window !== 'undefined') (window as any).__tvlabVoice = voiceReceiver;
export default voiceReceiver;
