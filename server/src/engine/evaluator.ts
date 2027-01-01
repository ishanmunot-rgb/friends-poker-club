import type { Card } from './cards.ts';

export interface HandRank {
  /** Higher is better. Equal scores are exact ties. */
  score: number;
  name: string;
  /** The cards that make the hand. */
  cards: Card[];
  /** Extra explanation, such as what a wild card plays as. */
  note?: string;
}

const ONE = ['Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Jack', 'Queen', 'King', 'Ace'];
const MANY = ['Twos', 'Threes', 'Fours', 'Fives', 'Sixes', 'Sevens', 'Eights', 'Nines', 'Tens', 'Jacks', 'Queens', 'Kings', 'Aces'];

/**
 * Score five cards as category (4 bits) followed by five tiebreak ranks (4 bits each).
 * Categories: 8 straight flush, 7 quads, 6 full house, 5 flush, 4 straight, 3 trips, 2 two pair, 1 pair, 0 high card.
 */
export function score5(a: Card, b: Card, c: Card, d: Card, e: Card): number {
  const r = [a >> 2, b >> 2, c >> 2, d >> 2, e >> 2];
  r.sort((x, y) => y - x);
  const flush = (a & 3) === (b & 3) && (a & 3) === (c & 3) && (a & 3) === (d & 3) && (a & 3) === (e & 3);

  const distinct = r[0] !== r[1] && r[1] !== r[2] && r[2] !== r[3] && r[3] !== r[4];
  if (distinct) {
    let high = -1;
    if (r[0]! - r[4]! === 4) high = r[0]!;
    else if (r[0] === 12 && r[1] === 3) high = 3; // A-5-4-3-2, the five plays high
    if (high >= 0) return pack(flush ? 8 : 4, high, 0, 0, 0, 0);
    return pack(flush ? 5 : 0, r[0]!, r[1]!, r[2]!, r[3]!, r[4]!);
  }

  // Group equal ranks: biggest group first, then highest rank.
  const groups: [rank: number, count: number][] = [];
  for (const x of r) {
    const g = groups.find((q) => q[0] === x);
    if (g) g[1]++;
    else groups.push([x, 1]);
  }
  groups.sort((x, y) => y[1] - x[1] || y[0] - x[0]);
  const k = groups.map((g) => g[0]);
  const shape = groups.map((g) => g[1]).join('');
  const cat = shape === '41' ? 7 : shape === '32' ? 6 : shape === '311' ? 3 : shape === '221' ? 2 : 1;
  return pack(cat, k[0]!, k[1]!, k[2] ?? 0, k[3] ?? 0, 0);
}

function pack(cat: number, a: number, b: number, c: number, d: number, e: number): number {
  return (cat << 20) | (a << 16) | (b << 12) | (c << 8) | (d << 4) | e;
}

export function describe(score: number): string {
  const cat = score >> 20;
  const a = (score >> 16) & 15;
  const b = (score >> 12) & 15;
  switch (cat) {
    case 8: return a === 12 ? 'Royal flush' : `Straight flush, ${ONE[a]} high`;
    case 7: return `Four ${MANY[a]}`;
    case 6: return `Full house, ${MANY[a]} over ${MANY[b]}`;
    case 5: return `Flush, ${ONE[a]} high`;
    case 4: return `Straight, ${ONE[a]} high`;
    case 3: return `Three ${MANY[a]}`;
    case 2: return `Two pair, ${MANY[a]} and ${MANY[b]}`;
    case 1: return `Pair of ${MANY[a]}`;
    default: return `${ONE[a]} high`;
  }
}

function* combos(n: number, k: number): Generator<number[]> {
  const idx = Array.from({ length: k }, (_, i) => i);
  if (k > n) return;
  while (true) {
    yield idx;
    let i = k - 1;
    while (i >= 0 && idx[i] === n - k + i) i--;
    if (i < 0) return;
    idx[i]!++;
    for (let j = i + 1; j < k; j++) idx[j] = idx[j - 1]! + 1;
  }
}

/** Texas Hold'em: the best five of any hole and board cards. */
export function bestAny(hole: Card[], board: Card[]): HandRank | null {
  const all = [...hole, ...board];
  if (all.length < 5) return null;
  let best = -1;
  let cards: Card[] = [];
  for (const [a, b, c, d, e] of combos(all.length, 5)) {
    const five = [all[a!]!, all[b!]!, all[c!]!, all[d!]!, all[e!]!] as const;
    const s = score5(...five);
    if (s > best) {
      best = s;
      cards = [...five];
    }
  }
  return { score: best, name: describe(best), cards };
}

/** Omaha rule: exactly two hole cards with exactly three board cards. Also used by all three 2-2 Texas games. */
export function bestExactlyTwo(hole: Card[], board: Card[]): HandRank | null {
  if (hole.length < 2 || board.length < 3) return null;
  let best = -1;
  let cards: Card[] = [];
  for (const [h1, h2] of combos(hole.length, 2)) {
    for (const [b1, b2, b3] of combos(board.length, 3)) {
      const five = [hole[h1!]!, hole[h2!]!, board[b1!]!, board[b2!]!, board[b3!]!] as const;
      const s = score5(...five);
      if (s > best) {
        best = s;
        cards = [...five];
      }
    }
  }
  return { score: best, name: describe(best), cards };
}
