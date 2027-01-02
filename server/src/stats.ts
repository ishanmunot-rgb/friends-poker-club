import { db, type Row } from './db/index.ts';
import { FORMATS, type Format } from './engine/formats.ts';
import { notFound } from './errors.ts';

export type Period = 'session' | 'week' | 'month' | 'all';

export async function leaderboard(roomId: string, period: Period) {
  const where = {
    session: 'AND st.session_id = (SELECT id FROM poker.game_sessions WHERE room_id = $1 ORDER BY number DESC LIMIT 1)',
    week: "AND st.started_at > now() - interval '7 days'",
    month: "AND st.started_at > now() - interval '30 days'",
    all: '',
  }[period];
  const players = await db.query(
    `SELECT u.id AS user_id, u.display_name AS name, u.avatar, COUNT(*)::int AS sessions, SUM(st.buy_ins)::int AS buy_ins, SUM(st.cash_outs)::int AS cash_outs,
       SUM(st.in_play)::int AS in_play, SUM(st.net)::int AS net, MAX(st.net)::int AS best_session, MIN(st.net)::int AS worst_session,
       SUM(st.hands_played)::int AS hands_played, SUM(st.hands_won)::int AS hands_won, ROUND(AVG(st.net))::int AS average
     FROM poker.statistics st JOIN poker.users u ON u.id = st.user_id WHERE st.room_id = $1 ${where}
     GROUP BY u.id ORDER BY net DESC, name`, [roomId]);
  const pick = (k: string, dir: 1 | -1) => {
    const p = [...players].sort((a, b) => dir * (b[k] - a[k]))[0];
    return p && dir * p[k] > 0 ? { name: p.name, userId: p.user_id, amount: p[k] } : null;
  };
  return { players, highlights: { topProfit: pick('net', 1), biggestLoss: pick('net', -1), bestSession: pick('best_session', 1) } };
}

/** A player's record. Other people only see rooms they share with that player. */
export async function profile(viewerId: string, userId: string) {
  const [user] = await db.query('SELECT id, username, display_name, avatar, created_at FROM poker.users WHERE id = $1', [userId]);
  if (!user) throw notFound('That player');
  const shared = viewerId === userId ? '' : `AND st.room_id IN (SELECT room_id FROM poker.room_members WHERE user_id = '${uuid(viewerId)}' AND status = 'active')`;
  const sessions = await db.query(
    `SELECT st.*, r.name AS room_name FROM poker.statistics st JOIN poker.rooms r ON r.id = st.room_id WHERE st.user_id = $1 ${shared} ORDER BY st.started_at DESC`, [userId]);
  if (viewerId !== userId && !sessions.length) {
    const [known] = await db.query(
      `SELECT 1 AS yes FROM poker.room_members a JOIN poker.room_members b ON a.room_id = b.room_id
       WHERE a.user_id = $1 AND b.user_id = $2 AND a.status = 'active' AND b.status = 'active' LIMIT 1`, [viewerId, userId]);
    if (!known) throw notFound('That player');
  }
  const sum = (k: string) => sessions.reduce((s, x) => s + x[k], 0);
  const rooms = new Map<string, Row>();
  for (const s of sessions) {
    const r = rooms.get(s.room_id) ?? { roomId: s.room_id, name: s.room_name, sessions: 0, net: 0 };
    r.sessions++;
    r.net += s.net;
    rooms.set(s.room_id, r);
  }
  const nets = sessions.map((s) => s.net as number);
  return {
    user,
    totals: {
      sessions: sessions.length, buy_ins: sum('buy_ins'), cash_outs: sum('cash_outs'), in_play: sum('in_play'), net: sum('net'), hands_played: sum('hands_played'), hands_won: sum('hands_won'),
      best_session: nets.length ? Math.max(...nets) : 0, worst_session: nets.length ? Math.min(...nets) : 0, average: nets.length ? Math.round(sum('net') / nets.length) : 0,
    },
    rooms: [...rooms.values()],
    sessions: sessions.slice(0, 60),
  };
}
function uuid(s: string): string {
  if (!/^[0-9a-f-]{36}$/i.test(s)) throw notFound('That player');
  return s;
}

export async function handList(roomId: string, o: { sessionId?: string | undefined; before?: string | undefined }): Promise<Row[]> {
  return db.query(
    `SELECT h.id, h.number, h.format, h.status, h.result_type, h.pot, h.small_blind, h.big_blind, h.ended_at, s.number AS session_number, s.id AS session_id,
       (SELECT jsonb_agg(jsonb_build_object('name', u.display_name, 'won', hp.won, 'userId', u.id) ORDER BY hp.won DESC)
        FROM poker.hand_players hp JOIN poker.users u ON u.id = hp.user_id WHERE hp.hand_id = h.id AND hp.won > 0) AS winners
     FROM poker.hands h JOIN poker.game_sessions s ON s.id = h.session_id
     WHERE s.room_id = $1 AND ($2::uuid IS NULL OR s.id = $2) AND ($3::timestamptz IS NULL OR h.ended_at < $3) ORDER BY h.ended_at DESC LIMIT 40`,
    [roomId, o.sessionId ?? null, o.before ?? null]);
}

/** One finished hand. Cards that were folded or never shown stay hidden from everyone but their owner. */
export async function handDetail(viewerId: string, handId: string) {
  const [hand] = await db.query(
    `SELECT h.*, s.room_id, s.number AS session_number FROM poker.hands h JOIN poker.game_sessions s ON s.id = h.session_id
     JOIN poker.room_members m ON m.room_id = s.room_id AND m.user_id = $2 AND m.status = 'active' WHERE h.id = $1`, [handId, viewerId]);
  if (!hand) throw notFound('That hand');
  const [players, cards, bets, pots] = await Promise.all([
    db.query(`SELECT hp.*, u.display_name AS name, u.avatar FROM poker.hand_players hp JOIN poker.users u ON u.id = hp.user_id WHERE hp.hand_id = $1 ORDER BY hp.seat`, [handId]),
    db.query(`SELECT card, role, user_id, board, slot FROM poker.cards WHERE hand_id = $1 ORDER BY board, slot`, [handId]),
    db.query(`SELECT seq, user_id, street, action, amount, to_total, all_in, auto FROM poker.bets WHERE hand_id = $1 ORDER BY seq`, [handId]),
    db.query(`SELECT pot, board, amount, winners FROM poker.pots WHERE hand_id = $1 ORDER BY pot, board`, [handId]),
  ]);
  const boards: string[][] = [];
  for (const c of cards) if (c.role === 'board') (boards[c.board] ??= [])[c.slot] = c.card;
  const spec = FORMATS[hand.format as Format];
  return {
    hand,
    boards: Array.from(boards, (b) => b ?? []),
    players: players.map(({ allocation, hand_names, ...p }) => {
      if (!p.shown && p.user_id !== viewerId) return { ...p, cards: null, pick: null, hand_names: null };
      const dealt = cards.filter((c) => c.role === 'hole' && c.user_id === p.user_id).map((c) => c.card as string);
      // Show cards where they were locked. Hands from before card locking show them as dealt.
      const locked = allocation ? spec.boards.flatMap((b) => allocation[b.key] as string[]) : null;
      return { ...p, hand_names, cards: spec.arrange === 'swap' && locked ? locked : dealt, pick: spec.arrange === 'pick' ? locked : null };
    }),
    bets, pots,
  };
}
