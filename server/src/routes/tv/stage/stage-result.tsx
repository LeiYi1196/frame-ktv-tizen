// TVLab：唱完后的最终评分。停 6 秒自动继续，OK / 返回立即继续。和播放页一样按 1920×1080 画，整体缩放。
import { useEffect } from 'react';

import useKeyboard from '~/modules/hooks/use-keyboard';
import { useQueueItems } from '~/modules/songs/song-queue';

export interface ResultPlayer {
  name: string;
  stars: number;
}

const SHOW_MS = 6000;

const Stars = () => (
  <svg viewBox="0 0 120 24">
    {[0, 24, 48, 72, 96].map((x) => (
      <path key={x} transform={`translate(${x})`} d="M12 17.3 18.2 21l-1.6-7L22 9.2l-7.2-.6L12 2 9.2 8.6 2 9.2 7.5 14l-1.7 7z" />
    ))}
  </svg>
);

interface Props {
  title: string;
  artist: string;
  players: ResultPlayer[];
  newBest: string[];
  width: number;
  height: number;
  onDone: () => void;
}

export default function StageResult({ title, artist, players, newBest, width, height, onDone }: Props) {
  const next = useQueueItems()[0];
  // 只在进来时计时一次；onDone 里自己防重复
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    const t = setTimeout(onDone, SHOW_MS);
    return () => clearTimeout(t);
  }, []);
  // repeat：尾奏里按住 OK 跳过时，不让连发的按键把评分画面也跳掉
  useKeyboard({ accept: (e) => !e?.repeat && onDone(), back: (e) => !e?.repeat && onDone() });
  const scale = Math.min(width / 1920, height / 1080);

  return (
    <div
      className="stg stg-res"
      data-test="stage-result"
      style={{ transform: scale === 1 ? undefined : `translate(${(width - 1920 * scale) / 2}px, ${(height - 1080 * scale) / 2}px) scale(${scale})` }}>
      <header>
        <h1>{title}</h1>
        <p>{artist}</p>
      </header>
      <ul>
        {players.map((p, i) => (
          <li key={i}>
            {players.length > 1 && <em>{p.name}</em>}
            <span>
              <Stars />
              <i style={{ width: `${p.stars * 20}%` }}>
                <Stars />
              </i>
            </span>
            <strong>{p.stars.toFixed(1)}</strong>
            {/* 一直占住位置，免得「新纪录」晚到一步把星星挤动 */}
            <u>{newBest.includes(p.name) ? '新纪录' : ''}</u>
          </li>
        ))}
      </ul>
      <footer>{next ? `下一首：${next.title}` : '回到点歌'}</footer>
    </div>
  );
}
