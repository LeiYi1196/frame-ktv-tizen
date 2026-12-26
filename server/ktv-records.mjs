// 唱过 / 最好成绩 / 收藏（2026-12-22）。数据就是一个 JSON 文件，读改写全用同步 IO：
// Node 单线程，一次请求的「读 → 改 → 写」中间不会插进别的请求，不会丢更新。
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const BASE = '/stems/ktv-records';
const LIMIT = 8 * 1024;
const fileOf = () => join(process.env.DATA_DIR || '/app/data', 'records.json');

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const dict = () => Object.create(null);

// 所有对象都换成无原型的，名字 / songId 叫 __proto__ 也只是普通键
function load() {
  let text;
  try {
    text = readFileSync(fileOf(), 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return { songs: dict(), favs: dict() };
    throw e;
  }
  const data = JSON.parse(text, (_k, v) => (isObj(v) ? Object.assign(dict(), v) : v));
  // 结构不对也当损坏处理：抛错 → 500，原文件不动
  if (!isObj(data) || !isObj(data.songs) || !isObj(data.favs)) throw new Error('records.json 结构不对');
  return data;
}

function save(data) {
  const file = fileOf();
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file + '.tmp', JSON.stringify(data));
  renameSync(file + '.tmp', file);
}

const isId = (v) => typeof v === 'string' && v.length >= 1 && v.length <= 200;
const nameOf = (v) => {
  const n = typeof v === 'string' ? v.trim() : '';
  return n.length >= 1 && n.length <= 30 ? n : null;
};

function sung({ songId, scores }) {
  if (!isId(songId) || !Array.isArray(scores)) return null;
  const list = [];
  for (const s of scores) {
    const name = nameOf(s?.name);
    if (!name || !Number.isFinite(s.stars) || s.stars < 0 || s.stars > 5) return null;
    list.push({ name, stars: Math.round(s.stars * 100) / 100 });
  }
  const data = load();
  const rec = data.songs[songId] ?? { n: 0, at: 0, best: dict() };
  const before = Object.assign(dict(), rec.best);
  const first = Object.keys(before).length === 0; // 这首歌还没有任何成绩
  const newBest = new Set();
  for (const { name, stars } of list) {
    if (stars <= 0) continue;
    if (first || (name in before && stars > before[name])) newBest.add(name);
    if (!(name in rec.best) || stars > rec.best[name]) rec.best[name] = stars;
  }
  rec.n += 1;
  rec.at = Date.now();
  data.songs[songId] = rec;
  save(data);
  return { ok: true, newBest: [...newBest] };
}

function fav({ name, songId, on }) {
  const who = nameOf(name);
  if (!who || !isId(songId) || typeof on !== 'boolean') return null;
  const data = load();
  const rest = (data.favs[who] ?? []).filter((id) => id !== songId);
  data.favs[who] = on ? [songId, ...rest] : rest; // 新收藏放最前
  save(data);
  return { ok: true };
}

const send = (res, code, body) => {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
  res.end(body === undefined ? '' : JSON.stringify(body));
};

export const handleRecords = (req, res, path) => {
  const action = path === `${BASE}/sung` ? sung : path === `${BASE}/fav` ? fav : null;
  if (path !== BASE && !action) return false;
  if (req.method !== (action ? 'POST' : 'GET')) return send(res, 405), true;
  if (!action) {
    try {
      send(res, 200, load());
    } catch (e) {
      console.error('[records]', e.message);
      send(res, 500);
    }
    return true;
  }
  // 只收 application/json：跨站的「简单请求」带不了这个类型
  if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] || '')) return send(res, 415), true;
  const chunks = [];
  let size = 0;
  req.on('data', (d) => {
    size += d.length;
    if (size <= LIMIT) chunks.push(d);
  });
  req.on('end', () => {
    if (size > LIMIT) return send(res, 413);
    let body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      return send(res, 400);
    }
    if (!isObj(body)) return send(res, 400);
    try {
      const out = action(body);
      send(res, out ? 200 : 400, out ?? undefined);
    } catch (e) {
      console.error('[records]', e.message);
      send(res, 500);
    }
  });
  return true;
};
