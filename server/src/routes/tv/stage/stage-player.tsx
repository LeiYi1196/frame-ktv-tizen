// TVLab 新播放页的外壳：接播放器 / 遥控器 / 手机指令；画面全在 stage-renderer.ts 里。
// React 只在状态真的变了（暂停、菜单、跳过提示）时渲染，唱歌过程中不渲染。
import { RefAttributes, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';

import { SingSetup, Song } from '~/interfaces';
import { formatShift, setPitchShift, stepPitchShift, usePitchShift } from '~/modules/audio/pitch-shift';
import { getStemMode, getStemUrlSync, setStemMode } from '~/modules/audio/stems';
import VideoPlayer, { VideoPlayerRef, VideoState } from '~/modules/elements/video-player/index';
import GameState from '~/modules/game-engine/game-state/game-state';
import events from '~/modules/game-events/game-events';
import { useEventEffect } from '~/modules/game-events/hooks';
import useKeyboard from '~/modules/hooks/use-keyboard';
import PlayersManager from '~/modules/players/players-manager';
import { setStageClock } from '~/modules/recording/stage-clock';
import RemoteMicServer from '~/modules/remote-mic/network/server';
import voiceReceiver from '~/modules/voice/voice-receiver';
import { InputLagSetting } from '~/routes/settings/settings-state';

import StageBackdrop from './stage-backdrop';
import StageMenu from './stage-menu';
import { StagePhase, StageRenderer } from './stage-renderer';
import './stage.css';

// 唱的时候电视上的语音助手「小元」不听，一停就恢复（homegrab 每 2 秒问一次 NAS）
const reportSinging = (on: boolean) =>
  void fetch(`/stems/ktv-singing${on ? '' : '?stop'}`, { method: 'POST', keepalive: true }).catch(() => undefined);

const SEEK_S = 10;
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export interface StagePlayerRef {
  play: () => void;
}

interface Props extends RefAttributes<StagePlayerRef> {
  song: Song;
  singSetup: SingSetup;
  width: number;
  height: number;
  onSongEnd: () => void;
  onNext: () => void;
  onQuit: () => void;
  onRestart: () => void;
  onPlaying: () => void;
}

export default function StagePlayer({
  song,
  singSetup,
  width,
  height,
  onSongEnd,
  onNext,
  onQuit,
  onRestart,
  onPlaying,
  ref,
}: Props) {
  const video = useRef<VideoPlayerRef | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const stage = useRef<StageRenderer | null>(null);
  const status = useRef<VideoState>(VideoState.UNSTARTED);
  const [paused, setPaused] = useState(false);
  const [started, setStarted] = useState(false);
  const [menu, setMenu] = useState(false);
  const [phase, setPhase] = useState<StagePhase>('singing');
  const [hint, setHint] = useState('');
  const pitch = usePitchShift();
  const shift = useRef(0);
  shift.current = pitch.available ? pitch.shift : 0;
  // 渲染器只建一次，回调用 ref 取最新的
  const callbacks = useRef({ onSongEnd, onPlaying });
  callbacks.current = { onSongEnd, onPlaying };

  useEffect(() => {
    GameState.setSong(song);
    GameState.setSingSetup(singSetup);
    void GameState.startInputMonitoring();
    RemoteMicServer.callAllClients('songStarted');
    const renderer = new StageRenderer(host.current!, song, {
      getTime: async () => Math.max(0, ((await video.current?.getCurrentTime()) ?? 0) * 1000 - InputLagSetting.get()),
      isPlaying: () => status.current === VideoState.PLAYING,
      onPhase: setPhase,
      onLines: (lines) => RemoteMicServer.publish('stage-lines', lines),
    });
    stage.current = renderer;
    return () => {
      renderer.destroy();
      stage.current = null;
      RemoteMicServer.publish('stage-lines', undefined);
      RemoteMicServer.publish('playback-state', undefined);
      void GameState.stopInputMonitoring();
      RemoteMicServer.callAllClients('songEnded');
      GameState.resetSingSetup();
    };
  }, [song, singSetup]);

  // 手机录音的歌曲时钟：每次挂载（重唱、下一首）换一个 recId
  useEffect(() => {
    const recId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(
      '',
    );
    setStageClock(async () => {
      const t = (await video.current?.getCurrentTime()) ?? 0;
      return {
        recId,
        t,
        playing: status.current === VideoState.PLAYING,
        pitch: shift.current,
        songId: song.id,
        title: song.title,
        artist: song.artist,
        singers: PlayersManager.getPlayers().map((p) => p.input.deviceId),
      };
    });
    return () => setStageClock(null);
  }, [song, singSetup]);

  const onState = useCallback((state: VideoState) => {
    status.current = state;
    if (state === VideoState.PLAYING) reportSinging(true);
    else if (state === VideoState.PAUSED || state === VideoState.ENDED) reportSinging(false);
    if (state === VideoState.PLAYING) {
      setPaused(false);
      setStarted(true);
      callbacks.current.onPlaying();
      void video.current?.getDuration().then((d: number) => GameState.setDuration(d));
    } else if (state === VideoState.PAUSED) setPaused(true);
    else if (state === VideoState.ENDED) callbacks.current.onSongEnd();
  }, []);

  useImperativeHandle(ref, () => ({ play: () => video.current?.playVideo() }), []);

  const toggle = () => (paused ? video.current?.playVideo() : video.current?.pauseVideo());
  const skip = () => {
    if (phase === 'intro') video.current?.seekTo(stage.current!.skipTarget);
    else if (phase === 'outro') onSongEnd();
  };

  const hintTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const showHint = (text: string) => {
    setHint(text);
    clearTimeout(hintTimer.current);
    hintTimer.current = setTimeout(() => setHint(''), 1500);
  };
  // 连按 / 按住时先累加，停手 0.25 秒再真正跳，免得电视反复重新缓冲
  const seekTarget = useRef<number | null>(null);
  const seekTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const seekBy = async (delta: number) => {
    const duration: number = (await video.current?.getDuration()) ?? 0;
    const now = seekTarget.current ?? (await video.current?.getCurrentTime()) ?? 0;
    if (!duration) return;
    // 最多快进到结尾前 5 秒，不会一下跳到唱完
    const to = Math.max(song.videoGap ?? 0, Math.min(Math.max(now, duration - 5), now + delta));
    seekTarget.current = to;
    showHint(`${delta > 0 ? '快进到' : '快退到'} ${clock(to)} / ${clock(duration)}`);
    clearTimeout(seekTimer.current);
    seekTimer.current = setTimeout(() => {
      seekTarget.current = null;
      video.current?.seekTo(to);
      stage.current?.seeked();
    }, 250);
  };
  useEffect(
    () => () => {
      clearTimeout(hintTimer.current);
      clearTimeout(seekTimer.current);
    },
    [],
  );
  const stepVoice = (dir: 1 | -1) => {
    const v = voiceReceiver.stepVolume(dir);
    showHint(v ? `话筒声音 ${v}%` : '话筒声音：关');
  };

  // 告诉 NAS「正在放歌」：没有视频的歌电视看不出在用，5 分钟没按遥控器会进屏保。开唱 / 暂停 / 唱完在 onState 里马上报
  useEffect(() => {
    const t = setInterval(() => {
      if (status.current === VideoState.PLAYING) reportSinging(true);
    }, 15_000);
    return () => {
      clearInterval(t);
      reportSinging(false);
    };
  }, []);

  // 暂停时电视不放人声，继续唱时立刻恢复
  useEffect(() => {
    voiceReceiver.setHeld(paused);
    return () => voiceReceiver.setHeld(false);
  }, [paused]);

  // 手机控制（ktv-*）直接驱动播放器，不打开电视菜单
  useEventEffect(events.remoteControlActivated, (name) => {
    if (name === 'playback-toggle') toggle();
    else if (name === 'playback-menu') setMenu(true);
    else if (name === 'ktv-next') onNext();
    else if (name === 'ktv-restart') onRestart();
    else if (name === 'ktv-skip') skip();
    else if (name === 'ktv-original' && getStemUrlSync(song.id))
      setStemMode(getStemMode() === 'orig' ? 'inst' : 'orig');
    else if (pitch.available) {
      if (name === 'ktv-pitch-up') stepPitchShift(1);
      else if (name === 'ktv-pitch-down') stepPitchShift(-1);
      else if (name === 'ktv-pitch-reset') setPitchShift(0);
    }
  });
  // 遥控器播放 / 暂停键（tv-home 里转成这个事件）
  useEffect(() => {
    const onKey = () => void toggle();
    window.addEventListener('ktv-toggle-playback', onKey);
    return () => window.removeEventListener('ktv-toggle-playback', onKey);
  });
  useKeyboard({ back: () => setMenu(true) }, !menu, [menu]);
  useKeyboard(
    {
      // 按住不放会连发，只认第一下
      accept: (e) => !e?.repeat && (paused || phase === 'singing' ? toggle() : skip()),
      left: () => void seekBy(-SEEK_S),
      right: () => void seekBy(SEEK_S),
      up: () => stepVoice(1),
      down: () => stepVoice(-1),
    },
    !menu && started,
    [paused, phase, song],
  );

  useEffect(() => {
    RemoteMicServer.publish('playback-state', {
      id: song.id,
      title: song.title,
      artist: song.artist,
      paused,
      phase,
      pitch: pitch.shift,
      pitchAvailable: pitch.available,
    });
  }, [song, paused, phase, pitch.shift, pitch.available]);

  const scale = Math.min(width / 1920, height / 1080);
  return (
    <div className="relative h-full overflow-hidden bg-black" data-test="stage" style={{ width, height }}>
      <VideoPlayer
        ref={video}
        songId={song.id}
        video={song.video}
        width={width}
        height={height}
        controls={false}
        autoplay={false}
        disablekb
        volume={song.manualVolume}
        startAt={song.videoGap ?? 0}
        onStateChange={onState}
        backdrop={<StageBackdrop songId={song.id} className="absolute inset-0 h-full w-full" />}
      />
      <div
        className="stg"
        style={{
          transform:
            scale === 1
              ? undefined
              : `translate(${(width - 1920 * scale) / 2}px, ${(height - 1080 * scale) / 2}px) scale(${scale})`,
        }}>
        <div className="stg-scrim" />
        <div className="stg-top">
          <div className="stg-song">
            <b>{song.title}</b>
            <span>
              {song.artist}
              {pitch.available && pitch.shift ? ` · ${formatShift(pitch.shift)} 半音` : ''}
            </span>
          </div>
        </div>
        <div ref={host} />
        {started && !paused && !hint && phase !== 'singing' && (
          <div className="stg-prompt" data-test="stage-skip">
            按<kbd>OK</kbd>
            {phase === 'intro' ? '跳过前奏' : '唱下一首'}
          </div>
        )}
        {started && paused && !menu && (
          <div className="stg-paused" data-test="stage-paused">
            已暂停
            <small>OK 继续 · ◀▶ 快退 / 快进 · ▲▼ 话筒声音 · 返回 菜单</small>
          </div>
        )}
        {hint && !menu && (
          <div className="stg-prompt" data-test="stage-hint">
            {hint}
          </div>
        )}
        {menu && (
          <StageMenu
            songId={song.id}
            paused={paused}
            onToggle={toggle}
            onNext={onNext}
            onRestart={onRestart}
            onQuit={onQuit}
            onClose={() => setMenu(false)}
          />
        )}
      </div>
    </div>
  );
}
