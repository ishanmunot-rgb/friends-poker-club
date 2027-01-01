const env = process.env;
/** Phone keyboards like to write Database_URL, so capitals do not matter, and neither do stray spaces or quotes. */
const databaseUrl = (Object.entries(env).find(([k, v]) => k.trim().toUpperCase() === 'DATABASE_URL' && v?.trim())?.[1] ?? '').trim().replace(/^(['"])(.*)\1$/, '$2');
const int = (v: string | undefined, d: number) => (v && /^\d+$/.test(v) ? Number(v) : d);

export const config = {
  port: int(env.PORT, 3000),
  host: env.HOST || '0.0.0.0',
  production: env.NODE_ENV === 'production',
  /** PostgreSQL or Supabase connection string. Without one, an embedded database is used. */
  databaseUrl,
  /** Optional CA certificate (PEM text) to verify the database server, e.g. the one Supabase offers for download. */
  databaseCa: env.DATABASE_CA_CERT?.replace(/\\n/g, '\n') || undefined,
  databasePoolSize: int(env.DATABASE_POOL_SIZE, 5),
  dataDir: env.DATA_DIR || './data',
  /** On Render there is no lasting disk, so the app waits for a real database. */
  needsDatabase: Boolean(env.RENDER) && !databaseUrl,
  /** The public address, used for invitation links. Worked out from the request when empty. */
  publicUrl: (env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || (env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : '')).replace(/\/$/, ''),
  /** Pauses between streets and hands are multiplied by this. Tests set it to 0. */
  pace: env.GAME_PACE ? Number(env.GAME_PACE) : 1,
  rateLimits: env.RATE_LIMITS !== 'off',
};
