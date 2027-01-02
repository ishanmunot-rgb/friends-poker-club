import type { Card } from './cards.ts';
import { bestClosest, type ClosestRules } from './closest.ts';
import { bestAny, bestExactlyTwo, type HandRank } from './evaluator.ts';
import { bestTeenPatti } from './teenpatti.ts';

export type Format = 'holdem' | 'omaha' | 'twotwo' | 'worldcup' | 'lines';
/**
 * What a player decides about their own cards before the lock.
 *  none – nothing, both cards always play
 *  pick – which two of their cards play, chosen after the river betting
 *  swap – which cards go to which game, changed freely from the deal until the lock
 */
export type Arrange = 'none' | 'pick' | 'swap';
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
  /** Which places in a player's row of private cards belong to this game. */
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
  arrange: Arrange;
  /** Every game plays on the same community cards. */
  oneBoard?: boolean;
}

const five: BoardSpec['deal'] = [3, 1, 1];

export const FORMATS: Record<Format, FormatSpec> = {
  holdem: {
    key: 'holdem', name: "Texas Hold'em", holeCards: 2, standardBurns: 1, seatCap: 9, arrange: 'none',
    boards: [{ key: 'texas', label: "Texas Hold'em", hole: [0, 2], deal: five, rank: bestAny }],
  },
  omaha: {
    key: 'omaha', name: 'Pot-Limit Omaha', holeCards: 4, standardBurns: 1, seatCap: 9, arrange: 'pick',
    boards: [{ key: 'omaha', label: 'Omaha', hole: [0, 4], deal: five, rank: bestExactlyTwo }],
  },
  twotwo: {
    key: 'twotwo', name: '2-2 Texas', holeCards: 6, standardBurns: 3, seatCap: 9, arrange: 'swap',
    boards: [
      { key: 'omaha1', label: 'Omaha 1', hole: [0, 2], deal: five, rank: bestExactlyTwo },
      { key: 'omaha2', label: 'Omaha 2', hole: [2, 4], deal: five, rank: bestExactlyTwo },
      { key: 'texas', label: 'Texas', hole: [4, 6], deal: five, rank: bestExactlyTwo },
    ],
  },
  worldcup: {
    key: 'worldcup', name: 'World Cup', holeCards: 7, standardBurns: 1, seatCap: 9, arrange: 'swap',
    boards: [
      { key: 'omaha', label: 'Omaha', hole: [0, 2], deal: five, rank: bestExactlyTwo },
      { key: 'closest', label: 'Closest To', hole: [2, 4], deal: [0, 1, 0], rank: bestClosest },
      { key: 'teenpatti', label: 'Teen Patti', hole: [4, 7], deal: [0, 0, 2], rank: bestTeenPatti },
    ],
  },
  lines: {
    key: 'lines', name: '3 Poker Lines', holeCards: 6, standardBurns: 1, seatCap: 9, arrange: 'swap', oneBoard: true,
    boards: [
      { key: 'line1', label: 'Line 1', hole: [0, 2], deal: five, rank: bestExactlyTwo },
      { key: 'line2', label: 'Line 2', hole: [2, 4], deal: five, rank: bestExactlyTwo },
      { key: 'line3', label: 'Line 3', hole: [4, 6], deal: five, rank: bestExactlyTwo },
    ],
  },
};

export function burnsPerStreet(format: Format, mode: DeckMode): number {
  return mode === 'no-burn' ? 0 : mode === 'single-burn' ? 1 : FORMATS[format].standardBurns;
}

/** The boards that are really dealt: one for 3 Poker Lines, one for each game everywhere else. */
export const dealtBoards = (format: Format): BoardSpec[] => (FORMATS[format].oneBoard ? FORMATS[format].boards.slice(0, 1) : FORMATS[format].boards);
/** Which dealt board a game is played on. */
export const boardIndex = (format: Format, game: number): number => (FORMATS[format].oneBoard ? 0 : game);

export const sharedCards = (format: Format): number =>
  dealtBoards(format).reduce((n, b) => n + b.deal[0] + b.deal[1] + b.deal[2], 0);

export function cardsNeeded(format: Format, mode: DeckMode, players: number): number {
  return players * FORMATS[format].holeCards + sharedCards(format) + burnsPerStreet(format, mode) * 3;
}

/** The most players one deck can serve. Standard burns: 4 in 2-2 Texas, 5 in World Cup and 7 in 3 Poker Lines. */
export function maxPlayers(format: Format, mode: DeckMode): number {
  let n = FORMATS[format].seatCap;
  while (cardsNeeded(format, mode, n) > 52) n--;
  return n;
}
