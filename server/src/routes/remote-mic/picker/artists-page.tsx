// TVLab 本地新增（2026-11-12）：手机「歌手」页：歌手列表（可搜、可语音）→ 点一位进他的歌 → 点歌。
import { useMemo, useState } from 'react';

import { artistSongs, buildArtists, searchArtists } from '~/modules/songs/artists';
import { Avatar, Row, VirtualRows } from '~/routes/remote-mic/picker/song-rows';
import { SearchBox, SongRow } from '~/routes/remote-mic/picker/songs-page';
import { PickSong, SongPicker } from '~/routes/remote-mic/picker/use-song-picker';

export default function ArtistsPage({
  picker,
  openName,
  setOpenName,
  onBack,
}: {
  picker: SongPicker;
  openName: string | null;
  setOpenName: (name: string | null) => void;
  onBack: () => void;
}) {
  const { songList, onlyChinese, setOnlyChinese, canSelect, queuedIds } = picker;
  const [search, setSearch] = useState('');
  const all = useMemo(() => buildArtists(songList, false), [songList]);
  const shown = useMemo(
    () => searchArtists(onlyChinese ? all.filter((a) => a.chinese) : all, search),
    [all, onlyChinese, search],
  );
  const open = openName ? all.find((a) => a.name === openName) : undefined;
  const songs = useMemo(() => (open ? artistSongs(open) : []), [open]);

  // 歌手的歌
  if (openName) {
    return (
      <div className="relative flex h-full min-h-0 flex-auto flex-col overflow-hidden">
        {picker.overlay}
        <div className="flex flex-none items-center gap-3 bg-black/40 px-3 py-3">
          <button className="flex h-11 w-11 flex-none items-center justify-center rounded-full bg-white/10 text-2xl text-white active:opacity-60" onClick={() => setOpenName(null)} aria-label="返回歌手列表" data-test="artist-back">
            ‹
          </button>
          <Avatar name={openName} songId={open?.coverSongId} round size={52} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-2xl font-extrabold text-white">{openName}</div>
            <div className="text-base text-white/60">{songs.length} 首歌</div>
          </div>
        </div>
        <div className="min-h-0 flex-auto">
          <VirtualRows<PickSong>
            items={songs}
            empty="曲库里没有这位歌手的歌"
            render={(song, _i, props) => (
              <SongRow song={song} picker={picker} canSelect={canSelect} queued={queuedIds.has(song.id)} showArtist={false} {...props} />
            )}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="relative flex h-full min-h-0 flex-auto flex-col overflow-hidden">
      <button className="flex-none px-4 pt-3 text-left text-lg text-[#ff375f]" onClick={onBack}>‹ 返回点歌</button>
      <SearchBox value={search} onChange={setSearch} placeholder="搜歌手 / 拼音 / English" />
      <div className="flex flex-none items-center justify-between bg-black/40 px-4 pb-2">
        <span className="text-base text-white/60">{shown.length} 位歌手</span>
        <button
          className={`rounded-full px-4 py-2 text-base font-semibold text-white ${onlyChinese ? 'bg-[#ff375f]' : 'bg-white/15'}`}
          onClick={() => setOnlyChinese(!onlyChinese)}>
          {onlyChinese ? '中文' : '全部'}
        </button>
      </div>
      <div className="min-h-0 flex-auto">
        <VirtualRows
          items={shown}
          empty={search ? `没有找到歌手「${search}」` : '曲库加载中…'}
          render={(a, _i, props) => (
            <Row
              key={a.name}
              data-test={`artist-${a.name}`}
              left={<Avatar name={a.name} songId={a.coverSongId} round />}
              title={a.name}
              subtitle={`${a.songs.length} 首`}
              right={<span className="flex-none pr-1 text-2xl text-white/40">›</span>}
              onClick={() => setOpenName(a.name)}
              {...props}
            />
          )}
        />
      </div>
    </div>
  );
}
