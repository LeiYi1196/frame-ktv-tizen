// TVLab 本地新增（2026-11-08）：电视端极简首页（Apple Music 风格）。
// 左边：当前选中歌曲的大封面 + 歌名；右边：歌曲列表（默认只看中文）；左下：手机连接（房间码 + 二维码）。
// 遥控器只用方向键 / OK / 返回（用户的遥控器没有红绿黄蓝键，2026-11-10）：
// 上下选歌、左右翻页、OK 弹出「现在唱 / 加入队列」；列表顶再按上进顶部按钮（中文·全部 / 队列 / 扫码加人）；
// 队列里 OK 弹出「立即唱 / 顶到最前 / 上移 / 下移 / 删除」。颜色键仍保留作隐藏快捷键，屏幕上不再提示。
// 返回键逐层退：菜单 / 队列 / 歌手的歌 / 歌手列表先回上一层；点歌页最外层（列表或顶部按钮）按两次返回退出 Frame KTV。
// 手机点歌只入队，点「开始演唱」后开唱；演唱中手机继续浏览和排队。
// 唱歌画面在 stage/tv-singing.tsx。
import { QRCodeSVG } from 'qrcode.react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { v4 } from 'uuid';

import { GAME_MODE, SingSetup, SongPreview } from '~/interfaces';
import CameraManager from '~/modules/camera/camera-manager';
import events from '~/modules/game-events/game-events';
import { useEventEffect } from '~/modules/game-events/hooks';
import { MAX_PLAYERS, PlayerNumber } from '~/modules/players/player-number';
import PlayersManager, { PlayerEntity } from '~/modules/players/players-manager';
import RemoteMicManager from '~/modules/remote-mic/remote-mic-manager';
import { isDuetMode, MODE_NAME, planLabel, SingMode, SingPlan } from '~/modules/songs/sing-mode';
import useRemoteMicServerStatus from '~/modules/remote-mic/hooks/use-remote-mic-server-status';
import RemoteMicServer from '~/modules/remote-mic/network/server';
import { useCoverUrl } from '~/modules/songs/covers';
import useSongIndex from '~/modules/songs/hooks/use-song-index';
import { bestOf, loadSingRecords, useSingRecords } from '~/modules/songs/sing-records';
import { useRemoteMicAutoselect } from '~/routes/select-input/hooks/use-remote-mic-autoselect';
import { useVoiceSearchFeed } from '~/modules/voice/voice-search-feed';
import { searchSongs, cleanVoiceQuery } from '~/modules/songs/search-songs';
import { artistSongs, ArtistEntry, buildArtists, searchArtists } from '~/modules/songs/artists';
import { rememberSongShift } from '~/modules/audio/pitch-shift';
import {
  addSong,
  clearQueue,
  getSnapshot,
  moveSong,
  removeSong,
  takeSong,
  topSong,
  TV_ACTOR,
  useQueueItems,
} from '~/modules/songs/song-queue';
import { exitKtvApp } from './exit-app';
import TvSinging from './stage/tv-singing';

// 手机要走 HTTPS 才能用麦克风：Mac 上的 3443 代理（自签名证书）
const PHONE_ORIGIN = window.location.origin;
const ROWS = 7; // 队列为空时点歌页每页行数；队列非空时只显示 LIST_ROWS_WITH_QUEUE 行，下方留给「接下来」
const LIST_ROWS_WITH_QUEUE = 4;
const QUEUE_ROWS = 3;

const hasHan = (t: string) => /[㐀-鿿]/.test(t);

interface PickerState {
  song: SongPreview;
  mode: SingMode;
  refrain: boolean;
  swapped: boolean;
  row: number;
}
// 真对唱歌（双轨）只有「对唱」；单轨歌可选 合唱 / 一人一句 / 一人一段
const pickerModes = (song: SongPreview): SingMode[] =>
  song.tracksCount > 1 ? ['duet-real'] : ['chorus', 'duet-line', 'duet-block'];
const pickerRows = (st: PickerState) => [
  0,
  ...(st.mode === 'duet-line' || st.mode === 'duet-block' ? [1] : []),
  ...(isDuetMode(st.mode) ? [2] : []),
  3,
];

// 遥控器选完模式后的人员：对唱取前两部手机（可互换先后），合唱 = 全部手机
function pickerPlan(st: PickerState): SingPlan {
  const mics = RemoteMicManager.getRemoteMics().map((m) => ({ id: m.id, name: m.name }));
  if (!isDuetMode(st.mode)) return { mode: st.mode, singers: mics };
  const two = mics.slice(0, 2);
  return { mode: st.mode, refrain: st.refrain, singers: st.swapped ? two.reverse() : two };
}

// OK 键弹出的操作菜单：song = 点歌页选中的歌；queue = 队列里选中的一项
type MenuState =
  | { kind: 'song'; song: SongPreview; idx: number }
  | { kind: 'queue'; qid: string; title: string; idx: number };
const SONG_MENU = ['现在唱', '加入队列', '取消'] as const;
const QUEUE_MENU = ['立即唱', '顶到最前', '上移一位', '下移一位', '从队列删除', '取消'] as const;
const menuOptions = (m: MenuState): readonly string[] => (m.kind === 'song' ? SONG_MENU : QUEUE_MENU);
// 顶部按钮（2026-11-12 起）：中文 / 全部、歌手、队列、扫码加人；有搜索词时最后多一个「清除搜索」
type TopId = 'lang' | 'artists' | 'queue' | 'join' | 'start' | 'clear';
const topIdsOf = (hasSearch: boolean): TopId[] => ['lang', 'artists', 'queue', 'join', 'start', ...(hasSearch ? (['clear'] as TopId[]) : [])];
const isBack = (e: KeyboardEvent) => e.keyCode === 10009 || e.key === 'Backspace' || e.key === 'Escape';
// 点歌页最外层按返回：两次按键间隔在这之内才退出
const EXIT_CONFIRM_MS = 3000;

// 没有专辑封面：用歌名算出一个渐变色块 + 首字当封面
function hueOf(text: string) {
  let h = 0;
  for (const ch of text) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}

function Cover({ title, size, radius, songId }: { title: string; size: number; radius: number; songId?: string }) {
  const h = hueOf(title);
  // 有专辑封面就盖在渐变色块上（懒加载；加载失败自动露出色块）
  const cover = useCoverUrl(songId);
  const [bad, setBad] = useState(false);
  useEffect(() => setBad(false), [cover]);
  return (
    <div
      style={{
        position: 'relative',
        overflow: 'hidden',
        width: size,
        height: size,
        borderRadius: radius,
        flex: 'none',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontSize: size * 0.42,
        fontWeight: 700,
        color: 'rgba(255,255,255,.92)',
        background: `linear-gradient(135deg, hsl(${h},72%,58%), hsl(${(h + 45) % 360},70%,34%))`,
        boxShadow: size > 200 ? '0 30px 80px rgba(0,0,0,.5)' : 'none',
      }}>
      {[...title][0]}
      {cover && !bad && (
        <img
          src={cover}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setBad(true)}
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }}
        />
      )}
    </div>
  );
}

const CSS = `
.tv-wrap{position:fixed;inset:0;background:#0b0b0d;overflow:hidden;font-family:-apple-system,"SF Pro Display","PingFang SC","Helvetica Neue",sans-serif;color:#fff}
.tv-stage{position:absolute;left:50%;top:50%;width:1920px;height:1080px;transform-origin:center}
.tv-glow{position:absolute;inset:0;background:radial-gradient(900px 700px at 22% 38%,hsla(var(--h),80%,50%,.55),transparent 70%),radial-gradient(1100px 800px at 90% 100%,hsla(var(--h),70%,40%,.30),transparent 70%);transition:background .6s}
.tv-voice{position:absolute;left:50%;top:40px;transform:translateX(-50%);z-index:20;padding:16px 40px;border-radius:40px;background:rgba(255,55,95,.92);font-size:34px;font-weight:700;max-width:1200px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.tv-voice.err{background:rgba(90,90,100,.95)}
.tv-left{position:absolute;left:120px;top:90px;width:440px}
.tv-brand{display:flex;align-items:center;gap:14px;font-size:30px;font-weight:700;letter-spacing:2px;color:#ff375f;margin-bottom:30px}.tv-brand img{width:48px;height:48px;border-radius:12px}
.tv-title{font-size:56px;font-weight:700;margin-top:34px;line-height:1.15;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.tv-artist{font-size:34px;color:rgba(255,255,255,.62);margin-top:10px}
.tv-right{position:absolute;left:700px;right:120px;top:90px}
.tv-head{display:flex;align-items:baseline;gap:22px;flex-wrap:wrap;margin-bottom:26px}
.tv-h1{font-size:54px;font-weight:800}
.tv-sub{font-size:28px;color:rgba(255,255,255,.55)}
.tv-row{display:flex;align-items:center;gap:26px;height:90px;padding:0 24px;border-radius:22px;transition:background .15s,transform .15s}
.tv-row.on{background:rgba(255,255,255,.16);transform:scale(1.02);transform-origin:left center}
.tv-row-text{flex:1;min-width:0}
.tv-row-title{font-size:36px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tv-row-artist{font-size:26px;color:rgba(255,255,255,.55);margin-top:4px}
.tv-play{font-size:34px;color:#ff375f}
.tv-best{flex:none;display:flex;gap:10px;max-width:420px;font-size:30px;color:#ffd479;white-space:nowrap}.tv-best span{overflow:hidden;text-overflow:ellipsis}
.tv-notice{margin-top:20px;font-size:30px;color:#ffd479}
.tv-phone{position:absolute;left:120px;bottom:80px;display:flex;align-items:center;gap:26px;padding:22px 30px;border-radius:26px;background:rgba(255,255,255,.1)}
.tv-phone.small{padding:14px 26px}
.tv-qr{width:150px;height:150px;background:#fff;border-radius:14px;padding:8px;box-sizing:border-box;flex:none}
.tv-phone-label{font-size:28px;font-weight:600}
.tv-phone-url{font-size:21px;color:rgba(255,255,255,.55);margin-top:4px}
.tv-code{font-size:46px;font-weight:800;letter-spacing:8px;margin-top:6px}
.tv-phone.small .tv-code{font-size:30px;letter-spacing:5px;margin-top:2px;color:rgba(255,255,255,.8)}
.tv-join{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center}
.tv-join-title{font-size:64px;font-weight:800;margin-bottom:44px}
.tv-join-qr{width:560px;height:560px;background:#fff;border-radius:40px;padding:28px;box-sizing:border-box;box-shadow:0 40px 120px rgba(0,0,0,.6)}
.tv-join-sub{font-size:34px;color:rgba(255,255,255,.6);margin-top:40px;min-height:50px}
.tv-join-sub b{color:#fff}
.tv-queue{margin-top:22px;padding:14px 20px;border-radius:24px;background:rgba(255,255,255,.1);border:3px solid transparent}
.tv-queue.on{border-color:#ff375f;background:rgba(255,55,95,.14)}
.tv-queue-h{font-size:26px;font-weight:700;color:rgba(255,255,255,.7);margin-bottom:6px}
.tv-qrow{display:flex;align-items:center;gap:18px;height:62px;padding:0 14px;border-radius:14px;font-size:30px}
.tv-qrow.on{background:rgba(255,255,255,.2)}
.tv-qno{width:44px;color:#ff375f;font-weight:800}
.tv-qtitle{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:600}
.tv-qwho{font-size:24px;color:rgba(255,255,255,.55);flex:none}
.tv-picker{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:1000px;padding:40px 48px;border-radius:36px;background:rgba(20,20,24,.96);border:3px solid rgba(255,255,255,.18);z-index:5}
.tv-picker-h{font-size:40px;font-weight:800;margin-bottom:24px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tv-picker-row{display:flex;justify-content:space-between;align-items:center;height:84px;padding:0 28px;border-radius:20px;font-size:34px;color:rgba(255,255,255,.7)}
.tv-picker-row b{color:#fff;font-weight:700}
.tv-picker-row.on{background:rgba(255,55,95,.28)}
.tv-picker-tip{margin-top:20px;font-size:24px;color:rgba(255,255,255,.45)}
.tv-hint{position:absolute;right:120px;bottom:60px;font-size:32px;color:#fff}
.tv-exit{position:absolute;left:50%;top:40px;transform:translateX(-50%);z-index:21;padding:18px 44px;border-radius:40px;background:rgba(20,20,24,.94);border:3px solid rgba(255,255,255,.25);font-size:34px;font-weight:700;white-space:nowrap}
.tv-top{width:100%;display:flex;gap:16px;align-self:center}
.tv-btn{font-size:28px;font-weight:600;padding:10px 26px;border-radius:999px;background:rgba(255,255,255,.14);color:rgba(255,255,255,.85);white-space:nowrap;transition:background .15s,transform .15s}
.tv-btn.on{background:#fff;color:#111;transform:scale(1.06)}
.tv-btn.off{opacity:.45}
.tv-menu{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:760px;padding:36px 40px;border-radius:36px;background:rgba(20,20,24,.97);border:3px solid rgba(255,255,255,.18);z-index:6}
.tv-menu-h{font-size:38px;font-weight:800;margin-bottom:20px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tv-menu-row{height:80px;display:flex;align-items:center;padding:0 28px;border-radius:20px;font-size:34px;font-weight:600;color:rgba(255,255,255,.8)}
.tv-menu-row.on{background:#fff;color:#111}
.tv-menu-tip{margin-top:18px;font-size:26px;color:rgba(255,255,255,.7)}
`;

export default function TvHome() {
  const server = RemoteMicServer;
  const { connected } = useRemoteMicServerStatus();
  const songIndex = useSongIndex();
  const [wantChinese, setOnlyChinese] = useState(true);
  // 曲库里一首中文歌都没有时，默认的「只看中文」会让列表空着，改成看全部
  const onlyChinese = wantChinese && (!songIndex.data.length || songIndex.data.some((s) => s.language.includes('Chinese')));
  const records = useSingRecords(); // 最好成绩；唱完记成绩后会自己刷新
  useEffect(() => void loadSingRecords(), []);
  const [search, setSearch] = useState('');
  const [cursor, setCursor] = useState(0);
  // 歌手页（2026-11-12）：view = artists 时右边是歌手列表；artist 不为空时右边是这位歌手的歌（返回回到歌手列表）
  const [view, setView] = useState<'songs' | 'artists'>('songs');
  const [artist, setArtist] = useState<string | null>(null);
  const savedArtistCursor = useRef(0);
  const [playing, setPlaying] = useState<(SingSetup & { song: SongPreview }) | null>(null);
  const playingRef = useRef(false);
  playingRef.current = playing !== null;
  const [resetKey, setResetKey] = useState(0);
  // 遥控器 OK 后的「开唱模式」选择（≥2 部手机时出现）：row 0 模式 / 1 副歌一起唱 / 2 先唱是谁 / 3 开始
  const [picker, setPicker] = useState<PickerState | null>(null);
  const pickerRef = useRef(picker);
  pickerRef.current = picker;
  // 连按键时同步更新 ref，避免两次按键之间 React 还没重渲染、读到旧状态
  const upd = (n: PickerState) => {
    pickerRef.current = n;
    setPicker(n);
  };
  useEffect(() => {
    if (playing) setPicker(null); // 队列自动续播时别留着选择窗
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing !== null]);
  const [notice, setNotice] = useState('');
  // 返回键退出（2026-12-08）：点歌页最外层按返回先出提示，EXIT_CONFIRM_MS 内再按一次才退出 Frame KTV。
  // 要按两次是因为队列只存在电视内存里，误按一次就清空太亏。按别的键取消。
  const [exitHint, setExitHint] = useState('');
  const exitArmedAt = useRef(0);
  const exitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showExitHint = (text: string, ms: number) => {
    if (exitTimer.current) clearTimeout(exitTimer.current);
    setExitHint(text);
    exitTimer.current = setTimeout(() => {
      exitTimer.current = null;
      exitArmedAt.current = 0;
      setExitHint('');
    }, ms);
  };
  const disarmExit = () => {
    // 提示还挂着（exitTimer 非空）才需要收；连按方向键时不反复 setState
    if (!exitArmedAt.current && !exitTimer.current) return;
    exitArmedAt.current = 0;
    if (exitTimer.current) clearTimeout(exitTimer.current);
    exitTimer.current = null;
    setExitHint('');
  };
  const backToExit = () => {
    if (exitArmedAt.current && Date.now() - exitArmedAt.current < EXIT_CONFIRM_MS) {
      exitArmedAt.current = 0;
      const how = exitKtvApp();
      if (how === 'none') showExitHint('这里没法直接退出，请按遥控器 Home 键离开', 5000);
      // history.back() 只是在网页里后退时页面还在：过一会儿还没离开就提示用 Home 键
      else if (how === 'history') {
        if (exitTimer.current) clearTimeout(exitTimer.current);
        exitTimer.current = setTimeout(() => showExitHint('没能退出，请按遥控器 Home 键离开', 5000), 1500);
      }
      return;
    }
    exitArmedAt.current = Date.now();
    const n = qRef.current.len;
    showExitHint('再按一次返回键退出 Frame KTV' + (n > 0 ? `（已点的 ${n} 首会清空）` : ''), EXIT_CONFIRM_MS);
  };
  useEffect(() => () => { if (exitTimer.current) clearTimeout(exitTimer.current); }, []);
  // 遥控器焦点：zone = 'list' 歌曲列表 / 'top' 顶部按钮；menu = OK 弹出的操作菜单。
  // 和 picker 一样用 ref 同步，连按键时不会读到旧状态
  const [nav, setNavState] = useState<{ zone: 'list' | 'top'; top: number; menu: MenuState | null }>({
    zone: 'list',
    top: 0,
    menu: null,
  });
  const navRef = useRef(nav);
  navRef.current = nav;
  const setNav = (patch: Partial<typeof nav>) => {
    const n = { ...navRef.current, ...patch };
    navRef.current = n;
    setNavState(n);
  };
  useEffect(() => {
    if (playing) setNav({ menu: null, zone: 'list' }); // 开唱后（含队列自动续播）别留着菜单
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing !== null]);
  // 点歌队列只存内存；qMode 表示遥控器焦点在队列上，从顶部「队列」进入。
  const queue = useQueueItems();
  const [qMode, setQMode] = useState(false);
  const [qCursor, setQCursor] = useState(0);
  const qRef = useRef({ qMode, qCursor, len: 0 });
  qRef.current = { qMode, qCursor, len: queue.length };
  const rowsN = queue.length > 0 ? LIST_ROWS_WITH_QUEUE : ROWS;
  const rowsRef = useRef(rowsN);
  rowsRef.current = rowsN;
  useEffect(() => {
    if (queue.length === 0) setQMode(false);
    setQCursor((c) => Math.min(c, Math.max(0, queue.length - 1)));
  }, [queue.length]);
  // 两个页面：connect = 大二维码扫码页；songs = 点歌页。第一部手机点「确认」后 3 秒进点歌页（期间别的手机还能继续加入）
  const [stage, setStage] = useState<'connect' | 'songs'>(() =>
    new URLSearchParams(window.location.search).has('demo') ? 'songs' : 'connect',
  );
  // 主动扫码加人时保持二维码，等用户按 OK / 返回，避免旧连接触发三秒自动跳走。
  const [manualJoin, setManualJoin] = useState(false);
  // 1920x1080 的舞台按窗口大小缩放
  const [scale, setScale] = useState(() => Math.min(window.innerWidth / 1920, window.innerHeight / 1080));
  useEffect(() => {
    const f = () => setScale(Math.min(window.innerWidth / 1920, window.innerHeight / 1080));
    window.addEventListener('resize', f);
    return () => window.removeEventListener('resize', f);
  }, []);

  // 队列 / 手机列表变化 → 发布给所有手机（新订阅的手机由 network-server 补发最新值）
  useEffect(() => {
    server.publish('song-queue', getSnapshot());
  }, [server, queue, connected]);

  // 手机一连上就自动分配成玩家
  useRemoteMicAutoselect();
  useEffect(() => {
    server.start();
  }, [server]);

  const code = server.getGameCode();
  // 开发服务不支持直接打开深层链接，所以二维码指向首页 + room 参数（页面脚本会把它转成手机端页面）
  const link = `${PHONE_ORIGIN}/?room=${code}`;

  // 告诉手机「这里可以点歌 / 搜歌」（手机歌曲列表才会出现点歌入口）
  // 自动更新：电视上的应用进程常驻，从 Home 打开不会重新加载页面。
  // 每次回到前台（以及每 5 分钟）对比服务器上的入口脚本，变了就自己刷新；唱歌中不刷新。
  useEffect(() => {
    const loaded = Array.from(document.scripts)
      .map((x) => x.src)
      .find((u) => /\/assets\/index-[^/]+\.js/.test(u));
    if (!loaded) return;
    const check = async () => {
      if (playingRef.current) return;
      try {
        const html = await (await fetch(`/?_=${Date.now()}`, { cache: 'no-store' })).text();
        const m = html.match(/\/assets\/index-[^"']+\.js/);
        if (m && !loaded.endsWith(m[0])) window.location.reload();
      } catch {
        /* 离线就算了 */
      }
    };
    const onVis = () => document.visibilityState === 'visible' && void check();
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('focus', check);
    const t = setInterval(check, 5 * 60 * 1000);
    void check();
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('focus', check);
      clearInterval(t);
    };
  }, []);

  // 唱歌时不能再发：否则会盖掉唱歌界面的键盘布局，手机上就没有暂停 / 退出
  const isPlaying = playing !== null;
  useEffect(() => {
    if (isPlaying) return;
    const publish = () => server.publish('keyboard-layout', { remote: ['select-song', 'search'], title: '电视点歌' });
    publish();
    const t = setInterval(publish, 3000);
    return () => clearInterval(t);
  }, [server, isPlaying]);

  // 唱歌界面的暂停菜单只认 Esc / Backspace；Tizen 遥控器的返回键（10009）和播放 / 暂停键转成 Esc
  useEffect(() => {
    if (!isPlaying) return;
    const onKey = (e: KeyboardEvent) => {
      if (
        [10009, 415, 19, 10252].includes(e.keyCode) ||
        ['MediaPlayPause', 'MediaPlay', 'MediaPause'].includes(e.key)
      ) {
        e.preventDefault();
        e.stopPropagation();
        if (e.keyCode !== 10009) {
          window.dispatchEvent(new Event('ktv-toggle-playback'));
          return;
        }
        // 旧版快捷键库读取 keyCode；补齐按下和松开，避免电视按键转换后菜单收不到或卡在按住状态。
        for (const type of ['keydown', 'keyup']) {
          document.dispatchEvent(new KeyboardEvent(type, { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true }));
        }
      }
    };
    // 捕获阶段拦截电视原始键，再交给现有暂停菜单，防止返回键穿透到应用外。
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [isPlaying]);

  useEffect(() => {
    if (stage !== 'connect' || connected.length === 0 || manualJoin) return;
    const t = setTimeout(() => setStage('songs'), 3000);
    return () => clearTimeout(t);
  }, [stage, connected.length, manualJoin]);

  const allArtists = useMemo(() => buildArtists(songIndex.data, false), [songIndex.data]);
  const artistList = useMemo(
    () => searchArtists(onlyChinese ? allArtists.filter((a) => a.chinese) : allArtists, search),
    [allArtists, onlyChinese, search],
  );
  const openArtist: ArtistEntry<SongPreview> | undefined = artist ? allArtists.find((a) => a.name === artist) : undefined;
  const list = useMemo(() => {
    if (openArtist) return artistSongs(openArtist);
    const base =
      onlyChinese && !search.trim() ? songIndex.data.filter((s) => s.language.includes('Chinese')) : songIndex.data;
    const result = searchSongs(base, search);
    // 汉字歌名的歌排最前（自己造谱的汉字版），拼音老谱排后面，避免选错成拼音歌词
    return search ? result : [...result].sort((a, b) => Number(hasHan(b.title)) - Number(hasHan(a.title)));
  }, [songIndex.data, onlyChinese, search, openArtist]);

  const inArtists = view === 'artists' && !artist;
  const curLen = inArtists ? artistList.length : list.length;
  useEffect(() => setCursor(0), [onlyChinese, search]);
  // 曲库或搜索结果变少后夹紧游标；空列表仍可按上进入顶部菜单。
  useEffect(() => setCursor((c) => Math.max(0, Math.min(c, curLen - 1))), [curLen]);

  // 开唱前为了只留参与者而移走的手机玩家；唱完（或下一首开唱前）按「手机还连着」补回去
  const prunedRef = useRef<PlayerEntity[]>([]);
  const restorePlayers = () => {
    const pruned = prunedRef.current;
    prunedRef.current = [];
    pruned.forEach((p) => {
      const id = p.input.deviceId;
      if (!id || !RemoteMicManager.getRemoteMicById(id)) return; // 手机已断开
      if (PlayersManager.getPlayers().some((x) => x.input.deviceId === id)) return; // 已经有玩家了
      const free = ([p.number, 0, 1, 2, 3, 4, 5] as PlayerNumber[]).find(
        (n) => n < MAX_PLAYERS && !PlayersManager.getPlayer(n),
      );
      if (free === undefined) return;
      PlayersManager.addPlayer(free)?.changeInput(p.input.source, p.input.channel, id);
    });
  };
  useEffect(() => {
    if (!playing) restorePlayers();
  }, [playing]);

  const play = (song: SongPreview, plan?: SingPlan) => {
    restorePlayers(); // 上一首为独唱 / 对唱移走的手机先补回来，再按这一首重新分配
    // ?demo=1：电脑上不接手机也能预览唱歌界面（开发用）
    const demo = new URLSearchParams(window.location.search).has('demo');
    if (!demo && PlayersManager.getPlayers().every((p) => p.input.source !== 'Remote Microphone')) {
      setNotice('先用手机连上电视（扫左下角二维码，或输入房间码）');
      return false;
    }
    setNotice('');
    PlayersManager.setMinPlayerNumber(1);

    // —— 按开唱模式选出参与者（plan 里的 singers 是手机 mic id，对唱时 [0] = P1 先唱）——
    const mics = PlayersManager.getPlayers().filter((p) => p.input.source === 'Remote Microphone');
    let chosen = plan
      ? (plan.singers.map((x) => mics.find((p) => p.input.deviceId === x.id)).filter(Boolean) as PlayerEntity[])
      : [];
    let mode: SingMode | undefined = plan?.mode;
    if (mode && mode !== 'solo' && chosen.length < 2) {
      // 搭档手机已断开：能唱的人改成独唱，别让整首歌卡住
      mode = chosen.length === 1 ? 'solo' : undefined;
      if (chosen.length === 1) setNotice('搭档不在线，已改为独唱');
    }
    if (!mode || chosen.length === 0) {
      // 老路径（遥控器 OK 直接开唱、没有 plan）：所有已连接手机一起唱同一轨
      mode = undefined;
      chosen = [];
    } else if (isDuetMode(mode)) chosen = chosen.slice(0, 2);
    else if (mode === 'solo') chosen = chosen.slice(0, 1);

    if (mode) {
      // 只留参与者：其余手机玩家暂时移走（唱完补回），没手机的占位玩家直接丢掉
      PlayersManager.getPlayers()
        .filter((p) => !chosen.includes(p))
        .forEach((p) => {
          if (p.input.source === 'Remote Microphone') prunedRef.current.push(p.clone());
          PlayersManager.removePlayer(p.number);
        });
      // 歌词上方是 getPlayers()[0]、下方是最后一个：按 P1 → P2 的顺序排好，P1 在上
      PlayersManager.getPlayers().sort((a, b) => chosen.indexOf(a) - chosen.indexOf(b));
    } else {
      // 只留已连接手机的玩家：没手机的占位玩家（Dummy）会多出一块空歌词和一个 0 分
      const hasRemote = PlayersManager.getPlayers().some((p) => p.input.source === 'Remote Microphone');
      PlayersManager.getPlayers()
        .filter(
          (p) =>
            PlayersManager.getPlayers().length > 1 &&
            (hasRemote ? p.input.source !== 'Remote Microphone' : p.number !== 0),
        )
        .forEach((p) => PlayersManager.removePlayer(p.number));
    }
    const duet = !!mode && isDuetMode(mode);
    const players = PlayersManager.getPlayers().map((p, i) => ({ number: p.number, track: duet ? i : 0 }));
    const setup: SingSetup = {
      id: v4(),
      players,
      mode: GAME_MODE.DUEL,
      tolerance: 2,
      tvlab:
        mode === 'chorus'
          ? { kind: 'chorus' }
          : mode === 'duet-real'
            ? { kind: 'duet' }
            : mode === 'duet-line' || mode === 'duet-block'
              ? { kind: 'duet', split: { mode: mode === 'duet-line' ? 'line' : 'block', refrain: !!plan?.refrain } }
              : undefined,
    };
    // 新歌恢复原调；重唱直接重挂载播放器，保留当前调值。
    rememberSongShift(song.id, 0);
    playingRef.current = true;
    events.songStarted.dispatch(song, setup);
    setPlaying({ song, ...setup });
    setResetKey((k) => k + 1); // 每首都是全新的播放页，不带上一首的「已开始 / 已唱完」
    return true;
  };

  // 播队列里的一首（默认队首）：能开唱才从队列里取出；曲库里找不到的歌直接丢掉再试下一首
  const playFromQueue = (qid?: string) => {
    for (;;) {
      const it = qid ? getSnapshot().items.find((i) => i.qid === qid) : getSnapshot().items[0];
      if (!it) return false;
      const song = songIndex.data.find((x) => x.id === it.songId);
      if (!song) {
        takeSong(it.qid);
        if (qid) return false;
        continue;
      }
      // 升降调：这一项带的调先记成这首歌的调，音轨播放器挂载时读出来
      if (!play(song, it.plan)) return false;
      rememberSongShift(song.id, it.shift ?? 0);
      takeSong(it.qid);
      return true;
    }
  };
  const playFromQueueRef = useRef(playFromQueue);
  playFromQueueRef.current = playFromQueue;

  const advancing = useRef(false);
  const nextTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 点歌只排队，由手机或电视明确开始；连续点击不能重复取走队首。
  useEventEffect(events.remoteControlActivated, (name) => {
    if (name === 'ktv-start' && !playingRef.current && !advancing.current) playFromQueueRef.current();
    if (name === 'ktv-end-session') {
      if (nextTimer.current) clearTimeout(nextTimer.current);
      advancing.current = false;
      clearQueue();
      setPlaying(null);
      playingRef.current = false;
      setStage('songs');
    }
  });

  useEffect(() => () => { if (nextTimer.current) clearTimeout(nextTimer.current); }, []);
  const onSongFinished = () => {
    if (advancing.current) return;
    advancing.current = true;
    flushSync(() => setPlaying(null)); // 不强制的话会和下面开新歌合并成一次更新，旧播放器没机会先卸载
    // 先卸载旧播放器，再开始新歌，避免旧播放器清理新歌的音频状态。
    nextTimer.current = setTimeout(() => {
      advancing.current = false;
      playingRef.current = false;
      void playFromQueueRef.current();
    }, 0);
  };

  // 手机点歌 / 搜歌
  useEventEffect(events.remoteSongSelected, (id) => {
    const song = songIndex.data.find((s) => s.id === id);
    if (song) play(song);
  });
  // 手机（含手机语音）发来的搜索词：整句话先清洗成搜索词，并回到歌曲列表看结果
  useEventEffect(events.remoteSongSearch, (text) => {
    const q = text.trim() ? cleanVoiceQuery(text) : '';
    setSearch(q);
    if (q) {
      setArtist(null);
      setView('songs');
    }
  });

  // 遥控器麦克风键语音搜歌：只在点歌页（没在唱歌）订阅；识别文字走上面的 remoteSongSearch
  const voiceFeed = useVoiceSearchFeed(!playing);

  // 遥控器：上下选歌、左右翻页、OK 打开操作菜单，列表顶部按上进入功能按钮。
  const cursorRef = useRef(cursor);
  cursorRef.current = cursor;
  const listRef = useRef(list);
  listRef.current = list;
  const artistListRef = useRef(artistList);
  artistListRef.current = artistList;
  const viewRef = useRef({ inArtists, artist, hasSearch: search.trim() !== '' });
  viewRef.current = { inArtists, artist, hasSearch: search.trim() !== '' };
  // 回到歌手列表（光标停回刚才那位歌手）
  const closeArtist = () => {
    setArtist(null);
    setView('artists');
    setCursor(savedArtistCursor.current);
  };
  useEffect(() => {
    if (playing) return;
    const onKey = (e: KeyboardEvent) => {
      // 扫码页：OK 可以不等 3 秒直接进点歌页；其余键不处理
      // 除返回键外的任何键都取消「再按一次退出」
      if (!isBack(e)) disarmExit();
      if (stage === 'connect') {
        if ((e.key === 'Enter' || isBack(e)) && connected.length > 0) {
          setStage('songs');
          setManualJoin(false);
          e.preventDefault();
        } else if (isBack(e)) {
          // 还没有手机连上：扫码页就是最外层，返回 = 退出
          backToExit();
          e.preventDefault();
        }
        return;
      }
      // 开唱模式选择窗：▲▼ 换行、◀▶ 改值、OK 开唱、返回取消
      const pk = pickerRef.current;
      if (pk) {
        const rows = pickerRows(pk);
        const at = rows.indexOf(pk.row);
        const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        if (e.key === 'ArrowDown') upd({ ...pk, row: rows[Math.min(at + 1, rows.length - 1)] });
        else if (e.key === 'ArrowUp') upd({ ...pk, row: rows[Math.max(at - 1, 0)] });
        else if (dir && pk.row === 0) {
          const ms = pickerModes(pk.song);
          upd({ ...pk, mode: ms[(ms.indexOf(pk.mode) + dir + ms.length) % ms.length] });
        } else if (dir && pk.row === 1) upd({ ...pk, refrain: !pk.refrain });
        else if (dir && pk.row === 2) upd({ ...pk, swapped: !pk.swapped });
        else if (e.key === 'Enter') {
          if (play(pk.song, pickerPlan(pk))) setPicker(null);
        } else if (e.keyCode === 10009 || e.key === 'Backspace' || e.key === 'Escape') setPicker(null);
        else return;
        e.preventDefault();
        return;
      }
      const n = listRef.current.length;
      const q = qRef.current;
      // 把选中的歌加入队列（菜单「加入队列」和黄键共用）
      const enqueue = (cur: SongPreview) => {
        try {
          // 真对唱歌且 ≥2 部手机：按前两部手机排成对唱；其余沿用老路径
          const mics = RemoteMicManager.getRemoteMics().map((m) => ({ id: m.id, name: m.name }));
          const plan: SingPlan | undefined =
            cur.tracksCount > 1 && mics.length >= 2 ? { mode: 'duet-real', singers: mics.slice(0, 2) } : undefined;
          addSong(cur, TV_ACTOR, '电视', plan);
          setNotice('');
        } catch (err) {
          setNotice((err as Error).message);
        }
      };
      // 现在唱：≥2 部手机先选开唱模式（合唱 / 对唱）；只有一部手机就直接开唱
      const singNow = (song: SongPreview) => {
        if (RemoteMicManager.getRemoteMics().length >= 2)
          setPicker({ song, mode: pickerModes(song)[0], refrain: false, swapped: false, row: 0 });
        else play(song);
      };
      // 操作菜单：▲▼ 选、OK 执行、返回 关闭
      const menu = navRef.current.menu;
      if (menu) {
        const opts = menuOptions(menu);
        if (e.key === 'ArrowDown') setNav({ menu: { ...menu, idx: Math.min(menu.idx + 1, opts.length - 1) } });
        else if (e.key === 'ArrowUp') setNav({ menu: { ...menu, idx: Math.max(menu.idx - 1, 0) } });
        else if (isBack(e)) setNav({ menu: null });
        else if (e.key === 'Enter') {
          setNav({ menu: null });
          if (menu.kind === 'song') {
            if (menu.idx === 0) singNow(menu.song);
            else if (menu.idx === 1) enqueue(menu.song);
          } else {
            const at = getSnapshot().items.findIndex((i) => i.qid === menu.qid);
            if (at >= 0) {
              if (menu.idx === 0) playFromQueueRef.current(menu.qid);
              else if (menu.idx === 1) {
                if (topSong(menu.qid, TV_ACTOR)) setQCursor(0);
              } else if (menu.idx === 2) {
                if (moveSong(menu.qid, -1, TV_ACTOR)) setQCursor(Math.max(at - 1, 0));
              } else if (menu.idx === 3) {
                if (moveSong(menu.qid, 1, TV_ACTOR)) setQCursor(Math.min(at + 1, q.len - 1));
              } else if (menu.idx === 4) removeSong(menu.qid, TV_ACTOR);
            }
          }
        } else return;
        e.preventDefault();
        return;
      }
      // 顶部按钮：◀▶ 选、OK 执行、▼ 回歌曲列表、返回 = 退出（按两次）
      if (navRef.current.zone === 'top' && !q.qMode) {
        const t = navRef.current.top;
        const ids = topIdsOf(viewRef.current.hasSearch);
        if (e.key === 'ArrowRight') setNav({ top: Math.min(t + 1, ids.length - 1) });
        else if (e.key === 'ArrowLeft') setNav({ top: Math.max(t - 1, 0) });
        else if (e.key === 'ArrowDown') setNav({ zone: 'list' });
        else if (isBack(e)) backToExit();
        else if (e.key === 'Enter') {
          const id = ids[t];
          if (id === 'lang') setOnlyChinese((v) => !v);
          else if (id === 'artists') {
            // 歌手 ↔ 歌曲：进歌手页清掉打开的歌手
            setArtist(null);
            setView((v) => (v === 'artists' ? 'songs' : 'artists'));
            setCursor(0);
            setNav({ zone: 'list' });
          } else if (id === 'start') {
            if (!playingRef.current && !playFromQueueRef.current()) setNotice('先点一首歌，再开始演唱');
          } else if (id === 'clear') {
            setSearch('');
            setNav({ zone: 'list', top: 0 });
          } else if (id === 'queue') {
            if (q.len > 0) {
              setQMode(true);
              setNav({ zone: 'list' });
            } else setNotice('队列是空的：在歌上按 OK，选「加入队列」');
          } else {
            setNav({ zone: 'list' });
            setManualJoin(true);
            setStage('connect');
          }
        } else if (e.key !== 'ArrowUp') return;
        e.preventDefault();
        return;
      }
      // 队列模式：▲▼ 选歌、◀▶ 调顺序、OK 打开操作菜单、返回退出。颜色键只保留隐藏快捷方式。
      if (q.qMode) {
        const cur = getSnapshot().items[q.qCursor];
        if (e.key === 'ArrowDown') setQCursor((c) => Math.min(c + 1, q.len - 1));
        else if (e.key === 'ArrowUp') setQCursor((c) => Math.max(c - 1, 0));
        else if (e.key === 'ArrowLeft' && cur) {
          if (moveSong(cur.qid, -1, TV_ACTOR)) setQCursor((c) => Math.max(c - 1, 0));
        } else if (e.key === 'ArrowRight' && cur) {
          if (moveSong(cur.qid, 1, TV_ACTOR)) setQCursor((c) => Math.min(c + 1, q.len - 1));
        } else if ((e.keyCode === 405 || e.key === 'y') && cur) {
          if (topSong(cur.qid, TV_ACTOR)) setQCursor(0);
        } else if ((e.keyCode === 403 || e.key === 'r') && cur) removeSong(cur.qid, TV_ACTOR);
        else if (e.key === 'Enter' && cur) setNav({ menu: { kind: 'queue', qid: cur.qid, title: cur.title, idx: 0 } });
        else if (
          e.keyCode === 404 ||
          e.key === 'g' ||
          e.keyCode === 10009 ||
          e.key === 'Backspace' ||
          e.key === 'Escape'
        )
          setQMode(false);
        else if (e.keyCode === 406 || e.key === 'b') setStage('connect');
        else return;
        e.preventDefault();
        return;
      }
      // 歌手列表：▲▼ 选、◀▶ 翻页、OK 打开这位歌手的歌、到顶再按 ▲ 进顶部按钮、返回回歌曲列表
      if (viewRef.current.inArtists) {
        const an = artistListRef.current.length;
        if (e.key === 'ArrowDown') setCursor((c) => Math.max(0, Math.min(c + 1, an - 1)));
        else if (e.key === 'ArrowUp') {
          if (cursorRef.current === 0) setNav({ zone: 'top' });
          else setCursor((c) => Math.max(c - 1, 0));
        } else if (e.key === 'ArrowRight') setCursor((c) => Math.max(0, Math.min(c + rowsRef.current, an - 1)));
        else if (e.key === 'ArrowLeft') setCursor((c) => Math.max(c - rowsRef.current, 0));
        else if (e.key === 'Enter') {
          const a = artistListRef.current[cursorRef.current];
          if (a) {
            savedArtistCursor.current = cursorRef.current;
            setArtist(a.name);
            setView('songs');
            setCursor(0);
          }
        } else if (isBack(e)) {
          // 歌手列表是从顶部「歌手」进来的下一层：返回回到歌曲列表
          setView('songs');
          setCursor(0);
        } else if (e.keyCode === 403 || e.key === 'r') setOnlyChinese((v) => !v);
        else return;
        e.preventDefault();
        return;
      }
      // 绿键：进入队列模式；黄键：把当前选中的歌加入队列
      if (e.keyCode === 404 || e.key === 'g') {
        if (q.len > 0) setQMode(true);
        e.preventDefault();
        return;
      }
      if (e.keyCode === 405 || e.key === 'y') {
        const cur = listRef.current[cursorRef.current];
        if (cur) enqueue(cur);
        e.preventDefault();
        return;
      }
      // 蓝键（406）/ b：回到扫码页，让更多人加入
      if (e.keyCode === 406 || e.key === 'b') setStage('connect');
      else if (e.key === 'ArrowDown') setCursor((c) => Math.max(0, Math.min(c + 1, n - 1)));
      else if (e.key === 'ArrowUp') {
        // 已经在第一首：再按上进顶部按钮
        if (cursorRef.current === 0) setNav({ zone: 'top' });
        else setCursor((c) => Math.max(c - 1, 0));
      } else if (e.key === 'ArrowRight') setCursor((c) => Math.max(0, Math.min(c + rowsRef.current, n - 1)));
      else if (e.key === 'ArrowLeft') setCursor((c) => Math.max(c - rowsRef.current, 0));
      else if (e.key === 'Enter') {
        const song = listRef.current[cursorRef.current];
        // 弹出「现在唱 / 加入队列」。队列里已经有歌时默认停在「加入队列」，免得一按 OK 就打断排队
        if (song) setNav({ menu: { kind: 'song', song, idx: q.len > 0 ? 1 : 0 } });
      } else if (isBack(e)) {
        if (viewRef.current.artist) closeArtist();
        else backToExit();
      } else if (e.keyCode === 403 || e.key === 'r') setOnlyChinese((v) => !v);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, stage, connected.length]);

  if (playing) {
    const restartSong = () => {
      CameraManager.restartRecord();
      setResetKey((k) => k + 1);
    };
    return (
      <TvSinging
        key={resetKey}
        songPreview={playing.song}
        singSetup={playing}
        onRestart={restartSong}
        onQuit={() => setPlaying(null)}
        onFinished={onSongFinished}
      />
    );
  }

  const start = Math.max(0, Math.min(cursor - Math.floor(rowsN / 2), Math.max(0, curLen - rowsN)));
  const rows = inArtists ? [] : list.slice(start, start + rowsN);
  const artistRows = inArtists ? artistList.slice(start, start + rowsN) : [];
  const focusedArtist = inArtists ? artistList[cursor] : undefined;
  const qStart = Math.max(0, Math.min(qCursor - Math.floor(QUEUE_ROWS / 2), Math.max(0, queue.length - QUEUE_ROWS)));
  const focusedSong = inArtists ? undefined : list[cursor];
  const hue = focusedSong
    ? hueOf(focusedSong.title + focusedSong.artist)
    : focusedArtist
      ? hueOf(focusedArtist.name)
      : 350;
  const isConnected = connected.length > 0;

  if (stage === 'connect') {
    return (
      <div className="tv-wrap">
        <style>{CSS}</style>
        <div
          className="tv-stage"
          style={{ transform: `translate(-50%, -50%) scale(${scale})`, ['--h' as string]: 350 }}>
          <div className="tv-glow" />
          <div className="tv-join">
            <div className="tv-join-title">用手机扫码，开始点歌</div>
            <div className="tv-join-qr">
              <QRCodeSVG value={link} width="100%" height="100%" marginSize={0} />
            </div>
            <div className="tv-join-sub">
              {isConnected ? (
                <>
                  已加入 <b>{connected.map((m) => m.name).join('、')}</b>
                  {manualJoin ? ' · 扫码添加手机，OK / 返回回到点歌' : '，马上进入点歌…'}
                </>
              ) : (
                '扫码后在手机上点「确认」'
              )}
            </div>
          </div>
          {exitHint && <div className="tv-exit" data-test="tv-exit-hint">{exitHint}</div>}
        </div>
      </div>
    );
  }

  return (
    <div className="tv-wrap">
      <style>{CSS}</style>
      <div className="tv-stage" style={{ transform: `translate(-50%, -50%) scale(${scale})`, ['--h' as string]: hue }}>
        <div className="tv-glow" />
        {exitHint && <div className="tv-exit" data-test="tv-exit-hint">{exitHint}</div>}
        {voiceFeed.phase !== 'idle' && (
          <div className={'tv-voice' + (voiceFeed.phase === 'error' ? ' err' : '')} data-test="tv-voice">
            {voiceFeed.phase === 'listening' && '🎤 正在听…请说歌名或歌手'}
            {voiceFeed.phase === 'done' && (voiceFeed.text ? `🎤 听到：${voiceFeed.text}` : '🎤 没听清，再按住说一次')}
            {voiceFeed.phase === 'error' && '🎤 语音识别没成功，再试一次'}
          </div>
        )}
        <div className="tv-left">
          <div className="tv-brand">
            <img src="/apple-touch-icon.png" alt="" />
            Frame KTV
          </div>
          {focusedArtist ? (
            <>
              <Cover title={focusedArtist.name} size={400} radius={200} songId={focusedArtist.coverSongId} />
              <div className="tv-title">{focusedArtist.name}</div>
              <div className="tv-artist">{focusedArtist.songs.length} 首歌</div>
            </>
          ) : focusedSong ? (
            <>
              <Cover title={focusedSong.title} size={400} radius={32} songId={focusedSong.id} />
              <div className="tv-title">{focusedSong.title}</div>
              <div className="tv-artist">{focusedSong.artist}</div>
            </>
          ) : (
            <div className="tv-title" style={{ marginTop: 40 }}>
              {inArtists ? '没有找到歌手' : '没有找到歌曲'}
            </div>
          )}
        </div>
        <div className="tv-right">
          <div className="tv-head">
            <div className="tv-h1">{artist ?? (inArtists ? '歌手' : onlyChinese ? '中文歌' : '全部歌曲')}</div>
            <div className="tv-sub">
              {inArtists ? `${artistList.length} 位` : `${list.length} 首`}
              {search ? ` · 搜索「${search}」` : ''}
            </div>
            <div className="tv-top" data-test="tv-top">
              {[
                onlyChinese ? '看全部歌曲' : '只看中文歌',
                view === 'artists' || artist ? '歌曲' : '歌手',
                `队列（${queue.length}）`,
                '扫码加人',
                '开始演唱',
                ...(search.trim() ? ['清除搜索'] : []),
              ].map((label, i) => (
                <div
                  key={i}
                  className={
                    'tv-btn' +
                    (nav.zone === 'top' && nav.top === i ? ' on' : '') +
                    (i === 2 && queue.length === 0 ? ' off' : '')
                  }>
                  {label}
                </div>
              ))}
            </div>
          </div>
          {artistRows.map((a, i) => (
            <div key={a.name} className={'tv-row' + (start + i === cursor && nav.zone === 'list' && !qMode ? ' on' : '')}>
              <Cover title={a.name} size={72} radius={36} songId={a.coverSongId} />
              <div className="tv-row-text">
                <div className="tv-row-title">{a.name}</div>
                <div className="tv-row-artist">{a.songs.length} 首</div>
              </div>
              {start + i === cursor && <div className="tv-play">›</div>}
            </div>
          ))}
          {rows.map((song, i) => {
            const best = bestOf(records.songs[song.id]);
            return (
            <div
              key={song.id}
              className={'tv-row' + (start + i === cursor && nav.zone === 'list' && !qMode ? ' on' : '')}>
              <Cover title={song.title} size={72} radius={14} songId={song.id} />
              <div className="tv-row-text">
                <div className="tv-row-title">
                  {song.title}
                  {song.tracksCount > 1 && (
                    <span
                      style={{
                        marginLeft: 14,
                        padding: '2px 12px',
                        borderRadius: 10,
                        background: '#0a84ff',
                        fontSize: 22,
                        verticalAlign: 'middle',
                      }}>
                      对唱
                    </span>
                  )}
                </div>
                <div className="tv-row-artist">{song.artist}</div>
              </div>
              {best && (
                <div className="tv-best">
                  ★{best.stars.toFixed(1)} <span>{best.name}</span>
                </div>
              )}
              {start + i === cursor && <div className="tv-play">▶</div>}
            </div>
            );
          })}
          {notice && <div className="tv-notice">{notice}</div>}
          {queue.length > 0 && (
            <div className={'tv-queue' + (qMode ? ' on' : '')} data-test="tv-queue">
              <div className="tv-queue-h">接下来 · {queue.length} 首</div>
              {queue.slice(qStart, qStart + QUEUE_ROWS).map((it, i) => (
                <div key={it.qid} className={'tv-qrow' + (qMode && qStart + i === qCursor ? ' on' : '')}>
                  <div className="tv-qno">{qStart + i + 1}</div>
                  <div className="tv-qtitle">
                    {it.title} <span style={{ opacity: 0.55, fontWeight: 400 }}>{it.artist}</span>
                  </div>
                  <div className="tv-qwho">{it.plan ? planLabel(it.plan) + '（' + it.byName + '点）' : it.byName}</div>
                </div>
              ))}
            </div>
          )}
        </div>
        {picker && (
          <div className="tv-picker" data-test="tv-mode-picker">
            <div className="tv-picker-h">{picker.song.title} · 选择唱法</div>
            {pickerRows(picker).map((r) => {
              const plan = pickerPlan(picker);
              const label =
                r === 0
                  ? ['模式', MODE_NAME[picker.mode] + (picker.mode === 'chorus' ? '（全部手机同唱一轨）' : '')]
                  : r === 1
                    ? ['副歌一起唱', picker.refrain ? '开' : '关']
                    : r === 2
                      ? ['先唱', plan.singers.map((x) => x.name).join(' → ')]
                      : ['', '开始演唱（OK）'];
              return (
                <div key={r} className={'tv-picker-row' + (picker.row === r ? ' on' : '')}>
                  <span>{label[0]}</span>
                  <b>{label[1]}</b>
                </div>
              );
            })}
            <div className="tv-picker-tip">▲▼ 选行　◀▶ 修改　OK 开唱　返回 取消</div>
          </div>
        )}
        {nav.menu && (
          <div className="tv-menu" data-test="tv-menu">
            <div className="tv-menu-h">{nav.menu.kind === 'song' ? nav.menu.song.title : nav.menu.title}</div>
            {menuOptions(nav.menu).map((label, i) => (
              <div key={label} className={'tv-menu-row' + (nav.menu!.idx === i ? ' on' : '')}>
                {label}
              </div>
            ))}
            <div className="tv-menu-tip">▲▼ 选　OK 确定　返回 取消</div>
          </div>
        )}
        {/* 手机连接卡片：没人连上时显示二维码，连上后缩成一个小标签 */}
        <div className={'tv-phone' + (isConnected ? ' small' : '')}>
          <div className="tv-qr" style={isConnected ? { width: 110, height: 110 } : undefined}>
            <QRCodeSVG value={link} width="100%" height="100%" marginSize={1} />
          </div>
          <div>
            <div className="tv-phone-label">
              {isConnected ? `已连接 ${connected.map((m) => m.name).join('、')}` : '用手机当麦克风'}
            </div>
            {!isConnected && <div className="tv-phone-url">扫码，或打开 {PHONE_ORIGIN.replace('https://', '')}</div>}
            <div className="tv-code">
              {isConnected ? '房间 ' : '房间码 '}
              {code.toUpperCase()}
            </div>
          </div>
        </div>
        {/* 只写遥控器上真有的键；跟着当前焦点换内容 */}
        <div className="tv-hint" data-test="tv-hint">
          {qMode
            ? '▲▼ 选歌　◀▶ 调顺序　OK 操作　返回 退出队列'
            : nav.zone === 'top'
              ? '◀▶ 选　OK 确定　▼ 回到列表　返回 退出'
              : inArtists
                ? '▲▼ 选歌手　◀▶ 翻页　OK 看他的歌　返回 回到歌曲'
                : artist
                  ? '▲▼ 选歌　OK 点歌　返回 回到歌手'
                  : '▲▼ 选歌　◀▶ 翻页　OK 点歌　到顶再按 ▲ 有更多　返回 退出'}
        </div>
      </div>
    </div>
  );
}
