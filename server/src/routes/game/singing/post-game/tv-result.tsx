// TVLab 本地新增（2026-11-08）：唱完后的成绩页（Apple Music 风格），替换原来带图表 / 排行榜的多步成绩页。
// 大字分数滚动到最终值 + 评语；OK / 返回键回到点歌页。
import { useEffect, useRef, useState } from 'react';

import { getSnapshot } from '~/modules/songs/song-queue';
import { Song } from '~/interfaces';
import GameState from '~/modules/game-engine/game-state/game-state';
import { sumDetailedScore } from '~/modules/game-engine/game-state/helpers/calculate-score';
import { NavRemoteControl } from '~/modules/elements/nav-controls';
import useKeyboardNav, { KeyboardNavContext } from '~/modules/hooks/use-keyboard-nav';
import styles from '~/modules/game-engine/drawing/styles';
import { PlayerScore } from '~/routes/game/singing/post-game/post-game-view';

const grade = (score: number) =>
  score >= 9000 ? ['完美演唱', '🏆'] : score >= 7500 ? ['太棒了', '🔥'] : score >= 5000 ? ['唱得不错', '👏'] : score >= 2500 ? ['继续加油', '🎤'] : ['再接再厉', '💪'];

function hueOf(text: string) {
  let h = 0;
  for (const ch of text) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}

// 手机端据此识别「电视在成绩页」
export const RESULT_TITLE = '演唱完成';

export default function TvResultView({
  song,
  players,
  onBack,
}: {
  song: Song;
  players: PlayerScore[];
  onBack: () => void;
}) {
  const finishLabel = getSnapshot().items.length ? '下一首' : '返回点歌';
  const totals = players.map((p) => Math.round(sumDetailedScore(p.detailedScore[0])));
  const [progress, setProgress] = useState(0);

  // 分数 2.2 秒内滚动到最终值
  useEffect(() => {
    const t0 = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const p = Math.min(1, (now - t0) / 2200);
      setProgress(1 - Math.pow(1 - p, 3));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  // 防重复：电视按键和手机按钮可能同时触发，只回一次点歌页
  const doneRef = useRef(false);
  const goBack = () => {
    if (doneRef.current) return;
    doneRef.current = true;
    onBack();
  };

  // 向手机麦克风端镜像一个「返回点歌」按钮（和暂停菜单同一条 keyboard-layout 通道）；
  // 手机点它 = 电视遥控器按 OK。title 固定为 RESULT_TITLE，手机端 singing-bar 靠它识别结束页。
  const { register } = useKeyboardNav({ title: RESULT_TITLE, onBackspace: goBack });

  // OK / 返回 / 空格 都回到点歌页
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === 'Backspace' || e.key === 'Escape' || e.keyCode === 10009) {
        e.preventDefault();
        goBack();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const h = hueOf(song.title + song.artist);
  const best = Math.max(0, ...totals);
  const [text, emoji] = grade(best);

  return (
    <div
      className="typography fixed inset-0 z-50 flex flex-col items-center justify-center bg-[#0b0b0d] text-white"
      style={{ backgroundImage: `radial-gradient(60vw 50vw at 50% 30%, hsla(${h},80%,50%,.45), transparent 70%)` }}>
      <div className="text-[2.2vw] font-semibold tracking-wider text-[#ff375f]">演唱完成</div>
      <div className="mt-[1.2vw] text-[4vw] font-bold">{song.title}</div>
      <div className="text-[2vw] text-white/60">{song.artist}</div>

      <div className="mt-[3vw] flex items-end gap-[6vw]">
        {players.map((p, i) => (
          <div key={p.playerNumber} className="flex flex-col items-center">
            {players.length > 1 && (
              <div className="mb-[0.6vw] flex items-center gap-[0.6vw] text-[1.8vw] text-white/70">
                <span className="inline-block h-[1vw] w-[1vw] rounded-full" style={{ background: styles.colors.players[p.playerNumber]?.text }} />
                {p.name}
              </div>
            )}
            <div className="text-[11vw] leading-none font-extrabold tabular-nums" data-test={`player-${p.playerNumber}-final-score`}>
              {Math.round(totals[i] * progress).toLocaleString()}
            </div>
          </div>
        ))}
      </div>

      {/* TVLab：合唱 / 对唱的计分说明——对唱每人只按自己那条轨道的句子算分，满分各 10000，所以分数可以直接比 */}
      {players.length > 1 && GameState.getSingSetup()?.tvlab && (
        <div className="mt-[1.2vw] text-[1.6vw] text-white/55">
          {GameState.getSingSetup()?.tvlab?.kind === 'duet' ? '对唱：每人只按自己的句子计分（各自满分 10,000）' : '合唱：各自打分'}
        </div>
      )}
      <div className="mt-[2.5vw] text-[3vw] font-bold" style={{ opacity: progress > 0.9 ? 1 : 0, transition: 'opacity .4s' }}>
        {emoji} {text}
      </div>

      <button
        className="mt-[4vw] rounded-full bg-[#ff375f] px-[4vw] py-[1.2vw] text-[2.2vw] font-bold text-white"
        onClick={goBack}
        data-test="back-to-songs">
        {finishLabel}（OK）
      </button>
      <KeyboardNavContext value={register}>
        <NavRemoteControl
          name="button-back-to-songs"
          control={{ type: 'button', label: finishLabel, icon: null }}
          onClick={goBack}
        />
      </KeyboardNavContext>
    </div>
  );
}
