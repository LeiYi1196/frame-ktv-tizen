import { groupBy, uniqBy } from 'es-toolkit';
import { ComponentProps, ReactEventHandler, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import createPersistedState from 'use-persisted-state';

import { SongPreview } from '~/interfaces';
import { Icon } from '~/modules/elements/akui/icon';
import { interactiveSurface } from '~/modules/elements/akui/surfaces';
import { Flag } from '~/modules/elements/flag';
import useBaseUnitPx from '~/modules/hooks/use-base-unit-px';
import { serverRpc } from '~/modules/remote-mic/network/client';
import { useSubscription } from '~/modules/remote-mic/network/client/hooks/use-subscription';
import { transportErrorReason } from '~/modules/remote-mic/network/client/network-client';
import { useLanguageList } from '~/modules/songs/hooks/use-language-list';
import { useCoverUrl } from '~/modules/songs/covers';
import useSongIndex from '~/modules/songs/hooks/use-song-index';
import SongDao from '~/modules/songs/songs-service';
import isE2E from '~/modules/utils/is-e2-e';
import usePermissions from '~/routes/remote-mic/hooks/use-permissions';
import SongListToolbar from '~/routes/remote-mic/panels/remote-song-list/song-list-toolbar';
import { useMySongList } from '~/routes/remote-mic/panels/remote-song-list/use-my-song-list';
import { ConnectionStatuses } from '~/routes/remote-mic/remote-mic';
import { CustomVirtualization } from '~/routes/sing-a-song/song-selection/components/custom-virtualization';
import { searchSongs } from '~/modules/songs/search-songs';
import RemoteQueue, { useQueueSnapshot } from '~/routes/remote-mic/panels/remote-song-list/remote-queue';
import SingModeSheet, { SheetSong, useMics } from '~/routes/remote-mic/panels/remote-song-list/sing-mode-sheet';
import { SingPlan } from '~/modules/songs/sing-mode';
import { cn } from '~/utils/cn';

interface Props {
  roomId: string | null;
  connectionStatus: ConnectionStatuses;
  connectionError?: transportErrorReason;
  isKeepAwakeOn: boolean;
  setIsKeepAwakeOn: (keepAwake: boolean) => void;
  monitoringStarted: boolean;
  setMonitoringStarted: (micMonitoring: boolean) => void;
}
const useExcludedLanguages = createPersistedState<string[]>('remote-mic-excluded-languages');
const useSelectedList = createPersistedState<'list' | 'queue'>('remote-mic-selected-song-list');
const useSearchState = createPersistedState<string>('remote-mic-song-list-search');

const getMainArtistName = (artist: string) => artist.split(' feat')[0];
const isArtistPresent = (a: string, b: string[]) => b.some((artist) => artist.toLowerCase() === a.toLowerCase());

function RemoteSongList({ connectionStatus }: Props) {
  const keyboard = useSubscription('keyboard-layout');
  const permissions = usePermissions();
  const originalSongList = useSongIndex();
  const [search, setSearch] = useSearchState('');
  // TVLab（2026-11-09）：点歌 / 队列 两个标签；点一首 = 加入队列（电视空闲且队列为空时马上开唱）
  const [tab, setTab] = useState<'songs' | 'queue'>('songs');
  const queueSnap = useQueueSnapshot();
  const [toast, setToast] = useState('');
  // 点歌先选唱法（独唱 / 合唱 / 对唱）；只有这一部手机时直接按独唱加入
  const { others, me, myId } = useMics();
  const [sheetSong, setSheetSong] = useState<SheetSong | null>(null);
  const addToQueue = (song: { id: string; title: string; artist: string }, plan?: SingPlan) => {
    serverRpc.queue
      .add({ id: song.id, title: song.title, artist: song.artist }, plan)
      .then(() => setToast(`已加入队列：${song.title}`))
      .catch((e: Error) => setToast(e.message))
      .finally(() => setTimeout(() => setToast(''), 2000));
  };

  type SongListOverrides = Awaited<ReturnType<typeof serverRpc.songs.getSongList>>;
  const [overrides, setOverrides] = useState<SongListOverrides | undefined>();
  const [fetchError, setFetchError] = useState(false);
  // Reset the error flag when the connection is re-established so fetch is retried
  useEffect(() => {
    if (connectionStatus === 'connected') {
      setFetchError(false);
    }
  }, [connectionStatus]);
  useEffect(() => {
    if (connectionStatus === 'connected' && overrides === undefined && !fetchError) {
      serverRpc.songs
        .getSongList()
        .then(setOverrides)
        .catch((err) => {
          console.warn(err);
          setFetchError(true);
        });
    }
  }, [overrides, connectionStatus, fetchError]);

  const songList = useMemo(
    () =>
      uniqBy(
        originalSongList.data
          .map((song) => ({ ...song, id: SongDao.generateSongFile(song) }))
          .filter((song) => !(overrides?.deleted ?? []).includes(song.id))
          .map(
            (song) =>
              ({
                id: song.id,
                artist: song.artist,
                title: song.title,
                video: song.video,
                language: song.language,
                search: song.search,
                tracksCount: song.tracksCount,
              }) as SongListOverrides['custom'][number] & Pick<SongPreview, 'id'>,
          )
          .concat(...(overrides?.custom ?? []).map((song) => ({ ...song, id: SongDao.generateSongFile(song) }))),
        (song) => song.id,
      ),
    [originalSongList.data, overrides],
  );

  // 本地简化版（2026-11-08）：一个常驻搜索框 + 「中文 / 全部」开关；不分组、不要「我的列表」
  const useOnlyChinese = createPersistedState<boolean>('remote-mic-only-chinese');
  const [onlyChinese, setOnlyChinese] = useOnlyChinese(true);
  const filteredSongList = useMemo(() => {
    // 有搜索词时搜全部曲库（中文 / 英文都能搜到），没搜索词才按「中文 / 全部」过滤
    const base = onlyChinese && !search.trim() ? songList.filter((song) => song.language.includes('Chinese')) : songList;
    const result = searchSongs(base, search);
    const hasHan = (t: string) => /[\u3400-\u9fff]/.test(t);
    return search ? result : [...result].sort((a, b) => Number(hasHan(b.title)) - Number(hasHan(a.title)));
  }, [search, songList, onlyChinese]);
  const groupedSongList = filteredSongList;

  const [expandedArtists, setExpandedArtists] = useState<string[]>([]);
  // A new search, another tab or another language filter is a different list; groups expanded in
  // the old one mean nothing in it.
  useLayoutEffect(() => {
    setExpandedArtists([]);
  }, [search, onlyChinese]);
  // `songList` changes identity again once the desktop's overrides land, a beat after the panel
  // mounts and easily after a group has been opened. Clearing on that collapsed the group out from
  // under whoever had just opened it, so drop only the artists that are genuinely gone.
  useLayoutEffect(() => {
    setExpandedArtists((artists) => {
      const stillGrouped = groupedSongList
        .filter((entry) => Array.isArray(entry))
        .map((group) => getMainArtistName(group[0].artist));
      const remaining = artists.filter((artist) => isArtistPresent(artist, stillGrouped));
      return remaining.length === artists.length ? artists : remaining;
    });
  }, [groupedSongList]);

  const itemsToRender = useMemo(() => {
    const itemsToRender: typeof groupedSongList = [];

    for (const song of groupedSongList) {
      itemsToRender.push(song);
      if (Array.isArray(song) && expandedArtists.includes(getMainArtistName(song[0].artist))) {
        itemsToRender.push(...song);
      }
    }
    return itemsToRender;
  }, [groupedSongList, expandedArtists]);

  const unit = useBaseUnitPx();

  return (
    <div className="relative flex h-full min-h-0 flex-auto flex-col overflow-hidden">
      <div className="flex flex-none gap-2 bg-black/60 px-3 pt-3">
        {(['songs', 'queue'] as const).map((t) => (
          <button
            key={t}
            className={`flex-1 rounded-full py-2 text-lg font-semibold text-white ${tab === t ? 'bg-[#ff375f]' : 'bg-white/15'}`}
            onClick={() => setTab(t)}
            data-test={`tab-${t}`}>
            {t === 'songs' ? '点歌' : `队列 ${queueSnap.items.length}`}
          </button>
        ))}
      </div>
      {toast && <div className="absolute inset-x-0 top-16 z-20 mx-auto w-fit rounded-full bg-black/80 px-5 py-2 text-white">{toast}</div>}
      {sheetSong && (
        <SingModeSheet
          song={sheetSong}
          onClose={() => setSheetSong(null)}
          onConfirm={(plan) => {
            addToQueue(sheetSong, plan);
            setSheetSong(null);
          }}
        />
      )}
      {tab === 'queue' && <RemoteQueue />}
      <div className={tab === 'queue' ? 'hidden' : 'flex items-center gap-3 bg-black/40 p-3'}>
        <input
          className="min-w-0 flex-1 rounded-full bg-white/10 px-5 py-3 text-lg text-white placeholder-white/40 outline-none"
          placeholder="搜歌名 / 歌手 / English"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          data-test="search-input"
        />
        <button
          className={`rounded-full px-5 py-3 text-lg font-semibold text-white ${onlyChinese ? 'bg-[#ff375f]' : 'bg-white/15'}`}
          onClick={() => setOnlyChinese(!onlyChinese)}
          data-test="language-toggle">
          {onlyChinese ? '中文' : '全部'}
        </button>
      </div>
      {permissions !== 'write' && <div className="bg-black/60 p-2 text-center text-white">这台手机没有点歌权限</div>}
      <div className={tab === 'queue' ? 'hidden' : 'min-h-0 flex-auto'}>
      <CustomVirtualization
        forceRenderItem={-1}
        Footer={<div style={{ height: unit * 3.75 }} className="hidden max-lg:landscape:block" />}
        overScan={200}
        components={{}}
        context={{}}
        groupSizes={[itemsToRender.length]}
        groupHeaderHeight={1}
        groupContent={() => null}
        itemHeight={unit * 3.75}
        itemContent={(index, _groupIndex, itemProps) => {
          const song = itemsToRender[index];

          const canSelect = permissions === 'write';
          const queued = queueSnap.items.some((q) => q.songId === song.id);
          return (
            <SongListItem
              data-test={song.id}
              left={<SongCover title={song.title} songId={song.id} />}
              topText={
                <>
                  {song.title}
                  {(song as { tracksCount?: number }).tracksCount! > 1 && (
                    <span className="ml-2 rounded-md bg-[#0a84ff] px-1.5 py-0.5 align-middle text-sm font-bold">对唱</span>
                  )}
                </>
              }
              bottomText={song.artist}
              {...itemProps}
              onClick={() => {
                if (!canSelect || queued) return;
                if (others.length === 0) addToQueue(song, myId ? { mode: 'solo', singers: [{ id: myId, name: me?.name ?? '我' }] } : undefined);
                else setSheetSong({ id: song.id, title: song.title, artist: song.artist, tracksCount: (song as { tracksCount?: number }).tracksCount });
              }}
              action={canSelect ? <span className="text-xl text-[#ff375f]">{queued ? '已点' : '＋'}</span> : null}
            />
          );
        }}
      />
      </div>
    </div>
  );
}
export default RemoteSongList;

interface ItemProps extends ComponentProps<'div'> {
  left: React.ReactNode;
  action: React.ReactNode;
  topText: React.ReactNode;
  bottomText: React.ReactNode;
}

/**
 * A row in the list. `bg-black/40` is the default card surface, the same one `Box` is built from —
 * callers only spell out a background when their row deviates from it: `/50` for a song already on
 * the saved list, `/75` for an artist group header, which is a bar and matches the toolbar directly
 * above the list rather than the rows under it.
 */
const SongListItem = ({ className, left, action, topText, bottomText, ...props }: ItemProps) => {
  return (
    <div
      className={cn(
        `relative flex h-15 items-center gap-4 overflow-hidden border-b border-white/5 bg-transparent px-4 transition-all duration-100 active:bg-white/10`,
        className,
      )}
      {...props}>
      <div className="flex min-w-8 items-center justify-center">{left}</div>
      <div className="flex flex-col justify-center gap-1 overflow-hidden">
        <span className="text-lg font-semibold whitespace-nowrap text-white">{topText}</span>
        <span className="text-sm whitespace-nowrap text-white/55">{bottomText}</span>
      </div>
      <div className="absolute top-0 right-0 bottom-0 flex items-center justify-center gap-4 pr-3">{action}</div>
    </div>
  );
};

// 没有专辑封面：用歌名算出渐变色块 + 首字（和电视首页一致）
function SongCover({ title, songId }: { title: string; songId?: string }) {
  // 有 NAS 专辑封面就盖在色块上（懒加载，失败露出色块）
  const cover = useCoverUrl(songId);
  const [bad, setBad] = useState(false);
  useEffect(() => setBad(false), [cover]);
  let h = 0;
  for (const ch of title) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return (
    <div
      className="relative flex h-11 w-11 items-center justify-center overflow-hidden rounded-lg text-xl font-bold text-white/90"
      style={{ background: `linear-gradient(135deg, hsl(${h},72%,58%), hsl(${(h + 45) % 360},70%,34%))` }}>
      {[...title][0]}
      {cover && !bad && (
        <img
          src={cover}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setBad(true)}
          className="absolute inset-0 h-full w-full object-cover"
        />
      )}
    </div>
  );
}
