// 电视端「歌曲时钟」：播放页挂载时注册，手机录音靠它对时
export interface StageClock {
  recId: string;
  /** 歌曲时间（秒） */
  t: number;
  playing: boolean;
  pitch: number;
  songId: string;
  title: string;
  artist: string;
  /** 在唱的手机编号 */
  singers: (string | undefined)[];
}

let clock: (() => Promise<StageClock>) | null = null;
export const setStageClock = (fn: (() => Promise<StageClock>) | null) => {
  clock = fn;
};
export const readStageClock = async () => (clock ? clock() : null);
