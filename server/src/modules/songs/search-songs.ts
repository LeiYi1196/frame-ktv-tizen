// TVLab 本地新增（2026-11-08）：点歌搜索 —— 同时搜歌名和歌手，支持中文和英文。
// 规则：搜索词按空格拆成几段，每一段都要在「歌名 / 歌手 / 别名」里出现（子串匹配，不区分大小写和音调符号）；
// 排序：歌名完全一致 > 歌手完全一致 > 歌名开头 > 歌手开头 > 其他；同分保持曲库原顺序。
// 中文歌手的英文 / 拼音别名在 ARTIST_ALIASES 里补（曲库里汉字歌手没有英文名，不加别名就搜不到）。

// 汉字歌手 → 英文名 / 拼音，搜索时一起参与匹配（新增汉字歌手时在这里加一行）
const ARTIST_ALIASES: Record<string, string> = {
  周杰伦: 'jay chou zhou jie lun zhoujielun',
  陶喆: 'david tao tao zhe taozhe',
  方大同: 'khalil fong fang da tong fangdatong',
};

// 歌名的其他叫法（歌名里是数字、嘴上念汉字的），搜索时一起参与匹配
const TITLE_ALIASES: Record<string, string> = {
  '飞机场的10:30': '飞机场的十点半 飞机场十点半 飞机场10点半',
};

// 统一成小写、去音调符号、全角转半角；标点换成空格
export function normalizeSearchText(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^0-9a-z぀-ヿ㐀-鿿가-힯]+/g, ' ')
    .trim();
}

interface Searchable {
  title: string;
  artist: string;
}

// 每首歌的归一化文本只算一次
const cache = new WeakMap<object, { title: string; artist: string; all: string }>();
function prepared(song: Searchable) {
  let p = cache.get(song);
  if (!p) {
    const title = normalizeSearchText(song.title);
    const alias = ARTIST_ALIASES[song.artist] ?? '';
    const artist = normalizeSearchText(`${song.artist} ${alias}`);
    // all 里去掉空格再放一份，「jaychou」「zhoujielun」这类连写也能命中
    const all = `${title} ${artist} ${(title + artist).replace(/ /g, '')} ${TITLE_ALIASES[song.title] ?? ''}`;
    p = { title, artist, all };
    cache.set(song, p);
  }
  return p;
}

export function searchSongs<T extends Searchable>(list: T[], query: string): T[] {
  const q = normalizeSearchText(query);
  if (!q) return list;
  const tokens = q.split(' ');
  const compact = q.replace(/ /g, '');

  const scored: { song: T; score: number; index: number }[] = [];
  list.forEach((song, index) => {
    const p = prepared(song);
    // 每一段都要命中（或者整句去掉空格后命中，比如「jay chou」对「jaychou」）
    const ok = tokens.every((t) => p.all.includes(t)) || p.all.includes(compact);
    if (!ok) return;
    const titleNoSpace = p.title.replace(/ /g, '');
    const artistNoSpace = p.artist.replace(/ /g, '');
    let score = 5;
    if (titleNoSpace === compact) score = 0;
    else if (song.artist.toLowerCase() === q || p.artist.split(' ').includes(q)) score = 1;
    else if (titleNoSpace.startsWith(compact)) score = 2;
    else if (artistNoSpace.startsWith(compact)) score = 3;
    else if (titleNoSpace.includes(compact) || artistNoSpace.includes(compact)) score = 4;
    scored.push({ song, score, index });
  });
  return scored.sort((a, b) => a.score - b.score || a.index - b.index).map((s) => s.song);
}

// TVLab（2026-11-12）：语音识别出来的是整句话（「我想听周杰伦的青花瓷」「播放 青花瓷」），
// 去掉口语前缀 / 后缀和「的」，只留搜索词。识别结果带的句末标点也一并去掉。
const VOICE_PREFIX = /^(?:请|麻烦|帮我|给我|我想听|我要听|想听|我想要?|我要|想要|来一首|来首|来个|来点|播放|放一首|放首|点一首|点首|点歌|唱一首|唱首|搜索|搜一下|查找|找一下|听一下|听一首|听首)+/;
const VOICE_SUFFIX = /(?:这首歌|的歌曲|的歌|吧|吗|呢|谢谢)+$/;
export function cleanVoiceQuery(text: string): string {
  let t = text.trim().replace(/[。！？!?,，、.\s]+$/g, '');
  for (let i = 0; i < 3; i++) {
    const n = t.replace(VOICE_PREFIX, '').replace(VOICE_SUFFIX, '').trim();
    if (n === t) break;
    t = n;
  }
  // 「周杰伦的青花瓷」→「周杰伦 青花瓷」：两段都要命中才算（searchSongs 按空格拆段）
  t = t.replace(/(?<=[㐀-鿿A-Za-z0-9])的(?=[㐀-鿿A-Za-z0-9])/, ' ');
  return t || text.trim();
}
