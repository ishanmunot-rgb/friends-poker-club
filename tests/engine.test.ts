import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { cardStr, parseCards, shuffledDeck, type Card } from '../server/src/engine/cards.ts';
import { bestAny, bestExactlyTwo, describe as nameOf, score5 } from '../server/src/engine/evaluator.ts';
import { burnsPerStreet, cardsNeeded, dealtBoards, FORMATS, maxPlayers, type DeckMode, type Format, type Structure } from '../server/src/engine/formats.ts';
import { applyAction, arrangeCards, createHand, currentHands, IllegalAction, legalActions, live, lockCards, potTotal, stepRunout, upgradeHand, type Hand } from '../server/src/engine/hand.ts';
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
    dealtBoards(format).forEach((board, i) => {
      if (i < burns) deck.push(spare.pop()!);
      deck.push(...b[i]!.splice(0, board.deal[street]));
    });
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
    else if (h.status === 'runout') stepRunout(h);
    else act(h, legalActions(h, h.toAct!)!.check ? 'check' : 'call');
  }
};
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
      assert.equal(dealt.length, cardsNeeded('twotwo', mode, n));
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
  // Seat 0 is best on Omaha 1, seat 1 on Omaha 2, seat 2 on Texas.
  const boards = ['Ah 7d 9c 3s 2h', 'Kh 8d 5c 4s Jd', 'Qh 6d Tc 9s 3d'];
  const holes = ['As Ad 2c 3c 4c 5d', 'Jc Th Ks Kd 2s 4h', '8c 5s 6c 9h Qs Qd'];

  test('six private cards each, two for every board, and three separate boards', () => {
    const h = start({ format: 'twotwo', stacks: [100, 100, 100], holes, boards });
    assert.ok(h.players.every((p) => p.hole.length === 6));
    assert.equal(h.boards.length, 3);
    checkDown(h);
    assert.deepEqual(h.boards.map((b) => b.map(cardStr).join(' ')), boards);
    const all = [...h.players.flatMap((p) => p.hole), ...h.boards.flat(), ...h.burns];
    assert.equal(new Set(all).size, 3 * 6 + 15 + 9);
    assert.equal(h.burns.length, 9);
    // Each board's best hand uses exactly two of that board's own pair and three of its own community cards.
    FORMATS.twotwo.boards.forEach((spec, b) => {
      for (const p of h.players) {
        const five = h.result!.hands[p.seat]![b]!.cards;
        assert.equal(five.filter((x) => p.hole.slice(...spec.hole).includes(x)).length, 2);
        assert.equal(five.filter((x) => h.boards[b]!.includes(x)).length, 3);
      }
    });
  });
  test('the Texas board also needs exactly two private cards', () => {
    // A royal flush on the Texas board does not play: two private cards must be used.
    const h = start({ format: 'twotwo', stacks: [100, 100], holes: ['2c 3c 4c 5c 7h 7d', '2d 3d 4d 5d 8h 9h'], boards: ['6c 7c 8c Jd Qd', '6h 9c 9s Jc Qc', 'As Ks Qs Js Ts'] });
    checkDown(h);
    assert.notEqual(h.result!.boards[2]!.handName, 'Royal flush');
  });
  test('one betting decision per street covers all three boards', () => {
    const h = start({ format: 'twotwo', stacks: [100, 100, 100], holes, boards });
    act(h, 'call'); act(h, 'call'); act(h, 'check');
    const streets: string[] = [];
    while (h.status === 'betting') {
      streets.push(h.street);
      assert.deepEqual(h.boards.map((b) => b.length), Array(3).fill({ flop: 3, turn: 4, river: 5 }[h.street as 'flop']));
      act(h, 'check'); act(h, 'check'); act(h, 'check');
    }
    assert.deepEqual(streets, ['flop', 'turn', 'river']);
    assert.equal(h.log.filter((l) => l.type === 'check').length, 1 + 9);
  });
  test('the pot is divided in three and each board pays its own winner', () => {
    const h = start({ format: 'twotwo', stacks: [100, 100, 100], holes, boards });
    act(h, 'raise', 30); act(h, 'call'); act(h, 'call');
    checkDown(h);
    assert.equal(h.result!.pots[0]!.amount, 90);
    assert.deepEqual(h.result!.boards.map((b) => [b.amount, b.winners]), [
      [30, [{ seat: 0, amount: 30 }]], [30, [{ seat: 1, amount: 30 }]], [30, [{ seat: 2, amount: 30 }]],
    ]);
    assert.deepEqual(stacks(h), [100, 100, 100]);
  });
  test('the same player can win two or three boards', () => {
    const two = start({ format: 'twotwo', stacks: [100, 100], holes: ['As Ad Ks Kd 4h 5h', 'Jc Th 2s 7c Qs Qd'], boards });
    checkDown(two);
    assert.deepEqual(two.result!.boards.map((b) => b.winners.map((w) => w.seat)), [[0], [0], [1]]);
    const three = start({ format: 'twotwo', stacks: [99, 99], holes: ['As Ad Ks Kd Qs Qd', 'Jc Th 2s 7c 4h 5h'], boards });
    act(three, 'allin'); act(three, 'call');
    checkDown(three);
    assert.deepEqual(stacks(three), [198, 0]);
  });
  test('rounding: a pot of 100 gives 34, 33 and 33', () => {
    const h = start({ format: 'twotwo', stacks: [50, 50], holes: ['As Ad 2c 7s 4h 5h', 'Jc Th Ks Kd Qs Qd'], boards });
    act(h, 'allin'); act(h, 'call');
    checkDown(h);
    assert.deepEqual(h.result!.boards.map((b) => b.amount), [34, 33, 33]);
    assert.deepEqual(stacks(h), [34, 66]);
  });
  test('a tied board splits only its own third', () => {
    const h = start({ format: 'twotwo', stacks: [60, 60], holes: ['As Kd Kc 2s Qs 2d', 'Ac Ks 7h 6h Jc 4h'], boards: ['Qh Jd Tc 4s 5s', 'Kh 8d 5c 3s Jh', 'Qd 6d Td 9s 3d'] });
    act(h, 'allin'); act(h, 'call');
    checkDown(h);
    assert.deepEqual(h.result!.boards[0]!.winners, [{ seat: 1, amount: 20 }, { seat: 0, amount: 20 }]);
    assert.deepEqual(h.result!.boards[1]!.winners, [{ seat: 0, amount: 40 }]);
    assert.equal(sum(stacks(h)), 120);
  });
  test('side pots are each divided in three among their own eligible players', () => {
    // Seat 0 is all-in for 30 and best on every board, so it takes the main pot only. Seat 1 is best of the rest on two boards.
    const h = start({
      format: 'twotwo', stacks: [30, 90, 90],
      holes: ['As Ad Ks Kd Qs Qd', '9d 9h 8h 8c 4h 7h', 'Jc Th 2s 7c 6s 6h'], boards,
    });
    act(h, 'allin'); act(h, 'allin'); act(h, 'call');
    checkDown(h);
    const [main, side] = h.result!.pots;
    assert.deepEqual([main!.amount, side!.amount], [90, 120]);
    assert.deepEqual([main!.eligible, side!.eligible], [[0, 1, 2], [1, 2]]);
    assert.deepEqual(main!.shares.map((s) => [s.amount, s.winners[0]!.seat]), [[30, 0], [30, 0], [30, 0]]);
    assert.deepEqual(side!.shares.map((s) => [s.amount, s.winners[0]!.seat]), [[40, 1], [40, 1], [40, 2]]);
    assert.deepEqual(stacks(h), [90, 80, 40]);
  });
  test('a folded player cannot win any board, and their chips stay in the pot', () => {
    const h = start({ format: 'twotwo', stacks: [100, 100, 100], holes, boards });
    act(h, 'call'); act(h, 'call'); act(h, 'check'); // 6 in the pot
    act(h, 'bet', 10); act(h, 'call'); act(h, 'fold'); // seat 0, best on Omaha 1, folds
    checkDown(h);
    assert.equal(h.result!.hands[0], undefined);
    assert.ok(h.result!.boards.every((b) => b.winners.every((w) => w.seat !== 0)));
    assert.equal(h.result!.pots[0]!.amount, 26);
    assert.equal(h.players[0]!.stack, 98);
  });
  test('all-in before the flop runs out all three boards together', () => {
    const h = start({ format: 'twotwo', stacks: [40, 40, 40, 40] });
    act(h, 'allin'); act(h, 'allin'); act(h, 'allin'); act(h, 'allin');
    assert.equal(h.status, 'runout');
    for (const n of [3, 4, 5]) {
      stepRunout(h);
      assert.deepEqual(h.boards.map((b) => b.length), [n, n, n]);
    }
    stepRunout(h);
    assert.equal(h.status, 'locking');
    lockAll(h);
    assert.equal(h.status, 'complete');
    assert.equal(sum(stacks(h)), 160);
  });
});

describe('Closest To', () => {
  const close = (hole: string, target: string, rules: ClosestRules = { ten: 'ten' }) => bestClosest(c(hole), c(target), rules)!.name;
  test('card values: ace 1, face value to ten, jack queen king 0', () => {
    assert.equal(close('7s 7h', '7d'), '777, exact');
    assert.equal(close('As Ah', 'Ad'), '111, exact');
    assert.equal(close('Js Qh', 'Kd'), '000, exact');
    assert.equal(close('Ts Th', 'Td'), '1110, exact');
  });
  test('the target card is the first digit and the two private cards follow in the best order', () => {
    assert.equal(close('7s 8h', '7d'), '778, off by 1');
    assert.equal(close('8h 7s', '7d'), '778, off by 1');
    assert.equal(close('Ks 7h', '7d'), '770, off by 7');
    assert.equal(close('6s 9h', '7d'), '769, off by 8');
    assert.equal(close('As 2h', '5d'), '521, off by 34');
    assert.equal(close('Ts 7h', '7d'), '780, off by 3');
    assert.equal(close('Ts 7h', '7d', { ten: 'zero' }), '770, off by 7');
  });
  test('the smallest difference wins, above or below the target', () => {
    const score = (hole: string) => bestClosest(c(hole), c('7d'), { ten: 'ten' })!.score;
    assert.ok(score('7s 9h') > score('7h 4s')); // 779 is 2 away, 774 is 3 away
    assert.equal(score('7s 8h'), score('7h 6s')); // 778 and 776 tie
  });
  test('matches a brute-force check for every pair and target', () => {
    const v = (x: number) => ((x >> 2) === 12 ? 1 : (x >> 2) > 8 ? 0 : (x >> 2) + 2);
    for (let t = 0; t < 52; t += 4) for (let a = 1; a < 52; a++) for (let b = a + 1; b < 52; b++) {
      if (a === t || b === t) continue;
      const want = Math.min(Math.abs(v(a) * 10 + v(b) - v(t) * 11), Math.abs(v(b) * 10 + v(a) - v(t) * 11));
      assert.equal(-bestClosest([a, b], [t], { ten: 'ten' })!.score, want);
    }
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
  test('each game uses only its own cards and pays its own third', () => {
    const h = deal([100, 100, 100]);
    act(h, 'raise', 30); act(h, 'call'); act(h, 'call');
    checkDown(h);
    assert.deepEqual(h.result!.boards.map((b) => [b.amount, b.winners, b.handName]), [
      [30, [{ seat: 0, amount: 30 }], 'Three Aces'],
      [30, [{ seat: 1, amount: 30 }], '777, exact'],
      [30, [{ seat: 2, amount: 30 }], 'Trail of Eights'],
    ]);
  });
  test('one player can win all three games', () => {
    const h = start({ format: 'worldcup', stacks: [60, 60], holes: ['As Ad 7s 7h 8h 8c 4d', 'Jh Th 2c 3c Jc 9d 6h'], boards });
    act(h, 'allin'); act(h, 'call');
    checkDown(h);
    assert.deepEqual(stacks(h), [120, 0]);
  });
  test('a tied Closest To splits that third only', () => {
    const h = start({ format: 'worldcup', stacks: [61, 61], holes: ['As Ad 7s 8h 8c Td 2h', 'Jh Th 7h 8d Jc 9d 9h'], boards });
    act(h, 'allin'); act(h, 'call');
    checkDown(h);
    const b = h.result!.boards[1]!;
    assert.equal(b.handName, '778, off by 1');
    assert.deepEqual(h.result!.boards.map((x) => x.amount), [41, 41, 40]);
    assert.deepEqual(b.winners, [{ seat: 1, amount: 21 }, { seat: 0, amount: 20 }]);
    assert.equal(sum(stacks(h)), 122);
  });
  test('side pots: an all-in player can only win thirds of the main pot', () => {
    const h = deal([30, 90, 90]);
    act(h, 'allin'); act(h, 'allin'); act(h, 'call');
    checkDown(h);
    const [main, side] = h.result!.pots;
    assert.deepEqual([main!.amount, side!.amount, side!.eligible], [90, 120, [1, 2]]);
    assert.equal(h.result!.payouts[0], 30);
    assert.ok(side!.shares.every((s) => s.winners.every((w) => w.seat !== 0)));
    assert.equal(sum(stacks(h)), 210);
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
  const board = 'Ah Kd 9c 5h 2s';
  // As dealt: seat 0 has aces on line 1, seat 1 has kings on line 2, seat 2 has nines on line 3.
  const holes = ['As Ad 7c 8d 3c Jc', '7d 8c Ks Kh 3d 6c', 'Jh Th Qc Jd 9s 9h'];
  const deal = (st: number[]) => start({ format: 'lines', stacks: st, holes, boards: [board] });

  test('six private cards, one shared board of five, one burn per street', () => {
    const h = deal([100, 100, 100]);
    assert.ok(h.players.every((p) => p.hole.length === 6));
    checkDown(h);
    assert.deepEqual(h.boards.map((b) => b.map(cardStr).join(' ')), [board]);
    assert.equal(h.burns.length, 3);
    const all = [...h.players.flatMap((p) => p.hole), ...h.boards.flat(), ...h.burns];
    assert.equal(new Set(all).size, 18 + 5 + 3);
  });
  test('seven players fit one deck and an eighth does not', () => {
    assert.equal(maxPlayers('lines', 'standard'), 7);
    assert.throws(() => start({ format: 'lines', stacks: Array<number>(8).fill(100) }), /One deck cannot serve 8/);
    const h = start({ format: 'lines', stacks: Array<number>(7).fill(100) });
    checkDown(h);
    assert.equal(new Set(h.deck.slice(0, h.deckPos)).size, 50);
  });
  test('each line uses exactly its two cards with three from the shared board, and pays a third', () => {
    const h = deal([100, 100, 100]);
    act(h, 'raise', 30); act(h, 'call'); act(h, 'call');
    checkDown(h);
    assert.deepEqual(h.result!.boards.map((b) => [b.amount, b.winners, b.handName]), [
      [30, [{ seat: 0, amount: 30 }], 'Three Aces'], [30, [{ seat: 1, amount: 30 }], 'Three Kings'], [30, [{ seat: 2, amount: 30 }], 'Three Nines'],
    ]);
    FORMATS.lines.boards.forEach((spec, b) => {
      for (const p of h.players) {
        const five = h.result!.hands[p.seat]![b]!.cards;
        assert.equal(five.filter((x) => p.alloc.slice(...spec.hole).includes(x)).length, 2);
        assert.equal(five.filter((x) => h.boards[0]!.includes(x)).length, 3);
      }
    });
  });
  test('moving a pair to another line changes who wins it, until the lock', () => {
    const h = deal([100, 100, 100]);
    act(h, 'raise', 30); act(h, 'call'); act(h, 'call');
    arrangeCards(h, 0, c('3c Jc As Ad 7c 8d'), 5); // aces move from line 1 to line 2
    while (h.status === 'betting') act(h, 'check');
    lockAll(h);
    assert.deepEqual(h.result!.boards[1]!.winners, [{ seat: 0, amount: 30 }]);
    assert.ok(h.result!.boards[0]!.winners.every((w) => w.seat !== 0));
  });
  test('side pots and folded players', () => {
    const h = deal([30, 90, 90]);
    act(h, 'allin'); act(h, 'allin'); act(h, 'call');
    checkDown(h);
    assert.deepEqual(h.result!.pots.map((p) => [p.amount, p.eligible]), [[90, [0, 1, 2]], [120, [1, 2]]]);
    assert.equal(h.result!.payouts[0], 30);
    assert.equal(sum(stacks(h)), 210);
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
      assert.equal(h.status, 'complete');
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
    assert.deepEqual(currentHands(t, 0), ['Three Kings', 'Three Aces', 'Three Queens']);
    lockAll(t);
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

  test('a hand saved by the version before locking carries on', () => {
    const h: any = start({ format: 'twotwo', stacks: [100, 100] });
    delete h.allocations;
    for (const p of h.players) { delete p.alloc; delete p.lock; }
    const back: Hand = JSON.parse(JSON.stringify(h));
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
      for (const p of live(h)) {
        assert.ok(p.lock);
        assert.equal(new Set(p.alloc).size, format === 'omaha' ? 2 : p.hole.length);
        assert.ok(p.alloc.every((x) => p.hole.includes(x)));
      }
    }
  }
});
