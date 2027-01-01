import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Request, Response, NextFunction } from 'express';
import { config } from './config.ts';
import { db } from './db/index.ts';
import { AppError } from './errors.ts';

export interface User {
  id: string;
  username: string;
  display_name: string;
  avatar: number;
}
declare global {
  namespace Express {
    interface Request {
      user: User;
    }
  }
}

const COOKIE = 'fpc_session';
const DAYS = 30;
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

const derive = (secret: string, salt: Buffer) =>
  new Promise<Buffer>((ok, no) => scrypt(secret.normalize('NFKC'), salt, 32, SCRYPT, (e, key) => (e ? no(e) : ok(key))));

export async function hashSecret(secret: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString('base64')}.${(await derive(secret, salt)).toString('base64')}`;
}
export async function checkSecret(secret: string, stored: string): Promise<boolean> {
  const [salt, key] = stored.split('.');
  const want = Buffer.from(key!, 'base64');
  return timingSafeEqual(await derive(secret, Buffer.from(salt!, 'base64')), want);
}
const dummy = hashSecret(randomBytes(12).toString('hex'));

/** A code such as K7QM-2XRD-9VHT that resets a forgotten password. No look-alike characters. */
function recoveryCode(): string {
  const abc = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  return Array.from({ length: 3 }, () => Array.from({ length: 4 }, () => abc[randomInt(abc.length)]).join('')).join('-');
}
const cleanCode = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

// ---- attempt limits ----
const attempts = new Map<string, { n: number; reset: number }>();
export function limit(key: string, max: number, seconds: number): void {
  if (!config.rateLimits) return;
  const now = Date.now();
  const a = attempts.get(key);
  if (!a || a.reset < now) {
    attempts.set(key, { n: 1, reset: now + seconds * 1000 });
    if (attempts.size > 20_000) for (const [k, v] of attempts) if (v.reset < now) attempts.delete(k);
    return;
  }
  if (++a.n > max) throw new AppError(`Too many attempts. Try again in ${Math.ceil((a.reset - now) / 60_000)} min`, 429);
}

// ---- accounts ----
export async function register(username: string, displayName: string, password: string, avatar: number) {
  const code = recoveryCode();
  const [passwordHash, recoveryHash] = await Promise.all([hashSecret(password), hashSecret(cleanCode(code))]);
  const rows = await db.query<User>(
    `INSERT INTO poker.users (username, display_name, avatar, password_hash, recovery_hash) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (lower(username)) DO NOTHING RETURNING id, username, display_name, avatar`,
    [username, displayName, avatar, passwordHash, recoveryHash],
  );
  if (!rows[0]) throw new AppError('That username is taken. Pick another one', 409);
  return { user: rows[0], recoveryCode: code };
}

export async function login(username: string, password: string): Promise<User> {
  const [u] = await db.query('SELECT * FROM poker.users WHERE lower(username) = lower($1)', [username]);
  // Do the same work for an unknown username, so timing does not reveal which usernames exist.
  const ok = await checkSecret(password, u?.password_hash ?? (await dummy));
  if (!u || !ok) throw new AppError('The username or password is wrong', 401);
  return { id: u.id, username: u.username, display_name: u.display_name, avatar: u.avatar };
}

export async function resetPassword(username: string, code: string, password: string): Promise<string> {
  const [u] = await db.query('SELECT id, recovery_hash FROM poker.users WHERE lower(username) = lower($1)', [username]);
  const ok = await checkSecret(cleanCode(code), u?.recovery_hash ?? (await dummy));
  if (!u || !ok) throw new AppError('The username or recovery code is wrong', 401);
  const next = recoveryCode();
  await db.tx(async (q) => {
    await q.query('UPDATE poker.users SET password_hash = $2, recovery_hash = $3 WHERE id = $1', [u.id, await hashSecret(password), await hashSecret(cleanCode(next))]);
    await q.query('DELETE FROM poker.auth_tokens WHERE user_id = $1', [u.id]);
  });
  return next;
}

// ---- sign-in sessions ----
export async function signIn(req: Request, res: Response, userId: string): Promise<void> {
  const token = randomBytes(32).toString('base64url');
  await db.query(`INSERT INTO poker.auth_tokens (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(days => $3))`, [sha(token), userId, DAYS]);
  await db.query('DELETE FROM poker.auth_tokens WHERE expires_at < now()');
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: DAYS * 86_400_000, path: '/' });
}

function tokenFrom(req: IncomingMessage): string | null {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, v] = part.trim().split('=');
    if (k === COOKIE && v) return v;
  }
  return null;
}

export async function signOut(req: Request, res: Response): Promise<void> {
  const t = tokenFrom(req);
  if (t) await db.query('DELETE FROM poker.auth_tokens WHERE token_hash = $1', [sha(t)]);
  res.clearCookie(COOKIE, { path: '/' });
}

export async function userFrom(req: IncomingMessage): Promise<User | null> {
  const t = tokenFrom(req);
  if (!t) return null;
  const [u] = await db.query<User>(
    `SELECT u.id, u.username, u.display_name, u.avatar FROM poker.auth_tokens t JOIN poker.users u ON u.id = t.user_id
     WHERE t.token_hash = $1 AND t.expires_at > now()`, [sha(t)]);
  return u ?? null;
}

export async function requireUser(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const u = await userFrom(req);
  if (!u) throw new AppError('Sign in to continue', 401);
  req.user = u;
  next();
}

/** Requests that change something must come from our own pages. */
export function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true; // not a browser page; browsers always send Origin on these requests
  if (!config.production) return true;
  try {
    const host = new URL(origin).host;
    return host === req.headers.host || (config.publicUrl !== '' && host === new URL(config.publicUrl).host);
  } catch {
    return false;
  }
}
