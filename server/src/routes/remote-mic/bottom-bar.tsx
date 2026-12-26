import { ReactNode } from 'react';
import { TwcComponentProps } from 'react-twc';

import { Icon } from '~/modules/elements/akui/icon';
import { MicIcon } from '~/modules/elements/mic-icon';
import { PhoneTabs } from '~/routes/remote-mic/remote-mic';
import { cn } from '~/utils/cn';
import { twx } from '~/utils/twx';

interface Props {
  active: PhoneTabs;
  setActiveTab: (active: PhoneTabs) => void;
  className?: string;
  queueCount?: number;
}

const TABS: { id: PhoneTabs; title: string; icon: ReactNode }[] = [
  { id: 'songs', title: '点歌', icon: <Icon icon="ic:baseline-search" size={6} /> },
  { id: 'queue', title: '已点', icon: <Icon icon="ic:baseline-list" size={6} /> },
  { id: 'me', title: '控制', icon: <MicIcon /> },
];

export default function BottomBar({ active, setActiveTab, className, queueCount = 0 }: Props) {
  return (
    // Portrait: horizontal bar pinned to the bottom. Landscape: vertical rail on the left side
    // (the mic view turns into two columns there, so a bottom bar would eat the scarce height).
    <div
      className={cn(
        'right-0 bottom-0 flex w-full origin-bottom-right items-stretch gap-[1px] bg-neutral-800 landscape:h-full landscape:w-24 landscape:flex-col landscape:justify-end landscape:bg-black',
        className,
      )}>
      {TABS.map((t) => (
        <ItemContainer key={t.id} $active={(active === 'artists' ? 'songs' : active) === t.id} onClick={() => setActiveTab(t.id)} data-test={`menu-${t.id}`}>
          <ItemIcon className="relative">
            {t.icon}
            {t.id === 'queue' && queueCount > 0 && (
              <span className="absolute -top-1 -right-3 min-w-5 rounded-full bg-[#ff375f] px-1 text-center text-xs font-bold text-white">{queueCount}</span>
            )}
          </ItemIcon>
          <ItemTitle>{t.title}</ItemTitle>
        </ItemContainer>
      ))}
    </div>
  );
}

const ItemContainer = twx.div<{ $active?: boolean } & TwcComponentProps<'div'>>((props) =>
  [
    'flex flex-1 cursor-pointer flex-col items-center justify-center gap-1 border-t-2 bg-black p-1 text-sm landscape:flex-none landscape:gap-2 landscape:border-t-0 landscape:border-l-2 landscape:py-4',
    props.$active ? 'text-active border-active' : 'border-transparent text-[#cecece]',
  ].join(' '),
);

const ItemIcon = twx.div`[&_svg]:h-6 [&_svg]:w-6`;
const ItemTitle = twx.div``;
