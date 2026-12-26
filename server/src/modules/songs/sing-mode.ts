// TVLab 本地新增（2026-11-09）：开唱模式（独唱 / 合唱 / 对唱）和人员分配。
// 手机点歌时选好，随队列项一起存在电视端；开唱时 tv-home.play() 按它给玩家分配轨道。
export type SingMode =
  | 'solo' // 独唱：只有点歌的人唱（原来「所有手机一起唱」只剩电视遥控器 OK 的老路径）
  | 'chorus' // 合唱：多部手机（≥2）唱同一轨，各自打分
  | 'duet-line' // 对唱（单轨歌）：一人一句
  | 'duet-block' // 对唱（单轨歌）：一人一段
  | 'duet-real'; // 对唱（原曲就是双轨 P1/P2，索引 tracksCount > 1）

export interface PlanSinger {
  id: string; // 手机 mic id
  name: string;
}

export interface SingPlan {
  mode: SingMode;
  /** 对唱（单轨拆分）：副歌两个人一起唱 */
  refrain?: boolean;
  /** 人员：对唱 = [P1, P2]（P1 先唱，可互换）；合唱 = 全部参与者；独唱 = 一人 */
  singers: PlanSinger[];
}

export const SING_MODES: SingMode[] = ['solo', 'chorus', 'duet-line', 'duet-block', 'duet-real'];
export const isDuetMode = (m: SingMode) => m === 'duet-line' || m === 'duet-block' || m === 'duet-real';

export const MODE_NAME: Record<SingMode, string> = {
  solo: '独唱',
  chorus: '合唱',
  'duet-line': '对唱 · 一人一句',
  'duet-block': '对唱 · 一人一段',
  'duet-real': '对唱',
};

export function planLabel(plan?: SingPlan | null) {
  if (!plan) return '';
  const names = plan.singers.map((s) => s.name).join(plan.mode === 'chorus' ? '、' : ' / ');
  const extra = plan.refrain && (plan.mode === 'duet-line' || plan.mode === 'duet-block') ? ' · 副歌合唱' : '';
  return `${MODE_NAME[plan.mode]}${extra}${plan.mode === 'solo' ? '' : ' · ' + names}`;
}

/** 校验手机发来的 plan（不可信输入）；不合法返回 undefined。 */
export function sanitizePlan(raw: unknown): SingPlan | undefined {
  const p = raw as Partial<SingPlan> | undefined;
  if (!p || typeof p !== 'object' || !SING_MODES.includes(p.mode as SingMode) || !Array.isArray(p.singers)) return undefined;
  const singers = p.singers
    .filter((s) => s && typeof s.id === 'string')
    .slice(0, 6)
    .map((s) => ({ id: s.id.slice(0, 80), name: String(s.name ?? '').slice(0, 30) }));
  const mode = p.mode as SingMode;
  const need = mode === 'solo' ? 1 : isDuetMode(mode) ? 2 : 2;
  if (singers.length < need || new Set(singers.map((s) => s.id)).size !== singers.length) return undefined;
  return {
    mode,
    refrain: !!p.refrain,
    singers: mode === 'solo' ? singers.slice(0, 1) : isDuetMode(mode) ? singers.slice(0, 2) : singers,
  };
}
