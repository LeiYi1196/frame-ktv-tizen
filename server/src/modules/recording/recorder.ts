// 手机端录音：开着开关、这部手机在唱、这首歌有伴奏时自动录，歌结束后带着对时分段传给 NAS 合成
import { getStemUrlSync, loadStemIndex } from '~/modules/audio/stems';
import SimplifiedMic from '~/modules/game-engine/input/simplified-mic';
import events from '~/modules/game-events/game-events';
import client, { serverRpc } from '~/modules/remote-mic/network/client';
import storage from '~/modules/utils/storage';

import { buildSegments, Sample } from './segments';

const KEY = 'tvlab-record';
const POLL_MS = 1500;
const MIN_MS = 10_000;

export interface Recording {
  id: string;
  songId: string;
  title: string;
  artist: string;
  names: string[];
  at: number;
  sec: number;
  offsetMs: number;
  voice: number;
}
export type RecordEvent = { type: 'done'; recording: Recording } | { type: 'failed' };

type Clock = NonNullable<Awaited<ReturnType<typeof serverRpc.recording.clock>>>;
interface Take {
  clock: Clock;
  media: MediaRecorder;
  chunks: Blob[];
  samples: Sample[];
  startedAt: number | null;
  stopped: Promise<void>;
}

let take: Take | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let polling = false;
/** 已经交出去上传的歌：同一手机重传会覆盖，所以同一首不再录第二次 */
const done = new Set<string>();
const listeners = new Set<() => void>();
const eventListeners = new Set<(e: RecordEvent) => void>();
const emit = (e: RecordEvent) => eventListeners.forEach((l) => l(e));
const changed = () => listeners.forEach((l) => l());

export const isRecordEnabled = () => storage.local.getItem<boolean>(KEY) === true;
export const isRecording = () => take !== null;
export const subscribeRecorder = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
export const onRecordEvent = (l: (e: RecordEvent) => void) => {
  eventListeners.add(l);
  return () => void eventListeners.delete(l);
};

export const setRecordEnabled = (on: boolean) => {
  storage.local.setItem(KEY, on);
  if (!on) void finish();
  changed();
  void tick();
};

const upload = async (t: Take) => {
  await t.stopped;
  const segments = buildSegments(t.samples);
  if (segments.reduce((sum, s) => sum + s.dur, 0) < MIN_MS) return void done.delete(t.clock.recId);
  const { recId, songId, title, artist, pitch } = t.clock;
  const mic = client.getClientId();
  const name = storage.local.getItem<string>('remote_mic_name') || '朋友';
  const meta = encodeURIComponent(
    JSON.stringify({ mic, name, songId, title, artist, pitch, segments: segments.slice(-200) }),
  );
  const body = new Blob(t.chunks, { type: t.media.mimeType });
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(`/stems/rec/${recId}/track`, { method: 'POST', headers: { 'x-rec-meta': meta }, body });
      if (res.ok) return emit({ type: 'done', recording: await res.json() });
    } catch {
      /* 断网：下一轮再试 */
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  emit({ type: 'failed' });
};

function finish() {
  const t = take;
  if (!t) return;
  take = null;
  done.add(t.clock.recId);
  if (t.media.state !== 'inactive') t.media.stop();
  changed();
  return upload(t).catch(() => emit({ type: 'failed' }));
}

const begin = (clock: Clock, stream: MediaStream) => {
  const mimeType = ['audio/mp4', 'audio/webm;codecs=opus'].find((m) => MediaRecorder.isTypeSupported(m));
  const media = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 128_000 });
  const t: Take = {
    clock,
    media,
    chunks: [],
    samples: [],
    startedAt: null,
    // 麦克风被关掉时浏览器会自己停录，所以在开录时就挂好 stop
    stopped: new Promise((resolve) => media.addEventListener('stop', () => resolve())),
  };
  media.addEventListener('start', () => (t.startedAt = performance.now()));
  media.addEventListener('dataavailable', (e) => e.data.size && t.chunks.push(e.data));
  media.start(1000);
  take = t;
  changed();
};

/** 每 1.5 秒问一次电视：该开录、记样本，还是收尾 */
async function tick() {
  clearTimeout(timer);
  if (polling) return;
  polling = true;
  try {
    if (isRecordEnabled()) {
      const sent = performance.now();
      const clock = await serverRpc.recording.clock();
      const mid = (sent + performance.now()) / 2;
      if (take && clock?.recId !== take.clock.recId) void finish();
      if (take && clock) {
        take.clock = clock;
        if (take.startedAt !== null && sent >= take.startedAt)
          take.samples.push({ recMs: mid - take.startedAt, songMs: clock.t * 1000, playing: clock.playing });
      } else if (clock?.singing && !done.has(clock.recId) && isRecordEnabled()) {
        await loadStemIndex();
        const stream = SimplifiedMic.getStream();
        if (stream && getStemUrlSync(clock.songId)) begin(clock, stream);
      }
    }
  } catch {
    /* 暂时连不上电视：下一轮再问 */
  } finally {
    polling = false;
    clearTimeout(timer);
    if (running) timer = setTimeout(() => void tick(), POLL_MS);
  }
}

let running = false;
/** 手机主界面挂载时启动；返回停止函数 */
export const startRecorder = () => {
  running = true;
  const stopped = () => void finish();
  events.micMonitoringStopped.subscribe(stopped);
  void tick();
  return () => {
    running = false;
    clearTimeout(timer);
    events.micMonitoringStopped.unsubscribe(stopped);
    void finish();
  };
};
