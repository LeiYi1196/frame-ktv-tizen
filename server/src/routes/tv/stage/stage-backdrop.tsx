// 封面背景：开场时把封面缩到很小、模糊一次再放大，之后就是一张静态图（不用 CSS blur，电视每帧都省）
import { useEffect, useRef } from 'react';

import { useCoverUrl } from '~/modules/songs/covers';

export default function StageBackdrop({ songId, className }: { songId: string; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const url = useCoverUrl(songId); // 只用封面；YouTube 截图常带黑边，糊开就是一片黑
  useEffect(() => {
    const base = ref.current?.getContext('2d');
    if (base) {
      // 底色：按歌算一个颜色，没有封面时就用它
      let hue = 0;
      for (const ch of songId) hue = (hue * 31 + ch.charCodeAt(0)) % 360;
      const g = base.createLinearGradient(0, 0, 320, 180);
      g.addColorStop(0, `hsl(${hue},45%,30%)`);
      g.addColorStop(1, `hsl(${(hue + 45) % 360},45%,16%)`);
      base.fillStyle = g;
      base.fillRect(0, 0, 320, 180);
    }
    if (!url) return;
    const img = new Image();
    img.onload = () => {
      const ctx = ref.current?.getContext('2d');
      if (!ctx) return;
      const { width: w, height: h } = ctx.canvas;
      const k = Math.max(w / img.width, h / img.height) * 1.2;
      ctx.filter = 'blur(14px) brightness(.55) saturate(1.3)';
      ctx.drawImage(img, (w - img.width * k) / 2, (h - img.height * k) / 2, img.width * k, img.height * k);
    };
    img.src = url;
    return () => void (img.onload = null);
  }, [url, songId]);
  return <canvas ref={ref} width={320} height={180} className={className} data-test="stage-backdrop" />;
}
