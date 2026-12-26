// TVLab（2026-11-09）：手机「混音」面板。唱歌条里的「🎚 混音」按钮展开，暂停页顶部也有同一块。
// 四条滑块：
//   伴奏音量     —— 电视全局（乘在伴奏 / 导唱 / 原唱两路 <audio> 上），电视记住；没有音轨的歌（YouTube 原声）置灰
//   人声比例     —— 电视全局，只乘主唱那路；只在导唱 / 原唱模式有意义，伴奏模式 / 没音轨时置灰
//   我的人声     —— 只管自己这部手机传到电视的人声（RPC mix.setMyVoice 按 senderId），手机 localStorage 记住并在重连后重发
//   人声回放总量 —— 就是设置页「人声回放」里的电视回放音量（同一份 voice-state，两处同步）
// 电视遥控器的音量键仍是电视总音量（master-volume），与这里相乘，互不冲突。
import { useEffect, useState } from 'react';

import SimplifiedMic from '~/modules/game-engine/input/simplified-mic';
import { serverRpc } from '~/modules/remote-mic/network/client';
import { useSubscription } from '~/modules/remote-mic/network/client/hooks/use-subscription';
import { EchoResult, measureEcho, packEnvelope } from '~/modules/voice/voice-latency-test';
import { MIC_VOLUME_MAX, VOICE_BUILD, VOICE_VOLUME_MAX } from '~/modules/voice/voice-protocol';
import voiceSender, { VoiceSendStatus } from '~/modules/voice/voice-sender';

const MY_VOICE_KEY = 'tvlab-mix-my-voice';

export const getMyVoice = (): number => {
  try {
    const v = Number(localStorage.getItem(MY_VOICE_KEY));
    return localStorage.getItem(MY_VOICE_KEY) === null || !Number.isFinite(v) ? 100 : v;
  } catch {
    return 100;
  }
};
/** 把本机记住的人声音量发给电视（连上 / 重连 / 面板挂载时调；电视只在内存里记） */
export const syncMyVoice = () => void serverRpc.mix.setMyVoice(getMyVoice()).catch(() => undefined);
export const setMyVoice = (pct: number) => {
  try {
    localStorage.setItem(MY_VOICE_KEY, String(pct));
  } catch {
    /* 忽略 */
  }
  syncMyVoice();
};

function Slider(props: { label: string; value: number; max?: number; disabled?: boolean; hint?: string; test: string; onChange: (v: number) => void }) {
  const { label, value, max = 100, disabled, hint, test, onChange } = props;
  return (
    <div className={`mb-3 ${disabled ? 'opacity-40' : ''}`}>
      <div className="flex justify-between text-base">
        <span>{label}</span>
        <strong data-test={`${test}-value`}>{value}%</strong>
      </div>
      <input
        type="range"
        min={0}
        max={max}
        step={5}
        value={value}
        disabled={disabled}
        data-test={test}
        className="w-full accent-[#ff375f]"
        onChange={(e) => onChange(Number(e.target.value))}
      />
      {hint && <div className="text-sm text-white/60">{hint}</div>}
    </div>
  );
}

const VOICE_STATUS: Record<VoiceSendStatus, string> = {
  off: '电视不会放出你的声音',
  connecting: '连接电视中…',
  on: '有啸叫就关掉或调低',
  error: '连接失败，正在重试…',
};

// 混音面板里的「我的声音从电视放出」快捷开关（和设置页同一个开关；默认开）
function VoiceMonitorQuick() {
  const [enabled, setEnabled] = useState(voiceSender.isEnabled);
  const [status, setStatus] = useState<VoiceSendStatus>(voiceSender.getStatus);
  useEffect(() => voiceSender.addListener(setStatus), []);
  const diag = useSubscription('voice-state')?.diag;
  return (
    <div className="mb-3 text-base" data-test="mix-voice-quick">
      <button
        type="button"
        className="rounded-lg bg-white/20 px-3 py-1"
        data-test="mix-voice-toggle"
        onClick={() => {
          voiceSender.setEnabled(!enabled);
          setEnabled(!enabled);
        }}>
        我的声音从电视放出：{enabled ? '开' : '关'}
      </button>
      <div className="text-sm text-white/60" data-test="mix-voice-status">
        {VOICE_STATUS[enabled ? status : 'off']}
      </div>
      <details><summary className="text-sm text-white/50">测延迟</summary>
      {enabled && diag && (
        <div className="mt-1 text-sm text-white/50" data-test="mix-voice-diag">
          延迟检测：手机版本 {VOICE_BUILD} · 手机发送 {voiceSender.getModeLabel()} · {diag}
        </div>
      )}
      {enabled && <LatencyTest diag={diag} />}
      </details>
    </div>
  );
}

const LATENCY_HINT = '先暂停歌曲，把手机举到电视喇叭前，点按钮后拍一下手';

// 每次测完把结果和现场数据发到 NAS 记一行（/stems/voice-diag），省得靠截图对数。
// 只有数字和幅度包络（每 1.45ms 一个音量值），没有声音内容。发不出去不影响测试。
const reportLatencyTest = (result: EchoResult, env: Float32Array, dtMs: number, extra: Record<string, unknown>) => {
  try {
    const ctx = SimplifiedMic.getContext() as (AudioContext & { outputLatency?: number }) | null;
    const track = SimplifiedMic.getStream()?.getAudioTracks()[0];
    const body = JSON.stringify({
      build: VOICE_BUILD,
      result,
      raw: SimplifiedMic.isRawCapture(),
      mode: voiceSender.getModeLabel(),
      phone: {
        sampleRate: ctx?.sampleRate,
        baseLatency: ctx?.baseLatency,
        outputLatency: ctx?.outputLatency,
        track: track?.getSettings?.(),
        ua: navigator.userAgent,
      },
      ...extra,
      dtMs,
      env: packEnvelope(env),
    });
    void fetch('/stems/voice-diag', { method: 'POST', body, headers: { 'Content-Type': 'application/json' } }).catch(() => undefined);
  } catch {
    /* 只是日志，忽略 */
  }
};

// 拍手测延迟（见 voice-latency-test.ts）：量「拍手 → 电视放出拍手」的真实间隔，每次改动后可以对比
function LatencyTest(props: { diag?: string }) {
  const [listening, setListening] = useState(false);
  const [message, setMessage] = useState('');
  const [history, setHistory] = useState<number[]>([]);
  const [raw, setRaw] = useState(SimplifiedMic.isRawCapture);
  const run = async () => {
    const ctx = SimplifiedMic.getContext();
    const stream = SimplifiedMic.getStream();
    if (!ctx || !stream) {
      setMessage('手机麦克风没开着：要在唱歌或暂停时测');
      return;
    }
    setListening(true);
    setMessage('');
    try {
      await serverRpc.voice.openForTest().catch(() => undefined); // 暂停时电视会静音人声，测的时候放开
      let captured: [Float32Array, number] | null = null;
      const result = await measureEcho(ctx, stream, 8000, (env, dtMs) => (captured = [env.slice(0), dtMs]));
      if (captured) reportLatencyTest(result, captured[0], captured[1], { tv: props.diag, myVoice: getMyVoice() });
      if (result.ok) {
        setHistory((h) => [...h, result.ms].slice(-3));
        setMessage('');
      } else if (result.reason === 'no-clap') {
        setMessage('没听到拍手，靠近手机再拍响一点');
      } else {
        setMessage('听到拍手了，但没听到电视放出来：把手机靠近电视喇叭，或把「我的人声」调大再试');
      }
    } catch {
      setMessage('这部手机测不了（不支持）');
    } finally {
      setListening(false);
    }
  };
  return (
    <div className="mt-2" data-test="mix-latency-test">
      <button
        type="button"
        className="rounded-lg bg-white/20 px-3 py-1"
        data-test="mix-latency-start"
        disabled={listening}
        onClick={() => void run()}>
        {listening ? '正在听…现在拍一下手' : '测一下延迟'}
      </button>
      {history.length > 0 && (
        <div className="mt-1" data-test="mix-latency-result">
          拍手 → 电视出声：<strong>{history[history.length - 1]}ms</strong>（低延迟采集{raw ? '开' : '关'}）
          {history.length > 1 && <span className="text-sm text-white/60">（前几次 {history.slice(0, -1).join(' / ')}）</span>}
        </div>
      )}
      <div className="text-sm text-white/60">{message || LATENCY_HINT}</div>
      <button
        type="button"
        className="mt-2 rounded-lg bg-white/20 px-3 py-1"
        data-test="mix-raw-capture"
        disabled={listening}
        onClick={() => {
          setRaw(!raw);
          setHistory([]); // 换了采集方式，之前的数不能混着比
          void SimplifiedMic.setRawCapture(!raw);
        }}>
        手机低延迟采集（试验）：{raw ? '开' : '关'}
      </button>
      <div className="text-sm text-white/60">关掉手机的回声消除和降噪，切换后再测一次对比；啸叫、断声或打分变怪就关回去</div>
    </div>
  );
}

export function MixPanel() {
  const mix = useSubscription('mix-state');
  const voice = useSubscription('voice-state');
  // 滑动时本地先动、不等电视回推（回推会有一拍延迟，滑块会抖）
  const [accomp, setAccomp] = useState<number | null>(null);
  const [ratio, setRatio] = useState<number | null>(null);
  const [mine, setMine] = useState(getMyVoice);
  const [total, setTotal] = useState<number | null>(null);
  useEffect(() => {
    setAccomp(null);
    setRatio(null);
  }, [mix?.accomp, mix?.vocalRatio]);
  useEffect(() => setTotal(null), [voice?.volume]);
  useEffect(() => syncMyVoice(), []);

  const hasStems = !!mix?.stems;
  const modeInst = mix?.mode === 'inst';
  return (
    <div className="typography rounded-xl bg-white/10 p-4" data-test="mix-panel">
      <div className="mb-2 text-lg font-bold">声音</div>
      <Slider
        label="伴奏音量"
        test="mix-accomp"
        value={accomp ?? mix?.accomp ?? 100}
        disabled={!hasStems}
        hint={hasStems ? undefined : '没在唱，或这首歌没有伴奏音轨'}
        onChange={(v) => {
          setAccomp(v);
          void serverRpc.mix.set({ accomp: v });
        }}
      />
      <Slider
        label="原唱音量"
        test="mix-ratio"
        value={ratio ?? mix?.vocalRatio ?? 100}
        disabled={!hasStems || modeInst}
        hint={hasStems && modeInst ? '打开原唱后才能调' : undefined}
        onChange={(v) => {
          setRatio(v);
          void serverRpc.mix.set({ vocalRatio: v });
        }}
      />
      <VoiceMonitorQuick />
      <Slider
        label="我的声音"
        test="mix-my-voice"
        value={mine}
        max={MIC_VOLUME_MAX}
        onChange={(v) => {
          setMine(v);
          setMyVoice(v);
        }}
      />
      <Slider
        label="所有人的声音"
        test="mix-voice-total"
        value={total ?? voice?.volume ?? 50}
        max={VOICE_VOLUME_MAX}
        disabled={!voice}
        onChange={(v) => {
          setTotal(v);
          void serverRpc.voice.setVolume(v);
        }}
      />
    </div>
  );
}
