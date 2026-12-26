// TVLab 新播放页的画面（不用 React）。
// 思路：每一行歌词只建一次 DOM 和动画，擦亮 / 光标 / 倒数点全部是 transform / opacity 动画，由显卡合成，
// 主线程忙也不卡；主线程每秒只醒 30 次：推进打分、画新唱到的音高条、换行时重建一次、每秒 4 次改星星。
// 旧播放页（game-overlay）每秒 60 次用 React 重算整页 + 重画整张画布，Mac 降速 8 倍时主线程 98% 满。
import { noDistanceNoteTypes } from '~/consts';
import { Song, SongTrack } from '~/interfaces';
import styles from '~/modules/game-engine/drawing/styles';
import GameState from '~/modules/game-engine/game-state/game-state';
import PlayerState from '~/modules/game-engine/game-state/player-state';
import getPlayerNoteDistance from '~/modules/game-engine/helpers/get-player-note-distance';
import InputManager from '~/modules/game-engine/input/input-manager';
import { PlayerNumber } from '~/modules/players/player-number';
import PlayersManager from '~/modules/players/players-manager';

import { buildLines, lineAt, pitchRange, StageLine } from './stage-timeline';
import { starsOf } from './stars';

/** 发给手机的「现在唱到哪一行」。手机收到后自己按时间擦亮，电视不用一直发 */
export interface StageLineMessage {
  players: PlayerNumber[];
  text: string;
  next: string;
  /** 发送这一刻，离本行开口还有多少毫秒（负数 = 已经开口了） */
  startsIn: number;
  /** [离开口多少毫秒, 唱到第几个字符] */
  marks: [number, number][];
}

const W = 1728;
const TICK_MS = 33;
const BAR_H = 30;
const DOTS = 3;

const el = (cls: string, parent?: HTMLElement, tag = 'div') => {
  const e = document.createElement(tag);
  e.className = cls;
  parent?.appendChild(e);
  return e;
};
const canvas = (h: number, parent: HTMLElement) => {
  const c = el('', parent, 'canvas') as HTMLCanvasElement;
  c.width = W;
  c.height = h;
  return c.getContext('2d')!;
};
const bar = (ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) => {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, Math.min(w, h) / 2);
  ctx.fill();
};

/** 一条轨道的画面：音高区 + 当前行 + 下一行。同一条轨的几个人画在同一块里，各占音高条的一层 */
class StageBlock {
  private lines: StageLine[];
  private at = -1;
  private anims: Animation[] = [];
  /** 本行动画的 0 点对应的歌曲时间 */
  private base = 0;
  private lo = 0;
  private hi = 1;
  private signature = '';
  private celebrated = new Set<string>();
  private fxNext = 0;

  private root: HTMLElement;
  private body: HTMLElement;
  private notes: CanvasRenderingContext2D;
  private sung: CanvasRenderingContext2D;
  private cursor: HTMLElement;
  private fx: HTMLElement[];
  private current: HTMLElement;
  private next: HTMLElement;
  private dots: HTMLElement[];
  private tag?: HTMLElement;

  constructor(
    parent: HTMLElement,
    track: SongTrack,
    readonly players: PlayerState[],
    private laneH: number,
    top: number,
    private fontSize: number,
    private others: SongTrack[],
    private duet: boolean,
    named: boolean,
  ) {
    this.lines = buildLines(track, GameState.getSongBeatLength());
    this.root = el('stg-block', parent);
    this.root.style.top = `${top}px`;
    const color = styles.colors.players[players[0].getNumber()].text;
    if (this.duet) this.root.style.setProperty('--sung', color);
    this.body = el('stg-body', this.root);
    const lane = el('stg-lane', this.body);
    lane.style.height = `${laneH}px`;
    this.notes = canvas(laneH, lane);
    this.sung = canvas(laneH, lane);
    this.cursor = el('stg-cursor', lane);
    this.fx = Array.from({ length: 4 }, () => el('stg-fx', lane));
    const dots = el('stg-dots', this.body);
    dots.style.top = `${laneH + 14}px`;
    this.dots = Array.from({ length: DOTS }, () => el('', dots, 'i'));
    this.current = el('stg-lyric', this.body);
    this.current.style.top = `${laneH + 46}px`;
    this.next = el('stg-lyric stg-next', this.body);
    this.next.style.top = `${laneH + 46 + fontSize * 1.25 + 14}px`;
    this.next.style.fontSize = `${Math.max(36, fontSize * 0.56)}px`;
    if (named) {
      this.tag = el('stg-tag', this.root);
      this.tag.style.top = `${laneH + 60}px`;
      this.tag.style.background = duet ? color : '#0008';
    }
  }

  get height() {
    return this.laneH + 46 + this.fontSize * 2 + 14;
  }

  private x = (line: StageLine, t: number) => ((t - line.start) / Math.max(1, line.end - line.start)) * W;
  private y = (pitch: number) =>
    Math.max(0, Math.min(1, (this.hi - pitch) / (this.hi - this.lo))) * (this.laneH - BAR_H);

  /** 每拍调用；返回 true = 换行了 */
  update(t: number, playing: boolean, beatMs: number): boolean {
    if (!this.lines.length) return false;
    const at = lineAt(this.lines, t);
    const changed = at !== this.at;
    if (changed) this.show(at, t);
    this.sync(t, playing);
    this.drawSung(beatMs);
    if (this.duet) this.updateTurn(t);
    return changed;
  }

  message(t: number): StageLineMessage | null {
    const line = this.lines[this.at];
    if (!line) return null;
    return {
      players: this.players.map((p) => p.getNumber()),
      text: line.text,
      next: this.lines[this.at + 1]?.text ?? '',
      startsIn: Math.round(line.start - t),
      marks: line.marks.map(([m, ch]) => [Math.round(m - line.start), ch]),
    };
  }

  private show(at: number, t: number) {
    this.at = at;
    const line = this.lines[at];
    this.anims.forEach((a) => a.cancel());
    this.anims = [];
    this.signature = '';
    this.celebrated.clear();
    this.sung.clearRect(0, 0, W, this.laneH);
    // 前奏 / 间奏很长时动画从开口前 8 秒算起就够（倒数点最早提前 3 秒亮灭）
    this.base = Math.max(line.showAt, line.start - 8000);
    const total = Math.max(1, line.end - this.base);
    const animate = (e: Element, frames: Keyframe[]) => this.anims.push(e.animate(frames, { duration: total, fill: 'both' }));
    const off = (m: number) => Math.max(0, Math.min(1, (m - this.base) / total));

    this.drawNotes(line);
    animate(this.cursor, [
      { offset: 0, transform: 'translateX(0)' },
      { offset: off(line.start), transform: 'translateX(0)' },
      { offset: 1, transform: `translateX(${W}px)` },
    ]);

    // 当前行：底下一层半透明字，上面一层亮字用「外框右移 + 内容左移」露出来，只动 transform
    this.current.replaceChildren();
    this.current.style.fontSize = `${this.fontSize}px`;
    const wipe = el('stg-wipe', this.current);
    const under = el('', wipe, 'span');
    const clip = el('stg-clip', wipe);
    const over = el('', clip, 'i');
    under.textContent = over.textContent = line.text;
    if (wipe.offsetWidth > W) this.current.style.fontSize = `${Math.floor((this.fontSize * W) / wipe.offsetWidth)}px`;
    const width = wipe.offsetWidth;
    // 量每个字的位置（整页有缩放，要除回来）
    const box = wipe.getBoundingClientRect();
    const scale = box.width / width || 1;
    const node = under.firstChild;
    const range = document.createRange();
    const xOf = (ch: number) => {
      if (!node || ch <= 0) return 0;
      range.setStart(node, 0);
      range.setEnd(node, Math.min(ch, line.text.length));
      return range.getBoundingClientRect().width / scale;
    };
    const marks = [[this.base, 0], ...line.marks, [line.end, line.text.length]].map(([m, ch]) => [off(m), xOf(ch)]);
    animate(clip, marks.map(([offset, x]) => ({ offset, transform: `translateX(${x - width}px)` })));
    animate(over, marks.map(([offset, x]) => ({ offset, transform: `translateX(${width - x}px)` })));

    // 等待超过 3.5 秒才给倒数点：开口前 3 / 2 / 1 秒各灭一个
    const wait = line.start - Math.max(t, line.showAt);
    this.dots.forEach((d, i) => {
      const out = off(line.start - (DOTS - i) * 1000);
      if (wait > 3500) {
        const e = Math.min(1, out + 150 / total);
        animate(d, [{ offset: 0, opacity: 0.95 }, { offset: out, opacity: 0.95 }, { offset: e, opacity: 0 }, { offset: 1, opacity: 0 }]);
      }
    });

    const next = this.lines[at + 1]?.text ?? '';
    this.next.textContent = next;
    // 新的一行轻轻浮上来（旧的直接撤掉，不会两句叠在一起）
    this.current.animate([{ transform: 'translateY(26px)', opacity: 0.3 }, { transform: 'none', opacity: 1 }], { duration: 180, easing: 'ease-out' });
  }

  /** 动画自己走，这里只纠偏：差 50 毫秒以上才拨一次，平时不碰 */
  private sync(t: number, playing: boolean) {
    const local = t - this.base;
    const [first] = this.anims;
    if (!first) return;
    const drift = Math.abs(Number(first.currentTime ?? 0) - local);
    const total = this.lines[this.at].end - this.base;
    const running = first.playState === 'running' || (first.playState === 'finished' && local >= total);
    if (playing === running && (drift < 50 || local >= total)) return;
    for (const a of this.anims) {
      // 先 play 再设时间：play() 在时间越界时会自动倒回 0
      if (playing) a.play();
      else a.pause();
      a.currentTime = local;
    }
  }

  private drawNotes(line: StageLine) {
    const ctx = this.notes;
    [this.lo, this.hi] = pitchRange(line.notes);
    ctx.clearRect(0, 0, W, this.laneH);
    const beat = GameState.getSongBeatLength();
    for (const n of line.notes) {
      const gold = n.type === 'star' || n.type === 'rapstar';
      ctx.fillStyle = gold ? 'rgba(255,212,121,.6)' : noDistanceNoteTypes.includes(n.type) ? 'rgba(255,255,255,.18)' : 'rgba(255,255,255,.36)';
      const x = this.x(line, n.start * beat);
      bar(ctx, x, this.y(n.pitch), this.x(line, (n.start + n.length) * beat) - x - 3, BAR_H);
    }
  }

  private drawSung(beat: number) {
    const line = this.lines[this.at];
    const first = line.notes[0].start;
    const mine = this.players.map((p) => {
      const all = p.getPlayerNotes();
      let i = all.length;
      while (i > 0 && all[i - 1].note.start >= first) i--;
      return all.slice(i).filter((n) => line.notes.includes(n.note));
    });
    // 没唱出新东西就不画
    const sig = mine.map((l) => `${l.length}:${l.at(-1)?.length.toFixed(1)}:${l.at(-1)?.distance}`).join('|');
    if (sig === this.signature) return;
    this.signature = sig;
    const ctx = this.sung;
    ctx.clearRect(0, 0, W, this.laneH);
    const h = BAR_H / mine.length;
    mine.forEach((list, k) => {
      const color = styles.colors.players[this.players[k].getNumber()].text;
      for (const n of list) {
        const distance = getPlayerNoteDistance(n);
        const x = this.x(line, n.start * beat);
        const w = this.x(line, (n.start + n.length) * beat) - x;
        if (w < 4) continue;
        const hit = distance === 0;
        const y = this.y(n.note.pitch + distance) + k * h;
        ctx.globalAlpha = hit ? 1 : 0.5;
        ctx.fillStyle = color;
        // 没唱准的画细一点、淡一点，看得出偏高偏低就行，不抢眼
        if (hit) bar(ctx, x, y, w - 3, h - (mine.length > 1 ? 1 : 0));
        else bar(ctx, x, y + h * 0.3, w - 3, h * 0.4);
        const key = `${k}:${n.note.start}`; // 手机一包数据到了会复制最后一个音，不能拿对象本身当键
        if (n.isPerfect && !this.celebrated.has(key)) {
          this.celebrated.add(key);
          this.flash(x + w, y + h / 2);
        }
      }
    });
    ctx.globalAlpha = 1;
  }

  /** 一个音唱满：末尾亮一下（固定 4 个元素轮流用，不新建） */
  private flash(x: number, y: number) {
    const at = `translate(${x}px, ${y}px)`;
    this.fx[this.fxNext++ % this.fx.length].animate(
      [{ transform: `${at} scale(.2)`, opacity: 1 }, { transform: `${at} scale(1.5)`, opacity: 0 }],
      { duration: 420, easing: 'ease-out' },
    );
  }

  /** 对唱：没轮到自己的一块调暗；两个人同一时间唱同一行时标「合唱」 */
  private updateTurn(t: number) {
    const line = this.lines[this.at];
    const beat = GameState.getSongBeatLength();
    const mine = t <= line.end && line.start - t < 2000;
    const shared = this.others.some((o) => o.sections.some((s) => 'notes' in s && s.notes[0]?.start * beat === line.start));
    this.root.classList.toggle('dim', !mine);
    this.setTag(shared ? ' · 合唱' : '');
  }

  setTag(suffix = '') {
    const text = this.players.map((p) => PlayersManager.getPlayer(p.getNumber())?.getName() ?? '').join('、') + suffix;
    if (this.tag && this.tag.textContent !== text) this.tag.textContent = text;
  }
}

// 五颗星排成一条，每颗占 44px
const STARS = `<b><svg viewBox="0 0 120 24" width="220" height="44">${[0, 24, 48, 72, 96]
  .map((x) => `<path transform="translate(${x})" d="M12 17.3 18.2 21l-1.6-7L22 9.2l-7.2-.6L12 2 9.2 8.6 2 9.2 7.5 14l-1.7 7z"/>`)
  .join('')}</svg></b>`;

export type StagePhase = 'intro' | 'singing' | 'outro';

export interface StageCallbacks {
  /** 歌曲时间（毫秒，视频时间轴） */
  getTime: () => Promise<number>;
  isPlaying: () => boolean;
  onPhase: (phase: StagePhase) => void;
  /** 换行 / 暂停 / 跳转时告诉手机 */
  onLines: (lines: StageLineMessage[]) => void;
}

export class StageRenderer {
  private root: HTMLElement;
  private blocks: StageBlock[] = [];
  private scores: { player: PlayerState; root: HTMLElement; dot: HTMLElement; value: HTMLElement }[];
  private progress: HTMLElement;
  private timer: ReturnType<typeof setInterval>;
  private busy = false;
  private ticks = 0;
  private phase: StagePhase | null = null;
  private wasPlaying = false;
  private lastTime = 0;
  private seekPending = false;
  private firstNote: number;
  private lastNote: number;
  private longIntro: boolean;

  constructor(parent: HTMLElement, song: Song, private cb: StageCallbacks) {
    this.root = el('', parent);
    const players = GameState.getPlayers();
    const setup = GameState.getSingSetup();
    const top = el('stg-scores', this.root);
    top.style.cssText = 'position:absolute;right:96px;top:54px';
    this.scores = players.map((player) => {
      const root = el('stg-score', top);
      const dot = el('', root, 'i');
      dot.style.background = styles.colors.players[player.getNumber()].text;
      if (players.length > 1) el('', root, 'em').textContent = PlayersManager.getPlayer(player.getNumber())?.getName() ?? '';
      const value = el('', root, 'span');
      value.innerHTML = STARS + STARS; // 下面一排空星，上面一排金星，按宽度露出来
      if (players.length > 1) el('', root, 'u').innerHTML = '<svg viewBox="0 0 24 24" width="36" height="36"><path fill="#ffd479" d="M5 16 3 5l5.5 5L12 4l3.5 6L21 5l-2 11zm14 3c0 .6-.4 1-1 1H6c-.6 0-1-.4-1-1v-1h14z"/></svg>';
      root.dataset.test = `player-${player.getNumber()}-score`;
      return { player, root, dot, value };
    });

    // 同一条轨的人合成一块
    const groups = new Map<SongTrack, PlayerState[]>();
    players.forEach((p) => groups.set(p.getTrack(), [...(groups.get(p.getTrack()) ?? []), p]));
    const tracks = [...groups.keys()];
    const two = groups.size > 1;
    let y = two ? 158 : 190;
    for (const [track, list] of groups) {
      const block = new StageBlock(
        this.root, track, list, two ? 190 : 430, y, two ? 68 : 104,
        tracks.filter((x) => x !== track), two, two || setup?.tvlab?.kind === 'chorus',
      );
      block.setTag();
      this.blocks.push(block);
      y += block.height + 26;
    }
    this.progress = el('', el('stg-bar', this.root), 'i');

    const all = tracks.map((x) => buildLines(x, GameState.getSongBeatLength())).filter((x) => x.length);
    this.firstNote = Math.min(...all.map((x) => x[0].start));
    this.lastNote = Math.max(...all.map((x) => x.at(-1)!.end));
    this.longIntro = this.firstNote + song.gap - (song.videoGap ?? 0) * 1000 > 15_000;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
  }

  /** 前奏跳到哪（秒，视频时间轴）：开口前 5 秒 */
  get skipTarget() {
    return Math.max(0, (this.firstNote + (GameState.getSong()?.gap ?? 0) - 5000) / 1000);
  }

  /** 快进 / 快退后由播放器调用 */
  seeked() {
    this.seekPending = true;
  }

  private tick = async () => {
    if (this.busy) return; // 上一拍还没拿到时间就不叠
    this.busy = true;
    try {
      const time = await this.cb.getTime();
      const playing = this.cb.isPlaying();
      GameState.setCurrentTime(time);
      const t = GameState.getCurrentTime();
      if (this.seekPending || t < this.lastTime - 1000) {
        this.seekPending = false;
        GameState.getPlayers().forEach((p) => p.seeked(t));
      }
      if (playing) GameState.update();
      const beat = GameState.getSongBeatLength();
      const jumped = Math.abs(t - this.lastTime) > 1000;
      this.lastTime = t;
      let changed = false;
      for (const b of this.blocks) if (b.update(t, playing, beat)) changed = true;
      if (changed || jumped || playing !== this.wasPlaying) {
        this.wasPlaying = playing;
        this.cb.onLines(this.blocks.map((b) => b.message(t)).filter((m) => m !== null));
      }
      if (this.ticks % 3 === 0) this.updateMics();
      if (this.ticks % 8 === 0) this.updateSlow(t, time);
      this.ticks++;
    } finally {
      this.busy = false;
    }
  };

  /** 名字旁的圆点跟着音量变大：看得出话筒有没有收到声音 */
  private updateMics() {
    for (const s of this.scores) {
      const v = InputManager.getPlayerVolume(s.player.getNumber()) ?? 0;
      s.root.classList.toggle('off', InputManager.getInputStatus(s.player.getNumber()) === 'unavailable');
      s.dot.style.transform = `scale(${(0.6 + Math.min(1, v * 8) * 0.7).toFixed(2)})`;
    }
  }

  private updateSlow(t: number, time: number) {
    const values = this.scores.map((s) => Math.floor(GameState.getPlayerScore(s.player.getNumber())));
    const best = Math.max(...values);
    this.scores.forEach((s, i) => {
      const stars = starsOf(values[i]).toFixed(2);
      if (s.root.dataset.stars !== stars) {
        s.root.dataset.stars = stars;
        (s.value.lastElementChild as HTMLElement).style.width = `${+stars * 20}%`;
      }
      s.root.classList.toggle('lead', best > 0 && values[i] === best && values.filter((v) => v === best).length === 1);
    });
    const duration = GameState.getDuration() * 1000;
    if (duration) this.progress.style.transform = `scaleX(${Math.min(1, time / duration).toFixed(4)})`;
    const phase: StagePhase =
      this.longIntro && t < this.firstNote - 7000
        ? 'intro'
        : t > this.lastNote + 2000 && duration > this.lastNote + (GameState.getSong()?.gap ?? 0) + 15_000
          ? 'outro'
          : 'singing';
    if (phase !== this.phase) this.cb.onPhase((this.phase = phase));
  }

  destroy() {
    clearInterval(this.timer);
    this.root.remove();
  }
}
