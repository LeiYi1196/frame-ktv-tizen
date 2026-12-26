// TVLab 本地新增（2026-11-12）：手机「点歌」页（重做）。
// 顶部一个大搜索框 + 🎤 语音按钮；没搜索时显示热门歌手快捷入口；列表整行可点，点歌手名进歌手页。
import { useMemo } from 'react';

import { buildArtists } from '~/modules/songs/artists';
import { searchSongs } from '~/modules/songs/search-songs';
import { Avatar, PINK, Row, VirtualRows } from '~/routes/remote-mic/picker/song-rows';
import useVoiceInput from '~/routes/remote-mic/picker/use-voice-input';
import { PickSong, SongPicker, useSearchState } from '~/routes/remote-mic/picker/use-song-picker';

const hasHan = (t: string) => /[㐀-鿿]/.test(t);

export function SearchBox({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
}) {
  const voice = useVoiceInput(onChange);
  const listening = voice.state === 'listening';
  return (
    <div className="flex-none bg-black/40 px-3 pt-3 pb-2">
      <div className="flex items-center gap-2 rounded-full bg-white/10 pr-1.5 pl-5">
        <input
          className="min-w-0 flex-1 bg-transparent py-3.5 text-lg text-white placeholder-white/40 outline-none"
          placeholder={placeholder}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          enterKeyHint="search"
          data-test="search-input"
        />
        {value && (
          <button className="px-2 text-2xl text-white/60 active:opacity-60" onClick={() => onChange('')} aria-label="清除">
            ✕
          </button>
        )}
        <button
          className={`flex h-11 w-11 flex-none items-center justify-center rounded-full text-2xl active:opacity-70 ${listening ? 'animate-pulse bg-[#ff375f] text-white' : 'bg-white/15 text-white'}`}
          onClick={() => (listening ? voice.stop() : voice.start())}
          aria-label="语音搜歌"
          data-test="voice-search">
          🎤
        </button>
      </div>
      {listening && (
        <div className="mt-2 rounded-2xl bg-[#ff375f]/20 px-4 py-2 text-lg text-white" data-test="voice-interim">
          正在听…{voice.interim ? <span className="ml-2 font-semibold">{voice.interim}</span> : <span className="ml-2 text-white/60">说「周杰伦」或「青花瓷」</span>}
        </div>
      )}
      {voice.error && (
        <div className="mt-2 flex items-start justify-between gap-2 rounded-2xl bg-white/10 px-4 py-2 text-base text-[#ffd479]">
          <span>{voice.error}</span>
          <button className="flex-none text-white/60" onClick={voice.clearError}>
            ✕
          </button>
        </div>
      )}
      {!voice.supported && !voice.error && value === '' && (
        <div className="mt-1 px-2 text-sm text-white/40">想语音搜歌：点输入框，用键盘上的 🎤 说话</div>
      )}
    </div>
  );
}

export default function SongsPage({
  picker,
  onOpenArtist,
  onBrowseArtists,
}: {
  picker: SongPicker;
  onOpenArtist: (name: string) => void;
  onBrowseArtists: () => void;
}) {
  const [search, setSearch] = useSearchState('');
  const { songList, onlyChinese, setOnlyChinese, pick, canSelect, queuedIds } = picker;

  const results = useMemo(() => {
    // 有搜索词时搜全部曲库，没搜索词才按「中文 / 全部」过滤，汉字歌名排前
    const base = onlyChinese && !search.trim() ? songList.filter((s) => s.language.includes('Chinese')) : songList;
    const found = searchSongs(base, search);
    return search ? found : [...found].sort((a, b) => Number(hasHan(b.title)) - Number(hasHan(a.title)));
  }, [songList, onlyChinese, search]);

  // 热门歌手：中文歌手里歌最多的 12 位（没搜索时显示）
  const hot = useMemo(
    () => (search.trim() ? [] : buildArtists(songList, true).sort((a, b) => b.songs.length - a.songs.length).slice(0, 12)),
    [songList, search],
  );

  return (
    <div className="relative flex h-full min-h-0 flex-auto flex-col overflow-hidden">
      {picker.overlay}
      <SearchBox value={search} onChange={setSearch} placeholder="搜歌名 / 歌手 / English" />
      <button className="mx-3 my-2 flex flex-none items-center justify-between rounded-2xl border border-white/10 bg-white/5 px-4 py-3 text-left text-white" onClick={onBrowseArtists} data-test="browse-artists">
        <span><strong className="block text-lg">♬ 按歌手点歌</strong><span className="text-sm text-white/50">找到喜欢的歌手，选一首拿手歌</span></span><span className="text-2xl text-[#ff375f]">›</span>
      </button>
      <div className="flex flex-none items-center gap-3 bg-black/40 px-3 pb-2">
        <div className="no-scrollbar flex min-w-0 flex-1 gap-2 overflow-x-auto">
          {hot.map((a) => (
            <button
              key={a.name}
              className="flex flex-none items-center gap-2 rounded-full bg-white/10 py-1.5 pr-4 pl-1.5 text-base text-white active:bg-white/20"
              onClick={() => onOpenArtist(a.name)}>
              <Avatar name={a.name} songId={a.coverSongId} round size={32} />
              {a.name}
            </button>
          ))}
          {search.trim() && <div className="py-1.5 text-base text-white/60">{results.length} 首结果</div>}
        </div>
        <button
          className={`flex-none rounded-full px-4 py-2 text-base font-semibold text-white ${onlyChinese ? 'bg-[#ff375f]' : 'bg-white/15'}`}
          onClick={() => setOnlyChinese(!onlyChinese)}
          data-test="language-toggle">
          {onlyChinese ? '中文' : '全部'}
        </button>
      </div>
      <div className="min-h-0 flex-auto">
        <VirtualRows<PickSong>
          items={results}
          empty={search ? `没有找到「${search}」，换个词试试` : '曲库加载中…'}
          render={(song, _i, props) => (
            <SongRow song={song} picker={picker} canSelect={canSelect} queued={queuedIds.has(song.id)} onOpenArtist={onOpenArtist} {...props} />
          )}
        />
      </div>
    </div>
  );
}

// 一首歌：整行点歌；副标题的歌手名可点，进这位歌手的歌
export function SongRow({
  song,
  picker,
  canSelect,
  queued,
  onOpenArtist,
  showArtist = true,
  ...rest
}: {
  song: PickSong;
  picker: SongPicker;
  canSelect: boolean;
  queued: boolean;
  onOpenArtist?: (name: string) => void;
  showArtist?: boolean;
  style?: React.CSSProperties;
}) {
  return (
    <Row
      data-test={song.id}
      left={<Avatar name={song.title} songId={song.id} />}
      title={
        <>
          {song.title}
          {(song.tracksCount ?? 1) > 1 && <span className="ml-2 rounded-md bg-[#0a84ff] px-1.5 py-0.5 align-middle text-sm font-bold">对唱</span>}
        </>
      }
      subtitle={
        showArtist ? (
          <span
            onClick={(e) => {
              if (!onOpenArtist) return;
              e.stopPropagation();
              onOpenArtist(song.artist.split(/ feat\.? /i)[0]);
            }}>
            {song.artist}
          </span>
        ) : undefined
      }
      right={
        canSelect ? (
          <span
            className="flex h-10 min-w-14 flex-none items-center justify-center rounded-full px-3 text-base font-bold"
            style={queued ? { background: 'rgba(255,255,255,.12)', color: 'rgba(255,255,255,.6)' } : { background: PINK, color: '#fff' }}>
            {queued ? '已点' : '点歌'}
          </span>
        ) : null
      }
      onClick={() => picker.pick(song)}
      {...rest}
    />
  );
}
