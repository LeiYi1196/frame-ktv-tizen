import { motion } from 'motion/react';
import { ComponentProps } from 'react';

import { cn } from '~/utils/cn';

type LyricsLineProps = ComponentProps<typeof motion.div> & { nextLine?: boolean; effectsEnabled: boolean };

export default function LyricsLine({ nextLine, effectsEnabled, style, ...rest }: LyricsLineProps) {
  return (
    <motion.div
      {...rest}
      className={cn(
        !effectsEnabled
          ? `text-[min(5vw,1.25rem)]`
          : nextLine
            ? 'text-[1.7vw] font-semibold'
            : 'h-[5.2vw] text-[3.6vw] font-bold',
        // 本地改动 2026-11-08：Apple Music 歌词风格；未唱的字半透明，已唱的字由 lyric-note-token 盖成纯白
        nextLine ? 'text-white/40' : 'text-white/45',
        'typography',
      )}
      style={{
        ...style,
      }}
    />
  );
}
