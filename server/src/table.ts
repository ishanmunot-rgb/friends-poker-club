import { randomInt, randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';
import type { User } from './auth.ts';
import { config as env } from './config.ts';
import { db, type Db } from './db/index.ts';
import { cardStr, parseCard, shuffledDeck, type Card } from './engine/cards.ts';
import { showNumber, targetNumber } from './engine/closest.ts';
import { boardSize, FORMATS, maxPlayers } from './engine/formats.ts';
import {
  applyAction, arrangeCards, createHand, currentHands, dealtUnderOldRules, gameCards, IllegalAction, legalActions, live, lockCards, potTotal, stepRunout, stepThird,
  upgradeHand,
  type ActionType, type BoardResult, type Hand, type HandPlayer,
} from './engine/hand.ts';
import { buildPots } from './engine/pots.ts';
import { AppError, forbidden, notFound } from './errors.ts';
import { addTransaction, audit, reconcile, type TxKind } from './ledger.ts';
import { configSchema, deckInfo, fullConfig, type RoomConfig } from './room-config.ts';

const SEATS = 9;

interface Seat {
  seat: number;
  userId: string;
  /** Chips at the start of the current hand; the hand itself tracks chips while it is being played. */
  stack: number;
  /** Chips bought during a hand, added when it ends. */
  pending: number;
  away: boolean;
  leaving: boolean;
  timeouts: number;
}
interface SessionInfo {
  id: string;
  number: number;
  startedAt: number;
}
interface State {
  seats: (Seat | null)[];
  buttonSeat: number;
  hand: Hand | null;
  handStartedAt: number;
  handNumber: number;
  /** True once the finished hand is in the database. */
  handSaved: boolean;
  paused: boolean;
  /** Admin who asked to close the session while a hand was running. */
  closingBy: string | null;
}
export interface Member {
  userId: string;
  name: string;
  avatar: number;
  role: 'owner' | 'admin' | 'player';
}
interface Request {
  id: string;
  userId: string;
  amount: number;
}
type GameEvent = { k: string; seat?: number; amount?: number; text?: string };

export interface Client {
  ws: WebSocket;
  user: User;
}

const freshState = (): State => ({
  seats: Array<Seat | null>(SEATS).fill(null), buttonSeat: -1, hand: null, handStartedAt: 0, handNumber: 0, handSaved: true, paused: false, closingBy: null,
});

/** One live poker table per room. Every change runs through `run`, one at a time, so two clicks can never collide. */
export class Table {
  readonly roomId: string;
  roomName: string;
  config: RoomConfig;
  members: Map<string, Member>;
  session: SessionInfo | null = null;
  requests: Request[] = [];
  private s: State = freshState();
  private clients = new Set<Client>();
  private queue: Promise<unknown> = Promise.resolve();
  private saving: Promise<void> = Promise.resolve();
  private dirty = false;
  private events: GameEvent[] = [];
  private timer: NodeJS.Timeout | null = null;
  private turnEndsAt = 0;
  private lockEndsAt = 0;
  private nextHandAt = 0;
  private stopped = false;

  constructor(roomId: string, roomName: string, config: RoomConfig, members: Member[]) {
    this.roomId = roomId;
    this.roomName = roomName;
    this.config = config;
    this.members = new Map(members.map((m) => [m.userId, m]));
  }

  // ------------------------------------------------------------------ loading and saving

  static async load(roomId: string): Promise<Table> {
    const [room] = await db.query('SELECT name, config FROM poker.rooms WHERE id = $1', [roomId]);
    if (!room) throw notFound('That room');
    const t = new Table(roomId, room.name, fullConfig(room.config), await loadMembers(roomId));
    const [live] = await db.query(
      `SELECT s.id, s.number, s.started_at, ts.state FROM poker.game_sessions s LEFT JOIN poker.table_states ts ON ts.session_id = s.id
       WHERE s.room_id = $1 AND s.status = 'live'`, [roomId]);
    if (live) {
      t.session = { id: live.id, number: live.number, startedAt: new Date(live.started_at).getTime() };
      if (live.state) t.s = live.state;
      if (t.s.hand && dealtUnderOldRules(t.s.hand)) void t.run(() => t.returnOldHand());
      else if (t.s.hand) upgradeHand(t.s.hand);
      t.requests = (await db.query(`SELECT id, user_id, amount FROM poker.buy_in_requests WHERE session_id = $1 AND status = 'pending' ORDER BY created_at`, [live.id]))
        .map((r) => ({ id: r.id, userId: r.user_id, amount: r.amount }));
      void t.run(() => t.schedule());
    }
    return t;
  }

  /** Run one change at a time. */
  run<T>(fn: () => Promise<T> | T): Promise<T> {
    const result = this.queue.then(async () => {
      if (this.stopped) throw new AppError('The server is restarting. Try again in a moment', 503);
      return fn();
    });
    this.queue = result.catch(() => {});
    return result;
  }

  /** Save the table in the background. Only the latest state matters, so quick changes share one write. */
  private save(): void {
    if (!this.session || this.dirty) return;
    this.dirty = true;
    this.saving = this.saving.then(async () => {
      for (let wait = 500; this.dirty && this.session; wait = Math.min(wait * 2, 10_000)) {
        this.dirty = false;
        try {
          await this.writeState(db, this.s);
        } catch (e) {
          console.error(`Saving table ${this.roomId} failed, retrying:`, (e as Error).message);
          this.dirty = true;
          await new Promise((r) => setTimeout(r, wait));
        }
      }
    });
  }

  private async writeState(q: Db, s: State): Promise<void> {
    await q.query(
      `INSERT INTO poker.table_states (session_id, state) VALUES ($1, $2)
       ON CONFLICT (session_id) DO UPDATE SET state = EXCLUDED.state, updated_at = now()`, [this.session!.id, JSON.stringify(s)]);
  }

  /** A change that touches chips: ledger rows and the table are written in one transaction, and only then applied here. */
  private async commit(change: (next: State, q: Db) => Promise<void>): Promise<void> {
    await this.saving;
    const next = structuredClone(this.s);
    await db.tx(async (q) => {
      await change(next, q);
      await this.writeState(q, next);
    });
    this.s = next;
  }

  async stop(): Promise<void> {
    await this.run(() => {
      this.clearTimer();
      this.stopped = true;
    }).catch(() => {});
    await this.saving;
    for (const c of this.clients) c.ws.close(1012, 'restart');
  }

  // ------------------------------------------------------------------ helpers

  private seatOf(userId: string): Seat | null {
    return this.s.seats.find((x) => x?.userId === userId) ?? null;
  }
  isAdmin(userId: string): boolean {
    const r = this.members.get(userId)?.role;
    return r === 'owner' || r === 'admin';
  }
  private needAdmin(userId: string): void {
    if (!this.isAdmin(userId)) throw forbidden();
  }
  private needSession(): SessionInfo {
    if (!this.session) throw new AppError('No session is running. An admin needs to start one');
    return this.session;
  }
  private get playing(): boolean {
    return Boolean(this.s.hand && this.s.hand.status !== 'complete');
  }
  private inHand(userId: string): boolean {
    return this.playing && this.s.hand!.players.some((p) => p.userId === userId);
  }
  isSeated(userId: string): Promise<boolean> {
    return this.run(() => Boolean(this.seatOf(userId)));
  }
  seatedCount(): number {
    return this.s.seats.filter(Boolean).length;
  }
  /** An amount as this room shows it. */
  private cash(n: number): string {
    return `${n < 0 ? '-' : ''}${this.config.unit === 'inr' ? '₹' : ''}${Math.abs(n).toLocaleString('en-IN')}`;
  }
  private name(userId: string): string {
    return this.members.get(userId)?.name ?? 'Player';
  }
  private ready(): Seat[] {
    return this.s.seats.filter((x): x is Seat => Boolean(x && x.stack > 0 && !x.away && !x.leaving));
  }
  private get timeUp(): boolean {
    return Boolean(this.session && this.config.sessionMinutes > 0 && Date.now() >= this.session.startedAt + this.config.sessionMinutes * 60_000);
  }
  private note(text: string): void {
    this.events.push({ k: 'note', text });
  }

  // ------------------------------------------------------------------ session

  async startSession(actorId: string): Promise<void> {
    await this.run(async () => {
      this.needAdmin(actorId);
      if (this.session) throw new AppError('A session is already running');
      const row = await db.tx(async (q) => {
        const [s] = await q.query(
          `INSERT INTO poker.game_sessions (room_id, number, started_by)
           SELECT $1, COALESCE(MAX(number), 0) + 1, $2 FROM poker.game_sessions WHERE room_id = $1 RETURNING id, number, started_at`, [this.roomId, actorId]);
        await audit(q, { roomId: this.roomId, sessionId: s!.id, actorId, action: 'session_started', details: { number: s!.number } });
        return s!;
      });
      this.session = { id: row.id, number: row.number, startedAt: new Date(row.started_at).getTime() };
      this.s = freshState();
      this.requests = [];
      this.note(`Session ${row.number} has started`);
      this.save();
      this.broadcast();
    });
  }

  /** Cash everyone out, check the books and close. Waits for the current hand to finish. */
  async closeSession(actorId: string): Promise<{ closed: boolean }> {
    return this.run(async () => {
      this.needAdmin(actorId);
      this.needSession();
      if (this.playing) {
        this.s.closingBy = actorId;
        this.note('The session will close after this hand');
        this.save();
        this.broadcast();
        return { closed: false };
      }
      await this.close(actorId);
      return { closed: true };
    });
  }

  private async close(actorId: string): Promise<void> {
    const session = this.needSession();
    this.clearTimer();
    await this.commit(async (next, q) => {
      for (const seat of next.seats) if (seat) await this.cashOutRow(q, seat, actorId, `close:${session.id}:${seat.userId}`);
      next.seats.fill(null);
      next.hand = null;
      await q.query(`UPDATE poker.buy_in_requests SET status = 'cancelled', decided_at = now() WHERE session_id = $1 AND status = 'pending'`, [session.id]);
      const r = await reconcile(q, session.id);
      if (!r.balanced || r.inPlay !== 0) throw new AppError(`The session is out of balance by ${r.difference}. Nothing was closed`, 409);
      await q.query(`UPDATE poker.game_sessions SET status = 'closed', ended_at = now() WHERE id = $1`, [session.id]);
      await audit(q, { roomId: this.roomId, sessionId: session.id, actorId, action: 'session_closed', details: { ...r } });
    });
    await db.query('DELETE FROM poker.table_states WHERE session_id = $1', [session.id]).catch(() => {});
    this.session = null;
    this.s = freshState();
    this.requests = [];
    this.events.push({ k: 'closed', text: `Session ${session.number} is closed and everyone is cashed out` });
    this.broadcast();
  }

  async setPaused(actorId: string, paused: boolean): Promise<void> {
    await this.run(() => {
      this.needAdmin(actorId);
      this.needSession();
      this.s.paused = paused;
      if (!paused) this.s.closingBy = null;
      this.note(paused ? 'Dealing is paused' : 'Dealing has resumed');
      this.save();
      this.schedule();
      this.broadcast();
    });
  }

  /** Cancel the hand in progress. Every chip goes back to where it started. */
  async voidHand(actorId: string, reason: string): Promise<void> {
    await this.run(async () => {
      this.needAdmin(actorId);
      this.needSession();
      if (!this.playing) throw new AppError('No hand is being played');
      const number = this.s.hand!.number;
      await this.returnHand(actorId, reason, false);
      this.note(`Hand ${number} was cancelled and all chips returned. Dealing is paused`);
      await this.afterHand();
      this.broadcast();
    });
  }

  /** A hand dealt before the rules of its game changed cannot be finished, so its chips go back. */
  private async returnOldHand(): Promise<void> {
    const owner = [...this.members.values()].find((m) => m.role === 'owner')!;
    const number = this.s.hand!.number;
    await this.returnHand(owner.userId, 'The rules of this game were updated', true);
    this.note(`Hand ${number} was cancelled because the rules were updated. All chips were returned`);
    await this.afterHand();
  }

  private async returnHand(actorId: string, reason: string, automatic: boolean): Promise<void> {
    const session = this.needSession();
    this.clearTimer();
    const h = this.s.hand!;
    await this.commit(async (next, q) => {
      await q.query(
        `INSERT INTO poker.hands (id, session_id, number, format, structure, deck_mode, small_blind, big_blind, button_seat, status, pot, started_at, ended_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'void', $10, to_timestamp($11 / 1000.0), now())`,
        [h.id, session.id, h.number, h.format, h.structure, h.deckMode, h.sb, h.bb, h.buttonSeat, potTotal(h), next.handStartedAt]);
      await audit(q, { roomId: this.roomId, sessionId: session.id, actorId, action: 'hand_cancelled', details: { hand: h.number, reason, ...(automatic ? { automatic } : {}) } });
      next.hand = null;
      next.handSaved = true;
      if (!automatic) next.paused = true;
      settle(next);
    });
  }

  // ------------------------------------------------------------------ seats and chips

  async sit(userId: string, seat: number, amount: number, key: string): Promise<{ pending: boolean }> {
    return this.run(async () => {
      this.needSession();
      if (!this.members.has(userId)) throw forbidden('Join the room first');
      if (this.seatOf(userId)) throw new AppError('You are already seated');
      if (!Number.isInteger(seat) || seat < 0 || seat >= this.config.maxPlayers) throw new AppError('That seat is not available');
      if (this.s.seats[seat]) throw new AppError('Someone just took that seat');
      if (this.seatedCount() >= this.config.maxPlayers) throw new AppError('The table is full');
      this.checkAmount(amount, this.config.minBuyIn, this.config.maxBuyIn);
      await this.checkRebuyRules(userId, 0);
      const row: Seat = { seat, userId, stack: 0, pending: 0, away: false, leaving: false, timeouts: 0 };
      if (this.config.approveBuyIns && !this.isAdmin(userId)) {
        this.s.seats[seat] = row;
        try {
          await this.askForChips(userId, amount);
        } catch (e) {
          this.s.seats[seat] = null;
          throw e;
        }
        this.broadcast();
        return { pending: true };
      }
      await this.issue(userId, amount, userId, key, row);
      return { pending: false };
    });
  }

  /** Rebuy or add-on for a seated player. */
  async buyChips(userId: string, amount: number, key: string): Promise<{ pending: boolean }> {
    return this.run(async () => {
      this.needSession();
      const seat = this.seatOf(userId);
      if (!seat) throw new AppError('Take a seat first');
      const have = this.chipsNow(seat);
      if (this.config.maxBuyIn - have <= 0) throw new AppError(`You already have the maximum of ${this.cash(this.config.maxBuyIn)}`);
      this.checkAmount(amount, have > 0 ? 1 : this.config.minBuyIn, this.config.maxBuyIn - have);
      await this.checkRebuyRules(userId, have);
      if (this.config.approveBuyIns && !this.isAdmin(userId)) {
        await this.askForChips(userId, amount);
        this.broadcast();
        return { pending: true };
      }
      await this.issue(userId, amount, userId, key);
      return { pending: false };
    });
  }

  /** Chips a seat has right now, for buy-in limits. */
  private chipsNow(seat: Seat): number {
    const p = this.playing ? this.s.hand!.players.find((x) => x.userId === seat.userId) : undefined;
    return (p ? Math.max(p.stack + p.total, 0) : seat.stack) + seat.pending;
  }

  private checkAmount(amount: number, min: number, max: number): void {
    if (!Number.isSafeInteger(amount)) throw new AppError('Enter a whole number of chips');
    if (amount < min || amount > max) throw new AppError(`Enter an amount from ${this.cash(min)} to ${this.cash(max)}`);
  }

  private async checkRebuyRules(userId: string, have: number): Promise<void> {
    const c = this.config;
    const [n] = await db.query(
      `SELECT COUNT(*) FILTER (WHERE kind = 'initial_buy_in')::int AS first, COUNT(*) FILTER (WHERE kind = 'rebuy')::int AS rebuys
       FROM poker.transactions WHERE session_id = $1 AND user_id = $2`, [this.session!.id, userId]);
    if (n!.first === 0) return;
    if (have > 0) {
      if (!c.allowAddOns) throw new AppError('Add-ons are turned off in this room');
    } else if (c.rebuyLimit !== null && n!.rebuys >= c.rebuyLimit) {
      throw new AppError(c.rebuyLimit === 0 ? 'Rebuys are turned off in this room' : `You have used all ${c.rebuyLimit} rebuys for this session`);
    }
  }

  private async askForChips(userId: string, amount: number): Promise<void> {
    if (this.requests.some((r) => r.userId === userId)) throw new AppError('You already have a buy-in waiting for approval');
    await this.saving;
    const [r] = await db.query('INSERT INTO poker.buy_in_requests (session_id, user_id, amount) VALUES ($1, $2, $3) RETURNING id', [this.session!.id, userId, amount]);
    await this.writeState(db, this.s);
    this.requests.push({ id: r!.id, userId, amount });
    this.events.push({ k: 'request', text: `${this.name(userId)} asks to buy in for ${this.cash(amount)}` });
  }

  async decideRequest(actorId: string, requestId: string, approve: boolean): Promise<void> {
    await this.run(async () => {
      this.needAdmin(actorId);
      const r = this.requests.find((x) => x.id === requestId);
      if (!r) throw new AppError('That request was already handled', 409);
      if (approve) {
        await this.issue(r.userId, r.amount, actorId, `request:${r.id}`, undefined, r.id);
        return;
      }
      await this.commit(async (next, q) => {
        await q.query(`UPDATE poker.buy_in_requests SET status = 'declined', decided_by = $2, decided_at = now() WHERE id = $1`, [r.id, actorId]);
        await audit(q, { roomId: this.roomId, sessionId: this.session!.id, actorId, targetId: r.userId, action: 'buy_in_declined', details: { amount: r.amount } });
        dropIfEmpty(next, r.userId);
      });
      this.requests = this.requests.filter((x) => x !== r);
      this.note(`${this.name(r.userId)}'s buy-in was declined`);
      this.broadcast();
    });
  }

  async cancelRequest(userId: string): Promise<void> {
    await this.run(async () => {
      const r = this.requests.find((x) => x.userId === userId);
      if (!r) return;
      await this.commit(async (next, q) => {
        await q.query(`UPDATE poker.buy_in_requests SET status = 'cancelled', decided_at = now() WHERE id = $1`, [r.id]);
        dropIfEmpty(next, userId);
      });
      this.requests = this.requests.filter((x) => x !== r);
      this.broadcast();
    });
  }

  /** Issue chips: one ledger row, the player's balance and the table, all in one transaction. */
  private async issue(userId: string, amount: number, actorId: string, key: string, newSeat?: Seat, requestId?: string): Promise<void> {
    const session = this.session!;
    const busy = this.inHand(userId);
    let kind: TxKind = 'initial_buy_in';
    await this.commit(async (next, q) => {
      if (newSeat) next.seats[newSeat.seat] = newSeat;
      const seat = next.seats.find((x) => x?.userId === userId);
      if (!seat) throw new AppError('That player has left the table');
      const [before] = await q.query(`SELECT 1 AS yes FROM poker.transactions WHERE session_id = $1 AND user_id = $2 AND kind = 'initial_buy_in'`, [session.id, userId]);
      if (before) kind = seat.stack + seat.pending > 0 ? 'add_on' : 'rebuy';
      await addTransaction(q, { key: `${userId}:${key}`, roomId: this.roomId, sessionId: session.id, userId, kind, amount, createdBy: actorId });
      await q.query(
        `INSERT INTO poker.session_players (session_id, user_id, stack) VALUES ($1, $2, $3)
         ON CONFLICT (session_id, user_id) DO UPDATE SET stack = poker.session_players.stack + EXCLUDED.stack`, [session.id, userId, amount]);
      if (requestId) await q.query(`UPDATE poker.buy_in_requests SET status = 'approved', decided_by = $2, decided_at = now() WHERE id = $1`, [requestId, actorId]);
      if (actorId !== userId) await audit(q, { roomId: this.roomId, sessionId: session.id, actorId, targetId: userId, action: 'buy_in_approved', details: { amount, kind } });
      if (busy) seat.pending += amount;
      else seat.stack += amount;
      seat.away = false;
      seat.timeouts = 0;
    });
    this.requests = this.requests.filter((r) => r.userId !== userId);
    const word = { initial_buy_in: 'bought in for', rebuy: 'rebought for', add_on: 'added' }[kind as 'rebuy'];
    this.events.push({ k: 'chips', seat: this.seatOf(userId)!.seat, text: `${this.name(userId)} ${word} ${this.cash(amount)}${busy ? ', in play from the next hand' : ''}` });
    this.schedule();
    this.broadcast();
  }

  /** Admin fix for the wrong number of chips being issued. Changes the buy-in and the chips at the table together. */
  async correctChips(actorId: string, userId: string, amount: number, reason: string, key: string): Promise<void> {
    await this.run(async () => {
      this.needAdmin(actorId);
      const session = this.needSession();
      const seat = this.seatOf(userId);
      if (!seat) throw new AppError('Chips can only be corrected for a player at the table. Use "Move an entry" for anyone else');
      if (!Number.isSafeInteger(amount) || amount === 0) throw new AppError('Enter how many chips to add or remove');
      if (amount < 0 && this.inHand(userId)) throw new AppError('Wait until this hand is finished before removing chips');
      if (seat.stack + seat.pending + amount < 0) throw new AppError(`${this.name(userId)} only has ${this.cash(seat.stack)} at the table`);
      const busy = this.inHand(userId);
      await this.commit(async (next, q) => {
        const s = next.seats[seat.seat]!;
        if (busy) s.pending += amount;
        else s.stack += amount;
        await addTransaction(q, { key: `${actorId}:${key}`, roomId: this.roomId, sessionId: session.id, userId, kind: 'correction_buy_in', amount, createdBy: actorId, note: reason, correctionId: randomUUID() });
        await q.query('UPDATE poker.session_players SET stack = stack + $3 WHERE session_id = $1 AND user_id = $2', [session.id, userId, amount]);
        await audit(q, { roomId: this.roomId, sessionId: session.id, actorId, targetId: userId, action: 'chips_corrected', details: { amount, reason } });
      });
      this.note(`${this.name(userId)}'s chips were corrected by ${amount > 0 ? '+' : ''}${this.cash(amount)}`);
      this.schedule();
      this.broadcast();
    });
  }

  private async cashOutRow(q: Db, seat: Seat, actorId: string, key: string): Promise<number> {
    const amount = seat.stack + seat.pending;
    const session = this.session!;
    if (amount > 0) {
      await addTransaction(q, { key, roomId: this.roomId, sessionId: session.id, userId: seat.userId, kind: 'cash_out', amount, createdBy: actorId });
      const [r] = await q.query('UPDATE poker.session_players SET stack = stack - $3 WHERE session_id = $1 AND user_id = $2 RETURNING stack', [session.id, seat.userId, amount]);
      if (r?.stack !== 0) throw new AppError('The chip count does not match the ledger. Nothing was cashed out', 409);
    }
    return amount;
  }

  /** Leave the table and cash out. During a hand this happens as soon as the hand ends. */
  async leave(userId: string, actorId = userId): Promise<{ waiting: boolean }> {
    return this.run(async () => {
      if (actorId !== userId) this.needAdmin(actorId);
      const seat = this.seatOf(userId);
      if (!seat) {
        if (actorId !== userId) throw new AppError('That player is not at the table');
        return { waiting: false };
      }
      if (this.inHand(userId)) {
        seat.leaving = true;
        this.save();
        const h = this.s.hand!;
        if (h.status === 'betting' && h.toAct === seat.seat) await this.autoAct();
        else if (h.status === 'locking') await this.afterAction();
        this.broadcast();
        return { waiting: true };
      }
      await this.cashOut([seat], actorId);
      this.schedule();
      this.broadcast();
      return { waiting: false };
    });
  }

  private async cashOut(seats: Seat[], actorId?: string): Promise<void> {
    const pending = this.requests.filter((r) => seats.some((s) => s.userId === r.userId));
    await this.commit(async (next, q) => {
      for (const seat of seats) {
        const s = next.seats[seat.seat]!;
        const by = actorId ?? seat.userId;
        const amount = await this.cashOutRow(q, s, by, `cashout:${randomUUID()}`);
        if (by !== seat.userId) await audit(q, { roomId: this.roomId, sessionId: this.session!.id, actorId: by, targetId: seat.userId, action: 'cashed_out_by_admin', details: { amount } });
        next.seats[seat.seat] = null;
      }
      for (const r of pending) await q.query(`UPDATE poker.buy_in_requests SET status = 'cancelled', decided_at = now() WHERE id = $1`, [r.id]);
    });
    this.requests = this.requests.filter((r) => !pending.includes(r));
    for (const s of seats) this.events.push({ k: 'left', seat: s.seat, text: `${this.name(s.userId)} cashed out ${this.cash(s.stack + s.pending)}` });
  }

  async setAway(userId: string, away: boolean): Promise<void> {
    await this.run(() => {
      const seat = this.seatOf(userId);
      if (!seat) throw new AppError('You are not seated');
      seat.away = away;
      seat.timeouts = 0;
      if (!away) seat.leaving = false;
      this.save();
      this.schedule();
      this.broadcast();
    });
  }

  async setDealer(actorId: string, seat: number): Promise<void> {
    await this.run(() => {
      this.needAdmin(actorId);
      if (!this.s.seats[seat]) throw new AppError('Pick a seat with a player');
      if (this.playing) throw new AppError('Wait until this hand is finished');
      this.s.buttonSeat = this.config.dealerRotation === 'clockwise' ? this.seatBefore(seat) : seat;
      this.note(`${this.name(this.s.seats[seat]!.userId)} deals next`);
      this.save();
      this.broadcast();
    });
  }
  /** With clockwise rotation the button moves on before each hand, so park it one seat earlier. */
  private seatBefore(seat: number): number {
    return (seat + SEATS - 1) % SEATS;
  }

  async updateConfig(actorId: string, patch: unknown): Promise<RoomConfig> {
    return this.run(async () => {
      this.needAdmin(actorId);
      const parsed = configSchema.safeParse({ ...this.config, ...(patch as object) });
      if (!parsed.success) throw new AppError(parsed.error.issues[0]!.message);
      const next = parsed.data;
      if (this.seatedCount() > next.maxPlayers) {
        throw new AppError(`${this.seatedCount()} players are seated and ${FORMATS[next.format].name} with these settings seats ${next.maxPlayers}. Someone needs to leave the table first`);
      }
      const changed = Object.fromEntries(Object.entries(next).filter(([k, v]) => v !== this.config[k as keyof RoomConfig]).map(([k, v]) => [k, [this.config[k as keyof RoomConfig], v]]));
      if (!Object.keys(changed).length) return next;
      await db.tx(async (q) => {
        await q.query('UPDATE poker.rooms SET config = $2 WHERE id = $1', [this.roomId, JSON.stringify(next)]);
        await audit(q, { roomId: this.roomId, sessionId: this.session?.id ?? null, actorId, action: 'settings_changed', details: changed });
      });
      const game = next.format !== this.config.format;
      this.config = next;
      this.note(game ? `Next hand: ${FORMATS[next.format].name}` : 'The game settings changed. They apply from the next hand');
      this.schedule();
      this.broadcast();
      return next;
    });
  }

  async membersChanged(roomName?: string): Promise<void> {
    await this.run(async () => {
      if (roomName) this.roomName = roomName;
      this.members = new Map((await loadMembers(this.roomId)).map((m) => [m.userId, m]));
      for (const c of this.clients) {
        if (!this.members.has(c.user.id)) {
          send(c, { t: 'removed' });
          this.clients.delete(c);
        }
      }
      this.broadcast();
    });
  }

  // ------------------------------------------------------------------ playing

  async act(userId: string, turnId: number, type: ActionType, amount?: number): Promise<void> {
    await this.run(async () => {
      const h = this.s.hand;
      const seat = this.seatOf(userId);
      if (!h || !seat || h.status !== 'betting' || h.toAct !== seat.seat) throw new AppError('It is not your turn', 409);
      if (h.turnId !== turnId) throw new AppError('That turn has already passed', 409);
      seat.timeouts = 0;
      await this.play(seat.seat, type, amount, false);
    });
  }

  private async play(seat: number, type: ActionType, amount: number | undefined, auto: boolean): Promise<void> {
    const h = this.s.hand!;
    const street = h.street;
    const logged = h.log.length;
    try {
      applyAction(h, seat, type, amount, auto);
    } catch (e) {
      if (e instanceof IllegalAction) throw new AppError(e.message);
      throw e;
    }
    const a = h.log[logged]!;
    this.events.push({ k: a.allIn && a.type !== 'fold' ? 'allin' : a.type, seat, amount: a.to });
    if (h.street !== street && h.status !== 'complete') this.events.push({ k: 'street' });
    await this.afterAction();
  }

  /** A player moves their own cards. Nobody else is told, and nobody can do it for them, admins included. */
  async arrange(userId: string, handId: string, cards: string[]): Promise<void> {
    await this.run(() => {
      const [h, seat] = this.ownHand(userId, handId);
      byTheRules(() => arrangeCards(h, seat.seat, toCards(cards), Date.now()));
      this.save();
      for (const c of this.clients) if (c.user.id === userId) send(c, { t: 'state', ...this.view(userId), events: [] });
    });
  }

  /** A player confirms the cards on their screen. From here on they cannot change for this hand. */
  async lock(userId: string, handId: string, cards: string[]): Promise<void> {
    await this.run(async () => {
      const [h, seat] = this.ownHand(userId, handId);
      byTheRules(() => lockCards(h, seat.seat, toCards(cards), 'player', Date.now()));
      this.events.push({ k: 'lock', seat: seat.seat });
      await this.afterAction();
    });
  }

  private ownHand(userId: string, handId: string): [Hand, Seat] {
    const h = this.s.hand;
    const seat = this.seatOf(userId);
    if (!h || h.id !== handId) throw new AppError('That hand is over', 409);
    if (!seat || !h.players.some((p) => p.userId === userId)) throw new AppError('You are not in this hand');
    return [h, seat];
  }

  /** Act for someone who has run out of time or is leaving: check when it is free, otherwise fold. */
  private async autoAct(): Promise<void> {
    const h = this.s.hand!;
    const legal = legalActions(h, h.toAct!)!;
    await this.play(h.toAct!, legal.check ? 'check' : 'fold', undefined, true);
  }

  private async afterAction(): Promise<void> {
    const h = this.s.hand!;
    if (h.status === 'locking') {
      if (this.lockKey !== h.id) this.events.push({ k: 'locking' });
      // Someone on their way out does not hold up the table: their last arrangement is locked as it stands.
      for (const p of live(h)) if (!p.lock && this.s.seats[p.seat]?.leaving) lockCards(h, p.seat, null, 'automatic', Date.now());
    }
    if ((h.status as string) === 'third' && h.boards[2]!.length === 0) this.events.push({ k: 'third' });
    if ((h.status as string) === 'complete') {
      this.events.push({ k: 'win' });
      this.s.handSaved = false;
      this.broadcast();
      await this.finishHand();
      return;
    }
    this.save();
    if (h.status === 'betting' && this.s.seats[h.toAct!]?.leaving) {
      await this.autoAct();
      return;
    }
    this.schedule();
    this.broadcast();
  }

  private async finishHand(): Promise<void> {
    try {
      await this.saveHand();
    } catch (e) {
      console.error(`Saving hand ${this.s.hand?.number} in room ${this.roomId} failed:`, e);
      this.note('The hand could not be saved yet. Trying again before the next deal');
      this.broadcast();
      this.setTimer(3000, () => this.finishHand());
      return;
    }
    await this.afterHand();
    this.broadcast();
  }

  /** Write the whole hand, the new balances and the table in one transaction. */
  private async saveHand(): Promise<void> {
    const h = this.s.hand!;
    const r = h.result!;
    const session = this.session!;
    const byId = (seat: number) => h.players.find((p) => p.seat === seat)!.userId;
    const ready = this.nextHandDelay(h);
    await this.commit(async (next, q) => {
      await q.query(
        `INSERT INTO poker.hands (id, session_id, number, format, structure, deck_mode, small_blind, big_blind, button_seat, status, result_type, pot, started_at, ended_at, details)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'complete', $10, $11, to_timestamp($12 / 1000.0), now(), $13)`,
        [h.id, session.id, h.number, h.format, h.structure, h.deckMode, h.sb, h.bb, h.buttonSeat, r.type, r.pots.reduce((s, p) => s + p.amount, 0), next.handStartedAt,
          JSON.stringify({ boards: r.boards.map((b) => ({ winners: b.winners.map((w) => byId(w.seat)), hand: b.handName })), third: h.third?.players.map(byId) ?? null,
            ...(r.pots[0]?.points ? { points: r.pots.map((p) => Object.fromEntries(p.points!.map((x) => [byId(x.seat), x.points]))) } : {}) })]);
      await q.query(
        `INSERT INTO poker.hand_players (hand_id, user_id, seat, start_stack, end_stack, invested, won, folded, shown, hand_names, allocation, locked_at, locked_by)
         SELECT $1, x.* FROM jsonb_to_recordset($2::jsonb) AS x(user_id uuid, seat smallint, start_stack int, end_stack int, invested int, won int, folded boolean,
           shown boolean, hand_names jsonb, allocation jsonb, locked_at timestamptz, locked_by text)`,
        [h.id, JSON.stringify(h.players.map((p) => ({
          user_id: p.userId, seat: p.seat, start_stack: p.startStack, end_stack: p.stack, invested: p.total, won: r.payouts[p.seat] ?? 0, folded: p.folded,
          shown: Boolean(r.hands[p.seat]), hand_names: r.hands[p.seat]?.map((x) => x && (x.note ? `${x.name} (${x.note})` : x.name)) ?? null,
          allocation: p.lock && allocationByGame(h, p), locked_at: p.lock && new Date(p.lock.at), locked_by: p.lock?.by ?? null,
        })))]);
      await q.query(
        `INSERT INTO poker.card_allocations (hand_id, seq, user_id, action, by, cards, at) SELECT $1, x.* FROM jsonb_to_recordset($2::jsonb)
         AS x(seq smallint, user_id uuid, action text, by text, cards jsonb, at timestamptz)`,
        [h.id, JSON.stringify(h.allocations.map((a, seq) => ({ seq, user_id: a.userId, action: a.action, by: a.by, cards: a.cards.map(cardStr), at: new Date(a.at) })))]);
      await q.query(
        `INSERT INTO poker.cards SELECT $1, x.* FROM jsonb_to_recordset($2::jsonb)
         AS x(position smallint, card char(2), role text, user_id uuid, board smallint, slot smallint)`, [h.id, JSON.stringify(dealtCards(h))]);
      await q.query(
        `INSERT INTO poker.bets SELECT $1, x.* FROM jsonb_to_recordset($2::jsonb)
         AS x(seq smallint, user_id uuid, street text, action text, amount int, to_total int, all_in boolean, auto boolean)`,
        [h.id, JSON.stringify(h.log.map((a, seq) => ({ seq, user_id: a.userId, street: a.street, action: a.type, amount: a.amount, to_total: a.to, all_in: a.allIn, auto: a.auto ?? false })))]);
      const pots = r.pots.flatMap((p, pot) => (p.shares.length ? p.shares : [{ board: 0, amount: p.amount, winners: [{ seat: p.eligible[0]!, amount: p.amount }] }])
        .map((s) => ({ pot, board: s.board, amount: s.amount, eligible: p.eligible.map(byId), winners: s.winners.map((w) => ({ userId: byId(w.seat), amount: w.amount })) })));
      await q.query(
        `INSERT INTO poker.pots SELECT $1, x.* FROM jsonb_to_recordset($2::jsonb) AS x(pot smallint, board smallint, amount int, eligible jsonb, winners jsonb)`, [h.id, JSON.stringify(pots)]);
      for (const p of h.players) {
        const seat = next.seats[p.seat]!;
        if (seat.userId !== p.userId) throw new Error('Seat changed during a hand');
        seat.stack = p.stack;
      }
      settle(next);
      await q.query(
        `UPDATE poker.session_players sp SET stack = x.stack FROM jsonb_to_recordset($2::jsonb) AS x(user_id uuid, stack int)
         WHERE sp.session_id = $1 AND sp.user_id = x.user_id`,
        [session.id, JSON.stringify(next.seats.filter(Boolean).map((s) => ({ user_id: s!.userId, stack: s!.stack })))]);
      await q.query('UPDATE poker.game_sessions SET hands = hands + 1 WHERE id = $1', [session.id]);
      const check = await reconcile(q, session.id);
      if (!check.balanced) throw new Error(`Session out of balance by ${check.difference}`);
      next.handSaved = true;
    });
    this.nextHandAt = Date.now() + ready;
  }

  private nextHandDelay(h: Hand): number {
    const ms = h.result!.type === 'uncontested' ? 3500 : FORMATS[h.format].boards.length > 1 ? 12_000 : 7000;
    return ms * env.pace;
  }

  /** Between hands: cash out players who are leaving, close if asked, and line up the next deal. */
  private async afterHand(): Promise<void> {
    const leaving = this.s.seats.filter((x): x is Seat => Boolean(x?.leaving));
    if (leaving.length) await this.cashOut(leaving);
    if (this.s.closingBy) {
      const by = this.s.closingBy;
      try {
        await this.close(by);
      } catch (e) {
        this.s.closingBy = null;
        this.s.paused = true;
        this.note(e instanceof AppError ? e.message : 'The session could not be closed');
      }
      return;
    }
    this.schedule();
  }

  async dealNow(actorId: string): Promise<void> {
    await this.run(async () => {
      this.needSession();
      const seat = this.seatOf(actorId);
      if (!this.isAdmin(actorId) && !(seat && seat.seat === this.s.buttonSeat)) throw forbidden('Only an admin or the dealer can deal');
      if (this.playing) throw new AppError('A hand is already being played');
      if (this.timeUp) throw new AppError('The session time is up. Extend it in the game settings, or close the session');
      if (this.ready().length < 2) throw new AppError('At least two players need chips to deal');
      this.startHand();
    });
  }

  private startHand(): void {
    this.clearTimer();
    this.compactSeats();
    const players = this.ready();
    const c = this.config;
    const most = maxPlayers(c.format, c.deckMode);
    if (players.length > most) {
      this.s.paused = true;
      this.note(`${FORMATS[c.format].name} seats ${most} and ${players.length} are ready to play. Someone needs to sit out, or change the game`);
      this.save();
      this.broadcast();
      return;
    }
    const button = this.pickButton(players.map((p) => p.seat));
    this.s.buttonSeat = button;
    this.s.handNumber++;
    this.s.handStartedAt = Date.now();
    this.s.handSaved = true;
    this.s.hand = createHand({
      id: randomUUID(), number: this.s.handNumber, format: c.format, structure: c.structure, deckMode: c.deckMode, sb: c.smallBlind, bb: c.bigBlind, buttonSeat: button,
      players: players.map((p) => ({ seat: p.seat, userId: p.userId, name: this.name(p.userId), stack: p.stack })),
      deck: shuffledDeck(),
    });
    this.events.push({ k: 'deal' });
    this.save();
    this.schedule();
    this.broadcast();
  }

  private pickButton(seats: number[]): number {
    const c = this.config;
    if (c.dealerRotation === 'random') return seats[randomInt(seats.length)]!;
    if (c.dealerRotation === 'fixed' && seats.includes(this.s.buttonSeat)) return this.s.buttonSeat;
    if (this.s.buttonSeat < 0) return seats[randomInt(seats.length)]!;
    return seats.find((s) => s > this.s.buttonSeat) ?? seats[0]!;
  }

  /** When the table gets smaller, move players out of the seats that no longer exist. */
  private compactSeats(): void {
    for (let i = this.config.maxPlayers; i < SEATS; i++) {
      const s = this.s.seats[i];
      if (!s) continue;
      const free = this.s.seats.findIndex((x) => !x);
      if (free >= this.config.maxPlayers || free < 0) continue;
      this.s.seats[free] = { ...s, seat: free };
      this.s.seats[i] = null;
      if (this.s.buttonSeat === i) this.s.buttonSeat = free;
    }
  }

  // ------------------------------------------------------------------ timers

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
  private setTimer(ms: number, fn: () => Promise<void> | void): void {
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.run(fn).catch((e) => console.error(`Table ${this.roomId}:`, e));
    }, ms);
  }

  /** Set the one timer this table needs next: a turn, the next street of an all-in, or the next hand. */
  private schedule(): void {
    const h = this.s.hand;
    if (this.playing && h) {
      if (h.status === 'runout') {
        this.setTimer(1600 * env.pace, async () => {
          const now = this.s.hand;
          if (now?.id !== h.id || now.status !== 'runout') return;
          stepRunout(now);
          this.events.push({ k: now.status === 'runout' ? 'street' : 'showdown' });
          await this.afterAction();
        });
        return;
      }
      if (h.status === 'third') {
        // First a moment to see who won each board, then the deciding board street by street.
        this.setTimer((h.boards[2]!.length === 0 ? 3800 : 1900) * env.pace, async () => {
          const now = this.s.hand;
          if (now?.id !== h.id || now.status !== 'third') return;
          stepThird(now);
          if (now.status === 'third') this.events.push({ k: 'street' });
          await this.afterAction();
        });
        return;
      }
      if (h.status === 'locking') {
        if (this.timer && this.lockKey === h.id) return; // one clock for everybody; a lock does not restart it
        this.lockKey = h.id;
        const ms = this.config.lockSeconds * 1000;
        this.lockEndsAt = Date.now() + ms;
        this.setTimer(ms + 500, async () => {
          const now = this.s.hand;
          if (now?.id !== h.id || now.status !== 'locking') return;
          for (const p of live(now)) {
            if (p.lock) continue;
            lockCards(now, p.seat, null, 'timeout', Date.now());
            this.events.push({ k: 'lock', seat: p.seat });
          }
          await this.afterAction();
        });
        return;
      }
      const turn = h.turnId;
      if (this.timer && this.turnKey === `${h.id}:${turn}`) return; // the clock for this turn is already running
      this.turnKey = `${h.id}:${turn}`;
      const ms = this.config.turnSeconds * 1000;
      this.turnEndsAt = Date.now() + ms;
      this.setTimer(ms + 500, async () => {
        if (this.s.hand !== h && this.s.hand?.id !== h.id) return;
        if (this.s.hand.turnId !== turn || this.s.hand.status !== 'betting') return;
        const seat = this.s.seats[this.s.hand.toAct!]!;
        // Two missed turns in a row, or one while disconnected, and the player sits out from the next hand.
        if (++seat.timeouts >= 2 || !this.online(seat.userId)) seat.away = true;
        await this.autoAct();
      });
      return;
    }
    if (h && !this.s.handSaved) {
      this.setTimer(200, () => this.finishHand());
      return;
    }
    this.turnKey = '';
    this.clearTimer();
    if (!this.session) return;
    if (this.config.autoDeal && !this.s.paused && !this.timeUp && this.ready().length >= 2) {
      const at = Math.max(this.nextHandAt, Date.now() + 2500 * env.pace);
      this.nextHandAt = at;
      this.setTimer(at - Date.now(), () => {
        if (!this.playing && !this.s.paused && this.config.autoDeal && !this.timeUp && this.ready().length >= 2) this.startHand();
        else this.broadcast();
      });
    } else this.nextHandAt = 0;
  }
  private turnKey = '';
  private lockKey = '';

  // ------------------------------------------------------------------ connections and what each person may see

  private online(userId: string): boolean {
    for (const c of this.clients) if (c.user.id === userId) return true;
    return false;
  }

  async connect(c: Client): Promise<void> {
    await this.run(async () => {
      if (!this.members.has(c.user.id)) throw forbidden('You are not a member of this room');
      this.clients.add(c);
      const chat = await db.query(
        `SELECT m.id, m.user_id, u.display_name AS name, m.body, m.created_at FROM poker.chat_messages m JOIN poker.users u ON u.id = m.user_id
         WHERE m.room_id = $1 ORDER BY m.id DESC LIMIT 60`, [this.roomId]);
      send(c, { t: 'chat_history', messages: chat.reverse() });
      this.broadcast();
    });
  }
  disconnect(c: Client): void {
    if (this.clients.delete(c)) void this.run(() => this.broadcast()).catch(() => {});
  }

  async chat(user: User, body: string): Promise<void> {
    if (!this.members.has(user.id)) throw forbidden('You are not a member of this room');
    const [m] = await db.query('INSERT INTO poker.chat_messages (room_id, user_id, body) VALUES ($1, $2, $3) RETURNING id, created_at', [this.roomId, user.id, body]);
    for (const c of this.clients) send(c, { t: 'chat', message: { id: m!.id, user_id: user.id, name: this.name(user.id), body, created_at: m!.created_at } });
  }

  private broadcast(): void {
    const events = this.events;
    this.events = [];
    for (const c of this.clients) send(c, { t: 'state', ...this.view(c.user.id), events: events.filter((e) => e.k !== 'request' || this.isAdmin(c.user.id)) });
  }

  /** Everything one person is allowed to see. Other players' cards, burn cards and the deck are never part of it. */
  view(userId: string) {
    const c = this.config;
    const s = this.s;
    const h = s.hand;
    const mine = this.seatOf(userId);
    const admin = this.isAdmin(userId);
    const top = s.seats.reduce((m, x) => (x ? Math.max(m, x.seat + 1) : m), 0);
    return {
      room: { id: this.roomId, name: this.roomName },
      config: c,
      deck: deckInfo(c),
      session: this.session && { ...this.session, endsAt: c.sessionMinutes ? this.session.startedAt + c.sessionMinutes * 60_000 : null, timeUp: this.timeUp, closing: Boolean(s.closingBy) },
      paused: s.paused,
      button: s.buttonSeat,
      seats: Array.from({ length: Math.max(c.maxPlayers, top) }, (_, i) => {
        const x = s.seats[i];
        if (!x) return null;
        const m = this.members.get(x.userId);
        const p = h?.players.find((q) => q.userId === x.userId);
        return {
          seat: i, userId: x.userId, name: m?.name ?? 'Player', avatar: m?.avatar ?? 0, online: this.online(x.userId),
          stack: this.playing && p ? p.stack : x.stack, pending: x.pending, away: x.away, leaving: x.leaving,
          waiting: this.requests.find((r) => r.userId === x.userId)?.amount ?? 0,
        };
      }),
      hand: h && this.handView(h, userId),
      nextHandIn: this.nextHandAt && !this.playing && this.timer ? Math.max(0, this.nextHandAt - Date.now()) : null,
      you: {
        userId, admin, role: this.members.get(userId)?.role ?? 'player', seat: mine?.seat ?? null,
        legal: h && mine && !this.s.seats[mine.seat]?.leaving ? legalActions(h, mine.seat) : null,
        holding: h && mine && h.players.some((p) => p.userId === userId) ? currentHands(h, mine.seat) : [],
        ...this.cardControls(h, mine),
        canDeal: Boolean(this.session) && !this.playing && this.ready().length >= 2 && (admin || mine?.seat === s.buttonSeat),
      },
      requests: admin ? this.requests.map((r) => ({ ...r, name: this.name(r.userId) })) : [],
      watching: [...new Set([...this.clients].map((x) => x.user.id))].filter((id) => !this.seatOf(id)).map((id) => this.name(id)),
    };
  }

  /** What this player may do with their cards right now. */
  private cardControls(h: Hand | null, mine: Seat | null): { arrange: 'swap' | 'pick' | null; mustLock: boolean } {
    const p = h && mine && h.status !== 'complete' ? h.players.find((x) => x.userId === mine.userId) : undefined;
    if (!h || !p || p.folded || p.lock || mine?.leaving) return { arrange: null, mustLock: false };
    const how = FORMATS[h.format].arrange;
    const locking = h.status === 'locking';
    return { arrange: how === 'swap' || (how === 'pick' && locking) ? how : null, mustLock: locking };
  }

  private handView(h: Hand, userId: string) {
    const spec = FORMATS[h.format];
    const done = h.status === 'complete';
    const streetBets = h.players.reduce((n, p) => n + p.committed, 0);
    const pots = done ? [] : buildPots(h.players.map((p) => ({ seat: p.seat, folded: p.folded, total: p.total - p.committed })));
    return {
      id: h.id, number: h.number, format: h.format, formatName: spec.name, structure: h.structure, deckMode: h.deckMode, sb: h.sb, bb: h.bb,
      button: h.buttonSeat, sbSeat: h.sbSeat, bbSeat: h.bbSeat, street: h.street, status: h.status, turnId: h.turnId,
      third: h.third?.players ?? null,
      boards: spec.boards.map((b, i) => ({ key: b.key, label: b.label, hole: b.hole, slots: boardSize(h.format, i), cards: (h.boards[i] ?? []).map(cardStr),
        target: b.key === 'closest' && h.boards[i]![0] !== undefined ? showNumber(targetNumber(h.boards[i]![0], h.rules.ten)) : null, result: boardView(h.result?.boards[i] ?? h.third?.boards[i]) })),
      pot: done ? h.result!.pots.reduce((n, p) => n + p.amount, 0) : potTotal(h),
      gathered: done ? 0 : potTotal(h) - streetBets,
      pots: done ? h.result!.pots.map((p) => ({ amount: p.amount, eligible: p.eligible, shares: p.shares.map((s) => ({ board: s.board, winners: s.winners })), points: p.points ?? null })) : pots,
      currentBet: h.currentBet, toAct: h.toAct,
      turnMs: h.toAct === null ? null : Math.max(0, this.turnEndsAt - Date.now()), turnTotalMs: this.config.turnSeconds * 1000,
      lockMs: h.status === 'locking' ? Math.max(0, this.lockEndsAt - Date.now()) : null, lockTotalMs: this.config.lockSeconds * 1000,
      players: h.players.map((p) => {
        // Only players who reached the showdown have an entry here. In the third round of 2-2 Texas nothing is left to decide, so hands are open.
        const open = h.result?.hands[p.seat] ?? h.third?.hands[p.seat];
        return {
          seat: p.seat, userId: p.userId, name: p.name, stack: p.stack, committed: done ? 0 : p.committed, total: p.total, folded: p.folded, allIn: p.allIn && !done,
          last: p.lastAction, cardCount: p.hole.length,
          cards: p.userId === userId || open ? (spec.arrange === 'swap' ? p.alloc : p.hole).map(cardStr) : null,
          pick: spec.arrange === 'pick' && p.alloc.length === 2 && (p.userId === userId || open) ? p.alloc.map(cardStr) : null,
          locked: Boolean(p.lock), lockedBy: p.lock?.by ?? null,
          hands: open?.map((x) => x && { name: x.name, note: x.note ?? null }) ?? null,
          won: h.result?.payouts[p.seat] ?? 0,
        };
      }),
      result: h.result && { type: h.result.type },
    };
  }
}

/** Move chips bought during the hand into play and clear up empty seats' flags. */
function settle(s: State): void {
  for (const seat of s.seats) {
    if (!seat) continue;
    seat.stack += seat.pending;
    seat.pending = 0;
  }
}
/** Free a seat that was only being held for a first buy-in. */
function dropIfEmpty(s: State, userId: string): void {
  const i = s.seats.findIndex((x) => x?.userId === userId);
  const inHand = s.hand && s.hand.status !== 'complete' && s.hand.players.some((p) => p.userId === userId);
  if (i >= 0 && !inHand && s.seats[i]!.stack + s.seats[i]!.pending === 0) s.seats[i] = null;
}

/** A decided board for the screen, or nothing while it is undecided or was not needed. */
const boardView = (b: BoardResult | undefined) => (b?.handName ? { ...b, cards: b.cards.map(cardStr) } : undefined);

/** The locked cards by game, as the hand record keeps them. */
function allocationByGame(h: Hand, p: HandPlayer): Record<string, string[]> {
  return Object.fromEntries(FORMATS[h.format].boards.map((b, i) => [b.key, gameCards(h, p, i).map(cardStr)]));
}
function toCards(list: string[]): Card[] {
  try {
    return list.map(parseCard);
  } catch {
    throw new AppError('Those are not cards');
  }
}
/** Turn a broken rule into a message for the player. */
function byTheRules(fn: () => void): void {
  try {
    fn();
  } catch (e) {
    throw e instanceof IllegalAction ? new AppError(e.message) : e;
  }
}

/** Every card in dealing order, with who or what it went to. */
function dealtCards(h: Hand) {
  const where = new Map<number, object>();
  for (const p of h.players) p.hole.forEach((c, slot) => where.set(c, { role: 'hole', user_id: p.userId, board: null, slot }));
  h.boards.forEach((b, board) => b.forEach((c, slot) => where.set(c, { role: 'board', user_id: null, board, slot })));
  h.burns.forEach((c, slot) => where.set(c, { role: 'burn', user_id: null, board: null, slot }));
  return h.deck.slice(0, h.deckPos).map((c, position) => ({ position, card: cardStr(c), ...where.get(c) }));
}

function send(c: Client, message: object): void {
  if (c.ws.readyState === 1) c.ws.send(JSON.stringify(message));
}

async function loadMembers(roomId: string): Promise<Member[]> {
  const rows = await db.query(
    `SELECT m.user_id, m.role, u.display_name, u.avatar FROM poker.room_members m JOIN poker.users u ON u.id = m.user_id WHERE m.room_id = $1 AND m.status = 'active'`, [roomId]);
  return rows.map((r) => ({ userId: r.user_id, name: r.display_name, avatar: r.avatar, role: r.role }));
}

// ---------------------------------------------------------------------- all tables

const tables = new Map<string, Promise<Table>>();
let open!: () => void;
/** Tables stay shut until this server is in charge, so two servers never run the same hand. */
const inCharge = new Promise<void>((r) => (open = r));
export const openTables = (): void => open();

export function getTable(roomId: string): Promise<Table> {
  let t = tables.get(roomId);
  if (!t) {
    t = inCharge.then(() => Table.load(roomId));
    tables.set(roomId, t);
    t.catch(() => tables.delete(roomId));
  }
  return t;
}

/** After a restart, bring every running session back, including hands that were being played. */
export async function resumeLiveTables(): Promise<number> {
  const rows = await db.query(`SELECT room_id FROM poker.game_sessions WHERE status = 'live'`);
  await Promise.all(rows.map((r) => getTable(r.room_id)));
  return rows.length;
}

export async function stopTables(): Promise<void> {
  await Promise.all([...tables.values()].map((t) => t.then((x) => x.stop()).catch(() => {})));
}
