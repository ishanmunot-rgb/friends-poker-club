import { randomUUID } from 'node:crypto';
import { db, type Db, type Row } from './db/index.ts';
import { AppError, notFound } from './errors.ts';

export type TxKind = 'initial_buy_in' | 'rebuy' | 'add_on' | 'cash_out' | 'correction_buy_in' | 'correction_cash_out';

export interface NewTransaction {
  key: string;
  roomId: string;
  sessionId: string;
  userId: string;
  kind: TxKind;
  amount: number;
  createdBy: string;
  note?: string | undefined;
  correctionId?: string | undefined;
}

/** Add a ledger row. The unique key makes a repeated request fail instead of counting twice. */
export async function addTransaction(q: Db, t: NewTransaction): Promise<void> {
  const rows = await q.query(
    `INSERT INTO poker.transactions (idempotency_key, room_id, session_id, user_id, kind, amount, note, correction_id, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
    [t.key, t.roomId, t.sessionId, t.userId, t.kind, t.amount, t.note ?? null, t.correctionId ?? null, t.createdBy],
  );
  if (!rows[0]) throw new AppError('This was already recorded', 409);
}

export async function audit(q: Db, a: { roomId: string; sessionId?: string | null; actorId: string; targetId?: string | null; action: string; details?: object }): Promise<void> {
  await q.query(
    'INSERT INTO poker.audit_log (room_id, session_id, actor_id, target_id, action, details) VALUES ($1, $2, $3, $4, $5, $6)',
    [a.roomId, a.sessionId ?? null, a.actorId, a.targetId ?? null, a.action, JSON.stringify(a.details ?? {})],
  );
}

export interface Reconciliation {
  issued: number;
  cashedOut: number;
  inPlay: number;
  difference: number;
  balanced: boolean;
}

export async function reconcile(q: Db, sessionId: string): Promise<Reconciliation> {
  const [r] = await q.query(
    `SELECT COALESCE(SUM(buy_ins), 0)::int AS issued, COALESCE(SUM(cash_outs), 0)::int AS cashed_out, COALESCE(SUM(in_play), 0)::int AS in_play
     FROM poker.statistics WHERE session_id = $1`, [sessionId]);
  const difference = r!.issued - r!.cashed_out - r!.in_play;
  return { issued: r!.issued, cashedOut: r!.cashed_out, inPlay: r!.in_play, difference, balanced: difference === 0 };
}

const PLAYER_ROW = `SUM(st.initial_buy_in)::int AS initial_buy_in, SUM(st.rebuys)::int AS rebuys, SUM(st.add_ons)::int AS add_ons,
  SUM(st.buy_in_corrections)::int AS corrections, SUM(st.buy_ins)::int AS buy_ins, SUM(st.in_play)::int AS in_play,
  SUM(st.cash_outs)::int AS cash_outs, SUM(st.net)::int AS net`;

export async function sessionList(roomId: string): Promise<Row[]> {
  return db.query(
    `SELECT s.id, s.number, s.status, s.started_at, s.ended_at, s.hands,
       COUNT(st.user_id)::int AS players, COALESCE(SUM(st.buy_ins), 0)::int AS buy_ins, COALESCE(SUM(st.cash_outs), 0)::int AS cash_outs,
       COALESCE(SUM(st.in_play), 0)::int AS in_play
     FROM poker.game_sessions s LEFT JOIN poker.statistics st ON st.session_id = s.id
     WHERE s.room_id = $1 GROUP BY s.id ORDER BY s.number DESC`, [roomId]);
}

export async function sessionLedger(roomId: string, sessionId: string) {
  const [session] = (await sessionList(roomId)).filter((s) => s.id === sessionId);
  if (!session) throw notFound('That session');
  const players = await db.query(
    `SELECT u.id AS user_id, u.display_name AS name, u.avatar, ${PLAYER_ROW}
     FROM poker.statistics st JOIN poker.users u ON u.id = st.user_id WHERE st.session_id = $1
     GROUP BY u.id ORDER BY net DESC, name`, [sessionId]);
  return { session, players, reconciliation: await reconcile(db, sessionId) };
}

export async function allTimeLedger(roomId: string) {
  const players = await db.query(
    `SELECT u.id AS user_id, u.display_name AS name, u.avatar, COUNT(*)::int AS sessions, ${PLAYER_ROW}
     FROM poker.statistics st JOIN poker.users u ON u.id = st.user_id WHERE st.room_id = $1
     GROUP BY u.id ORDER BY net DESC, name`, [roomId]);
  const sum = (k: string) => players.reduce((s, p) => s + p[k], 0);
  const difference = sum('buy_ins') - sum('cash_outs') - sum('in_play');
  return { players, reconciliation: { issued: sum('buy_ins'), cashedOut: sum('cash_outs'), inPlay: sum('in_play'), difference, balanced: difference === 0 } };
}

export async function playerLedger(roomId: string, userId: string) {
  const [player] = await db.query('SELECT id AS user_id, display_name AS name, avatar FROM poker.users WHERE id = $1', [userId]);
  if (!player) throw notFound('That player');
  const sessions = await db.query(
    `SELECT st.session_id, st.session_number, st.status, st.started_at, ${PLAYER_ROW} FROM poker.statistics st
     WHERE st.room_id = $1 AND st.user_id = $2 GROUP BY st.session_id, st.session_number, st.status, st.started_at ORDER BY st.session_number DESC`, [roomId, userId]);
  return { player, sessions, transactions: await transactions(roomId, { userId }) };
}

export async function transactions(roomId: string, f: { sessionId?: string | undefined; userId?: string | undefined; before?: number | undefined; limit?: number } = {}): Promise<Row[]> {
  return db.query(
    `SELECT t.id, t.kind, t.amount, t.note, t.correction_id, t.created_at, t.session_id, s.number AS session_number, t.user_id,
       u.display_name AS name, b.display_name AS recorded_by
     FROM poker.transactions t JOIN poker.users u ON u.id = t.user_id JOIN poker.users b ON b.id = t.created_by JOIN poker.game_sessions s ON s.id = t.session_id
     WHERE t.room_id = $1 AND ($2::uuid IS NULL OR t.session_id = $2) AND ($3::uuid IS NULL OR t.user_id = $3) AND ($4::bigint IS NULL OR t.id < $4)
     ORDER BY t.id DESC LIMIT $5`, [roomId, f.sessionId ?? null, f.userId ?? null, f.before ?? null, f.limit ?? 500]);
}

/**
 * Move part of a buy-in or cash-out that was recorded against the wrong player. Two matching rows are added,
 * so the session total never changes and the books stay balanced.
 */
export async function moveEntry(o: {
  key: string; roomId: string; sessionId: string; actorId: string; field: 'buy_in' | 'cash_out'; fromId: string; toId: string; amount: number; reason: string;
}): Promise<void> {
  if (o.fromId === o.toId) throw new AppError('Pick two different players');
  await db.tx(async (q) => {
    const [session] = await q.query('SELECT id FROM poker.game_sessions WHERE id = $1 AND room_id = $2 FOR UPDATE', [o.sessionId, o.roomId]);
    if (!session) throw notFound('That session');
    const [from] = await q.query('SELECT buy_ins, cash_outs FROM poker.statistics WHERE session_id = $1 AND user_id = $2', [o.sessionId, o.fromId]);
    const have = o.field === 'buy_in' ? from?.buy_ins : from?.cash_outs;
    if (!have || have < o.amount) throw new AppError(`That player only has ${have ?? 0} recorded`);
    const [member] = await q.query('SELECT 1 AS ok FROM poker.room_members WHERE room_id = $1 AND user_id = $2', [o.roomId, o.toId]);
    if (!member) throw new AppError('That player is not in this room');
    await q.query('INSERT INTO poker.session_players (session_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [o.sessionId, o.toId]);
    const correctionId = randomUUID();
    const kind: TxKind = o.field === 'buy_in' ? 'correction_buy_in' : 'correction_cash_out';
    const row = { roomId: o.roomId, sessionId: o.sessionId, kind, createdBy: o.actorId, note: o.reason, correctionId };
    await addTransaction(q, { ...row, key: `${o.key}:from`, userId: o.fromId, amount: -o.amount });
    await addTransaction(q, { ...row, key: `${o.key}:to`, userId: o.toId, amount: o.amount });
    await audit(q, { roomId: o.roomId, sessionId: o.sessionId, actorId: o.actorId, targetId: o.toId, action: 'ledger_moved', details: { field: o.field, from: o.fromId, to: o.toId, amount: o.amount, reason: o.reason, correctionId } });
    const r = await reconcile(q, o.sessionId);
    if (!r.balanced) throw new AppError(`This would leave the session out of balance by ${r.difference}`);
  });
}
