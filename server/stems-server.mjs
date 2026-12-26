// TVLab：伴奏音轨静态服务（容器内 3011 端口，Caddy 把 /stems/* 转过来）
// 只提供 /app/stems 下的 .webm 和 index.json，支持 Range（<audio> 拖进度 / 跳前奏要靠它）。
// Worker 的静态资源服务不支持 Range，所以音轨不走它，也不打进镜像（目录从 NAS ~/karaoke-stems 挂进来）。
import { appendFile, createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { join } from 'node:path';

import { handleRecords } from './ktv-records.mjs'; // 唱过 / 最好成绩 / 收藏（2026-12-22）
import { handleRecordings } from './recordings.mjs'; // 录音合成（2026-12-22）

const ROOT = process.env.STEMS_DIR || '/app/stems';
const PORT = Number(process.env.STEMS_PORT || 3011);
const TYPES = { '.webm': 'audio/webm', '.json': 'application/json; charset=utf-8', '.jpg': 'image/jpeg' }; // jpg = 歌单专辑封面（2026-11-09）

// ---- 遥控器语音搜歌中转（2026-11-12）----
// 电视上的 homegrab 在按住麦克风键期间把状态 / 识别文字 POST 到 :3011/voice/event（只在局域网，Caddy 不转发这个路径，
// 请求头 X-Voice-Key 必须和 /app/stems/.voice-key 一致；密钥文件在 NAS 上，不进 git）。
// 电视页（Frame KTV 点歌页）经 Caddy 的 /stems/voice-events 用 SSE 收到这些事件：{type:'listening'|'text'|'error'|'idle', text?}
const voiceClients = new Set();
const readVoiceKey = () => {
  try {
    return readFileSync(join(ROOT, '.voice-key'), 'utf8').trim();
  } catch {
    return '';
  }
};
const keyOk = (given) => {
  const want = Buffer.from(readVoiceKey());
  const got = Buffer.from(String(given || ''));
  // 没配密钥一律拒绝；等长再比较（timingSafeEqual 要求等长）
  return want.length > 0 && want.length === got.length && timingSafeEqual(want, got);
};
const VOICE_TYPES = new Set(['listening', 'text', 'error', 'idle']);
const broadcastVoice = (evt) => {
  const line = `data: ${JSON.stringify(evt)}\n\n`;
  for (const c of voiceClients) c.write(line);
};
setInterval(() => {
  for (const c of voiceClients) c.write(': ping\n\n'); // 心跳，防止代理断掉空闲连接
}, 20000).unref();

const handleVoice = (req, res, path) => {
  if (path === '/stems/voice-events' && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 2000\n: hello\n\n');
    voiceClients.add(res);
    req.on('close', () => voiceClients.delete(res));
    return true;
  }
  if (path === '/voice/event' && req.method === 'POST') {
    if (!keyOk(req.headers['x-voice-key'])) {
      res.writeHead(403).end();
      return true;
    }
    let body = '';
    req.on('data', (d) => {
      body += d;
      if (body.length > 4096) req.destroy(); // 识别文字不会长
    });
    req.on('end', () => {
      let j;
      try {
        j = JSON.parse(body);
      } catch {
        res.writeHead(400).end();
        return;
      }
      if (!j || !VOICE_TYPES.has(j.type)) {
        res.writeHead(400).end();
        return;
      }
      const evt = { type: j.type, ...(typeof j.text === 'string' ? { text: j.text.slice(0, 200) } : {}) };
      broadcastVoice(evt);
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, listeners: voiceClients.size }));
    });
    return true;
  }
  return false;
};

// ---- 人声中转（2026-11-13）：手机 → 电视的原始 PCM 包，走 WebSocket ----
// 为什么要中转：电视浏览器（Chromium 120）的 WebRTC 数据通道只能在页面主线程收包，页面一卡（歌词 / YouTube 播放器）
// 包就成团到，播放缓冲被顶到 150ms。WebSocket 可以开在后台线程（Worker）里，收包不再受页面卡顿影响。
// 路径 /stems/voice-relay?ch=<随机口令>&role=tv|phone（Caddy 的 /stems/* 规则会把升级请求一起转过来）。
// 口令由手机随机生成，经房间信令告诉电视；同一个口令下 phone 发的二进制帧原样转给 tv，短文本（握手 hello / ok）双向转。
// 不引依赖，手写最小的 WebSocket：只处理不分片的文本 / 二进制帧、ping / pong / close。
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const RELAY_MAX_FRAME = 4096; // 一包 PCM 776 字节，留足余量；超过就断开
const RELAY_MAX_CHANNELS = 64;
const RELAY_MAX_PER_ROLE = 4;
const RELAY_BACKLOG = 32 * 1024; // 对端积压超过这么多就丢包不排队（排队 = 延迟）
const RELAY_PING_MS = 5000; // 每 5 秒 ping 一次
const RELAY_DEAD_MS = 15000; // 15 秒没收到对方任何字节（包括 pong）就当断线释放（2026-11-13：WLAN 掉线时 TCP 迟迟不报 close）
const relayChannels = new Map(); // 口令 → { tv:Set<conn>, phone:Set<conn> }

const wsFrame = (opcode, payload) => {
  const n = payload.length;
  const head = n < 126 ? Buffer.from([0x80 | opcode, n]) : Buffer.from([0x80 | opcode, 126, n >> 8, n & 0xff]);
  return Buffer.concat([head, payload]);
};

const relayClose = (conn) => {
  if (conn.closed) return;
  conn.closed = true;
  const chan = relayChannels.get(conn.ch);
  if (chan) {
    chan[conn.role].delete(conn);
    if (chan.tv.size === 0 && chan.phone.size === 0) relayChannels.delete(conn.ch);
  }
  conn.socket.destroy();
};

// 原生播放程序不经过电视网页，网页上的音量 / 静音管不到它：网页发 'g:<倍数>'，这里转发时乘上去。
// 静音也照发（全 0），原生程序那头的缓冲不断流；倍数变了在一包（约 9ms）内滑过去，不会咔哒响
// 放大后超过 0.7 的部分柔和压住，不硬削（硬削就是破音）
const soft = (x) => {
  const a = Math.abs(x);
  return a <= 0.7 ? x : Math.sign(x) * (0.7 + 0.3 * Math.tanh((a - 0.7) / 0.3));
};
const relayScale = (chan, payload) => {
  const from = chan.gainNow;
  const to = chan.gain;
  if (from === 1 && to === 1) return payload;
  const out = Buffer.from(payload);
  const n = (out.length - 8) >> 1;
  for (let i = 0; i < n; i++) {
    const v = (out.readInt16LE(8 + i * 2) / 32768) * (from + ((to - from) * (i + 1)) / n);
    out.writeInt16LE(Math.round(soft(v) * 32767), 8 + i * 2);
  }
  chan.gainNow = to;
  return out;
};

const relayOnFrame = (conn, opcode, payload) => {
  if (opcode === 0x8) return relayClose(conn); // 关闭
  if (opcode === 0x9) return void conn.socket.write(wsFrame(0xa, payload)); // ping → pong
  if (opcode === 0xa) return; // pong
  const chan = relayChannels.get(conn.ch);
  if (!chan) return;
  if (opcode === 0x2) {
    // 二进制 = 声音，只许手机 → 电视
    if (conn.role !== 'phone') return;
    // 电视上的原生播放程序（native=1，见 voice/k1）在线时只发给它，电视网页不再重复收和混音（省电视 CPU）；它一断开就自动发回网页
    const natives = [...chan.tv].filter((c) => c.native);
    const out = wsFrame(0x2, natives.length ? relayScale(chan, payload) : payload);
    for (const tv of natives.length ? natives : chan.tv) if (tv.socket.writableLength < RELAY_BACKLOG) tv.socket.write(out);
  } else if (opcode === 0x1 && payload.length <= 64) {
    const gain = conn.role === 'tv' && /^g:(\d+(?:\.\d+)?)$/.exec(payload.toString('latin1'));
    if (gain) return void (chan.gain = Math.min(4, +gain[1]));
    // 短文本 = 握手，转给对面那一侧
    const out = wsFrame(0x1, payload);
    for (const peer of chan[conn.role === 'tv' ? 'phone' : 'tv']) peer.socket.write(out);
  }
};

// 从收到的字节里拆帧：客户端发来的帧必须带掩码；分片帧 / 超长帧直接断开
const relayOnData = (conn, chunk) => {
  conn.lastSeen = Date.now();
  conn.buf = conn.buf.length ? Buffer.concat([conn.buf, chunk]) : chunk;
  for (;;) {
    const buf = conn.buf;
    if (buf.length < 2) return;
    const fin = buf[0] & 0x80;
    const opcode = buf[0] & 0x0f;
    const masked = buf[1] & 0x80;
    let len = buf[1] & 0x7f;
    let off = 2;
    if (len === 126) {
      if (buf.length < 4) return;
      len = buf.readUInt16BE(2);
      off = 4;
    } else if (len === 127) {
      return relayClose(conn);
    }
    if (!fin || !masked || opcode === 0x0 || len > RELAY_MAX_FRAME) return relayClose(conn);
    if (buf.length < off + 4 + len) return;
    const mask = buf.subarray(off, off + 4);
    const payload = Buffer.allocUnsafe(len);
    for (let i = 0; i < len; i++) payload[i] = buf[off + 4 + i] ^ mask[i & 3];
    conn.buf = buf.subarray(off + 4 + len);
    relayOnFrame(conn, opcode, payload);
    if (conn.closed) return;
  }
};

const handleRelayUpgrade = (req, socket, head) => {
  const url = new URL(req.url || '/', 'http://x');
  const ch = url.searchParams.get('ch') || '';
  const role = url.searchParams.get('role');
  const key = req.headers['sec-websocket-key'];
  const reject = (code) => socket.end(`HTTP/1.1 ${code}\r\nConnection: close\r\n\r\n`);
  if (url.pathname !== '/stems/voice-relay' || String(req.headers.upgrade).toLowerCase() !== 'websocket' || !key) return reject('404 Not Found');
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(ch) || (role !== 'tv' && role !== 'phone')) return reject('400 Bad Request');
  let chan = relayChannels.get(ch);
  if (!chan) {
    if (relayChannels.size >= RELAY_MAX_CHANNELS) return reject('503 Service Unavailable');
    relayChannels.set(ch, (chan = { tv: new Set(), phone: new Set(), gain: 1, gainNow: 1 }));
  }
  if (chan[role].size >= RELAY_MAX_PER_ROLE) {
    // 满了：踢掉最久没动静的那个（多半是掉线后没释放的旧连接），给重连的新连接让位
    let oldest = null;
    for (const c of chan[role]) if (!oldest || c.lastSeen < oldest.lastSeen) oldest = c;
    relayClose(oldest);
  }
  const accept = createHash('sha1').update(key + WS_GUID).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.setNoDelay(true); // 小包立刻发，不攒
  const conn = { socket, ch, role, native: role === 'tv' && url.searchParams.get('native') === '1', buf: Buffer.alloc(0), closed: false, lastSeen: Date.now() };
  chan[role].add(conn);
  socket.on('data', (d) => relayOnData(conn, d));
  if (head && head.length) relayOnData(conn, head); // 升级请求后面紧跟着的字节
  socket.on('close', () => relayClose(conn));
  socket.on('error', () => relayClose(conn));
};
setInterval(() => {
  // 心跳：防止代理掐掉空闲连接（不唱的时候没有声音包）；顺便清掉久无回应的死连接
  const now = Date.now();
  for (const chan of [...relayChannels.values()])
    for (const set of [chan.tv, chan.phone])
      for (const c of [...set]) {
        if (now - c.lastSeen > RELAY_DEAD_MS) relayClose(c);
        else c.socket.write(wsFrame(0x9, Buffer.alloc(0)));
      }
}, RELAY_PING_MS).unref();

// ---- 人声延迟测试日志（2026-11-13）----
// 手机每次「测一下延迟」后 POST /stems/voice-diag：结果 + 现场读数 + 幅度包络（没有声音内容）。
// 追加到容器里的 /tmp/voice-diag.jsonl（容器重建就没了，只是调试用）；单条 ≤128KB，文件到 8MB 就不再写。
const DIAG_FILE = process.env.VOICE_DIAG_FILE || '/tmp/voice-diag.jsonl';
const handleDiag = (req, res, path) => {
  if (path !== '/stems/voice-diag' || req.method !== 'POST') return false;
  const chunks = [];
  let size = 0;
  req.on('data', (d) => {
    size += d.length;
    if (size > 128 * 1024) req.destroy();
    else chunks.push(d);
  });
  req.on('end', () => {
    let j;
    try {
      j = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      res.writeHead(400).end();
      return;
    }
    let full = false;
    try {
      full = statSync(DIAG_FILE).size > 8 * 1024 * 1024;
    } catch {
      /* 文件还没有 */
    }
    if (!full && j && typeof j === 'object') appendFile(DIAG_FILE, JSON.stringify({ at: new Date().toISOString(), ...j }) + '\n', () => undefined);
    res.writeHead(full ? 507 : 200).end();
  });
  return true;
};

// ---- 人声中转：现在哪些口令上有手机（2026-11-13，电视原生播放用）----
// 电视上的原生播放程序不在网页里，拿不到手机随机生成的口令，所以来这里问。
// 只在局域网（:3011 直连；Caddy 不转发 /voice/*），并且要带 X-Voice-Key（和遥控器语音搜歌同一把密钥）。
// singing（2026-12-23）：电视播放页放歌时每 15 秒 POST /stems/ktv-singing 一次；homegrab 据此不在唱歌中途进屏保；
// 2026-12-25 起开唱、暂停、唱完也各报一次：唱的时候语音助手「小元」不听，唱完马上恢复。
const SINGING_TTL_MS = 45_000;
let singingAt = -Infinity;
const handleRelayList = (req, res, path) => {
  if (path === '/stems/ktv-singing' && req.method === 'POST') {
    singingAt = (req.url || '').endsWith('?stop') ? -Infinity : Date.now(); // 暂停 / 唱完 / 退出时带 ?stop，马上算停
    res.writeHead(204).end();
    return true;
  }
  if (path !== '/voice/relay-channels' || req.method !== 'GET') return false;
  if (!keyOk(req.headers['x-voice-key'])) {
    res.writeHead(403).end();
    return true;
  }
  // 停用电视原生播放的总开关：在伴奏文件夹里建 .native-off，它就看不到手机，2 秒内断开，人声退回网页
  const channels = existsSync(join(ROOT, '.native-off')) ? [] : [...relayChannels].map(([ch, c]) => ({ ch, phone: c.phone.size, tv: c.tv.size }));
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ channels, singing: Date.now() - singingAt < SINGING_TTL_MS }));
  return true;
};

const server = createServer((req, res) => {
  if (handleRelayList(req, res, (req.url || '').split('?')[0])) return;
  if (handleDiag(req, res, (req.url || '').split('?')[0])) return;
  if (handleVoice(req, res, (req.url || '').split('?')[0])) return;
  if (handleRecords(req, res, (req.url || '').split('?')[0])) return;
  if (handleRecordings(req, res, (req.url || '').split('?')[0])) return;
  // 只认 /stems/<文件名>，文件名只允许字母数字和 - _ .（防目录穿越）
  const m = /^\/stems\/([A-Za-z0-9_.-]+\.(webm|json|jpg))$/.exec(decodeURIComponent((req.url || '').split('?')[0]));
  if (!m || m[1].startsWith('.') || (req.method !== 'GET' && req.method !== 'HEAD')) {
    res.writeHead(404).end();
    return;
  }
  const file = join(ROOT, m[1]);
  let st;
  try {
    st = statSync(file);
  } catch {
    res.writeHead(404).end();
    return;
  }
  const headers = {
    'Content-Type': TYPES['.' + m[2]],
    'Accept-Ranges': 'bytes',
    // 音轨文件名带版本号参数，可以长缓存；索引要随时更新
    'Cache-Control': m[2] === 'json' ? 'no-cache' : 'public, max-age=604800',
  };
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (range && m[2] === 'webm') {
    let start = range[1] ? Number(range[1]) : st.size - Number(range[2]);
    let end = range[1] && range[2] ? Number(range[2]) : st.size - 1;
    if (!range[1]) end = st.size - 1;
    if (start < 0 || start >= st.size || end < start) {
      res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }).end();
      return;
    }
    end = Math.min(end, st.size - 1);
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
    if (req.method === 'HEAD') return res.end();
    createReadStream(file, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { ...headers, 'Content-Length': st.size });
  if (req.method === 'HEAD') return res.end();
  createReadStream(file).pipe(res);
});
server.on('upgrade', handleRelayUpgrade);
server.listen(PORT, '0.0.0.0', () => console.log(`[stems] ${ROOT} → :${PORT}`));
