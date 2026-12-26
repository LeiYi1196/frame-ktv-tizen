// TVLab 新手机端（2026-12-22）：点歌 / 已点 / 话筒三页。话筒页倒着拿时按翻转按钮转 180°，不用重力感应（2026-12-23 用户决定）。
// 旧手机端在 routes/remote-mic/remote-mic.tsx，点歌 / 队列 / 混音的数据逻辑仍共用那边的。
import NoSleep from '@uriopass/nosleep.js';
import { useEffect, useState } from 'react';

import { Icon, IconName } from '~/modules/elements/akui/icon';
import SimplifiedMic from '~/modules/game-engine/input/simplified-mic';
import events from '~/modules/game-events/game-events';
import { useEventEffect, useEventListener } from '~/modules/game-events/hooks';
import useQueryParam from '~/modules/hooks/use-query-param';
import { onRecordEvent, RecordEvent, startRecorder } from '~/modules/recording/recorder';
import RemoteMicClient, { serverRpc } from '~/modules/remote-mic/network/client';
import { useSubscription } from '~/modules/remote-mic/network/client/hooks/use-subscription';
import userMediaService from '~/modules/user-media/user-media-service';
import storage from '~/modules/utils/storage';
import vibrate from '~/modules/utils/vibrate';
import useRemoteMicName from '~/routes/remote-mic/hooks/use-remote-mic-name';
import { syncMyVoice } from '~/routes/remote-mic/mix-panel';
import { useQueueSnapshot } from '~/routes/remote-mic/panels/remote-song-list/remote-queue';
import useSendInitialSongList from '~/routes/remote-mic/panels/remote-song-list/use-send-initial-song-list';
import { Avatar } from '~/routes/remote-mic/picker/song-rows';
import useSongPicker from '~/routes/remote-mic/picker/use-song-picker';
import type { ConnectionStatuses } from '~/routes/remote-mic/remote-mic';

import MicView from './mic-view';
import MoreSheet from './more-sheet';
import './phone.css';
import QueueView from './queue-view';
import Recordings from './recordings';
import { claimPhone, takeOver, useReplaced } from './single-page';
import SongsView from './songs-view';

const noSleep = new NoSleep();
type Tab = 'songs' | 'queue' | 'mic';
const TABS: { id: Tab; title: string; icon: IconName }[] = [
  { id: 'songs', title: '点歌', icon: 'ic:baseline-library-music' },
  { id: 'queue', title: '已点', icon: 'ic:baseline-list' },
  { id: 'mic', title: '话筒', icon: 'ic:baseline-mic' },
];

function Join({ room, status }: { room: string | null; status: string }) {
  const { name, setName } = useRemoteMicName();
  const [code, setCode] = useState(room ?? '');
  const [denied, setDenied] = useState(false);
  const [asking, setAsking] = useState(false);
  const busy = asking || status === 'connecting';
  const join = async () => {
    setAsking(true);
    // 两样都必须在这一次点按里申请：屏幕常亮、麦克风。哪样被拒都不影响点歌
    void noSleep.enable().catch(() => undefined);
    storage.local.removeItem('remote-mic-song-list-search');
    try {
      (await userMediaService.getUserMedia({ audio: true })).getTracks().forEach((t) => t.stop());
      setDenied(false);
    } catch {
      setDenied(true);
    }
    const finalName = name.trim() || '朋友';
    setName(finalName);
    claimPhone();
    RemoteMicClient.connect(code.trim().toLowerCase(), finalName, false);
    setAsking(false);
  };
  return (
    <div className="phn-join">
      <img src="/apple-touch-icon.png" alt="" />
      <h1>Frame KTV</h1>
      {room ? (
        <p>
          电视房间 <b>{room.toUpperCase()}</b>
        </p>
      ) : (
        <label>
          电视上的房间码
          <input
            value={code}
            onChange={(e) => setCode(e.target.value)}
            autoCapitalize="characters"
            autoComplete="off"
            data-test="join-code"
          />
        </label>
      )}
      <label>
        你的名字
        <input value={name} maxLength={12} onChange={(e) => setName(e.target.value)} data-test="join-name" />
      </label>
      <button className="phn-go" disabled={busy || !code.trim()} onClick={() => void join()} data-test="join-confirm">
        {busy ? '连接中…' : '加入'}
      </button>
      {status === 'error' && <em role="alert">连不上电视。看看电视上的 K 歌开着没有，再扫一次码</em>}
      {denied && <em>没给麦克风权限：能点歌，不能唱</em>}
    </div>
  );
}

function Main({ room, status, reloading }: { room: string | null; status: ConnectionStatuses; reloading: boolean }) {
  const connected = status === 'connected';

  // 电视要求手机刷新重连：不再问，直接连回去
  useEffect(() => {
    if (!reloading) return;
    storage.session.removeItem('reload-mic-request');
    claimPhone();
    RemoteMicClient.connect(room!, storage.local.getItem<string>('remote_mic_name') ?? '', true);
  }, [reloading, room]);
  // 刷新后没有「加入」那一下点按，趁第一次点屏幕补申请屏幕常亮
  useEffect(() => {
    if (!reloading) return;
    const ask = () => void noSleep.enable().catch(() => undefined);
    window.addEventListener('click', ask, { once: true });
    return () => window.removeEventListener('click', ask);
  }, [reloading]);

  useSendInitialSongList(connected);
  useEffect(() => {
    if (connected) syncMyVoice(); // 电视只在内存里记每部手机的音量，重连后补发
  }, [connected]);

  const [tab, setTab] = useState<Tab>('songs');
  const [more, setMore] = useState(false);
  // 录音：列表页（open = 直接展开哪一条）和上传结果提示
  const [recordings, setRecordings] = useState<{ open?: string } | null>(null);
  const [notice, setNotice] = useState<RecordEvent | null>(null);
  useEffect(() => startRecorder(), []);
  useEffect(() => onRecordEvent(setNotice), []);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 10_000);
    return () => clearTimeout(timer);
  }, [notice]);
  // 只由话筒页的翻转按钮改；去点歌再回来保持原方向
  const [flipped, setFlipped] = useState(false);
  const playback = useSubscription('playback-state');
  const queueCount = useQueueSnapshot().items.length;
  const picker = useSongPicker(status);

  // 电视开唱前问「准备好了吗」：麦克风能直接打开就自动回答，浏览器不让才请人点一下
  const [needTap, setNeedTap] = useState(false);
  const confirm = () => {
    setNeedTap(false);
    void serverRpc.input.confirmReadiness();
  };
  useEventEffect(events.remoteReadinessRequested, () => {
    void SimplifiedMic.startMonitoring().then(() =>
      setTimeout(() => {
        if (SimplifiedMic.getContext()?.state === 'running') return confirm();
        setNeedTap(true);
        vibrate([100, 200, 100]);
      }, 300),
    );
  });
  const onTap = () => {
    void SimplifiedMic.getContext()?.resume();
    void SimplifiedMic.startMonitoring();
    confirm();
  };

  const micOpen = tab === 'mic' || needTap;
  // 在点歌页被电视叫出来的「准备好了」按正拿显示
  const rotate = flipped && tab === 'mic';
  return (
    <>
      {micOpen ? (
        <MicView
          rotate={rotate}
          onFlip={() => (setTab('mic'), setFlipped(!rotate))}
          onLeave={() => {
            // 电视正等着：这一下点按已经能开麦，顺便答复，否则话筒页关不掉
            if (needTap) onTap();
            setTab('songs');
          }}
          needTap={needTap}
          onTap={onTap}
        />
      ) : (
        <>
          <header className="phn-top">
            <h1>{tab === 'songs' ? '点歌' : '已点'}</h1>
            <button onClick={() => setMore(true)} aria-label="更多" data-test="phone-more-open">
              <Icon icon="ic:baseline-settings" size={6} />
            </button>
          </header>
          <div className="phn-body">
            {tab === 'songs' ? <SongsView picker={picker} /> : <QueueView onPick={() => setTab('songs')} />}
          </div>
          {playback && (
            <div className="phn-now" onClick={() => setTab('mic')} data-test="phone-now">
              <Avatar name={playback.title} songId={playback.id} size={48} />
              <div>
                <b>{playback.title}</b>
                <span>{playback.paused ? '已暂停' : '正在唱'} · 点这里当话筒</span>
              </div>
              <button
                aria-label={playback.paused ? '继续' : '暂停'}
                onClick={(e) => (e.stopPropagation(), void serverRpc.input.activateControl('playback-toggle'))}>
                <Icon icon={playback.paused ? 'ic:baseline-play-arrow' : 'ic:baseline-pause'} size={8} />
              </button>
            </div>
          )}
          <nav className="phn-tabs">
            {TABS.map((t) => (
              <button
                key={t.id}
                className={tab === t.id ? 'on' : ''}
                onClick={() => setTab(t.id)}
                data-test={`tab-${t.id}`}>
                <Icon icon={t.icon} size={7} />
                {t.title}
                {t.id === 'queue' && queueCount > 0 && <i>{queueCount}</i>}
              </button>
            ))}
          </nav>
          {picker.overlay}
          {more && (
            <MoreSheet onClose={() => setMore(false)} onRecordings={() => (setMore(false), setRecordings({}))} />
          )}
        </>
      )}
      {notice && (
        <button
          className="rec-toast"
          data-test="rec-toast"
          onClick={() => (notice.type === 'done' && setRecordings({ open: notice.recording.id }), setNotice(null))}>
          {notice.type === 'done' ? `录好了：${notice.recording.title}` : '录音没传上去'}
        </button>
      )}
      {recordings && (
        <Recordings key={recordings.open ?? ''} initialOpen={recordings.open} onClose={() => setRecordings(null)} />
      )}
      {!connected && (
        <div className="phn-lost" role="status">
          和电视断开了，正在重连…
        </div>
      )}
    </>
  );
}

export default function PhoneApp() {
  const room = useQueryParam('room');
  const [status] = useEventListener(events.karaokeConnectionStatusChange) ?? ['uninitialised'];
  const [reloading] = useState(() => !!room && storage.session.getItem('reload-mic-request') !== null);
  const [entered, setEntered] = useState(reloading);
  if (status === 'connected' && !entered) setEntered(true);
  const replaced = useReplaced();
  if (replaced)
    return (
      <div className="phn">
        <div className="phn-join" data-test="phone-replaced">
          <h1>话筒换到另一页了</h1>
          <p>这部手机又打开了一个 Frame KTV 页面，这一页可以关掉</p>
          <button className="phn-go" onClick={takeOver} data-test="phone-take-over">
            改用这一页
          </button>
        </div>
      </div>
    );
  // 连上以后才挂主界面：手机编号是连接时才生成的，早挂会把自己当成别人
  return (
    <div className="phn">
      {entered ? <Main room={room} status={status} reloading={reloading} /> : <Join room={room} status={status} />}
    </div>
  );
}
