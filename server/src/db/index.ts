import { mkdirSync, readFileSync } from 'node:fs';
import { config } from '../config.ts';

export type Row = Record<string, any>;
export interface Db {
  query<T extends Row = Row>(sql: string, params?: unknown[]): Promise<T[]>;
}
interface Driver extends Db {
  tx<T>(fn: (q: Db) => Promise<T>): Promise<T>;
  /** Run a file of several statements. */
  script(sql: string): Promise<void>;
  close(): Promise<void>;
  /** Wait until this server is the only one running tables. Resolves with a function that hands over. */
  takeCharge(lost: () => void): Promise<() => Promise<void>>;
  kind: string;
}

const LOCK = 727_001; // any fixed number: the advisory lock that stands for "runs the poker tables"
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Say what is wrong with the address without ever printing it, because it holds the password. */
function parseAddress(url: string): URL {
  if (/[[\]]/.test(url)) throw new Error('DATABASE_URL still has square brackets. Replace the placeholder, brackets included, with the database password');
  if (!/^postgres(ql)?:\/\//.test(url)) throw new Error('DATABASE_URL must start with postgresql://. Copy the whole connection string');
  try {
    return new URL(url);
  } catch {
    throw new Error('DATABASE_URL could not be read. A symbol in the password may be breaking it; use letters and numbers only');
  }
}
function explain(e: any): Error {
  const code = e?.code ?? '';
  const hint = code === '28P01' || /password authentication failed|SASL/i.test(e?.message ?? '') ? 'the password in DATABASE_URL is wrong'
    : code === 'ENOTFOUND' ? 'the server name in DATABASE_URL is wrong'
    : /tenant or user not found/i.test(e?.message ?? '') ? 'the user name or server name in DATABASE_URL is wrong'
    : ['ENETUNREACH', 'EHOSTUNREACH'].includes(code) ? 'the server cannot be reached. Use the session pooler address, not the direct connection'
    : `${code} ${e?.message ?? e}`.trim();
  return new Error(`Could not open the database: ${hint}`);
}

async function postgres(url: string): Promise<Driver> {
  const { default: pg } = await import('pg');
  pg.types.setTypeParser(20, Number); // bigint ids and counts stay far below 2^53
  const u = parseAddress(url);
  const mode = u.searchParams.get('sslmode');
  u.searchParams.delete('sslmode'); // handled below, so the driver does not apply its own meaning
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) || !u.hostname.includes('.');
  const ssl = mode === 'disable' || (local && !mode) ? false : { rejectUnauthorized: Boolean(config.databaseCa), ca: config.databaseCa };
  const pool = new pg.Pool({ connectionString: u.toString(), ssl, max: config.databasePoolSize, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 15_000 });
  pool.on('error', (e) => console.error('Idle database connection failed:', e.message));
  return {
    kind: 'PostgreSQL',
    query: async (sql, params) => (await pool.query(sql, params as any[])).rows,
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const out = await fn({ query: async (sql, params) => (await client.query(sql, params as any[])).rows });
        await client.query('COMMIT');
        return out;
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
    script: async (sql) => void (await pool.query(sql)),
    close: () => pool.end(),
    async takeCharge(lost) {
      if (u.port === '6543') {
        console.warn('DATABASE_URL uses the transaction pooler. Use the session pooler (port 5432), or two servers could run the same table during an update');
        return async () => {};
      }
      for (let told = false; ; await sleep(1000)) {
        const client = new pg.Client({ connectionString: u.toString(), ssl, keepAlive: true, connectionTimeoutMillis: 15_000 });
        try {
          await client.connect();
          const { rows } = await client.query('SELECT pg_try_advisory_lock($1) AS mine', [LOCK]);
          if (rows[0].mine) {
            let done = false;
            client.on('error', () => {});
            client.on('end', () => done || lost());
            // A quiet connection can be dropped on the way, so use it now and then.
            const beat = setInterval(() => void client.query('SELECT 1').catch(() => {}), 30_000);
            return async () => {
              done = true;
              clearInterval(beat);
              await client.end().catch(() => {});
            };
          }
          if (!told) console.log('Another server is running the tables. Waiting for it to stop');
          told = true;
        } catch (e) {
          console.error('Could not reach the database, trying again:', (e as Error).message);
        }
        client.removeAllListeners('end');
        await client.end().catch(() => {});
      }
    },
  };
}

/** PostgreSQL running inside this process, saved to a folder. For trying the app and for single-machine hosting. */
async function embedded(dir: string): Promise<Driver> {
  const { PGlite } = await import('@electric-sql/pglite');
  if (dir !== 'memory://') mkdirSync(dir, { recursive: true });
  const db = await PGlite.create({ dataDir: dir, parsers: { 20: Number } });
  return {
    kind: `embedded PostgreSQL (${dir})`,
    query: async (sql, params) => (await db.query<any>(sql, params as any[])).rows,
    tx: (fn) => db.transaction((t) => fn({ query: async (sql, params) => (await t.query<any>(sql, params as any[])).rows })),
    script: async (sql) => void (await db.exec(sql)),
    close: () => db.close(),
    takeCharge: async () => async () => {}, // the folder belongs to this process alone
  };
}

export let db: Driver;

export async function openDatabase(): Promise<void> {
  db = config.databaseUrl ? await postgres(config.databaseUrl) : await embedded(config.dataDir);
  try {
    await db.query('SELECT 1');
  } catch (e) {
    throw explain(e);
  }
  await db.script(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
}
