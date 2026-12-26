// 手机歌词逐字变色：电视发来 [离开口毫秒, 唱到第几个字符]，这里换算成每个字的起止时间
type Marks = [number, number][];

const between = (a: [number, number], b: [number, number], at: number) =>
  b[1] === a[1] ? b[0] : a[0] + ((at - a[1]) / (b[1] - a[1])) * (b[0] - a[0]);

/** 第 from 到 to 个字符从什么时候开始唱、什么时候唱完（毫秒，相对这行开口） */
export function charSpan(marks: Marks, from: number, to: number): [number, number] {
  if (marks.length === 0) return [0, 0];
  const i = marks.findLastIndex((m) => m[1] <= from);
  const j = marks.findIndex((m) => m[1] >= to);
  const start = i < 0 ? marks[0][0] : i + 1 < marks.length ? between(marks[i], marks[i + 1], from) : marks[i][0];
  const end = j < 0 ? marks[marks.length - 1][0] : j === 0 ? marks[0][0] : between(marks[j - 1], marks[j], to);
  return [start, Math.max(start, end)];
}

/** 一行歌词占多宽（汉字算 1，英文字母约 0.55），用来定字号 */
export const textUnits = (text: string) => [...text].reduce((n, ch) => n + (ch.charCodeAt(0) > 0x2e80 ? 1 : 0.55), 0);

/** 字号（占屏宽的百分比）：短句一行放大，长句折成两三行 */
export function fontVw(text: string) {
  const units = textUnits(text);
  const rows = units <= 7 ? 1 : units <= 18 ? 2 : 3;
  return Math.min(15, 86 / (units / rows + (rows > 1 ? 1 : 0)));
}
