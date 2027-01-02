import { LockKeyhole, Minus, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { key, post } from '../lib/api.ts';
import { money, points, signed, tone } from '../lib/format.ts';
import { usePrefs } from '../lib/prefs.ts';
import type { Legal, TableState } from '../lib/socket.ts';
import { Avatar, ChipStack, Form, NumberField, Sheet, useAction, useToast } from '../lib/ui.tsx';
import { CardGroups, Locked, scoreOf, Status, useLockClock, useTurnClock } from './Felt.tsx';

type Send = (m: object) => Promise<any>;

/** Everything a player does: their own cards, their chips, and the buttons for their turn. */
export function Dock({ state, send, online, onChips }: { state: TableState; send: Send; online: boolean; onChips: () => void }) {
  const { you, hand, seats, config, session } = state;
  const { fourColour: four } = usePrefs();
  const { busy, run } = useAction();
  const turn = useTurnClock(hand);
  const unit = config.unit;
  const me = you.seat === null ? null : seats[you.seat]!;
  const p = hand?.players.find((x) => x.userId === you.userId) ?? null;
  const done = hand?.status === 'complete';
  const myTurn = Boolean(you.legal);
  const width = useWidth();
  const n = p?.cardCount ?? 0;
  const many = (hand?.boards.length ?? 1) > 1;
  const groups = many ? 3 : 1;
  const cw = Math.min(many ? (innerHeight < 740 ? 46 : 54) : innerHeight < 740 ? 54 : 62, Math.floor((Math.min(width, 560) - 32 - (groups - 1) * 12 - n * 3) / Math.max(n, 4)));

  let message: React.ReactNode = null;
  if (!session) message = you.admin ? <button className="btn btn-gold w-full" disabled={busy} onClick={() => run(() => post(`/rooms/${state.room.id}/session/start`))}>Start a session</button> : <p className="py-2 text-center text-mute">Waiting for an admin to start the session</p>;
  else if (!me) message = <p className="py-2 text-center text-mute">{seats.some((s, i) => !s && i < config.maxPlayers) ? 'Tap a free seat to join the game' : 'The table is full. You are watching'}</p>;
  else if (me.waiting && me.stack + me.pending === 0) message = <div className="flex items-center justify-between gap-3"><p>Waiting for an admin to approve <b className="num">{money(me.waiting, unit)}</b></p><button className="btn btn-plain btn-sm shrink-0" disabled={busy} onClick={() => run(() => send({ t: 'cancel_request' }))}>Cancel</button></div>;
  else if (me.leaving) message = <p className="py-2 text-center text-mute">You will be cashed out when this hand ends</p>;
  else if (me.stack + me.pending === 0 && (!p || p.folded || done)) message = <div className="grid grid-cols-2 gap-3"><button className="btn btn-line" disabled={busy} onClick={() => run(() => send({ t: 'stand' }))}>Leave table</button><button className="btn btn-gold" onClick={onChips}>Buy more chips</button></div>;
  else if (me.away) message = <button className="btn btn-gold w-full" disabled={busy} onClick={() => run(() => send({ t: 'away', away: false }))}>I’m back, deal me in</button>;
  else if (you.canDeal && (!config.autoDeal || state.paused)) message = <button className="btn btn-gold w-full" disabled={busy} onClick={() => run(() => send({ t: 'deal' }))}>Deal the next hand</button>;

  // ---- arranging and locking cards ----
  const toast = useToast();
  const lockClock = useLockClock(hand);
  const [draft, setDraft] = useState<string[] | null>(null); // shown at once, while the server saves it
  const [sel, setSel] = useState<string | null>(null);
  const [picks, setPicks] = useState<string[] | null>(null);
  const [review, setReview] = useState(false);
  const saved = p?.cards?.join() ?? '';
  useEffect(() => { setDraft(null); setSel(null); setPicks(null); setReview(false); }, [hand?.id, you.arrange]);
  useEffect(() => setDraft((d) => (d?.join() === saved ? null : d)), [saved]);
  const cards = (you.arrange === 'swap' && draft) || p?.cards || [];
  const picked = you.arrange === 'pick' ? picks ?? p?.pick ?? [] : p?.pick ?? null;
  const held = p && { ...p, cards, pick: picked };
  const save = (next: string[]) => void send({ t: 'arrange', handId: hand!.id, cards: next }).catch((e) => { setDraft(null); setPicks(null); toast(e.message, true); });
  const tap = (c: string) => {
    if (you.arrange === 'pick') {
      const next = picked!.includes(c) ? picked!.filter((x) => x !== c) : [...picked!.slice(-1), c];
      setPicks(next);
      if (next.length === 2) save(next);
      return;
    }
    const game = (x: string) => hand!.boards.findIndex((b) => cards.indexOf(x) < b.hole[1]);
    if (!sel || sel === c || game(sel) === game(c)) return setSel(sel === c ? null : c);
    const next = cards.map((x) => (x === sel ? c : x === c ? sel : x));
    setDraft(next);
    setSel(null);
    save(next);
  };
  const locking = hand?.status === 'locking' && p && !p.folded;
  const swapHint = `Tap two cards to swap them between ${hand?.format === 'lines' ? 'lines' : hand?.format === 'twotwo' ? 'boards' : 'games'}`;

  const net = p && done ? p.won - p.total : null;
  const score = p ? scoreOf(hand, p.seat) : null;
  const key = hand ? `${hand.id}:${hand.turnId}` : '';
  const [raisingAt, setRaisingAt] = useState('');
  const [to, setTo] = useState(0);
  const legal = online ? you.legal : null;
  const clock = myTurn ? turn : locking ? lockClock : null;
  const raising = Boolean(legal?.raise && raisingAt === key);
  const act = (type: string, amount?: number) => void run(() => send({ t: 'act', turnId: hand!.turnId, type, ...(amount === undefined ? {} : { amount }) }));
  return (
    <div className="sticky bottom-0 z-10 bg-[#160d26] px-4 pb-[calc(env(safe-area-inset-bottom)+.75rem)] pt-2.5 lg:rounded-2xl">
      <div className="mx-auto grid max-w-3xl gap-2.5">
        {you.mustLock ? (
          <div className="text-center leading-tight" role="status">
            <p className="text-balance font-[660] text-gold">Final card allocation – Please review and lock your cards.</p>
            <p className="mt-1 text-[14px] text-mute">{sel ? 'Now tap the card to swap it with' : you.arrange === 'pick' ? 'Tap to choose the two cards that play' : swapHint}</p>
          </div>
        ) : raising ? <Quick legal={legal!} state={state} to={to} setTo={setTo} /> : me && (
          <div className="flex min-h-10 items-center gap-3">
            <Avatar name={me.name} n={me.avatar} size={36} />
            <div className="min-w-0 flex-1 leading-tight"><span className="flex items-center gap-1.5 truncate font-[620]">{me.name}{(hand?.button ?? state.button) === you.seat && <span className="grid size-[18px] place-items-center rounded-full bg-ivory text-[11px] font-[760] text-[#1d1230]" aria-label="Dealer">D</span>}</span>
              <span className="num flex items-center gap-1.5 font-[680] text-gold"><ChipStack amount={me.stack} bb={config.bigBlind} />{money(me.stack, unit)}{me.pending > 0 && <span className="font-[520] text-mute">+{money(me.pending, unit)} next hand</span>}</span></div>
            {net !== null ? <span className="flex items-baseline gap-3">{score !== null && !p!.folded && <span className="num font-[600] text-mute">{points(score)}</span>}<span className={`num text-xl font-[700] ${tone(net)}`}>{signed(net, unit)}</span></span> : p?.locked && !done ? <Locked /> : p && !done && !myTurn && p.last && <span className="text-[15px] text-mute">{p.folded ? 'Folded' : p.last}</span>}
            {myTurn && <span className="font-[680] text-gold">Your turn</span>}
          </div>
        )}
        {p && !done && <div className={`h-[5px] overflow-hidden rounded-full ${clock ? 'bg-[#2c1d47]' : ''}`}>{clock && <div key={clock.key} className="timebar" style={{ '--from': 1 - clock.used, animationDuration: `${clock.ms}ms` } as React.CSSProperties} />}</div>}
        {hand && held && held.cards.length > 0 && <CardGroups hand={hand} p={held} w={cw} row four={four} label brief={raising} holding={held.folded ? [] : hand.format === 'twotwo' && !done && !you.holding[2] ? [you.holding[0] ?? null, you.holding[1] ?? null, !hand.third ? 'Only if the boards are split' : hand.third.includes(you.seat!) ? 'Playing for the pot' : 'Not in the third round'] : you.arrange === 'pick' && picked?.length !== 2 ? [picked?.length ? 'Choose one more card' : 'Choose two cards'] : you.holding} onCard={online && you.arrange ? tap : undefined} sel={sel} />}
        {/* The same height whether or not it is your turn, so the table never jumps. */}
        <div className={`grid content-center ${hand || message ? 'min-h-[54px]' : ''}`}>
          {!online ? <p className="text-center font-[600] text-gold" role="status">Reconnecting. Your seat and chips are safe</p>
            : raising ? <Raise legal={legal!} state={state} to={to} setTo={setTo} busy={busy} back={() => setRaisingAt('')} act={act} />
            : legal && hand ? <Actions legal={legal} state={state} busy={busy} act={act} openRaise={() => { setTo(legal.raise!.min); setRaisingAt(key); }} />
            : you.mustLock ? <button className="btn btn-gold min-h-[54px] w-full text-lg" disabled={busy} onClick={() => (you.arrange === 'pick' && picked?.length !== 2 ? toast('Choose exactly two cards first', true) : setReview(true))}><LockKeyhole size={19} />REVIEW AND LOCK</button>
            : message ?? <div><Status state={state} className="text-mute" />{you.arrange === 'swap' && <p className="mt-1 text-center text-[13.5px] text-mute">{sel ? 'Now tap the card to swap it with' : swapHint}</p>}</div>}
        </div>
      </div>
      {review && you.mustLock && hand && held && (
        <Sheet title="Lock these cards?" onClose={() => setReview(false)}>
          <div className="grid gap-5">
            <CardGroups hand={hand} p={held} w={Math.min(cw, 46)} row four={four} label holding={you.holding} />
            <p className="text-center text-mute">{picked ? 'Only the two marked cards play. ' : ''}You cannot change them again in this hand.</p>
            <div className="grid grid-cols-2 gap-3"><button className="btn btn-plain" onClick={() => setReview(false)}>Go back</button><button className="btn btn-gold" disabled={busy} onClick={async () => { if (await run(() => send({ t: 'lock', handId: hand.id, cards: picked ?? cards }))) setReview(false); }}><LockKeyhole size={18} />Lock my cards</button></div>
          </div>
        </Sheet>
      )}
    </div>
  );
}
function useWidth() {
  const [w, set] = useState(innerWidth);
  useEffect(() => { const f = () => set(innerWidth); addEventListener('resize', f); return () => removeEventListener('resize', f); }, []);
  return w >= 1024 ? 560 : w;
}

interface Turn { legal: Legal; state: TableState; busy: boolean; act: (type: string, amount?: number) => void }
const facts = (state: TableState, legal: Legal) => {
  const me = state.hand!.players.find((p) => p.userId === state.you.userId)!;
  const r = legal.raise;
  return { stack: me.stack, shove: me.committed + me.stack, word: r?.isBet ? 'Bet' : 'Raise to', clamp: (n: number) => Math.min(r!.max, Math.max(r!.min, Math.round(n))) };
};

function Actions({ legal, state, busy, act, openRaise }: Turn & { openRaise: () => void }) {
  const unit = state.config.unit;
  const { stack, shove, word } = facts(state, legal);
  const r = legal.raise;
  const big = 'btn num min-h-[54px] px-2 text-[17px]';
  return (
    <div className={`grid gap-2.5 ${r ? 'grid-cols-3' : 'grid-cols-2'}`}>
      <button className={`${big} btn-red`} disabled={busy} onClick={() => act('fold')}>Fold</button>
      <button className={`${big} bg-felt text-white`} disabled={busy} onClick={() => act(legal.check ? 'check' : 'call')}>{legal.check ? 'Check' : `${legal.call === stack ? 'All-in' : 'Call'} ${money(legal.call, unit)}`}</button>
      {r && <button className={`${big} btn-gold`} disabled={busy} onClick={() => (r.min === r.max ? act('raise', r.max) : openRaise())}>{r.min === r.max ? `${r.max === shove ? 'All-in' : word} ${money(r.max, unit)}` : r.isBet ? 'Bet' : 'Raise'}</button>}
    </div>
  );
}

/** Common bet sizes, shown in place of the name row while choosing an amount. */
function Quick({ legal, state, to, setTo }: { legal: Legal; state: TableState; to: number; setTo: (n: number) => void }) {
  const r = legal.raise!;
  const h = state.hand!;
  const { shove, clamp } = facts(state, legal);
  const pot = (f: number) => clamp(h.currentBet + f * (h.pot + legal.call));
  const all = [['Min', r.min], ['½ pot', pot(0.5)], ['¾ pot', pot(0.75)], ['Pot', pot(1)], [r.max === shove ? 'All-in' : 'Max', r.max]] as const;
  return <div className="grid min-h-10 grid-cols-5 gap-1.5">{all.map(([t, v]) => <button key={t} className={`btn btn-sm px-1 ${to === v ? 'bg-gold text-[#241405]' : 'btn-plain'}`} onClick={() => setTo(v)}>{t}</button>)}</div>;
}

function Raise({ legal, state, to, setTo, busy, back, act }: Turn & { to: number; setTo: (n: number) => void; back: () => void }) {
  const r = legal.raise!;
  const { sb, bb } = state.hand!;
  const unit = state.config.unit;
  const { shove, word, clamp } = facts(state, legal);
  return (
    <div className="grid gap-2.5">
      <div className="flex items-center gap-3">
        <button className="btn btn-plain size-11 min-h-0 shrink-0 p-0" aria-label="Less" onClick={() => setTo(clamp(to - bb))}><Minus size={20} /></button>
        <input className="range" type="range" aria-label={`${word} amount`} min={r.min} max={r.max} step={1} value={to} style={{ '--p': `${((to - r.min) / (r.max - r.min)) * 100}%` } as React.CSSProperties} onChange={(e) => { const v = Number(e.target.value); setTo(v === r.max ? v : clamp(Math.round(v / sb) * sb)); }} />
        <button className="btn btn-plain size-11 min-h-0 shrink-0 p-0" aria-label="More" onClick={() => setTo(clamp(to + bb))}><Plus size={20} /></button>
      </div>
      <div className="grid grid-cols-[1fr_2fr] gap-2.5"><button className="btn btn-plain min-h-[54px]" onClick={back}>Back</button><button className="btn btn-gold num min-h-[54px] text-lg" disabled={busy} onClick={() => act('raise', to)}>{to === shove ? 'All-in' : word} {money(to, unit)}</button></div>
    </div>
  );
}

/** First buy-in, rebuy and add-on all use the same sheet. */
export function BuyIn({ state, send, seat, onClose }: { state: TableState; send: Send; seat: number | null; onClose: () => void }) {
  const c = state.config;
  const me = state.you.seat === null ? null : state.seats[state.you.seat]!;
  const have = me ? me.stack + me.pending : 0;
  const min = have > 0 ? Math.min(c.bigBlind, c.maxBuyIn - have) : c.minBuyIn;
  const max = c.maxBuyIn - have;
  const [amount, setAmount] = useState(() => Math.min(max, Math.max(min, have > 0 ? c.startingStack - have : c.startingStack)));
  const [k] = useState(key); // one key per sheet, so a repeated tap cannot buy twice
  const { busy, run } = useAction();
  const asks = c.approveBuyIns && !state.you.admin;
  if (max <= 0) return <Sheet title="Buy chips" onClose={onClose}><p>You already have the maximum of {money(c.maxBuyIn, c.unit)}.</p></Sheet>;
  return (
    <Sheet title={have > 0 ? 'Add chips' : me ? 'Buy more chips' : 'Take a seat'} onClose={onClose}>
      <Form className="grid gap-4" onSubmit={async () => { if (await run(() => send(seat === null ? { t: 'chips', amount, key: k } : { t: 'sit', seat, amount, key: k }), asks ? 'Sent to the admin for approval' : undefined)) onClose(); }}>
        <p className="text-mute">From {money(have > 0 ? 1 : min, c.unit)} to {money(max, c.unit)}.{have > 0 && state.hand && state.hand.status !== 'complete' ? ' They come into play from the next hand.' : ''}{asks ? ' An admin approves it first.' : ''}</p>
        <NumberField label="Chips" value={amount} min={min} onChange={setAmount} />
        {max > min && <input className="range" type="range" aria-label="Chips" min={min} max={max} step={1} value={amount} style={{ '--p': `${Math.max(0, Math.min(100, ((amount - min) / (max - min)) * 100))}%` } as React.CSSProperties} onChange={(e) => { const v = Number(e.target.value); setAmount(v === max || v === min ? v : Math.round(v / c.bigBlind) * c.bigBlind); }} />}
        <button className="btn btn-gold num" disabled={busy}>{asks ? 'Ask for' : have > 0 ? 'Add' : 'Buy in for'} {money(amount, c.unit)}</button>
      </Form>
    </Sheet>
  );
}
