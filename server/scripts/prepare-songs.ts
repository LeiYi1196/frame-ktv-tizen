// 容器启动时跑：把 songs/ 里的 UltraStar 谱（*.txt，可分子文件夹）整理进网页目录，并生成曲目清单。
// 网页按 /songs/<id>.txt 取谱，所以文件名随便起，这里统一换成 id，并把 id 写进谱里。
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { getSongPreview } from '../src/modules/songs/utils';
import convertTxtToSong from '../src/modules/songs/utils/convert-txt-to-song';
import getSongId from '../src/modules/songs/utils/get-song-id';

const [from = 'songs', to = 'build/client/songs'] = process.argv.slice(2);

const decode = (b: Buffer) => {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(b);
  } catch {
    return new TextDecoder('windows-1252').decode(b); // 老谱常用这个编码
  }
};
// 纯英文数字的歌用「歌手-歌名」；有中文等字符的会被删光或撞名，改用哈希
const makeId = (artist: string, title: string) =>
  /^[\x20-\x7e]*$/.test(artist + title) && getSongId({ artist, title })
    ? getSongId({ artist, title })
    : 'song-' + createHash('sha1').update(`${artist}|${title}`).digest('hex').slice(0, 10);

rmSync(to, { recursive: true, force: true });
mkdirSync(to, { recursive: true });
const list = new Map<string, unknown>();
for (const f of readdirSync(from, { recursive: true, encoding: 'utf8' }).sort()) {
  if (!f.toLowerCase().endsWith('.txt')) continue;
  try {
    let text = decode(readFileSync(path.join(from, f))).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    let song = convertTxtToSong(text);
    if (!song.title || !song.artist || !song.tracks.some((t) => t.sections.length)) throw new Error('缺歌名、歌手或音符');
    if (!/^#ALLKARAOKE_ID:\s*\S/m.test(text)) {
      text = `#ALLKARAOKE_ID:${makeId(song.artist, song.title)}\n${text}`;
      song = convertTxtToSong(text);
    }
    if (!/^[\w-]+$/.test(song.id)) throw new Error(`ALLKARAOKE_ID 只能用字母、数字、- 和 _：${song.id}`);
    if (list.has(song.id)) throw new Error(`id 重复：${song.id}`);
    writeFileSync(path.join(to, `${song.id}.txt`), text);
    list.set(song.id, getSongPreview(song));
    console.log(`[songs] ${song.id}  ←  ${f}`);
  } catch (e) {
    console.error(`[songs] 跳过 ${f}：${e instanceof Error ? e.message : e}`);
  }
}
writeFileSync(path.join(to, 'index.json'), JSON.stringify([...list.values()]));
console.log(`[songs] 共 ${list.size} 首`);
