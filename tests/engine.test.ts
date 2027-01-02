import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { cardStr, parseCards, shuffledDeck, type Card } from '../server/src/engine/cards.ts';
import { bestAny, bestExactlyTwo, describe as nameOf, score5 } from '../server/src/engine/evaluator.ts';
import { burnsPerStreet, cardsNeeded, FORMATS, maxPlayers, type DeckMode, type Format, type Structure } from '../server/src/engine/formats.ts';
import { applyAction, arrangeCards, createHand, currentHands, dealtUnderOldRules, IllegalAction, legalActions, live, lockCards, ON_POINTS, potTotal, stepRunout, stepThird, upgradeHand, type Hand } from '../server/src/engine/hand.ts';
import { bestClosest, type ClosestRules } from '../server/src/engine/closest.ts';
import { bestTeenPatti, describe3, score3 } from '../server/src/engine/teenpatti.ts';
import { buildPots, splitEven } from '../server/src/engine/pots.ts';

const c = parseCards;

/** Stack a deck so that the given players and boards receive exactly these cards. */
function rig(format: Format, button: number, holes: Record<number, string>, boards: string[], deckMode: DeckMode = 'standard'): Card[] {
  const spec = FORMATS[format];
  const seats = Object.keys(holes).map(Number).sort((a, b) => a - b);
  const order = [...seats.filter((s) => s > button), ...seats.filter((s) => s <= button)];
  const hole = Object.fromEntries(seats.map((s) => [s, c(holes[s]!)]));
  const b = boards.map(c);
  const used = new Set([...Object.values(hole).flat(), ...b.flat()]);
  const spare = Array.from({ length: 52 }, (_, i) => i).filter((x) => !used.has(x));
  const deck: Card[] = [];
  for (let i = 0; i < spec.holeCards; i++) for (const s of order) deck.push(hole[s]![i]!);
  const burns = burnsPerStreet(format, deckMode);
  for (const street of [0, 1, 2]) {
    spec.boards.forEach((board, i) => {
      if (i < burns) deck.push(spare.pop()!);
      deck.push(...(b[i] ?? []).splice(0, board.deal[street]));
    });
  }
  // The deciding board comes off the deck last, and only if it is needed.
  if (spec.decider !== undefined && b[spec.decider]) {
    for (const count of [3, 1, 1]) {
      if (deckMode !== 'no-burn') deck.push(spare.pop()!);
      deck.push(...b[spec.decider]!.splice(0, count));
    }
  }
  return [...deck, ...spare];
}

function start(o: {
  format?: Format; structure?: Structure; deckMode?: DeckMode; sb?: number; bb?: number; button?: number;
  stacks: number[]; holes?: string[]; boards?: string[]; rules?: ClosestRules;
}): Hand {
  const format = o.format ?? 'holdem';
  const button = o.button ?? 0;
  return createHand({
    id: 't', number: 1, format, structure: o.structure ?? 'NL', deckMode: o.deckMode ?? 'standard', sb: o.sb ?? 1, bb: o.bb ?? 2, ...(o.rules ? { rules: o.rules } : {}),
    buttonSeat: button,
    players: o.stacks.map((stack, seat) => ({ seat, userId: `u${seat}`, name: `P${seat}`, stack })),
    deck: o.holes ? rig(format, button, Object.fromEntries(o.holes.map((h, i) => [i, h])), o.boards!, o.deckMode) : shuffledDeck(),
  });
}
const act = (h: Hand, type: Parameters<typeof applyAction>[2], amount?: number) => applyAction(h, h.toAct!, type, amount);
/** Everyone still in confirms what they have. */
const lockAll = (h: Hand) => { for (const p of live(h)) if (h.status === 'locking' && !p.lock) lockCards(h, p.seat, null, 'player', 1); };
const checkDown = (h: Hand) => {
  while (h.status !== 'complete') {
    if (h.status === 'locking') lockAll(h);
    else if (h.status === 'third') stepThird(h);
    else if (h.status === 'runout') stepRunout(h);
    else act(h, legalActions(h, h.toAct!)!.check ? 'check' : 'call');
  }
};
/** Points by seat for each pot, to two decimals. */
const points = (h: Hand) => h.result!.pots.map((p) => Object.fromEntries(p.points!.map((x) => [x.seat, Number(x.points.toFixed(2))])));
const stacks = (h: Hand) => h.players.map((p) => p.stack);
const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);

describe('hand rankings', () => {
  test('categories rank in the standard order', () => {
    const hands = ['As Ks Qs Js Ts', '9h 8h 7h 6h 5h', 'Qs Qh Qd Qc 2s', 'Ks Kh Kd 4c 4s', 'As Js 9s 6s 3s', 'Ts 9h 8d 7c 6s', '7s 7h 7d Kc 2s', 'As Ah 8d 8c Ks', 'Js Jh Ad 9c 4s', 'As Jh 9d 6c 3s'];
    const scores = hands.map((h) => score5(...(c(h) as [number, number, number, number, number])));
    assert.deepEqual([...scores].sort((a, b) => b - a), scores);
    assert.equal(new Set(scores).size, scores.length);
    assert.equal(nameOf(scores[0]!), 'Royal flush');
    assert.equal(nameOf(scores[3]!), 'Full house, Kings over Fours');
  });
  test('the wheel is a five-high straight and loses to a six-high straight', () => {
    const wheel = bestAny(c('As 2h'), c('3d 4c 5s Kh Qd'))!;
    const six = bestAny(c('6s 2h'), c('3d 4c 5s Kh Qd'))!;
    assert.equal(wheel.name, 'Straight, Five high');
    assert.ok(six.score > wheel.score);
  });
  test('kickers decide, and identical hands tie', () => {
    const board = c('Ah 9d 7c 4s 2h');
    assert.ok(bestAny(c('As Kd'), board)!.score > bestAny(c('Ac Qd'), board)!.score);
    assert.equal(bestAny(c('As 3d'), board)!.score, bestAny(c('Ac 3h'), board)!.score);
  });
  test('all 2,598,960 five-card hands fall into the known category counts', () => {
    const counts = Array<number>(9).fill(0);
    for (let a = 0; a < 48; a++) for (let b = a + 1; b < 49; b++) for (let d = b + 1; d < 50; d++) for (let e = d + 1; e < 51; e++) for (let f = e + 1; f < 52; f++) counts[score5(a, b, d, e, f) >> 20]!++;
    assert.deepEqual(counts, [1302540, 1098240, 123552, 54912, 10200, 5108, 3744, 624, 40]);
  });
  test('Omaha must use exactly two hole cards', () => {
    // Four hearts on the board and one in hand is not a flush in Omaha; in Hold'em it is.
    const hole = c('Ah Kc 2d 3s');
    const board = c('Qh 9h 7h 4h Ts');
    assert.ok(!bestExactlyTwo(hole, board)!.name.startsWith('Flush'));
    assert.ok(bestAny(c('Ah Kc'), board)!.name.startsWith('Flush'));
    // Three aces in hand still only count as a pair.
    assert.equal(bestExactlyTwo(c('As Ah Ad 2c'), c('Kh 9d 7c 5s 3h'))!.name, 'Pair of Aces');
  });
});

describe('deck', () => {
  test('a shuffle is always 52 different cards', () => {
    for (let i = 0; i < 200; i++) assert.equal(new Set(shuffledDeck()).size, 52);
  });
  test('every card is equally likely on top (chi-squared)', () => {
    const n = 52_000;
    const seen = Array<number>(52).fill(0);
    for (let i = 0; i < n; i++) seen[shuffledDeck()[0]!]!++;
    const chi = seen.reduce((s, x) => s + (x - n / 52) ** 2 / (n / 52), 0);
    assert.ok(chi < 110, `chi-squared ${chi}`); // p is about 0.000003 at 110 with 51 degrees of freedom
  });
  test('2-2 Texas: 4 players with standard burns, 5 with a single burn, 6 with none', () => {
    assert.equal(cardsNeeded('twotwo', 'standard', 4), 48);
    assert.equal(maxPlayers('twotwo', 'standard'), 4);
    assert.equal(maxPlayers('twotwo', 'single-burn'), 5);
    assert.equal(maxPlayers('twotwo', 'no-burn'), 6);
  });
  test('a fifth player cannot be dealt into standard 2-2 Texas', () => {
    assert.throws(() => start({ format: 'twotwo', stacks: [100, 100, 100, 100, 100] }), /One deck cannot serve 5/);
    for (const [mode, n] of [['standard', 4], ['single-burn', 5], ['no-burn', 6]] as const) {
      const h = start({ format: 'twotwo', deckMode: mode, stacks: Array<number>(n).fill(100) });
      checkDown(h);
      const dealt = [...h.players.flatMap((p) => p.hole), ...h.boards.flat(), ...h.burns];
      assert.equal(new Set(dealt).size, dealt.length);
      const decider = h.third ? 0 : mode === 'no-burn' ? 5 : 8;
      assert.equal(dealt.length, cardsNeeded('twotwo', mode, n) - decider);
      assert.equal(h.deckPos, dealt.length);
    }
  });
});

describe('betting', () => {
  test('blinds and first to act, three-handed and heads-up', () => {
    const three = start({ stacks: [100, 100, 100], button: 0 });
    assert.deepEqual([three.sbSeat, three.bbSeat, three.toAct], [1, 2, 0]);
    act(three, 'call'); act(three, 'call');
    assert.equal(three.toAct, 2, 'the big blind keeps the option');
    act(three, 'check');
    assert.equal(three.street, 'flop');
    assert.equal(three.toAct, 1);
    const two = start({ stacks: [100, 100], button: 1 });
    assert.deepEqual([two.sbSeat, two.bbSeat, two.toAct], [1, 0, 1]);
    act(two, 'call'); act(two, 'check');
    assert.equal(two.toAct, 0, 'the big blind acts first after the flop');
  });
  test('no-limit minimum raise is the size of the last raise', () => {
    const h = start({ stacks: [500, 500, 500] });
    assert.deepEqual(legalActions(h, 0)!.raise, { min: 4, max: 500, isBet: false, fixed: false });
    act(h, 'raise', 10);
    assert.equal(legalActions(h, 1)!.raise!.min, 18);
    assert.throws(() => act(h, 'raise', 17), IllegalAction);
  });
  test('pot-limit maximum', () => {
    const h = start({ structure: 'PL', stacks: [500, 500, 500] });
    assert.equal(legalActions(h, 0)!.raise!.max, 7, 'under the gun can make it 7 in a 1/2 game');
    act(h, 'raise', 7);
    assert.equal(legalActions(h, 1)!.raise!.max, 7 + 10 + 6, 'pot of 10 plus the call of 6, on top of 7');
    assert.throws(() => act(h, 'raise', 24), IllegalAction);
    assert.throws(() => act(h, 'allin'), IllegalAction);
  });
  test('fixed-limit sizes and the four-bet cap', () => {
    const h = start({ structure: 'FL', stacks: [500, 500, 500] });
    assert.deepEqual(legalActions(h, 0)!.raise, { min: 4, max: 4, isBet: false, fixed: true });
    act(h, 'raise', 4); act(h, 'raise', 6); act(h, 'raise', 8);
    assert.equal(legalActions(h, h.toAct!)!.raise, null);
    act(h, 'call'); act(h, 'call');
    act(h, 'check'); act(h, 'check'); act(h, 'check');
    assert.equal(h.street, 'turn');
    assert.equal(legalActions(h, h.toAct!)!.raise!.max, 4, 'big bet on the turn');
  });
  test('a short all-in does not reopen the betting', () => {
    const h = start({ stacks: [500, 130, 500], button: 0 });
    act(h, 'raise', 100);           // seat 0
    act(h, 'allin');                // seat 1: 130, 30 more, less than a full raise of 98
    act(h, 'call');                 // seat 2
    assert.equal(h.toAct, 0);
    const legal = legalActions(h, 0)!;
    assert.equal(legal.call, 30);
    assert.equal(legal.raise, null);
  });
  test('acting out of turn, checking a bet and stale seats are rejected', () => {
    const h = start({ stacks: [100, 100, 100] });
    assert.throws(() => applyAction(h, 1, 'call'), IllegalAction);
    assert.throws(() => act(h, 'check'), IllegalAction);
    assert.throws(() => act(h, 'raise', 9.5), IllegalAction);
  });
  test('everyone folds: the last player wins without showing and unmatched chips come back', () => {
    const h = start({ stacks: [100, 100, 100] });
    act(h, 'raise', 50); act(h, 'fold'); act(h, 'fold');
    assert.equal(h.result!.type, 'uncontested');
    assert.deepEqual(h.result!.hands, {});
    assert.deepEqual(stacks(h), [103, 99, 98]);
  });
  test('a short big blind against one caller needs no further decision', () => {
    const h = start({ stacks: [100, 1], button: 0, sb: 1, bb: 2 });
    assert.equal(h.status, 'runout');
    checkDown(h);
    assert.equal(sum(stacks(h)), 101);
  });
});

describe('pots', () => {
  test('side pots keep their own eligible players', () => {
    assert.deepEqual(
      buildPots([{ seat: 0, total: 50, folded: false }, { seat: 1, total: 100, folded: false }, { seat: 2, total: 200, folded: false }, { seat: 3, total: 200, folded: false }, { seat: 4, total: 30, folded: true }]),
      [{ amount: 230, eligible: [0, 1, 2, 3] }, { amount: 150, eligible: [1, 2, 3] }, { amount: 200, eligible: [2, 3] }],
    );
  });
  test('uneven splits lose nothing', () => {
    assert.deepEqual(splitEven(100, 3), [34, 33, 33]);
    assert.deepEqual(splitEven(2, 3), [1, 1, 0]);
  });
});

describe("Texas Hold'em", () => {
  test('side pots: the short stack wins the main pot, second best wins the side pot', () => {
    const h = start({ stacks: [50, 200, 200], holes: ['As Ah', 'Ks Kh', 'Qs Qh'], boards: ['2c 7d 9h Jc 3s'] });
    act(h, 'allin'); act(h, 'allin'); act(h, 'call');
    checkDown(h);
    assert.deepEqual(h.result!.pots.map((p) => p.amount), [150, 300]);
    assert.deepEqual(stacks(h), [150, 300, 0]);
  });
  test('split pot, with the odd chip to the first winner left of the button', () => {
    const h = start({ stacks: [100, 100, 100], sb: 1, bb: 5, holes: ['As Kd', 'Ac Kh', '7s 2d'], boards: ['Qh Jd Tc 4s 4h'] });
    act(h, 'call'); act(h, 'call'); act(h, 'check');
    act(h, 'bet', 6); act(h, 'fold'); act(h, 'call'); // 15 + 12 = 27
    checkDown(h);
    assert.deepEqual(h.result!.payouts, { 1: 14, 0: 13 });
  });
  test('the board plays', () => {
    const h = start({ stacks: [100, 100], holes: ['2s 3d', '2h 3c'], boards: ['As Ks Qs Js Ts'] });
    checkDown(h);
    assert.equal(h.result!.boards[0]!.handName, 'Royal flush');
    assert.deepEqual(stacks(h), [100, 100]);
  });
});

describe('Pot-Limit Omaha', () => {
  test('a one-card flush does not win', () => {
    const h = start({ format: 'omaha', structure: 'PL', stacks: [100, 100], holes: ['Ah Kc 2d 3s', '9c 9d 6s 5c'], boards: ['Qh 9h 7h 4h Ts'] });
    checkDown(h);
    assert.deepEqual(h.result!.boards[0]!.winners.map((w) => w.seat), [1]);
    assert.equal(h.result!.boards[0]!.handName, 'Three Nines');
  });
  test('four cards each, side pots and a split', () => {
    const h = start({ format: 'omaha', structure: 'PL', stacks: [20, 60, 60], sb: 5, bb: 10, holes: ['As Ad 7c 2h', 'Ks Kd 8c 8h', 'Kh Kc 8s 8d'], boards: ['3c 4d 9h Jc Js'] });
    assert.ok(h.players.every((p) => p.hole.length === 4));
    while (h.status === 'betting') {
      const l = legalActions(h, h.toAct!)!;
      if (l.raise) act(h, 'raise', l.raise.max);
      else act(h, 'call');
    }
    checkDown(h);
    assert.deepEqual(stacks(h), [60, 40, 40]);
  });
});

describe('2-2 Texas', () => {
  // Aces win Omaha 1, kings win Omaha 2, queens win the Texas board.
  const boards = ['Ah 7d 9c 3s 2h', 'Kh 8d 5c 4s Jd', 'Qh 6d Tc 9s 3d'];
  // Seat 0 wins Omaha 1, seat 1 wins Omaha 2, and on the Texas board seat 1 has the better two cards left.
  const holes = ['As Ad 2c 3c 4c 5d', 'Jc Th Ks Kd Qs Qd', '8c 5s 6c 9h 2s 4h'];
  const deal = (st: number[], h = holes) => start({ format: 'twotwo', stacks: st, holes: h, boards });
  const shove = (h: Hand) => { while (h.status === 'betting') act(h, legalActions(h, h.toAct!)!.allIn ? 'allin' : 'call'); while (h.status === 'runout') stepRunout(h); };

  test('two Omaha boards are dealt together, with one betting round per street and no Texas board', () => {
    const h = deal([100, 100, 100]);
    assert.ok(h.players.every((p) => p.hole.length === 6));
    const seen: [string, number[]][] = [];
    act(h, 'call'); act(h, 'call'); act(h, 'check');
    while (h.status === 'betting') {
      seen.push([h.street, h.boards.map((b) => b.length)]);
      act(h, 'check'); act(h, 'check'); act(h, 'check');
    }
    assert.deepEqual(seen, [['flop', [3, 3, 0]], ['turn', [4, 4, 0]], ['river', [5, 5, 0]]]);
    assert.equal(h.status, 'locking');
    assert.equal(h.burns.length, 6);
  });
  test('winning both boards wins the whole pot, and no third board is dealt', () => {
    const h = deal([100, 100, 100], ['As Ad Ks Kd 4c 5d', 'Jc Th 2c 7c Qs Qd', '8c 5s 6c 9h 2s 4h']);
    shove(h); lockAll(h);
    assert.equal(h.status, 'complete');
    assert.equal(h.third, null);
    assert.equal(h.boards[2]!.length, 0);
    assert.deepEqual(h.result!.pots.map((p) => p.shares), [[{ board: ON_POINTS, amount: 300, winners: [{ seat: 0, amount: 300 }] }]]);
    assert.deepEqual(points(h), [{ 0: 2, 1: 0, 2: 0 }]);
    assert.deepEqual(stacks(h), [300, 0, 0]);
    assert.ok(Object.values(h.result!.hands).every((r) => r[2] === null), 'nobody has a Texas hand');
  });
  test('one board each: the two winners play a third board with their last two cards, without betting', () => {
    const h = deal([100, 100, 100]);
    act(h, 'raise', 30); act(h, 'call'); act(h, 'call');
    while (h.status === 'betting') act(h, 'check');
    const log = h.log.length;
    lockAll(h);
    assert.equal(h.status, 'third');
    assert.equal(h.result, null);
    assert.deepEqual([...h.third!.players].sort(), [0, 1]);
    assert.deepEqual(h.third!.boards.map((b) => [b.winners, b.handName]), [[[{ seat: 0, amount: 0 }], 'Three Aces'], [[{ seat: 1, amount: 0 }], 'Three Kings']]);
    for (const n of [3, 4, 5]) {
      assert.throws(() => applyAction(h, 0, 'check'), IllegalAction);
      assert.throws(() => arrangeCards(h, 0, h.players[0]!.hole, 1), /locked/);
      stepThird(h);
      assert.equal(h.boards[2]!.length, n);
    }
    stepThird(h);
    assert.equal(h.status, 'complete');
    assert.equal(h.log.length, log, 'no betting took place');
    assert.equal(h.boards[2]!.map(cardStr).join(' '), boards[2]);
    assert.deepEqual(h.result!.pots[0]!.shares, [{ board: ON_POINTS, amount: 90, winners: [{ seat: 1, amount: 90 }] }]);
    assert.deepEqual(points(h), [{ 0: 1, 1: 2, 2: 0 }]);
    assert.deepEqual(h.result!.boards.map((b) => b.handName), ['Three Aces', 'Three Kings', 'Three Queens']);
    assert.deepEqual(stacks(h), [70, 160, 70]);
    assert.equal(h.result!.hands[2]![2], null, 'the player who won neither board has no Texas hand');
    const all = [...h.players.flatMap((p) => p.hole), ...h.boards.flat(), ...h.burns];
    assert.equal(new Set(all).size, 18 + 15 + 9);
  });
  test('the third board uses exactly the two cards left for Texas', () => {
    const h = deal([100, 100, 100]);
    checkDown(h);
    for (const seat of [0, 1]) {
      const p = h.players[seat]!;
      const five = h.result!.hands[seat]![2]!.cards;
      assert.equal(five.filter((x) => p.alloc.slice(4, 6).includes(x)).length, 2);
      assert.equal(five.filter((x) => h.boards[2]!.includes(x)).length, 3);
    }
  });
  test('a player with the best Texas cards who won neither board gets nothing', () => {
    const h = deal([100, 100, 100], ['As Ad 2c 3c 4c 5d', 'Jc Th Ks Kd 7c 8h', '8c 5s 6c 9h Qs Qd']);
    shove(h); checkDown(h);
    assert.equal(h.result!.payouts[2], undefined);
    assert.equal(sum(stacks(h)), 300);
  });
  test('where the cards are put decides it: kings moved to the king board turn a split into a clean win', () => {
    const mk = () => deal([50, 50], ['As Ad 4c 5d Ks Kd', 'Jc Th 8c 8h 2s 7c']);
    const kept = mk(); shove(kept); lockAll(kept);
    assert.equal(kept.status, 'third');
    const moved = mk(); arrangeCards(moved, 0, c('As Ad Ks Kd 4c 5d'), 1); shove(moved); lockAll(moved);
    assert.equal(moved.status, 'complete');
    assert.deepEqual(stacks(moved), [100, 0]);
  });
  test('ties: winning one board and tying the other beats tying one', () => {
    // Both play ace-king on the first board; seat 0 alone wins the second.
    const h = start({ format: 'twotwo', stacks: [50, 50], holes: ['As Kd Qs Qd 2c 3c', 'Ac Ks 7h 6h Jc Jh'], boards: ['Ah 9d 7c 4s 2h', 'Qh 8d 5c 3s Td', 'Jd 6d Tc 9s 3d'] });
    shove(h); lockAll(h);
    assert.equal(h.status, 'complete');
    assert.deepEqual(h.result!.boards[0]!.winners.map((w) => w.seat).sort(), [0, 1]);
    assert.deepEqual(points(h), [{ 0: 1.5, 1: 0.5 }]);
    assert.deepEqual(stacks(h), [100, 0]);
  });
  test('ties: level on both boards goes to the third board, and a tie there splits the pot', () => {
    const level = (texas: [string, string]) => start({ format: 'twotwo', stacks: [51, 51], sb: 1, bb: 2, holes: [`As Kd Qs 9d ${texas[0]}`, `Ac Ks Qc 9h ${texas[1]}`], boards: ['Ah 8d 7c 4s 2h', 'Qh 8c 5c 3s Td', 'Jd 6d Tc 2s 3d'] });
    const one = level(['Jh 4c', 'Js 5h']); shove(one); lockAll(one);
    assert.equal(one.status, 'third');
    while (one.status === 'third') stepThird(one);
    assert.deepEqual(stacks(one), [0, 102]);
    const two = level(['Jh 5d', 'Js 5h']); shove(two); checkDown(two);
    assert.deepEqual(points(two), [{ 0: 1.5, 1: 1.5 }]);
    assert.deepEqual(stacks(two), [51, 51]);
  });
  test('ties: a whole point beats two halves, so winning a board alone beats sharing the other one', () => {
    const h = start({ format: 'twotwo', stacks: [60, 60, 60], holes: ['As Kd 2c 6c Jh Js', 'Ac Ks 2d 7h 4c 5d', '6s 3h Qs Qd 7s 4d'], boards: ['Ah 9d 8h 4s 2h', 'Qh 8d 5c 3s Td', 'Jd 6d Tc 9s 3d'] });
    shove(h); lockAll(h);
    assert.equal(h.status, 'complete');
    assert.deepEqual(points(h), [{ 0: 0.5, 1: 0.5, 2: 1 }]);
    assert.deepEqual(stacks(h), [0, 0, 180]);
  });
  test('side pots are decided one by one among their own players', () => {
    // Seat 0, all-in for 30, wins Omaha 1. Seat 1 wins Omaha 2. Without seat 0, seat 1 wins both boards.
    const h = deal([30, 90, 90], ['As Ad 2c 3c Qs Qd', '9d 9h Ks Kd 4c 5d', 'Jc Th 6c 2d 2s 4h']);
    shove(h); lockAll(h);
    assert.deepEqual([...h.third!.players].sort(), [0, 1]);
    checkDown(h);
    assert.deepEqual(h.result!.pots.map((p) => [p.amount, p.eligible, p.shares[0]!.board, p.shares[0]!.winners]), [
      [90, [0, 1, 2], ON_POINTS, [{ seat: 0, amount: 90 }]], [120, [1, 2], ON_POINTS, [{ seat: 1, amount: 120 }]],
    ]);
    assert.deepEqual(points(h), [{ 0: 2, 1: 1, 2: 0 }, { 1: 2, 2: 0 }]);
    assert.deepEqual(stacks(h), [90, 120, 0]);
  });
  test('a folded player cannot win a board or reach the third round', () => {
    const h = deal([100, 100, 100]);
    act(h, 'call'); act(h, 'call'); act(h, 'check');
    act(h, 'bet', 10); act(h, 'call'); act(h, 'fold'); // seat 0, best on Omaha 1, folds
    checkDown(h);
    assert.equal(h.result!.hands[0], undefined);
    assert.equal(h.result!.payouts[0], undefined);
    assert.equal(sum(h.result!.pots.map((p) => p.amount)), 26);
  });
});

describe('Closest To', () => {
  const close = (hole: string, target: string, rules: ClosestRules = { ten: 'zero' }) => bestClosest(c(hole), c(target), rules)!.name;
  test('card values: ace 1, face value to nine, ten jack queen king 0', () => {
    assert.equal(close('7s 7h', '7d'), '777, exact');
    assert.equal(close('As Ah', 'Ad'), '111, exact');
    assert.equal(close('Js Qh', 'Kd'), '000, exact');
    assert.equal(close('Ts Th', 'Td'), '000, exact');
    assert.equal(close('Ts Jh', 'Qd'), '000, exact');
    assert.equal(close('As 2h', 'Td'), '012, off by 12');
  });
  test('the target card is the first digit and the two private cards follow in the best order', () => {
    assert.equal(close('7s 8h', '7d'), '778, off by 1');
    assert.equal(close('8h 7s', '7d'), '778, off by 1');
    assert.equal(close('Ks 7h', '7d'), '770, off by 7');
    assert.equal(close('6s 9h', '7d'), '769, off by 8');
    assert.equal(close('As 2h', '5d'), '521, off by 34');
    assert.equal(close('Ts 7h', '7d'), '770, off by 7');
    assert.equal(close('Ts 7h', '7d'), close('Ks 7h', '7d'), 'a ten is worth the same as a king');
  });
  test('the smallest difference wins, above or below the target', () => {
    const score = (hole: string) => bestClosest(c(hole), c('7d'), { ten: 'zero' })!.score;
    assert.ok(score('7s 9h') > score('7h 4s')); // 779 is 2 away, 774 is 3 away
    assert.equal(score('7s 8h'), score('7h 6s')); // 778 and 776 tie
  });
  test('matches a brute-force check for every pair and target', () => {
    const v = (x: number) => ((x >> 2) === 12 ? 1 : (x >> 2) >= 8 ? 0 : (x >> 2) + 2);
    for (let t = 0; t < 52; t += 4) for (let a = 1; a < 52; a++) for (let b = a + 1; b < 52; b++) {
      if (a === t || b === t) continue;
      const want = Math.min(Math.abs(v(a) * 10 + v(b) - v(t) * 11), Math.abs(v(b) * 10 + v(a) - v(t) * 11));
      assert.equal(-bestClosest([a, b], [t], { ten: 'zero' })!.score, want);
    }
  });
  test('a hand dealt while a ten still counted as 10 finishes that way, and new hands use 0', () => {
    assert.equal(start({ format: 'worldcup', stacks: [100, 100] }).rules.ten, 'zero');
    assert.equal(close('Ts 7h', '7d', { ten: 'ten' }), '780, off by 3');
    assert.equal(close('Ts Th', 'Td', { ten: 'ten' }), '1110, exact');
  });
});

describe('Teen Patti', () => {
  const s3 = (x: string) => score3(...(c(x) as [number, number, number]));
  const best = (hole: string, jokers: string) => bestTeenPatti(c(hole), c(jokers));
  test('trail, pure sequence, sequence, color, pair, high card', () => {
    const order = ['As Ah Ad', '2s 2h 2d', 'As Ks Qs', 'As 2s 3s', 'Ks Qs Js', '4s 3s 2s', 'As Kd Qs', 'Ah 2s 3s', 'Ks Qh Js', '4s 3h 2s', 'As Js 9s', '5s 3s 2s', 'As Ad Kc', '2s 2d 3c', 'As Kd Jc', '5s 3d 2c'];
    const scores = order.map(s3);
    assert.deepEqual([...scores].sort((a, b) => b - a), scores);
    assert.equal(new Set(scores).size, scores.length);
  });
  test('all 22,100 three-card hands fall into the known category counts', () => {
    const n = Array<number>(6).fill(0);
    for (let a = 0; a < 50; a++) for (let b = a + 1; b < 51; b++) for (let d = b + 1; d < 52; d++) n[score3(a, b, d) >> 12]!++;
    assert.deepEqual(n, [16440, 3744, 1096, 720, 48, 52]);
  });
  test('without a matching rank the jokers change nothing and are never part of the hand', () => {
    const h = best('As Kd 9c', '9h 4s');
    assert.equal(h.name, 'Sequence, A-K-Q', 'the nine is wild');
    assert.equal(best('Qs 9d 5c', 'Qh Qd').name, 'Pair of Nines, Five kicker', 'the queen is wild but the two jokers do not make a trail');
    assert.equal(best('Js 9d 7c', '2h 3d').name, 'Jack high');
  });
  test('one wild card', () => {
    assert.equal(best('9s 9d 4c', '4h Kd').name, 'Trail of Nines');
    assert.equal(best('Ks Qs 4c', '4h 7d').name, 'Pure sequence, A-K-Q');
    assert.equal(best('Ks Qs 4c', '4h 7d').note, '4c plays as As');
    assert.equal(best('Ks 9s 4c', '4h 7d').name, 'Color, Ace high');
    assert.equal(best('Kd 9s 4c', '4h 7d').name, 'Pair of Kings, Nine kicker');
    assert.equal(best('2s 3s 4c', '4h 7d').name, 'Pure sequence, A-2-3', 'the ace beats the four');
  });
  test('two and three wild cards', () => {
    assert.equal(best('9s 4d 4c', '4h Kd').name, 'Trail of Nines');
    assert.equal(best('9s 4d Kc', '4h Kd').name, 'Trail of Nines');
    assert.equal(best('4s 4d Kc', '4h Kd').name, 'Trail of Aces');
  });
  test('every substitution matches an exhaustive search', () => {
    for (let i = 0; i < 3000; i++) {
      const d = shuffledDeck();
      const hole = d.slice(0, 3);
      const jokers = d.slice(3, 5);
      const opts = hole.map((x) => (jokers.some((j) => j >> 2 === x >> 2) ? Array.from({ length: 52 }, (_, k) => k) : [x]));
      if (opts.every((o) => o.length === 52)) continue;
      let top = -1;
      for (const x of opts[0]!) for (const y of opts[1]!) for (const z of opts[2]!) if (x !== y && y !== z && x !== z) top = Math.max(top, score3(x, y, z));
      assert.equal(bestTeenPatti(hole, jokers).score, top, describe3(top));
    }
  });
});

describe('World Cup', () => {
  // Seat 0 is best in Omaha, seat 1 in Closest To, seat 2 in Teen Patti.
  const holes = ['As Ad 2c 3c Jc 9d 6h', '8c 5s 7s 7h Qc Td 2h', 'Jh 4h Ks 9h 3s 4d 8h'];
  const boards = ['Ah Kd 9c 5h 2s', '7d', '4s 3d'];
  const deal = (st: number[]) => start({ format: 'worldcup', stacks: st, holes, boards });

  test('seven private cards each and eight shared cards, all different', () => {
    const h = deal([100, 100, 100]);
    assert.ok(h.players.every((p) => p.hole.length === 7));
    checkDown(h);
    assert.deepEqual(h.boards.map((b) => b.map(cardStr).join(' ')), boards);
    const all = [...h.players.flatMap((p) => p.hole), ...h.boards.flat(), ...h.burns];
    assert.equal(all.length, 21 + 8 + 3);
    assert.equal(new Set(all).size, all.length);
  });
  test('five players with burn cards, six without, and never more', () => {
    assert.deepEqual([maxPlayers('worldcup', 'standard'), maxPlayers('worldcup', 'no-burn')], [5, 6]);
    assert.throws(() => start({ format: 'worldcup', stacks: Array<number>(6).fill(100) }), /One deck cannot serve 6/);
    for (const [mode, n] of [['standard', 5], ['no-burn', 6]] as const) {
      const h = start({ format: 'worldcup', deckMode: mode, stacks: Array<number>(n).fill(100) });
      checkDown(h);
      assert.equal(new Set(h.deck.slice(0, h.deckPos)).size, n * 7 + 8 + (mode === 'standard' ? 3 : 0));
    }
  });
  test('reveal timing and one betting round per street', () => {
    const h = deal([100, 100, 100]);
    const seen: [string, number[]][] = [['preflop', h.boards.map((b) => b.length)]];
    act(h, 'call'); act(h, 'call'); act(h, 'check');
    while (h.status === 'betting') {
      seen.push([h.street, h.boards.map((b) => b.length)]);
      act(h, 'check'); act(h, 'check'); act(h, 'check');
    }
    assert.deepEqual(seen, [['preflop', [0, 0, 0]], ['flop', [3, 0, 0]], ['turn', [4, 1, 0]], ['river', [5, 1, 2]]]);
  });
  test('each game uses only its own cards, and one win each splits the pot', () => {
    const h = deal([100, 100, 100]);
    act(h, 'raise', 30); act(h, 'call'); act(h, 'call');
    checkDown(h);
    assert.deepEqual(h.result!.boards.map((b) => [b.amount, b.winners, b.handName]), [
      [0, [{ seat: 0, amount: 0 }], 'Three Aces'],
      [0, [{ seat: 1, amount: 0 }], '777, exact'],
      [0, [{ seat: 2, amount: 0 }], 'Trail of Eights'],
    ]);
    assert.deepEqual(points(h), [{ 0: 1, 1: 1, 2: 1 }]);
    assert.deepEqual(stacks(h), [100, 100, 100]);
  });
  test('two games out of three take the whole pot', () => {
    const h = start({ format: 'worldcup', stacks: [60, 60, 60], holes: ['As Ad 7s 7h Jc 9d 6h', '8c 5s 2c 3c Qc Td 2h', 'Jh 4h Ks 9h 3s 4d 8h'], boards });
    act(h, 'allin'); act(h, 'call'); act(h, 'call');
    checkDown(h);
    assert.deepEqual(points(h), [{ 0: 2, 1: 0, 2: 1 }]);
    assert.deepEqual(stacks(h), [180, 0, 0]);
  });
  test('one player can win all three games', () => {
    const h = start({ format: 'worldcup', stacks: [60, 60], holes: ['As Ad 7s 7h 8h 8c 4d', 'Jh Th 2c 3c Jc 9d 6h'], boards });
    act(h, 'allin'); act(h, 'call');
    checkDown(h);
    assert.deepEqual(points(h), [{ 0: 3, 1: 0 }]);
    assert.deepEqual(stacks(h), [120, 0]);
  });
  test('a game tied by two gives half a point each', () => {
    // One game each and a tied Closest To: 1.5 points each, so the pot is split.
    const h = start({ format: 'worldcup', stacks: [61, 61], holes: ['As Ad 7s 8h 8c Td 2h', 'Jh Th 7h 8d Jc 9d 9h'], boards });
    act(h, 'allin'); act(h, 'call');
    checkDown(h);
    assert.equal(h.result!.boards[1]!.handName, '778, off by 1');
    assert.deepEqual(h.result!.boards[1]!.winners.map((w) => w.seat).sort(), [0, 1]);
    assert.deepEqual(points(h), [{ 0: 1.5, 1: 1.5 }]);
    assert.deepEqual(stacks(h), [61, 61]);
  });
  test('a game tied by three gives a third of a point each, and the two on top split', () => {
    const h = start({ format: 'worldcup', stacks: [61, 61, 61], sb: 1, bb: 2, holes: ['As Ad 7s 8h Jc 9d 6h', 'Jh Ts 7h 8d Qc Qd 2h', 'Jd 4h 7c 8s Ks Tc 6c'], boards });
    act(h, 'allin'); act(h, 'call'); act(h, 'call');
    checkDown(h);
    assert.deepEqual(points(h), [{ 0: 1.33, 1: 1.33, 2: 0.33 }]);
    // 183 chips do not divide by two: the spare one goes to the winner nearest the dealer's left.
    assert.deepEqual(stacks(h), [91, 92, 0]);
  });
  test('side pots: points are counted again among the players in each pot', () => {
    const h = deal([30, 90, 90]);
    act(h, 'allin'); act(h, 'allin'); act(h, 'call');
    checkDown(h);
    // All level for the main pot. Without seat 0, seat 1 has the best Omaha hand too and takes the side pot.
    assert.deepEqual(h.result!.pots.map((p) => [p.amount, p.eligible]), [[90, [0, 1, 2]], [120, [1, 2]]]);
    assert.deepEqual(points(h), [{ 0: 1, 1: 1, 2: 1 }, { 1: 2, 2: 1 }]);
    assert.deepEqual(stacks(h), [30, 150, 30]);
  });
  test('a folded player wins none of the three games', () => {
    const h = deal([100, 100, 100]);
    act(h, 'call'); act(h, 'call'); act(h, 'check');
    act(h, 'bet', 10); act(h, 'fold'); act(h, 'call'); // seat 2, best in Teen Patti, folds
    checkDown(h);
    assert.ok(h.result!.boards.every((b) => b.winners.every((w) => w.seat !== 2)));
    assert.equal(h.result!.pots[0]!.amount, 26);
  });
});

describe('3 Poker Lines', () => {
  // As dealt: seat 0 is best on line 1, seat 1 on line 2, seat 2 on line 3.
  const boards = ['Ah 7d 9c 3s 2h', 'Kh 8d 5c 4s Jd', 'Qh 6d Tc 9s 3d'];
  const holes = ['As Ad 2c 3c 4c 5d', 'Jc Th Ks Kd 2s 4h', '8c 5s 6c 9h Qs Qd'];
  const deal = (st: number[]) => start({ format: 'lines', stacks: st, holes, boards });

  test('six private cards and three boards dealt at the same time', () => {
    const h = deal([100, 100, 100]);
    assert.ok(h.players.every((p) => p.hole.length === 6));
    const seen: number[][] = [];
    act(h, 'call'); act(h, 'call'); act(h, 'check');
    while (h.status === 'betting') { seen.push(h.boards.map((b) => b.length)); act(h, 'check'); act(h, 'check'); act(h, 'check'); }
    assert.deepEqual(seen, [[3, 3, 3], [4, 4, 4], [5, 5, 5]]);
    lockAll(h);
    assert.equal(h.status, 'complete');
    assert.deepEqual(h.boards.map((b) => b.map(cardStr).join(' ')), boards);
    const all = [...h.players.flatMap((p) => p.hole), ...h.boards.flat(), ...h.burns];
    assert.equal(new Set(all).size, 18 + 15 + 9);
  });
  test('four players with normal burns, five with one per street, six with none', () => {
    assert.deepEqual((['standard', 'single-burn', 'no-burn'] as const).map((m) => maxPlayers('lines', m)), [4, 5, 6]);
    assert.throws(() => start({ format: 'lines', stacks: Array<number>(5).fill(100) }), /One deck cannot serve 5/);
  });
  test('each line plays exactly its two cards on its own board, for one point', () => {
    const h = deal([100, 100, 100]);
    act(h, 'raise', 30); act(h, 'call'); act(h, 'call');
    checkDown(h);
    assert.deepEqual(h.result!.boards.map((b) => [b.amount, b.winners, b.handName]), [
      [0, [{ seat: 0, amount: 0 }], 'Three Aces'], [0, [{ seat: 1, amount: 0 }], 'Three Kings'], [0, [{ seat: 2, amount: 0 }], 'Three Queens'],
    ]);
    assert.deepEqual(points(h), [{ 0: 1, 1: 1, 2: 1 }]);
    assert.deepEqual(stacks(h), [100, 100, 100]);
    FORMATS.lines.boards.forEach((spec, b) => {
      for (const p of h.players) {
        const five = h.result!.hands[p.seat]![b]!.cards;
        assert.equal(five.filter((x) => p.alloc.slice(...spec.hole).includes(x)).length, 2);
        assert.equal(five.filter((x) => h.boards[b]!.includes(x)).length, 3);
      }
    });
  });
  test('winning two or all three lines takes the pot, also with a tied line', () => {
    const three = start({ format: 'lines', stacks: [50, 50], holes: ['As Ad Ks Kd Qs Qd', 'Jc Th 2c 7c 4h 5h'], boards });
    act(three, 'allin'); act(three, 'call'); checkDown(three);
    assert.deepEqual(points(three), [{ 0: 3, 1: 0 }]);
    assert.deepEqual(stacks(three), [100, 0]);
    const tie = start({ format: 'lines', stacks: [60, 60], holes: ['As Kd Kc 2s Qs 2d', 'Ac Ks 7h 6h Jc 4h'], boards: ['Qh Jd Tc 4s 5s', 'Kh 8d 5c 3s Jh', 'Qd 6d Td 9s 3d'] });
    act(tie, 'allin'); act(tie, 'call'); checkDown(tie);
    assert.deepEqual(points(tie), [{ 0: 2.5, 1: 0.5 }]);
    assert.deepEqual(stacks(tie), [120, 0]);
  });
  test('moving a pair to another line changes who wins it, until the lock', () => {
    const h = start({ format: 'lines', stacks: [60, 60], holes: ['Ks Kd As Ad 4c 5d', 'Jc Th 2c 7c Qs Qd'], boards });
    arrangeCards(h, 0, c('As Ad Ks Kd 4c 5d'), 5);
    act(h, 'allin'); act(h, 'call'); checkDown(h);
    assert.deepEqual(h.result!.boards.map((b) => b.winners.map((w) => w.seat)), [[0], [0], [1]]);
    assert.deepEqual(stacks(h), [120, 0]);
  });
  test('side pots and folded players', () => {
    const h = deal([30, 90, 90]);
    act(h, 'allin'); act(h, 'allin'); act(h, 'call');
    checkDown(h);
    assert.deepEqual(h.result!.pots.map((p) => [p.amount, p.eligible]), [[90, [0, 1, 2]], [120, [1, 2]]]);
    assert.deepEqual(points(h), [{ 0: 1, 1: 1, 2: 1 }, { 1: 2, 2: 1 }]);
    assert.deepEqual(stacks(h), [30, 150, 30]);
    const f = deal([100, 100, 100]);
    act(f, 'call'); act(f, 'call'); act(f, 'check'); act(f, 'bet', 10); act(f, 'call'); act(f, 'fold');
    assert.throws(() => arrangeCards(f, 0, f.players[0]!.hole, 1), /folded/);
    checkDown(f);
    assert.ok(f.result!.boards.every((b) => b.winners.every((w) => w.seat !== 0)));
  });
});

describe('locking cards', () => {
  const riverDone = (format: Format, n = 3) => {
    const h = start({ format, structure: format === 'omaha' ? 'PL' : 'NL', stacks: Array<number>(n).fill(100) });
    while (h.status === 'betting') act(h, legalActions(h, h.toAct!)!.check ? 'check' : 'call');
    return h;
  };
  const turned = (p: Hand['players'][number]) => [...p.alloc.slice(1), p.alloc[0]!];

  test("Hold'em: cards lock by themselves and the showdown follows at once", () => {
    const h = riverDone('holdem');
    assert.equal(h.status, 'complete');
    for (const p of h.players) {
      assert.equal(p.lock!.by, 'automatic');
      assert.ok(p.lock!.at > 0);
      assert.deepEqual(p.alloc, p.hole);
    }
    const g = start({ stacks: [100, 100] });
    assert.throws(() => arrangeCards(g, g.toAct!, [...g.players[0]!.hole].reverse(), 1), /cannot be changed/);
  });

  for (const format of ['omaha', 'twotwo', 'worldcup', 'lines'] as const) {
    test(`${format}: no showdown until everyone still in has locked, and nobody can lock early`, () => {
      const early = start({ format, structure: format === 'omaha' ? 'PL' : 'NL', stacks: [100, 100, 100] });
      assert.throws(() => lockCards(early, 0, null, 'player', 1), /after the river/);
      const h = riverDone(format);
      assert.equal(h.status, 'locking');
      assert.equal(h.toAct, null);
      assert.throws(() => applyAction(h, 0, 'check'), IllegalAction);
      lockCards(h, 0, null, 'player', 10);
      lockCards(h, 1, null, 'player', 20);
      assert.equal(h.status, 'locking');
      assert.equal(h.result, null);
      lockCards(h, 2, null, 'timeout', 30);
      assert.ok((format === 'twotwo' ? ['third', 'complete'] : ['complete']).includes(h.status as string));
      assert.deepEqual(h.players.map((p) => p.lock), [{ at: 10, by: 'player' }, { at: 20, by: 'player' }, { at: 30, by: 'timeout' }]);
      assert.deepEqual(h.allocations.map((a) => [a.seat, a.action, a.by, a.at]), [[0, 'locked', 'player', 10], [1, 'locked', 'player', 20], [2, 'locked', 'timeout', 30]]);
    });
    test(`${format}: a locked player can neither change nor lock again`, () => {
      const h = riverDone(format);
      const p = h.players[0]!;
      const kept = [...p.alloc];
      lockCards(h, 0, null, 'player', 1);
      assert.throws(() => arrangeCards(h, 0, format === 'omaha' ? p.hole.slice(0, 2) : turned(p), 2), /locked for this hand/);
      assert.throws(() => lockCards(h, 0, format === 'omaha' ? p.hole.slice(0, 2) : turned(p), 'player', 2), /locked for this hand/);
      assert.deepEqual(p.alloc, kept);
    });
    test(`${format}: missing, repeated and borrowed cards are refused`, () => {
      const h = riverDone(format);
      const [p, q] = [h.players[0]!, h.players[1]!];
      const good = format === 'omaha' ? p.hole.slice(0, 2) : [...p.hole];
      for (const bad of [[], good.slice(1), [...good.slice(1), good[1]!], [...good.slice(1), q.hole[0]!], [...good, q.hole[0]!], [...good.slice(1), h.boards[0]![0]!]]) {
        const kept = [...p.alloc];
        assert.throws(() => lockCards(h, 0, bad, 'player', 1), IllegalAction);
        assert.throws(() => arrangeCards(h, 0, bad, 1), IllegalAction);
        assert.deepEqual([p.alloc, p.lock], [kept, null]);
      }
      lockCards(h, 0, good, 'player', 2);
      assert.deepEqual(p.alloc, good);
    });
  }

  test('Omaha: the two chosen cards play, even when two others are better', () => {
    const mk = () => {
      const h = start({ format: 'omaha', structure: 'PL', stacks: [100, 100], holes: ['As Ad 7c 2h', 'Ks Kh 8c 3d'], boards: ['Ah 9d 5c Jc 4s'] });
      while (h.status === 'betting') act(h, legalActions(h, h.toAct!)!.check ? 'check' : 'call');
      return h;
    };
    const best = mk();
    assert.deepEqual(best.players[0]!.alloc.map(cardStr).sort(), ['Ad', 'As'], 'the best two are suggested');
    lockAll(best);
    assert.equal(best.result!.boards[0]!.handName, 'Three Aces');
    const other = mk();
    lockCards(other, 0, c('7c 2h'), 'player', 1); // ace high with the board
    lockCards(other, 1, null, 'player', 1);
    assert.deepEqual(other.result!.boards[0]!.winners.map((w) => w.seat), [1]);
    assert.equal(other.result!.hands[0]![0]!.name, 'Ace high');
    const soon = start({ format: 'omaha', structure: 'PL', stacks: [100, 100] });
    assert.throws(() => arrangeCards(soon, 0, soon.players[0]!.hole.slice(0, 2), 1), /after the river/);
  });

  test('2-2 Texas and World Cup: cards move between games until the lock', () => {
    const t = start({ format: 'twotwo', stacks: [60, 60], holes: ['As Ad Ks Kd Qs Qd', 'Jc Th 2s 7c 4h 5h'], boards: ['Kh 7d 9c 3s 2h', 'Ah 8d 5c 4s Jd', 'Qh 6d Tc 9s 3d'] });
    act(t, 'allin'); act(t, 'call');
    while (t.status === 'runout') stepRunout(t);
    arrangeCards(t, 0, c('Ks Kd As Ad Qs Qd'), 1); // kings to the king board, aces to the ace board
    assert.deepEqual(currentHands(t, 0), ['Three Kings', 'Three Aces', null]);
    lockAll(t);
    assert.deepEqual(stacks(t), [120, 0]);
    assert.deepEqual(t.players[0]!.hole.map(cardStr).join(' '), 'As Ad Ks Kd Qs Qd', 'the deal itself is never rewritten');
    const w = start({ format: 'worldcup', stacks: [60, 60], holes: ['7s 7h As Ad 8h 8c 4d', 'Jh Th 2c 3c Jc 9d 6h'], boards: ['Ah Kd 9c 5h 2s', '7d', '4s 3d'] });
    act(w, 'allin'); act(w, 'call');
    while (w.status === 'runout') stepRunout(w);
    arrangeCards(w, 0, c('As Ad 7s 7h 8h 8c 4d'), 1);
    assert.deepEqual(currentHands(w, 0), ['Three Aces', '777, exact', 'Trail of Eights']);
    lockAll(w);
    assert.deepEqual(stacks(w), [120, 0]);
  });

  test('all-in hands stop to lock after the river, and a fold needs no lock', () => {
    const h = start({ format: 'lines', stacks: [50, 50] });
    act(h, 'allin'); act(h, 'call');
    for (let i = 0; i < 3; i++) { assert.equal(h.status, 'runout'); stepRunout(h); }
    stepRunout(h);
    assert.equal(h.status, 'locking');
    const f = start({ format: 'lines', stacks: [50, 50] });
    act(f, 'fold');
    assert.equal(f.result!.type, 'uncontested');
    assert.ok(f.players.every((p) => p.lock === null));
  });

  test('the record of changes cannot grow without end', () => {
    const h = riverDone('lines');
    for (let i = 0; i < 500; i++) arrangeCards(h, 0, turned(h.players[0]!), i);
    assert.equal(h.allocations.length, 100);
    assert.equal(h.allocations.at(-1)!.at, 499);
  });

  test('unfinished hands dealt under the earlier 2-2 Texas and 3 Poker Lines rules are recognised', () => {
    const t: any = start({ format: 'twotwo', stacks: [100, 100] });
    assert.equal(dealtUnderOldRules(t), false);
    delete t.third;
    assert.equal(dealtUnderOldRules(t), true);
    const l: any = start({ format: 'lines', stacks: [100, 100] });
    assert.equal(dealtUnderOldRules(l), false);
    l.boards = [[]];
    assert.equal(dealtUnderOldRules(l), true);
  });
  test('a hand saved by the version before locking carries on', () => {
    const h: any = start({ format: 'worldcup', stacks: [100, 100] });
    delete h.allocations;
    delete h.third;
    for (const p of h.players) { delete p.alloc; delete p.lock; }
    const back: Hand = JSON.parse(JSON.stringify(h));
    assert.equal(dealtUnderOldRules(back), false);
    upgradeHand(back);
    checkDown(back);
    assert.equal(sum(stacks(back)), 200);
  });
});

test('20,000 random hands: chips are conserved, cards never repeat, nothing gets stuck', () => {
  const rnd = (n: number) => Math.floor(Math.random() * n);
  for (let i = 0; i < 20_000; i++) {
    const format = (['holdem', 'omaha', 'twotwo', 'worldcup', 'lines'] as const)[i % 5]!;
    const deckMode = (['standard', 'single-burn', 'no-burn'] as const)[rnd(3)]!;
    const n = 2 + rnd(maxPlayers(format, deckMode) - 1);
    const st = Array.from({ length: n }, () => 1 + rnd(rnd(3) ? 400 : 30));
    const h = start({ format, deckMode, structure: format === 'omaha' ? 'PL' : (['NL', 'PL', 'FL'] as const)[rnd(3)]!, stacks: st, sb: 5, bb: 10, button: rnd(n) });
    let guard = 0;
    while (h.status !== 'complete') {
      assert.ok(++guard < 500, 'hand did not finish');
      if (FORMATS[format].arrange === 'swap' && rnd(3) === 0) {
        const p = h.players[rnd(n)]!;
        if (!p.folded && !p.lock) arrangeCards(h, p.seat, shuffledDeck().filter((x) => p.hole.includes(x)), 1);
      }
      if (h.status === 'locking') {
        const p = live(h).find((q) => !q.lock)!;
        lockCards(h, p.seat, format === 'omaha' && rnd(2) ? p.hole.slice(0, 2) : null, 'player', 1);
        continue;
      }
      if (h.status === 'third') { stepThird(h); continue; }
      if (h.status === 'runout') { stepRunout(h); continue; }
      const l = legalActions(h, h.toAct!)!;
      const r = rnd(10);
      if (r < 1) act(h, 'fold');
      else if (r < 4 && l.raise) act(h, 'raise', rnd(3) ? l.raise.min : l.raise.min + rnd(l.raise.max - l.raise.min + 1));
      else if (r === 9 && l.allIn) act(h, 'allin');
      else act(h, l.check ? 'check' : 'call');
      assert.equal(sum(stacks(h)) + ((h.status as string) === 'complete' ? 0 : potTotal(h)), sum(st));
    }
    assert.equal(sum(stacks(h)), sum(st));
    assert.ok(stacks(h).every((x) => Number.isSafeInteger(x) && x >= 0));
    assert.equal(sum(Object.values(h.result!.payouts)), sum(h.result!.pots.map((p) => p.amount)));
    const dealt = h.deck.slice(0, h.deckPos);
    assert.equal(new Set(dealt).size, dealt.length);
    for (const p of h.players) if (p.folded) assert.equal(h.result!.payouts[p.seat], undefined);
    if (h.result!.type === 'showdown') {
      // Settle every pot again from the final hands alone, in a different way from the engine.
      for (const pot of h.result!.pots) {
        const rank = (s: number, b: number) => h.result!.hands[s]![b]?.score ?? null;
        const tally = (seats: number[], boards: number[]) => {
          const t = new Map(seats.map((s) => [s, 0]));
          for (const b of boards) {
            const beaten = (s: number) => seats.some((o) => rank(o, b)! > rank(s, b)!);
            const best = seats.filter((s) => !beaten(s));
            for (const s of best) t.set(s, t.get(s)! + 1 / best.length);
          }
          return t;
        };
        const leaders = (t: Map<number, number>) => [...t].filter(([, v]) => [...t.values()].every((o) => v > o - 1e-9)).map(([s]) => s);
        const count = tally(pot.eligible, format === 'twotwo' ? [0, 1] : FORMATS[format].boards.map((_, b) => b));
        let want = leaders(count);
        if (format === 'twotwo' && want.length > 1) {
          const extra = tally(want, [2]);
          for (const [s, v] of extra) count.set(s, count.get(s)! + v);
          want = leaders(extra);
        }
        const paid = pot.shares.flatMap((x) => x.winners);
        assert.deepEqual(paid.map((w) => w.seat).sort(), want.sort());
        assert.ok(Math.max(...paid.map((w) => w.amount)) - Math.min(...paid.map((w) => w.amount)) <= 1);
        assert.equal(sum(paid.map((w) => w.amount)), pot.amount);
        if (pot.points) for (const x of pot.points) assert.ok(Math.abs(x.points - count.get(x.seat)!) < 1e-9);
        else assert.ok(format === 'holdem' || format === 'omaha');
      }
      for (const p of live(h)) {
        assert.ok(p.lock);
        assert.equal(new Set(p.alloc).size, format === 'omaha' ? 2 : p.hole.length);
        assert.ok(p.alloc.every((x) => p.hole.includes(x)));
      }
    }
  }
});
