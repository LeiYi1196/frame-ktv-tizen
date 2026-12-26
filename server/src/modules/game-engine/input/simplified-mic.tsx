import posthog from 'posthog-js';

import InputInterface from '~/modules/game-engine/input/interface';
import AubioStrategy from '~/modules/game-engine/input/mic-strategies/aubio';
import events from '~/modules/game-events/game-events';
import userMediaService from '~/modules/user-media/user-media-service';
import Listener from '~/modules/utils/listener';

// TVLab（2026-11-13）：「低延迟采集（试验）」开关，手机混音面板里切。
// 开 = 关掉回声消除和降噪：iOS 上这两项会让麦克风走通话处理通道，多出几十到上百毫秒。
// 上游注释说关了回声消除在 Chrome Mobile 上会断声，所以默认不开，只给人声回放测延迟时对比用。
const RAW_KEY = 'tvlab-mic-raw';
const readRaw = () => {
  try {
    return localStorage.getItem(RAW_KEY) === '1';
  } catch {
    return false;
  }
};

class SimplifiedMic extends Listener<[number, number]> implements InputInterface {
  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;

  private interval: ReturnType<typeof setInterval> | null = null;

  private frequencies: [number, number] = [0, 0];
  private volumes: [number, number] = [0, 0];

  private startedMonitoring = false;
  private recovering = false;

  constructor() {
    super();
    // 切回页面、点一下屏幕时检查（iOS 有时只在点按后才肯恢复声音）
    global.document?.addEventListener('visibilitychange', () => void this.recover());
    global.document?.addEventListener('pointerdown', () => void this.recover());
  }

  /** 麦克风轨道还活着、AudioContext 还在跑 */
  private isAlive = () => {
    const track = this.stream?.getAudioTracks()[0];
    return !!track && track.readyState === 'live' && !track.muted && this.context?.state === 'running';
  };

  /**
   * TVLab：iPhone 切走 App / 来电 / 锁屏会把麦克风停掉，但这里还以为开着，谁都不会重开，电视就没有人声。
   * 先试着恢复，半秒还不行就整个重开（打分和人声回放会跟着重新接上）。
   */
  private recover = async () => {
    // stream / context 有一个是空的 = 没开，或者正在开
    if (!this.startedMonitoring || !this.stream || !this.context || this.recovering) return;
    if (document.visibilityState !== 'visible' || this.isAlive()) return;
    this.recovering = true;
    try {
      void this.context.resume().catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 500));
      if (!this.startedMonitoring || this.isAlive()) return;
      await this.stopMonitoring();
      await this.startMonitoring();
    } finally {
      this.recovering = false;
    }
  };

  public startMonitoring = async () => {
    if (this.startedMonitoring) return void this.recover();
    this.startedMonitoring = true;

    try {
      this.stream = await userMediaService.getUserMedia({
        audio: {
          // echoCancellation is turned on because without it there is silence from the mic
          // every other second (possibly some kind of Chrome Mobile bug)
          echoCancellation: !readRaw(),
          noiseSuppression: !readRaw(),
          autoGainControl: false,
        },
        video: false,
      });
      try {
        this.context = new AudioContext({
          sampleRate: 44100,
        });

        const source = this.context.createMediaStreamSource(this.stream);

        const analyserCh0 = this.context.createAnalyser();
        analyserCh0.fftSize = 2048;
        analyserCh0.minDecibels = -100;
        source.connect(analyserCh0);
        this.stream.getAudioTracks()[0]?.addEventListener('ended', () => void this.recover());

        const strategy = new AubioStrategy();
        await strategy.init(this.context, analyserCh0.fftSize);

        this.interval = setInterval(async () => {
          const dataCh0 = new Float32Array(analyserCh0.fftSize);

          analyserCh0.getFloatTimeDomainData(dataCh0);
          const freq = await strategy.getFrequency(dataCh0);
          const volume = this.calculateVolume(dataCh0);

          this.frequencies = [freq, freq];

          this.volumes = [volume, volume];

          this.onUpdate(freq, volume);
        }, this.context.sampleRate / analyserCh0.fftSize);

        events.micMonitoringStarted.dispatch();
      } catch (e) {
        console.error(e);
        posthog.captureException(e);
      }
    } catch (e) {
      if (!(e instanceof Error) || e.name !== 'NotAllowedError') {
        posthog.captureException(e, { message: 'SimplifiedMic.startMonitoring' });
      }
      console.warn(e);
      this.startedMonitoring = false; // 没开成，留着 true 的话之后怎么点都不会再试
    }
  };

  public isRawCapture = readRaw;
  /** 切换「低延迟采集」；正在采集的话立刻重开麦克风让它生效（打分和人声回放会跟着重新接上） */
  public setRawCapture = async (raw: boolean) => {
    try {
      localStorage.setItem(RAW_KEY, raw ? '1' : '0');
    } catch {
      /* 忽略 */
    }
    if (this.startedMonitoring) {
      await this.stopMonitoring();
      await this.startMonitoring();
    }
  };

  // TVLab：语音回放复用打分用的同一路麦克风流（监听中才有）
  public getStream = () => (this.startedMonitoring ? this.stream : null);
  // TVLab：人声直传（voice-pcm.ts）在同一个 AudioContext 里采集 PCM
  public getContext = () => (this.startedMonitoring ? this.context : null);

  public getFrequencies = () => {
    return this.frequencies;
  };
  public getVolumes = () => this.volumes;
  public clearFrequencies = () => undefined;

  public stopMonitoring = async () => {
    if (!this.startedMonitoring) return;
    this.startedMonitoring = false;
    this.interval && clearInterval(this.interval);
    this.stream?.getTracks().forEach(function (track) {
      track.stop();
    });
    const context = this.context;
    // 立刻清掉：重开期间别让人声回放接到已经关掉的旧麦克风上
    this.stream = null;
    this.context = null;
    try {
      await context?.close();
    } catch (e) {
      console.log('MicInput.stoMonitoring error', e);
    }

    events.micMonitoringStopped.dispatch();
  };

  public getInputLag = () => 180;

  private calculateVolume(input: Float32Array) {
    let i;
    let sum = 0.0;
    for (i = 0; i < input.length; ++i) {
      sum += input[i] * input[i];
    }
    return Math.sqrt(sum / input.length);
  }
  public requestReadiness = () => Promise.resolve(true);

  public getStatus = () => 'ok' as const;
}

export default new SimplifiedMic();
