import { ComponentProps, ForwardedRef, ReactNode } from 'react';

import isE2E from '~/modules/utils/is-e2-e';

import OfflineVideoPlayer from './offline';
import StemVideoPlayer from './stem-video';
import YoutubeVideoPlayer, { VideoPlayerRef } from './youtube';

const VideoPlayer = ({
  songId,
  backdrop,
  ...props
}: ComponentProps<typeof YoutubeVideoPlayer> & {
  ref?: ForwardedRef<VideoPlayerRef>;
  songId?: string;
  /** TVLab：只放音轨时的背景；不传就用默认的模糊封面 */
  backdrop?: ReactNode;
}) => {
  if (import.meta.env.VITE_APP_OFFLINE || isE2E()) {
    return <OfflineVideoPlayer {...props} />;
  } else if (songId) {
    // TVLab：唱歌页传了歌曲 ID → 有伴奏音轨就 YouTube 静音、播自己的音轨
    return <StemVideoPlayer songId={songId} backdrop={backdrop} {...props} />;
  } else {
    return <YoutubeVideoPlayer {...props} />;
  }
};

export default VideoPlayer;

export { VideoState } from '~/modules/elements/video-player/video-state';
export type { VideoPlayerRef } from './youtube';
