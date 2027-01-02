import type { Card } from './cards.ts';
import type { ClosestRules } from './closest.ts';
import type { HandRank } from './evaluator.ts';
import { bestExactlyTwo } from './evaluator.ts';
import { burnsPerStreet, cardsNeeded, FORMATS, maxPlayers, type DeckMode, type Format, type Structure } from './formats.ts';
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

/** A Share's board when the pot was won on points over several boards, not on one of them. */
export const ON_POINTS = -1;
export interface Share {
  board: number;
  amount: number;
  winners: { seat: number; amount: number }[];
}
export interface PotResult {
  amount: number;
  eligible: number[];
  shares: Share[];
  /** In games with several boards: what each player scored for this pot. Winning a board is 1 point, and a tie shares it. */
  points?: { seat: number; points: number }[];
}
export interface BoardResult {
  /** Chips paid on this board. Always 0 where pots are won on points. */
  amount: number;
  /** Who won this board, for the main pot first. */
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
  /** Showdown hands, by seat and then by board. Null for a board the player did not play. */
  hands: Record<number, (HandRank | null)[]>;
}
/** 2-2 Texas after the lock: both Omaha boards are decided, and these players go on to the third board. */
export interface ThirdRound {
  players: number[];
  boards: BoardResult[];
  hands: Record<number, (HandRank | null)[]>;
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
  /** third: a deciding board is being dealt, with no betting and nothing left to choose. */
  status: 'betting' | 'runout' | 'locking' | 'third' | 'complete';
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
  third: ThirdRound | null;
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
    id: o.id, number: o.number, format: o.format, structure: o.structure, deckMode: o.deckMode, rules: o.rules ?? { ten: 'zero' }, sb: o.sb, bb: o.bb,
    buttonSeat: o.buttonSeat, sbSeat: -1, bbSeat: -1, deck: [...o.deck], deckPos: 0, burns: [],
    boards: spec.boards.map(() => []), street: 'preflop', status: 'betting', players, currentBet: 0,
    minRaise: o.bb, betsThisStreet: 0, toAct: null, turnId: 0, log: [], allocations: [], third: null, result: null,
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
  FORMATS[h.format].boards.forEach((spec, i) => {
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
  if (p.lock || h.status === 'third' || h.status === 'complete') throw new IllegalAction('Your cards are locked for this hand');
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
  if (live(h).every((q) => q.lock)) showdown(h);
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
    showdown(h);
    return;
  }
  h.status = 'locking';
  for (const p of live(h)) if (allocationProblem(h, p, p.alloc)) p.alloc = defaultAllocation(h, p);
}

/**
 * True for an unfinished hand that was dealt under earlier rules: 2-2 Texas with all three boards at once, or
 * 3 Poker Lines on a single board. It cannot be finished fairly under today's rules.
 */
export function dealtUnderOldRules(h: Hand): boolean {
  if (h.status === 'complete') return false;
  return (h.format === 'twotwo' && h.third === undefined) || (h.format === 'lines' && h.boards.length !== FORMATS.lines.boards.length);
}

/** Fill in what hands saved by an earlier version of the app did not record. */
export function upgradeHand(h: Hand): void {
  h.allocations ??= [];
  h.third ??= null;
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

/** Every player's hand on every board that has been dealt in full. */
function rankAll(h: Hand): Map<number, (HandRank | null)[]> {
  const ranks = new Map<number, (HandRank | null)[]>();
  for (const p of live(h)) {
    if (!p.lock || allocationProblem(h, p, p.alloc)) throw new Error('A hand reached the showdown before its cards were locked');
    ranks.set(p.seat, FORMATS[h.format].boards.map((b, i) => b.rank(gameCards(h, p, i), h.boards[i]!, h.rules)));
  }
  return ranks;
}
type Ranks = ReturnType<typeof rankAll>;

/** Seats in the order odd chips are given out: the winner closest to the left of the button first. */
const oddChipOrder = (h: Hand): number[] => clockwiseFrom(h, h.buttonSeat).map((p) => p.seat);

/** The best hand on a board among `seats`. More than one seat means an exact tie. */
function winnersOn(h: Hand, ranks: Ranks, seats: number[], board: number): number[] {
  const best = Math.max(...seats.map((s) => ranks.get(s)![board]!.score));
  return oddChipOrder(h).filter((s) => seats.includes(s) && ranks.get(s)![board]!.score === best);
}
const split = (amount: number, winners: number[]): { seat: number; amount: number }[] =>
  splitEven(amount, winners.length).map((part, i) => ({ seat: winners[i]!, amount: part }));
const noResult = (): BoardResult => ({ amount: 0, winners: [], handName: null, note: null, cards: [] });
function named(r: HandRank): Pick<BoardResult, 'handName' | 'note' | 'cards'> {
  return { handName: r.name, note: r.note ?? null, cards: r.cards };
}

/** One point, in parts that divide evenly between any number of tied players, so equal scores compare as equal. */
const POINT = 2520;
/**
 * Add up points for one pot, among the players in that pot only. Each board gives 1 point to its winner, or an equal
 * part to each player who ties for it. Returns the scores and everyone on the highest one.
 */
function score(h: Hand, ranks: Ranks, seats: number[], boards: number[], start?: Map<number, number>): { total: Map<number, number>; top: number[] } {
  const total = new Map(start ?? seats.map((s) => [s, 0]));
  for (const b of boards) {
    const winners = winnersOn(h, ranks, seats, b);
    for (const s of winners) total.set(s, total.get(s)! + POINT / winners.length);
  }
  const best = Math.max(...total.values());
  return { total, top: oddChipOrder(h).filter((s) => total.get(s) === best) };
}
/** The boards dealt during the betting: all of them, except the deciding board in 2-2 Texas. */
const mainBoards = (h: Hand): number[] => FORMATS[h.format].boards.map((_, i) => i).filter((i) => i !== FORMATS[h.format].decider);

/** Everyone has locked. Either pay out, or go to a deciding board first when players are level on points. */
function showdown(h: Hand): void {
  const ranks = rankAll(h);
  const pots = buildPots(h.players);
  if (FORMATS[h.format].decider !== undefined) {
    const level = pots.map((p) => score(h, ranks, p.eligible, mainBoards(h)).top).filter((top) => top.length > 1);
    if (level.length) {
      h.status = 'third';
      h.third = {
        players: oddChipOrder(h).filter((s) => level.some((top) => top.includes(s))),
        boards: mainBoards(h).map((b) => boardResult(h, ranks, pots[0]!.eligible, b)),
        hands: Object.fromEntries(ranks),
      };
      return;
    }
  }
  finish(h, ...payPots(h, ranks));
}

/** Deal the next street of the deciding board, and pay out once it is complete. */
export function stepThird(h: Hand): void {
  if (h.status !== 'third') return;
  const board = h.boards[FORMATS[h.format].decider!]!;
  if (board.length === 5) {
    finish(h, ...payPots(h, rankAll(h)));
    return;
  }
  if (h.deckMode !== 'no-burn') h.burns.push(draw(h));
  for (let n = board.length === 0 ? 3 : 1; n > 0; n--) board.push(draw(h));
}

/** Who won a board and with what. It pays nothing by itself. */
function boardResult(h: Hand, ranks: Ranks, seats: number[], board: number): BoardResult {
  const winners = winnersOn(h, ranks, seats, board);
  return { ...noResult(), winners: winners.map((seat) => ({ seat, amount: 0 })), ...named(ranks.get(winners[0]!)![board]!) };
}

/**
 * Settle every pot, main and side, in the same way: the player with the most points takes all of it, and players level
 * on points split it. With a single board that is simply the best hand.
 */
function payPots(h: Hand, ranks: Ranks): [PotResult[], BoardResult[]] {
  const { decider, boards: games } = FORMATS[h.format];
  const built = buildPots(h.players);
  const boards = games.map((_, b) => (b === decider ? noResult() : boardResult(h, ranks, built[0]!.eligible, b)));
  const pots = built.map((pot): PotResult => {
    let { total, top } = score(h, ranks, pot.eligible, mainBoards(h));
    if (decider !== undefined && top.length > 1) {
      // Only the players level at the top play the deciding board, for one more point.
      if (!boards[decider]!.handName) boards[decider] = boardResult(h, ranks, top, decider);
      ({ total, top } = score(h, ranks, top, [decider], total));
    }
    const winners = split(pot.amount, top);
    if (games.length === 1) {
      const board = boards[0]!;
      board.amount += pot.amount;
      for (const w of winners) {
        const seen = board.winners.find((x) => x.seat === w.seat);
        if (seen) seen.amount += w.amount;
        else board.winners.push({ ...w });
      }
      return { ...pot, shares: [{ board: 0, amount: pot.amount, winners }] };
    }
    return { ...pot, shares: [{ board: ON_POINTS, amount: pot.amount, winners }], points: pot.eligible.map((seat) => ({ seat, points: total.get(seat)! / POINT })) };
  });
  return [pots, boards];
}

function finish(h: Hand, pots: PotResult[], boards: BoardResult[]): void {
  const payouts: Record<number, number> = {};
  for (const p of pots) for (const s of p.shares) for (const w of s.winners) payouts[w.seat] = (payouts[w.seat] ?? 0) + w.amount;
  for (const p of h.players) p.stack += payouts[p.seat] ?? 0;
  h.street = 'showdown';
  h.status = 'complete';
  h.toAct = null;
  h.result = { type: 'showdown', pots, boards, payouts, hands: Object.fromEntries(rankedHands(h)) };
}
/** Everyone's final hands, leaving out the third board for players who did not get there. */
function rankedHands(h: Hand): Ranks {
  const ranks = rankAll(h);
  const { decider } = FORMATS[h.format];
  if (decider !== undefined) for (const [seat, r] of ranks) if (!h.third?.players.includes(seat)) r[decider] = null;
  return ranks;
}

/** What a player currently holds on each board, for their own screen only. */
export function currentHands(h: Hand, seat: number): (string | null)[] {
  const p = h.players.find((q) => q.seat === seat);
  if (!p || p.folded) return [];
  const { boards, decider } = FORMATS[h.format];
  const out = h.third !== null && !h.third.players.includes(seat); // not playing the third round
  return boards.map((b, i) => (i === decider && out ? null : b.rank(gameCards(h, p, i), h.boards[i]!, h.rules)?.name ?? null));
}
