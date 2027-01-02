import { Lock, Plus } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { money, points, pts, short, TINT } from '../lib/format.ts';
import { usePrefs } from '../lib/prefs.ts';
import type { Board, HandPlayer, HandView, Seat, TableState } from '../lib/socket.ts';
import { Avatar, Card, Chip, ChipStack } from '../lib/ui.tsx';

type XY = { x: number; y: number; side: 'left' | 'right' | 'top' | 'bottom' };

/** Where each seat goes, in pixels. Place 0 is the bottom, and the rest follow clockwise. */
function places(n: number, w: number, h: number): XY[] {
  if (w > h * 1.25) {
    return Array.from({ length: n }, (_, i) => {
      const a = Math.PI / 2 + (i * 2 * Math.PI) / n;
      const [cx, sy] = [Math.cos(a), Math.sin(a)];
      return { x: w / 2 + cx * (w / 2 - 62), y: h / 2 + sy * (h / 2 - 50), side: Math.abs(cx) > 0.72 ? (cx < 0 ? 'left' : 'right') : sy < 0 ? 'top' : 'bottom' };
    });
  }
  const rows: Record<number, [left: number[], top: number[]]> = {
    1: [[], [0.5]], 2: [[0.36], []], 3: [[0.5], [0.5]], 4: [[0.72, 0.28], []], 5: [[0.74, 0.34], [0.5]], 6: [[0.8, 0.38], [0.3, 0.7]], 7: [[0.8, 0.52, 0.24], [0.5]], 8: [[0.82, 0.55, 0.28], [0.32, 0.68]],
  };
  const [side, top] = rows[n - 1]!;
  const at = (y: number, s: 'left' | 'right'): XY => ({ x: s === 'left' ? 42 : w - 42, y: 46 + y * (h - 92), side: s });
  return [{ x: w / 2, y: h - 46, side: 'bottom' }, ...side.map((y) => at(y, 'left')), ...top.map((x): XY => ({ x: x * w, y: 34, side: 'top' })), ...[...side].reverse().map((y) => at(y, 'right'))];
}
const betSpot = (p: XY, w: number, h: number): { x: number; y: number } => {
  if (w > h * 1.25) return { x: p.x + (w / 2 - p.x) * (p.side === 'top' || p.side === 'bottom' ? 0.16 : 0.2) + (p.side === 'top' ? 66 : 0), y: p.side === 'bottom' ? h - 22 : p.side === 'top' ? p.y + 8 : p.y + (h / 2 - p.y) * 0.25 + 4 };
  if (p.side === 'top') return p.x === w / 2 ? { x: p.x + 104, y: p.y + 4 } : { x: p.x, y: p.y + 38 };
  if (p.side === 'bottom') return { x: w / 2, y: h - 15 };
  return { x: p.x + (p.side === 'left' ? 6 : -6), y: p.y + 50 };
};

export function Felt({ state, onSit }: { state: TableState; onSit: (seat: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [{ w, h }, size] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current!;
    const measure = () => size({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const o = new ResizeObserver(measure);
    o.observe(el);
    return () => o.disconnect();
  }, []);
  const { hand, seats, you } = state;
  const n = seats.length;
  const spot = places(n, w, h);
  const base = you.seat ?? 0;
  const place = (seat: number) => spot[(seat - base + n * 2) % n]!;
  const wide = w > h * 1.25;
  const pitch = (hand && hand.status !== 'complete' ? hand.format : (hand?.format ?? state.config.format)) === 'worldcup';
  const flights = useFlights(state, (s) => place(s), { w, h });
  const turn = useTurnClock(hand);
  return (
    <div ref={ref} className="relative min-h-0 flex-1" style={{ minHeight: 320 }}>
      <div className={`felt ${pitch ? 'pitch' : ''}`} style={wide ? { inset: '34px 46px 30px' } : { inset: '36px 26px 22px' }}>
        {pitch && <svg className="pitch-lines" width="100%" height="100%" aria-hidden><g fill="none" stroke="#f6efdf" strokeOpacity=".17" strokeWidth="2">{wide ? <line x1="50%" x2="50%" y1="0" y2="100%" /> : <line x1="0" x2="100%" y1="50%" y2="50%" />}<circle cx="50%" cy="50%" r={wide ? 84 : 66} /></g></svg>}
      </div>
      {w > 0 && (
        <>
          <Middle state={state} w={w} h={h} wide={wide} />
          {seats.map((s, i) => {
            const p = place(i);
            if (i === you.seat) return null;
            return <SeatPod key={i} index={i} seat={s} at={p} wide={wide} state={state} turn={turn} onSit={onSit} />;
          })}
          {hand && (hand.status === 'betting' || hand.status === 'runout') && hand.players.map((p) => {
            if (p.committed <= 0) return null;
            const from = p.seat === you.seat ? { x: w / 2, y: h + 30 } : place(p.seat);
            const b = betSpot(place(p.seat), w, h);
            const half = 20 + 3.7 * `${WORD[p.last ?? ''] ?? p.last} ${short(p.committed, state.config.unit)}`.length;
            b.x = Math.min(w - half - 3, Math.max(half + 3, b.x));
            return <div key={`${p.seat}:${hand.street}:${p.committed}`} className="bet num" style={{ left: b.x, top: b.y, '--dx': `${from.x - b.x}px`, '--dy': `${from.y - b.y}px` } as React.CSSProperties}><Chip k={p.allIn ? '#1b1030' : '#c0303f'} /><span><span className="font-[520] text-[#cfe9dc]">{WORD[p.last ?? ''] ?? p.last}</span> {short(p.committed, state.config.unit)}</span></div>;
          })}
          {flights.map((f) => <div key={f.id} className="fly" style={{ left: f.from.x, top: f.from.y, '--x': `${f.to.x}px`, '--y': `${f.to.y}px`, animationDelay: `${f.delay}ms` } as React.CSSProperties}><Chip size={22} k="#e0962a" /></div>)}
        </>
      )}
    </div>
  );
}

const WORD: Record<string, string> = { 'Small blind': 'SB', 'Big blind': 'BB' };

/** Chips slide to the pot at the end of a street, and from the pot to whoever won it. */
function useFlights(state: TableState, place: (s: number) => XY, { w, h }: { w: number; h: number }) {
  const [list, set] = useState<{ id: number; from: { x: number; y: number }; to: { x: number; y: number }; delay: number }[]>([]);
  const before = useRef<HandView | null>(null);
  const n = useRef(0);
  useEffect(() => {
    const was = before.current;
    const now = state.hand;
    before.current = now;
    if (!w || !now || !was || was.id !== now.id) return;
    const pot = { x: w / 2, y: w > h * 1.25 ? h * 0.27 : h * 0.3 };
    const fresh: typeof list = [];
    if (was.street !== now.street || (was.status === 'betting' && now.status !== 'betting')) for (const p of was.players) if (p.committed > 0) fresh.push({ id: ++n.current, from: betSpot(place(p.seat), w, h), to: pot, delay: 0 });
    if (was.status !== 'complete' && now.status === 'complete') for (const p of now.players) if (p.won > 0) for (const d of [0, 90, 180]) fresh.push({ id: ++n.current, from: pot, to: p.seat === state.you.seat ? { x: w / 2, y: h } : place(p.seat), delay: 650 + d });
    if (!fresh.length) return;
    set((l) => [...l, ...fresh]);
    const ids = new Set(fresh.map((f) => f.id));
    setTimeout(() => set((l) => l.filter((f) => !ids.has(f.id))), 1500);
  }, [state.at]);
  return list;
}

/** Start each countdown once, from the time the server says is left. */
export function useTurnClock(hand: HandView | null) {
  const clock = useRef<{ key: string; ms: number; used: number }>({ key: '', ms: 0, used: 0 });
  if (!hand || hand.toAct === null || hand.turnMs === null) return null;
  const key = `${hand.id}:${hand.turnId}`;
  if (clock.current.key !== key) clock.current = { key, ms: hand.turnMs, used: 1 - hand.turnMs / hand.turnTotalMs };
  return { ...clock.current, seat: hand.toAct };
}

/** The one countdown everybody shares while cards are being locked. */
export function useLockClock(hand: HandView | null) {
  const clock = useRef<{ key: string; ms: number; used: number }>({ key: '', ms: 0, used: 0 });
  if (!hand || hand.lockMs === null) return null;
  const key = `${hand.id}:lock`;
  if (clock.current.key !== key) clock.current = { key, ms: hand.lockMs, used: 1 - hand.lockMs / hand.lockTotalMs };
  return clock.current;
}
export const Locked = ({ className = '' }: { className?: string }) => <span className={`inline-flex items-center gap-1 rounded-full bg-win px-2 text-[12px] font-[720] leading-[18px] text-[#0b2a1b] ${className}`}><Lock size={11} strokeWidth={3} />LOCKED</span>;

function Middle({ state, w, h, wide }: { state: TableState; w: number; h: number; wide: boolean }) {
  const { hand, config, session } = state;
  const unit = config.unit;
  if (!hand) {
    return <div className="absolute inset-0 z-[1] grid place-items-center px-24 text-center"><p className="text-balance text-lg font-[560] text-[#d7efe2]">{!session ? 'No session is running' : state.paused ? 'Dealing is paused' : session.timeUp ? 'Session time is up' : state.seats.filter((s) => s && s.stack > 0 && !s.away).length < 2 ? 'The first hand starts when two players have chips' : config.autoDeal ? 'Shuffling' : 'Waiting for the deal'}</p></div>;
  }
  const many = hand.boards.length > 1;
  const cup = hand.format === 'worldcup';
  const seated = state.you.seat !== null;
  const n = state.seats.length;
  const topSeat = wide ? n % 2 === 0 : ![1, 3, 5].includes(n);
  const row = wide && cup;
  // Cards are as big as the felt allows, between the seats and under anyone sitting at the top.
  const above = wide ? (topSeat && !row ? (many ? 82 : 46) : 20) : topSeat ? 62 : 30;
  const done = hand.status === 'complete';
  // 2-2 Texas shows the outcome in place of the third board when there was none. Everywhere else it goes under the boards.
  const lines = hand.format === 'twotwo' && !hand.third ? [] : outcome(state, hand);
  const rows = many ? (row ? 1 : cup ? 2 : 3) : 1;
  const tall = ((h - above - 62 - (wide ? 20 : 0) - (lines.length && lines.length * 18 + 8)) / rows - (cup && !row ? 40 : 27)) / 1.38;
  const broad = row ? (w - 430) / 9.8 : (w - (wide ? 340 : n > 2 ? 186 : 90)) / 5;
  const cw = Math.floor(Math.max(25, Math.min(many ? (wide ? (row ? 64 : 58) : 48) : wide ? 84 : 58, tall, broad)));
  const gap = Math.max(3, Math.round(cw * 0.09));
  const side = hand.pots.length > 1 ? hand.pots : [];
  const views = hand.boards.map((b, i) => <BoardRow key={b.key} b={b} i={i} hand={hand} state={state} cw={cw} gap={gap} many={many} />);
  const crowdedTop = topSeat && (hand.status === 'third' || (done && hand.result?.type === 'showdown'));
  return (
    <div className="pointer-events-none absolute inset-0 z-[1] flex flex-col items-center justify-center gap-1.5" style={{ paddingTop: above, paddingBottom: 26 }}>
      <div className={`num flex flex-col items-center text-center leading-tight ${crowdedTop && many ? 'invisible' : ''}`}>
        <div className="flex items-end gap-2"><ChipStack amount={hand.pot} bb={hand.bb} /><span className="text-[17px] font-[680]"><span className="font-[520] text-[#cfe9dc]">Pot</span> {money(hand.pot, unit)}</span></div>
        {side.length > 1 && <span className="text-[13px] text-[#cfe9dc]">{side.map((p, i) => `${i ? `side ${side.length > 2 ? `${i} ` : ''}` : 'main '}${money(p.amount, unit)}`).join(', ')}</span>}
      </div>
      {row ? <div className="flex items-start gap-7">{views}</div>
        : cup ? <div style={{ width: cw * 5 + gap * 4 }}>{views[0]}<div className="mt-1.5 flex items-start justify-between">{views[1]}{views[2]}</div></div>
        : <div className={`flex flex-col ${many ? 'gap-1.5' : ''}`}>{views}</div>}
      {lines.length > 0 && <div className={`mt-1 grid justify-items-center px-3 py-0.5 ${lines.length > 1 ? 'rounded-xl' : 'rounded-full'}`} style={{ background: '#072a1ee6' }}>{lines.map((t) => <p key={t} className="num whitespace-nowrap text-[13.5px] font-[680] leading-[18px] text-gold">{t}</p>)}</div>}
      {!seated && <Status state={state} className="text-[#d7efe2]" />}
    </div>
  );
}

/** One line on what the table is waiting for. */
export function Status({ state, className = '' }: { state: TableState; className?: string }) {
  const hand = state.hand;
  const [now, tick] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => tick(Date.now()), 500); return () => clearInterval(t); }, []);
  const name = (seat: number) => hand?.players.find((p) => p.seat === seat)?.name;
  let text = '';
  if (!hand) text = '';
  else if (hand.status === 'runout') text = 'All in. Dealing the rest';
  else if (hand.status === 'complete') {
    if (hand.result?.type === 'uncontested') text = `${hand.players.filter((p) => p.won > 0).map((p) => p.name).join()} wins, everyone else folded`;
    else if (state.nextHandIn !== null) text = `Next hand in ${Math.max(0, Math.ceil((state.nextHandIn - (now - state.at)) / 1000))}`;
    if (state.paused) text = 'Dealing is paused';
    else if (state.session?.timeUp) text = 'Session time is up';
    else if (state.nextHandIn === null && hand.result?.type !== 'uncontested') text = state.seats.filter((s) => s && s.stack > 0 && !s.away).length < 2 ? 'Waiting for another player' : 'Waiting for the deal';
  } else if (hand.status === 'third') {
    const names = hand.third!.map((s) => (s === state.you.seat ? 'you' : name(s)!));
    text = `Third round for the ${prize(hand)}: ${names.length > 2 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names.join(' and ')}`;
  } else if (hand.status === 'locking') {
    const open = hand.players.filter((p) => !p.folded && !p.locked && p.seat !== state.you.seat).map((p) => p.name);
    if (open.length) text = `Waiting for ${open.length > 2 ? `${open[0]} and ${open.length - 1} others` : open.join(' and ')} to lock`;
  } else if (hand.toAct !== null && hand.toAct !== state.you.seat) text = `Waiting for ${name(hand.toAct)}`;
  return <p className={`num min-h-5 text-center text-[15px] font-[560] leading-tight ${className}`} aria-live="polite">{text}</p>;
}

/** Who won a game and how much, in one line. */
function payText(r: NonNullable<Board['result']>, state: TableState, hand: HandView): string {
  const unit = state.config.unit;
  const name = (seat: number) => (seat === state.you.seat ? 'You' : hand.players.find((p) => p.seat === seat)?.name ?? '');
  // With side pots, a game can pay different players different amounts.
  // Where pots are won on points, a board gives a point instead of chips.
  if (r.amount === 0) return `${r.winners.map((x) => name(x.seat)).join(', ')} +${pts(1 / r.winners.length)}`;
  return new Set(r.winners.map((x) => x.amount)).size > 1 ? r.winners.map((x) => `${name(x.seat)} ${short(x.amount, unit)}`).join(', ')
    : `${r.winners.map((x) => name(x.seat)).join(', ')} ${short(r.winners[0]!.amount, unit)}${r.winners.length > 1 ? ' each' : ''}`;
}

/** Who took each pot on points, in a line or two. Pots that went to the same players with the same score are added up. */
function outcome(state: TableState, hand: HandView): string[] {
  if (hand.status !== 'complete') return [];
  const name = (seat: number) => (seat === state.you.seat ? 'You' : hand.players.find((p) => p.seat === seat)?.name ?? '');
  const lines = new Map<string, { pots: string[]; who: number[]; amount: number; score: number }>();
  hand.pots.forEach((pot, i) => {
    const won = pot.shares?.find((s) => s.board === -1)?.winners;
    if (!won || !pot.points) return;
    const score = pot.points.find((p) => p.seat === won[0]!.seat)!.points;
    const key = `${won.map((w) => w.seat).sort().join()}:${score}`;
    const line = lines.get(key) ?? { pots: [], who: won.map((w) => w.seat).sort((a, b) => Number(b === state.you.seat) - Number(a === state.you.seat)), amount: 0, score };
    line.pots.push(i === 0 ? 'Main' : hand.pots.length > 2 ? `Side ${i}` : 'Side');
    line.amount += won.reduce((n, w) => n + w.amount, 0);
    lines.set(key, line);
  });
  return [...lines.values()].map(({ pots, who, amount, score }) => {
    const names = who.map(name);
    const all = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]!;
    const verb = who.length > 1 ? 'split' : all === 'You' ? 'take' : 'takes';
    return `${lines.size > 1 ? `${pots.join(', ')}: ` : ''}${all} ${verb} ${short(amount, state.config.unit)}${who.length > 2 ? '' : who.length > 1 ? `, ${points(score)} each` : ` with ${points(score)}`}`; // the score is on every seat too, so a long list of names goes without it
  });
}
/** What a player scored for the main pot, once the hand is over. */
export const scoreOf = (hand: HandView | null, seat: number): number | null => (hand?.status === 'complete' ? hand.pots[0]?.points?.find((p) => p.seat === seat)?.points ?? null : null);
/** What the third round is for. With side pots, someone can take the main pot outright while others play on for the rest. */
function prize(hand: HandView): string {
  const [one, two] = [hand.boards[0]!.result!.winners, hand.boards[1]!.result!.winners];
  return one.filter((w) => two.some((x) => x.seat === w.seat)).length === 1 ? 'side pot' : 'pot';
}

function BoardRow({ b, i, hand, state, cw, gap, many }: { b: Board; i: number; hand: HandView; state: TableState; cw: number; gap: number; many: boolean }) {
  const { fourColour: four } = usePrefs();
  const unit = state.config.unit;
  const r = b.result;
  const tint = many ? TINT[i]! : TINT[0]!;
  const name = (seat: number) => (seat === state.you.seat ? 'You' : hand.players.find((p) => p.seat === seat)?.name ?? '');
  const wilds = b.key === 'teenpatti' && b.cards.length ? [...new Set(b.cards.map((c) => (c[0] === 'T' ? '10' : c[0]!)))].join(' and ') : '';
  const own = b.slots < 5;
  const width = cw * 5 + gap * 4;
  const paid = r ? payText(r, state, hand) : '';
  // 2-2 Texas keeps a place for the board that is dealt only when the two Omaha boards have different winners.
  const spare = hand.format === 'twotwo' && b.key === 'texas' && !b.cards.length;
  const swept = spare && hand.status === 'complete' && hand.result?.type === 'showdown';
  const aside = r && !own ? paid : spare && hand.status !== 'third' ? (hand.status === 'complete' ? 'Not needed' : 'Only if split') : hand.status === 'third' && b.key === 'texas' ? `For the ${prize(hand)}` : '';
  if (swept && outcome(state, hand).length) return <div className="grid place-items-center rounded-xl px-3 py-2 text-center" style={{ width, background: '#072a1ecc' }}>{outcome(state, hand).map((t) => <p key={t} className="num text-balance text-[15px] font-[660] leading-snug text-gold">{t}</p>)}</div>;
  return (
    <section aria-label={b.label} style={{ width: own ? (b.slots === 1 ? cw * 2.35 : cw * 2 + gap + 26) : width, '--c': tint } as React.CSSProperties}>
      {many && (
        <div className="mb-[3px] flex items-baseline justify-between gap-2 text-[13px] leading-[17px]">
          <span className="whitespace-nowrap font-[680]" style={{ color: tint }}>{b.label}</span>
          {aside && <span className={`num truncate ${r ? 'font-[640]' : 'text-[#cfe9dc]'}`}>{aside}</span>}
        </div>
      )}
      <div className="relative flex items-center" style={{ gap }}>
        {Array.from({ length: b.slots }, (_, k) => {
          const c = b.cards[k];
          const used = Boolean(c && r && !own && r.cards.includes(c));
          return c ? <Card key={c} c={c} w={cw} four={four} className="flip" delay={k < 3 && (hand.street === 'flop' || (hand.status === 'third' && b.cards.length === 3)) ? k * 90 + i * 60 : i * 60} hit={used} tint={tint} dim={Boolean(r) && !own && !used} /> : <div key={k} className={`slot ${spare && hand.status !== 'third' ? 'opacity-50' : ''}`} style={{ '--w': `${cw}px` } as React.CSSProperties} />;
        })}
        {b.key === 'closest' && b.target && <span className="num ml-1 font-display leading-none" style={{ fontSize: cw * (b.target.length > 3 ? 0.5 : 0.64), color: tint }}>{b.target}</span>}
        {r?.handName && !own && <span className="absolute -bottom-1.5 left-1/2 w-max max-w-[128%] -translate-x-1/2 truncate rounded-full px-2.5 py-px text-[12.5px] font-[660] text-[#1d1230]" style={{ background: tint }}>{r.handName}</span>}
      </div>
      {wilds && !r && <p className="mt-1 whitespace-nowrap text-[13px] font-[620] leading-4">Wild: {wilds}</p>}
      {r && own && <p className="num mt-1 text-[13px] font-[620] leading-[15px]"><span style={{ color: tint }}>{r.handName}</span><br />{paid}</p>}
      {r && !many && <p className="num mt-2.5 text-center font-[640]">{r.winners.map((x) => `${name(x.seat)} ${money(x.amount, unit)}`).join(', ')}</p>}
    </section>
  );
}

/** A player's cards split into the games they belong to. */
export function CardGroups({ hand, p, w, row, four, label, brief, holding, onCard, sel }: { hand: HandView; p: HandPlayer; w: number; row: boolean; four: boolean; label?: boolean; brief?: boolean; holding?: (string | null)[]; onCard?: ((c: string) => void) | undefined; sel?: string | null }) {
  const many = hand.boards.length > 1;
  return (
    <div className={`flex justify-center ${row ? 'items-start' : 'flex-wrap'}`} style={label ? { gap: 12 } : row ? { gap: 4 } : { gap: 3, width: many || w < 20 ? w * 4 + 8 : w * 2 + 4 }}>
      {hand.boards.map((b, i) => {
        const won = b.result?.winners.some((x) => x.seat === p.seat);
        // Out of a board: lost it, or not playing the third round of 2-2 Texas.
        const lost = (Boolean(b.result) && !won) || Boolean(hand.third && b.key === 'texas' && !hand.third.includes(p.seat));
        const named = p.hands?.[i];
        return (
          <div key={b.key} className="flex flex-col items-center">
            <div className={`flex ${!row && !many ? 'flex-wrap' : ''}`} style={{ gap: label ? 3 : 1.5, paddingBottom: many ? (label ? 5 : 2.5) : 0, borderBottom: many ? `${label ? 3.5 : 2}px solid ${TINT[i]}` : undefined }}>
              {p.cards!.slice(...b.hole).map((c, k) => {
                // In Omaha only the two chosen cards play, so only they stand out.
                const plays = !p.pick || p.pick.includes(c);
                const card = <Card c={c} w={w} four={four} tint={TINT[i]} hit={c === sel || (p.pick && !onCard ? plays && (won || !b.result) : p.pick ? plays : won)} dim={p.folded || (lost && many) || (!plays && !onCard)} className={`${label ? 'dealt' : 'flip'} ${c === sel ? 'lifted' : ''}`} delay={(b.hole[0] + k) * 45} />;
                return onCard ? <button key={c} type="button" className="cardbtn" aria-pressed={c === sel || Boolean(p.pick?.includes(c))} onClick={() => onCard(c)}>{card}</button> : <div key={c}>{card}</div>;
              })}
            </div>
            {label && !brief && <p className="mt-1 text-center text-[13px] leading-[15px]" style={{ width: Math.max(many ? 92 : 220, (w + 3) * (b.hole[1] - b.hole[0]) + 8), minHeight: many ? 45 : 15 }}>{many && <span className="block font-[660]" style={{ color: TINT[i] }}>{b.label}</span>}<span className="text-mute">{named?.name ?? holding?.[i] ?? ''}</span>{named?.note && <span className="block text-[12px] text-mute">{plain(named.note)}</span>}</p>}
          </div>
        );
      })}
    </div>
  );
}
const GLYPH: Record<string, string> = { s: '♠', h: '♥', d: '♦', c: '♣' };
/** "4c plays as As" reads better with suit signs. */
const plain = (s: string) => s.replace(/\b([2-9TJQKA])([shdc])\b/g, (_m, r, u) => `${r === 'T' ? '10' : r}${GLYPH[u]}\uFE0E`);

function SeatPod({ index, seat: s, at, wide, state, turn, onSit }: { index: number; seat: Seat | null; at: XY; wide: boolean; state: TableState; turn: ReturnType<typeof useTurnClock>; onSit: (i: number) => void }) {
  const { hand, you, config, session } = state;
  const { fourColour: four } = usePrefs();
  const lockClock = useLockClock(hand);
  const pos = { left: at.x, top: at.y };
  const size = wide ? 54 : 44;
  if (!s) {
    const open = you.seat === null && session && index < config.maxPlayers;
    return <div className="seat" style={pos}>{open ? <button onClick={() => onSit(index)} aria-label={`Sit in seat ${index + 1}`} className="grid size-14 place-items-center rounded-full border-2 border-dashed border-gold bg-[#0a3f2fcc] text-gold"><Plus size={18} className="-mb-2" /><span className="text-[13px] font-[660] leading-none">Sit</span></button> : <span className="size-10 rounded-full border-2 border-dashed border-[#ffffff26] bg-[#0002]" />}</div>;
  }
  const p = hand?.players.find((x) => x.userId === s.userId);
  const done = hand?.status === 'complete';
  const locking = hand?.status === 'locking' && p && !p.folded;
  const reviewing = Boolean(locking && !p.locked);
  const acting = turn?.seat === index;
  const ring = acting ? turn : reviewing ? lockClock : null;
  const out = !p || p.folded;
  const open = done || hand?.status === 'third'; // the third round of 2-2 Texas is played with every hand face up
  const show = p?.cards && open && !p.folded;
  const note = locking ? (p.locked ? 'LOCKED' : 'Reviewing') : hand?.status === 'third' && !out ? null : s.waiting ? 'Buying in' : s.leaving ? 'Leaving' : p && !done && p.folded ? 'Folded' : p && !done && p.allIn ? 'All-in' : p && !done ? p.last : !s.online ? 'Offline' : s.away ? 'Sitting out' : s.stack === 0 ? 'No chips' : null;
  const won = done && (p?.won ?? 0) > 0;
  const score = p ? scoreOf(hand, p.seat) : null;
  const many = (hand?.boards.length ?? 1) > 1;
  const flat = !wide && at.side === 'top'; // name beside the medallion, to leave room for the boards
  const bare = Boolean(show && p && (p.cardCount > 3 || state.seats.length > 6) && !wide && !flat); // at a showdown the cards matter more than the medallion
  return (
    <div className={`seat ${won ? 'win' : ''} ${flat ? 'flat' : ''}`} style={pos}>
      <div className={`relative ${bare ? 'hidden' : ''}`}>
        {p && !p.folded && !open && <div className="absolute -top-[13px] left-1/2 flex -translate-x-1/2" aria-label={`${p.cardCount} cards`}>{Array.from({ length: p.cardCount }, (_, k) => <div key={k} style={{ marginLeft: k ? -8 : 0, transform: `rotate(${(k - (p.cardCount - 1) / 2) * 7}deg)` }}><Card c={null} w={15} /></div>)}</div>}
        <span className="relative block rounded-full"><Avatar name={s.name} n={s.avatar} size={size} dim={(out && !done && Boolean(hand)) || !s.online || s.away} />
          {ring && <svg key={ring.key} className="countdown" viewBox="0 0 40 40" aria-hidden><circle cx="20" cy="20" r="17.800" pathLength={100} style={{ '--from': `${ring.used * 100}`, animationDuration: `${ring.ms}ms` } as React.CSSProperties} /></svg>}</span>
        {(hand?.button ?? state.button) === index && <span className={`absolute bottom-0 grid size-[19px] place-items-center rounded-full bg-ivory text-[11px] font-[760] text-[#1d1230] shadow ${flat ? '-left-2' : '-right-2 bottom-2'}`} aria-label="Dealer">D</span>}
      </div>
      <div className="plate relative">
        {score !== null && !p!.folded && <span className={`num absolute -top-[11px] rounded-full ${at.side === 'right' ? '-left-1.5' : '-right-1.5'} bg-[#d8f5e6] px-1.5 text-[11.5px] font-[740] leading-[16px] text-[#0b2a1b]`} aria-label={points(score)}>{pts(score)} {score === 1 ? 'pt' : 'pts'}</span>}
        <span className="block truncate text-[13px] font-[620]">{s.name}</span>
        <span className="num flex items-center justify-center gap-1 text-[14px] font-[700] text-gold">{won ? `+${short(p!.won, config.unit)}` : short(s.stack + (done ? s.pending : 0), config.unit)}</span>
      </div>
      {note === 'LOCKED' ? <Locked className="mt-0.5" /> : note && !show && !(p && p.committed > 0 && !done && !locking) && <span className={`mt-0.5 rounded-full px-2 text-[12px] font-[640] leading-[17px] ${note === 'All-in' ? 'bg-[#c0303f] text-white' : acting ? 'hidden' : 'bg-[#0009] text-[#e5def2]'}`}>{note}</span>}
      {show && hand && <div className={flat ? 'absolute left-1/2 top-full mt-[3px] -translate-x-1/2' : 'mt-1'}><CardGroups hand={hand} p={p} w={at.side === 'top' || at.side === 'bottom' ? 21 : !wide && (many || (state.seats.length > 6 && p.cardCount > 3)) ? 18 : 22} row={at.side === 'top' || at.side === 'bottom'} four={four} /></div>}
    </div>
  );
}
