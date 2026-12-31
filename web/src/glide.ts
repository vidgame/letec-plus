// Vehicles slide from where they were to where they are now, instead of jumping at each new position. No map here (tests).
export type Point = [number, number];
interface Move { from: Point; to: Point; start: number; ms: number }

/** Farther than this (some 1.5 km), it is not a drive but a correction: the vehicle goes there at once. */
const FAR = 0.015;

export class Glide {
  private moves = new Map<string, Move>();

  /** Where each vehicle has to go, and how long until its next position is due. Already on the way there, it carries on. */
  to(places: Iterable<[id: string, to: Point, ms: number]>, now: number) {
    const moves = new Map<string, Move>();
    for (const [id, to, ms] of places) {
      const move = this.moves.get(id), from = move && this.of(move, now);
      if (move && move.to[0] === to[0] && move.to[1] === to[1]) moves.set(id, move);
      else moves.set(id, { from: from && Math.abs(from[0] - to[0]) < FAR && Math.abs(from[1] - to[1]) < FAR ? from : to, to, start: now, ms });
    }
    this.moves = moves;
  }

  at(id: string, now: number): Point | undefined {
    const move = this.moves.get(id);
    return move && this.of(move, now);
  }

  /** Those still on their way, or that got there since `before`: where to draw them. */
  moving(before: number, now: number): [string, Point][] {
    return [...this.moves].filter(([, m]) => m.from !== m.to && before < m.start + m.ms).map(([id, m]) => [id, this.of(m, now)]);
  }

  private of({ from, to, start, ms }: Move, now: number): Point {
    const f = Math.min(1, Math.max(0, (now - start) / ms));
    return f === 1 ? to : [from[0] + f * (to[0] - from[0]), from[1] + f * (to[1] - from[1])];
  }
}
