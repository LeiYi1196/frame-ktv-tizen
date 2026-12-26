// 右上角「更多」：声音、电视遥控、声画对齐、在场手机、结束本场
import { useEffect, useState } from 'react';

import { Icon, IconName } from '~/modules/elements/akui/icon';
import { serverRpc } from '~/modules/remote-mic/network/client';
import usePermissions from '~/routes/remote-mic/hooks/use-permissions';
import { MixPanel } from '~/routes/remote-mic/mix-panel';
import { useMics } from '~/routes/remote-mic/panels/remote-song-list/sing-mode-sheet';

type Key = Parameters<typeof serverRpc.input.keystroke>[0];
const PAD: { key: Key; icon?: IconName; label: string; area: string }[] = [
  { key: 'up', icon: 'ic:baseline-keyboard-arrow-up', label: '上', area: '1 / 2' },
  { key: 'left', icon: 'ic:baseline-keyboard-arrow-left', label: '左', area: '2 / 1' },
  { key: 'accept', label: 'OK', area: '2 / 2' },
  { key: 'right', icon: 'ic:baseline-keyboard-arrow-right', label: '右', area: '2 / 3' },
  { key: 'down', icon: 'ic:baseline-keyboard-arrow-down', label: '下', area: '3 / 2' },
  { key: 'back', icon: 'ic:baseline-arrow-back', label: '返回', area: '3 / 1' },
];

export default function MoreSheet({ onClose, onRecordings }: { onClose: () => void; onRecordings: () => void }) {
  const canWrite = usePermissions() === 'write';
  const { mics, myId } = useMics();
  const [lag, setLag] = useState<number | null>(null);
  const [ending, setEnding] = useState(false);
  useEffect(
    () =>
      void serverRpc.settings
        .getInputLag()
        .then(setLag)
        .catch(() => undefined),
    [],
  );
  const stepLag = (d: number) => {
    if (lag === null) return;
    setLag(lag + d);
    void serverRpc.settings.setInputLag(lag + d).catch(() => setLag(lag));
  };
  return (
    <div className="phn-shade" onClick={onClose}>
      <div className="phn-sheet" onClick={(e) => e.stopPropagation()} data-test="phone-more">
        <header>
          <h2>更多</h2>
          <button onClick={onClose} aria-label="关闭">
            <Icon icon="ic:baseline-close" size={6} />
          </button>
        </header>
        <MixPanel />
        <button className="rec-entry" onClick={onRecordings} data-test="phone-recordings">
          我的录音
        </button>
        {canWrite && (
          <>
            <h3>电视遥控</h3>
            <div className="phn-pad">
              {PAD.map((k) => (
                <button
                  key={k.key}
                  style={{ gridArea: k.area }}
                  aria-label={k.label}
                  onClick={() => void serverRpc.input.keystroke(k.key)}
                  data-test={`pad-${k.key}`}>
                  {k.icon ? <Icon icon={k.icon} size={7} /> : k.label}
                </button>
              ))}
            </div>
            <h3>歌词和声音对不上</h3>
            <div className="phn-step">
              <button onClick={() => stepLag(-10)} aria-label="提前">
                <Icon icon="ic:baseline-remove" size={7} />
              </button>
              <div>
                <small>补偿</small>
                <strong>{lag === null ? '…' : `${lag} 毫秒`}</strong>
              </div>
              <button onClick={() => stepLag(10)} aria-label="延后">
                <Icon icon="ic:baseline-add" size={7} />
              </button>
            </div>
          </>
        )}
        <h3>在场的手机</h3>
        <p>{mics.map((m) => (m.id === myId ? `${m.name}（我）` : m.name)).join('、') || '只有电视'}</p>
        {canWrite && (
          <button
            className={`phn-end ${ending ? 'sure' : ''}`}
            onClick={() =>
              ending ? (void serverRpc.input.activateControl('ktv-end-session'), onClose()) : setEnding(true)
            }
            data-test="phone-end">
            {ending ? '再点一次：停止唱歌并清空排队' : '结束本场'}
          </button>
        )}
      </div>
    </div>
  );
}
