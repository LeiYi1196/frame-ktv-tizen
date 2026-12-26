// TVLab：一首歌的完整流程（开场 → 新播放页 → 结束）。
import { useEffect, useMemo, useRef, useState } from 'react';

import { SingSetup, SongPreview } from '~/interfaces';
import GameState from '~/modules/game-engine/game-state/game-state';
import styles from '~/modules/game-engine/drawing/styles';
import events from '~/modules/game-events/game-events';
import { useEventEffect } from '~/modules/game-events/hooks';
import useBlockScroll from '~/modules/hooks/use-block-scroll';
import useFullscreen from '~/modules/hooks/use-fullscreen';
import useKeyboard from '~/modules/hooks/use-keyboard';
import useViewportSize from '~/modules/hooks/use-viewport-size';
import PlayersManager, { PlayerEntity } from '~/modules/players/players-manager';
import { splitSongToDuet } from '~/modules/songs/duet-split';
import { useCoverUrl } from '~/modules/songs/covers';
import useSong from '~/modules/songs/hooks/use-song';
import { postSung } from '~/modules/songs/sing-records';

import StageBackdrop from './stage-backdrop';
import StagePlayer, { StagePlayerRef } from './stage-player';
import StageResult, { ResultPlayer } from './stage-result';
import { starsOf } from './stars';

interface Props {
  songPreview: SongPreview;
  singSetup: SingSetup;
  onQuit: () => void;
  onFinished: () => void;
  onRestart: () => void;
}

const MIN_INTRO_MS = 1500;
const AUTOSTART_MS = 15_000;

/** 远程手机话筒玩家的名字和星数（成绩只记他们的） */
const remoteStars = (): ResultPlayer[] =>
  PlayersManager.getPlayers()
    .filter((p) => p.input.source === 'Remote Microphone')
    .map((p) => ({ name: p.getName().slice(0, 30), stars: starsOf(GameState.getPlayerScore(p.number)) }));

/** 等手机都点了「准备好了」；最多等 15 秒，电视按 OK 也能直接开始 */
function useReady() {
  const [ready, setReady] = useState(false);
  const [confirmed, setConfirmed] = useState<string[]>([]);
  useEventEffect(events.readinessConfirmed, (id) => setConfirmed((c) => [...c, id]));
  useEffect(() => {
    let alive = true;
    const go = () => alive && setReady(true);
    const minimum = new Promise((r) => setTimeout(r, MIN_INTRO_MS));
    void Promise.all([PlayersManager.requestReadiness(), minimum]).then(go);
    const timer = setTimeout(go, AUTOSTART_MS);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, []);
  useKeyboard({ accept: () => setReady(true) }, !ready);
  return { ready, confirmed };
}

export default function TvSinging({ songPreview, singSetup: input, onQuit, onFinished, onRestart }: Props) {
  useFullscreen();
  useBlockScroll();
  const { width, height } = useViewportSize();
  const player = useRef<StagePlayerRef>(null);
  const finished = useRef(false);
  const loaded = useSong(songPreview.id, { sourceType: songPreview.sourceType, sharedSongId: songPreview.sharedSongId }).data;
  // 单轨歌的对唱：在内存里拆成两轨；太短拆不开就退回两人同唱一轨
  const { song, singSetup } = useMemo(() => {
    const split = input.tvlab?.split;
    if (!loaded || !split) return { song: loaded, singSetup: input };
    const duet = splitSongToDuet(loaded, split);
    if (duet) return { song: duet, singSetup: input };
    return {
      song: loaded,
      singSetup: { ...input, players: input.players.map((p) => ({ ...p, track: 0 })), tvlab: { kind: 'chorus' as const } },
    };
  }, [loaded, input]);

  const { ready, confirmed } = useReady();
  const isReady = (p: PlayerEntity) => ready || p.input.source !== 'Remote Microphone' || confirmed.includes(p.input.deviceId ?? '');
  const allReady = PlayersManager.getPlayers().every(isReady);
  const [playing, setPlaying] = useState(false);
  const art = useCoverUrl(songPreview.id) ?? (songPreview.video ? `https://i3.ytimg.com/vi/${songPreview.video}/mqdefault.jpg` : null);
  useKeyboard({ back: onQuit }, !playing);
  useEffect(() => {
    if (ready && song) player.current?.play();
  }, [ready, song]);

  // 最终评分；非空时播放器已卸载（尾奏跳过时声音跟着停）
  const [result, setResult] = useState<{ players: ResultPlayer[]; newBest: string[] } | null>(null);
  const recorded = useRef(false);
  const left = useRef(false);
  const finish = () => {
    if (left.current) return;
    left.current = true;
    onFinished();
  };
  const record = (players: ResultPlayer[]) => {
    recorded.current = true;
    return postSung(songPreview.id, players);
  };

  // 切歌 / 退出 / 重唱 / 别处换歌：唱过一半才记。卸载时父组件的清理先于 StagePlayer，这时分数还在
  const onLeave = useRef(() => {});
  onLeave.current = () => {
    if (playing && !recorded.current && GameState.getSongCompletionProgress() >= 0.5) void record(remoteStars());
  };
  useEffect(() => () => onLeave.current(), []);

  // 评分画面期间手机上的开唱 / 切歌 / 暂停都当「继续」
  useEventEffect(events.remoteControlActivated, (name) => {
    if (result && ['ktv-start', 'ktv-next', 'playback-toggle'].includes(name)) finish();
  });

  const onSongEnd = () => {
    if (finished.current || !song) return;
    finished.current = true;
    const scores = PlayersManager.getPlayers().map((p) => ({ name: p.getName(), score: GameState.getPlayerScore(p.number) }));
    // 星数要在播放器卸载（会清 GameState）之前算好
    const players = remoteStars();
    events.songEnded.dispatch(song, singSetup, scores, GameState.getSongCompletionProgress());
    const saved = record(players);
    if (!players.length) return finish(); // 没有手机话筒在唱：不显示评分
    setResult({ players, newBest: [] });
    void saved.then((newBest) => setResult({ players, newBest }));
  };

  return (
    <div className="fixed inset-0 bg-black">
      {song && width > 0 && !result && (
        <StagePlayer
          ref={player}
          song={song}
          singSetup={singSetup}
          width={width}
          height={height}
          onSongEnd={onSongEnd}
          onNext={onFinished}
          onQuit={onQuit}
          onRestart={onRestart}
          onPlaying={() => setPlaying(true)}
        />
      )}
      {result && (
        <>
          <StageBackdrop songId={songPreview.id} className="absolute inset-0 h-full w-full" />
          <StageResult title={songPreview.title} artist={songPreview.artist} {...result} width={width} height={height} onDone={finish} />
        </>
      )}
      {!playing && (
        <div className="stg-intro" data-test="stage-intro">
          <StageBackdrop songId={songPreview.id} />
          {art && <img src={art} alt="" onError={(e) => (e.currentTarget.hidden = true)} onLoad={(e) => (e.currentTarget.hidden = e.currentTarget.naturalWidth === 120)} />}
          <h1>{songPreview.title}</h1>
          <p>{songPreview.artist}</p>
          <ul>
            {PlayersManager.getPlayers().map((p) => (
              <li key={p.number}>
                <i style={{ background: styles.colors.players[p.number].text }} />
                {p.getName()}
                {isReady(p) ? ' · 准备好了' : ''}
              </li>
            ))}
          </ul>
          <p>{allReady ? '马上开始…' : '在手机上点「准备好了」，或按 OK 直接开始'}</p>
        </div>
      )}
    </div>
  );
}
