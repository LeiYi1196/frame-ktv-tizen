// 新播放页的菜单：右侧一栏，不挡歌词、不暂停；▲▼ 选、OK 执行、◀▶ 调数值、返回关闭
import { useEffect, useState } from 'react';

import { formatShift, PITCH_MAX, PITCH_MIN, stepPitchShift, usePitchShift } from '~/modules/audio/pitch-shift';
import { getStemMode, getStemUrlSync, setStemMode, STEM_MODE_LABEL, StemMode, subscribeStemMode } from '~/modules/audio/stems';
import { Calibration } from '~/modules/calibration/calibration';
import { Menu } from '~/modules/elements/akui/menu';
import Modal from '~/modules/elements/modal';
import useKeyboard from '~/modules/hooks/use-keyboard';
import voiceReceiver from '~/modules/voice/voice-receiver';


interface Props {
  songId: string;
  paused: boolean;
  onToggle: () => void;
  onNext: () => void;
  onRestart: () => void;
  onQuit: () => void;
  onClose: () => void;
}

interface Item {
  id: string;
  label: string;
  value?: string;
  run?: () => void;
  /** ◀ -1 / ▶ +1 */
  step?: (dir: 1 | -1) => void;
  disabled?: boolean;
}

const MODES: StemMode[] = ['inst', 'guide', 'orig'];
const cycle = <T,>(list: readonly T[], now: T, dir: 1 | -1) => list[(list.indexOf(now) + dir + list.length) % list.length];

export default function StageMenu({ songId, paused, onToggle, onNext, onRestart, onQuit, onClose }: Props) {
  const [at, setAt] = useState(0);
  const [calibrating, setCalibrating] = useState(false);
  const [mode, setMode] = useState(getStemMode);
  useEffect(() => subscribeStemMode(setMode), []);
  const [voice, setVoice] = useState(voiceReceiver.getState);
  useEffect(() => voiceReceiver.addListener(setVoice), []);
  const pitch = usePitchShift();

  const stems = !!getStemUrlSync(songId);
  const volume = voice.enabled ? voice.volume : 0;

  const items: Item[] = [
    { id: 'toggle', label: paused ? '继续唱' : '暂停', run: () => (onToggle(), onClose()) },
    { id: 'next', label: '切歌', run: onNext },
    { id: 'restart', label: '从头唱', run: onRestart },
    { id: 'stem', label: '原唱', value: stems ? STEM_MODE_LABEL[mode] : '这首没有', disabled: !stems, step: (d) => setStemMode(cycle(MODES, mode, d)) },
    {
      id: 'pitch', label: '升降调', value: pitch.available ? formatShift(pitch.shift) : '这首不能调', disabled: !pitch.available,
      step: (d) => (d > 0 ? pitch.shift < PITCH_MAX : pitch.shift > PITCH_MIN) && stepPitchShift(d),
    },
    { id: 'voice', label: '话筒声音', value: volume > 0 ? `${volume}%` : '关', step: (d) => voiceReceiver.stepVolume(d, true) },
    { id: 'quit', label: '退出，回到点歌', run: onQuit },
    { id: 'calibrate', label: '校准画面和声音', run: () => setCalibrating(true) },
  ];
  const now = items[at];
  const step = (d: 1 | -1) => !now.disabled && now.step?.(d);
  useKeyboard(
    {
      up: () => setAt((i) => (i + items.length - 1) % items.length),
      down: () => setAt((i) => (i + 1) % items.length),
      left: () => step(-1),
      right: () => step(1),
      accept: () => (now.run ? now.run() : step(1)),
      back: onClose,
    },
    !calibrating,
    [at, items],
  );

  return (
    <>
      <div className="stg-menu" data-test="stage-menu">
        {items.map((it, i) => (
          <div key={it.id} className={`${i === at ? 'on' : ''} ${it.disabled ? 'off' : ''}`} data-test={`stage-menu-${it.id}`}>
            <span>{it.label}</span>
            {it.value && <b>{it.disabled ? it.value : `◀ ${it.value} ▶`}</b>}
          </div>
        ))}
        <small>▲▼ 选择 · ◀▶ 调整 · 返回关闭</small>
      </div>
      <Modal open={calibrating} onClose={() => setCalibrating(false)} withPortal>
        {calibrating && (
          <Menu modal>
            <Calibration source="pause" onSave={() => setCalibrating(false)} onClose={() => setCalibrating(false)} saveLabel="返回" />
          </Menu>
        )}
      </Modal>
    </>
  );
}
