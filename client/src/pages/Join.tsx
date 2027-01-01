import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { get, post } from '../lib/api.ts';
import { useMe } from '../lib/auth.tsx';
import { GAME, GAME_NOTE } from '../lib/format.ts';
import { Field, Form, Loading, useAction } from '../lib/ui.tsx';
import { Auth } from './Auth.tsx';

export function Join() {
  const { token } = useParams();
  const { me } = useMe();
  const go = useNavigate();
  const [info, setInfo] = useState<any>(null);
  const [error, setError] = useState('');
  const [password, setPassword] = useState('');
  const { busy, run } = useAction();
  const load = () => get(`/invites/${token}`).then((r) => { setInfo(r); if (me && r.membership === 'active') go(`/play/${r.room.id}`, { replace: true }); }, (e) => setError(e.message));
  useEffect(() => void load(), [token, me?.id]);
  // While waiting for the host, keep checking so the door opens by itself.
  useEffect(() => {
    if (info?.membership !== 'pending') return;
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [info?.membership]);

  if (error) return <div className="grid min-h-dvh place-items-center p-6 text-center"><div><h1 className="text-3xl">This link does not work</h1><p className="mt-2 text-mute">{error}</p><Link className="btn btn-gold mt-6" to="/">Go to the club</Link></div></div>;
  if (!info) return <Loading />;
  const r = info.room;
  const intro = (
    <>
      <p className="text-lg text-mute">{r.host} invited you to</p>
      <h1 className="mt-1 text-5xl">{r.name}</h1>
      <p className="mt-4 text-lg font-[600]">{GAME[r.format]}</p>
      <p className="text-mute">{GAME_NOTE[r.format]}</p>
      <p className="mt-2 text-mute">{r.members} {r.members === 1 ? 'member' : 'members'} so far. Virtual chips only.</p>
    </>
  );
  if (!me) return <Auth start="register" intro={intro} />;
  return (
    <div className="mx-auto grid min-h-dvh max-w-md content-center gap-6 p-6 text-center">
      <div>{intro}</div>
      <div className="panel p-6">
        {info.membership === 'pending' ? <><h2 className="text-2xl">Waiting for {r.host}</h2><p className="mt-2 text-mute">Your request has been sent. This page opens the table as soon as you are let in.</p></> : (
          <Form className="grid gap-4 text-left" onSubmit={() => run(async () => { await post(`/invites/${token}/join`, { password }); await load(); })}>
            {r.joinPolicy === 'password' && <Field label="Room password"><input className="field" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" autoCapitalize="none" /></Field>}
            <button className="btn btn-gold" disabled={busy}>{r.joinPolicy === 'approval' ? 'Ask to join' : 'Join the room'}</button>
            <p className="text-center text-sm text-mute">You are signed in as {me.name}</p>
          </Form>
        )}
      </div>
    </div>
  );
}
