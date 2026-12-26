// 已确认 Demo 的演唱控制：调用电视权威状态，手机不乐观假装操作成功。
import { useState } from 'react';
import { serverRpc } from '~/modules/remote-mic/network/client';
import { useSubscription } from '~/modules/remote-mic/network/client/hooks/use-subscription';
import usePermissions from '~/routes/remote-mic/hooks/use-permissions';
import { useQueueSnapshot } from '~/routes/remote-mic/panels/remote-song-list/remote-queue';
import { MixPanel } from '~/routes/remote-mic/mix-panel';

export default function PlaybackControls() {
  const playback = useSubscription('playback-state');
  const mix = useSubscription('mix-state');
  const queue = useQueueSnapshot();
  const writable = usePermissions() === 'write';
  const [confirm, setConfirm] = useState<'next' | 'end' | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const send = async (name: string) => {
    if (busy) return;
    setBusy(true);
    try { await serverRpc.input.activateControl(name); setError(''); }
    catch (e) { setError(e instanceof Error ? e.message : '操作失败，请重试'); }
    finally { setBusy(false); }
  };
  const button = 'rounded-2xl bg-white/10 px-4 py-3 text-base font-bold text-white disabled:opacity-30';
  const disabled = !writable || busy;
  const pitch = playback?.pitch ?? 0;
  return <div className="min-h-0 flex-1 overflow-auto bg-[#0b0b0d] p-3 text-white" data-test="playback-controls">
    {error && <p role="alert" className="mb-3 text-[#ffd479]">{error}</p>}
    <section className="mb-3 rounded-2xl border border-white/10 bg-white/5 p-4">
      <div className="text-sm text-[#ff375f]">{playback ? '正在演唱' : '准备开唱'}</div>
      <h2 className="mt-2 text-2xl font-bold">{playback?.title ?? '点好歌，准备好了就开始'}</h2>
      <p className="mt-1 text-white/55">{playback?.artist ?? `已点 ${queue.items.length} 首`}</p>
      <div className="mt-4 grid grid-cols-2 gap-2">
        <button className={button + ' bg-[#ff375f]!'} disabled={disabled || (!playback && !queue.items.length)} onClick={() => void send(playback ? 'playback-toggle' : 'ktv-start')}>{playback ? playback.paused ? '继续演唱' : '暂停' : '开始演唱'}</button>
        <button className={button} disabled={disabled || !playback} onClick={() => setConfirm('next')}>切歌 →</button>
        <button className={button} disabled={disabled || !playback || !mix?.stems} onClick={() => void send('ktv-original')}>原唱：{mix?.mode === 'orig' ? '开' : '关'}</button>
        <button className={button} disabled={disabled || !playback} onClick={() => void send('ktv-restart')}>重唱</button>
      </div>
      {playback && !mix?.stems && <p className="mt-2 text-sm text-white/50">这首歌暂无独立伴奏，不能切换原唱或变调。</p>}
    </section>
    <section className="mb-3 rounded-2xl border border-white/10 bg-white/5 p-4">
      <h3 className="text-lg font-bold">升降调</h3>
      <p className="mt-1 text-sm text-white/50">每次 1 半音 · 下一首默认原调</p>
      <div className="my-3 flex items-center justify-between gap-3">
        <button className={button} disabled={disabled || !playback?.pitchAvailable || pitch <= -6} onClick={() => void send('ktv-pitch-down')}>♭ 降</button>
        <strong className="text-2xl text-[#ff375f]" aria-live="polite">{pitch > 0 ? '+' : ''}{pitch}</strong>
        <button className={button} disabled={disabled || !playback?.pitchAvailable || pitch >= 6} onClick={() => void send('ktv-pitch-up')}>♯ 升</button>
      </div>
      <button className={button + ' w-full'} disabled={disabled || !playback?.pitchAvailable || pitch === 0} onClick={() => void send('ktv-pitch-reset')}>恢复原调</button>
    </section>
    <section className="mb-3 rounded-2xl border border-white/10 bg-white/5 p-4"><h3 className="mb-3 text-lg font-bold">麦克风与音量</h3><MixPanel /></section>
    <button className={button + ' w-full'} disabled={disabled} onClick={() => setConfirm('end')}>结束本场</button>
    {confirm && <div className="absolute inset-0 z-40 flex items-center justify-center bg-black/70 p-6" role="dialog" aria-modal="true" aria-label={confirm === 'next' ? '确认切歌' : '确认结束本场'}>
      <div className="w-full rounded-3xl border border-white/15 bg-[#1c1c20] p-6">
        <h3 className="text-2xl font-bold">{confirm === 'next' ? '切到下一首？' : '结束本场？'}</h3>
        <p className="my-4 text-white/60">{confirm === 'next' ? queue.items.length ? '结束当前歌曲，开始下一首。' : '没有待唱歌曲，将回到点歌画面。' : '停止当前歌曲并清空所有待唱歌曲，手机保持连接，方便重新点歌。'}</p>
        <div className="flex justify-end gap-2"><button className={button} onClick={() => setConfirm(null)}>取消</button><button className={button + ' bg-[#ff375f]!'} onClick={() => { void send(confirm === 'next' ? 'ktv-next' : 'ktv-end-session'); setConfirm(null); }}>确认</button></div>
      </div>
    </div>}
  </div>;
}
