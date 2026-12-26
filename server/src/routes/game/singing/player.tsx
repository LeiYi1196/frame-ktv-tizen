import {
  ComponentProps,
  RefAttributes,
  RefObject,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';

import { milliseconds, seconds, SingSetup, Song } from '~/interfaces';
import VideoPlayer, { VideoPlayerRef, VideoState } from '~/modules/elements/video-player/index';
import useKeyboard from '~/modules/hooks/use-keyboard';
import useKeyboardHelp from '~/modules/hooks/use-keyboard-help';
import { PlayerNumber } from '~/modules/players/player-number';
import { useVideoPlayer } from '~/routes/game/singing/hooks/use-video-player';
import { cn } from '~/utils/cn';

import GameState from '../../../modules/game-engine/game-state/game-state';
import RemoteMicServer from '~/modules/remote-mic/network/server';
import events from '~/modules/game-events/game-events';
import { useEventEffect } from '~/modules/game-events/hooks';
import { usePitchShift, stepPitchShift, setPitchShift } from '~/modules/audio/pitch-shift';
import { getStemMode, setStemMode, getStemUrlSync } from '~/modules/audio/stems';
import PauseMenu from './game-overlay/components/pause-menu';
import GameOverlay from './game-overlay/game-overlay';

interface Props extends Omit<ComponentProps<'div'>, 'ref'>, RefAttributes<PlayerRef> {
  singSetup: SingSetup;
  song: Song;
  width: number;
  height: number;
  autoplay?: boolean;
  showControls?: boolean;
  onCurrentTimeUpdate?: (newTime: milliseconds) => void;
  onSongEnd?: () => void;
  onNext?: () => void;
  onQuit?: () => void; // TVLab：暂停菜单「退出」直接回点歌页
  onStatusChange?: (status: VideoState) => void;
  onVideoDurationLoad?: (duration: seconds) => void;

  effectsEnabled?: boolean;
  pauseMenu?: boolean;
  restartSong?: () => void;
  /** Online mode: only the host gets the skip-intro prompt. */
  skipIntroEnabled?: boolean;
  /** Online mode: routes the skip through the room server so it applies to everyone. */
  onSkipIntro?: (targetTimeSec: number) => void;
  /** Online mode: who leads the room, for the first-place medal — see GameOverlay's prop. */
  leadingPlayerNumber?: PlayerNumber | null;
}

export interface PlayerRef {
  play: () => void;
  pause: () => void;
  seekTo: (time: number) => void;
  setPlaybackSpeed: (speed: number) => void;
  getCurrentTime: () => Promise<milliseconds>;
  getDuration?: () => seconds;
}

function usePlayerSetDuration(
  playerRef: RefObject<VideoPlayerRef | null>,
  currentStatus: VideoState,
  onVideoDurationLoad?: (duration: seconds) => void,
) {
  const [duration, setDuration] = useState<seconds>(0);
  useEffect(() => {
    if (playerRef.current && currentStatus === VideoState.PLAYING && duration === 0) {
      playerRef.current.getDuration().then((dur: number) => {
        setDuration(dur);
        GameState.setDuration(dur);
        onVideoDurationLoad?.(dur);
      });
    }
  }, [duration, playerRef, currentStatus, onVideoDurationLoad]);

  return duration;
}

function Player({
  song,
  width,
  height,
  autoplay = true,
  showControls = false,
  onCurrentTimeUpdate,
  onSongEnd,
  onQuit,
  onNext,
  onStatusChange,
  onVideoDurationLoad,
  effectsEnabled = true,
  singSetup,
  restartSong,
  pauseMenu = false,
  skipIntroEnabled = true,
  onSkipIntro,
  leadingPlayerNumber,
  ref,
  ...restProps
}: Props) {
  'use no memo'; // React Compiler: none of GameOverlay's props tick every frame (score comes from GameState, read at render time), so the compiler memoizes the <GameOverlay> element across renders and the score display never updates.
  const player = useRef<VideoPlayerRef | null>(null);
  const [pauseMenuVisible, setPauseMenuVisible] = useState(false);
  // 菜单显示与播放暂停分开：打开调音不打断演唱。
  const [paused, setPaused] = useState(false);
  const pitch = usePitchShift();
  const togglePlayback = () => {
    if (paused) player.current?.playVideo();
    else player.current?.pauseVideo();
    setPaused(!paused);
  };
  useEventEffect(events.remoteControlActivated, (name) => {
    if (name === 'playback-toggle') togglePlayback();
    if (name === 'playback-menu') setPauseMenuVisible(true);
    // 手机控制直接驱动播放器，不打开电视菜单，也不强制暂停。
    if (name === 'ktv-next') onNext?.();
    if (name === 'ktv-restart') restartSong?.();
    if (name === 'ktv-original' && getStemUrlSync(song.id)) setStemMode(getStemMode() === 'orig' ? 'inst' : 'orig');
    if (pitch.available) {
      if (name === 'ktv-pitch-up') stepPitchShift(1);
      if (name === 'ktv-pitch-down') stepPitchShift(-1);
      if (name === 'ktv-pitch-reset') setPitchShift(0);
    }
  });
  useEffect(() => {
    const toggle = () => togglePlayback();
    window.addEventListener('ktv-toggle-playback', toggle);
    return () => window.removeEventListener('ktv-toggle-playback', toggle);
  }, [paused]);
  useEffect(() => {
    RemoteMicServer.publish('playback-state', { id: song.id, title: song.title, artist: song.artist, paused, pitch: pitch.shift, pitchAvailable: pitch.available });
  }, [song.id, song.title, song.artist, paused, pitch.shift, pitch.available]);
  useEffect(() => () => RemoteMicServer.publish('playback-state', undefined), []);

  const { className, ...containerProps } = restProps;

  const updateGameState = useCallback(
    (time: milliseconds) => {
      onCurrentTimeUpdate?.(time);
      GameState.setCurrentTime(time);
      GameState.update();
    },
    [onCurrentTimeUpdate],
  );

  const [currentStatus, setCurrentStatus] = useVideoPlayer(player, updateGameState);

  useEffect(() => {
    GameState.setSong(song);
    GameState.setSingSetup(singSetup);

    return () => {
      GameState.resetSingSetup();
    };
  }, [song, singSetup]);

  const duration = usePlayerSetDuration(player, currentStatus, onVideoDurationLoad);

  useImperativeHandle(ref, () => ({
    seekTo: (time: seconds) => player.current!.seekTo(time),
    setPlaybackSpeed: (speed: number) => player.current!.setPlaybackSpeed(speed),
    play: () => player.current!.playVideo(),
    pause: () => player.current!.pauseVideo(),
    getCurrentTime: async () => ((await player.current?.getCurrentTime()) ?? 0) * 1000,
    getDuration: () => duration,
  }));

  const onStateChangeCallback = useCallback(
    (state: VideoState) => {
      setCurrentStatus(state);
      if (state === VideoState.PAUSED) setPaused(true);
      if (state === VideoState.PLAYING) setPaused(false);
      onStatusChange?.(state);
    },
    [setCurrentStatus, onStatusChange],
  );

  const isPauseMenuAvailable = pauseMenu;

  const openPauseMenu = () => {
    setPauseMenuVisible(true);
  };

  const closePauseMenu = () => {
    setPauseMenuVisible(false);
  };

  const togglePauseMenu = () => {
    if (pauseMenuVisible) {
      closePauseMenu();
    } else {
      openPauseMenu();
    }
  };
  useKeyboard(
    {
      back: togglePauseMenu,
    },
    isPauseMenuAvailable,
    [pauseMenuVisible, paused],
  );

  const help = useMemo(
    () => ({
      back: 'Pause Menu',
    }),
    [],
  );
  useKeyboardHelp(help, effectsEnabled);
  return (
    <div className={cn('relative', className)} {...containerProps}>
      <PauseMenu onNext={onNext} paused={paused} onTogglePlayback={togglePlayback} onExit={onQuit ?? onSongEnd} onResume={closePauseMenu} onRestart={restartSong!} open={pauseMenuVisible} />
      {currentStatus !== VideoState.UNSTARTED && (
        <div
          className="pointer-events-none absolute inset-0 z-10 bg-black/20"
          style={{
            width: `${width}px`,
            height: `${height}px`,
          }}>
          <GameOverlay
            isPauseMenuVisible={pauseMenuVisible}
            playbackPaused={paused}
            onOpenPauseMenu={openPauseMenu}
            effectsEnabled={effectsEnabled}
            duration={duration}
            currentStatus={currentStatus}
            song={song}
            width={width}
            height={height}
            onSongEnd={onSongEnd}
            playerSetups={singSetup.players}
            videoPlayerRef={player}
            skipIntroEnabled={skipIntroEnabled}
            onSkipIntro={onSkipIntro}
            leadingPlayerNumber={leadingPlayerNumber}
          />
        </div>
      )}
      <div className="h-full overflow-hidden">
        <VideoPlayer
          ref={player}
          songId={song.id}
          video={song.video}
          width={width}
          height={height}
          controls={showControls}
          autoplay={autoplay}
          disablekb={process.env.NODE_ENV !== 'development'}
          volume={song.manualVolume}
          startAt={song.videoGap ?? 0}
          onStateChange={onStateChangeCallback}
        />
        {currentStatus === VideoState.PLAYING && (
          <div
            className="absolute top-1/2 left-0 h-8 w-8 -translate-y-1/2 bg-black opacity-0"
            data-test="make-song-go-fast"
            onClick={() => {
              player.current?.setPlaybackSpeed(2);
            }}
          />
        )}
      </div>
    </div>
  );
}

export default Player;
