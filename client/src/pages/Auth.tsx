import { useState } from 'react';
import { post } from '../lib/api.ts';
import { useMe } from '../lib/auth.tsx';
import { Avatar, AVATARS, Card, Field, Form, useAction } from '../lib/ui.tsx';

export function RecoveryCode({ code, onDone }: { code: string; onDone: () => void }) {
  const { run } = useAction();
  return (
    <div>
      <h2 className="text-3xl">Save your recovery code</h2>
      <p className="mt-2 text-mute">If you forget your password, this code is the only way back into your account. Take a screenshot or note it down. It is shown once.</p>
      <p className="num my-5 rounded-xl bg-[#160d26] py-5 text-center text-2xl font-[680] tracking-wider">{code}</p>
      <div className="grid gap-3"><button className="btn btn-plain" onClick={() => run(() => navigator.clipboard.writeText(code), 'Code copied')}>Copy code</button><button className="btn btn-gold" onClick={onDone}>I have saved it</button></div>
    </div>
  );
}

export function Auth({ start = 'login', intro }: { start?: 'login' | 'register'; intro?: React.ReactNode }) {
  const { setMe } = useMe();
  const [mode, setMode] = useState<'login' | 'register' | 'recover'>(start);
  const [f, set] = useState({ username: '', name: '', password: '', code: '', avatar: Math.floor(Math.random() * AVATARS) });
  const [saved, setSaved] = useState<{ code: string; user: any } | null>(null);
  const { busy, run } = useAction();
  const on = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => set({ ...f, [k]: e.target.value });

  const submit = () => run(async () => {
    if (mode === 'login') setMe((await post('/login', f)).user);
    else if (mode === 'register') {
      const r = await post('/register', f);
      setSaved({ code: r.recoveryCode, user: r.user });
    } else {
      const r = await post('/recover', f);
      setSaved({ code: r.recoveryCode, user: (await post('/login', f)).user });
    }
  });

  return (
    <div className="mx-auto grid min-h-dvh max-w-5xl items-center gap-10 px-5 py-8 lg:grid-cols-2">
      <div className="text-center lg:text-left">
        {intro ?? (
          <>
            <div className="mb-6 flex justify-center lg:justify-start" aria-hidden>
              {['As', 'Kh', '7d', 'Jc'].map((c, i) => <div key={c} style={{ transform: `rotate(${(i - 1.5) * 9}deg) translateY(${Math.abs(i - 1.5) * 7}px)`, marginLeft: i ? -16 : 0 }}><Card c={c} w={64} className="dealt" delay={i * 90} /></div>)}
            </div>
            <h1 className="text-5xl lg:text-6xl">Friends Poker Club</h1>
            <p className="mx-auto mt-3 max-w-md text-lg text-mute lg:mx-0">A private table for your group. Hold’em, Omaha, 2-2 Texas and World Cup, with every buy-in and cash-out written down for you.</p>
          </>
        )}
      </div>
      <div className="panel mx-auto w-full max-w-md p-6">
        {saved ? <RecoveryCode code={saved.code} onDone={() => setMe(saved.user)} /> : (
          <Form onSubmit={submit} className="grid gap-4">
            <h2 className="text-3xl">{mode === 'login' ? 'Sign in' : mode === 'register' ? 'Create your account' : 'Reset your password'}</h2>
            <Field label="Username"><input className="field" value={f.username} onChange={on('username')} autoComplete="username" autoCapitalize="none" spellCheck={false} required /></Field>
            {mode === 'register' && <Field label="Your name" hint="Shown to your friends at the table"><input className="field" value={f.name} onChange={on('name')} maxLength={24} autoComplete="nickname" /></Field>}
            {mode === 'recover' && <Field label="Recovery code"><input className="field" value={f.code} onChange={on('code')} autoCapitalize="characters" autoComplete="off" /></Field>}
            <Field label={mode === 'recover' ? 'New password' : 'Password'} hint={mode === 'login' ? undefined : 'At least 8 characters'}>
              <input className="field" type="password" value={f.password} onChange={on('password')} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} />
            </Field>
            {mode === 'register' && <AvatarPicker name={f.name || f.username || 'You'} value={f.avatar} onChange={(avatar) => set({ ...f, avatar })} />}
            <button className="btn btn-gold" disabled={busy}>{mode === 'login' ? 'Sign in' : mode === 'register' ? 'Create account' : 'Reset password'}</button>
            <div className="flex flex-wrap justify-between gap-x-4 text-[15px]">
              <button type="button" className="min-h-11 font-[600] text-gold" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>{mode === 'login' ? 'Create an account' : 'I have an account'}</button>
              {mode === 'login' && <button type="button" className="min-h-11 text-mute" onClick={() => setMode('recover')}>Forgot password</button>}
            </div>
          </Form>
        )}
      </div>
    </div>
  );
}

export function AvatarPicker({ name, value, onChange }: { name: string; value: number; onChange: (n: number) => void }) {
  return (
    <fieldset>
      <legend className="mb-1.5 font-[560]">Your medallion</legend>
      <div className="noscroll -mx-1 flex gap-1.5 overflow-x-auto p-1">
        {Array.from({ length: AVATARS }, (_, n) => <button key={n} type="button" onClick={() => onChange(n)} aria-label={`Medallion ${n + 1}`} aria-pressed={n === value} className={`shrink-0 rounded-full p-[3px] ${n === value ? 'bg-gold' : ''}`}><Avatar name={name} n={n} size={44} /></button>)}
      </div>
    </fieldset>
  );
}
