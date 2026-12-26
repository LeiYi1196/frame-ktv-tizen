import isMobile from 'is-mobile';

import { Menu } from '~/modules/elements/akui/menu';
import { useMicrophoneStatus } from '~/modules/user-media/hooks';
import isOpera from '~/modules/utils/is-opera';

import allowBlockedVideo from './allow-blocked.avif';
import allowMicrophoneVideo from './allow-microphone.avif';
import mobileAllowMicrophoneVideo from './mobile-allow-microphone.avif';
import mobileMicBlockedVideo from './mobile-mic-blocked.avif';

interface Props {
  showImage?: boolean;
}

const MicAccessDeniedView = ({ showImage = true }: Props) => {
  const status = useMicrophoneStatus();
  const isMobileDevice = isMobile();

  const video =
    status === 'requested'
      ? isMobileDevice
        ? mobileAllowMicrophoneVideo
        : allowMicrophoneVideo
      : isMobileDevice
        ? mobileMicBlockedVideo
        : allowBlockedVideo;

  return (
    <>
      {status === 'declined' && <span className="typography text-lg">麦克风权限被拦住了，可以按下图在浏览器里放开</span>}
      {showImage && (
        <img
          className={'mt-6 mb-2 box-border rounded-2xl border-8 border-white shadow-lg'}
          src={video}
          alt="how-to-allow-or-unblock-mic"
        />
      )}
      {isOpera() && (
        <Menu.HelpText className="text-lg">
          <strong>Opera</strong> 浏览器的麦克风权限有问题：如果已经允许了这条提示还在，请换别的浏览器。
        </Menu.HelpText>
      )}
    </>
  );
};

export default MicAccessDeniedView;
