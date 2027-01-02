import type { IncomingMessage, Server } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { z } from 'zod';
import { limit, sameOrigin, userFrom, type User } from './auth.ts';
import { AppError } from './errors.ts';
import { getTable, type Client, type Table } from './table.ts';

const key = z.string().min(8).max(80);
const amount = z.number().int();
const cards = z.array(z.string().max(2)).max(7);
const message = z.discriminatedUnion('t', [
  z.object({ t: z.literal('join'), id: z.number(), roomId: z.uuid() }),
  z.object({ t: z.literal('act'), id: z.number(), turnId: z.number(), type: z.enum(['fold', 'check', 'call', 'bet', 'raise', 'allin']), amount: amount.optional() }),
  z.object({ t: z.literal('arrange'), id: z.number(), handId: z.uuid(), cards }),
  z.object({ t: z.literal('lock'), id: z.number(), handId: z.uuid(), cards }),
  z.object({ t: z.literal('sit'), id: z.number(), seat: z.number().int(), amount, key }),
  z.object({ t: z.literal('chips'), id: z.number(), amount, key }),
  z.object({ t: z.literal('cancel_request'), id: z.number() }),
  z.object({ t: z.literal('stand'), id: z.number() }),
  z.object({ t: z.literal('away'), id: z.number(), away: z.boolean() }),
  z.object({ t: z.literal('deal'), id: z.number() }),
  z.object({ t: z.literal('chat'), id: z.number(), body: z.string().trim().min(1).max(300) }),
  z.object({ t: z.literal('ping'), id: z.number() }),
]);

export function attachSockets(server: Server): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 });
  const alive = new WeakMap<WebSocket, boolean>();

  server.on('upgrade', async (req: IncomingMessage, socket, head) => {
    const refuse = (line: string) => socket.end(`HTTP/1.1 ${line}\r\nConnection: close\r\n\r\n`);
    socket.on('error', () => {});
    try {
      if (new URL(req.url ?? '/', 'http://x').pathname !== '/ws') return refuse('404 Not Found');
      if (!sameOrigin(req)) return refuse('403 Forbidden');
      const user = await userFrom(req);
      if (!user) return refuse('401 Unauthorized');
      wss.handleUpgrade(req, socket, head, (ws) => connected(ws, user));
    } catch (e) {
      console.error('Connecting a player failed:', e);
      refuse('500 Internal Server Error');
    }
  });

  function connected(ws: WebSocket, user: User): void {
    const client: Client = { ws, user };
    let table: Table | null = null;
    alive.set(ws, true);
    ws.on('pong', () => alive.set(ws, true));
    ws.on('error', () => {});
    ws.on('close', () => table?.disconnect(client));
    ws.on('message', async (raw) => {
      alive.set(ws, true);
      let id: unknown;
      try {
        const data: any = JSON.parse(raw.toString());
        id = data?.id;
        const parsed = message.safeParse(data);
        if (!parsed.success) throw new AppError('That request could not be read');
        const m = parsed.data;
        const reply = (extra: object = {}) => ws.readyState === 1 && ws.send(JSON.stringify({ t: 'ok', id: m.id, ...extra }));
        if (m.t === 'ping') return void reply();
        limit(`ws:${user.id}`, 300, 60);
        if (m.t === 'join') {
          table?.disconnect(client);
          table = await getTable(m.roomId);
          await table.connect(client);
          if (ws.readyState !== 1) table.disconnect(client);
          return void reply();
        }
        if (!table) throw new AppError('Open a room first');
        switch (m.t) {
          case 'act': await table.act(user.id, m.turnId, m.type, m.amount); break;
          case 'arrange': await table.arrange(user.id, m.handId, m.cards); break;
          case 'lock': await table.lock(user.id, m.handId, m.cards); break;
          case 'sit': return void reply(await table.sit(user.id, m.seat, m.amount, m.key));
          case 'chips': return void reply(await table.buyChips(user.id, m.amount, m.key));
          case 'cancel_request': await table.cancelRequest(user.id); break;
          case 'stand': return void reply(await table.leave(user.id));
          case 'away': await table.setAway(user.id, m.away); break;
          case 'deal': await table.dealNow(user.id); break;
          case 'chat':
            limit(`chat:${user.id}`, 8, 10);
            await table.chat(user, m.body);
            break;
        }
        reply();
      } catch (e) {
        const known = e instanceof AppError;
        if (!known) console.error(`Table message from ${user.username} failed:`, e);
        if (ws.readyState === 1) ws.send(JSON.stringify({ t: 'error', id, error: known ? e.message : 'Something broke on the server. Try again' }));
      }
    });
  }

  // Find dropped phones quickly, and keep proxies from closing quiet connections.
  const beat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.get(ws)) {
        ws.terminate();
        continue;
      }
      alive.set(ws, false);
      ws.ping();
    }
  }, 20_000);
  wss.on('close', () => clearInterval(beat));
  return wss;
}
