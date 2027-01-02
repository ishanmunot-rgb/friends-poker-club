import { rankOf, type Card } from './cards.ts';
import type { HandRank } from './evaluator.ts';

/** A ten counts as the digit 0. Hands dealt while it still counted as 10 carry 'ten' and are finished that way. */
export type TenRule = 'ten' | 'zero';
export interface ClosestRules {
  ten: TenRule;
}

/** Ace 1, two to ten face value, jack, queen and king 0. */
export function closestValue(c: Card, ten: TenRule): number {
  const r = rankOf(c);
  if (r === 12) return 1;
  if (r > 8) return 0;
  return r === 8 && ten === 'zero' ? 0 : r + 2;
}

/** The target card's value in all three places: a seven is 777. */
export const targetNumber = (target: Card, ten: TenRule): number => closestValue(target, ten) * 111;
export const showNumber = (n: number): string => String(n).padStart(3, '0');

/** The target card takes the first digit. The two private cards fill the other two, in whichever order lands closer. */
export function bestClosest(hole: Card[], board: Card[], rules: ClosestRules): HandRank | null {
  const target = board[0];
  if (target === undefined) return null;
  const goal = targetNumber(target, rules.ten);
  const [t, a, b] = [target, hole[0]!, hole[1]!].map((c) => closestValue(c, rules.ten)) as [number, number, number];
  const ab = t * 100 + a * 10 + b;
  const ba = t * 100 + b * 10 + a;
  const swap = Math.abs(ba - goal) < Math.abs(ab - goal);
  const number = swap ? ba : ab;
  const diff = Math.abs(number - goal);
  return {
    score: -diff, // higher is better everywhere in the engine, so the smallest difference gets the highest score
    name: diff === 0 ? `${showNumber(number)}, exact` : `${showNumber(number)}, off by ${diff}`,
    cards: swap ? [hole[1]!, hole[0]!] : [hole[0]!, hole[1]!],
  };
}
