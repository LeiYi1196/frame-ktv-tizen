// TVLab（2026-12-22）：录音合成。手机传人声 + 对时分段，这里用 ffmpeg 和伴奏混成一段 mix.m4a。
// 目录 DATA_DIR/rec/<recId>/：<mic 哈希>.voice（各手机人声）、meta.json、mix.m4a
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';

const ROOT = join(process.env.DATA_DIR || '/app/data', 'rec');
const STEMS = process.env.STEMS_DIR || '/app/stems';
const MAX_UPLOAD = 40 * 1024 * 1024;
const MAX_TOTAL = 20 * 1024 ** 3;
const TIMEOUT_MS = 60_000;
const ID = /^[0-9a-f]{32}$/;

// Mac 上的 ffmpeg 没有 rubberband，启动时探测一次
const HAS_RUBBERBAND = / rubberband /.test(spawnSync('ffmpeg', ['-hide_banner', '-filters'], { encoding: 'utf8' }).stdout ?? '');

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// 所有写操作（合成 / 删除）排成一队：同一时间只跑一个 ffmpeg，meta 也不会互相覆盖
let tail = Promise.resolve();
const queued = (job) => {
  const run = tail.then(job);
  tail = run.catch(() => {});
  return run;
};

const ffmpeg = (args) =>
  new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', ...args], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr.on('data', (d) => (err = (err + d).slice(-2000)));
    const timer = setTimeout(() => child.kill('SIGKILL'), TIMEOUT_MS);
    child.on('error', (e) => (clearTimeout(timer), reject(e)));
    child.on('close', (code) => {
      clearTimeout(timer);
      code === 0 ? resolve() : reject(new Error(`ffmpeg 失败（${code}）：${err}`));
    });
  });

const pitchFilter = (n) => {
  if (!n) return '';
  const f = 2 ** (n / 12);
  return HAS_RUBBERBAND ? `,rubberband=pitch=${f}` : `,aresample=48000,asetrate=${Math.round(48000 * f)},aresample=48000,atempo=${1 / f}`;
};

const sec = (ms) => (ms / 1000).toFixed(3);

/** 把 tracks（[{file, segments}]）和伴奏混成 out，返回成品秒数 */
async function mix(meta, tracks, out) {
  // 人声比伴奏晚到 offsetMs，往前挪；挪到 0 之前的部分裁掉
  const placed = tracks.map((t) =>
    t.segments
      .map(({ at, song, dur }) => {
        const start = song - meta.offsetMs;
        const cut = Math.max(0, -start);
        return { at: at + cut, start: start + cut, dur: dur - cut };
      })
      .filter((s) => s.dur > 0),
  );
  const all = placed.flat();
  if (!all.length) throw new HttpError(400, '没有可用的人声');
  const from = Math.max(0, Math.min(...all.map((s) => s.start)) - 3000);
  const to = Math.max(...all.map((s) => s.start + s.dur)) + 3000;

  const inputs = ['-i', join(STEMS, `${meta.songId}.inst.webm`)];
  const graph = [
    `[0:a]atrim=start=${sec(from)}:end=${sec(to)},asetpts=PTS-STARTPTS${pitchFilter(meta.pitch)},aresample=48000,aformat=channel_layouts=stereo[inst]`,
  ];
  const voices = [];
  placed.forEach((segments, k) => {
    if (!segments.length) return;
    inputs.push('-i', tracks[k].file);
    const input = inputs.length / 2 - 1;
    const n = segments.length;
    graph.push(`[${input}:a]asetpts=PTS-STARTPTS,aresample=48000:async=1,asplit=${n}${segments.map((_, i) => `[r${k}_${i}]`).join('')}`);
    segments.forEach((s, i) => {
      graph.push(`[r${k}_${i}]atrim=start=${sec(s.at)}:duration=${sec(s.dur)},asetpts=PTS-STARTPTS,adelay=${Math.round(s.start - from)}:all=1[s${k}_${i}]`);
    });
    const joined = segments.map((_, i) => `[s${k}_${i}]`).join('') + (n > 1 ? `amix=inputs=${n}:normalize=0,` : '');
    graph.push(
      `${joined}highpass=f=80,acompressor=threshold=0.125:ratio=3:attack=10:release=200,volume=${meta.voice},aecho=0.8:0.9:60:0.15,aformat=channel_layouts=stereo[v${k}]`,
    );
    voices.push(`[v${k}]`);
  });
  graph.push(`[inst]${voices.join('')}amix=inputs=${voices.length + 1}:normalize=0,alimiter=limit=0.95:level=disabled[out]`);

  await ffmpeg([...inputs, '-filter_complex', graph.join(';'), '-map', '[out]', '-t', sec(to - from), '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-f', 'mp4', out]);
  return Math.round((to - from) / 1000);
}

const readMeta = async (id) => {
  try {
    return JSON.parse(await readFile(join(ROOT, id, 'meta.json'), 'utf8'));
  } catch {
    return null;
  }
};

const info = ({ id, songId, title, artist, at, sec: length, offsetMs, voice, tracks }) => ({
  id, songId, title, artist, names: Object.values(tracks).map((t) => t.name), at, sec: length, offsetMs, voice,
});

/** 重新合成并落盘；成功后才替换原来的成品和 meta。fresh = 刚上传、还没改名的人声 */
async function render(meta, fresh) {
  const dir = join(ROOT, meta.id);
  const tmp = join(dir, 'mix.tmp');
  const tracks = Object.entries(meta.tracks).map(([key, t]) => ({
    segments: t.segments,
    file: fresh?.key === key ? fresh.file : join(dir, `${key}.voice`),
  }));
  try {
    meta.sec = await mix(meta, tracks, tmp);
    if (fresh) await rename(fresh.file, join(dir, `${fresh.key}.voice`));
    await rename(tmp, join(dir, 'mix.m4a'));
    await writeFile(join(dir, 'meta.tmp'), JSON.stringify(meta));
    await rename(join(dir, 'meta.tmp'), join(dir, 'meta.json'));
  } finally {
    await rm(tmp, { force: true });
  }
  return info(meta);
}

const bad = (cond, message) => {
  if (cond) throw new HttpError(400, message);
};
const text = (v, max) => typeof v === 'string' && v.length <= max;

function parseTrackMeta(header) {
  let m;
  try {
    m = JSON.parse(decodeURIComponent(header));
  } catch {
    throw new HttpError(400, 'x-rec-meta 不对');
  }
  bad(!m || !text(m.mic, 100) || !m.mic || !text(m.name, 60) || !text(m.title, 300) || !text(m.artist, 300), '字段不对');
  // songId 只允许伴奏目录里真有的文件名
  bad(!text(m.songId, 200) || !m.songId || /[/\\\0]|\.\./.test(m.songId) || !existsSync(join(STEMS, `${m.songId}.inst.webm`)), '没有这首歌的伴奏');
  bad(!Number.isInteger(m.pitch) || Math.abs(m.pitch) > 12, 'pitch 不对');
  const ms = (v) => Number.isFinite(v) && v >= 0 && v <= 3_600_000;
  bad(!Array.isArray(m.segments) || !m.segments.length || m.segments.length > 200 || !m.segments.every((s) => s && ms(s.at) && ms(s.song) && ms(s.dur) && s.dur > 0), 'segments 不对');
  return { ...m, segments: m.segments.map(({ at, song, dur }) => ({ at, song, dur })) };
}

async function totalSize() {
  let sum = 0;
  for (const entry of await readdir(ROOT, { recursive: true, withFileTypes: true }).catch(() => [])) {
    if (entry.isFile()) sum += (await stat(join(entry.parentPath, entry.name)).catch(() => null))?.size ?? 0;
  }
  return sum;
}

async function addTrack(req, id) {
  const header = req.headers['x-rec-meta'];
  bad(!header, '缺少 x-rec-meta');
  const track = parseTrackMeta(header);
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > MAX_UPLOAD) throw new HttpError(413, '录音太大');
  if ((await totalSize()) + declared > MAX_TOTAL) throw new HttpError(507, '录音空间满了');

  const dir = join(ROOT, id);
  await mkdir(dir, { recursive: true });
  const key = createHash('sha1').update(track.mic).digest('hex').slice(0, 16);
  const file = join(dir, `${key}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`);
  try {
    let size = 0;
    const limit = new Transform({
      transform(chunk, _enc, cb) {
        size += chunk.length;
        cb(size > MAX_UPLOAD ? new HttpError(413, '录音太大') : null, chunk);
      },
    });
    await pipeline(req, limit, createWriteStream(file));
    bad(!size, '录音是空的');

    return await queued(async () => {
      await mkdir(dir, { recursive: true });
      const meta = (await readMeta(id)) ?? {
        id, songId: track.songId, title: track.title, artist: track.artist, at: Date.now(), offsetMs: 180, voice: 1, tracks: {},
      };
      bad(meta.songId !== track.songId, '歌不一致');
      meta.pitch = track.pitch;
      meta.tracks[key] = { name: track.name, segments: track.segments };
      return render(meta, { key, file });
    });
  } finally {
    await rm(file, { force: true });
    // 第一次就失败的不留空目录
    await queued(async () => {
      if ((await readdir(dir).catch(() => null))?.length === 0) await rm(dir, { recursive: true, force: true });
    });
  }
}

async function adjust(req, id) {
  bad(!/^application\/json\b/i.test(req.headers['content-type'] || ''), '要 application/json');
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    bad(body.length > 1000, '请求太大');
  }
  let patch;
  try {
    patch = JSON.parse(body);
  } catch {
    throw new HttpError(400, 'JSON 不对');
  }
  const inRange = (v, min, max) => v === undefined || (Number.isFinite(v) && v >= min && v <= max);
  bad(!patch || !inRange(patch.offsetMs, -500, 800) || !inRange(patch.voice, 0.3, 3), '超出范围');
  return queued(async () => {
    const meta = await readMeta(id);
    if (!meta) throw new HttpError(404, '没有这条录音');
    meta.offsetMs = patch.offsetMs ?? meta.offsetMs;
    meta.voice = patch.voice ?? meta.voice;
    return render(meta);
  });
}

async function list() {
  const ids = (await readdir(ROOT).catch(() => [])).filter((n) => ID.test(n));
  const metas = await Promise.all(ids.map(readMeta));
  return metas.filter(Boolean).sort((a, b) => b.at - a.at).map(info);
}

async function sendMix(req, res, id) {
  const meta = await readMeta(id);
  const file = join(ROOT, id, 'mix.m4a');
  const st = await stat(file).catch(() => null);
  if (!meta || !st) throw new HttpError(404, '没有这条录音');
  // no-store：重新合成后不能读到旧的
  const headers = { 'Content-Type': 'audio/mp4', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
  if (new URL(req.url, 'http://x').searchParams.get('dl') === '1') {
    const name = encodeURIComponent(`${meta.title}.m4a`).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    headers['Content-Disposition'] = `attachment; filename="recording.m4a"; filename*=UTF-8''${name}`;
  }
  let start = 0;
  let end = st.size - 1;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (range && (range[1] || range[2])) {
    if (range[1]) {
      start = Number(range[1]);
      if (range[2]) end = Math.min(end, Number(range[2]));
    } else start = Math.max(0, st.size - Number(range[2]));
    if (start > end) return res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }).end();
    headers['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
  }
  res.writeHead(headers['Content-Range'] ? 206 : 200, { ...headers, 'Content-Length': end - start + 1 });
  if (req.method === 'HEAD') return res.end();
  createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
}

const json = (res, status, data) => res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' }).end(JSON.stringify(data));

async function route(req, res, path) {
  const [id, action, ...rest] = path.slice('/stems/rec/'.length).split('/');
  const get = req.method === 'GET' || req.method === 'HEAD';
  if (id === 'list' && !action && get) return json(res, 200, await list());
  const m4a = /^([0-9a-f]{32})\.m4a$/.exec(id);
  if (m4a && !action && get) return sendMix(req, res, m4a[1]);
  bad(!ID.test(id) || rest.length > 0, 'recId 不对');
  if (action === 'track' && req.method === 'POST') return json(res, 200, await addTrack(req, id));
  if (action === 'adjust' && req.method === 'POST') return json(res, 200, await adjust(req, id));
  if (action === undefined && req.method === 'DELETE') {
    await queued(() => rm(join(ROOT, id), { recursive: true, force: true }));
    return json(res, 200, { ok: true });
  }
  throw new HttpError(404, '没有这个接口');
}

export const handleRecordings = (req, res, path) => {
  if (!path.startsWith('/stems/rec/')) return false;
  route(req, res, path).catch((e) => {
    if (!e.status) console.error('[rec]', e.message);
    if (res.headersSent || res.destroyed) return res.destroy();
    req.resume(); // 把没读完的请求体丢掉，客户端才收得到错误码
    json(res, e.status || 500, { error: e.status ? e.message : '合成失败' });
  });
  return true;
};
