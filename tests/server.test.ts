/**
 * Plays real hands through a real server: separate logins, separate WebSocket connections, a real database.
 * Uses TEST_DATABASE_URL when it is set, otherwise an embedded database in a temporary folder.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import pg from 'pg';
import WebSocket from 'ws';

const PORT = 4100 + Math.floor(Math.random() * 800);
const URL_ = `http://127.0.0.1:${PORT}`;
const env = {
  ...process.env, PORT: String(PORT), GAME_PACE: '0', RATE_LIMITS: 'off', NODE_ENV: 'production', PUBLIC_URL: '',
  DATABASE_URL: process.env.TEST_DATABASE_URL ?? '', DATA_DIR: mkdtempSync(join(tmpdir(), 'poker-')),
};
let server: ChildProcess;

async function boot(port = PORT, pace = '0'): Promise<void> {
  server = spawn('node', ['server/src/index.ts'], { env: { ...env, PORT: String(port), GAME_PACE: pace }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  server.stderr!.on('data', (d) => { log += d; process.stderr.write(d); });
  for (let i = 0; i < 150; i++) {
    if (server.exitCode !== null) throw new Error(`Server stopped: ${log}`);
    if (await fetch(`http://127.0.0.1:${port}/healthz`).then((r) => r.ok, () => false)) return;
    await sleep(100);
  }
  throw new Error('Server did not start');
}
const stop = (signal: NodeJS.Signals) => new Promise<void>((ok) => { server.once('exit', () => ok()); server.kill(signal); });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => T | Promise<T>, what: string, ms = 15_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** One person: their own login cookie and their own live connection. */
class Person {
  name: string;
  cookie = '';
  id = '';
  ws: WebSocket | null = null;
  state: any = null;
  roomId = '';
  bot = false;
  /** When set, the bot plays this instead of a random action. */
  play: ((s: any) => [string, number?] | null) | null = null;
  errors: string[] = [];
  leaks: string[] = [];
  seen = 0;
  chat: any[] = [];
  private n = 0;
  private waiting = new Map<number, (m: any) => void>();
  private acted = '';
  constructor(name: string) { this.name = name; }

  async api(method: string, path: string, body?: object): Promise<any> {
    const r = await this.raw(method, path, body);
    const data: any = await r.json();
    if (!r.ok) throw Object.assign(new Error(data.error), { status: r.status });
    return data;
  }
  async raw(method: string, path: string, body?: object): Promise<Response> {
    const r = await fetch(`${URL_}/api${path}`, { method, headers: { 'content-type': 'application/json', cookie: this.cookie }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const set = r.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0]!;
    return r;
  }
  async signUp(): Promise<this> {
    const r = await this.api('POST', '/register', { username: `${this.name}_${randomUUID().slice(0, 6)}`, name: this.name, password: 'correct-horse' });
    this.id = r.user.id;
    return this;
  }
  async connect(roomId: string): Promise<this> {
    this.roomId = roomId;
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie: this.cookie } });
    this.ws.on('message', (raw) => this.receive(raw.toString()));
    await new Promise<void>((ok, no) => { this.ws!.once('open', ok); this.ws!.once('error', no); });
    await this.send({ t: 'join', roomId });
    return this;
  }
  send(m: object): Promise<any> {
    const id = ++this.n;
    return new Promise((ok, no) => {
      this.waiting.set(id, (r) => (r.t === 'error' ? no(new Error(r.error)) : ok(r)));
      this.ws!.send(JSON.stringify({ ...m, id }));
    });
  }
  private receive(raw: string): void {
    const m = JSON.parse(raw);
    if (m.id && this.waiting.has(m.id)) { this.waiting.get(m.id)!(m); this.waiting.delete(m.id); return; }
    if (m.t === 'chat') this.chat.push(m.message);
    if (m.t !== 'state') return;
    this.state = m;
    this.seen++;
    this.inspect(m, raw);
    if (this.bot) setImmediate(() => this.takeTurn());
  }
  /** Look at every message as a cheat would: nothing in it may reveal a card this person should not know. */
  private inspect(m: any, raw: string): void {
    if (/"(deck|burns|deckPos|hole_cards)":\s*\[/.test(raw)) this.leaks.push('deck or burn cards sent');
    if (/"(allocations|alloc)":/.test(raw)) this.leaks.push('card arrangements sent');
    for (const p of m.hand?.players ?? []) {
      const open = m.hand.result?.type === 'showdown' || m.hand.status === 'third';
      if (p.userId !== this.id && p.pick !== null && m.hand.result?.type !== 'showdown') this.leaks.push(`${p.name}'s Omaha choice`);
      if (p.userId === this.id || p.cards === null) continue;
      if (!open || p.folded) this.leaks.push(`${p.name}'s cards at ${m.hand.street}`);
    }
  }
  takeTurn(): void {
    const { hand, you } = this.state;
    if (you.mustLock && this.ws && this.locks) {
      if (this.acted === `${hand.id}:lock`) return;
      this.acted = `${hand.id}:lock`;
      this.send({ t: 'lock', handId: hand.id, cards: this.choose() }).catch((e) => this.errors.push(e.message));
      return;
    }
    // Move cards around now and then while the hand is being played.
    if (you.arrange === 'swap' && this.locks && Math.random() < 0.15) this.send({ t: 'arrange', handId: hand.id, cards: this.choose() }).catch((e) => /locked|over|folded/.test(e.message) || this.errors.push(e.message));
    if (!you.legal || !this.ws) return;
    const turn = `${hand.id}:${hand.turnId}`;
    if (this.acted === turn) return;
    this.acted = turn;
    const l = you.legal;
    let move = this.play ? this.play(this.state) : undefined;
    if (move === null) { this.acted = ''; return; }
    if (!move) {
      const r = Math.random();
      if (r < 0.12 && !l.check) move = ['fold'];
      else if (r < 0.35 && l.raise) move = ['raise', Math.random() < 0.8 ? l.raise.min : l.raise.min + Math.floor(Math.random() * (l.raise.max - l.raise.min + 1))];
      else if (r > 0.96 && l.allIn) move = ['allin'];
      else move = [l.check ? 'check' : 'call'];
    }
    this.send({ t: 'act', turnId: hand.turnId, type: move[0], amount: move[1] }).catch((e) => this.errors.push(e.message));
  }
  /** Set to false for a person who never confirms their cards. */
  locks = true;
  get mine(): any { return this.state.hand.players.find((p: any) => p.userId === this.id); }
  /** A random valid allocation: two cards in Omaha, otherwise all of them in some order. */
  choose(): string[] {
    const cards = [...this.mine.cards].sort(() => Math.random() - 0.5);
    return this.state.hand.format === 'omaha' ? cards.slice(0, 2) : cards;
  }
  get seat(): any { return this.state?.seats.find((s: any) => s?.userId === this.id) ?? null; }
}

const key = () => randomUUID();
const settings = { smallBlind: 5, bigBlind: 10, startingStack: 1000, minBuyIn: 500, maxBuyIn: 2000, approveBuyIns: false, maxPlayers: 4 };

async function room(people: Person[], config: object = {}): Promise<string> {
  const host = people[0]!;
  const { roomId } = await host.api('POST', '/rooms', { name: 'Friday game', joinPolicy: 'link', config: { ...settings, ...config } });
  const { invites } = await host.api('GET', `/rooms/${roomId}`);
  const token = invites[0].url.split('/join/')[1];
  for (const p of people.slice(1)) assert.equal((await p.api('POST', `/invites/${token}/join`, {})).status, 'active');
  await host.api('POST', `/rooms/${roomId}/session/start`);
  for (const p of people) await p.connect(roomId);
  return roomId;
}
const group = (...names: string[]) => Promise.all(names.map((n) => new Person(n).signUp()));
const closeAll = (people: Person[]) => people.forEach((p) => { p.bot = false; p.ws?.close(); });

before(() => boot(), { timeout: 60_000 });
after(() => stop('SIGTERM'));

describe('accounts and rooms', () => {
  test('sign up, sign in, wrong password, and recovery code', async () => {
    const p = new Person('Mira');
    const username = `mira_${randomUUID().slice(0, 6)}`;
    const { recoveryCode } = await p.api('POST', '/register', { username, name: 'Mira', password: 'first-password' });
    await assert.rejects(new Person('x').api('POST', '/register', { username: username.toUpperCase(), name: 'Copy', password: 'first-password' }), /taken/);
    await assert.rejects(new Person('x').api('POST', '/login', { username, password: 'wrong-password' }), /wrong/);
    const next = await new Person('x').api('POST', '/recover', { username, code: recoveryCode, password: 'second-password' });
    assert.notEqual(next.recoveryCode, recoveryCode);
    await assert.rejects(p.api('GET', '/rooms'), /Sign in/, 'recovery signs every device out');
    assert.equal((await new Person('x').api('POST', '/login', { username, password: 'second-password' })).user.name, 'Mira');
  });

  test('approval and password rooms, revoked links, and outsiders', async () => {
    const [host, guest, stranger] = await group('Host', 'Guest', 'Stranger');
    const { roomId } = await host!.api('POST', '/rooms', { name: 'Closed room', joinPolicy: 'approval' });
    let token = (await host!.api('GET', `/rooms/${roomId}`)).invites[0].url.split('/join/')[1];
    assert.equal((await guest!.api('POST', `/invites/${token}/join`, {})).status, 'pending');
    await assert.rejects(guest!.api('GET', `/rooms/${roomId}`), /not found/);
    await assert.rejects(guest!.connect(roomId), /not a member/);
    await host!.api('POST', `/rooms/${roomId}/members/${guest!.id}`, { action: 'approve' });
    assert.equal((await guest!.api('GET', `/rooms/${roomId}`)).admin, false);

    await host!.api('PATCH', `/rooms/${roomId}`, { joinPolicy: 'password', password: 'sesame' });
    await assert.rejects(stranger!.api('POST', `/invites/${token}/join`, { password: 'guess' }), /password is wrong/);
    await host!.api('DELETE', `/rooms/${roomId}/invites/${token}`);
    await assert.rejects(stranger!.api('POST', `/invites/${token}/join`, { password: 'sesame' }), /no longer works/);
    token = (await host!.api('POST', `/rooms/${roomId}/invites`)).url.split('/join/')[1];
    assert.equal((await stranger!.api('POST', `/invites/${token}/join`, { password: 'sesame' })).status, 'active');
    closeAll([guest!]);
  });

  test('players cannot use admin functions', async () => {
    const people = await group('Host', 'Player');
    const roomId = await room(people);
    const p = people[1]!;
    await people[0]!.send({ t: 'sit', seat: 0, amount: 1000, key: key() });
    for (const [method, path, body] of [
      ['POST', '/session/close', {}], ['POST', '/session/pause', {}], ['PATCH', '/settings', { bigBlind: 2 }], ['PATCH', '', { name: 'Mine now' }], ['POST', '/invites', {}],
      ['POST', '/corrections/chips', { userId: p.id, amount: 5000, reason: 'because', key: key() }], ['GET', '/audit', undefined], ['POST', `/members/${p.id}`, { action: 'make_admin' }],
      ['POST', '/session/cash-out', { userId: people[0]!.id }],
    ] as const) await assert.rejects(p.api(method, `/rooms/${roomId}${path}`, body), /Only a room admin/, path);
    closeAll(people);
  });

  test('requests from another website are refused', async () => {
    const r = await fetch(`${URL_}/api/login`, { method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 403);
  });
});

describe('four friends playing on separate connections', () => {
  for (const [format, config] of [
    ['holdem', { structure: 'NL' }], ['omaha', { structure: 'PL' }], ['twotwo', { structure: 'NL' }], ['worldcup', { structure: 'PL' }], ['lines', { structure: 'NL' }],
  ] as const) {
    test(`${format}: 40 hands, private cards stay private, every chip accounted for`, { timeout: 120_000 }, async () => {
      const people = await group('Asha', 'Bilal', 'Chitra', 'Dev');
      const roomId = await room(people, { format, ...config });
      let bought = 0;
      for (const [i, p] of people.entries()) {
        await p.send({ t: 'sit', seat: i, amount: 1000, key: key() });
        bought += 1000;
      }
      people.forEach((p) => { p.bot = true; p.takeTurn(); });
      const host = people[0]!;
      const hole = { holdem: 2, omaha: 4, twotwo: 6, worldcup: 7, lines: 6 }[format];
      await until(async () => {
        for (const p of people) {
          const s = p.seat;
          if (s && s.stack === 0 && !s.pending && (!p.state.hand || p.state.hand.status === 'complete' || !p.state.hand.players.some((x: any) => x.userId === p.id && !x.folded))) {
            await p.send({ t: 'chips', amount: 500, key: key() }).then(() => (bought += 500), () => {});
          }
        }
        return (host.state.hand?.number ?? 0) > 40;
      }, '40 hands', 90_000);
      for (const p of people) {
        assert.deepEqual(p.leaks, []);
        assert.deepEqual(p.errors, []);
        const me = p.state.hand.players.find((x: any) => x.userId === p.id);
        if (me) assert.equal(me.cards.length, hole);
      }
      assert.deepEqual(host.state.hand.boards.map((b: any) => b.slots), { holdem: [5], omaha: [5], twotwo: [5, 5, 5], worldcup: [5, 1, 2], lines: [5, 5, 5] }[format]);

      await host.api('POST', `/rooms/${roomId}/session/close`);
      await until(() => host.state.session === null, 'the session to close');
      const { sessions } = await host.api('GET', `/rooms/${roomId}`);
      const l = await host.api('GET', `/rooms/${roomId}/ledger?session=${sessions[0].id}`);
      assert.deepEqual(l.reconciliation, { issued: bought, cashedOut: bought, inPlay: 0, difference: 0, balanced: true });
      assert.equal(l.players.reduce((s: number, p: any) => s + p.net, 0), 0);
      for (const p of l.players) {
        assert.equal(p.net, p.cash_outs - p.buy_ins);
        assert.equal(p.buy_ins, p.initial_buy_in + p.rebuys + p.add_ons + p.corrections);
      }
      const { hands } = await host.api('GET', `/rooms/${roomId}/hands`);
      const d = await people[1]!.api('GET', `/hands/${hands[0].id}`);
      assert.equal(d.hand.format, format);
      for (const p of d.players) if (!p.shown && p.user_id !== people[1]!.id) assert.equal(p.cards, null, 'history hides folded cards');
      assert.equal(d.pots.reduce((s: number, x: any) => s + x.amount, 0), d.hand.pot);
      if (format === 'twotwo') {
        // Either one player was ahead after two boards, or there was a third round with five cards and everyone in it known.
        let swept = 0, third = 0;
        for (const { id, result_type } of hands) {
          const x = await host.api('GET', `/hands/${id}`);
          if (result_type !== 'showdown') continue;
          for (const s of x.pots) {
            const score = x.hand.details.points[s.pot];
            assert.equal(s.board, -1);
            assert.ok(s.winners.every((w: any) => score[w.userId] === Math.max(...Object.values<number>(score))));
            if (Math.abs(Object.values<number>(score).reduce((a, b) => a + b, 0) - 2) < 1e-9) { swept++; assert.equal(s.winners.length, 1); continue; }
            third++;
            assert.equal(x.boards[2].length, 5);
            assert.ok(s.winners.every((w: any) => x.hand.details.third.includes(w.userId)));
          }
          if (!x.hand.details.third) assert.equal(x.boards[2] ?? null, null, 'no third board unless it is needed');
          assert.ok(x.hand.details.boards[0].winners.length && x.hand.details.boards[1].hand);
        }
        assert.ok(swept > 0 && third > 0, `${swept} won outright, ${third} went to a third round`);
      }
      if (format === 'worldcup' || format === 'lines') {
        for (const { id, result_type } of hands) {
          const x = await host.api('GET', `/hands/${id}`);
          if (result_type !== 'showdown') continue;
          for (const s of x.pots) {
            const score = x.hand.details.points[s.pot] as Record<string, number>;
            const best = Math.max(...Object.values(score));
            assert.ok(Math.abs(Object.values(score).reduce((a, b) => a + b, 0) - 3) < 1e-9, 'three games, three points');
            assert.deepEqual(s.winners.map((w: any) => w.userId).sort(), Object.keys(score).filter((u) => score[u] === best).sort());
          }
        }
      }
      // Every showdown in the history has each player's locked cards, when they were locked, and how.
      let shown = 0;
      for (const { id, result_type } of hands) {
        const x = await host.api('GET', `/hands/${id}`);
        for (const p of x.players) {
          assert.equal('allocation' in p, false);
          if (result_type !== 'showdown' || p.folded) { assert.equal(p.locked_at, null); continue; }
          shown++;
          assert.equal(p.locked_by, format === 'holdem' ? 'automatic' : 'player');
          assert.ok(Date.parse(p.locked_at) <= Date.parse(x.hand.ended_at) + 50);
          assert.equal(new Set(p.cards).size, hole);
          if (format === 'omaha') assert.ok(p.pick.length === 2 && p.pick.every((c: string) => p.cards.includes(c)));
        }
      }
      assert.ok(shown > 10, `only ${shown} showdowns`);
      closeAll(people);
    });
  }

  test('a ten is always 0 in Closest To, whatever an older page or saved room says', async () => {
    const people = await group('Host', 'Asha');
    const host = people[0]!;
    const roomId = await room(people, { format: 'worldcup', autoDeal: false, tenRule: 'ten' });
    assert.equal('tenRule' in host.state.config, false);
    const saved = await host.api('PATCH', `/rooms/${roomId}/settings`, { tenRule: 'ten', turnSeconds: 40 });
    assert.equal('tenRule' in saved.config, false);
    for (const [i, p] of people.entries()) await p.send({ t: 'sit', seat: i, amount: 1000, key: key() });
    people.forEach((p) => { p.bot = true; p.play = (s) => (s.you.legal.check ? ['check'] : ['call']); });
    // Deal until the target itself is a ten, which used to read 1110.
    for (let n = 1; n < 200; n++) {
      await host.send({ t: 'deal' });
      const h = await until(() => host.state.hand?.number === n && host.state.hand.status === 'complete' && host.state.hand, 'the hand');
      const ten = h.boards[1].cards[0][0] === 'T';
      if (ten) assert.equal(h.boards[1].target, '000');
      for (const p of h.players) {
        const worth = (x: string) => ({ A: 1, T: 0, J: 0, Q: 0, K: 0 } as Record<string, number>)[x[0]!] ?? Number(x[0]);
        const [a, b, t] = [...p.cards.slice(2, 4), h.boards[1].cards[0]].map(worth) as [number, number, number];
        const off = Math.min(Math.abs(a * 10 + b - t * 11), Math.abs(b * 10 + a - t * 11));
        assert.match(p.hands[1].name, off ? new RegExp(`off by ${off}$`) : /exact$/);
      }
      if (ten) { closeAll(people); return; }
      await until(async () => (await host.api('GET', `/rooms/${roomId}/hands`)).hands[0]?.number === n, 'the record');
    }
    throw new Error('No ten in 200 hands');
  });

  test('a fifth seat is refused in 2-2 Texas, and so is switching to it with five seated', async () => {
    const people = await group('A1', 'B1', 'C1', 'D1', 'E1');
    const roomId = await room(people, { maxPlayers: 6, autoDeal: false });
    for (const [i, p] of people.entries()) await p.send({ t: 'sit', seat: i, amount: 1000, key: key() });
    await assert.rejects(people[0]!.api('PATCH', `/rooms/${roomId}/settings`, { format: 'twotwo' }), /seats up to 4/);
    await assert.rejects(people[0]!.api('PATCH', `/rooms/${roomId}/settings`, { format: 'twotwo', maxPlayers: 4 }), /5 players are seated/);
    await people[4]!.send({ t: 'stand' });
    await people[0]!.api('PATCH', `/rooms/${roomId}/settings`, { format: 'twotwo', maxPlayers: 4 });
    await assert.rejects(people[4]!.send({ t: 'sit', seat: 4, amount: 1000, key: key() }), /not available/);
    await people[4]!.send({ t: 'chat', body: 'Dealer, save me a seat' });
    await until(() => people[0]!.chat.length === 1, 'chat');
    closeAll(people);
  });
});

describe('locking cards before the showdown', () => {
  /** Sit everyone down, deal one hand and check it to the river. */
  async function toTheLock(people: Person[], format: string, config: object = {}): Promise<string> {
    const roomId = await room(people, { format, structure: format === 'omaha' ? 'PL' : 'NL', autoDeal: false, ...config });
    for (const [i, p] of people.entries()) await p.send({ t: 'sit', seat: i, amount: 1000, key: key() });
    people.forEach((p) => { p.bot = true; p.locks = false; p.play = (s) => (s.you.legal.check ? ['check'] : ['call']); });
    await people[0]!.send({ t: 'deal' });
    await until(() => people.every((p) => p.state.hand?.status === 'locking'), 'the lock');
    return roomId;
  }

  for (const format of ['omaha', 'twotwo', 'worldcup', 'lines'] as const) {
    test(`${format}: review, lock, LOCKED status, and no way to change afterwards`, { timeout: 30_000 }, async () => {
      const people = await group('Host', 'Asha', 'Ravi');
      const [host, asha, ravi] = people as [Person, Person, Person];
      const roomId = await toTheLock(people, format);
      const handId = host.state.hand.id;
      for (const p of people) {
        assert.equal(p.state.you.mustLock, true);
        assert.ok(p.state.hand.lockMs > 25_000 && p.state.hand.lockTotalMs === 30_000, 'the timer is 30 seconds unless the room changes it');
      }
      // Another player's cards, a card twice and too few cards are refused.
      const cards = asha.choose();
      for (const bad of [cards.slice(1), [...cards.slice(1), cards[1]!], [...cards.slice(1), ravi.mine.cards[0]], [...cards.slice(1), 'Zz']]) {
        await assert.rejects(asha.send({ t: 'lock', handId, cards: bad }), /cards/i);
      }
      // Moving cards is private: nobody else hears about it.
      const seen = [host.seen, ravi.seen];
      await asha.send({ t: 'arrange', handId, cards });
      await sleep(80);
      assert.deepEqual([host.seen, ravi.seen], seen);
      assert.deepEqual(format === 'omaha' ? asha.mine.pick : asha.mine.cards, cards);

      await asha.send({ t: 'lock', handId, cards });
      await until(() => host.state.hand.players.find((p: any) => p.userId === asha.id).locked, 'the LOCKED status');
      assert.equal(host.state.hand.status, 'locking');
      assert.equal(asha.state.you.arrange, null);
      await assert.rejects(asha.send({ t: 'arrange', handId, cards: [...cards].reverse() }), /locked for this hand/);
      await assert.rejects(asha.send({ t: 'lock', handId, cards: [...cards].reverse() }), /locked for this hand/);
      // An admin has no way to touch someone else's cards: the message only ever acts on the sender.
      const ashaNow = JSON.stringify(asha.mine);
      await host.send({ t: 'lock', handId, cards: host.choose(), userId: ravi.id, seat: 2 } as object);
      assert.equal(host.mine.locked, true);
      assert.equal(ravi.mine.locked, false);
      assert.equal(JSON.stringify(asha.mine), ashaNow);

      await ravi.send({ t: 'lock', handId, cards: ravi.choose() });
      await until(() => host.state.hand.status === 'complete', 'the showdown');
      await assert.rejects(asha.send({ t: 'arrange', handId, cards }), /locked|over/);
      assert.deepEqual(people.flatMap((p) => p.leaks), []);
      await until(async () => (await host.api('GET', `/rooms/${roomId}/hands`)).hands.length, 'the hand record');
      const saved = (await ravi.api('GET', `/hands/${handId}`)).players.find((p: any) => p.user_id === asha.id);
      assert.deepEqual(format === 'omaha' ? saved.pick : saved.cards, cards);
      assert.equal(saved.locked_by, 'player');
      closeAll(people);
    });
  }

  /** Play 2-2 Texas hands until the two Omaha boards have different winners. */
  async function toTheThirdRound(people: Person[]): Promise<string> {
    const host = people[0]!;
    const roomId = await room(people, { format: 'twotwo', autoDeal: false });
    for (const [i, p] of people.entries()) await p.send({ t: 'sit', seat: i, amount: 1000, key: key() });
    people.forEach((p) => { p.bot = true; p.play = (s) => (s.you.legal.check ? ['check'] : ['call']); });
    for (let n = 0; n < 60; n++) {
      await host.send({ t: 'deal' });
      const h = await until(() => ['third', 'complete'].includes(host.state.hand?.status) && host.state.hand.number > n && host.state.hand, 'the end of the hand');
      if (h.status === 'third') return roomId;
      await until(async () => (await host.api('GET', `/rooms/${roomId}/hands`)).hands.length > n, 'the hand record');
    }
    throw new Error('Sixty hands without a third round');
  }

  test('2-2 Texas third round: a new board street by street, no betting, paid only at the end, and safe through a restart', { timeout: 60_000 }, async () => {
    await stop('SIGTERM');
    await boot(PORT, '0.25');
    try {
      const people = await group('Host', 'Asha', 'Ravi');
      const [host, asha] = people as [Person, Person, Person];
      const roomId = await toTheThirdRound(people);
      const handId = host.state.hand.id;
      const chips = () => host.state.hand.players.reduce((s: number, p: any) => s + p.stack, 0);
      assert.ok(host.state.hand.third.length >= 2);
      assert.deepEqual(host.state.hand.boards.map((b: any) => b.cards.length), [5, 5, 0]);
      assert.equal(host.state.hand.result, null);
      assert.equal(chips(), 2970, 'the pot has not been paid');
      for (const p of people) {
        assert.equal(p.state.you.legal, null);
        assert.equal(p.state.you.arrange, null);
        await assert.rejects(p.send({ t: 'act', turnId: p.state.hand.turnId, type: 'check' }), /turn/);
        await assert.rejects(p.send({ t: 'arrange', handId, cards: p.choose() }), /locked/);
        await assert.rejects(p.send({ t: 'lock', handId, cards: p.choose() }), /locked/);
      }
      const flop = await until(() => host.state.hand.boards[2].cards.length === 3 && host.state.hand, 'the third flop');
      await sleep(120);
      await stop('SIGKILL');
      await boot(PORT, '0.25');
      for (const p of people) { p.state = null; await p.connect(roomId); }
      assert.equal(asha.state.hand.id, handId);
      assert.equal(asha.state.hand.status, 'third');
      assert.deepEqual(asha.state.hand.third, flop.third);
      assert.deepEqual(asha.state.hand.boards[2].cards.slice(0, 3), flop.boards[2].cards);
      const end = await until(() => host.state.hand.status === 'complete' && host.state.hand, 'the payout');
      assert.equal(end.boards[2].cards.length, 5);
      assert.equal(chips(), 3000);
      assert.equal(end.pots[0].shares[0].board, -1);
      const points = end.pots[0].points.map((x: any) => x.points);
      assert.ok(Math.abs(points.reduce((a: number, b: number) => a + b, 0) - 3) < 1e-9, 'three boards, three points');
      for (const w of end.pots[0].shares[0].winners) assert.equal(end.pots[0].points.find((x: any) => x.seat === w.seat).points, Math.max(...points));
      assert.ok(end.pots[0].shares[0].winners.every((w: any) => flop.third.includes(w.seat)));
      for (const p of end.players) assert.equal(p.hands[2] !== null, flop.third.includes(p.seat));
      const saved = await until(() => host.api('GET', `/hands/${handId}`).catch(() => null), 'the hand record');
      assert.deepEqual(saved.boards[2], end.boards[2].cards);
      assert.deepEqual(saved.hand.details.third.sort(), end.players.filter((p: any) => flop.third.includes(p.seat)).map((p: any) => p.userId).sort());
      assert.deepEqual(people.flatMap((p) => p.leaks), []);
      closeAll(people);
    } finally {
      await stop('SIGTERM');
      await boot();
    }
  });

  test('a hand in progress from before the rules changed is cancelled, with every chip returned', { timeout: 60_000, skip: !process.env.TEST_DATABASE_URL }, async () => {
    const people = await group('Host', 'Asha');
    const [host] = people as [Person, Person];
    const roomId = await room(people, { format: 'twotwo', autoDeal: false });
    for (const [i, p] of people.entries()) await p.send({ t: 'sit', seat: i, amount: 1000, key: key() });
    await host.send({ t: 'deal' });
    const p = await until(() => people.find((x) => x.state.you.legal), 'a turn');
    await p.send({ t: 'act', turnId: p.state.hand.turnId, type: 'call' });
    await sleep(150);
    await stop('SIGKILL');
    const db = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL! });
    await db.connect();
    await db.query(`UPDATE poker.table_states SET state = state #- '{hand,third}' WHERE session_id = (SELECT id FROM poker.game_sessions WHERE room_id = $1)`, [roomId]);
    await boot();
    for (const x of people) { x.state = null; await x.connect(roomId); }
    await until(() => host.state.hand === null, 'the old hand to go');
    assert.deepEqual(people.map((x) => x.seat.stack), [1000, 1000]);
    assert.equal(host.state.paused, false);
    const { rows } = await db.query(`SELECT details FROM poker.audit_log WHERE room_id = $1 AND action = 'hand_cancelled'`, [roomId]);
    assert.deepEqual(rows.map((r) => r.details), [{ hand: 1, reason: 'The rules of this game were updated', automatic: true }]);
    await db.end();
    people.forEach((x) => { x.bot = true; x.play = (st) => (st.you.legal.check ? ['check'] : ['call']); });
    await host.send({ t: 'deal' });
    await until(() => host.state.hand?.number === 2 && host.state.hand.status === 'complete', 'a hand under the new rules');
    await host.api('POST', `/rooms/${roomId}/session/close`);
    const { sessions } = await host.api('GET', `/rooms/${roomId}`);
    assert.equal(sessions[0].cash_outs, 2000);
    closeAll(people);
  });

  test('time runs out: the last arrangement is locked, also for someone who dropped off', { timeout: 40_000 }, async () => {
    const people = await group('Host', 'Asha', 'Ravi');
    const [host, asha, ravi] = people as [Person, Person, Person];
    await toTheLock(people, 'lines', { lockSeconds: 10 });
    const handId = host.state.hand.id;
    const order = asha.choose();
    await asha.send({ t: 'arrange', handId, cards: order });
    const dealt = [...ravi.mine.cards];
    asha.ws!.terminate();
    await host.send({ t: 'lock', handId, cards: host.choose() });
    assert.equal(host.state.hand.status, 'locking', 'the table waits for the others');
    await until(() => host.state.hand.status === 'complete', 'the timer', 13_000);
    const of = (p: Person) => host.state.hand.players.find((x: any) => x.userId === p.id);
    assert.deepEqual([of(asha).cards, of(asha).lockedBy], [order, 'timeout']);
    assert.deepEqual([of(ravi).cards, of(ravi).lockedBy], [dealt, 'timeout']);
    assert.equal(of(host).lockedBy, 'player');
    closeAll(people);
  });

  test('leaving during the lock fixes the cards as they stand, and a cancelled hand still returns every chip', async () => {
    const people = await group('Host', 'Asha');
    const [host, asha] = people as [Person, Person];
    const roomId = await toTheLock(people, 'twotwo');
    const order = asha.choose();
    await asha.send({ t: 'arrange', handId: host.state.hand.id, cards: order });
    assert.equal((await asha.send({ t: 'stand' })).waiting, true);
    await until(() => host.state.hand.players.find((p: any) => p.userId === asha.id).locked, 'the automatic lock');
    await host.send({ t: 'lock', handId: host.state.hand.id, cards: host.choose() });
    await until(() => !asha.seat && host.state.hand.status === 'complete', 'the cash-out');
    assert.deepEqual(host.state.hand.players.find((p: any) => p.userId === asha.id).cards, order);
    await asha.send({ t: 'sit', seat: 1, amount: 1000, key: key() });
    const before = people.map((p) => p.seat.stack);
    await host.send({ t: 'deal' });
    await until(() => host.state.hand.status === 'locking', 'the next lock');
    await host.api('POST', `/rooms/${roomId}/session/cancel-hand`, { reason: 'Misdeal' });
    await until(() => !host.state.hand, 'the hand to go');
    assert.deepEqual(people.map((p) => p.seat.stack), before);
    closeAll(people);
  });
});

describe('ledger', () => {
  test('approval, duplicate requests, limits, add-ons, rebuys, corrections, and the audit trail', { timeout: 60_000 }, async () => {
    const people = await group('Host', 'Asha', 'Ravi');
    const [host, asha, ravi] = people as [Person, Person, Person];
    const roomId = await room(people, { approveBuyIns: true, autoDeal: false, rebuyLimit: 1, minBuyIn: 1000, maxBuyIn: 3000, startingStack: 2000 });
    const at = `/rooms/${roomId}`;
    await host.send({ t: 'sit', seat: 0, amount: 2000, key: key() });
    assert.equal((await asha.send({ t: 'sit', seat: 1, amount: 2000, key: key() })).pending, true);
    assert.equal(asha.seat.stack, 0);
    assert.equal(asha.state.requests.length, 0, 'players do not see the approval list');
    const request = (await until(() => host.state.requests[0], 'the request')).id;
    await host.api('POST', `${at}/requests/${request}`, { approve: true });
    await assert.rejects(host.api('POST', `${at}/requests/${request}`, { approve: true }), /already handled/);
    await until(() => asha.seat.stack === 2000, 'chips');

    // The same request sent twice, as a double tap or a retry would, counts once.
    await host.api('PATCH', `${at}/settings`, { approveBuyIns: false });
    const same = key();
    const twice = await Promise.allSettled([asha.send({ t: 'chips', amount: 400, key: same }), asha.send({ t: 'chips', amount: 400, key: same })]);
    assert.deepEqual(twice.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
    assert.equal(asha.seat.stack, 2400);
    await assert.rejects(asha.send({ t: 'chips', amount: 601, key: key() }), /from 1 to 600/);
    await assert.rejects(ravi.send({ t: 'sit', seat: 2, amount: 999, key: key() }), /from 1,000 to 3,000/);
    await assert.rejects(ravi.send({ t: 'sit', seat: 1, amount: 1000, key: key() }), /took that seat/);

    // Asha moves all-in, loses or wins; play until someone busts, then check the rebuy limit.
    await ravi.send({ t: 'sit', seat: 2, amount: 1000, key: key() });
    await assert.rejects(ravi.send({ t: 'deal' }), /Only an admin or the dealer/);
    people.forEach((p) => { p.bot = true; p.play = (s) => (s.you.legal.allIn ? ['allin'] : [s.you.legal.check ? 'check' : 'call']); });
    let busted: Person | undefined;
    for (let i = 0; i < 60 && !busted; i++) {
      const n = host.state.hand?.number ?? 0;
      await host.send({ t: 'deal' });
      await until(() => host.state.hand?.number > n && host.state.hand.status === 'complete' && host.state.you.canDeal !== undefined, 'the hand');
      await sleep(60);
      busted = [asha, ravi].find((p) => p.seat.stack === 0);
      if (host.seat.stack === 0) { await host.send({ t: 'chips', amount: 1000, key: key() }); break; }
    }
    people.forEach((p) => { p.bot = false; });
    if (busted) {
      await busted.send({ t: 'chips', amount: 1000, key: key() });
      const { transactions } = await host.api('GET', `${at}/transactions?player=${busted.id}`);
      assert.equal(transactions[0].kind, 'rebuy');
    }

    // A correction changes the buy-in and the chips together, and leaves a trail.
    const before = ravi.seat.stack;
    await assert.rejects(host.api('POST', `${at}/corrections/chips`, { userId: ravi.id, amount: 200, reason: '', key: key() }), /reason/);
    await host.api('POST', `${at}/corrections/chips`, { userId: ravi.id, amount: 200, reason: 'Counted wrong at the start', key: key() });
    assert.equal((await until(() => ravi.seat.stack === before + 200 && ravi.seat, 'the correction')).stack, before + 200);

    await host.api('POST', `${at}/session/close`);
    const { sessions } = await host.api('GET', at);
    const sid = sessions[0].id;
    const l1 = await host.api('GET', `${at}/ledger?session=${sid}`);
    assert.ok(l1.reconciliation.balanced);
    // After closing, a cash-out booked to the wrong person is moved with two matching rows.
    const from = l1.players.find((p: any) => p.cash_outs > 100);
    const to = l1.players.find((p: any) => p.user_id !== from.user_id);
    await host.api('POST', `${at}/corrections/move`, { sessionId: sid, field: 'cash_out', fromId: from.user_id, toId: to.user_id, amount: 100, reason: 'Booked to the wrong player', key: key() });
    const l2 = await host.api('GET', `${at}/ledger?session=${sid}`);
    assert.ok(l2.reconciliation.balanced);
    const net = (l: any, id: string) => l.players.find((p: any) => p.user_id === id).net;
    assert.equal(net(l2, from.user_id), net(l1, from.user_id) - 100);
    assert.equal(net(l2, to.user_id), net(l1, to.user_id) + 100);
    const { entries } = await host.api('GET', `${at}/audit`);
    for (const a of ['session_started', 'buy_in_approved', 'chips_corrected', 'session_closed', 'ledger_moved', 'settings_changed']) assert.ok(entries.some((e: any) => e.action === a), a);

    // Reports open and agree with the ledger.
    const x = await host.raw('GET', `${at}/report.xlsx?session=${sid}`);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await x.arrayBuffer());
    const sheet = wb.getWorksheet('Player ledger')!;
    const rows = sheet.getSheetValues().filter((r: any) => r?.[1] === 'Total') as any[];
    assert.equal(rows[0][6].result, l2.reconciliation.issued);
    assert.deepEqual(wb.worksheets.map((w) => w.name), ['Player ledger', 'Transactions', 'Corrections']);
    const pdf = Buffer.from(await (await asha.raw('GET', `${at}/report.pdf`)).arrayBuffer());
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');

    for (const period of ['session', 'week', 'month', 'all']) {
      const b = await ravi.api('GET', `${at}/leaderboard?period=${period}`);
      assert.equal(b.players.length, 3);
      assert.equal(b.players.reduce((s: number, p: any) => s + p.net, 0), 0);
      assert.ok(b.players.every((p: any) => p.hands_played > 0 && p.hands_won <= p.hands_played));
    }
    const mine = await asha.api('GET', `/players/${asha.id}`);
    assert.equal(mine.totals.net, net(l2, asha.id));
    const [outsider] = await group('Outsider');
    await assert.rejects(outsider!.api('GET', `/players/${asha.id}`), /not found/);
    closeAll(people);
  });

  test('chips bought and seats left during a hand wait for it to finish', async () => {
    const people = await group('Host', 'Asha', 'Ravi');
    const [host, asha, ravi] = people as [Person, Person, Person];
    const roomId = await room(people, { autoDeal: false });
    for (const [i, p] of people.entries()) await p.send({ t: 'sit', seat: i, amount: 1000, key: key() });
    await host.send({ t: 'deal' });
    await until(() => asha.state.hand?.status === 'betting', 'a hand');
    await asha.send({ t: 'chips', amount: 300, key: key() });
    assert.equal(asha.seat.pending, 300);
    assert.equal((await ravi.send({ t: 'stand' })).waiting, true);
    assert.ok(ravi.seat.leaving);
    [host, asha].forEach((p) => { p.bot = true; p.play = (s) => [s.you.legal.check ? 'check' : 'call']; p.takeTurn(); });
    await until(() => host.state.hand.status === 'complete' && !ravi.seat && asha.seat.pending === 0, 'the hand to settle');
    const { sessions } = await host.api('GET', `/rooms/${roomId}`);
    const l = await host.api('GET', `/rooms/${roomId}/ledger?session=${sessions[0].id}`);
    assert.ok(l.reconciliation.balanced);
    assert.equal(l.players.find((p: any) => p.user_id === ravi.id).in_play, 0);
    closeAll(people);
  });

  test('a cancelled hand returns every chip', async () => {
    const people = await group('Host', 'Asha');
    const roomId = await room(people, { autoDeal: false });
    for (const [i, p] of people.entries()) await p.send({ t: 'sit', seat: i, amount: 1000, key: key() });
    await people[0]!.send({ t: 'deal' });
    await until(() => people[0]!.state.hand?.status === 'betting', 'a hand');
    await people[0]!.api('POST', `/rooms/${roomId}/session/cancel-hand`, { reason: 'Misdeal' });
    await until(() => !people[0]!.state.hand, 'the hand to go');
    assert.deepEqual(people.map((p) => p.seat.stack), [1000, 1000]);
    closeAll(people);
  });
});

describe('dropped connections and restarts', () => {
  test('a player who reconnects gets the same cards back', async () => {
    const people = await group('Host', 'Asha');
    const roomId = await room(people, { format: 'worldcup', autoDeal: false });
    for (const [i, p] of people.entries()) await p.send({ t: 'sit', seat: i, amount: 1000, key: key() });
    await people[0]!.send({ t: 'deal' });
    const asha = people[1]!;
    const cards = (p: Person) => p.state.hand?.players.find((x: any) => x.userId === p.id)?.cards?.join(' ');
    const had = await until(() => cards(asha), 'cards');
    asha.ws!.terminate();
    await until(() => people[0]!.state.seats[1].online === false, 'the host to see the drop');
    asha.state = null;
    await asha.connect(roomId);
    assert.equal(cards(asha), had);
    assert.equal(asha.state.seats[1].online, true);
    closeAll(people);
  });

  for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
    test(`a server restart (${signal}) in the middle of a hand carries on from the same point`, { timeout: 60_000 }, async () => {
      const people = await group('Host', 'Asha', 'Ravi');
      const roomId = await room(people, { format: 'twotwo', autoDeal: false });
      for (const [i, p] of people.entries()) await p.send({ t: 'sit', seat: i, amount: 1000, key: key() });
      await people[0]!.send({ t: 'deal' });
      await until(() => people.every((p) => p.state.hand), 'a hand');
      const now = () => people.find((p) => p.state.you.legal)!;
      for (let i = 0; i < 4; i++) {
        const p = await until(now, 'a turn');
        const t = p.state.hand.turnId;
        await p.send({ t: 'act', turnId: t, type: p.state.you.legal.check ? 'check' : 'call' });
        await assert.rejects(p.send({ t: 'act', turnId: t, type: 'fold' }), /turn/, 'a second tap does nothing');
        await until(() => people.every((q) => q.state.hand.turnId > t), 'everyone to see it');
      }
      const view = (p: Person) => { const h = p.state.hand; return JSON.stringify([h.id, h.street, h.turnId, h.toAct, h.pot, h.boards.map((b: any) => b.cards), h.players.map((x: any) => [x.stack, x.cards])]); };
      const was = people.map(view);
      await sleep(150);
      await stop(signal);
      await boot();
      for (const p of people) { p.state = null; await p.connect(roomId); }
      assert.deepEqual(people.map(view), was);
      people.forEach((p) => { p.bot = true; p.takeTurn(); });
      await until(() => people[0]!.state.hand.status === 'complete', 'the hand to finish');
      await people[0]!.api('POST', `/rooms/${roomId}/session/close`);
      const { sessions } = await people[0]!.api('GET', `/rooms/${roomId}`);
      assert.equal(sessions[0].status, 'closed');
      assert.equal(sessions[0].cash_outs, 3000);
      closeAll(people);
    });
  }

  test('a restart during the lock keeps who has locked and every arrangement', { timeout: 60_000 }, async () => {
    const people = await group('Host', 'Asha', 'Ravi');
    const [host, asha, ravi] = people as [Person, Person, Person];
    const roomId = await room(people, { format: 'worldcup', autoDeal: false });
    for (const [i, p] of people.entries()) await p.send({ t: 'sit', seat: i, amount: 1000, key: key() });
    people.forEach((p) => { p.bot = true; p.locks = false; p.play = (s) => (s.you.legal.check ? ['check'] : ['call']); });
    await host.send({ t: 'deal' });
    await until(() => people.every((p) => p.state.hand?.status === 'locking'), 'the lock');
    const handId = host.state.hand.id;
    await host.send({ t: 'lock', handId, cards: host.choose() });
    const order = asha.choose();
    await asha.send({ t: 'arrange', handId, cards: order });
    await sleep(150);
    await stop('SIGKILL');
    await boot();
    for (const p of people) { p.state = null; await p.connect(roomId); }
    assert.equal(host.mine.locked, true);
    assert.deepEqual(asha.mine.cards, order);
    await assert.rejects(host.send({ t: 'arrange', handId, cards: host.choose() }), /locked for this hand/);
    await asha.send({ t: 'lock', handId, cards: order });
    await ravi.send({ t: 'lock', handId, cards: ravi.choose() });
    await until(() => host.state.hand.status === 'complete', 'the showdown');
    closeAll(people);
  });

  test('an update starts the new server first, and it waits for the old one to hand over', { timeout: 60_000, skip: !process.env.TEST_DATABASE_URL }, async () => {
    const people = await group('Host', 'Asha');
    const roomId = await room(people, { autoDeal: false });
    for (const [i, p] of people.entries()) await p.send({ t: 'sit', seat: i, amount: 1000, key: key() });
    await people[0]!.send({ t: 'deal' });
    const hand = (await until(() => people[0]!.state.hand, 'a hand')).id;
    const old = server;
    await boot(PORT + 1000);
    const next = server;
    const early = new WebSocket(`ws://127.0.0.1:${PORT + 1000}/ws`, { headers: { cookie: people[0]!.cookie } });
    await new Promise((ok) => early.once('open', ok));
    let got: any = null;
    early.on('message', (m) => { const x = JSON.parse(m.toString()); if (x.t === 'state') got = x; });
    early.send(JSON.stringify({ t: 'join', id: 1, roomId }));
    await sleep(1500);
    assert.equal(got, null, 'the new server leaves the table alone while the old one runs it');
    server = old;
    await stop('SIGTERM');
    await until(() => got, 'the new server to take over');
    assert.equal((got as any).hand.id, hand);
    early.close();
    closeAll(people);
    server = next;
    await stop('SIGTERM');
    await boot();
  });

  test('a player who runs out of time is checked or folded, and sits out after dropping off', { timeout: 40_000 }, async () => {
    const people = await group('Host', 'Asha');
    await room(people, { autoDeal: false, turnSeconds: 10 });
    for (const [i, p] of people.entries()) await p.send({ t: 'sit', seat: i, amount: 1000, key: key() });
    await people[0]!.send({ t: 'deal' });
    const slow = await until(() => people.find((p) => p.state.you.legal), 'a turn');
    const other = people.find((p) => p !== slow)!;
    slow.ws!.close();
    await until(() => other.state.hand.status === 'complete', 'the timeout', 14_000);
    assert.equal(other.state.hand.players.find((x: any) => x.userId === slow.id).folded, true);
    assert.equal(other.state.seats.find((s: any) => s?.userId === slow.id).away, true);
    closeAll(people);
  });
});
