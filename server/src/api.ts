import { randomBytes, randomUUID } from 'node:crypto';
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { checkSecret, hashSecret, limit, login, register, requireUser, resetPassword, sameOrigin, signIn, signOut, userFrom } from './auth.ts';
import { config } from './config.ts';
import { db } from './db/index.ts';
import { AppError, forbidden, notFound } from './errors.ts';
import { allTimeLedger, audit, moveEntry, playerLedger, sessionLedger, sessionList, transactions } from './ledger.ts';
import { collect, toExcel, toPdf } from './reports.ts';
import { configSchema, defaultConfig } from './room-config.ts';
import { handDetail, handList, leaderboard, profile, type Period } from './stats.ts';
import { getTable } from './table.ts';

const text = (label: string, min: number, max: number) =>
  z.string({ error: `Enter ${label}` }).trim().min(min, min === 1 ? `Enter ${label}` : `Use at least ${min} characters for ${label}`).max(max, `Keep ${label} under ${max + 1} characters`);
const password = text('a password', 8, 128);
const username = z.string({ error: 'Enter a username' }).trim().regex(/^[a-zA-Z0-9_.]{3,20}$/, 'Usernames are 3 to 20 letters, numbers, dots or underscores');
const id = z.uuid('That link is not valid');
const key = z.string().min(8).max(80);
const reason = text('a reason', 3, 200);

function body<T>(req: Request, schema: z.ZodType<T>): T {
  const r = schema.safeParse(req.body ?? {});
  if (!r.success) throw new AppError(r.error.issues[0]!.message);
  return r.data;
}
const param = (req: Request, name: string) => {
  const r = id.safeParse(req.params[name]);
  if (!r.success) throw notFound('That page');
  return r.data;
};
const query = (req: Request, name: string) => {
  const v = req.query[name];
  if (v === undefined || v === '') return undefined;
  const r = id.safeParse(v);
  if (!r.success) throw notFound('That page');
  return r.data;
};

export const api = Router();
api.use(express.json({ limit: '50kb' }));
api.use((req, _res, next) => {
  if (req.method !== 'GET' && !sameOrigin(req)) throw new AppError('This request came from another site', 403);
  next();
});
api.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});

const publicUser = (u: { id: string; username: string; display_name: string; avatar: number }) => ({ id: u.id, username: u.username, name: u.display_name, avatar: u.avatar });

// ---- accounts ----
api.post('/register', async (req, res) => {
  limit(`reg:${req.ip}`, 40, 3600);
  const b = body(req, z.object({ username, name: text('your name', 1, 24), password, avatar: z.number().int().min(0).max(31).default(0) }));
  const { user, recoveryCode } = await register(b.username, b.name, b.password, b.avatar);
  await signIn(req, res, user.id);
  res.status(201).json({ user: publicUser(user), recoveryCode });
});
api.post('/login', async (req, res) => {
  const b = body(req, z.object({ username: z.string().max(40), password: z.string().max(128) }));
  limit(`login-ip:${req.ip}`, 120, 900);
  limit(`login:${b.username.toLowerCase()}:${req.ip}`, 8, 900);
  const user = await login(b.username, b.password);
  await signIn(req, res, user.id);
  res.json({ user: publicUser(user) });
});
api.post('/recover', async (req, res) => {
  const b = body(req, z.object({ username: z.string().max(40), code: z.string().max(40), password }));
  limit(`recover:${b.username.toLowerCase()}`, 8, 3600);
  limit(`recover-ip:${req.ip}`, 20, 3600);
  res.json({ recoveryCode: await resetPassword(b.username, b.code, b.password) });
});
api.post('/logout', async (req, res) => {
  await signOut(req, res);
  res.json({ ok: true });
});
api.get('/me', async (req, res) => {
  const u = await userFrom(req);
  res.json({ user: u && publicUser(u), temporary: config.temporary });
});

/** What an invitation shows before someone signs in. */
export async function inviteInfo(token: string) {
  const [i] = await db.query(
    `SELECT r.id, r.name, r.join_policy, r.config->>'format' AS format, u.display_name AS host,
       (SELECT COUNT(*) FROM poker.room_members m WHERE m.room_id = r.id AND m.status = 'active')::int AS members
     FROM poker.room_invites i JOIN poker.rooms r ON r.id = i.room_id JOIN poker.users u ON u.id = r.owner_id
     WHERE i.token = $1 AND i.revoked_at IS NULL`, [token]);
  return i ?? null;
}
api.get('/invites/:token', async (req, res) => {
  limit(`invite:${req.ip}`, 120, 600);
  const i = await inviteInfo(req.params.token);
  if (!i) throw new AppError('This invitation no longer works. Ask the host for a new link', 404);
  const u = await userFrom(req);
  const [m] = u ? await db.query('SELECT status FROM poker.room_members WHERE room_id = $1 AND user_id = $2', [i.id, u.id]) : [];
  res.json({ room: { id: i.id, name: i.name, joinPolicy: i.join_policy, format: i.format, host: i.host, members: i.members }, membership: m?.status ?? null });
});

// ---- everything below needs a signed-in user ----
api.use(requireUser);

api.patch('/me', async (req, res) => {
  const b = body(req, z.object({ name: text('your name', 1, 24), avatar: z.number().int().min(0).max(31) }));
  const [u] = await db.query('UPDATE poker.users SET display_name = $2, avatar = $3 WHERE id = $1 RETURNING id, username, display_name, avatar', [req.user.id, b.name, b.avatar]);
  for (const r of await db.query(`SELECT room_id FROM poker.room_members WHERE user_id = $1 AND status = 'active'`, [req.user.id])) await (await getTable(r.room_id)).membersChanged();
  res.json({ user: publicUser(u as any) });
});
api.post('/me/password', async (req, res) => {
  const b = body(req, z.object({ current: z.string().max(128), password }));
  limit(`pw:${req.user.id}`, 8, 900);
  await login(req.user.username, b.current).catch(() => {
    throw new AppError('Your current password is wrong', 401);
  });
  await db.query('UPDATE poker.users SET password_hash = $2 WHERE id = $1', [req.user.id, await hashSecret(b.password)]);
  await db.query('DELETE FROM poker.auth_tokens WHERE user_id = $1', [req.user.id]);
  await signIn(req, res, req.user.id);
  res.json({ ok: true });
});

api.post('/invites/:token/join', async (req, res) => {
  limit(`join:${req.user.id}`, 20, 600);
  const b = body(req, z.object({ password: z.string().max(128).optional() }));
  const i = await inviteInfo(req.params.token);
  if (!i) throw new AppError('This invitation no longer works. Ask the host for a new link', 404);
  const [m] = await db.query('SELECT status FROM poker.room_members WHERE room_id = $1 AND user_id = $2', [i.id, req.user.id]);
  if (m?.status === 'active' || m?.status === 'pending') {
    res.json({ roomId: i.id, status: m.status });
    return;
  }
  if (i.join_policy === 'password') {
    const [r] = await db.query('SELECT password_hash FROM poker.rooms WHERE id = $1', [i.id]);
    if (!b.password || !(await checkSecret(b.password, r!.password_hash))) throw new AppError('The room password is wrong', 401);
  }
  // Someone an admin removed always needs approval to come back.
  const status = i.join_policy === 'approval' || m?.status === 'removed' ? 'pending' : 'active';
  await db.tx(async (q) => {
    await q.query(
      `INSERT INTO poker.room_members (room_id, user_id, status) VALUES ($1, $2, $3)
       ON CONFLICT (room_id, user_id) DO UPDATE SET status = EXCLUDED.status, role = 'player', joined_at = now()`, [i.id, req.user.id, status]);
    await q.query('UPDATE poker.room_invites SET uses = uses + 1 WHERE token = $1', [req.params.token]);
    await audit(q, { roomId: i.id, actorId: req.user.id, action: status === 'active' ? 'joined' : 'asked_to_join' });
  });
  const t = await getTable(i.id);
  await t.membersChanged();
  res.json({ roomId: i.id, status });
});

// ---- rooms ----
const token = () => randomBytes(12).toString('base64url');
const base = (req: Request) => config.publicUrl || `${req.protocol}://${req.get('host')}`;

api.get('/rooms', async (req, res) => {
  const rows = await db.query(
    `SELECT r.id, r.name, r.config, r.join_policy, m.role, m.status, u.display_name AS host,
       (SELECT COUNT(*) FROM poker.room_members x WHERE x.room_id = r.id AND x.status = 'active')::int AS members,
       (SELECT COUNT(*) FROM poker.room_members x WHERE x.room_id = r.id AND x.status = 'pending')::int AS pending,
       s.id AS session_id, s.number AS session_number, s.started_at,
       (SELECT COALESCE(SUM(st.net), 0) FROM poker.statistics st WHERE st.room_id = r.id AND st.user_id = $1)::int AS my_net
     FROM poker.room_members m JOIN poker.rooms r ON r.id = m.room_id JOIN poker.users u ON u.id = r.owner_id
     LEFT JOIN poker.game_sessions s ON s.room_id = r.id AND s.status = 'live'
     WHERE m.user_id = $1 AND m.status IN ('active', 'pending') ORDER BY (s.id IS NOT NULL) DESC, r.created_at DESC`, [req.user.id]);
  const rooms = await Promise.all(rows.map(async (r) => ({
    id: r.id, name: r.name, host: r.host, role: r.role, status: r.status, members: r.members, pending: r.role === 'player' ? 0 : r.pending,
    format: r.config.format, smallBlind: r.config.smallBlind, bigBlind: r.config.bigBlind, unit: r.config.unit, maxPlayers: r.config.maxPlayers, myNet: r.my_net,
    session: r.session_id ? { id: r.session_id, number: r.session_number, startedAt: r.started_at, seated: (await getTable(r.id)).seatedCount() } : null,
  })));
  res.json({ rooms });
});

const policy = z.enum(['link', 'password', 'approval']);
api.post('/rooms', async (req, res) => {
  limit(`rooms:${req.user.id}`, 20, 3600);
  const b = body(req, z.object({ name: text('a room name', 2, 40), joinPolicy: policy, password: z.string().max(128).optional(), config: z.looseObject({}).optional() }));
  const cfg = configSchema.safeParse({ ...defaultConfig, ...b.config });
  if (!cfg.success) throw new AppError(cfg.error.issues[0]!.message);
  if (b.joinPolicy === 'password' && (b.password?.trim().length ?? 0) < 4) throw new AppError('Use at least 4 characters for the room password');
  const hash = b.joinPolicy === 'password' ? await hashSecret(b.password!.trim()) : null;
  const roomId = await db.tx(async (q) => {
    const [r] = await q.query('INSERT INTO poker.rooms (name, owner_id, join_policy, password_hash, config) VALUES ($1, $2, $3, $4, $5) RETURNING id', [b.name, req.user.id, b.joinPolicy, hash, JSON.stringify(cfg.data)]);
    await q.query(`INSERT INTO poker.room_members (room_id, user_id, role) VALUES ($1, $2, 'owner')`, [r!.id, req.user.id]);
    await q.query('INSERT INTO poker.room_invites (token, room_id, created_by) VALUES ($1, $2, $3)', [token(), r!.id, req.user.id]);
    await audit(q, { roomId: r!.id, actorId: req.user.id, action: 'room_created', details: { name: b.name } });
    return r!.id as string;
  });
  res.status(201).json({ roomId });
});

// Every /rooms/:roomId route needs an active member.
const rooms = Router({ mergeParams: true });
api.use('/rooms/:roomId', rooms);
declare global {
  namespace Express {
    interface Request {
      roomId: string;
      admin: boolean;
      role: 'owner' | 'admin' | 'player';
    }
  }
}
rooms.use(async (req: Request, _res: Response, next: NextFunction) => {
  req.roomId = param(req, 'roomId');
  const [m] = await db.query(`SELECT role FROM poker.room_members WHERE room_id = $1 AND user_id = $2 AND status = 'active'`, [req.roomId, req.user.id]);
  if (!m) throw notFound('That room');
  req.role = m.role;
  req.admin = m.role !== 'player';
  next();
});
const adminOnly = (req: Request, _res: Response, next: NextFunction) => {
  if (!req.admin) throw forbidden();
  next();
};

rooms.get('/', async (req, res) => {
  const [r] = await db.query('SELECT r.id, r.name, r.join_policy, r.config, r.created_at, u.display_name AS host FROM poker.rooms r JOIN poker.users u ON u.id = r.owner_id WHERE r.id = $1', [req.roomId]);
  const members = await db.query(
    `SELECT u.id AS user_id, u.display_name AS name, u.username, u.avatar, m.role, m.status, m.joined_at FROM poker.room_members m JOIN poker.users u ON u.id = m.user_id
     WHERE m.room_id = $1 AND (m.status = 'active' OR $2) ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, lower(u.display_name)`, [req.roomId, req.admin]);
  const invites = await db.query(
    `SELECT token, created_at, uses FROM poker.room_invites WHERE room_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC`, [req.roomId]);
  res.json({
    room: { id: r!.id, name: r!.name, host: r!.host, joinPolicy: r!.join_policy, config: r!.config, createdAt: r!.created_at },
    role: req.role, admin: req.admin,
    members: members.filter((m) => m.status === 'active'), pending: members.filter((m) => m.status === 'pending'), removed: members.filter((m) => m.status === 'removed'),
    invites: (req.admin ? invites : invites.slice(0, 1)).map((i) => ({ ...i, url: `${base(req)}/join/${i.token}` })),
    sessions: await sessionList(req.roomId),
  });
});

rooms.patch('/', adminOnly, async (req, res) => {
  const b = body(req, z.object({ name: text('a room name', 2, 40).optional(), joinPolicy: policy.optional(), password: z.string().max(128).optional() }));
  const [r] = await db.query('SELECT join_policy, password_hash FROM poker.rooms WHERE id = $1', [req.roomId]);
  const next = b.joinPolicy ?? r!.join_policy;
  let hash = r!.password_hash as string | null;
  if (b.password?.trim()) {
    if (b.password.trim().length < 4) throw new AppError('Use at least 4 characters for the room password');
    hash = await hashSecret(b.password.trim());
  }
  if (next === 'password' && !hash) throw new AppError('Set a room password first');
  await db.tx(async (q) => {
    await q.query('UPDATE poker.rooms SET name = COALESCE($2, name), join_policy = $3, password_hash = $4 WHERE id = $1', [req.roomId, b.name ?? null, next, hash]);
    await audit(q, { roomId: req.roomId, actorId: req.user.id, action: 'room_changed', details: { name: b.name, joinPolicy: next, passwordChanged: Boolean(b.password?.trim()) } });
  });
  await (await getTable(req.roomId)).membersChanged(b.name);
  res.json({ ok: true });
});

rooms.post('/leave', async (req, res) => {
  if (req.role === 'owner') throw new AppError('The owner cannot leave their own room');
  const t = await getTable(req.roomId);
  if ((await t.leave(req.user.id)).waiting) throw new AppError('You are in a hand. You will be cashed out when it ends, and can leave the room then');
  await db.query(`DELETE FROM poker.room_members WHERE room_id = $1 AND user_id = $2`, [req.roomId, req.user.id]);
  await t.membersChanged();
  res.json({ ok: true });
});

rooms.patch('/settings', adminOnly, async (req, res) => {
  res.json({ config: await (await getTable(req.roomId)).updateConfig(req.user.id, req.body ?? {}) });
});

rooms.post('/invites', adminOnly, async (req, res) => {
  const t = token();
  await db.query('INSERT INTO poker.room_invites (token, room_id, created_by) VALUES ($1, $2, $3)', [t, req.roomId, req.user.id]);
  await audit(db, { roomId: req.roomId, actorId: req.user.id, action: 'invite_created' });
  res.status(201).json({ url: `${base(req)}/join/${t}` });
});
rooms.delete('/invites/:token', adminOnly, async (req, res) => {
  await db.query('UPDATE poker.room_invites SET revoked_at = now() WHERE token = $1 AND room_id = $2', [req.params.token, req.roomId]);
  await audit(db, { roomId: req.roomId, actorId: req.user.id, action: 'invite_revoked' });
  res.json({ ok: true });
});

// ---- players ----
rooms.post('/members/:userId', adminOnly, async (req, res) => {
  const target = param(req, 'userId');
  const b = body(req, z.object({ action: z.enum(['approve', 'decline', 'remove', 'make_admin', 'make_player']) }));
  const [m] = await db.query('SELECT role, status FROM poker.room_members WHERE room_id = $1 AND user_id = $2', [req.roomId, target]);
  if (!m) throw notFound('That player');
  if (m.role === 'owner') throw forbidden('The room owner cannot be changed');
  const t = await getTable(req.roomId);
  if (b.action === 'make_admin' || b.action === 'make_player') {
    if (req.role !== 'owner') throw forbidden('Only the room owner can change who is an admin');
    await db.query('UPDATE poker.room_members SET role = $3 WHERE room_id = $1 AND user_id = $2', [req.roomId, target, b.action === 'make_admin' ? 'admin' : 'player']);
  } else if (b.action === 'approve') {
    await db.query(`UPDATE poker.room_members SET status = 'active', joined_at = now() WHERE room_id = $1 AND user_id = $2`, [req.roomId, target]);
  } else if (b.action === 'decline') {
    if (m.status !== 'pending') throw new AppError('That request was already handled', 409);
    await db.query('DELETE FROM poker.room_members WHERE room_id = $1 AND user_id = $2', [req.roomId, target]);
  } else {
    if (m.role === 'admin' && req.role !== 'owner') throw forbidden('Only the room owner can remove an admin');
    if (m.status === 'active' && (await t.isSeated(target)) && (await t.leave(target, req.user.id)).waiting) {
      throw new AppError('That player is in a hand. They will be cashed out when it ends. Remove them after that');
    }
    await db.query(`UPDATE poker.room_members SET status = 'removed', role = 'player' WHERE room_id = $1 AND user_id = $2`, [req.roomId, target]);
  }
  await audit(db, { roomId: req.roomId, actorId: req.user.id, targetId: target, action: `member_${b.action}` });
  await t.membersChanged();
  res.json({ ok: true });
});

// ---- sessions and the table ----
rooms.post('/session/:action', adminOnly, async (req, res) => {
  const t = await getTable(req.roomId);
  const b = req.body ?? {};
  switch (req.params.action) {
    case 'start': await t.startSession(req.user.id); break;
    case 'close': res.json(await t.closeSession(req.user.id)); return;
    case 'pause': await t.setPaused(req.user.id, true); break;
    case 'resume': await t.setPaused(req.user.id, false); break;
    case 'cancel-hand': await t.voidHand(req.user.id, body(req, z.object({ reason })).reason); break;
    case 'cash-out': await t.leave(z.object({ userId: id }).parse(b).userId, req.user.id); break;
    case 'dealer': await t.setDealer(req.user.id, z.object({ seat: z.number().int().min(0).max(8) }).parse(b).seat); break;
    default: throw notFound('That action');
  }
  res.json({ ok: true });
});
rooms.post('/requests/:requestId', adminOnly, async (req, res) => {
  const { approve } = body(req, z.object({ approve: z.boolean() }));
  await (await getTable(req.roomId)).decideRequest(req.user.id, param(req, 'requestId'), approve);
  res.json({ ok: true });
});
rooms.post('/corrections/chips', adminOnly, async (req, res) => {
  const b = body(req, z.object({ userId: id, amount: z.number().int(), reason, key }));
  await (await getTable(req.roomId)).correctChips(req.user.id, b.userId, b.amount, b.reason, b.key);
  res.json({ ok: true });
});
rooms.post('/corrections/move', adminOnly, async (req, res) => {
  const b = body(req, z.object({ sessionId: id, field: z.enum(['buy_in', 'cash_out']), fromId: id, toId: id, amount: z.number({ error: 'Enter an amount' }).int().positive('Enter an amount above zero'), reason, key }));
  await moveEntry({ ...b, key: `${req.user.id}:${b.key}`, roomId: req.roomId, actorId: req.user.id });
  res.json({ ok: true });
});
rooms.get('/audit', adminOnly, async (req, res) => {
  res.json({
    entries: await db.query(
      `SELECT a.id, a.action, a.details, a.created_at, u.display_name AS actor, t.display_name AS target, s.number AS session_number
       FROM poker.audit_log a JOIN poker.users u ON u.id = a.actor_id LEFT JOIN poker.users t ON t.id = a.target_id LEFT JOIN poker.game_sessions s ON s.id = a.session_id
       WHERE a.room_id = $1 ORDER BY a.id DESC LIMIT 200`, [req.roomId]),
  });
});

// ---- ledger, leaderboard, history, reports ----
rooms.get('/ledger', async (req, res) => {
  const sessionId = query(req, 'session');
  const userId = query(req, 'player');
  if (userId) res.json(await playerLedger(req.roomId, userId));
  else if (sessionId) res.json(await sessionLedger(req.roomId, sessionId));
  else res.json(await allTimeLedger(req.roomId));
});
rooms.get('/transactions', async (req, res) => {
  const before = Number(req.query.before) || undefined;
  res.json({ transactions: await transactions(req.roomId, { sessionId: query(req, 'session'), userId: query(req, 'player'), before, limit: 100 }) });
});
rooms.get('/leaderboard', async (req, res) => {
  const p = z.enum(['session', 'week', 'month', 'all']).catch('all').parse(req.query.period) as Period;
  res.json(await leaderboard(req.roomId, p));
});
rooms.get('/hands', async (req, res) => {
  const before = typeof req.query.before === 'string' && !Number.isNaN(Date.parse(req.query.before)) ? req.query.before : undefined;
  res.json({ hands: await handList(req.roomId, { sessionId: query(req, 'session'), before }) });
});
rooms.get('/report.:type', async (req, res) => {
  const type = req.params.type;
  if (type !== 'xlsx' && type !== 'pdf') throw notFound('That report');
  const [r] = await db.query('SELECT name, config FROM poker.rooms WHERE id = $1', [req.roomId]);
  const data = await collect(req.roomId, r!.name, r!.config.unit ?? 'chips', query(req, 'session'));
  const file = `${data.title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '')}-ledger.${type}`;
  res.setHeader('Content-Type', type === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="ledger.${type}"; filename*=UTF-8''${encodeURIComponent(file)}`);
  res.send(type === 'pdf' ? await toPdf(data) : await toExcel(data));
});

api.get('/hands/:handId', async (req, res) => {
  res.json(await handDetail(req.user.id, param(req, 'handId')));
});
api.get('/players/:userId', async (req, res) => {
  res.json(await profile(req.user.id, param(req, 'userId')));
});

api.use((_req, _res) => {
  throw notFound('That page');
});
api.use((err: any, req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof z.ZodError) err = new AppError(err.issues[0]!.message);
  if (err instanceof AppError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  if (err?.type === 'entity.parse.failed' || err?.type === 'entity.too.large') {
    res.status(400).json({ error: 'That request could not be read' });
    return;
  }
  const ref = randomUUID().slice(0, 8);
  console.error(`[${ref}] ${req.method} ${req.originalUrl}`, err);
  res.status(500).json({ error: `Something broke on the server. Try again. If it keeps happening, quote ${ref}` });
});
