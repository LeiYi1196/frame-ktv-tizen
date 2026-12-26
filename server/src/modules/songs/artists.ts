// TVLab 本地新增（2026-11-12）：歌手聚合 —— 电视「歌手页」和手机「歌手」页共用。
// 把曲库按「主歌手」分组（去掉 feat 之后的部分），给出每位歌手的歌曲数、封面歌曲、是否中文歌手。
import { normalizeSearchText, searchSongs } from '~/modules/songs/search-songs';

export interface ArtistSong {
  id: string;
  title: string;
  artist: string;
  language: string[];
  tracksCount?: number;
}

export interface ArtistEntry<T extends ArtistSong = ArtistSong> {
  name: string;
  songs: T[];
  /** 用这首歌的封面当歌手头像（取第一首有汉字歌名的，没有就第一首） */
  coverSongId: string;
  /** 歌手有中文歌（歌单默认只看中文时用来过滤） */
  chinese: boolean;
}

const hasHan = (t: string) => /[㐀-鿿]/.test(t);

export const mainArtistName = (artist: string) => artist.split(/ feat\.? /i)[0].trim();

// 按歌手分组并排序：歌手名是汉字的在前，其次歌曲多的在前，再按名字
export function buildArtists<T extends ArtistSong>(songs: T[], onlyChinese: boolean): ArtistEntry<T>[] {
  const map = new Map<string, T[]>();
  for (const s of songs) {
    const name = mainArtistName(s.artist);
    if (!name) continue;
    const list = map.get(name);
    if (list) list.push(s);
    else map.set(name, [s]);
  }
  const result: ArtistEntry<T>[] = [];
  for (const [name, list] of map) {
    const chinese = list.some((s) => s.language.includes('Chinese'));
    if (onlyChinese && !chinese) continue;
    const cover = list.find((s) => hasHan(s.title)) ?? list[0];
    result.push({ name, songs: list, coverSongId: cover.id, chinese });
  }
  return result.sort(
    (a, b) =>
      Number(hasHan(b.name)) - Number(hasHan(a.name)) ||
      b.songs.length - a.songs.length ||
      a.name.localeCompare(b.name),
  );
}

// 歌手名搜索：复用歌曲搜索的归一化 + 别名（「jay chou」「zhoujielun」能找到周杰伦）
export function searchArtists<T extends ArtistSong>(artists: ArtistEntry<T>[], query: string): ArtistEntry<T>[] {
  if (!normalizeSearchText(query)) return artists;
  // 借 searchSongs 的匹配：每个歌手造一条「歌名为空」的记录，只比歌手名
  const hits = new Set(searchSongs(artists.map((a) => ({ title: '', artist: a.name, ref: a })), query).map((x) => x.ref));
  return artists.filter((a) => hits.has(a));
}

// 歌手的歌：汉字歌名在前（自己造的汉字谱），再按歌名
export function artistSongs<T extends ArtistSong>(entry: ArtistEntry<T>): T[] {
  return [...entry.songs].sort(
    (a, b) => Number(hasHan(b.title)) - Number(hasHan(a.title)) || a.title.localeCompare(b.title, 'zh'),
  );
}
