// 手机当话筒用的一页：大字歌词 + 大按钮。按翻转按钮整页转 180°，倒着拿时话筒那头朝上。
import { PointerEvent, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { formatShift, PITCH_MAX, PITCH_MIN } from '~/modules/audio/pitch-shift';
import { getStemUrlSync, loadStemIndex } from '~/modules/audio/stems';
import { Icon } from '~/modules/elements/akui/icon';
import styles from '~/modules/game-engine/drawing/styles';
import SimplifiedMic from '~/modules/game-engine/input/simplified-mic';
import events from '~/modules/game-events/game-events';
import { useEventEffect } from '~/modules/game-events/hooks';
import { isRecordEnabled, isRecording, setRecordEnabled, subscribeRecorder } from '~/modules/recording/recorder';
import { serverRpc } from '~/modules/remote-mic/network/client';
import { useSubscription } from '~/modules/remote-mic/network/client/hooks/use-subscription';
import vibrate from '~/modules/utils/vibrate';
import { MIC_VOLUME_MAX } from '~/modules/voice/voice-protocol';
import usePermissions from '~/routes/remote-mic/hooks/use-permissions';
import { getMyVoice, setMyVoice } from '~/routes/remote-mic/mix-panel';
import { useQueueSnapshot } from '~/routes/remote-mic/panels/remote-song-list/remote-queue';
import { useMics } from '~/routes/remote-mic/panels/remote-song-list/sing-mode-sheet';
import type { StageLineMessage } from '~/routes/tv/stage/stage-renderer';

import { charSpan, fontVw } from './lyric-timing';
import './recordings.css';

const HOLD_MS = 700;

/** 一行歌词，逐字变色全交给 CSS 动画；电视换行 / 暂停 / 跳转都会重发，换 key 重来 */
function LyricLine({ line, paused }: { line: StageLineMessage; paused: boolean }) {
  let at = 0;
  // 英文按单词折行，中文随处可折
  const words = line.text.split(/(\s+)/).map((word) => {
    const from = at;
    at += word.length;
    return { word, from };
  });
  return (
    <div className="phn-line" style={{ fontSize: `${fontVw(line.text)}cqw` }} data-test="phone-lyric">
      {words.map(({ word, from }) => (
        <span key={from} style={/^[\x21-\u024f]+$/.test(word) ? { whiteSpace: 'nowrap' } : undefined}>
          {[...word].map((ch, i) => {
            const [a, b] = charSpan(line.marks, from + i, from + i + 1);
            return (
              <i
                key={i}
                style={{
                  animationDelay: `${line.startsIn + a}ms`,
                  animationDuration: `${Math.max(1, b - a)}ms`,
                  animationPlayState: paused ? 'paused' : 'running',
                }}>
                {ch}
              </i>
            );
          })}
        </span>
      ))}
    </div>
  );
}

/** 话筒音量：一排竖条，中间高两边低，直接改 transform，不经过 React */
const BARS = Array.from({ length: 21 }, (_, i) => 1 - Math.abs(i - 10) / 13);
function MicMeter() {
  const box = useRef<HTMLDivElement>(null);
  const [on, setOn] = useState(() => !!SimplifiedMic.getStream());
  useEventEffect(events.micMonitoringStarted, () => setOn(true));
  useEventEffect(events.micMonitoringStopped, () => setOn(false));
  useEffect(() => {
    let level = 0;
    let last = 0;
    return SimplifiedMic.addListener((_freq, volume) => {
      const now = performance.now();
      if (now - last < 50 || !box.current) return;
      last = now;
      level = Math.max(Math.min(1, Math.sqrt(volume) * 2.2), level * 0.8);
      [...box.current.children].forEach((bar, i) => {
        (bar as HTMLElement).style.transform =
          `scaleY(${(0.08 + level * BARS[i] * (0.75 + 0.25 * Math.sin(now / 90 + i * 1.7))).toFixed(3)})`;
      });
    });
  }, []);
  if (!on)
    return (
      <button className="phn-micoff" onClick={() => void SimplifiedMic.startMonitoring()} data-test="phone-mic-on">
        <Icon icon="ic:baseline-mic" size={6} /> 话筒没开，点这里打开
      </button>
    );
  return (
    <div className="phn-meter" ref={box} data-test="phone-meter">
      {BARS.map((_, i) => (
        <b key={i} />
      ))}
    </div>
  );
}

/** 按住才生效，防止唱歌时误碰 */
function HoldButton({ label, onDone, disabled }: { label: string; onDone: () => void; disabled?: boolean }) {
  const [holding, setHolding] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const stop = () => {
    clearTimeout(timer.current);
    setHolding(false);
  };
  const start = (e: PointerEvent) => {
    if (disabled) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setHolding(true);
    timer.current = setTimeout(() => {
      stop();
      vibrate(60);
      onDone();
    }, HOLD_MS);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <button
      className={`phn-big phn-hold ${holding ? 'holding' : ''}`}
      disabled={disabled}
      onPointerDown={start}
      onPointerUp={stop}
      onPointerCancel={stop}
      onContextMenu={(e) => e.preventDefault()}
      data-test="phone-next">
      <Icon icon="ic:baseline-skip-next" size={8} />
      <span>{holding ? '别松手…' : label}</span>
    </button>
  );
}

function Stepper({
  label,
  value,
  onStep,
  down,
  up,
  test,
}: {
  label: string;
  value: string;
  onStep: (d: 1 | -1) => void;
  down: boolean;
  up: boolean;
  test: string;
}) {
  return (
    <div className="phn-step" data-test={test}>
      <button disabled={!down} onClick={() => onStep(-1)} aria-label={`${label}减`}>
        <Icon icon="ic:baseline-remove" size={7} />
      </button>
      <div>
        <small>{label}</small>
        <strong>{value}</strong>
      </div>
      <button disabled={!up} onClick={() => onStep(1)} aria-label={`${label}加`}>
        <Icon icon="ic:baseline-add" size={7} />
      </button>
    </div>
  );
}

interface Props {
  rotate: boolean;
  onFlip: () => void;
  onLeave: () => void;
  /** 电视在等这部手机，但浏览器要求点一下才能开麦 */
  needTap: boolean;
  onTap: () => void;
}

export default function MicView({ rotate, onFlip, onLeave, needTap, onTap }: Props) {
  const playback = useSubscription('playback-state');
  const lines = useSubscription('stage-lines');
  const mix = useSubscription('mix-state');
  const queue = useQueueSnapshot();
  const { me } = useMics();
  const canWrite = usePermissions() === 'write';
  const [voice, setVoice] = useState(getMyVoice);
  const [error, setError] = useState('');

  const send = (name: string) =>
    serverRpc.input
      .activateControl(name)
      .then(() => setError(''))
      .catch(() => setError('没发到电视，再点一次'));

  const number = me?.number ?? null;
  const color = number === null ? '#ff6b8a' : styles.colors.players[number].text;
  const line = lines?.find((l) => number !== null && l.players.includes(number)) ?? lines?.[0];
  const pitch = playback?.pitch ?? 0;
  const next = queue.items[0];
  const recordOn = useSyncExternalStore(subscribeRecorder, isRecordEnabled);
  const recording = useSyncExternalStore(subscribeRecorder, isRecording);
  const [, setStemsLoaded] = useState(false);
  useEffect(() => void loadStemIndex().then(() => setStemsLoaded(true)), []);
  // 没有伴奏的歌合不出成品
  const cantRecord = !!playback && getStemUrlSync(playback.id) === null;

  return (
    <div
      className={`phn-mic ${rotate ? 'flip' : ''}`}
      style={{ '--me': color } as React.CSSProperties}
      data-test="phone-mic"
      data-flipped={rotate}>
      <MicMeter />
      <header>
        <div>
          <b>{playback?.title ?? (next ? `下一首：${next.title}` : '还没点歌')}</b>
          <span>{playback ? playback.artist : next ? next.artist : '按「点歌」去选歌'}</span>
          {recording && (
            <span className="rec-live" data-test="phone-rec-live">
              正在录
            </span>
          )}
        </div>
        <button className="phn-leave" onClick={onLeave} data-test="phone-leave">
          <Icon icon="ic:baseline-library-music" size={5} /> 点歌
        </button>
        <button onClick={onFlip} aria-label="翻转画面" data-test="phone-flip">
          <Icon icon="ic:baseline-screen-rotation" size={6} />
        </button>
      </header>

      <main>
        {needTap ? (
          <button className="phn-go" onClick={onTap} data-test="ready-button">
            准备好了
          </button>
        ) : !playback ? (
          <button
            className="phn-go"
            disabled={!canWrite || !next}
            onClick={() => void send('ktv-start')}
            data-test="phone-start">
            开始唱
          </button>
        ) : playback.phase === 'intro' ? (
          <button
            className="phn-go ghost"
            disabled={!canWrite}
            onClick={() => void send('ktv-skip')}
            data-test="phone-skip">
            跳过前奏
          </button>
        ) : line ? (
          <>
            <LyricLine key={`${line.text}|${line.startsIn}|${playback.paused}`} line={line} paused={playback.paused} />
            {line.next && <p>{line.next}</p>}
          </>
        ) : (
          <p>歌词在电视上</p>
        )}
        {error && <em role="alert">{error}</em>}
      </main>

      <footer>
        <div className="phn-pair">
          <button
            className="phn-big"
            disabled={!canWrite || !playback}
            onClick={() => void send('playback-toggle')}
            data-test="phone-pause">
            <Icon icon={playback?.paused ? 'ic:baseline-play-arrow' : 'ic:baseline-pause'} size={8} />
            <span>{playback?.paused ? '继续' : '暂停'}</span>
          </button>
          <HoldButton label="按住切歌" disabled={!canWrite || !playback} onDone={() => void send('ktv-next')} />
        </div>
        <Stepper
          label="我的声音"
          value={`${voice}%`}
          test="phone-voice"
          down={voice > 0}
          up={voice < MIC_VOLUME_MAX}
          onStep={(d) => {
            const v = Math.min(MIC_VOLUME_MAX, Math.max(0, voice + d * 10));
            setVoice(v);
            setMyVoice(v);
          }}
        />
        <Stepper
          label="升降调"
          value={playback && !playback.pitchAvailable ? '这首不能调' : formatShift(pitch)}
          test="phone-pitch"
          down={canWrite && !!playback?.pitchAvailable && pitch > PITCH_MIN}
          up={canWrite && !!playback?.pitchAvailable && pitch < PITCH_MAX}
          onStep={(d) => void send(d > 0 ? 'ktv-pitch-up' : 'ktv-pitch-down')}
        />
        <div className="phn-pair small">
          <button
            disabled={!canWrite || !playback || !mix?.stems}
            onClick={() => void send('ktv-original')}
            data-test="phone-original">
            原唱{mix?.stems && mix.mode === 'orig' ? '：开' : '：关'}
          </button>
          <button disabled={!canWrite || !playback} onClick={() => void send('ktv-restart')} data-test="phone-restart">
            从头唱
          </button>
          <button disabled={cantRecord} onClick={() => setRecordEnabled(!recordOn)} data-test="phone-record">
            {cantRecord ? '这首不能录' : `录音：${recordOn ? '开' : '关'}`}
          </button>
        </div>
      </footer>
    </div>
  );
}
