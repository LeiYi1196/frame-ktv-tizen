// TVLab（2026-12-23）：去喷麦。唱「火」「的」「b/p/f」这类字时气流直接打在 iPhone 麦克风上，
// 会比唱歌声响 10–20 dB，从电视里出来就是「喷」的一声（真录音里 3 分钟约 4 次明显的）。
//
// 怎么认：喷麦是宽频噪声，50Hz 以下也有能量（占 1–30%）；人唱歌这一段几乎是 0（基频 90Hz 以上都不会误认）。
// 怎么压：认出来的几十毫秒里切掉 250Hz 以下，并把音量压回最近的唱歌音量；平时原样通过。
// 不预读，所以不增加延迟；最开头几毫秒认不出来，由峰值上限压住。
//
// 跑在手机的音频线程里（AudioWorklet 只能用字符串载入），所以写成源码字符串，测试也用同一份。
export const DEPLOSIVE_SRC = `
class TvlabDeplosive {
  constructor(fs) {
    this.lp = [this.biquad(fs, 50, 0.541, false), this.biquad(fs, 50, 1.307, false)];   // 四阶低通：只用来判断
    this.hp = [this.biquad(fs, 250, 0.541, true), this.biquad(fs, 250, 1.307, true)];   // 四阶高通：喷麦时换成它
    this.k = (ms) => 1 - Math.exp(-1000 / (ms * fs));
    this.judge = this.k(4); this.up = this.k(1); this.down = this.k(25); this.slow = this.k(1500); this.mixUp = this.k(1); this.mixDown = this.k(40);
    this.holdN = Math.round(fs * 0.03); this.fall = 1 - this.k(25);
    this.all = 0; this.low = 0; this.high = 0; this.peak = 0;   // 总能量、50Hz 以下能量、高通后的能量、峰值
    this.ref = 0.0016;                           // 最近唱歌的平均能量（起始 = 音量 0.04）
    this.hold = 0; this.mix = 0;
  }
  biquad(fs, f, q, high) {
    const w = (2 * Math.PI * f) / fs, c = Math.cos(w), a = Math.sin(w) / (2 * q), n = 1 + a, b = high ? (1 + c) / 2 : (1 - c) / 2;
    return { b0: b / n, b1: (high ? -2 : 2) * b / n, a1: (-2 * c) / n, a2: (1 - a) / n, z1: 0, z2: 0 };
  }
  run(s, x) {
    const y = s.b0 * x + s.z1;
    s.z1 = s.b1 * x - s.a1 * y + s.z2; s.z2 = s.b0 * x - s.a2 * y;
    return y;
  }
  env(e, p) { return e + (p - e) * (p > e ? this.up : this.down); }
  step(x) {
    const l = this.run(this.lp[1], this.run(this.lp[0], x)), h = this.run(this.hp[1], this.run(this.hp[0], x));
    this.all += (x * x - this.all) * this.judge; this.low += (l * l - this.low) * this.judge; this.high = this.env(this.high, h * h);
    if (this.all > this.ref * 3 && this.low > this.all * 0.01) this.hold = this.holdN;
    else if (this.hold > 0) this.hold--;
    // 参考音量只跟着唱歌走：太轻的不算，一下冲高的最多按 4 倍能量算
    if (!this.hold && this.all > 1e-4) this.ref += (Math.min(this.all, this.ref * 4) - this.ref) * this.slow;
    if (this.ref < 4e-4) this.ref = 4e-4;
    this.mix += ((this.hold ? 1 : 0) - this.mix) * (this.hold ? this.mixUp : this.mixDown);
    const gh = Math.min(1, Math.sqrt((this.ref * 3) / (this.high + 1e-12)));
    const y = x * (1 - this.mix) + h * gh * this.mix, a = Math.abs(y), top = 9 * Math.sqrt(this.ref);
    this.peak = Math.max(a, this.peak * this.fall);
    return this.peak > top ? (y * top) / this.peak : y;   // 兜底：峰值不超过平时音量（有效值）的 9 倍，正常唱歌约 3–6 倍
  }
}
`;
