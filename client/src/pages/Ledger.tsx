import { Check, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { useData } from '../lib/api.ts';
import { date, dateTime, KIND, money, signed, tone, type Unit } from '../lib/format.ts';
import { NoRooms, RoomPicker, useRoomChoice, useRooms } from '../lib/rooms.tsx';
import { Empty, Loading, Problem, Tabs } from '../lib/ui.tsx';

export function Ledger() {
  const { rooms, loading } = useRooms();
  const { room, choose, q, setQ } = useRoomChoice(rooms);
  const info = useData(room && `/rooms/${room.id}`);
  const view = q.get('player') !== null ? 'player' : q.get('session') !== null ? 'session' : 'all';
  const sessions: any[] = info.data?.sessions ?? [];
  const members: any[] = info.data ? [...info.data.members, ...info.data.removed] : [];
  const session = view === 'session' ? sessions.find((s) => s.id === q.get('session')) ?? sessions[0] : null;
  const player = view === 'player' ? members.find((m) => m.user_id === q.get('player')) ?? members[0] : null;
  const set = (k: 'session' | 'player' | 'all', v = '') => setQ((p) => { p.delete('session'); p.delete('player'); if (k !== 'all') p.set(k, v); return p; }, { replace: true });
  if (loading) return <Loading />;
  if (!room) return <NoRooms />;
  const report = (t: string) => `/api/rooms/${room.id}/report.${t}${session ? `?session=${session.id}` : ''}`;
  return (
    <div className="grid gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3"><h1 className="text-4xl">Financial ledger</h1><RoomPicker rooms={rooms} room={room} choose={choose} /></div>
      <Tabs label="Ledger" value={view} options={[['all', 'All time'], ['session', 'By session'], ['player', 'By player']]} onChange={(v) => set(v)} />
      {!info.data ? <Loading /> : !sessions.length ? <Empty title="The ledger is empty">Every buy-in and cash-out is written here from the first session on.</Empty> : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            {session ? <select aria-label="Session" className="field max-w-xs" value={session.id} onChange={(e) => set('session', e.target.value)}>{sessions.map((s) => <option key={s.id} value={s.id}>Session {s.number}, {date(s.started_at)}{s.status === 'live' ? ' (live)' : ''}</option>)}</select>
              : player ? <select aria-label="Player" className="field max-w-xs" value={player.user_id} onChange={(e) => set('player', e.target.value)}>{members.map((m) => <option key={m.user_id} value={m.user_id}>{m.name}</option>)}</select> : <p className="text-mute">{sessions.length} {sessions.length === 1 ? 'session' : 'sessions'}</p>}
            {!player && <div className="flex gap-2"><a className="btn btn-plain btn-sm" href={report('xlsx')} download>Excel</a><a className="btn btn-plain btn-sm" href={report('pdf')} download>PDF</a></div>}
          </div>
          {player ? <PlayerView key={player.user_id} roomId={room.id} userId={player.user_id} unit={room.unit} /> : <Summary key={session?.id ?? 'all'} roomId={room.id} session={session} unit={room.unit} />}
        </>
      )}
    </div>
  );
}

export function LedgerTable({ rows, unit, first, label }: { rows: any[]; unit: Unit; first: string; label: (r: any) => React.ReactNode }) {
  const sum = (k: string) => rows.reduce((s, r) => s + r[k], 0);
  // Net P/L first: on a phone the later columns are a swipe away.
  const cols = [['net', 'Net P/L'], ['buy_ins', 'Total buy-ins'], ['cash_outs', 'Cash-out'], ['in_play', 'Chips in play'], ['initial_buy_in', 'Initial'], ['rebuys', 'Rebuys'], ['add_ons', 'Add-ons'], ...(rows.some((r) => r.corrections) ? [['corrections', 'Corrections']] : [])] as [string, string][];
  const cell = (k: string, v: number) => <td key={k} className={k === 'net' ? `font-[680] ${tone(v)}` : k === 'buy_ins' ? 'font-[640]' : ''}>{k === 'net' ? signed(v, unit) : money(v, unit)}</td>;
  return (
    <div className="panel overflow-x-auto p-1.5"><table className="ledger">
      <thead><tr><th className="stick">{first}</th>{cols.map(([k, t]) => <th key={k}>{t}</th>)}</tr></thead>
      <tbody>{rows.map((r, i) => <tr key={r.user_id ?? r.session_id ?? i}><td className="stick font-[640]">{label(r)}</td>{cols.map(([k]) => cell(k, r[k]))}</tr>)}</tbody>
      {rows.length > 1 && <tfoot><tr><td className="stick">Total</td>{cols.map(([k]) => cell(k, sum(k)))}</tr></tfoot>}
    </table></div>
  );
}

export function Reconciled({ r, unit }: { r: any; unit: Unit }) {
  return (
    <section className={`rounded-2xl border-2 p-5 ${r.balanced ? 'border-[#2f7d5a]' : 'border-loss'}`}>
      <h2 className="flex items-center gap-2 text-2xl">{r.balanced ? <Check className="text-win" /> : <TriangleAlert className="text-loss" />}{r.balanced ? 'The books balance' : `Out by ${money(r.difference, unit)}`}</h2>
      <dl className="num mt-3 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">{([['Chips issued', r.issued], ['Cashed out', r.cashedOut], ['Still in play', r.inPlay], ['Difference', r.difference]] as const).map(([k, v]) => <div key={k}><dt className="text-[15px] text-mute">{k}</dt><dd className="text-xl font-[640]">{money(v, unit)}</dd></div>)}</dl>
    </section>
  );
}

function Summary({ roomId, session, unit }: { roomId: string; session: any; unit: Unit }) {
  const path = session ? `?session=${session.id}` : '';
  const { data, error, reload } = useData(`/rooms/${roomId}/ledger${path}`, 6000);
  if (error && !data) return <Problem text={error} retry={reload} />;
  if (!data) return <Loading />;
  return (
    <div className="grid gap-6">
      {data.players.length ? <LedgerTable rows={data.players} unit={unit} first="Player" label={(r) => r.name} /> : <p className="text-mute">Nobody has bought in yet.</p>}
      <p className="-mt-3 text-[15px] text-mute">Net P/L is total cash-out minus total buy-ins. Chips still in play are counted until they are cashed out.</p>
      <Reconciled r={data.reconciliation} unit={unit} />
      <Transactions path={`/rooms/${roomId}/transactions${path}`} unit={unit} />
    </div>
  );
}

function PlayerView({ roomId, userId, unit }: { roomId: string; userId: string; unit: Unit }) {
  const { data, error, reload } = useData(`/rooms/${roomId}/ledger?player=${userId}`, 8000);
  if (error && !data) return <Problem text={error} retry={reload} />;
  if (!data) return <Loading />;
  if (!data.sessions.length) return <p className="text-mute">{data.player.name} has not played in this room yet.</p>;
  return <div className="grid gap-6"><LedgerTable rows={data.sessions} unit={unit} first="Session" label={(r) => `${r.session_number}, ${date(r.started_at)}`} /><Transactions path={`/rooms/${roomId}/transactions?player=${userId}`} unit={unit} /></div>;
}

export function Transactions({ path, unit }: { path: string; unit: Unit }) {
  const { data } = useData<{ transactions: any[] }>(path, 8000);
  const [all, setAll] = useState(false);
  if (!data) return <Loading />;
  const list = all ? data.transactions : data.transactions.slice(0, 12);
  return (
    <section>
      <h2 className="mb-3 text-2xl">Transactions</h2>
      {!list.length ? <p className="text-mute">Nothing recorded yet.</p> : <ul className="panel divide-y divide-line">{list.map((t) => {
        const out = t.kind.endsWith('cash_out');
        return (
          <li key={t.id} className="flex items-start justify-between gap-4 px-4 py-3">
            <span className="min-w-0"><span className="block font-[640]">{t.name}</span><span className="num block text-[15px] text-mute">{KIND[t.kind]}, {dateTime(t.created_at)}, session {t.session_number}</span>
              {(t.note || t.recorded_by !== t.name) && <span className="block text-[15px] text-mute">{t.note && `“${t.note}” `}Recorded by {t.recorded_by}</span>}</span>
            <span className={`num shrink-0 font-[640] ${out ? 'text-win' : ''}`}>{t.correction_id ? signed(t.amount, unit) : money(t.amount, unit)}</span>
          </li>);
      })}</ul>}
      {!all && data.transactions.length > 12 && <button className="btn btn-plain mt-3 w-full" onClick={() => setAll(true)}>Show all {data.transactions.length === 100 ? 'of the latest 100' : data.transactions.length}</button>}
      {all && data.transactions.length === 100 && <p className="mt-3 text-[15px] text-mute">These are the latest 100. The Excel report has every entry.</p>}
    </section>
  );
}
