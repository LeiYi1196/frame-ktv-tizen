// TVLab 本地新增（2026-11-12）：手机点歌的数据和动作，点歌页 / 歌手页共用（从原 remote-song-list.tsx 拆出）。
// 曲库（含电视端自定义歌）、点歌 = 加入队列、两部以上手机时先选唱法、提示条。
import { uniqBy } from 'es-toolkit';
import { useEffect, useMemo, useState } from 'react';
import createPersistedState from 'use-persisted-state';

import { SongPreview } from '~/interfaces';
import { serverRpc } from '~/modules/remote-mic/network/client';
import { SingPlan } from '~/modules/songs/sing-mode';
import useSongIndex from '~/modules/songs/hooks/use-song-index';
import SongDao from '~/modules/songs/songs-service';
import usePermissions from '~/routes/remote-mic/hooks/use-permissions';
import { useSubscription } from '~/modules/remote-mic/network/client/hooks/use-subscription';
import { useQueueSnapshot } from '~/routes/remote-mic/panels/remote-song-list/remote-queue';
import SingModeSheet, { SheetSong, useMics } from '~/routes/remote-mic/panels/remote-song-list/sing-mode-sheet';
import { ConnectionStatuses } from '~/routes/remote-mic/remote-mic';
import { ArtistSong } from '~/modules/songs/artists';

export interface PickSong extends ArtistSong {
  tracksCount?: number;
}

const useOnlyChinese = createPersistedState<boolean>('remote-mic-only-chinese');
export const useSearchState = createPersistedState<string>('remote-mic-song-list-search');

type SongListOverrides = Awaited<ReturnType<typeof serverRpc.songs.getSongList>>;

export default function useSongPicker(connectionStatus: ConnectionStatuses) {
  const permissions = usePermissions();
  const originalSongList = useSongIndex();
  const queueSnap = useQueueSnapshot();
  const playback = useSubscription('playback-state');
  const [wantChinese, setOnlyChinese] = useOnlyChinese(true);
  // 曲库里一首中文歌都没有时，默认的「只看中文」会让列表空着，改成看全部
  const onlyChinese =
    wantChinese && (!originalSongList.data.length || originalSongList.data.some((s) => s.language.includes('Chinese')));
  const [toast, setToast] = useState('');
  const { others, me, myId } = useMics();
  const [sheetSong, setSheetSong] = useState<SheetSong | null>(null);

  // 电视端自定义歌 / 删除的歌（连上后取一次，失败不重试直到重连）
  const [overrides, setOverrides] = useState<SongListOverrides | undefined>();
  const [fetchError, setFetchError] = useState(false);
  useEffect(() => {
    if (connectionStatus === 'connected') setFetchError(false);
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
                language: song.language,
                tracksCount: song.tracksCount,
              }) as PickSong,
          )
          .concat(
            ...(overrides?.custom ?? []).map(
              (song) => ({ ...song, id: SongDao.generateSongFile(song) }) as unknown as PickSong,
            ),
          ),
        (song) => song.id,
      ),
    [originalSongList.data, overrides],
  );

  const flash = (text: string) => {
    setToast(text);
    setTimeout(() => setToast(''), 2200);
  };
  const addToQueue = (song: PickSong, plan?: SingPlan) =>
    serverRpc.queue
      .add({ id: song.id, title: song.title, artist: song.artist }, plan)
      .then(() => flash(`已点：${song.title}`))
      .catch((e: Error) => flash(e.message));

  const canSelect = permissions === 'write';
  const queuedIds = useMemo(() => new Set([...queueSnap.items.map((q) => q.songId), ...(playback?.id ? [playback.id] : [])]), [queueSnap.items, playback?.id]);

  // 点一首歌：只有我一部手机直接按独唱入队；还有别的手机在线先弹唱法选择
  const pick = (song: PickSong) => {
    if (!canSelect || queuedIds.has(song.id)) return;
    if (others.length === 0) void addToQueue(song, myId ? { mode: 'solo', singers: [{ id: myId, name: me?.name ?? '我' }] } : undefined);
    else setSheetSong({ id: song.id, title: song.title, artist: song.artist, tracksCount: song.tracksCount });
  };

  const overlay = (
    <>
      {toast && (
        <div className="pointer-events-none absolute inset-x-0 top-3 z-30 mx-auto w-fit max-w-[90%] truncate rounded-full bg-black/85 px-5 py-2 text-lg text-white shadow-lg">
          {toast}
        </div>
      )}
      {sheetSong && (
        <SingModeSheet
          song={sheetSong}
          onClose={() => setSheetSong(null)}
          onConfirm={(plan) => {
            void addToQueue(sheetSong as PickSong, plan);
            setSheetSong(null);
          }}
        />
      )}
      {!canSelect && <div className="bg-black/60 p-2 text-center text-white">这台手机没有点歌权限</div>}
    </>
  );

  return { songList, onlyChinese, setOnlyChinese, pick, canSelect, queuedIds, queueCount: queueSnap.items.length, overlay };
}

export type SongPicker = ReturnType<typeof useSongPicker>;
export type { SongPreview };
