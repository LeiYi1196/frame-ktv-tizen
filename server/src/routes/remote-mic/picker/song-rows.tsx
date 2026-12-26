// TVLab 本地新增（2026-11-12）：手机点歌页 / 歌手页共用的列表行和虚拟列表。
import { ReactNode, useEffect, useState } from 'react';

import { useCoverUrl } from '~/modules/songs/covers';
import useBaseUnitPx from '~/modules/hooks/use-base-unit-px';
import { CustomVirtualization } from '~/routes/sing-a-song/song-selection/components/custom-virtualization';
import { cn } from '~/utils/cn';

// 没有专辑封面：用名字算出渐变色块 + 首字（和电视首页一致）
export function Avatar({ name, songId, round, size = 48 }: { name: string; songId?: string; round?: boolean; size?: number }) {
  const cover = useCoverUrl(songId);
  const [bad, setBad] = useState(false);
  useEffect(() => setBad(false), [cover]);
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return (
    <div
      className={cn('relative flex flex-none items-center justify-center overflow-hidden font-bold text-white/90', round ? 'rounded-full' : 'rounded-xl')}
      style={{
        width: size,
        height: size,
        fontSize: size * 0.42,
        background: `linear-gradient(135deg, hsl(${h},72%,58%), hsl(${(h + 45) % 360},70%,34%))`,
      }}>
      {[...name][0]}
      {cover && !bad && (
        <img src={cover} alt="" loading="lazy" decoding="async" onError={() => setBad(true)} className="absolute inset-0 h-full w-full object-cover" />
      )}
    </div>
  );
}

interface RowProps {
  left: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  right?: ReactNode;
  onClick?: () => void;
  [k: `data-${string}`]: string | number | undefined;
}

// 一行：左头像、中间两行字、右边按钮。字号手机上看得清（标题 18px、副标题 14px），整行可点
export function Row({ left, title, subtitle, right, onClick, ...rest }: RowProps & { style?: React.CSSProperties }) {
  return (
    <div
      className="flex items-center gap-3 border-b border-white/5 px-4 active:bg-white/10"
      onClick={onClick}
      {...rest}>
      {left}
      <div className="min-w-0 flex-1">
        <div className="truncate text-lg font-semibold text-white">{title}</div>
        {subtitle && <div className="truncate text-sm text-white/60">{subtitle}</div>}
      </div>
      {right}
    </div>
  );
}

// 虚拟列表：7000 首歌一次渲染会卡，只渲染看得见的行
export function VirtualRows<T>({
  items,
  render,
  empty,
}: {
  items: T[];
  render: (item: T, index: number, props?: { style?: React.CSSProperties }) => ReactNode;
  empty?: ReactNode;
}) {
  const unit = useBaseUnitPx();
  if (items.length === 0) return <div className="p-10 text-center text-lg text-white/50">{empty ?? '没有找到'}</div>;
  return (
    <CustomVirtualization
      forceRenderItem={-1}
      overScan={300}
      components={{}}
      context={{}}
      groupSizes={[items.length]}
      groupHeaderHeight={1}
      groupContent={() => null}
      itemHeight={unit * 4.25}
      itemContent={(index, _g, props) => render(items[index], index, props)}
    />
  );
}

export const PINK = '#ff375f';
