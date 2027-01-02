import { BookOpenText, ChevronLeft, MessageCircle, Send as SendIcon, Settings2, Volume2, VolumeX } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router';
import { patch, post, useData } from '../lib/api.ts';
import { ago, GAME, LIMIT, money, time } from '../lib/format.ts';
import { getPrefs, setPrefs, usePrefs } from '../lib/prefs.ts';
import { gameLine, NoRooms, useRooms } from '../lib/rooms.tsx';
import { GamePicker, switchGame } from '../lib/SettingsForm.tsx';
import { useTable, type ChatMessage, type TableState } from '../lib/socket.ts';
import { play } from '../lib/sound.ts';
import { Loading, Problem, Sheet, Tabs, Toggle, useAction, useConfirm, useToast } from '../lib/ui.tsx';
import { Requests } from '../pages/Admin.tsx';
import { HandHistory } from '../pages/Hands.tsx';
import { LedgerTable, Reconciled } from '../pages/Ledger.tsx';
import { BuyIn, Dock } from './Dock.tsx';
import { Felt } from './Felt.tsx';

/** "Play" in the menu: straight to the table when there is only one to choose. */
export function PlayPick() {
  const { rooms, loading, error, reload } = useRooms(8000);
  if (error) return <Problem text={error} retry={reload} />;
  if (loading) return <Loading />;
  if (!rooms.length) return <NoRooms />;
  const live = rooms.filter((r) => r.session);
  const only = live.length === 1 ? live[0] : rooms.length === 1 ? rooms[0] : null;
  if (only) return <Navigate to={`/play/${only.id}`} replace />;
  return (
    <div className="grid gap-5"><h1 className="text-4xl">Play</h1><ul className="grid gap-3 sm:grid-cols-2">{[...live, ...rooms.filter((r) => !r.session)].map((r) => (
      <li key={r.id}><Link to={`/play/${r.id}`} className={`block rounded-2xl p-5 ${r.session ? 'bg-felt' : 'bg-plum'}`}><span className="block font-display text-2xl">{r.name}</span><span className="num text-[#dcd3ea]">{gameLine(r)}</span><span className="mt-1 block font-[600]">{r.session ? `Playing now, ${r.session.seated} of ${r.maxPlayers} seats taken` : 'No session running'}</span></Link></li>))}</ul></div>
  );
}

const SOUND: Record<string, string> = { deal: 'deal', street: 'street', third: 'turn', call: 'chips', bet: 'chips', raise: 'chips', allin: 'chips', check: 'check', fold: 'fold', win: 'win', chips: 'chips', lock: 'check' };
type Panel = 'chat' | 'ledger' | 'hands';

export function Play() {
  const { roomId } = useParams();
  const { state, chat, online, fatal, send } = useTable(roomId!);
  const toast = useToast();
  const [panel, setPanel] = useState<Panel | null>(null);
  const [menu, setMenu] = useState(false);
  const [seat, setSeat] = useState<number | null>(null);
  const [chips, setChips] = useState(false);
  const [read, setRead] = useState(0);
  const desktop = useDesktop();
  const mine = useRef('');
  useEffect(() => { if (roomId) setPrefs({ lastRoom: roomId }); }, [roomId]);

  // Sounds and notices come from what just happened on the server.
  useEffect(() => {
    if (!state) return;
    for (const e of state.events) {
      if (SOUND[e.k]) play(SOUND[e.k]!);
      if (e.text && e.k !== 'request') toast(e.text);
      if (e.k === 'request') play('chat');
    }
    const h = state.hand;
    const key = state.you.legal && h ? `${h.id}:${h.turnId}` : state.you.mustLock && h ? `${h.id}:lock` : '';
    if (key && key !== mine.current) {
      play('turn');
      if (getPrefs().sound && navigator.userActivation?.hasBeenActive) navigator.vibrate?.(120);
    }
    mine.current = key;
  }, [state?.at]);
  useEffect(() => {
    const h = state?.hand;
    const ms = state?.you.legal ? h?.turnMs : state?.you.mustLock ? h?.lockMs : null;
    if (!state || !ms) return;
    const left = ms - (Date.now() - state.at);
    const t = [5, 4, 3, 2, 1].filter((s) => left > s * 1000).map((s) => setTimeout(() => play('tick'), left - s * 1000));
    return () => t.forEach(clearTimeout);
  }, [state?.hand?.id, state?.hand?.turnId, Boolean(state?.you.legal), Boolean(state?.you.mustLock)]);
  const last = chat.at(-1)?.id ?? 0;
  const chatOpen = panel === 'chat' || (desktop && (panel ?? 'chat') === 'chat');
  const first = useRef(true);
  useEffect(() => {
    if (!last) return;
    if (first.current || chatOpen) setRead(last);
    else if (chat.at(-1)!.user_id !== state?.you.userId) play('chat');
    first.current = false;
  }, [last, chatOpen]);

  if (fatal) return <div className="mx-auto grid min-h-dvh max-w-md content-center p-6"><Problem text={fatal} /><Link to="/rooms" className="btn btn-gold mt-4">Go to your rooms</Link></div>;
  if (!state) return <div className="grid min-h-dvh place-items-center text-mute">Opening the table…</div>;
  const unread = chat.filter((m) => m.id > read && m.user_id !== state.you.userId).length;
  const s = state.session;
  const game = state.hand && state.hand.status !== 'complete' ? state.hand : null;
  const fmt = game?.format ?? state.config.format;
  const line = `${GAME[fmt]}, ${fmt === 'omaha' ? '' : `${LIMIT[game?.structure ?? state.config.structure]!.toLowerCase()} `}${money(game?.sb ?? state.config.smallBlind, state.config.unit)}/${money(game?.bb ?? state.config.bigBlind, state.config.unit)}`;
  const icon = (p: Panel, label: string, Icon: typeof MessageCircle, badge = 0) => <button key={p} onClick={() => setPanel(p)} aria-label={badge ? `${label}, ${badge} new` : label} className="relative grid size-11 place-items-center rounded-full text-mute hover:text-ivory lg:hidden"><Icon size={22} />{badge > 0 && <span className="num absolute right-0.5 top-0.5 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-[#c0303f] px-1 text-[11px] font-[700] text-white">{Math.min(badge, 99)}</span>}</button>;
  const body = (p: Panel) => p === 'chat' ? <Chat chat={chat} me={state.you.userId} send={send} /> : p === 'ledger' ? <TableLedger state={state} /> : s ? <HandHistory roomId={state.room.id} sessionId={s.id} unit={state.config.unit} refresh={state.hand?.status === 'complete' ? state.hand.id : ''} /> : <p className="text-mute">Hands appear here once a session starts.</p>;
  return (
    <div className="flex h-dvh flex-col overflow-y-auto lg:grid lg:grid-cols-[1fr_360px] lg:overflow-hidden">
      <div className="flex min-h-full flex-col lg:min-h-0 lg:p-3">
        <header className="flex items-center gap-1 px-1.5 pt-[calc(env(safe-area-inset-top)+.15rem)]">
          <Link to={`/rooms/${state.room.id}`} aria-label="Back to the room" className="grid size-11 shrink-0 place-items-center rounded-full text-mute hover:text-ivory"><ChevronLeft size={25} /></Link>
          <div className="min-w-0 flex-1 leading-tight"><p className="truncate font-[660]">{state.room.name}{state.hand && <span className="num font-[460] text-mute">, hand {state.hand.number}</span>}</p><p className="num truncate text-[13.5px] text-mute">{line}</p></div>
          {icon('chat', 'Chat', MessageCircle, unread)}{icon('ledger', 'Ledger and hands', BookOpenText)}
          <button onClick={() => setMenu(true)} aria-label="Table menu" className="grid size-11 place-items-center rounded-full text-mute hover:text-ivory"><Settings2 size={22} /></button>
        </header>
        {state.requests.length > 0 && <div className="px-3 pb-1 pt-1.5"><Requests state={state} roomId={state.room.id} /></div>}
        {!online && <p className="bg-[#a8273c] py-1 text-center text-[15px] font-[600]" role="status">Connection lost. Reconnecting</p>}
        <Felt state={state} onSit={setSeat} />
        <Dock state={state} send={send} online={online} onChips={() => setChips(true)} />
      </div>
      {desktop && (
        <aside className="flex min-h-0 flex-col bg-plum p-4">
          <Tabs<Panel> label="Side panel" value={panel ?? 'chat'} onChange={setPanel} options={[['chat', unread ? `Chat (${unread})` : 'Chat'], ['ledger', 'Ledger'], ['hands', 'Hands']]} />
          <div className="mt-3 flex min-h-0 flex-1 flex-col overflow-y-auto">{body(panel ?? 'chat')}</div>
        </aside>
      )}
      {!desktop && panel && (
        <Sheet title={panel === 'chat' ? 'Chat' : 'This session'} onClose={() => setPanel(null)}>
          {panel !== 'chat' && <div className="mb-4"><Tabs<Panel> label="This session" value={panel} onChange={setPanel} options={[['ledger', 'Ledger'], ['hands', 'Hands']]} /></div>}
          {body(panel)}
        </Sheet>
      )}
      {menu && <Menu state={state} send={send} onClose={() => setMenu(false)} onChips={() => { setMenu(false); setChips(true); }} />}
      {(seat !== null || chips) && <BuyIn state={state} send={send} seat={seat} onClose={() => { setSeat(null); setChips(false); }} />}
    </div>
  );
}
function useDesktop() {
  const q = '(min-width: 1024px)';
  const [d, set] = useState(() => matchMedia(q).matches);
  useEffect(() => { const m = matchMedia(q); const f = () => set(m.matches); m.addEventListener('change', f); return () => m.removeEventListener('change', f); }, []);
  return d;
}

function Chat({ chat, me, send }: { chat: ChatMessage[]; me: string; send: (m: object) => Promise<any> }) {
  const [text, setText] = useState('');
  const { busy, run } = useAction();
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => end.current?.scrollIntoView({ block: 'end' }), [chat.length]);
  return (
    <div className="flex min-h-[45dvh] flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto pb-3">
        {!chat.length && <p className="text-mute">No messages yet. Say hello.</p>}
        {chat.map((m, i) => { const own = m.user_id === me; const same = chat[i - 1]?.user_id === m.user_id; return (
          <div key={m.id} className={own ? 'text-right' : ''}>{!same && <p className="text-[13px] text-mute">{own ? 'You' : m.name}, {time(m.created_at)}</p>}<p className={`inline-block max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2 text-left ${own ? 'bg-felt' : 'bg-plum2'}`}>{m.body}</p></div>); })}
        <div ref={end} />
      </div>
      <form className="sticky bottom-0 flex gap-2 bg-plum pt-1" onSubmit={async (e) => { e.preventDefault(); const body = text.trim(); if (body && await run(() => send({ t: 'chat', body }))) setText(''); }}>
        <input className="field" aria-label="Message" placeholder="Message" value={text} maxLength={300} onChange={(e) => setText(e.target.value)} enterKeyHint="send" /><button className="btn btn-gold w-14 shrink-0 px-0" disabled={busy || !text.trim()} aria-label="Send"><SendIcon size={20} /></button>
      </form>
    </div>
  );
}

function TableLedger({ state }: { state: TableState }) {
  const sid = state.session?.id;
  const { data, reload } = useData(sid ? `/rooms/${state.room.id}/ledger?session=${sid}` : null, 15_000);
  const key = `${state.hand?.id}:${state.hand?.status === 'complete'}:${state.seats.map((s) => `${s?.stack}${s?.pending}`)}`;
  useEffect(() => { const t = setTimeout(reload, 250); return () => clearTimeout(t); }, [key]);
  if (!sid) return <p className="text-mute">The ledger opens with the next session.</p>;
  if (!data) return <Loading />;
  return <div className="grid gap-4"><LedgerTable rows={data.players} unit={state.config.unit} first="Player" label={(r) => r.name} /><Reconciled r={data.reconciliation} unit={state.config.unit} /><Link className="btn btn-plain" to={`/ledger?room=${state.room.id}&session=${sid}`}>Open the full ledger</Link></div>;
}

function Menu({ state, send, onClose, onChips }: { state: TableState; send: (m: object) => Promise<any>; onClose: () => void; onChips: () => void }) {
  const prefs = usePrefs();
  const go = useNavigate();
  const { busy, run } = useAction();
  const [confirm, ask] = useConfirm();
  const [game, setGame] = useState(false);
  const { you, session: s, config } = state;
  const me = you.seat === null ? null : state.seats[you.seat]!;
  const at = `/rooms/${state.room.id}`;
  if (game) {
    return <Sheet title="Next game" onClose={onClose} wide><p className="mb-4 text-mute">The table switches after this hand. Blinds and buy-ins stay the same.</p><GamePicker value={config.format} onChange={async (f) => { if (await run(() => patch(`${at}/settings`, switchGame(config, f)))) onClose(); }} /></Sheet>;
  }
  return (
    <Sheet title="Table" onClose={onClose}>
      {confirm}
      <div className="grid gap-5">
        {s && <p className="num text-mute">Session {s.number}, running for {ago(s.startedAt)}.{s.endsAt ? ` Planned end ${time(s.endsAt)}.` : ''}{state.watching.length ? ` Watching: ${state.watching.join(', ')}.` : ''}</p>}
        {me && <div className="grid grid-cols-2 gap-3">
          <button className="btn btn-plain" onClick={onChips}>Add chips</button>
          <button className="btn btn-plain" disabled={busy} onClick={async () => { if (await run(() => send({ t: 'away', away: !me.away }))) onClose(); }}>{me.away ? 'Deal me in' : 'Sit out next hand'}</button>
          <button className="btn btn-line col-span-2" disabled={busy} onClick={() => ask({ title: 'Leave the table?', text: 'Your chips are cashed out and written to the ledger. If you are in a hand, you check or fold when it is your turn and are cashed out when it ends.', yes: 'Cash out', run: async () => { if (await run(() => send({ t: 'stand' }))) onClose(); } })}>Leave table and cash out</button></div>}
        <div className="grid gap-1 border-t border-line pt-3">
          <Toggle label="Sound" on={prefs.sound} onChange={(sound) => { setPrefs({ sound }); if (sound) setTimeout(() => play('chips'), 50); }} />
          {prefs.sound && <div className="flex items-center gap-3"><VolumeX size={20} className="text-mute" /><input className="range" type="range" aria-label="Volume" min={5} max={100} value={prefs.volume * 100} style={{ '--p': `${prefs.volume * 100}%` } as React.CSSProperties} onChange={(e) => setPrefs({ volume: Number(e.target.value) / 100 })} onPointerUp={() => play('chips')} /><Volume2 size={20} className="text-mute" /></div>}
          <Toggle label="Four-color deck" hint="Blue diamonds and green clubs" on={prefs.fourColour} onChange={(fourColour) => setPrefs({ fourColour })} />
        </div>
        {you.admin && <div className="grid grid-cols-2 gap-3 border-t border-line pt-4">
          <button className="btn btn-gold col-span-2" onClick={() => setGame(true)}>Change game</button>
          {s && <button className="btn btn-plain" disabled={busy} onClick={async () => { if (await run(() => post(`${at}/session/${state.paused || s.closing ? 'resume' : 'pause'}`))) onClose(); }}>{state.paused || s.closing ? 'Resume dealing' : 'Pause dealing'}</button>}
          <button className={`btn btn-plain ${s ? '' : 'col-span-2'}`} onClick={() => go(`/admin/${state.room.id}`)}>Admin dashboard</button>
          {s && <button className="btn btn-red col-span-2" disabled={busy} onClick={() => ask({ title: 'Close this session?', text: 'Everyone is cashed out for the chips they hold and the results are final. If a hand is being played, this happens when it ends.', yes: 'Close session', run: async () => { if (await run(() => post(`${at}/session/close`))) onClose(); } })}>Close session</button>}</div>}
      </div>
    </Sheet>
  );
}
