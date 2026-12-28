/** A frame longer than this, in the middle of a window, is too long: about 50 fps. */
const LONG_FRAME = 20;
const WINDOW = 24;
/** Frames to judge a step by. Short, because a useless one costs sharpness for that long. */
const TRIAL = 12;
/** Windows without trouble before a better tier is tried, about 3 s of motion. */
const CALM = 8;

/**
 * Picks the quality tier from the time between frames. Tier 0 is the best. Steps down when frames run
 * long, and back up when what slowed them, like the page loading, is over.
 */
export class Pacer {
  private readonly frames: number[] = [];
  /** The best tier worth trying. One that failed after a climb is out for good, or sharpness would pump. */
  private best: number;
  private climbed = false;
  private calm = 0;
  /** A step down that has to prove itself: the tier before it and the frame time there. */
  private trial: { from: number; ms: number } | undefined;
  private gaveUp = false;

  constructor(public tier: number, private readonly last: number) {
    this.best = tier;
  }

  /** Takes the time since the frame before. True when the tier changed. */
  frame(ms: number): boolean {
    this.frames.push(ms);
    if (this.frames.length < (this.trial ? TRIAL : WINDOW)) return false;
    const middle = this.frames.sort((a, b) => a - b)[this.frames.length >> 1]!;
    this.frames.length = 0;
    const before = this.tier;
    this.judge(middle);
    return this.tier !== before;
  }

  private judge(ms: number) {
    if (this.trial && ms > this.trial.ms * 0.9) {
      if (this.tier < this.last) {
        // The display shows frames in whole steps, so a small gain can stay unseen. The last tier settles it.
        this.tier = this.last;
        return;
      }
      // Not the GPU: the browser itself holds the rate down, as in a phone's low power mode.
      this.tier = this.trial.from;
      this.best = Math.min(this.best, this.tier);
      this.trial = undefined;
      this.gaveUp = true;
      return;
    }
    this.trial = undefined;
    if (ms > LONG_FRAME) {
      this.calm = 0;
      if (this.gaveUp || this.tier === this.last) return;
      this.trial = { from: this.tier, ms };
      this.tier++;
      if (this.climbed) this.best = this.tier;
      this.climbed = false;
    } else if (++this.calm >= CALM && this.tier > this.best) {
      this.calm = 0;
      this.tier--;
      this.climbed = true;
    }
  }
}
