import NoSleep from '@uriopass/nosleep.js';
import { useLayoutEffect, useState } from 'react';

import { useBackground } from '~/modules/elements/background-context';
import { switchToTheme } from '~/modules/game-engine/drawing/styles';
import events from '~/modules/game-events/game-events';
import { useEventEffect, useEventListener } from '~/modules/game-events/hooks';
import useQueryParam from '~/modules/hooks/use-query-param';
import { useSubscription } from '~/modules/remote-mic/network/client/hooks/use-subscription';
import BottomBar from '~/routes/remote-mic/bottom-bar';
import Microphone from '~/routes/remote-mic/panels/microphone';
import ConfirmReadiness from '~/routes/remote-mic/panels/microphone/confirm-readiness';
import RemoteSettings from '~/routes/remote-mic/panels/remote-settings';
import RemoteQueue, { useQueueSnapshot } from '~/routes/remote-mic/panels/remote-song-list/remote-queue';
import ArtistsPage from '~/routes/remote-mic/picker/artists-page';
import SongsPage from '~/routes/remote-mic/picker/songs-page';
import useSongPicker from '~/routes/remote-mic/picker/use-song-picker';
import useSendInitialSongList from '~/routes/remote-mic/panels/remote-song-list/use-send-initial-song-list';
import { syncMyVoice } from '~/routes/remote-mic/mix-panel';
import PhoneJoin from '~/routes/remote-mic/phone-join';
import { PauseOverlay, SingingBar } from '~/routes/remote-mic/singing-bar';
import PlaybackControls from '~/routes/remote-mic/playback-controls';
import TopBar from '~/routes/remote-mic/top-bar';
import storage from '~/modules/utils/storage';

const noSleep = new NoSleep();

export type ConnectionStatuses = Parameters<typeof events.karaokeConnectionStatusChange.dispatch>[0] | 'uninitialised';

// 2026-11-12 重做：点歌 / 歌手 / 队列 / 我的（麦克风 + 设置）
export type PhoneTabs = 'songs' | 'artists' | 'queue' | 'me';

function RemoteMic() {
  const roomId = useQueryParam('room');
  const style = useSubscription('style') ?? 'regular';
  useLayoutEffect(() => {
    switchToTheme(style);
  }, [style]);
  useBackground(true, style);
  // TVLab：扫码进来（带房间码）先显示「确认」页，点了才连接，之后默认停在点歌页；
  // 电视要求刷新重连（reload-mic-request）时跳过确认
  const [isReload] = useState(() => storage.session.getItem('reload-mic-request') !== null);
  const [joined, setJoined] = useState(() => !roomId || isReload);
  const [activeTab, setActiveTab] = useState<PhoneTabs>(() => (roomId && !isReload ? 'songs' : 'me'));
  // 歌手页打开的歌手（点歌页的热门歌手 / 歌手名也能跳过去）
  const [artistOpen, setArtistOpen] = useState<string | null>(null);
  const [meTab, setMeTab] = useState<'controls' | 'mic' | 'settings'>('controls');
  const queueCount = useQueueSnapshot().items.length;

  const [connectionStatus, connectionError] = useEventListener(events.karaokeConnectionStatusChange) ?? [
    'uninitialised',
  ];

  const [monitoringStarted, setMonitoringStarted] = useState(false);
  useEventEffect(events.micMonitoringStarted, () => setMonitoringStarted(true));
  useEventEffect(events.micMonitoringStopped, () => setMonitoringStarted(false));

  useSendInitialSongList(connectionStatus === 'connected');
  // 混音面板：连上 / 重连后把本机记住的「我的人声」音量重发给电视（电视只在内存里记）
  useLayoutEffect(() => {
    if (connectionStatus === 'connected') syncMyVoice();
  }, [connectionStatus]);

  const picker = useSongPicker(connectionStatus);
  const openArtist = (name: string) => {
    setArtistOpen(name);
    setActiveTab('artists');
  };

  const [isKeepAwakeOn, setIsKeepAwakeOn] = useState(false);

  const setKeepAwake = async (turnOn: boolean) => {
    try {
      if (turnOn && !noSleep.isEnabled) {
        await noSleep.enable();
      } else if (!turnOn && noSleep.isEnabled) {
        await noSleep.disable();
      }
      setIsKeepAwakeOn(turnOn);
    } catch (e) {
      console.warn("Couldn't set wakelock", e);
    }
  };

  const onConfirm = () => {
    setKeepAwake(true);
  };

  if (!joined && roomId) return <PhoneJoin roomId={roomId} onJoined={() => setJoined(true)} />;

  return (
    <>
      <ConfirmReadiness onConfirm={onConfirm} />
      <div id="phone-ui-container" className="mx-auto flex h-dvh w-full max-w-[45rem] flex-col landscape:max-w-none">
        <TopBar connectionStatus={connectionStatus} roomId={roomId} />
        {/* Landscape: the tab bar becomes a vertical rail on the left of the panel (top bar stays full width) */}
        <div className="flex min-h-0 flex-1 flex-col landscape:flex-row">
          <BottomBar setActiveTab={setActiveTab} active={activeTab} queueCount={queueCount} className="order-2 landscape:order-1" />
          <div className="relative order-1 flex min-h-0 min-w-0 flex-1 flex-col justify-center overflow-hidden landscape:order-2">
            <SingingBar />
            <PauseOverlay />
            {activeTab === 'songs' && <SongsPage picker={picker} onOpenArtist={openArtist} onBrowseArtists={() => { setArtistOpen(null); setActiveTab('artists'); }} />}
            {activeTab === 'artists' && <ArtistsPage picker={picker} openName={artistOpen} setOpenName={setArtistOpen} onBack={() => setActiveTab('songs')} />}
            {activeTab === 'queue' && (
              <div className="flex h-full min-h-0 flex-col">
                <div className="flex-none bg-black/40 px-4 py-3 text-xl font-extrabold text-white">点歌队列 · {queueCount} 首</div>
                <RemoteQueue />
              </div>
            )}
            {activeTab === 'me' && (
              <div className="flex h-full min-h-0 flex-col">
                <div className="flex flex-none gap-2 bg-black/40 px-3 pt-3">
                  {(['controls', 'mic', 'settings'] as const).map((t) => (
                    <button
                      key={t}
                      className={`flex-1 rounded-full py-2 text-lg font-semibold text-white ${meTab === t ? 'bg-[#ff375f]' : 'bg-white/15'}`}
                      onClick={() => setMeTab(t)}
                      data-test={`me-${t}`}>
                      {t === 'controls' ? '演唱控制' : t === 'mic' ? '麦克风' : '设置'}
                    </button>
                  ))}
                </div>
                <div className="relative flex min-h-0 flex-1 flex-col justify-center overflow-hidden">
                  {meTab === 'controls' ? <PlaybackControls /> : meTab === 'mic' ? (
                    <Microphone
                      roomId={roomId}
                      monitoringStarted={monitoringStarted}
                      setMonitoringStarted={setMonitoringStarted}
                      connectionStatus={connectionStatus}
                      setIsKeepAwakeOn={setIsKeepAwakeOn}
                      isKeepAwakeOn={isKeepAwakeOn}
                      connectionError={connectionError}
                    />
                  ) : (
                    <RemoteSettings
                      roomId={roomId}
                      monitoringStarted={monitoringStarted}
                      setMonitoringStarted={setMonitoringStarted}
                      connectionStatus={connectionStatus}
                      setIsKeepAwakeOn={setIsKeepAwakeOn}
                      isKeepAwakeOn={isKeepAwakeOn}
                      connectionError={connectionError}
                    />
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
export default RemoteMic;
