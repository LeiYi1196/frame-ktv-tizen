// 正拿手机：已点的歌。点一行展开操作，平时不摆一排小按钮。
import { useEffect, useState } from 'react';

import { formatShift, PITCH_MAX, PITCH_MIN } from '~/modules/audio/pitch-shift';
import { getStemUrlSync, loadStemIndex } from '~/modules/audio/stems';
import { serverRpc } from '~/modules/remote-mic/network/client';
import { useSubscription } from '~/modules/remote-mic/network/client/hooks/use-subscription';
import { planLabel } from '~/modules/songs/sing-mode';
import { useQueueSnapshot } from '~/routes/remote-mic/panels/remote-song-list/remote-queue';
import { Avatar } from '~/routes/remote-mic/picker/song-rows';

export default function QueueView({ onPick }: { onPick: () => void }) {
  const { items, hostId, myId } = useQueueSnapshot();
  const playback = useSubscription('playback-state');
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState('');
  // 有伴奏音轨的歌才能提前定调
  const [indexed, setIndexed] = useState(false);
  useEffect(() => void loadStemIndex().then(() => setIndexed(true)), []);
  const run = (p: Promise<unknown>) => void p.then(() => setError('')).catch((e: Error) => setError(e.message));

  if (items.length === 0)
    return (
      <section className="phn-page phn-empty">
        <b>还没有排队的歌</b>
        <button className="phn-go" onClick={onPick}>去点歌</button>
      </section>
    );
  return (
    <section className="phn-page" data-test="remote-queue">
      <div className="phn-bar">
        <span>排队 {items.length} 首{hostId === myId ? ' · 你是房主，都能改' : ''}</span>
        {!playback && <button className="phn-start" onClick={() => run(serverRpc.input.activateControl('ktv-start'))} data-test="queue-start">开始唱</button>}
      </div>
      {error && <button className="phn-note" onClick={() => setError('')}>{error}</button>}
      <div className="phn-list scroll">
        {items.map((it, i) => {
          const mine = it.byId === myId;
          const editable = mine || (!!myId && hostId === myId);
          const shift = it.shift ?? 0;
          const expanded = open === it.qid;
          return (
            <div key={it.qid} className={expanded ? 'phn-open' : ''} data-test={`queue-item-${it.songId}`}>
              <div className="phn-row" onClick={() => editable && setOpen(expanded ? null : it.qid)}>
                <Avatar name={it.title} songId={it.songId} size={52} />
                <div>
                  <b>{it.title}</b>
                  <span>{it.artist} · {mine ? '我点的' : it.byName}{it.plan && it.plan.mode !== 'solo' ? ` · ${planLabel(it.plan)}` : ''}{shift ? ` · ${formatShift(shift)}` : ''}</span>
                </div>
                <em>{i === 0 ? '下一首' : i + 1}</em>
              </div>
              {expanded && (
                <div className="phn-acts">
                  <button disabled={i === 0} onClick={() => run(serverRpc.queue.top(it.qid))} data-test="queue-top">置顶</button>
                  <button disabled={i === 0} onClick={() => run(serverRpc.queue.move(it.qid, -1))} data-test="queue-up">上移</button>
                  <button disabled={i === items.length - 1} onClick={() => run(serverRpc.queue.move(it.qid, 1))} data-test="queue-down">下移</button>
                  {indexed && getStemUrlSync(it.songId) && (
                    <>
                      <button disabled={shift <= PITCH_MIN} onClick={() => run(serverRpc.queue.pitch(it.qid, -1))} data-test="queue-pitch-down">降调</button>
                      <button disabled={shift >= PITCH_MAX} onClick={() => run(serverRpc.queue.pitch(it.qid, 1))} data-test="queue-pitch-up">升调</button>
                    </>
                  )}
                  <button className="red" onClick={() => run(serverRpc.queue.remove(it.qid))} data-test="queue-remove">删除</button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
