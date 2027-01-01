const env = process.env;
const int = (v: string | undefined, d: number) => (v && /^\d+$/.test(v) ? Number(v) : d);

export const config = {
  port: int(env.PORT, 3000),
  host: env.HOST || '0.0.0.0',
  production: env.NODE_ENV === 'production',
  /** PostgreSQL or Supabase connection string. Without one, an embedded database is used. */
  databaseUrl: env.DATABASE_URL || '',
  /** Optional CA certificate (PEM text) to verify the database server, e.g. the one Supabase offers for download. */
  databaseCa: env.DATABASE_CA_CERT?.replace(/\\n/g, '\n') || undefined,
  databasePoolSize: int(env.DATABASE_POOL_SIZE, 5),
  dataDir: env.DATA_DIR || './data',
  /** Hosted without a database: fine for a first look, but nothing survives a restart. */
  temporary: Boolean(env.RENDER) && !env.DATABASE_URL,
  /** The public address, used for invitation links. Worked out from the request when empty. */
  publicUrl: (env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || (env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : '')).replace(/\/$/, ''),
  /** Pauses between streets and hands are multiplied by this. Tests set it to 0. */
  pace: env.GAME_PACE ? Number(env.GAME_PACE) : 1,
  rateLimits: env.RATE_LIMITS !== 'off',
};
