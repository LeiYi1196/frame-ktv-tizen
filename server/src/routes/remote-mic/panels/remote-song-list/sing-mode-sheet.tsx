// TVLab 本地新增（2026-11-09）：手机点歌时选「唱法」的底部弹层：独唱 / 合唱 / 对唱（一人一句、一人一段）。
// 至少有两部手机连着才会弹（只有一部手机直接按独唱加入队列）。真对唱歌（tracksCount > 1）只有 独唱 / 对唱。
import { useMemo, useState } from 'react';

import client from '~/modules/remote-mic/network/client';
import { useSubscription } from '~/modules/remote-mic/network/client/hooks/use-subscription';
import { isDuetMode, MODE_NAME, SingMode, SingPlan } from '~/modules/songs/sing-mode';

export interface SheetSong {
  id: string;
  title: string;
  artist: string;
  tracksCount?: number;
}

export function useMics() {
  const mics = useSubscription('remote-mics') ?? [];
  const myId = client.getClientId();
  return { mics, myId, others: mics.filter((m) => m.id !== myId), me: mics.find((m) => m.id === myId) };
}

const DESC: Record<SingMode, string> = {
  solo: '只有你唱',
  chorus: '几个人同时唱同一条旋律，各自打分',
  'duet-line': '歌词一人一句轮流唱',
  'duet-block': '一人一段轮流唱（按停顿分段）',
  'duet-real': '原曲就是男女 / 双人对唱，按 P1、P2 分唱',
};

export default function SingModeSheet({
  song,
  onClose,
  onConfirm,
}: {
  song: SheetSong;
  onClose: () => void;
  onConfirm: (plan: SingPlan) => void;
}) {
  const { myId, others, me } = useMics();
  const realDuet = (song.tracksCount ?? 1) > 1;
  const modes: SingMode[] = realDuet ? ['solo', 'duet-real'] : ['solo', 'chorus', 'duet-line', 'duet-block'];
  const [mode, setMode] = useState<SingMode>(realDuet ? 'duet-real' : 'solo');
  const [sel, setSel] = useState<string[]>(() => others.map((o) => o.id));
  const [refrain, setRefrain] = useState(false);
  const [swapped, setSwapped] = useState(false); // 默认我（点歌的人）先唱，可互换

  // 只保留还在线的搭档
  const partners = useMemo(() => others.filter((o) => sel.includes(o.id)), [others, sel]);
  const duet = isDuetMode(mode);
  const partner = partners[0] ?? others[0]; // 对唱只选一个搭档
  const meEntry = { id: myId ?? '', name: me?.name ?? '我' };

  const pick = (id: string) => {
    if (duet) setSel([id]);
    else setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  };

  const confirm = () => {
    if (mode === 'solo') return onConfirm({ mode, singers: [meEntry] });
    if (duet) {
      const two = [meEntry, { id: partner.id, name: partner.name }];
      return onConfirm({ mode, refrain, singers: swapped ? two.reverse() : two });
    }
    const group = partners.length ? partners : others;
    onConfirm({ mode, singers: [meEntry, ...group.map((g) => ({ id: g.id, name: g.name }))] });
  };

  const needMore = mode !== 'solo' && others.length === 0;

  return (
    <div className="absolute inset-0 z-30 flex items-end bg-black/70" onClick={onClose} data-test="sing-mode-sheet">
      <div className="max-h-full w-full overflow-auto rounded-t-3xl bg-[#1c1c1e] p-5 text-white" onClick={(e) => e.stopPropagation()}>
        <div className="truncate text-xl font-bold">{song.title}</div>
        <div className="mb-4 truncate text-sm text-white/55">
          {song.artist}
          {realDuet ? ' · 原曲对唱' : ''}
        </div>

        <div className="grid grid-cols-2 gap-2">
          {modes.map((m) => (
            <button
              key={m}
              className={`rounded-2xl px-3 py-3 text-left active:opacity-70 ${mode === m ? 'bg-[#ff375f]' : 'bg-white/10'}`}
              onClick={() => {
                setMode(m);
                // 对唱只能一个搭档；合唱默认全选
                if (isDuetMode(m)) setSel((s) => (s.length ? [s[0]] : others.slice(0, 1).map((o) => o.id)));
                else if (m === 'chorus') setSel(others.map((o) => o.id));
              }}
              data-test={`mode-${m}`}>
              <div className="text-lg font-bold">{MODE_NAME[m]}</div>
              <div className="text-sm text-white/70">{DESC[m]}</div>
            </button>
          ))}
        </div>

        {mode !== 'solo' && (
          <div className="mt-4">
            <div className="mb-2 text-sm text-white/60">{duet ? '和谁对唱' : '谁一起唱（可多选）'}</div>
            {others.length === 0 && <div className="rounded-xl bg-white/10 p-3 text-[#ffd479]">还没有别的手机，先让朋友扫码加入</div>}
            <div className="flex flex-wrap gap-2">
              {others.map((o) => {
                const on = (duet ? partner?.id === o.id : sel.includes(o.id));
                return (
                  <button
                    key={o.id}
                    className={`rounded-full px-4 py-2 text-lg font-semibold active:opacity-70 ${on ? 'bg-white text-black' : 'bg-white/10'}`}
                    onClick={() => pick(o.id)}
                    data-test={`partner-${o.name}`}>
                    {o.name}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {duet && partner && (
          <div className="mt-4 flex items-center justify-between rounded-xl bg-white/10 px-4 py-3">
            <span className="text-lg">
              先唱：<b>{swapped ? partner.name : meEntry.name}</b> → {swapped ? meEntry.name : partner.name}
            </span>
            <button className="rounded-full bg-white/15 px-4 py-2 font-bold active:opacity-60" onClick={() => setSwapped(!swapped)} data-test="swap-order">
              互换
            </button>
          </div>
        )}

        {(mode === 'duet-line' || mode === 'duet-block') && (
          <button
            className="mt-3 flex w-full items-center justify-between rounded-xl bg-white/10 px-4 py-3 text-lg active:opacity-70"
            onClick={() => setRefrain(!refrain)}
            data-test="toggle-refrain">
            <span>副歌一起唱（重复的段落两人都唱）</span>
            <span className={`font-bold ${refrain ? 'text-[#ff375f]' : 'text-white/50'}`}>{refrain ? '开' : '关'}</span>
          </button>
        )}

        <div className="mt-5 flex gap-3">
          <button className="flex-1 rounded-full bg-white/15 py-3 text-lg font-bold active:opacity-70" onClick={onClose}>
            取消
          </button>
          <button
            className="flex-[2] rounded-full bg-[#ff375f] py-3 text-lg font-bold active:opacity-70 disabled:opacity-40"
            disabled={needMore}
            onClick={confirm}
            data-test="sheet-confirm">
            点歌
          </button>
        </div>
      </div>
    </div>
  );
}
