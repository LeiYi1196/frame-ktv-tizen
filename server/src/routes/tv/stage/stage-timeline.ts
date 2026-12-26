// TVLab 新播放页：把一条轨道整理成「一行一行」的时间轴（纯计算，不碰页面，可单测）
import { Note, SongTrack } from '~/interfaces';
import isNotesSection from '~/modules/songs/utils/is-notes-section';

export interface StageLine {
  notes: Note[];
  /** 第一个音开始 / 最后一个音结束（毫秒，已扣掉 gap，和 GameState.getCurrentTime() 同一把尺） */
  start: number;
  end: number;
  /** 这一行从什么时候开始当「当前行」 */
  showAt: number;
  text: string;
  /** 擦亮进度点：[时间, 已唱到第几个字符]，时间单调不减 */
  marks: [number, number][];
}

/** 换行最多比下一行开口早这么久之外的时间，留给上一行收尾 */
const HOLD_MS = 300;

export function buildLines(track: SongTrack, beatMs: number): StageLine[] {
  const lines: StageLine[] = [];
  for (const section of track.sections) {
    if (!isNotesSection(section) || section.notes.length === 0) continue;
    const { notes } = section;
    const start = notes[0].start * beatMs;
    const end = Math.max(...notes.map((n) => (n.start + n.length) * beatMs));
    const prev = lines.at(-1);
    // 上一行唱完再换；中间有空就多留一小会儿，空得少就按比例缩短；谱子重叠时以开口为准
    const free = prev ? start - prev.end : 0;
    const showAt = !prev ? -Infinity : free <= 0 ? start : prev.end + Math.min(HOLD_MS, free * 0.3);

    let text = '';
    let last = start;
    const marks: [number, number][] = [];
    for (const n of notes) {
      const lyric = text === '' ? n.lyrics.trimStart() : n.lyrics;
      const from = Math.max(last, n.start * beatMs);
      const to = Math.max(from, (n.start + n.length) * beatMs);
      marks.push([from, text.length], [to, text.length + lyric.trimEnd().length]);
      text += lyric;
      last = to;
    }
    lines.push({ notes, start, end, showAt, text: text.trimEnd(), marks });
  }
  return lines;
}

/** 时间 t 该显示第几行（还没到第一行也返回 0，先把第一句亮出来） */
export function lineAt(lines: StageLine[], t: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lines[mid].showAt <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** 一行的音高范围：至少 10 个半音，免得平的旋律被放大得上蹿下跳 */
export function pitchRange(notes: Note[]): [number, number] {
  const p = notes.map((n) => n.pitch);
  const lo = Math.min(...p);
  const hi = Math.max(...p);
  const pad = Math.max(2, (10 - (hi - lo)) / 2);
  return [lo - pad, hi + pad];
}
