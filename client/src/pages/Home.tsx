import { ChevronRight } from 'lucide-react';
import { Link } from 'react-router';
import { useData } from '../lib/api.ts';
import { useMe } from '../lib/auth.tsx';
import { ago, signed, tone } from '../lib/format.ts';
import { gameLine, NoRooms, useRooms, type RoomCard } from '../lib/rooms.tsx';
import { Loading, Problem } from '../lib/ui.tsx';

export function Home() {
  const { me } = useMe();
  const { rooms, waiting, loading, error, reload } = useRooms(8000);
  const p = useData(`/players/${me!.id}`);
  const live = rooms.filter((r) => r.session);
  const t = p.data?.totals;
  if (error) return <Problem text={error} retry={reload} />;
  if (loading) return <Loading />;
  return (
    <div className="grid gap-9">
      <h1 className="text-4xl">Good to see you, {me!.name}</h1>
      {!rooms.length && !waiting.length && <NoRooms />}
      {live.map((r) => <LiveTable key={r.id} r={r} />)}
      {waiting.map((r) => <p key={r.id} className="panel p-5">Waiting for {r.host} to let you into <b>{r.name}</b>.</p>)}
      {rooms.length > 0 && (
        <section>
          <div className="mb-3 flex items-baseline justify-between"><h2 className="text-2xl">Your rooms</h2><Link to="/rooms?new=1" className="grid min-h-11 place-items-center font-[600] text-gold">Create a room</Link></div>
          <ul className="panel divide-y divide-line">{rooms.map((r) => <RoomRow key={r.id} r={r} />)}</ul>
        </section>
      )}
      {t && t.sessions > 0 && (
        <section>
          <h2 className="mb-3 text-2xl">Your record</h2>
          <Link to="/profile" className="panel flex flex-wrap items-end justify-between gap-x-10 gap-y-4 p-5">
            <div><span className={`num font-display text-5xl ${tone(t.net)}`}>{signed(t.net)}</span><p className="text-mute">net over {t.sessions} {t.sessions === 1 ? 'session' : 'sessions'}</p></div>
            <p className="num text-mute">{t.hands_won} of {t.hands_played} hands won</p>
          </Link>
        </section>
      )}
    </div>
  );
}

function LiveTable({ r }: { r: RoomCard }) {
  return (
    <section className="relative overflow-hidden rounded-[28px] p-6 sm:p-8" style={{ background: 'radial-gradient(ellipse at 30% 20%, #178159, #0f6b4a 55%, #0a5038)', boxShadow: '0 0 0 5px #4a2319, 0 0 0 7px #c48a3a', margin: 7 }}>
      <p className="font-[600] text-[#cdebd9]">Playing now, {ago(r.session!.startedAt)} in</p>
      <h2 className="mt-1 text-4xl">{r.name}</h2>
      <p className="num mt-1 text-[#e2f3e9]">{gameLine(r)}. {r.session!.seated} of {r.maxPlayers} seats taken.</p>
      <Link to={`/play/${r.id}`} className="btn btn-gold mt-5 min-w-40">Go to the table</Link>
    </section>
  );
}

export function RoomRow({ r }: { r: RoomCard }) {
  return (
    <li><Link to={`/rooms/${r.id}`} className="flex min-h-[72px] items-center justify-between gap-3 px-5 py-3">
      <span className="min-w-0"><span className="block truncate text-lg font-[640]">{r.name}</span><span className="num block truncate text-[15px] text-mute">{gameLine(r)}, {r.members} {r.members === 1 ? 'member' : 'members'}</span>
        {r.pending > 0 && <span className="text-[15px] font-[600] text-gold">{r.pending} waiting to join</span>}</span>
      <span className="flex shrink-0 items-center gap-2"><span className={`num font-[640] ${tone(r.myNet)}`}>{signed(r.myNet, r.unit)}</span><ChevronRight size={20} className="text-mute" /></span>
    </Link></li>
  );
}
