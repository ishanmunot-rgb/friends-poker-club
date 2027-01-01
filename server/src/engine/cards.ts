import { randomInt } from 'node:crypto';

/** A card is an integer 0..51. rank = card >> 2 (0 = deuce … 12 = ace), suit = card & 3. */
export type Card = number;

export const RANKS = '23456789TJQKA';
export const SUITS = 'cdhs';

export const rankOf = (c: Card): number => c >> 2;
export const suitOf = (c: Card): number => c & 3;
export const cardStr = (c: Card): string => RANKS[c >> 2]! + SUITS[c & 3]!;

export function parseCard(s: string): Card {
  const r = RANKS.indexOf(s[0]!.toUpperCase());
  const u = SUITS.indexOf(s[1]!.toLowerCase());
  if (s.length !== 2 || r < 0 || u < 0) throw new Error(`Not a card: ${s}`);
  return r * 4 + u;
}

export const parseCards = (s: string): Card[] => s.trim().split(/\s+/).filter(Boolean).map(parseCard);

/** One 52-card deck shuffled with Fisher–Yates, every swap drawn from the operating system's CSPRNG. */
export function shuffledDeck(): Card[] {
  const deck = Array.from({ length: 52 }, (_, i) => i);
  for (let i = deck.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [deck[i], deck[j]] = [deck[j]!, deck[i]!];
  }
  return deck;
}
