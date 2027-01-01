import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { post, useData } from '../lib/api.ts';
import { dateTime, money } from '../lib/format.ts';
import { gameLine, InviteButtons, NoRooms, useRooms } from '../lib/rooms.tsx';
import { SettingsForm, START } from '../lib/SettingsForm.tsx';
import { Avatar, Field, Loading, Problem, Sheet, Tabs, useAction, useConfirm } from '../lib/ui.tsx';
import { HandHistory } from './Hands.tsx';
import { RoomRow } from './Home.tsx';

export const JOIN: Record<string, string> = { approval: 'You approve each person', password: 'Link and a room password', link: 'Anyone with the link' };

export function Rooms() {
  const { rooms, waiting, loading, error, reload } = useRooms(10_000);
  const [q, setQ] = useSearchParams();
  const open = q.has('new');
  return (
    <div className="grid gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3"><h1 className="text-4xl">Poker rooms</h1><button className="btn btn-gold" onClick={() => setQ({ new: '1' })}>Create a room</button></div>
      {error ? <Problem text={error} retry={reload} /> : loading ? <Loading /> : !rooms.length && !waiting.length ? <NoRooms /> : <ul className="panel divide-y divide-line">{rooms.map((r) => <RoomRow key={r.id} r={r} />)}</ul>}
      {waiting.map((r) => <p key={r.id} className="panel p-5">Waiting for {r.host} to let you into <b>{r.name}</b>.</p>)}
      {open && <CreateRoom onClose={() => setQ({})} />}
    </div>
  );
}

function CreateRoom({ onClose }: { onClose: () => void }) {
  const go = useNavigate();
  const { busy, run } = useAction();
  const [f, set] = useState({ name: '', joinPolicy: 'approval', password: '' });
  return (
    <Sheet title="Create a room" onClose={onClose} wide>
      <SettingsForm value={START} busy={busy} submit="Create room" onSubmit={(config) => run(async () => { const r = await post('/rooms', { ...f, config }); go(`/rooms/${r.roomId}`); })}>
        <section className="grid gap-4">
          <Field label="Room name"><input className="field" value={f.name} onChange={(e) => set({ ...f, name: e.target.value })} maxLength={40} placeholder="Friday night" /></Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Who can join"><select className="field" value={f.joinPolicy} onChange={(e) => set({ ...f, joinPolicy: e.target.value })}>{Object.entries(JOIN).map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></Field>
            {f.joinPolicy === 'password' && <Field label="Room password"><input className="field" value={f.password} onChange={(e) => set({ ...f, password: e.target.value })} autoComplete="off" autoCapitalize="none" /></Field>}
          </div>
        </section>
      </SettingsForm>
    </Sheet>
  );
}

export function RoomPage() {
  const { roomId } = useParams();
  const go = useNavigate();
  const { data, error, reload } = useData(`/rooms/${roomId}`, 8000);
  const [tab, setTab] = useState<'sessions' | 'hands' | 'members'>('sessions');
  const { busy, run } = useAction();
  const [confirm, ask] = useConfirm();
  if (error && !data) return <Problem text={error} retry={reload} />;
  if (!data) return <Loading />;
  const { room, admin, role, members, pending, invites, sessions } = data;
  const live = sessions.find((s: any) => s.status === 'live');
  const unit = room.config.unit;
  return (
    <div className="grid gap-7">
      {confirm}
      <div>
        <Link to="/rooms" className="-ml-1 inline-flex min-h-11 items-center gap-1 text-mute"><ChevronLeft size={19} />Poker rooms</Link>
        <h1 className="text-4xl">{room.name}</h1>
        <p className="num mt-1 text-mute">{gameLine({ ...room.config })}. Hosted by {room.host}.</p>
      </div>
      <div className="flex flex-wrap gap-3">
        {live ? <Link className="btn btn-gold min-w-44" to={`/play/${room.id}`}>Go to the table</Link>
          : admin ? <button className="btn btn-gold min-w-44" disabled={busy} onClick={() => run(async () => { await post(`/rooms/${room.id}/session/start`); go(`/play/${room.id}`); })}>Start a session</button>
          : <Link className="btn btn-plain min-w-44" to={`/play/${room.id}`}>Wait at the table</Link>}
        {admin && <Link className="btn btn-line" to={`/admin/${room.id}`}>Manage room{pending.length > 0 && <span className="num rounded-full bg-gold px-2 text-sm text-[#241405]">{pending.length}</span>}</Link>}
      </div>
      {invites[0] && (
        <section className="panel grid gap-4 p-5">
          <div><h2 className="text-2xl">Invite friends</h2><p className="text-mute">{{ approval: 'People who open the link ask to join, and an admin lets them in.', password: 'People need the link and the room password.', link: 'Anyone who opens the link joins straight away.' }[room.joinPolicy as 'link']}</p></div>
          <p className="num select-all break-all rounded-lg bg-[#160d26] px-3 py-2.5 text-[15px]">{invites[0].url}</p>
          <InviteButtons url={invites[0].url} name={room.name} />
        </section>
      )}
      <section>
        <Tabs label="Room" value={tab} onChange={setTab} options={[['sessions', 'Sessions'], ['hands', 'Hands'], ['members', `Members (${members.length})`]]} />
        <div className="mt-4">
          {tab === 'sessions' && (!sessions.length ? <p className="text-mute">No sessions yet. {admin ? 'Start one when your friends are ready.' : 'An admin starts the first one.'}</p> : (
            <ul className="panel divide-y divide-line">{sessions.map((s: any) => (
              <li key={s.id}><Link to={`/ledger?room=${room.id}&session=${s.id}`} className="flex min-h-16 items-center justify-between gap-3 px-5 py-3">
                <span><span className="block font-[640]">Session {s.number}{s.status === 'live' && <span className="ml-2 text-win">Playing now</span>}</span><span className="num text-[15px] text-mute">{dateTime(s.started_at)}, {s.players} players, {s.hands} hands</span></span>
                <span className="num flex items-center gap-2 text-right"><span><span className="block font-[640]">{money(s.buy_ins, unit)}</span><span className="text-sm text-mute">bought in</span></span><ChevronRight size={19} className="text-mute" /></span>
              </Link></li>))}</ul>
          ))}
          {tab === 'hands' && <HandHistory roomId={room.id} unit={unit} />}
          {tab === 'members' && (
            <>
              <ul className="panel divide-y divide-line">{members.map((m: any) => (
                <li key={m.user_id}><Link to={`/profile/${m.user_id}`} className="flex min-h-16 items-center gap-3 px-5 py-2.5"><Avatar name={m.name} n={m.avatar} size={40} /><span className="min-w-0 flex-1"><span className="block truncate font-[640]">{m.name}</span><span className="text-sm text-mute">{{ owner: 'Owner', admin: 'Admin', player: 'Player' }[m.role as 'owner']}</span></span><ChevronRight size={19} className="text-mute" /></Link></li>))}</ul>
              {role !== 'owner' && <button className="btn btn-line mt-5" disabled={busy} onClick={() => ask({ title: 'Leave this room?', text: 'If you are seated you will be cashed out. Your past results stay in the room’s ledger, and you will need a new invitation to come back.', yes: 'Leave room', run: () => void run(async () => { await post(`/rooms/${room.id}/leave`); go('/rooms'); }) })}>Leave room</button>}
            </>
          )}
        </div>
      </section>
    </div>
  );
}
