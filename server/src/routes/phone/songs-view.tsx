// 正拿手机：点歌。搜索 + 语音，热门歌手，整行点歌；点歌手进他的歌。
import { useEffect, useMemo, useRef, useState } from 'react';

import { Icon } from '~/modules/elements/akui/icon';
import { artistSongs, buildArtists, searchArtists } from '~/modules/songs/artists';
import { searchSongs } from '~/modules/songs/search-songs';
import { useSubscription } from '~/modules/remote-mic/network/client/hooks/use-subscription';
import { bestOf, favsOf, loadSingRecords, toggleFav, useSingRecords } from '~/modules/songs/sing-records';
import useRemoteMicName from '~/routes/remote-mic/hooks/use-remote-mic-name';
import { Avatar, VirtualRows } from '~/routes/remote-mic/picker/song-rows';
import { PickSong, SongPicker, useSearchState } from '~/routes/remote-mic/picker/use-song-picker';
import useVoiceInput from '~/routes/remote-mic/picker/use-voice-input';

const hasHan = (t: string) => /[㐀-鿿]/.test(t);

function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  const voice = useVoiceInput(onChange);
  const listening = voice.state === 'listening';
  return (
    <>
      <div className={`phn-search ${listening ? 'on' : ''}`}>
        <Icon icon="ic:baseline-search" size={6} />
        <input value={listening ? voice.interim : value} placeholder={listening ? '正在听…说歌名或歌手' : placeholder} onChange={(e) => onChange(e.target.value)} enterKeyHint="search" data-test="search-input" />
        {value && !listening && <button onClick={() => onChange('')} aria-label="清除"><Icon icon="ic:baseline-close" size={5} /></button>}
        {voice.supported && (
          <button onClick={() => (listening ? voice.stop() : voice.start())} aria-label="语音搜歌" data-test="voice-search"><Icon icon="ic:baseline-mic" size={6} /></button>
        )}
      </div>
      {voice.error && <button className="phn-note" onClick={voice.clearError}>{voice.error}</button>}
    </>
  );
}

function SongRow({ song, picker, onArtist, style }: { song: PickSong; picker: SongPicker; onArtist?: (name: string) => void; style?: React.CSSProperties }) {
  const queued = picker.queuedIds.has(song.id);
  const records = useSingRecords();
  const { name } = useRemoteMicName();
  const best = bestOf(records.songs[song.id]);
  const fav = favsOf(records, name).includes(song.id);
  return (
    <div className="phn-row phn-song" style={style} onClick={() => picker.pick(song)} data-test={song.id}>
      <Avatar name={song.title} songId={song.id} size={52} />
      <div>
        <b>{song.title}</b>
        <span>
          {(song.tracksCount ?? 1) > 1 && <u>对唱</u>}
          {best && <i>★{best.stars.toFixed(1)} {best.name} </i>}
          {song.artist}
        </span>
      </div>
      <button className={fav ? 'fav' : ''} aria-label={fav ? '取消收藏' : '收藏'} aria-pressed={fav} data-test="fav" onClick={(e) => (e.stopPropagation(), void toggleFav(name, song.id))}>
        <Icon icon={fav ? 'ic:baseline-favorite' : 'ic:baseline-favorite-border'} size={5} />
      </button>
      {onArtist && (
        <button aria-label={`${song.artist}的歌`} onClick={(e) => (e.stopPropagation(), onArtist(song.artist.split(/ feat\.? /i)[0]))}><Icon icon="ic:baseline-person" size={5} /></button>
      )}
      {picker.canSelect && <strong className={queued ? 'done' : ''}>{queued ? '已点' : '点'}</strong>}
    </div>
  );
}

export default function SongsView({ picker }: { picker: SongPicker }) {
  const [search, setSearch] = useSearchState('');
  const [page, setPage] = useState<{ artist?: string } | null>(null); // null = 点歌首页；{} = 歌手列表
  const [artistSearch, setArtistSearch] = useState('');
  const { songList, onlyChinese, setOnlyChinese } = picker;
  const [tab, setTab] = useState<'sung' | 'fav' | null>(null); // null = 按中文 / 全部
  const records = useSingRecords();
  const { name } = useRemoteMicName();

  // 进页面取一次；一首歌结束（playback-state 从有变无）约 2 秒后再取一次
  const playing = !!useSubscription('playback-state');
  const wasPlaying = useRef(playing);
  useEffect(() => void loadSingRecords(), []);
  useEffect(() => {
    if (wasPlaying.current && !playing) setTimeout(() => void loadSingRecords(), 2000);
    wasPlaying.current = playing;
  }, [playing]);

  // 唱过（最近的在前）/ 我的收藏（新收藏的在前）
  const saved = useMemo(() => {
    if (!tab) return [];
    const ids = tab === 'fav' ? favsOf(records, name) : Object.entries(records.songs).sort((a, b) => b[1].at - a[1].at).map(([id]) => id);
    const byId = new Map(songList.map((s) => [s.id, s]));
    return ids.flatMap((id) => byId.get(id) ?? []);
  }, [tab, records, name, songList]);

  const results = useMemo(() => {
    // 有搜索词时搜全部曲库，没搜索词才按「中文 / 全部」过滤，汉字歌名排前
    if (search.trim()) return searchSongs(songList, search);
    const base = onlyChinese ? songList.filter((s) => s.language.includes('Chinese')) : songList;
    return [...base].sort((a, b) => Number(hasHan(b.title)) - Number(hasHan(a.title)));
  }, [songList, onlyChinese, search]);
  const artists = useMemo(() => buildArtists(songList, false), [songList]);
  const hot = useMemo(() => artists.filter((a) => a.chinese).sort((a, b) => b.songs.length - a.songs.length).slice(0, 16), [artists]);
  const shownArtists = useMemo(() => searchArtists(onlyChinese ? artists.filter((a) => a.chinese) : artists, artistSearch), [artists, onlyChinese, artistSearch]);
  const open = page?.artist ? artists.find((a) => a.name === page.artist) : undefined;
  const openSongs = useMemo(() => (open ? artistSongs(open) : []), [open]);

  // current：当前选中的「唱过 / 收藏」；歌手页传 null，只有中文 / 全部
  const lang = (current: typeof tab, extra?: boolean) => (
    <div className="phn-seg" data-test="language-toggle">
      <button className={!current && onlyChinese ? 'on' : ''} onClick={() => (setTab(null), setOnlyChinese(true))}>中文</button>
      <button className={!current && !onlyChinese ? 'on' : ''} onClick={() => (setTab(null), setOnlyChinese(false))}>全部</button>
      {extra && <button className={current === 'sung' ? 'on' : ''} onClick={() => setTab('sung')} data-test="tab-sung">唱过</button>}
      {extra && <button className={current === 'fav' ? 'on' : ''} onClick={() => setTab('fav')} data-test="tab-fav">收藏</button>}
    </div>
  );
  const back = (to: typeof page) => <button className="phn-back" onClick={() => setPage(to)} aria-label="返回" data-test="phone-back"><Icon icon="ic:baseline-arrow-back" size={6} /></button>;

  if (page?.artist)
    return (
      <section className="phn-page">
        <div className="phn-artist">
          {back(null)}
          <Avatar name={page.artist} songId={open?.coverSongId} round size={64} />
          <div><h2>{page.artist}</h2><span>{openSongs.length} 首歌</span></div>
        </div>
        <div className="phn-list">
          <VirtualRows<PickSong> items={openSongs} empty="曲库里没有这位歌手的歌" render={(s, _i, props) => <SongRow key={s.id} song={s} picker={picker} {...props} />} />
        </div>
      </section>
    );
  if (page)
    return (
      <section className="phn-page">
        <div className="phn-artist">{back(null)}<div><h2>歌手</h2></div>{lang(null)}</div>
        <SearchBox value={artistSearch} onChange={setArtistSearch} placeholder="搜歌手 / 拼音" />
        <div className="phn-list">
          <VirtualRows
            items={shownArtists}
            empty={artistSearch ? `没有找到「${artistSearch}」` : '曲库加载中…'}
            render={(a, _i, props) => (
              <div key={a.name} className="phn-row" onClick={() => setPage({ artist: a.name })} data-test={`artist-${a.name}`} {...props}>
                <Avatar name={a.name} songId={a.coverSongId} round size={52} />
                <div><b>{a.name}</b><span>{a.songs.length} 首</span></div>
                <Icon icon="ic:baseline-keyboard-arrow-right" size={6} />
              </div>
            )}
          />
        </div>
      </section>
    );
  const inSaved = !search.trim() && tab !== null;
  const shown = inSaved ? saved : results;
  return (
    <section className="phn-page">
      <SearchBox value={search} onChange={setSearch} placeholder="搜歌名、歌手、拼音" />
      {!search.trim() && (
        <div className="phn-hot">
          <button onClick={() => setPage({})} data-test="browse-artists"><i><Icon icon="ic:round-people-alt" size={7} /></i>全部歌手</button>
          {hot.map((a) => (
            <button key={a.name} onClick={() => setPage({ artist: a.name })}><Avatar name={a.name} songId={a.coverSongId} round size={60} />{a.name}</button>
          ))}
        </div>
      )}
      <div className="phn-bar">
        <span>{search.trim() ? `${results.length} 首结果` : `${shown.length} 首歌`}</span>
        {!search.trim() && lang(tab, true)}
      </div>
      <div className="phn-list">
        <VirtualRows<PickSong>
          items={shown}
          empty={inSaved ? (tab === 'sung' ? '还没有唱过的歌' : '还没有收藏，点一下心形') : search ? `没有找到「${search}」，换个词试试` : '曲库加载中…'}
          render={(s, _i, props) => <SongRow key={s.id} song={s} picker={picker} onArtist={inSaved ? undefined : (artist) => setPage({ artist })} {...props} />}
        />
      </div>
    </section>
  );
}
