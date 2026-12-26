// TVLab（2026-11-09）：手机混音面板 —— 电视端状态。
// - 伴奏音量 accomp（0–100%，默认 100）：整体乘在两个 <audio> 的音量上（伴奏 + 导唱 / 原唱主唱一起变小）。
// - 人声比例 vocalRatio（0–100%，默认 100）：只乘在「主唱」那路（导唱 / 原唱模式才有声），用来调主唱和伴奏的平衡。
// 全局记（不按歌记）：这是「这台电视现在的响度偏好」，换歌不用重调；存电视 localStorage（tvlab-mix）。
// 增益落在 <audio>.volume 上（StemEngine.applyVolumes），所以 0 调直通路径和变调（MediaElementSource）路径都生效，
// 不碰变调 / 延迟补偿 / 暂停恢复逻辑。电视遥控器音量键改的是总音量（master-volume），在这里之外再相乘，互不冲突。
// 注意：本模块不 import stems.ts（stems.ts 要 import 本模块，避免循环）；模式由 stems.ts 调 setMixMode 推进来。
type StemMode = 'inst' | 'guide' | 'orig';

const KEY = 'tvlab-mix';

export interface MixState {
  /** 伴奏整体音量 0–100 */
  accomp: number;
  /** 主唱相对比例 0–100（只在导唱 / 原唱模式有意义） */
  vocalRatio: number;
  /** 当前这首歌有没有伴奏音轨（没有则手机端两个滑块置灰） */
  stems: boolean;
  /** 当前模式，手机端「人声比例」在伴奏模式下置灰 */
  mode: StemMode;
}

const clamp = (n: number) => Math.round(Math.max(0, Math.min(100, Number.isFinite(n) ? n : 100)));

const load = (): { accomp: number; vocalRatio: number } => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return { accomp: clamp(v.accomp ?? 100), vocalRatio: clamp(v.vocalRatio ?? 100) };
  } catch {
    return { accomp: 100, vocalRatio: 100 };
  }
};

let saved = load();
let stems = false;
let mode: StemMode = 'inst';
const listeners = new Set<() => void>();
let publisher: ((s: MixState) => void) | null = null;

export const getMixState = (): MixState => ({ ...saved, stems, mode });
/** 引擎用：0–1 的系数 */
export const getAccompFactor = () => saved.accomp / 100;
export const getVocalFactor = () => saved.vocalRatio / 100;
export const subscribeMix = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
const emit = () => {
  listeners.forEach((l) => l());
  publisher?.(getMixState());
};

/** 由 NetworkServer 注入（避免循环 import） */
export const setMixPublisher = (p: (s: MixState) => void) => {
  publisher = p;
  p(getMixState());
};

export const setMix = (patch: { accomp?: number; vocalRatio?: number }) => {
  saved = {
    accomp: patch.accomp === undefined ? saved.accomp : clamp(patch.accomp),
    vocalRatio: patch.vocalRatio === undefined ? saved.vocalRatio : clamp(patch.vocalRatio),
  };
  try {
    localStorage.setItem(KEY, JSON.stringify(saved));
  } catch {
    /* 隐私模式等写不进去就算了 */
  }
  emit();
};

/** 音轨播放器挂载 / 卸载时登记（跟 attachPitchSong 同步调用） */
export const setMixStems = (has: boolean) => {
  if (stems === has) return;
  stems = has;
  emit();
};

/** stems.ts 在模式变化 / 初始化时调用，手机端据此把「人声比例」在伴奏模式下置灰 */
export const setMixMode = (m: StemMode) => {
  if (mode === m) return;
  mode = m;
  emit();
};
