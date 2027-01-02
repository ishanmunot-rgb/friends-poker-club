import type { Card } from './cards.ts';
import type { ClosestRules } from './closest.ts';
import type { HandRank } from './evaluator.ts';
import { bestExactlyTwo } from './evaluator.ts';
import { boardIndex, burnsPerStreet, cardsNeeded, dealtBoards, FORMATS, maxPlayers, type DeckMode, type Format, type Structure } from './formats.ts';
import { buildPots, splitEven } from './pots.ts';

export type Street = 'preflop' | 'flop' | 'turn' | 'river' | 'showdown';
export type ActionType = 'fold' | 'check' | 'call' | 'bet' | 'raise' | 'allin';

/** When a player's cards were fixed for the showdown, and what fixed them. */
export interface CardLock {
  at: number;
  by: 'player' | 'timeout' | 'automatic';
}
export interface AllocationEvent {
  seat: number;
  userId: string;
  at: number;
  action: 'arranged' | 'locked';
  by: CardLock['by'];
  cards: Card[];
}

export interface HandPlayer {
  seat: number;
  userId: string;
  name: string;
  startStack: number;
  stack: number;
  /** As dealt. Never changes. */
  hole: Card[];
  /**
   * The player's last valid allocation. Where cards can be swapped it is all of them in order, and each game reads its
   * own places. In Omaha it is the two cards that play, empty until the river betting is over.
   */
  alloc: Card[];
  lock: CardLock | null;
  /** Chips put in on this street. */
  committed: number;
  /** Chips put in over the whole hand. */
  total: number;
  folded: boolean;
  allIn: boolean;
  acted: boolean;
  /** The bet this player was facing when they last acted, for the rule on short all-in raises. */
  actedAt: number;
  lastAction: string | null;
}

export interface LoggedAction {
  street: Street;
  seat: number;
  userId: string;
  type: 'small_blind' | 'big_blind' | 'fold' | 'check' | 'call' | 'bet' | 'raise' | 'returned';
  /** Chips moved by this action. */
  amount: number;
  /** The player's total for the street after the action. */
  to: number;
  allIn: boolean;
  auto?: boolean;
}

export interface Share {
  board: number;
  amount: number;
  winners: { seat: number; amount: number }[];
}
export interface PotResult {
  amount: number;
  eligible: number[];
  shares: Share[];
}
export interface BoardResult {
  amount: number;
  /** Everyone paid on this board, main pot winners first. */
  winners: { seat: number; amount: number }[];
  /** Best hand in the main pot on this board. */
  handName: string | null;
  note: string | null;
  cards: Card[];
}
export interface HandResult {
  type: 'uncontested' | 'showdown';
  pots: PotResult[];
  boards: BoardResult[];
  payouts: Record<number, number>;
  /** Showdown hands, by seat and then by board. */
  hands: Record<number, HandRank[]>;
}

export interface Hand {
  id: string;
  number: number;
  format: Format;
  structure: Structure;
  deckMode: DeckMode;
  rules: ClosestRules;
  sb: number;
  bb: number;
  buttonSeat: number;
  sbSeat: number;
  bbSeat: number;
  deck: Card[];
  deckPos: number;
  burns: Card[];
  boards: Card[][];
  street: Street;
  /** locking: the betting is over and everyone still in confirms their cards before the showdown. */
  status: 'betting' | 'runout' | 'locking' | 'complete';
  players: HandPlayer[];
  currentBet: number;
  minRaise: number;
  betsThisStreet: number;
  toAct: number | null;
  /** Goes up with every decision, so a repeated or late click can never act twice. */
  turnId: number;
  log: LoggedAction[];
  /** Every change and lock of private cards, in order. */
  allocations: AllocationEvent[];
  result: HandResult | null;
}

export interface NewHand {
  id: string;
  number: number;
  format: Format;
  structure: Structure;
  deckMode: DeckMode;
  /** Number rules for the Closest To game. Fixed for the hand once it is dealt. */
  rules?: ClosestRules;
  sb: number;
  bb: number;
  buttonSeat: number;
  players: { seat: number; userId: string; name: string; stack: number }[];
  deck: Card[];
}

export class IllegalAction extends Error {}

export function createHand(o: NewHand): Hand {
  const spec = FORMATS[o.format];
  const n = o.players.length;
  if (n < 2) throw new Error('A hand needs at least two players');
  if (n > maxPlayers(o.format, o.deckMode) || cardsNeeded(o.format, o.deckMode, n) > 52) {
    throw new Error(`One deck cannot serve ${n} players in ${spec.name} with this deck mode`);
  }
  if (o.deck.length !== 52 || new Set(o.deck).size !== 52) throw new Error('The deck must be 52 different cards');
  if (o.players.some((p) => !Number.isSafeInteger(p.stack) || p.stack <= 0)) throw new Error('Every player needs chips');

  const players: HandPlayer[] = [...o.players]
    .sort((a, b) => a.seat - b.seat)
    .map((p) => ({
      seat: p.seat, userId: p.userId, name: p.name, startStack: p.stack, stack: p.stack, hole: [], alloc: [], lock: null,
      committed: 0, total: 0, folded: false, allIn: false, acted: false, actedAt: 0, lastAction: null,
    }));

  const h: Hand = {
    id: o.id, number: o.number, format: o.format, structure: o.structure, deckMode: o.deckMode, rules: o.rules ?? { ten: 'ten' }, sb: o.sb, bb: o.bb,
    buttonSeat: o.buttonSeat, sbSeat: -1, bbSeat: -1, deck: [...o.deck], deckPos: 0, burns: [],
    boards: dealtBoards(o.format).map(() => []), street: 'preflop', status: 'betting', players, currentBet: 0,
    minRaise: o.bb, betsThisStreet: 0, toAct: null, turnId: 0, log: [], allocations: [], result: null,
  };
  if (!players.some((p) => p.seat === o.buttonSeat)) throw new Error('The button must be on a player in the hand');

  // Heads-up, the button posts the small blind.
  const first = n === 2 ? at(h, o.buttonSeat) : after(h, o.buttonSeat);
  const second = after(h, first.seat);
  h.sbSeat = first.seat;
  h.bbSeat = second.seat;

  // Deal one card at a time, starting left of the button.
  const order = clockwiseFrom(h, o.buttonSeat);
  for (let c = 0; c < spec.holeCards; c++) for (const p of order) p.hole.push(draw(h));
  if (spec.arrange === 'swap') for (const p of players) p.alloc = [...p.hole];

  post(h, first, o.sb, 'small_blind');
  post(h, second, o.bb, 'big_blind');
  h.currentBet = o.bb;
  h.minRaise = o.bb;
  h.betsThisStreet = 1;
  moveOn(h, second.seat);
  return h;
}

function draw(h: Hand): Card {
  const c = h.deck[h.deckPos];
  if (c === undefined) throw new Error('The deck ran out'); // Unreachable: cardsNeeded() is checked before dealing.
  h.deckPos++;
  return c;
}

const at = (h: Hand, seat: number): HandPlayer => {
  const p = h.players.find((q) => q.seat === seat);
  if (!p) throw new IllegalAction('You are not in this hand');
  return p;
};

/** Players in order starting with the first one left of `seat`, ending with `seat` itself if it is in the hand. */
function clockwiseFrom(h: Hand, seat: number): HandPlayer[] {
  return [...h.players.filter((p) => p.seat > seat), ...h.players.filter((p) => p.seat <= seat)];
}
const after = (h: Hand, seat: number): HandPlayer => clockwiseFrom(h, seat)[0]!;

function put(p: HandPlayer, amount: number): number {
  const paid = Math.min(amount, p.stack);
  p.stack -= paid;
  p.committed += paid;
  p.total += paid;
  if (p.stack === 0) p.allIn = true;
  return paid;
}

function post(h: Hand, p: HandPlayer, amount: number, type: 'small_blind' | 'big_blind') {
  const paid = put(p, amount);
  p.lastAction = type === 'small_blind' ? 'Small blind' : 'Big blind';
  h.log.push({ street: 'preflop', seat: p.seat, userId: p.userId, type, amount: paid, to: p.committed, allIn: p.allIn });
}

export const live = (h: Hand): HandPlayer[] => h.players.filter((p) => !p.folded);
const canBet = (p: HandPlayer): boolean => !p.folded && !p.allIn;

function needsAction(h: Hand, p: HandPlayer): boolean {
  if (!canBet(p)) return false;
  // With everyone else all-in, the only decision left is whether to match the most any of them put in.
  if (!h.players.some((q) => q !== p && canBet(q))) {
    return p.committed < Math.max(...h.players.filter((q) => q !== p && !q.folded).map((q) => q.committed));
  }
  return p.committed < h.currentBet || !p.acted;
}

export const potTotal = (h: Hand): number => h.players.reduce((s, p) => s + p.total, 0);

export interface Legal {
  check: boolean;
  /** Chips needed to call, capped at the stack. 0 when there is nothing to call. */
  call: number;
  /** Null when the player may not bet or raise. Amounts are the street total to raise TO. */
  raise: { min: number; max: number; isBet: boolean; fixed: boolean } | null;
  /** True when putting every chip in is allowed, as a call or a raise. */
  allIn: boolean;
}

export function legalActions(h: Hand, seat: number): Legal | null {
  if (h.status !== 'betting' || h.toAct !== seat) return null;
  const p = at(h, seat);
  const owed = h.currentBet - p.committed;
  const shove = p.committed + p.stack;
  const call = Math.max(0, Math.min(owed, p.stack));

  let raise: Legal['raise'] = null;
  // A player who already acted may raise again only after a full raise, not after a short all-in.
  const reopened = !p.acted || h.currentBet - p.actedAt >= h.minRaise;
  const someoneCanAnswer = h.players.some((q) => q !== p && canBet(q));
  if (shove > h.currentBet && reopened && someoneCanAnswer) {
    let min = h.currentBet + h.minRaise;
    let max = shove;
    let fixed = false;
    if (h.structure === 'PL') {
      max = h.currentBet + potTotal(h) + owed;
    } else if (h.structure === 'FL') {
      const size = h.street === 'turn' || h.street === 'river' ? h.bb * 2 : h.bb;
      min = max = h.currentBet + size;
      fixed = true;
    }
    if (h.structure !== 'FL' || h.betsThisStreet < 4) {
      max = Math.min(Math.max(max, min), shove);
      min = Math.min(min, max);
      raise = { min, max, isBet: h.currentBet === 0, fixed };
    }
  }
  return { check: owed <= 0, call, raise, allIn: (owed > 0 && p.stack <= owed) || raise?.max === shove };
}

export function applyAction(h: Hand, seat: number, type: ActionType, amount?: number, auto = false): void {
  const legal = legalActions(h, seat);
  if (!legal) throw new IllegalAction('It is not your turn');
  const p = at(h, seat);
  const before = p.committed;

  if (type === 'allin') {
    if (!legal.allIn) throw new IllegalAction('You cannot go all-in here because of the betting limit');
    if (legal.raise && legal.raise.max === p.committed + p.stack) {
      type = 'raise';
      amount = legal.raise.max;
    } else type = 'call';
  }

  let logged: LoggedAction['type'];
  switch (type) {
    case 'fold':
      p.folded = true;
      logged = 'fold';
      p.lastAction = 'Fold';
      break;
    case 'check':
      if (!legal.check) throw new IllegalAction(`You need ${legal.call} to call`);
      logged = 'check';
      p.lastAction = 'Check';
      break;
    case 'call':
      if (legal.call <= 0) throw new IllegalAction('There is nothing to call');
      put(p, legal.call);
      logged = 'call';
      p.lastAction = p.allIn ? 'All-in' : 'Call';
      break;
    case 'bet':
    case 'raise': {
      if (!legal.raise) throw new IllegalAction('You cannot raise here');
      if (amount === undefined || !Number.isSafeInteger(amount)) throw new IllegalAction('Enter a whole number of chips');
      if (amount < legal.raise.min || amount > legal.raise.max) {
        throw new IllegalAction(
          legal.raise.min === legal.raise.max ? `The bet here is ${legal.raise.min}` : `Bet between ${legal.raise.min} and ${legal.raise.max}`,
        );
      }
      const size = amount - h.currentBet;
      put(p, amount - p.committed);
      // A short all-in raises the price but is not a full raise.
      if (size >= h.minRaise) {
        h.minRaise = size;
        h.betsThisStreet++;
      }
      h.currentBet = amount;
      logged = legal.raise.isBet ? 'bet' : 'raise';
      p.lastAction = p.allIn ? 'All-in' : logged === 'bet' ? 'Bet' : 'Raise';
      break;
    }
    default:
      throw new IllegalAction('Unknown action');
  }
  p.acted = true;
  p.actedAt = h.currentBet;
  h.log.push({ street: h.street, seat, userId: p.userId, type: logged, amount: p.committed - before, to: p.committed, allIn: p.allIn, ...(auto ? { auto } : {}) });
  moveOn(h, seat);
}

/** Decide what happens after `seat` has acted: next player, next street, run-out, or the end of the hand. */
function moveOn(h: Hand, seat: number): void {
  h.turnId++;
  h.toAct = null;
  if (live(h).length === 1) {
    returnUncalled(h);
    finishUncontested(h);
    return;
  }
  const next = clockwiseFrom(h, seat).find((p) => needsAction(h, p));
  if (next) {
    h.toAct = next.seat;
    return;
  }
  returnUncalled(h);
  if (h.street === 'river') {
    startLocking(h);
    return;
  }
  if (h.players.filter(canBet).length <= 1) {
    h.status = 'runout';
    return;
  }
  nextStreet(h);
  h.toAct = clockwiseFrom(h, h.buttonSeat).find((p) => needsAction(h, p))!.seat;
}

/** With everyone all-in, deal the next street. The table calls this on a timer so players can watch. */
export function stepRunout(h: Hand): void {
  if (h.status !== 'runout') return;
  if (h.street === 'river') startLocking(h);
  else nextStreet(h);
}

function nextStreet(h: Hand): void {
  h.street = h.street === 'preflop' ? 'flop' : h.street === 'flop' ? 'turn' : 'river';
  const step = h.street === 'flop' ? 0 : h.street === 'turn' ? 1 : 2;
  const burns = burnsPerStreet(h.format, h.deckMode);
  dealtBoards(h.format).forEach((spec, i) => {
    if (i < burns) h.burns.push(draw(h));
    for (let c = 0; c < spec.deal[step]; c++) h.boards[i]!.push(draw(h));
  });
  for (const p of h.players) {
    p.committed = 0;
    p.acted = false;
    p.actedAt = 0;
    if (canBet(p)) p.lastAction = null;
  }
  h.currentBet = 0;
  h.minRaise = h.structure === 'FL' && h.street !== 'flop' ? h.bb * 2 : h.bb;
  h.betsThisStreet = 0;
}

/** Give back the part of a bet that nobody matched. */
function returnUncalled(h: Hand): void {
  const sorted = [...h.players].sort((a, b) => b.total - a.total);
  const [top, second] = sorted;
  if (!top || !second || top.total === second.total || top.folded) return;
  const extra = top.total - second.total;
  top.total -= extra;
  top.committed = Math.max(0, top.committed - extra);
  top.stack += extra;
  top.allIn = false;
  h.log.push({ street: h.street, seat: top.seat, userId: top.userId, type: 'returned', amount: extra, to: top.committed, allIn: false });
}

// ---------------------------------------------------------------------- allocating and locking private cards

const sameCards = (a: Card[], b: Card[]): boolean => a.length === b.length && new Set(a).size === a.length && a.every((c) => b.includes(c));

/** The private cards a player brings to one game. */
export function gameCards(h: Hand, p: HandPlayer, game: number): Card[] {
  const spec = FORMATS[h.format];
  if (spec.arrange === 'none') return p.hole;
  if (spec.arrange === 'pick') return p.alloc.length === 2 ? p.alloc : p.hole;
  return p.alloc.slice(...spec.boards[game]!.hole);
}

/** Why this is not an allowed allocation of the player's own cards, or null when it is. */
export function allocationProblem(h: Hand, p: HandPlayer, cards: Card[]): string | null {
  const spec = FORMATS[h.format];
  if (spec.arrange === 'pick') {
    if (cards.length !== 2 || cards[0] === cards[1]) return 'Choose exactly two of your cards';
    return cards.every((c) => p.hole.includes(c)) ? null : 'You can only use your own cards';
  }
  if (spec.arrange === 'swap') return sameCards(cards, p.hole) ? null : 'Use each of your cards exactly once';
  return sameCards(cards, p.hole) ? null : 'These cards cannot be changed';
}

/** What is used when a player has made no valid choice: the best two in Omaha, otherwise the cards as dealt. */
function defaultAllocation(h: Hand, p: HandPlayer): Card[] {
  if (FORMATS[h.format].arrange !== 'pick') return [...p.hole];
  return bestExactlyTwo(p.hole, h.boards[0]!)!.cards.filter((c) => p.hole.includes(c));
}

const openCards = (h: Hand, seat: number): HandPlayer => {
  const p = at(h, seat);
  if (p.folded) throw new IllegalAction('You have folded this hand');
  if (p.lock || h.status === 'complete') throw new IllegalAction('Your cards are locked for this hand');
  return p;
};

/** Save a player's latest arrangement. Allowed until they lock. */
export function arrangeCards(h: Hand, seat: number, cards: Card[], now: number): void {
  const p = openCards(h, seat);
  const { arrange } = FORMATS[h.format];
  if (arrange === 'none') throw new IllegalAction("Hold'em cards cannot be changed");
  if (arrange === 'pick' && h.status !== 'locking') throw new IllegalAction('You choose your two cards after the river betting');
  const problem = allocationProblem(h, p, cards);
  if (problem) throw new IllegalAction(problem);
  if (p.alloc.length === cards.length && p.alloc.every((c, i) => c === cards[i])) return;
  p.alloc = [...cards];
  const mine = h.allocations.filter((e) => e.seat === seat);
  // Someone who keeps shuffling cards for fun must not grow the record without end.
  if (mine.length >= 100) h.allocations.splice(h.allocations.indexOf(mine[mine.length - 1]!), 1);
  h.allocations.push({ seat, userId: p.userId, at: now, action: 'arranged', by: 'player', cards: [...cards] });
}

/** Fix a player's cards for the showdown. With `cards`, exactly those are locked; without, their last valid allocation. */
export function lockCards(h: Hand, seat: number, cards: Card[] | null, by: CardLock['by'], now: number): void {
  const p = openCards(h, seat);
  if (h.status !== 'locking') throw new IllegalAction('Cards are locked after the river betting');
  if (cards) {
    const problem = allocationProblem(h, p, cards);
    if (problem) throw new IllegalAction(problem);
    p.alloc = [...cards];
  }
  setLock(h, p, by, now);
  if (live(h).every((q) => q.lock)) finishShowdown(h);
}

function setLock(h: Hand, p: HandPlayer, by: CardLock['by'], now: number): void {
  if (allocationProblem(h, p, p.alloc)) p.alloc = defaultAllocation(h, p);
  p.lock = { at: now, by };
  h.allocations.push({ seat: p.seat, userId: p.userId, at: now, action: 'locked', by, cards: [...p.alloc] });
}

/** The betting is over. Hold'em cards lock by themselves; everywhere else each player confirms theirs first. */
function startLocking(h: Hand): void {
  if (FORMATS[h.format].arrange === 'none') {
    for (const p of live(h)) setLock(h, p, 'automatic', Date.now());
    finishShowdown(h);
    return;
  }
  h.status = 'locking';
  for (const p of live(h)) if (allocationProblem(h, p, p.alloc)) p.alloc = defaultAllocation(h, p);
}

/** Fill in what hands saved by an earlier version of the app did not record. */
export function upgradeHand(h: Hand): void {
  h.allocations ??= [];
  for (const p of h.players) {
    p.alloc ??= FORMATS[h.format].arrange === 'swap' ? [...p.hole] : [];
    p.lock ??= null;
  }
}

function finishUncontested(h: Hand): void {
  const winner = live(h)[0]!;
  const amount = potTotal(h);
  winner.stack += amount;
  h.status = 'complete';
  h.result = {
    type: 'uncontested',
    pots: [{ amount, eligible: [winner.seat], shares: [] }],
    boards: [],
    payouts: { [winner.seat]: amount },
    hands: {},
  };
}

function finishShowdown(h: Hand): void {
  const spec = FORMATS[h.format];
  const ranks = new Map<number, HandRank[]>();
  for (const p of live(h)) {
    if (!p.lock || allocationProblem(h, p, p.alloc)) throw new Error('A hand reached the showdown before its cards were locked');
    ranks.set(p.seat, spec.boards.map((b, i) => b.rank(gameCards(h, p, i), h.boards[boardIndex(h.format, i)]!, h.rules)!));
  }
  // Odd chips go to the winner closest to the left of the button.
  const order = clockwiseFrom(h, h.buttonSeat).map((p) => p.seat);
  const payouts: Record<number, number> = {};
  const boards: BoardResult[] = spec.boards.map(() => ({ amount: 0, winners: [], handName: null, note: null, cards: [] }));

  const pots: PotResult[] = buildPots(h.players).map((pot, potIndex) => {
    // Every pot, main or side, is divided between the boards on its own.
    const shares = splitEven(pot.amount, spec.boards.length).map((amount, b): Share => {
      const best = Math.max(...pot.eligible.map((s) => ranks.get(s)![b]!.score));
      const winners = order.filter((s) => pot.eligible.includes(s) && ranks.get(s)![b]!.score === best);
      const parts = splitEven(amount, winners.length);
      const paid = winners.map((seat, i) => ({ seat, amount: parts[i]! }));
      const board = boards[b]!;
      board.amount += amount;
      if (potIndex === 0) {
        const r = ranks.get(winners[0]!)![b]!;
        board.handName = r.name;
        board.note = r.note ?? null;
        board.cards = r.cards;
      }
      for (const w of paid) {
        payouts[w.seat] = (payouts[w.seat] ?? 0) + w.amount;
        const seen = board.winners.find((x) => x.seat === w.seat);
        if (seen) seen.amount += w.amount;
        else board.winners.push({ ...w });
      }
      return { board: b, amount, winners: paid };
    });
    return { ...pot, shares };
  });

  for (const p of h.players) p.stack += payouts[p.seat] ?? 0;
  h.street = 'showdown';
  h.status = 'complete';
  h.toAct = null;
  h.result = {
    type: 'showdown',
    pots,
    boards,
    payouts,
    hands: Object.fromEntries(ranks),
  };
}

/** What a player currently holds on each board, for their own screen only. */
export function currentHands(h: Hand, seat: number): (string | null)[] {
  const p = h.players.find((q) => q.seat === seat);
  if (!p || p.folded) return [];
  return FORMATS[h.format].boards.map((b, i) => b.rank(gameCards(h, p, i), h.boards[boardIndex(h.format, i)]!, h.rules)?.name ?? null);
}
