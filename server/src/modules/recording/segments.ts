// 把对时样本拼成「连续播放段」。单位全是毫秒
export interface Sample {
  /** 距录音开始 */
  recMs: number;
  /** 同一时刻的歌曲时间 */
  songMs: number;
  playing: boolean;
}
export interface Segment {
  at: number;
  song: number;
  dur: number;
}

const TOLERANCE = 120;
const median = (v: number[]) => {
  const sorted = [...v].sort((a, b) => a - b);
  return (sorted[(v.length - 1) >> 1] + sorted[v.length >> 1]) / 2;
};

export function buildSegments(samples: Sample[]): Segment[] {
  const segments: Segment[] = [];
  let group: Sample[] = [];
  let before: Sample | undefined; // 这一段之前的暂停样本
  const offset = (s: Sample) => s.songMs - s.recMs;
  const fits = (s: Sample) => Math.abs(offset(s) - median(group.map(offset))) <= TOLERANCE;
  // 跳转的断点只取到首末样本，宁可少取；暂停的断点能从「停在哪一秒」算出准确时刻，对不上（暂停时又跳转了）就不延长
  const close = (after?: Sample) => {
    if (group.length > 1) {
      const off = median(group.map(offset));
      const first = group[0].recMs;
      const last = group[group.length - 1].recMs;
      const from = before && before.songMs - off;
      const to = after && after.songMs - off;
      const at = Math.max(from !== undefined && from >= before!.recMs && from <= first ? from : first, -off); // 歌曲时间不取负数
      const dur = (to !== undefined && to >= last && to <= after!.recMs ? to : last) - at;
      if (dur > 0) segments.push({ at: Math.round(at), song: Math.round(at + off), dur: Math.round(dur) });
    }
    group = [];
    before = after;
  };
  samples.forEach((s, i) => {
    if (!s.playing) return close(s);
    if (group.length && !fits(s)) {
      // 单个样本跳了一下、下一个又对得上：是往返抖动，丢掉它即可
      const next = samples[i + 1];
      if (next?.playing && fits(next)) return;
      close();
    }
    group.push(s);
  });
  close();
  // 快退重唱：同一段歌以后唱的为准，前一遍在重唱的起点截断，免得两遍人声叠在一起
  return segments.flatMap((s, i) => {
    const end = Math.min(s.song + s.dur, ...segments.slice(i + 1).map((later) => later.song));
    return end > s.song ? [{ ...s, dur: end - s.song }] : [];
  });
}
