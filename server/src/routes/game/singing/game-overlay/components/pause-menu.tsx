import { useEffect, useRef, useState } from 'react';

import { cycleStemMode, getStemMode, getStemUrlSync, STEM_MODE_LABEL, subscribeStemMode } from '~/modules/audio/stems';
import { formatShift, stepPitchShift, usePitchShift, PITCH_MAX, PITCH_MIN } from '~/modules/audio/pitch-shift';
import { Calibration } from '~/modules/calibration/calibration';
import { Menu } from '~/modules/elements/akui/menu';
import Modal from '~/modules/elements/modal';
import { NavButton } from '~/modules/elements/nav-controls';
import GameState from '~/modules/game-engine/game-state/game-state';
import useKeyboardNav, { KeyboardNavContext } from '~/modules/hooks/use-keyboard-nav';
import voiceReceiver from '~/modules/voice/voice-receiver';
import { VOICE_VOLUME_STEPS } from '~/modules/voice/voice-protocol';

interface Props {
  paused: boolean;
  onTogglePlayback: () => void;
  onResume: () => void;
  onNext?: () => void;
  onExit?: () => void;
  onRestart: () => void;
  open: boolean;
}

const PauseMenuContent = ({ onResume, onExit, onRestart, paused, onTogglePlayback, onNext }: Omit<Props, 'open'>) => {
  const menuRef = useRef<null | HTMLButtonElement>(null);

  useEffect(() => {
    menuRef.current?.focus();
  }, [menuRef]);

  const [isCalibrationOpen, setIsCalibrationOpen] = useState(false);

  // TVLab：这首歌有伴奏音轨时，菜单里可切 伴奏 / 导唱 / 原唱
  const hasStems = !!getStemUrlSync(GameState.getSong()?.id);
  const [stemMode, setStemModeState] = useState(getStemMode);
  useEffect(() => subscribeStemMode(setStemModeState), []);

  // TVLab：升降调（只有有伴奏音轨的歌能调；没有音轨的歌置灰并提示）
  const pitch = usePitchShift();

  // TVLab：手机人声回放音量（OK 在 关 / 20 / 40 / 60 / 80 之间循环）
  const [voice, setVoice] = useState(voiceReceiver.getState);
  useEffect(() => voiceReceiver.addListener(setVoice), []);
  const voiceVolume = voice.enabled ? voice.volume : 0;
  const cycleVoice = () => {
    const next = VOICE_VOLUME_STEPS.find((v) => v > voiceVolume) ?? VOICE_VOLUME_STEPS[0];
    voiceReceiver.setEnabled(next > 0);
    if (next > 0) voiceReceiver.setVolume(next);
  };

  const { register } = useKeyboardNav({
    enabled: !isCalibrationOpen,
    // Shared hook: the pause list and the rate-song view render into it one at a time, so the header
    // tracks whichever is showing.
    title: '播放控制',
    titleIcon: 'pause',
  });

  // TVLab：退出直接回点歌页，不再弹评分流程
  const handleExit = () => onExit?.();

  return (
    <>
      {
        <KeyboardNavContext value={register}>
          <Menu modal>
            {/* Resume starts playback again, so it reads as "play" rather than a generic back arrow. */}
            <NavButton name="button-resume-song" remoteIcon="play" onClick={onResume} ref={menuRef}>
              收起控制
            </NavButton>
            <NavButton name="button-toggle-playback" onClick={onTogglePlayback}>
              {paused ? '继续演唱' : '暂停演唱'}
            </NavButton>
            {onNext && <NavButton name="button-next-song" onClick={onNext}>切歌，播放下一首</NavButton>}
            <NavButton name="button-restart-song" remoteIcon={null} onClick={onRestart}>
              重新开始
            </NavButton>
            {hasStems && (
              <NavButton name="button-stem-mode" remoteIcon={null} onClick={cycleStemMode}>
                {`原唱人声：${STEM_MODE_LABEL[stemMode]}（OK 切换）`}
              </NavButton>
            )}
            {pitch.available ? (
              <>
                <NavButton
                  name="button-pitch-up"
                  remoteIcon={null}
                  disabled={pitch.shift >= PITCH_MAX}
                  onClick={() => stepPitchShift(1)}>
                  {`升调 ＋1（当前 ${formatShift(pitch.shift)}）`}
                </NavButton>
                <NavButton
                  name="button-pitch-down"
                  remoteIcon={null}
                  disabled={pitch.shift <= PITCH_MIN}
                  onClick={() => stepPitchShift(-1)}>
                  {`降调 －1（当前 ${formatShift(pitch.shift)}）`}
                </NavButton>
              </>
            ) : (
              <NavButton name="button-pitch-na" remoteIcon={null} disabled onClick={() => undefined}>
                {hasStems ? '升降调：这台设备暂不支持' : '升降调：这首歌暂无伴奏音轨'}
              </NavButton>
            )}
            <NavButton name="button-voice-volume" remoteIcon={null} onClick={cycleVoice}>
              {`手机人声回放：${voiceVolume > 0 ? `${voiceVolume}%` : '关'}（OK 切换）`}
            </NavButton>
            <NavButton name="button-exit-song" remoteIcon={null} onClick={handleExit}>
              退出，回到点歌
            </NavButton>
            <hr />
            <NavButton name="calibration" remoteIcon={null} size="small" onClick={() => setIsCalibrationOpen(true)}>
              校准画面和声音
            </NavButton>
          </Menu>
          <Modal open={isCalibrationOpen} onClose={() => setIsCalibrationOpen(false)} withPortal level="nested">
            {isCalibrationOpen && (
              <Menu modal>
                <Calibration
                  source="pause"
                  onSave={() => setIsCalibrationOpen(false)}
                  onClose={() => setIsCalibrationOpen(false)}
                  saveLabel="Back to pause menu"
                />
              </Menu>
            )}
          </Modal>
        </KeyboardNavContext>
      }
    </>
  );
};

export default function PauseMenu({ onResume, onExit, onRestart, open, paused, onTogglePlayback, onNext }: Props) {
  return (
    <Modal onClose={onResume} open={open}>
      {open && <PauseMenuContent onNext={onNext} paused={paused} onTogglePlayback={onTogglePlayback} onResume={onResume} onExit={onExit} onRestart={onRestart} />}
    </Modal>
  );
}
