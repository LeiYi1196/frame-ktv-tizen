// TVLab 本地新增（2026-11-09）：手机端点歌队列页。数据来自电视发布的 'song-queue' 频道，
// 改队列都通过 serverRpc.queue.*，电视校验权限（自己点的歌 / 房主 / 电视遥控器）后更新并广播给所有手机。
import { useEffect, useState } from 'react';

import { formatShift, PITCH_MAX, PITCH_MIN } from '~/modules/audio/pitch-shift';
import { getStemUrlSync, loadStemIndex } from '~/modules/audio/stems';

import client, { serverRpc } from '~/modules/remote-mic/network/client';
import { useSubscription } from '~/modules/remote-mic/network/client/hooks/use-subscription';
import { planLabel } from '~/modules/songs/sing-mode';

export function useQueueSnapshot() {
  const snap = useSubscription('song-queue');
  return { items: snap?.items ?? [], hostId: snap?.hostId ?? null, myId: client.getClientId() };
}

export default function RemoteQueue() {
  const { items, hostId, myId } = useQueueSnapshot();
  const playback = useSubscription('playback-state');
  const [error, setError] = useState('');
  const isHost = !!myId && hostId === myId;
  // 有伴奏音轨的歌才能升降调（手机和电视同源，直接读音轨索引）
  const [idxLoaded, setIdxLoaded] = useState(false);
  useEffect(() => void loadStemIndex().then(() => setIdxLoaded(true)), []);

  const run = (p: Promise<unknown>) => p.then(() => setError('')).catch((e: Error) => setError(e.message));

  return (
    <div className="min-h-0 flex-auto overflow-auto" data-test="remote-queue">
      {!playback && items.length > 0 && <button className="m-3 rounded-full bg-[#ff375f] px-6 py-3 text-lg font-bold text-white" onClick={() => run(serverRpc.input.activateControl('ktv-start'))} data-test="queue-start">开始演唱 →</button>}
      {isHost && <div className="bg-white/5 p-2 text-center text-sm text-white/60">你是房主：可以管理所有人点的歌</div>}
      {error && <div className="bg-black/60 p-2 text-center text-[#ffd479]">{error}</div>}
      {items.length === 0 && <div className="p-8 text-center text-lg text-white/50">队列是空的，去点歌页加几首吧</div>}
      {items.map((it, i) => {
        const mine = it.byId === myId;
        const editable = mine || isHost;
        return (
          <div key={it.qid} className="flex items-center gap-3 border-b border-white/5 px-4 py-3" data-test={`queue-item-${it.songId}`}>
            <span className="w-6 text-center text-lg font-extrabold text-[#ff375f]">{i + 1}</span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-lg font-semibold text-white">{it.title}</div>
              <div className="truncate text-sm text-white/55">
                {it.artist} · {mine ? '我点的' : it.byName}
              </div>
              {it.plan && it.plan.mode !== 'solo' && <div className="truncate text-sm font-semibold text-[#ff6482]">{planLabel(it.plan)}</div>}
            </div>
            {idxLoaded && getStemUrlSync(it.songId) && (
              <div className="flex flex-none items-center gap-1 text-white" data-test="queue-pitch">
                <button className="rounded-full bg-white/15 px-3 py-2 text-lg active:opacity-60 disabled:opacity-30" disabled={!editable || (it.shift ?? 0) <= PITCH_MIN} onClick={() => run(serverRpc.queue.pitch(it.qid, -1))} data-test="queue-pitch-down">
                  ♭
                </button>
                <span className="w-8 text-center text-sm font-bold text-white/80">{formatShift(it.shift ?? 0)}</span>
                <button className="rounded-full bg-white/15 px-3 py-2 text-lg active:opacity-60 disabled:opacity-30" disabled={!editable || (it.shift ?? 0) >= PITCH_MAX} onClick={() => run(serverRpc.queue.pitch(it.qid, 1))} data-test="queue-pitch-up">
                  ♯
                </button>
              </div>
            )}
            {editable && (
              <div className="flex flex-none items-center gap-2 text-white">
                {i > 0 && (
                  <button className="rounded-full bg-white/15 px-3 py-2 text-sm font-bold active:opacity-60" onClick={() => run(serverRpc.queue.top(it.qid))} data-test="queue-top">
                    顶歌
                  </button>
                )}
                <button className="rounded-full bg-white/15 px-3 py-2 text-lg active:opacity-60 disabled:opacity-30" disabled={i === 0} onClick={() => run(serverRpc.queue.move(it.qid, -1))} data-test="queue-up">
                  ▲
                </button>
                <button className="rounded-full bg-white/15 px-3 py-2 text-lg active:opacity-60 disabled:opacity-30" disabled={i === items.length - 1} onClick={() => run(serverRpc.queue.move(it.qid, 1))} data-test="queue-down">
                  ▼
                </button>
                <button className="rounded-full bg-[#ff375f]/80 px-3 py-2 text-lg font-bold active:opacity-60" onClick={() => run(serverRpc.queue.remove(it.qid))} data-test="queue-remove">
                  ✕
                </button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
