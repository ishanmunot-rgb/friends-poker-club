import type { Card } from './cards.ts';
import { bestClosest, type ClosestRules } from './closest.ts';
import { bestAny, bestExactlyTwo, type HandRank } from './evaluator.ts';
import { bestTeenPatti } from './teenpatti.ts';

export type Format = 'holdem' | 'omaha' | 'twotwo' | 'worldcup';
export type Structure = 'NL' | 'PL' | 'FL';
/**
 * How many cards are burned, which decides how many players one 52-card deck can serve.
 *  standard    – the normal burn for the format: one per street, or one per board per street in 2-2 Texas (9 cards)
 *  single-burn – one burn per street
 *  no-burn     – no burn cards
 */
export type DeckMode = 'standard' | 'single-burn' | 'no-burn';

export interface BoardSpec {
  key: string;
  label: string;
  /** Which of a player's private cards play here. Fixed by the deal; players cannot move cards between games. */
  hole: [from: number, to: number];
  /** Shared cards turned over on the flop, turn and river. */
  deal: [flop: number, turn: number, river: number];
  rank: (hole: Card[], board: Card[], rules: ClosestRules) => HandRank | null;
}

export interface FormatSpec {
  key: Format;
  name: string;
  holeCards: number;
  boards: BoardSpec[];
  standardBurns: number;
  seatCap: number;
}

const five: BoardSpec['deal'] = [3, 1, 1];

export const FORMATS: Record<Format, FormatSpec> = {
  holdem: {
    key: 'holdem', name: "Texas Hold'em", holeCards: 2, standardBurns: 1, seatCap: 9,
    boards: [{ key: 'texas', label: "Texas Hold'em", hole: [0, 2], deal: five, rank: bestAny }],
  },
  omaha: {
    key: 'omaha', name: 'Pot-Limit Omaha', holeCards: 4, standardBurns: 1, seatCap: 9,
    boards: [{ key: 'omaha', label: 'Omaha', hole: [0, 4], deal: five, rank: bestExactlyTwo }],
  },
  twotwo: {
    key: 'twotwo', name: '2-2 Texas', holeCards: 6, standardBurns: 3, seatCap: 9,
    boards: [
      { key: 'omaha1', label: 'Omaha 1', hole: [0, 2], deal: five, rank: bestExactlyTwo },
      { key: 'omaha2', label: 'Omaha 2', hole: [2, 4], deal: five, rank: bestExactlyTwo },
      { key: 'texas', label: 'Texas', hole: [4, 6], deal: five, rank: bestExactlyTwo },
    ],
  },
  worldcup: {
    key: 'worldcup', name: 'World Cup', holeCards: 7, standardBurns: 1, seatCap: 9,
    boards: [
      { key: 'omaha', label: 'Omaha', hole: [0, 2], deal: five, rank: bestExactlyTwo },
      { key: 'closest', label: 'Closest To', hole: [2, 4], deal: [0, 1, 0], rank: bestClosest },
      { key: 'teenpatti', label: 'Teen Patti', hole: [4, 7], deal: [0, 0, 2], rank: bestTeenPatti },
    ],
  },
};

export function burnsPerStreet(format: Format, mode: DeckMode): number {
  return mode === 'no-burn' ? 0 : mode === 'single-burn' ? 1 : FORMATS[format].standardBurns;
}

export const sharedCards = (format: Format): number =>
  FORMATS[format].boards.reduce((n, b) => n + b.deal[0] + b.deal[1] + b.deal[2], 0);

export function cardsNeeded(format: Format, mode: DeckMode, players: number): number {
  return players * FORMATS[format].holeCards + sharedCards(format) + burnsPerStreet(format, mode) * 3;
}

/** The most players one deck can serve. Standard burns: 4 in 2-2 Texas and 5 in World Cup. No burns: 6 in both. */
export function maxPlayers(format: Format, mode: DeckMode): number {
  let n = FORMATS[format].seatCap;
  while (cardsNeeded(format, mode, n) > 52) n--;
  return n;
}
