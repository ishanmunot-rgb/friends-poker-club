import { cardStr, rankOf, suitOf, type Card } from './cards.ts';
import type { HandRank } from './evaluator.ts';

const ONE = ['Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Jack', 'Queen', 'King', 'Ace'];
const MANY = ['Twos', 'Threes', 'Fours', 'Fives', 'Sixes', 'Sevens', 'Eights', 'Nines', 'Tens', 'Jacks', 'Queens', 'Kings', 'Aces'];

/**
 * Three-card score. Categories: 5 trail, 4 pure sequence, 3 sequence, 2 colour, 1 pair, 0 high card.
 * Sequences rank A-K-Q first, then A-2-3, then K-Q-J down to 4-3-2. Suits never break a tie.
 */
export function score3(a: Card, b: Card, c: Card): number {
  const r = [rankOf(a), rankOf(b), rankOf(c)].sort((x, y) => y - x) as [number, number, number];
  const flush = suitOf(a) === suitOf(b) && suitOf(b) === suitOf(c);
  if (r[0] === r[2]) return pack(5, r[0]);
  const run = r[0] === 12 && r[1] === 11 && r[2] === 10 ? 14 // A-K-Q
    : r[0] === 12 && r[1] === 1 && r[2] === 0 ? 13 // A-2-3
    : r[0] - r[1] === 1 && r[1] - r[2] === 1 ? r[0] : -1;
  if (run >= 0) return pack(flush ? 4 : 3, run);
  if (flush) return pack(2, ...r);
  if (r[0] === r[1]) return pack(1, r[0], r[2]);
  if (r[1] === r[2]) return pack(1, r[1], r[0]);
  return pack(0, ...r);
}
const pack = (cat: number, a: number, b = 0, c = 0) => (cat << 12) | (a << 8) | (b << 4) | c;

export function describe3(score: number): string {
  const [cat, a, b] = [score >> 12, (score >> 8) & 15, (score >> 4) & 15];
  const run = a === 14 ? 'A-K-Q' : a === 13 ? 'A-2-3' : `${ONE[a]} high`;
  switch (cat) {
    case 5: return `Trail of ${MANY[a]}`;
    case 4: return `Pure sequence, ${run}`;
    case 3: return `Sequence, ${run}`;
    case 2: return `Color, ${ONE[a]} high`;
    case 1: return `Pair of ${MANY[a]}, ${ONE[b]} kicker`;
    default: return `${ONE[a]} high`;
  }
}

/**
 * Best Teen Patti hand from a player's own three cards. Every card whose rank matches a joker is wild and plays as
 * whichever card helps most. The jokers only name the wild ranks and are never part of the hand.
 */
export function bestTeenPatti(hole: Card[], jokers: Card[]): HandRank {
  const wildRanks = new Set(jokers.map(rankOf));
  const wild = hole.filter((c) => wildRanks.has(rankOf(c)));
  const fixed = hole.filter((c) => !wildRanks.has(rankOf(c)));
  let best = -1;
  let plays: Card[] = [];
  // A substituted card can be anything except a card already in the same hand.
  const fill = (cards: Card[], from: number) => {
    if (cards.length === 3) {
      const s = score3(cards[0]!, cards[1]!, cards[2]!);
      if (s > best) [best, plays] = [s, cards];
      return;
    }
    for (let c = from; c < 52; c++) if (!fixed.includes(c)) fill([...cards, c], c + 1);
  };
  if (wild.length === 3) [best, plays] = [score3(48, 49, 50), [48, 49, 50]];
  else fill(fixed, 0);

  // Say what each wild card stands for, unless it simply plays as itself.
  const subs = plays.slice(fixed.length);
  const idle = subs.filter((c) => !wild.includes(c));
  const notes = wild.filter((c) => !subs.includes(c)).map((c, i) => `${cardStr(c)} plays as ${cardStr(idle[i]!)}`);
  return { score: best, name: describe3(best), cards: [...hole], ...(notes.length ? { note: notes.join(', ') } : {}) };
}
