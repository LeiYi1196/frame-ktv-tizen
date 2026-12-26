// 演唱状态条不会抢占手机点歌页面，全部操作集中在底栏「控制」。
import { useSubscription } from '~/modules/remote-mic/network/client/hooks/use-subscription';
import { RESULT_TITLE } from '~/routes/game/singing/post-game/tv-result';

export function useTvSinging() {
  const keyboard = useSubscription('keyboard-layout');
  const playback = useSubscription('playback-state');
  return { keyboard, tvSinging: !!playback, pauseMenuOpen: !!playback?.paused, resultPage: keyboard?.title === RESULT_TITLE };
}
export function SingingBar() {
  const playback = useSubscription('playback-state');
  if (!playback) return null;
  const shift = playback.pitch ?? 0;
  return <div className="flex flex-none items-center justify-between gap-3 bg-[#221319] px-4 py-3 text-white">
    <div className="min-w-0"><div className="truncate font-bold">{playback.title}</div><div className="truncate text-sm text-white/60">{playback.artist} · {playback.paused ? '已暂停' : '正在演唱'}</div></div>
    <span className="flex-none text-sm text-[#ff375f]">{shift ? `${shift > 0 ? '+' : ''}${shift} 半音` : '原调'}</span>
  </div>;
}
export function PauseOverlay() { return null; }
