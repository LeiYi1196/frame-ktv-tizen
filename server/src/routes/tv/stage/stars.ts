import { MAX_POINTS } from '~/consts';

// 满分 350 万要每个音都「精准 + 颤音」，只把所有音唱准约是 57%。五星定在 60%：
// 全唱准再带一点精准就满星，家里人能拿到，又不是随便唱唱就满。
const FULL_STARS_AT = 0.6;

/** 分数 → 星星数 0–5（带小数，画的时候可以只亮半颗） */
export const starsOf = (score: number) => Math.min(5, Math.max(0, (score / MAX_POINTS / FULL_STARS_AT) * 5));
