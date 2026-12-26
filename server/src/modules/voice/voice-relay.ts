// TVLab（2026-11-13）：人声「中转直传」—— 收发都放到后台线程（Worker），不再经过页面主线程
//
// 背景：直传（voice-pcm.ts，WebRTC 数据通道）在真机上把延迟从 450ms+ 压到了缓冲 120ms，但还是偏大。
// 读数显示网络没问题（往返 7ms），问题在电视页面卡：10 秒内 6 次卡顿、最长 75ms，数据通道只能在主线程收包，
// 页面一卡包就成团到（间隔峰值 99ms，正常 9ms），播放缓冲被一路顶到 145ms。
// 这个内核（Chromium 120）不能把数据通道交给 Worker，但 WebSocket 可以直接开在 Worker 里。
// 做法：手机和电视各开一个 Worker 连 NAS 的 /stems/voice-relay（见 nas/stems-server.mjs），
//   手机：采集节点（音频线程）──MessagePort──▶ Worker ──WebSocket──▶ NAS
//   电视：NAS ──WebSocket──▶ Worker ──MessagePort──▶ 播放节点（音频线程）
// 两头都不碰主线程。口令（随机 32 位十六进制）由手机生成，放在 voice-sig 的 offer 里告诉电视。
// 握手和直传一样：手机每 300ms 发 'hello'，电视的播放节点就绪后回 'ok'；等不到就退回直传 / 音轨。

/** 手机等电视经中转回 'ok' 的最长时间（从 offer 发出算起），超过就退回数据通道直传 */
export const RELAY_HANDSHAKE_TIMEOUT_MS = 4000;

export const newRelayToken = () => {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
};

export const isRelayToken = (token: unknown): token is string => typeof token === 'string' && /^[0-9a-f]{32}$/.test(token);

export const relayUrl = (token: string, role: 'tv' | 'phone') =>
  `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}/stems/voice-relay?ch=${token}&role=${role}`;

// ---- 电视端 Worker：每部手机一条 WebSocket，收到的声音包直接转给那部手机的播放节点 ----
// 主线程 → Worker：{cmd:'open', id, url, port?}（port = 通到播放节点的 MessagePort；没有就把包发回主线程转交）
//                  {cmd:'gain', id, gain}（告诉 NAS 转给原生播放程序时乘多少；重连后自动补发）、{cmd:'close', id}
// Worker → 主线程：{id, hello:true}（手机握手到了，已回 ok）、{id, frame}（没有 port 时）、
//                  {id, netGap}（每秒一次：这一秒里相邻两包到达 Worker 的最大间隔，毫秒 —— 纯网络 + 手机发送的抖动）
export const RELAY_RX_WORKER = `
const conns = new Map();
function sendGain(c) { if (c.ws && c.ws.readyState === 1) c.ws.send('g:' + c.gain); }
function connect(c) {
  const ws = new WebSocket(c.url);
  ws.binaryType = 'arraybuffer';
  c.ws = ws;
  ws.onopen = () => sendGain(c);
  ws.onmessage = (ev) => {
    const d = ev.data;
    if (typeof d === 'string') {
      if (d === 'hello') { ws.send('ok'); postMessage({ id: c.id, hello: true }); }
      return;
    }
    const now = performance.now();
    if (c.last && now - c.last < 500 && now - c.last > c.gap) c.gap = now - c.last;
    c.last = now;
    if (now - c.told > 1000) { postMessage({ id: c.id, netGap: Math.round(c.gap) }); c.told = now; c.gap = 0; }
    if (c.port) c.port.postMessage(d, [d]); else postMessage({ id: c.id, frame: d }, [d]);
  };
  ws.onclose = () => {
    // 中转断了（NAS 重启 / 网络抖）：1 秒后重连，手机那头不用管
    if (c.dead || conns.get(c.id) !== c) return;
    c.retry = setTimeout(() => connect(c), 1000);
  };
}
function closeConn(id) {
  const c = conns.get(id);
  if (!c) return;
  c.dead = true;
  conns.delete(id);
  clearTimeout(c.retry);
  try { c.ws.close(); } catch (e) {}
  try { if (c.port) c.port.close(); } catch (e) {}
}
onmessage = (e) => {
  const m = e.data;
  if (m.cmd === 'open') {
    closeConn(m.id);
    const c = { id: m.id, url: m.url, port: m.port || null, ws: null, retry: 0, dead: false, last: 0, gap: 0, told: 0, gain: m.gain };
    conns.set(m.id, c);
    connect(c);
  } else if (m.cmd === 'gain') {
    const c = conns.get(m.id);
    if (c && c.gain !== m.gain) { c.gain = m.gain; sendGain(c); }
  } else if (m.cmd === 'close') {
    closeConn(m.id);
  }
};
`;

// ---- 手机端 Worker：一条 WebSocket，握手 + 把采集节点送来的声音包发出去 ----
// 主线程 → Worker：{cmd:'open', url}、{cmd:'port', port}（采集节点的 MessagePort，每次开唱换一个）、
//                  {cmd:'frame', frame}（采集节点不支持直连时由主线程转交）、{cmd:'close'}
// Worker → 主线程：{ok:true}（电视回了 ok）、{closed:true}（连接断了）
export const RELAY_TX_WORKER = `
let ws = null, port = null, hello = 0, dead = false;
function send(frame) {
  // 发不出去（拥塞）就丢，不排队——排队就是延迟
  if (ws && ws.readyState === 1 && ws.bufferedAmount < 16000) ws.send(frame);
}
onmessage = (e) => {
  const m = e.data;
  if (m.cmd === 'open') {
    ws = new WebSocket(m.url);
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => {
      const h = () => { if (ws.readyState === 1) ws.send('hello'); };
      h();
      hello = setInterval(h, 300);
    };
    ws.onmessage = (ev) => {
      if (ev.data === 'ok') { clearInterval(hello); hello = 0; postMessage({ ok: true }); }
    };
    ws.onclose = () => { clearInterval(hello); if (!dead) postMessage({ closed: true }); };
  } else if (m.cmd === 'port') {
    try { if (port) port.close(); } catch (err) {}
    port = m.port;
    port.onmessage = (ev) => send(ev.data);
  } else if (m.cmd === 'frame') {
    send(m.frame);
  } else if (m.cmd === 'close') {
    dead = true;
    clearInterval(hello);
    try { if (ws) ws.close(); } catch (err) {}
    close();
  }
};
`;

/** 用 Blob 地址起一个普通 Worker（和 voice-pcm.ts 的做法一致，不用改打包配置）；不支持时抛错 */
export const createRelayWorker = (code: string): Worker => {
  if (typeof Worker === 'undefined' || typeof MessageChannel === 'undefined') throw new Error('无 Worker');
  const url = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
  // 不立刻 revoke：有的浏览器是异步去取脚本的，提前收回会起不来（只有一两个，不回收也无妨）
  return new Worker(url);
};
