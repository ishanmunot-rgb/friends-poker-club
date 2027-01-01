import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import compression from 'compression';
import express from 'express';
import helmet from 'helmet';
import { api, inviteInfo } from './api.ts';
import { config } from './config.ts';
import { db, openDatabase } from './db/index.ts';
import { FORMATS, type Format } from './engine/formats.ts';
import { openTables, resumeLiveTables, stopTables } from './table.ts';
import { attachSockets } from './ws.ts';

const dist = fileURLToPath(new URL('../../dist', import.meta.url));

if (config.needsDatabase) {
  // The built-in database needs more memory than a small host gives, and would lose everything on a restart anyway.
  const page = `<!doctype html><meta name="viewport" content="width=device-width"><title>Friends Poker Club</title><body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#1d1230;color:#f6efdf;font:18px/1.5 system-ui"><div style="max-width:30rem;padding:2rem"><h1 style="font-size:2rem">One step left</h1><p>The app is installed. It opens as soon as its database is connected.</p><p>In Render, open <b>Environment</b>, add <b>DATABASE_URL</b> with the Supabase session pooler address, and save.</p></div>`;
  createServer((req, res) => {
    const health = req.url === '/healthz';
    res.writeHead(health ? 200 : 503, { 'content-type': health ? 'application/json' : 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(health ? '{"ok":true}' : page);
  }).listen(config.port, config.host, () => console.log('Waiting for DATABASE_URL to be set'));
  await new Promise(() => {}); // setting the variable starts the app again
}
try {
  await openDatabase();
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(helmet({
  contentSecurityPolicy: {
    directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"], imgSrc: ["'self'", 'data:'], connectSrc: ["'self'", 'ws:', 'wss:'], upgradeInsecureRequests: null },
  },
  crossOriginEmbedderPolicy: false,
}));
app.use(compression());

app.get('/healthz', async (_req, res) => {
  await db.query('SELECT 1');
  res.json({ ok: true });
});
app.use('/api', api);

if (existsSync(`${dist}/index.html`)) {
  const html = readFileSync(`${dist}/index.html`, 'utf8');
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  app.use('/assets', express.static(`${dist}/assets`, { immutable: true, maxAge: '1y', fallthrough: false }));
  app.use(express.static(dist, { index: false, maxAge: '1h' }));
  // Name the room in the preview that WhatsApp shows for an invitation link.
  app.get('/join/:token', async (req, res) => {
    const i = await inviteInfo(req.params.token).catch(() => null);
    const title = i ? `Join ${i.name}` : 'Friends Poker Club';
    const text = i ? `${i.host} invited you to play ${FORMATS[i.format as Format]?.name ?? 'poker'}. Private table, virtual chips.` : 'Private poker tables for friends, with virtual chips.';
    res.type('html').send(html.replace(/<title>.*?<\/title>/, `<title>${esc(title)}</title>`).replace(/(<meta property="og:title" content=")[^"]*/, (_m, a) => a + esc(title)).replace(/(<meta property="og:description" content=")[^"]*/, (_m, a) => a + esc(text)));
  });
  app.get('/{*path}', (_req, res) => void res.type('html').setHeader('Cache-Control', 'no-cache').send(html));
} else {
  app.get('/', (_req, res) => void res.type('text').send('The server is running. Build the interface with "npm run build", or run "npm run dev:client".'));
}

const server = createServer(app);
attachSockets(server);
server.listen(config.port, config.host, () => {
  console.log(`Friends Poker Club is running on port ${config.port} with ${db.kind}`);
});
let handOver = async () => {};
void db.takeCharge(() => {
  console.error('Lost the database connection that holds the tables. Restarting');
  process.exit(1);
}).then(async (release) => {
  handOver = release;
  openTables();
  const n = await resumeLiveTables();
  if (n) console.log(`Resumed ${n} live ${n === 1 ? 'session' : 'sessions'}`);
});

let stopping = false;
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, async () => {
    if (stopping) return;
    stopping = true;
    setTimeout(() => process.exit(1), 10_000).unref();
    await stopTables();
    await handOver();
    server.close();
    await db.close().catch(() => {});
    process.exit(0);
  });
}
process.on('unhandledRejection', (e) => console.error('Unhandled:', e));
