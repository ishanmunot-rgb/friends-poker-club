import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { patch, post, useData } from '../lib/api.ts';
import { useMe } from '../lib/auth.tsx';
import { date, money, signed, tone } from '../lib/format.ts';
import { Avatar, Field, Form, Loading, Problem, Sheet, useAction } from '../lib/ui.tsx';
import { AvatarPicker } from './Auth.tsx';

export function Profile() {
  const { me, setMe } = useMe();
  const { userId } = useParams();
  const id = userId ?? me!.id;
  const mine = id === me!.id;
  const go = useNavigate();
  const { data, error, reload } = useData(`/players/${id}`);
  const [edit, setEdit] = useState<'profile' | 'password' | null>(null);
  const { run } = useAction();
  if (error && !data) return <Problem text={error} retry={reload} />;
  if (!data) return <Loading />;
  const { user, totals: t, rooms, sessions } = data;
  return (
    <div className="grid gap-8">
      <div className="flex flex-wrap items-center gap-4">
        <Avatar name={user.display_name} n={user.avatar} size={84} />
        <div className="min-w-0 flex-1"><h1 className="truncate text-4xl">{user.display_name}</h1><p className="text-mute">@{user.username}, joined {date(user.created_at)}</p></div>
        {mine && <div className="flex flex-wrap gap-2"><button className="btn btn-plain btn-sm" onClick={() => setEdit('profile')}>Edit profile</button><button className="btn btn-plain btn-sm" onClick={() => setEdit('password')}>Change password</button><button className="btn btn-line btn-sm" onClick={() => run(async () => { await post('/logout'); go('/'); setMe(null); })}>Sign out</button></div>}
      </div>
      {!mine && <p className="-mt-3 text-mute">Results from the rooms you both belong to.</p>}
      {!t.sessions ? <p className="panel p-6 text-mute">No sessions played yet.</p> : (
        <>
          <section>
            <p className={`num font-display text-6xl ${tone(t.net)}`}>{signed(t.net)}</p>
            <p className="text-mute">net over {t.sessions} {t.sessions === 1 ? 'session' : 'sessions'}</p>
            <Running sessions={[...sessions].reverse()} />
          </section>
          <dl className="num grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4">
            {([['Total buy-ins', money(t.buy_ins)], ['Total cash-outs', money(t.cash_outs)], ['Hands played', t.hands_played], ['Hands won', t.hands_won], ['Win rate', `${t.hands_played ? Math.round((t.hands_won / t.hands_played) * 100) : 0}%`], ['Average per session', signed(t.average)], ['Best session', signed(t.best_session)], ['Worst session', signed(t.worst_session)]] as const)
              .map(([k, v]) => <div key={k} className="border-t border-line pt-2"><dt className="text-[15px] text-mute">{k}</dt><dd className="text-xl font-[640]">{v}</dd></div>)}
          </dl>
          {rooms.length > 1 && <section><h2 className="mb-3 text-2xl">By room</h2><ul className="panel divide-y divide-line">{rooms.map((r: any) => <li key={r.roomId} className="flex justify-between gap-3 px-5 py-3"><span>{r.name}<span className="text-mute">, {r.sessions} {r.sessions === 1 ? 'session' : 'sessions'}</span></span><span className={`num font-[640] ${tone(r.net)}`}>{signed(r.net)}</span></li>)}</ul></section>}
          <section><h2 className="mb-3 text-2xl">Sessions</h2><ul className="panel divide-y divide-line">{sessions.map((s: any) => (
            <li key={s.session_id} className="flex items-center justify-between gap-3 px-5 py-3"><span><span className="block font-[600]">{s.room_name}, session {s.session_number}</span><span className="num text-[15px] text-mute">{date(s.started_at)}, {s.hands_won} of {s.hands_played} hands won{s.status === 'live' ? ', still playing' : ''}</span></span><span className={`num font-[640] ${tone(s.net)}`}>{signed(s.net)}</span></li>))}</ul></section>
        </>
      )}
      {edit === 'profile' && <EditProfile onClose={() => { setEdit(null); void reload(); }} />}
      {edit === 'password' && <ChangePassword onClose={() => setEdit(null)} />}
    </div>
  );
}

/** Running total, session by session. */
function Running({ sessions }: { sessions: any[] }) {
  if (sessions.length < 2) return null;
  let sum = 0;
  const points = [0, ...sessions.map((s) => (sum += s.net))];
  const [lo, hi] = [Math.min(...points), Math.max(...points)];
  const W = 600, H = 150;
  const x = (i: number) => (i / (points.length - 1)) * W;
  const y = (v: number) => 8 + ((hi - v) / (hi - lo || 1)) * (H - 16);
  return (
    <figure className="mt-5">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-36 w-full overflow-visible" preserveAspectRatio="none" role="img" aria-label={`Running total over ${sessions.length} sessions, from 0 to ${signed(sum)}`}>
        <line x1="0" x2={W} y1={y(0)} y2={y(0)} stroke="#4b3672" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
        <polyline points={points.map((v, i) => `${x(i)},${y(v)}`).join(' ')} fill="none" stroke="#e9ad3b" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      </svg>
      <figcaption className="num mt-1 flex justify-between text-sm text-mute"><span>{date(sessions[0].started_at)}</span><span>Running total{sessions.length === 60 ? ', last 60 sessions' : ''}</span><span>{date(sessions.at(-1).started_at)}</span></figcaption>
    </figure>
  );
}

function EditProfile({ onClose }: { onClose: () => void }) {
  const { me, setMe } = useMe();
  const [name, setName] = useState(me!.name);
  const [avatar, setAvatar] = useState(me!.avatar);
  const { busy, run } = useAction();
  return (
    <Sheet title="Edit profile" onClose={onClose}><Form className="grid gap-4" onSubmit={async () => { if (await run(async () => setMe((await patch('/me', { name, avatar })).user), 'Profile saved')) onClose(); }}>
      <Field label="Your name"><input className="field" value={name} maxLength={24} onChange={(e) => setName(e.target.value)} /></Field>
      <AvatarPicker name={name || 'You'} value={avatar} onChange={setAvatar} />
      <button className="btn btn-gold" disabled={busy}>Save profile</button>
    </Form></Sheet>
  );
}
function ChangePassword({ onClose }: { onClose: () => void }) {
  const [f, set] = useState({ current: '', password: '' });
  const { busy, run } = useAction();
  return (
    <Sheet title="Change password" onClose={onClose}><Form className="grid gap-4" onSubmit={async () => { if (await run(() => post('/me/password', f), 'Password changed. Other devices are signed out')) onClose(); }}>
      <Field label="Current password"><input className="field" type="password" autoComplete="current-password" value={f.current} onChange={(e) => set({ ...f, current: e.target.value })} /></Field>
      <Field label="New password" hint="At least 8 characters"><input className="field" type="password" autoComplete="new-password" value={f.password} onChange={(e) => set({ ...f, password: e.target.value })} /></Field>
      <button className="btn btn-gold" disabled={busy}>Change password</button>
    </Form></Sheet>
  );
}
