import { useEffect, useState } from 'react';
import { get, useData } from '../lib/api.ts';
import { dateTime, GAME, money, points, TINT, type Unit } from '../lib/format.ts';
import { usePrefs } from '../lib/prefs.ts';
import { Card, Loading, Problem, Sheet, useAction } from '../lib/ui.tsx';

export function HandHistory({ roomId, sessionId, unit, refresh }: { roomId: string; sessionId?: string; unit: Unit; refresh?: unknown }) {
  const path = `/rooms/${roomId}/hands${sessionId ? `?session=${sessionId}` : ''}`;
  const { data, error, reload } = useData<{ hands: any[] }>(path);
  const [more, setMore] = useState<any[]>([]);
  const [end, setEnd] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const { busy, run } = useAction();
  useEffect(() => { setMore([]); setEnd(false); void reload(); }, [path, refresh]);
  if (error && !data) return <Problem text={error} retry={reload} />;
  if (!data) return <Loading />;
  const hands = [...data.hands, ...more];
  if (!hands.length) return <p className="text-mute">No hands have been played yet.</p>;
  return (
    <>
      <ul className="panel divide-y divide-line">{hands.map((h) => (
        <li key={h.id}><button onClick={() => setOpen(h.id)} className="flex min-h-16 w-full items-center justify-between gap-3 px-4 py-2.5 text-left">
          <span className="min-w-0"><span className="num block font-[640]">Hand {h.number}{!sessionId && <span className="font-normal text-mute">, session {h.session_number}</span>}</span>
            <span className="block truncate text-[15px] text-mute">{h.status === 'void' ? 'Cancelled, chips returned' : `${(h.winners ?? []).map((w: any) => w.name).join(', ')} won`}</span></span>
          <span className="num shrink-0 text-right"><span className="block font-[640]">{money(h.pot, unit)}</span><span className="text-sm text-mute">{GAME[h.format]}</span></span>
        </button></li>))}</ul>
      {data.hands.length === 40 && !end && <button className="btn btn-plain mt-4 w-full" disabled={busy} onClick={() => run(async () => { const r = await get(`${path}${path.includes('?') ? '&' : '?'}before=${encodeURIComponent(hands.at(-1).ended_at)}`); setMore((m) => [...m, ...r.hands]); if (r.hands.length < 40) setEnd(true); })}>Show older hands</button>}
      {open && <HandDetail id={open} unit={unit} onClose={() => setOpen(null)} />}
    </>
  );
}

const LABELS: Record<string, { board: string[]; hole: [number, number][] }> = {
  holdem: { board: ["Texas Hold'em"], hole: [[0, 2]] }, omaha: { board: ['Omaha'], hole: [[0, 4]] },
  twotwo: { board: ['Omaha 1', 'Omaha 2', 'Texas'], hole: [[0, 2], [2, 4], [4, 6]] }, worldcup: { board: ['Omaha', 'Closest To', 'Teen Patti'], hole: [[0, 2], [2, 4], [4, 7]] },
  lines: { board: ['Line 1', 'Line 2', 'Line 3'], hole: [[0, 2], [2, 4], [4, 6]] },
};
/** When and how a player's cards were fixed. Hands from before card locking have nothing to say here. */
const lockText = (p: any): string => {
  if (!p.locked_at) return '';
  const at = new Date(p.locked_at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true });
  return p.locked_by === 'player' ? `Locked at ${at}` : p.locked_by === 'timeout' ? `Locked automatically at ${at}, time ran out` : `Locked automatically at ${at}`;
};
const STREET: Record<string, string> = { preflop: 'Before the flop', flop: 'Flop', turn: 'Turn', river: 'River', showdown: 'Showdown' };
const DID: Record<string, string> = { small_blind: 'posts the small blind', big_blind: 'posts the big blind', fold: 'folds', check: 'checks', call: 'calls', bet: 'bets', raise: 'raises to', returned: 'gets back' };

function HandDetail({ id, unit, onClose }: { id: string; unit: Unit; onClose: () => void }) {
  const { data, error } = useData(`/hands/${id}`);
  const { fourColour: four } = usePrefs();
  if (!data) return <Sheet title="Hand" onClose={onClose}>{error ? <p>{error}</p> : <Loading />}</Sheet>;
  const { hand, boards, players, bets, pots } = data;
  const L = LABELS[hand.format]!;
  const name = (u: string) => players.find((p: any) => p.user_id === u)?.name ?? 'Player';
  const third = hand.details?.third;
  const scores: Record<string, number>[] | undefined = hand.details?.points;
  const streets = [...new Set<string>(bets.map((b: any) => b.street))];
  return (
    <Sheet title={`Hand ${hand.number}`} onClose={onClose} wide>
      <p className="num text-mute">{GAME[hand.format]}, {money(hand.small_blind, unit)}/{money(hand.big_blind, unit)}, {dateTime(hand.ended_at)}</p>
      {hand.status === 'void' ? <p className="mt-4">This hand was cancelled. Every chip went back to its owner.</p> : (
        <div className="mt-5 grid gap-6">
          {L.board.map((label, b) => {
            const shares = pots.filter((p: any) => p.board === b);
            const own: string[] = boards[b] ?? [];
            const decided = hand.details?.boards[b];
            return (own.length > 0 || shares.length > 0) && (
              <div key={label}>
                <p className="mb-1.5 font-[640]" style={{ color: L.board.length > 1 ? TINT[b] : undefined }}>{hand.result_type === 'uncontested' && !own.length ? 'No cards on the board' : label}{third && b === 2 && <span className="font-normal text-mute">, third round for the pot</span>}</p>
                <div className="flex gap-1.5">{own.map((c: string) => <Card key={c} c={c} w={42} four={four} />)}</div>
                {shares.map((s: any) => <p key={s.pot} className="num mt-1.5 text-[15px]">{pots.some((x: any) => x.pot > 0) && <span className="text-mute">{s.pot === 0 ? 'Main pot: ' : `Side pot ${s.pot}: `}</span>}{s.winners.map((w: any) => `${name(w.userId)} ${money(w.amount, unit)}`).join(', ')}</p>)}
                {/* Where the pot is won on points, a board pays nothing itself, so say who won it. */}
                {!shares.length && decided?.winners.length > 0 && <p className="mt-1.5 text-[15px]">{decided.winners.map(name).join(', ')} <span className="text-mute">{decided.winners.length > 1 ? 'tie ' : ''}with {decided.hand}</span></p>}
              </div>
            );
          })}
          {pots.filter((p: any) => p.board === -1).map((s: any) => <p key={s.pot} className="num">{pots.some((x: any) => x.pot > 0) && <span className="text-mute">{s.pot === 0 ? 'Main pot: ' : `Side pot ${s.pot}: `}</span>}{s.winners.map((w: any, i: number) => <span key={w.userId}>{i > 0 && ', '}<b>{name(w.userId)}</b> {money(w.amount, unit)}</span>)}
            {/* Hands from before points were counted in every game have no scores. */}
            {scores?.[s.pot] ? <span className="mt-0.5 block text-[15px] text-mute">{Object.entries<number>(scores[s.pot]).sort((a, b) => b[1] - a[1]).map(([u, n]) => `${name(u)} ${points(n)}`).join(', ')}</span> : <span className="text-mute">, won both boards</span>}</p>)}
          <ul className="grid gap-4">{players.map((p: any) => (
            <li key={p.user_id} className="border-t border-line pt-3">
              <div className="flex justify-between gap-3"><span className="font-[640]">{p.name}{p.folded && <span className="font-normal text-mute">, folded</span>}</span><span className={`num font-[640] ${p.won - p.invested > 0 ? 'text-win' : p.won - p.invested < 0 ? 'text-loss' : ''}`}>{p.won - p.invested > 0 ? '+' : ''}{money(p.won - p.invested, unit)}</span></div>
              {p.cards ? <div className="mt-2 flex flex-wrap gap-4">{L.hole.map(([a, z], g) => <div key={g}><div className="flex gap-1">{p.cards.slice(a, z).map((c: string) => <Card key={c} c={c} w={34} four={four} hit={p.pick?.includes(c)} dim={p.pick && !p.pick.includes(c)} />)}</div>{p.hand_names?.[g] && <p className="mt-1 max-w-32 text-sm leading-tight text-mute">{p.hand_names[g]}</p>}</div>)}</div>
                : <p className="text-[15px] text-mute">Cards not shown</p>}
              {lockText(p) && <p className="num mt-1.5 text-sm text-mute">{lockText(p)}</p>}
            </li>))}</ul>
          <div className="grid gap-3">{streets.map((st) => (
            <div key={st}><p className="font-[640]">{STREET[st]}</p>{bets.filter((b: any) => b.street === st).map((b: any) => <p key={b.seq} className="num text-[15px] text-mute">{name(b.user_id)} {DID[b.action]}{['raise'].includes(b.action) ? ` ${money(b.to_total, unit)}` : b.amount > 0 ? ` ${money(b.amount, unit)}` : ''}{b.all_in && b.action !== 'fold' ? ', all-in' : ''}{b.auto ? ' (out of time)' : ''}</p>)}</div>))}</div>
        </div>
      )}
    </Sheet>
  );
}
