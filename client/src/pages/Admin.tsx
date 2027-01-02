import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { del, key, patch, post, useData } from '../lib/api.ts';
import { ago, date, dateTime, GAME, money, signed, tone, type Unit } from '../lib/format.ts';
import { InviteButtons, useRooms } from '../lib/rooms.tsx';
import { SettingsForm } from '../lib/SettingsForm.tsx';
import { useTable, type TableState } from '../lib/socket.ts';
import { Avatar, Empty, Field, Form, Loading, NumberField, Problem, Tabs, useAction, useConfirm, Sheet } from '../lib/ui.tsx';
import { Reconciled } from './Ledger.tsx';
import { JOIN } from './Rooms.tsx';

type Tab = 'session' | 'players' | 'game' | 'access' | 'corrections' | 'log';

export function Admin() {
  const { roomId } = useParams();
  const go = useNavigate();
  const { rooms, loading } = useRooms();
  const mine = rooms.filter((r) => r.role !== 'player');
  const room = mine.find((r) => r.id === roomId) ?? (roomId ? null : mine[0]);
  const [tab, setTab] = useState<Tab>('session');
  const info = useData(room ? `/rooms/${room.id}` : null, 6000);
  if (loading) return <Loading />;
  if (!mine.length) return <Empty title="You do not run a room yet">Create a room and you become its admin: you set the game, approve buy-ins and close sessions.<Link to="/rooms?new=1" className="btn btn-gold mt-5">Create a room</Link></Empty>;
  if (!room) return <Problem text="Only an admin of this room can open its dashboard" />;
  const d = info.data;
  const waiting = d?.pending.length ?? 0;
  return (
    <div className="grid gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-4xl">Admin dashboard</h1>
        {mine.length > 1 ? <select aria-label="Room" className="field max-w-xs" value={room.id} onChange={(e) => go(`/admin/${e.target.value}`)}>{mine.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select> : <Link className="text-mute" to={`/rooms/${room.id}`}>{room.name}</Link>}
      </div>
      <Tabs<Tab> label="Admin" value={tab} onChange={setTab} options={[['session', 'Session'], ['players', waiting ? `Players (${waiting} waiting)` : 'Players'], ['game', 'Game'], ['access', 'Invites'], ['corrections', 'Corrections'], ['log', 'Audit trail']]} />
      {info.error && !d ? <Problem text={info.error} retry={info.reload} /> : !d ? <Loading /> : (
        <div key={room.id}>
          {tab === 'session' && <Session room={room} reload={info.reload} />}
          {tab === 'players' && <Players d={d} reload={info.reload} />}
          {tab === 'game' && <Game d={d} reload={info.reload} />}
          {tab === 'access' && <Access d={d} reload={info.reload} />}
          {tab === 'corrections' && <Corrections d={d} unit={room.unit} />}
          {tab === 'log' && <Audit roomId={room.id} unit={room.unit} d={d} />}
        </div>
      )}
    </div>
  );
}

function Session({ room, reload }: { room: any; reload: () => void }) {
  const { state, fatal } = useTable(room.id);
  const { busy, run } = useAction();
  const [confirm, ask] = useConfirm();
  const act = (a: string, body = {}, done?: string) => run(async () => { await post(`/rooms/${room.id}/session/${a}`, body); reload(); }, done);
  const sid = state?.session?.id;
  const books = useData(sid ? `/rooms/${room.id}/ledger?session=${sid}` : null, 4000);
  const [cancel, setCancel] = useState(false);
  const [reason, setReason] = useState('');
  if (fatal) return <Problem text={fatal} />;
  if (!state) return <Loading />;
  const s = state.session;
  const unit = state.config.unit;
  if (!s) return <div className="panel p-6"><h2 className="text-2xl">No session is running</h2><p className="mt-1 text-mute">Starting one opens the table. Players then take a seat and buy in.</p><button className="btn btn-gold mt-5" disabled={busy} onClick={() => act('start', {}, 'Session started')}>Start a session</button></div>;
  const playing = Boolean(state.hand && state.hand.status !== 'complete');
  return (
    <div className="grid gap-6">
      {confirm}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div><h2 className="text-2xl">Session {s.number}</h2><p className="num text-mute">Running for {ago(s.startedAt)}. {state.hand ? `Hand ${state.hand.number}` : 'No hands yet'}{state.paused ? '. Dealing is paused' : ''}{s.closing ? '. Closing after this hand' : ''}{s.timeUp ? '. Time is up' : ''}</p></div>
        <div className="flex flex-wrap gap-2">
          <Link className="btn btn-gold btn-sm" to={`/play/${room.id}`}>Go to the table</Link>
          <button className="btn btn-plain btn-sm" disabled={busy} onClick={() => act(state.paused || s.closing ? 'resume' : 'pause')}>{state.paused || s.closing ? 'Resume dealing' : 'Pause dealing'}</button>
          {playing && <button className="btn btn-plain btn-sm" onClick={() => setCancel(true)}>Cancel this hand</button>}
          <button className="btn btn-red btn-sm" disabled={busy} onClick={() => ask({ title: 'Close this session?', text: 'Everyone is cashed out for the chips they hold, the books are checked, and the results are final. If a hand is being played, this happens when it ends.', yes: 'Close session', run: () => void act('close') })}>Close session</button>
        </div>
      </div>
      <Requests state={state} roomId={room.id} />
      <section>
        <h3 className="mb-2 text-xl">At the table</h3>
        {!state.seats.some(Boolean) ? <p className="text-mute">Nobody is seated yet.</p> : <ul className="panel divide-y divide-line">{state.seats.map((p) => p && (
          <li key={p.userId} className="flex flex-wrap items-center gap-3 px-4 py-3"><Avatar name={p.name} n={p.avatar} size={38} dim={!p.online} />
            <span className="min-w-0 flex-1"><span className="block truncate font-[640]">{p.name}</span><span className="num text-[15px] text-mute">{money(p.stack + p.pending, unit)}{!p.online ? ', offline' : p.away ? ', sitting out' : ''}{p.leaving ? ', leaving' : ''}{p.waiting ? ', waiting for approval' : ''}</span></span>
            <button className="btn btn-plain btn-sm" disabled={busy || playing} onClick={() => act('dealer', { seat: p.seat })}>Make dealer</button>
            <button className="btn btn-line btn-sm" disabled={busy} onClick={() => ask({ title: `Cash out ${p.name}?`, text: 'They leave the table and their chips are written to the ledger. During a hand this happens when it ends.', yes: 'Cash out', run: () => void act('cash-out', { userId: p.userId }) })}>Cash out</button>
          </li>))}</ul>}
      </section>
      {books.data && <Reconciled r={books.data.reconciliation} unit={unit} />}
      {cancel && <Sheet title="Cancel this hand" onClose={() => setCancel(false)}><Form className="grid gap-4" onSubmit={async () => { if (await act('cancel-hand', { reason })) { setCancel(false); setReason(''); } }}>
        <p className="text-mute">Every chip goes back to its owner and dealing pauses. The reason is kept in the audit trail.</p>
        <Field label="Reason"><input className="field" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} /></Field><button className="btn btn-red" disabled={busy}>Cancel hand</button></Form></Sheet>}
    </div>
  );
}

export function Requests({ state, roomId }: { state: TableState; roomId: string }) {
  const { busy, run } = useAction();
  if (!state.requests.length) return null;
  return (
    <ul className="grid gap-2">{state.requests.map((r) => (
      <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-ivory px-4 py-3 text-[#241733]">
        <span><b className="font-[680]">{r.name}</b> asks to buy in for <b className="num font-[680]">{money(r.amount, state.config.unit)}</b></span>
        <span className="flex gap-2"><button className="btn btn-sm border-[1.5px] border-[#24173355]" disabled={busy} onClick={() => run(() => post(`/rooms/${roomId}/requests/${r.id}`, { approve: false }))}>Decline</button><button className="btn btn-sm bg-felt text-white" disabled={busy} onClick={() => run(() => post(`/rooms/${roomId}/requests/${r.id}`, { approve: true }))}>Approve</button></span>
      </li>))}</ul>
  );
}

function Players({ d, reload }: { d: any; reload: () => void }) {
  const { busy, run } = useAction();
  const [confirm, ask] = useConfirm();
  const act = (id: string, action: string, done: string) => run(async () => { await post(`/rooms/${d.room.id}/members/${id}`, { action }); reload(); }, done);
  const row = (m: any, actions: React.ReactNode) => <li key={m.user_id} className="flex flex-wrap items-center gap-3 px-4 py-3"><Avatar name={m.name} n={m.avatar} size={38} /><span className="min-w-0 flex-1"><span className="block truncate font-[640]">{m.name}</span><span className="text-[15px] text-mute">@{m.username}{m.role !== 'player' ? `, ${m.role}` : ''}</span></span>{actions}</li>;
  return (
    <div className="grid gap-7">
      {confirm}
      {d.pending.length > 0 && <section><h2 className="mb-2 text-2xl">Waiting to join</h2><ul className="panel divide-y divide-line">{d.pending.map((m: any) => row(m, <><button className="btn btn-line btn-sm" disabled={busy} onClick={() => act(m.user_id, 'decline', `${m.name} was turned away`)}>Decline</button><button className="btn btn-gold btn-sm" disabled={busy} onClick={() => act(m.user_id, 'approve', `${m.name} can play now`)}>Let in</button></>))}</ul></section>}
      <section><h2 className="mb-2 text-2xl">Members</h2><ul className="panel divide-y divide-line">{d.members.map((m: any) => row(m, m.role === 'owner' ? null : <>
        {d.role === 'owner' && <button className="btn btn-plain btn-sm" disabled={busy} onClick={() => act(m.user_id, m.role === 'admin' ? 'make_player' : 'make_admin', m.role === 'admin' ? `${m.name} is a player now` : `${m.name} is an admin now`)}>{m.role === 'admin' ? 'Remove as admin' : 'Make admin'}</button>}
        {(m.role !== 'admin' || d.role === 'owner') && <button className="btn btn-line btn-sm" disabled={busy} onClick={() => ask({ title: `Remove ${m.name}?`, text: 'They are cashed out and can no longer open the room. Their results stay in the ledger.', yes: 'Remove player', run: () => void act(m.user_id, 'remove', `${m.name} was removed`) })}>Remove</button>}</>))}</ul></section>
      {d.removed.length > 0 && <section><h2 className="mb-2 text-2xl">Removed</h2><ul className="panel divide-y divide-line">{d.removed.map((m: any) => row(m, <button className="btn btn-plain btn-sm" disabled={busy} onClick={() => act(m.user_id, 'approve', `${m.name} can play again`)}>Let back in</button>))}</ul></section>}
    </div>
  );
}

function Game({ d, reload }: { d: any; reload: () => void }) {
  const { busy, run } = useAction();
  return <div className="panel p-5"><p className="mb-5 text-mute">Changes apply from the next hand. A hand that is already dealt keeps its own rules.</p><SettingsForm value={d.room.config} busy={busy} submit="Save settings" onSubmit={(c) => run(async () => { await patch(`/rooms/${d.room.id}/settings`, c); reload(); }, 'Settings saved')} /></div>;
}

function Access({ d, reload }: { d: any; reload: () => void }) {
  const { busy, run } = useAction();
  const [f, set] = useState({ name: d.room.name, joinPolicy: d.room.joinPolicy, password: '' });
  const at = `/rooms/${d.room.id}`;
  return (
    <div className="grid gap-7">
      <section className="grid gap-3"><h2 className="text-2xl">Invitation links</h2>
        {!d.invites.length && <p className="text-mute">No link works right now, so nobody new can join.</p>}
        {d.invites.map((i: any) => <div key={i.token} className="panel grid gap-3 p-4"><p className="select-all break-all">{i.url}</p><div className="flex items-center justify-between gap-3"><span className="num text-[15px] text-mute">Made {date(i.created_at)}, used {i.uses} {i.uses === 1 ? 'time' : 'times'}</span><button className="btn btn-line btn-sm" disabled={busy} onClick={() => run(async () => { await del(`${at}/invites/${i.token}`); reload(); }, 'That link no longer works')}>Turn off</button></div><InviteButtons url={i.url} name={d.room.name} /></div>)}
        <button className="btn btn-plain" disabled={busy} onClick={() => run(async () => { await post(`${at}/invites`); reload(); }, 'New link made')}>Make a new link</button>
      </section>
      <section className="panel p-5"><h2 className="mb-4 text-2xl">Room</h2><Form className="grid gap-4" onSubmit={() => run(async () => { await patch(at, { ...f, password: f.password || undefined }); set({ ...f, password: '' }); reload(); }, 'Room saved')}>
        <Field label="Room name"><input className="field" value={f.name} maxLength={40} onChange={(e) => set({ ...f, name: e.target.value })} /></Field>
        <Field label="Who can join"><select className="field" value={f.joinPolicy} onChange={(e) => set({ ...f, joinPolicy: e.target.value })}>{Object.entries(JOIN).map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></Field>
        {f.joinPolicy === 'password' && <Field label={d.room.joinPolicy === 'password' ? 'New room password' : 'Room password'} hint={d.room.joinPolicy === 'password' ? 'Leave empty to keep the current one' : undefined}><input className="field" value={f.password} autoComplete="off" autoCapitalize="none" onChange={(e) => set({ ...f, password: e.target.value })} /></Field>}
        <button className="btn btn-gold" disabled={busy}>Save room</button>
      </Form></section>
    </div>
  );
}

function Corrections({ d, unit }: { d: any; unit: Unit }) {
  const people = [...d.members, ...d.removed];
  const live = d.sessions.find((s: any) => s.status === 'live');
  const { busy, run } = useAction();
  const [a, setA] = useState({ userId: '', amount: 0, sign: 1, reason: '', key: key() });
  const [m, setM] = useState({ sessionId: d.sessions[0]?.id ?? '', field: 'cash_out', fromId: '', toId: '', amount: 0, reason: '', key: key() });
  const book = useData(m.sessionId ? `/rooms/${d.room.id}/ledger?session=${m.sessionId}` : null);
  const pick = (v: string, on: (v: string) => void, list = people, none = 'Choose a player') => <select className="field" value={v} onChange={(e) => on(e.target.value)}><option value="">{none}</option>{list.map((p: any) => <option key={p.user_id} value={p.user_id}>{p.name}</option>)}</select>;
  if (!d.sessions.length) return <p className="text-mute">There is nothing to correct before the first session.</p>;
  return (
    <div className="grid gap-7">
      <p className="text-mute">Entries are never edited or deleted. A correction adds new entries with your name and reason, and always keeps the books balanced.</p>
      <section className="panel p-5"><h2 className="text-2xl">Fix a player’s chips</h2><p className="mb-4 text-mute">{live ? 'For a player at the table who was given too many or too few. Their buy-in and their stack change together.' : 'This is available while a session is running.'}</p>
        {live && <Form className="grid gap-4" onSubmit={() => run(async () => { await post(`/rooms/${d.room.id}/corrections/chips`, { ...a, amount: a.amount * a.sign }); setA({ userId: '', amount: 0, sign: 1, reason: '', key: key() }); }, 'Correction recorded')}>
          <Field label="Player">{pick(a.userId, (userId) => setA({ ...a, userId }))}</Field>
          <div className="grid grid-cols-2 gap-4"><Field label="Change"><select className="field" value={a.sign} onChange={(e) => setA({ ...a, sign: Number(e.target.value) })}><option value={1}>Add chips</option><option value={-1}>Remove chips</option></select></Field><NumberField label="Amount" value={a.amount} onChange={(amount) => setA({ ...a, amount })} /></div>
          <Field label="Reason"><input className="field" maxLength={200} value={a.reason} onChange={(e) => setA({ ...a, reason: e.target.value })} /></Field><button className="btn btn-gold" disabled={busy || !a.userId || !a.amount}>Record correction</button></Form>}
      </section>
      <section className="panel p-5"><h2 className="text-2xl">Move an entry</h2><p className="mb-4 text-mute">For a buy-in or cash-out recorded against the wrong person, in any session.</p>
        <Form className="grid gap-4" onSubmit={() => run(async () => { await post(`/rooms/${d.room.id}/corrections/move`, m); setM({ ...m, fromId: '', toId: '', amount: 0, reason: '', key: key() }); void book.reload(); }, 'Correction recorded')}>
          <div className="grid gap-4 sm:grid-cols-2"><Field label="Session"><select className="field" value={m.sessionId} onChange={(e) => setM({ ...m, sessionId: e.target.value })}>{d.sessions.map((s: any) => <option key={s.id} value={s.id}>Session {s.number}, {date(s.started_at)}</option>)}</select></Field>
            <Field label="Entry"><select className="field" value={m.field} onChange={(e) => setM({ ...m, field: e.target.value })}><option value="cash_out">Cash-out</option><option value="buy_in">Buy-in</option></select></Field>
            <Field label="From">{pick(m.fromId, (fromId) => setM({ ...m, fromId }), book.data?.players ?? [])}</Field><Field label="To">{pick(m.toId, (toId) => setM({ ...m, toId }))}</Field></div>
          <NumberField label="Amount" value={m.amount} onChange={(amount) => setM({ ...m, amount })} /><Field label="Reason"><input className="field" maxLength={200} value={m.reason} onChange={(e) => setM({ ...m, reason: e.target.value })} /></Field>
          <button className="btn btn-gold" disabled={busy || !m.fromId || !m.toId || !m.amount}>Record correction</button></Form>
      </section>
      {book.data && <section><h2 className="mb-2 text-2xl">Session {book.data.session.number} now</h2><ul className="panel num divide-y divide-line">{book.data.players.map((p: any) => <li key={p.user_id} className="flex justify-between gap-3 px-4 py-2.5"><span>{p.name}<span className="text-mute">, {money(p.buy_ins, unit)} in, {money(p.cash_outs, unit)} out</span></span><span className={`font-[640] ${tone(p.net)}`}>{signed(p.net, unit)}</span></li>)}</ul></section>}
    </div>
  );
}

const SETTING: Record<string, string> = { format: 'game', structure: 'betting', deckMode: 'deck', tenRule: 'ten in Closest To', smallBlind: 'small blind', bigBlind: 'big blind', startingStack: 'starting stack', minBuyIn: 'minimum buy-in', maxBuyIn: 'maximum buy-in', rebuyLimit: 'rebuys', allowAddOns: 'add-ons', approveBuyIns: 'buy-in approval', maxPlayers: 'players', turnSeconds: 'time per turn', lockSeconds: 'time to lock cards', sessionMinutes: 'session length', autoDeal: 'automatic dealing', dealerRotation: 'dealer button', unit: 'amounts shown as' };
const val = (v: unknown) => (v === true ? 'on' : v === false ? 'off' : v === null ? 'no limit' : GAME[String(v)] ?? String(v));
function Audit({ roomId, unit, d }: { roomId: string; unit: Unit; d: any }) {
  const { data, error } = useData<{ entries: any[] }>(`/rooms/${roomId}/audit`, 8000);
  const who = (id: string) => [...d.members, ...d.removed].find((m: any) => m.user_id === id)?.name ?? 'a player';
  const say = (e: any): string => {
    const x = e.details;
    switch (e.action) {
      case 'room_created': return 'created the room';
      case 'room_changed': return 'changed the room name or who can join';
      case 'joined': return 'joined with an invitation link';
      case 'asked_to_join': return 'asked to join';
      case 'member_approve': return `let ${e.target} in`;
      case 'member_decline': return `turned ${e.target} away`;
      case 'member_remove': return `removed ${e.target}`;
      case 'member_make_admin': return `made ${e.target} an admin`;
      case 'member_make_player': return `removed ${e.target} as admin`;
      case 'invite_created': return 'made an invitation link';
      case 'invite_revoked': return 'turned off an invitation link';
      case 'session_started': return `started session ${x.number}`;
      case 'session_closed': return `closed the session with ${money(x.issued, unit)} issued and ${money(x.cashedOut, unit)} cashed out`;
      case 'settings_changed': return `changed ${Object.entries(x).map(([k, v]: any) => `${SETTING[k] ?? k} from ${val(v[0])} to ${val(v[1])}`).join(', ')}`;
      case 'buy_in_approved': return `approved ${money(x.amount, unit)} for ${e.target}`;
      case 'buy_in_declined': return `declined ${money(x.amount, unit)} for ${e.target}`;
      case 'chips_corrected': return `corrected ${e.target}’s chips by ${signed(x.amount, unit)}: “${x.reason}”`;
      case 'ledger_moved': return `moved a ${x.field === 'buy_in' ? 'buy-in' : 'cash-out'} of ${money(x.amount, unit)} from ${who(x.from)} to ${who(x.to)}: “${x.reason}”`;
      case 'hand_cancelled': return `cancelled hand ${x.hand}: “${x.reason}”`;
      case 'cashed_out_by_admin': return `cashed out ${e.target} for ${money(x.amount, unit)}`;
      default: return e.action.replaceAll('_', ' ');
    }
  };
  if (error && !data) return <Problem text={error} />;
  if (!data) return <Loading />;
  return <ul className="panel divide-y divide-line">{data.entries.map((e) => <li key={e.id} className="px-4 py-3"><p><b className="font-[660]">{e.actor}</b> {say(e)}</p><p className="num text-sm text-mute">{dateTime(e.created_at)}{e.session_number ? `, session ${e.session_number}` : ''}</p></li>)}</ul>;
}
