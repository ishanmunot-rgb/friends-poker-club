import { z } from 'zod';
import { burnsPerStreet, cardsNeeded, FORMATS, maxPlayers } from './engine/formats.ts';

const chips = z.number().int('Use whole numbers').min(1).max(10_000_000);

const shape = z.object({
  format: z.enum(['holdem', 'omaha', 'twotwo', 'worldcup', 'lines']),
  structure: z.enum(['NL', 'PL', 'FL']),
  deckMode: z.enum(['standard', 'single-burn', 'no-burn']),
  smallBlind: chips,
  bigBlind: chips,
  startingStack: chips,
  minBuyIn: chips,
  maxBuyIn: chips,
  /** How many rebuys each player gets per session. Null for no limit. */
  rebuyLimit: z.number().int().min(0).max(100).nullable(),
  allowAddOns: z.boolean(),
  /** When true, an admin approves every buy-in before chips are issued. */
  approveBuyIns: z.boolean(),
  maxPlayers: z.number().int().min(2).max(9),
  turnSeconds: z.number().int().min(10).max(180),
  /** How long players get to review and lock their cards after the river betting. */
  lockSeconds: z.number().int().min(10).max(180).default(30),
  /** Planned length of a session. 0 for no limit. */
  sessionMinutes: z.number().int().min(0).max(24 * 60),
  autoDeal: z.boolean(),
  dealerRotation: z.enum(['clockwise', 'random', 'fixed']),
  /** How amounts are labelled. The app never handles money either way. */
  unit: z.enum(['chips', 'inr']),
});

export const configSchema = shape.superRefine((c, ctx) => {
  const fail = (path: keyof typeof shape.shape, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
  if (c.smallBlind > c.bigBlind) fail('smallBlind', 'The small blind cannot be bigger than the big blind');
  if (c.minBuyIn < c.bigBlind * 2) fail('minBuyIn', 'The minimum buy-in must be at least two big blinds');
  if (c.maxBuyIn < c.minBuyIn) fail('maxBuyIn', 'The maximum buy-in cannot be below the minimum');
  if (c.startingStack < c.minBuyIn || c.startingStack > c.maxBuyIn) fail('startingStack', 'The starting stack must be between the minimum and maximum buy-in');
  if (c.format === 'omaha' && c.structure !== 'PL') fail('structure', 'Omaha is played pot-limit');
  const cap = maxPlayers(c.format, c.deckMode);
  if (c.maxPlayers > cap) {
    fail('maxPlayers', `${FORMATS[c.format].name} seats up to ${cap} here: ${c.maxPlayers} players would need ${cardsNeeded(c.format, c.deckMode, c.maxPlayers)} cards from a 52-card deck`);
  }
});

export type RoomConfig = z.infer<typeof shape>;

export const defaultConfig: RoomConfig = {
  format: 'holdem', structure: 'NL', deckMode: 'standard', smallBlind: 10, bigBlind: 20, startingStack: 2000, minBuyIn: 1000, maxBuyIn: 5000,
  rebuyLimit: null, allowAddOns: true, approveBuyIns: true, maxPlayers: 6, turnSeconds: 30, lockSeconds: 30, sessionMinutes: 0, autoDeal: true,
  dealerRotation: 'clockwise', unit: 'chips',
};

/**
 * Rooms saved before a setting existed get its default, and a game whose seat limit has dropped gets the new limit.
 * What a ten is worth in Closest To used to be a setting. It is now always 0, so a saved choice is left out.
 */
export function fullConfig({ tenRule: _, ...saved }: Partial<RoomConfig> & { tenRule?: string }): RoomConfig {
  const c = { ...defaultConfig, ...saved };
  return { ...c, maxPlayers: Math.min(c.maxPlayers, maxPlayers(c.format, c.deckMode)) };
}

export const deckInfo = (c: RoomConfig) => ({
  burnsPerStreet: burnsPerStreet(c.format, c.deckMode),
  maxPlayers: maxPlayers(c.format, c.deckMode),
});
