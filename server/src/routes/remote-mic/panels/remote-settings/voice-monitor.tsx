import { useEffect, useState } from 'react';

import { Menu } from '~/modules/elements/akui/menu';
import { serverRpc } from '~/modules/remote-mic/network/client';
import { useSubscription } from '~/modules/remote-mic/network/client/hooks/use-subscription';
import { VOICE_VOLUME_MAX } from '~/modules/voice/voice-protocol';
import voiceSender, { VoiceSendStatus } from '~/modules/voice/voice-sender';

// TVLab：手机端「人声回放」卡片。
// - 开关只管自己：打开后你唱歌时的声音会实时从电视放出来；每部手机各自独立，别人关不掉你的、你也关不掉别人的
//   （关闭 = 断开自己的语音连接，电视上和原来完全一样）。
// - 音量 / 总开关是电视的，所有手机都能调；电视暂停菜单里也能调（有上限，防止啸叫）。
const STATUS_LABEL: Record<VoiceSendStatus, string> = {
  off: '已关闭',
  connecting: '连接电视中…',
  on: '已连接，唱歌时电视会放出你的声音',
  error: '连接失败，正在重试…',
};

export default function VoiceMonitor() {
  const [enabled, setEnabled] = useState(voiceSender.isEnabled);
  const [status, setStatus] = useState<VoiceSendStatus>(voiceSender.getStatus);
  const [warning, setWarning] = useState(false);
  const voice = useSubscription('voice-state');

  useEffect(() => voiceSender.addListener(setStatus), []);

  const toggle = () => {
    if (enabled) {
      voiceSender.setEnabled(false);
      setEnabled(false);
    } else if (!voiceSender.hasBeenWarned()) {
      setWarning(true); // 第一次开启先提示防啸叫
    } else {
      voiceSender.setEnabled(true);
      setEnabled(true);
    }
  };

  const confirmWarning = () => {
    voiceSender.markWarned();
    setWarning(false);
    voiceSender.setEnabled(true);
    setEnabled(true);
  };

  return (
    <>
      <Menu.SubHeader>人声回放（像真 KTV）</Menu.SubHeader>
      <Menu.Button onClick={toggle} size="small" data-test="voice-monitor-toggle">
        我的声音从电视放出：{enabled ? '开' : '关'}
      </Menu.Button>
      <Menu.HelpText data-test="voice-monitor-status">{STATUS_LABEL[enabled ? status : 'off']}</Menu.HelpText>
      {warning && (
        <div className="typography border-active rounded-lg border p-3 text-base" data-test="voice-monitor-warning">
          <strong>防啸叫提醒：</strong>建议戴耳机，或离电视远一点、麦克风别对着电视喇叭；一听到刺耳的啸叫声请马上关掉或调低音量。
          <Menu.Button onClick={confirmWarning} size="small" data-test="voice-monitor-confirm">
            知道了，开启
          </Menu.Button>
          <Menu.Button onClick={() => setWarning(false)} size="small">
            取消
          </Menu.Button>
        </div>
      )}
      {voice && (
        <div className="typography text-base" data-test="voice-monitor-volume">
          电视回放音量：<strong>{voice.enabled ? `${voice.volume}%` : '电视已静音'}</strong>
          <div className="mt-1 flex items-center gap-2">
            <Menu.Button
              size="small"
              onClick={() => void serverRpc.voice.setVolume(Math.max(0, voice.volume - 10))}
              data-test="voice-vol-down">
              −
            </Menu.Button>
            <Menu.Button
              size="small"
              onClick={() => void serverRpc.voice.setVolume(Math.min(VOICE_VOLUME_MAX, voice.volume + 10))}
              data-test="voice-vol-up">
              ＋
            </Menu.Button>
            <Menu.Button
              size="small"
              onClick={() => void serverRpc.voice.setEnabled(!voice.enabled)}
              data-test="voice-tv-toggle">
              {voice.enabled ? '电视静音' : '取消静音'}
            </Menu.Button>
          </div>
        </div>
      )}
      <Menu.HelpText>唱歌时点顶部「🎚 混音」可调伴奏音量、我的人声音量（和这里的电视回放音量是同一份设置）。</Menu.HelpText>
      <hr />
    </>
  );
}
