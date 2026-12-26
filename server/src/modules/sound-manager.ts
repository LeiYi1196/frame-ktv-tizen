import christmasBackgroundMusicSound from '~/assets/2020-12-16_-_christmas_rock_-_www.fesliyan-studios.com_steve_oxen.ogg';
import wooshSound from '~/assets/60013__qubodup__whoosh.mp3';
import waitFinishedSound from '~/assets/376817__original_sound__impact-cinematic.ogg';
import waitForReadinessSound from '~/assets/459342__papaninkasettratat__cinematic-music-short.ogg';
import chatMessageSound from '~/assets/chat_message.mp3';
import backgroundMusicSound from '~/assets/funk-cool-groove-(no-copyright-music)-by-anwar-amr.ogg';
import halloweenWaitFinishedSound from '~/assets/halloween/boo-and-laugh-7060.mp3';
import halloweenWooshSound from '~/assets/halloween/croworraven1-6749.mp3';
import halloweenBackgroundMusicSound from '~/assets/halloween/halloween-cinematic-by-infraction-[no-copyright-music]-halloween-2024-[-ezmp3.cc-].mp3';
import halloweenSelectSongSound from '~/assets/halloween/halloween-impact-05-93808.mp3';
import halloweenWaitForReadinessSound from '~/assets/halloween/scary-music-box-for-spooky-scenes-165983.mp3';
import menuBackSound from '~/assets/menu_back.mp3';
import menuEnterSound from '~/assets/menu_enter.mp3';
import menuNavigateSound from '~/assets/menu_navigate.mp3';
import { getMasterGain, subscribeToMasterGain } from '~/modules/audio/master-volume';
import { backgroundTheme } from '~/modules/elements/layout-with-background';
import { BackgroundThemeSetting } from '~/routes/settings/settings-state';

class Sound {
  private sound: HTMLAudioElement | null = null;
  // Parallel copies still playing, kept so a master volume change reaches them too
  private clones = new Set<HTMLAudioElement>();
  constructor(
    private options: {
      src: string;
      volume?: number;
      loop?: boolean;
      preload?: boolean;
    },
  ) {
    if (global.Audio) {
      this.sound = new Audio(options.src);
      this.sound.preload = options.preload ? 'auto' : 'none';
      this.sound.volume = this.getVolume();
      this.sound.loop = options.loop ?? false;
      subscribeToMasterGain(() => {
        if (this.sound) this.sound.volume = this.getVolume();
        this.clones.forEach((clone) => (clone.volume = this.getVolume()));
      });
    }
  }

  private getVolume = () => (this.options.volume ?? 1) * getMasterGain();

  public play = async (parallel = true) => {
    try {
      if (parallel && this.playing()) {
        const clonedNode = this.sound?.cloneNode(true) as HTMLAudioElement;
        clonedNode.volume = this.getVolume();
        this.clones.add(clonedNode);
        clonedNode.addEventListener('ended', () => this.clones.delete(clonedNode), { once: true });
        await clonedNode.play().catch((error) => {
          this.clones.delete(clonedNode);
          throw error;
        });
      } else {
        if (this.sound) {
          this.sound.currentTime = 0;
          await this.sound?.play();
        }
      }
    } catch (data) {
      return console.warn(data);
    }
  };

  public pause = () => {
    this.sound?.pause();
  };

  public stop = () => {
    if (this.sound) {
      this.sound.pause();
      this.sound.currentTime = 0;
    }
  };

  public playing = () => {
    return !this.sound?.paused;
  };
}

class ThemedSound {
  constructor(
    private defaultSound: Sound,
    private themeOverrides?: Partial<Record<backgroundTheme, Sound>>,
    // 静音开关：true 时 play 直接不放（playing() 随之为 false，stop/pause 照常安全）
    private muted = false,
  ) {}

  private getProperSound = () => {
    const theme = BackgroundThemeSetting.get();

    return this.themeOverrides?.[theme] ?? this.defaultSound;
  };

  public play = async (parallel = true) => {
    if (this.muted) return;
    return this.getProperSound().play(parallel);
  };
  public pause = () => this.getProperSound().pause();
  public stop = () => this.getProperSound().stop();
  public playing = () => this.getProperSound().playing();
}

// 2026-11-09 用户要求去掉开唱前的提示音效（等待准备音乐、准备完成冲击音、woosh 转场音）。
// 恢复：把下面常量改成 false。
const MUTE_PRE_SONG_SFX = true;

export const menuNavigate = new Sound({
  src: menuNavigateSound,
});

/** A message arrived in the lobby chat. Its own asset rather than a second reference to
 * `menu_navigate.mp3` — it currently *is* that file, but chat wanting its own sound later should
 * be a matter of replacing one file, not untangling a shared import. */
export const chatMessage = new Sound({
  src: chatMessageSound,
});

export const menuEnter = new Sound({
  src: menuEnterSound,
});

export const menuBack = new Sound({
  src: menuBackSound,
});

// woosh 转场音（选歌 / 进入游戏）：2026-11-09 用户要求去掉，同样由 MUTE_PRE_SONG_SFX 控制
export const woosh = new ThemedSound(
  new Sound({
    src: wooshSound,
    preload: true,
    volume: 0.5,
  }),
  {
    halloween: new Sound({
      src: halloweenWooshSound,
      preload: true,
      volume: 0.7,
    }),
  },
  MUTE_PRE_SONG_SFX,
);

export const backgroundMusic = new ThemedSound(
  new Sound({
    src: backgroundMusicSound,
    volume: 0.3,
    loop: true,
  }),
  {
    christmas: new Sound({
      src: christmasBackgroundMusicSound,
      volume: 0.25,
      loop: true,
    }),
    halloween: new Sound({
      src: halloweenBackgroundMusicSound,
      volume: 0.3,
      loop: true,
    }),
  },
);

// 2026-11-09 用户要求去掉开唱前的两个提示音效：「等待准备」的电影感音乐 + 准备完成的冲击音。
export const waitFinished = new ThemedSound(
  new Sound({ src: waitFinishedSound, preload: true }),
  { halloween: new Sound({ src: halloweenWaitFinishedSound, preload: true, volume: 0.4 }) },
  MUTE_PRE_SONG_SFX,
);
export const waitForReadinessMusic = new ThemedSound(
  new Sound({ src: waitForReadinessSound, volume: 0.8 }),
  { halloween: new Sound({ src: halloweenWaitForReadinessSound, volume: 0.2 }) },
  MUTE_PRE_SONG_SFX,
);

export const selectHalloweenSong = new Sound({ src: halloweenSelectSongSound, preload: true, volume: 0.5 });
