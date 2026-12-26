import { motion } from 'motion/react';
import { Fragment } from 'react';

import { NotesSection, songBeat } from '~/interfaces';
import styles from '~/modules/game-engine/drawing/styles';
import GameState from '~/modules/game-engine/game-state/game-state';
import isNotesSection from '~/modules/songs/utils/is-notes-section';
import { getFirstNoteStartFromSections, getLastNoteEnd } from '~/modules/songs/utils/notes-selectors';
import { cn } from '~/utils/cn';

import AnimatedLine from './animated-line';
import Headstart from './headstart';
import LyricNoteToken from './lyric-note-token';
import LyricsLine from './lyrics-line';
import LyricsVolumeIndicators from './lyrics-volume-indicators';
import { PassTheMicProgress, PassTheMicSymbol } from './pass-the-mic';
import { LyricsProps } from './types';
import { getHeadstartPercent, getPassTheMicUiState } from './utils';

function PassTheMicProgressBar({ color, progressPercent }: { color: string; progressPercent: number }) {
  return <PassTheMicProgress color={color} progress={progressPercent} />;
}

function CurrentLyricsLine(props: {
  playerNumber: number;
  section: NotesSection | null;
  currentBeat: songBeat;
  playerColor: string;
  headstartPercent: number;
  effectsEnabled: boolean;
  showSwap: boolean;
}) {
  return (
    <LyricsLine layout effectsEnabled={props.effectsEnabled} data-test={`lyrics-current-player-${props.playerNumber}`}>
      <AnimatedLine
        motionKey={String(props.section?.start ?? 'no-section')}
        effectsEnabled={props.effectsEnabled}
        initial={{
          opacity: 0,
          y: 20,
          scale: 0.9,
        }}
        animate={{
          y: 0,
          opacity: 1,
          scale: 1,
        }}
        exit={{
          opacity: 0,
          y: -20,
          scale: 0.9,
        }}>
        {props.section ? (
          <>
            {/* A zero-width space gives the anchor the lyrics' own box, so the headstart stays centered on the text */}
            <span className="relative inline-block w-0">
              &#8203;
              <Headstart color={props.playerColor} percent={props.headstartPercent} />
            </span>
            <span>
              {props.section.notes.map((note) => (
                <LyricNoteToken
                  key={note.start}
                  note={note}
                  currentBeat={props.currentBeat}
                  playerColor={props.playerColor}
                />
              ))}
              {props.showSwap && <PassTheMicSymbol shouldShake />}
            </span>
          </>
        ) : (
          <>&nbsp;</>
        )}
      </AnimatedLine>
    </LyricsLine>
  );
}

function NextLyricsLine(props: {
  playerNumber: number;
  nextSection: NotesSection | null;
  effectsEnabled: boolean;
  showSwap: boolean;
}) {
  if (!props.effectsEnabled) return null;

  return (
    <LyricsLine nextLine effectsEnabled={props.effectsEnabled} data-test={`lyrics-next-player-${props.playerNumber}`}>
      {props.nextSection ? (
        <AnimatedLine
          motionKey={String(props.nextSection.start)}
          effectsEnabled={props.effectsEnabled}
          initial={{
            opacity: 0,
            y: 15,
            scale: 0.85,
          }}
          animate={{
            opacity: 1,
            scale: 1,
            y: 0,
          }}
          exit={{
            opacity: 0,
            y: -15,
            scale: 1.15,
          }}>
          <span>
            {props.nextSection.notes.map((note) => (
              <Fragment key={note.start}>{note.lyrics}</Fragment>
            ))}
            {props.showSwap && <PassTheMicSymbol />}
          </span>
        </AnimatedLine>
      ) : (
        <>&nbsp;</>
      )}
    </LyricsLine>
  );
}

export default function Lyrics({ player, bottom = false, effectsEnabled, showStatusForAllPlayers }: LyricsProps) {
  'use no memo'; // React Compiler: reads GameState (current beat, section, sing setup) directly during render while receiving the same `player` object reference every tick, so the compiler's auto-memo bails out and the lyrics/pass-the-mic UI never updates.
  const playerState = GameState.getPlayer(player.number)!;
  const playerColor = styles.colors.players[player.number].text;
  const section = playerState.getCurrentSection();
  const nextSection = playerState.getNextSection();
  const subsequentSection = playerState.getNextSection(2);
  const currentBeat = GameState.getCurrentBeat();
  const beatLength = GameState.getSongBeatLength();

  const passTheMicUi = getPassTheMicUiState({
    mode: GameState.getSingSetup()?.mode,
    changes: playerState.getTrack().changes,
    sectionStart: section?.start ?? null,
    nextSectionStart: nextSection?.start ?? null,
    subsequentSectionStart: subsequentSection?.start ?? null,
    currentBeat,
    beatLengthMs: beatLength,
  });

  const currentNotesSection = isNotesSection(section) ? section : null;
  const nextNotesSection = isNotesSection(nextSection) ? nextSection : null;

  // todo these calculations should be inside Headstart component
  const beatsBetweenSectionAndNote = currentNotesSection
    ? getFirstNoteStartFromSections([currentNotesSection]) - currentNotesSection.start
    : 0;
  const headstartPercent = currentNotesSection
    ? getHeadstartPercent(currentBeat, currentNotesSection.start, beatsBetweenSectionAndNote)
    : 2;

  // TVLab：合唱 / 对唱时，每行歌词左上角标出是谁在唱（玩家色小标签）；
  // 对唱时没轮到自己的那一行调暗，轮到的 / 马上要唱的保持亮；两人都唱的行（副歌 / 真对唱歌的合唱行）标「合唱」
  const tv = GameState.getSingSetup()?.tvlab;
  let tvTag = '';
  let dim = false;
  if (tv) {
    tvTag = player.getName();
    if (tv.kind === 'duet') {
      const tracks = GameState.getSong()?.tracks ?? [];
      const idx = playerState.getTrackIndex();
      const shared = !!currentNotesSection && tracks.length === 2 && tracks[1 - idx].sections.some((x) => x.start === currentNotesSection.start);
      if (shared) tvTag += ' · 合唱';
      const upcoming = !!nextNotesSection && (nextNotesSection.start - currentBeat) * beatLength < 2000;
      const singingNow = !!currentNotesSection && currentBeat <= getLastNoteEnd(currentNotesSection);
      dim = !singingNow && !upcoming;
    }
  }

  const baseBackground = 'rgba(0,0,0,0)';
  const blinkDark = 'rgba(0,0,0,0)';
  const blinkLight = bottom ? 'rgba(200,200,200,0.85)' : 'rgba(200,200,200,0.5)';

  return (
    <motion.div
      className={cn(!effectsEnabled ? `h-8` : 'h-[11vw]', 'box-border w-full p-3 text-center leading-none', tv && 'transition-opacity duration-300', dim && 'opacity-35')}
      style={{ position: 'relative' }}
      data-test={`lyrics-container-player-${player.number}`}
      animate={
        passTheMicUi.shouldBlink
          ? {
              backgroundColor: [blinkDark, blinkDark, blinkLight, blinkDark, blinkDark],
            }
          : { backgroundColor: baseBackground }
      }
      transition={
        passTheMicUi.shouldBlink
          ? { duration: 0.35, ease: 'easeInOut', repeat: Infinity, repeatType: 'loop' }
          : { duration: 0 }
      }>
      {tv && effectsEnabled && (
        <span
          className="absolute bottom-[0.2vw] left-[2.5vw] z-10 rounded-full px-[1vw] py-[0.2vw] text-[1.4vw] font-bold text-white"
          style={{ background: playerColor }}
          data-test={`lyrics-tag-player-${player.number}`}>
          {tvTag}
        </span>
      )}
      <LyricsVolumeIndicators
        player={player}
        effectsEnabled={effectsEnabled}
        showStatusForAllPlayers={showStatusForAllPlayers}
      />

      {passTheMicUi.showProgressBar && (
        <PassTheMicProgressBar color={playerColor} progressPercent={passTheMicUi.progressPercent} />
      )}

      <CurrentLyricsLine
        playerNumber={player.number}
        section={currentNotesSection}
        currentBeat={currentBeat}
        playerColor={playerColor}
        headstartPercent={headstartPercent}
        effectsEnabled={effectsEnabled}
        showSwap={passTheMicUi.showSwapOnCurrentLine}
      />

      <NextLyricsLine
        playerNumber={player.number}
        nextSection={nextNotesSection}
        effectsEnabled={effectsEnabled}
        showSwap={passTheMicUi.showSwapOnNextLine}
      />
    </motion.div>
  );
}
