import timing from './interaction.json';

/** Count two real reversals on the dominant axis. A fly-by, a jittering
 * cursor or several visits to the pet don't add up to a stroke. */
export class Strokes {
  private origin?: { x: number; y: number; at: number };
  private horizontal = false;
  private direction = 0;
  private turns = 0;
  private readyAt = 0;

  reset() { this.origin = undefined; }

  move(x: number, y: number, size: number, now: number): boolean {
    if (now < this.readyAt) return false;
    const p = this.origin;
    if (!p || now - p.at > timing.strokeGapMs) {
      this.origin = { x, y, at: now };
      this.direction = this.turns = 0;
      return false;
    }
    const distance = Math.max(9, Math.min(32, size / 8));
    if (!this.direction) this.horizontal = Math.abs(x - p.x) >= Math.abs(y - p.y);
    const delta = this.horizontal ? x - p.x : y - p.y;
    if ((!this.direction || delta * this.direction <= 0) && Math.abs(delta) < distance) return false;
    if (delta * this.direction < 0) this.turns++;
    this.direction = Math.sign(delta);
    p.x = x; p.y = y; p.at = now;
    if (this.turns < 2) return false;
    this.reset();
    this.readyAt = now + timing.repeatMs;
    return true;
  }
}
