import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { get } from './api.ts';

export interface Me { id: string; username: string; name: string; avatar: number }
const Ctx = createContext<{ me: Me | null; setMe: (m: Me | null) => void; temporary: boolean }>({ me: null, setMe: () => {}, temporary: false });
export const useMe = () => useContext(Ctx);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [error, setError] = useState('');
  const [temporary, setTemporary] = useState(false);
  const load = () => get('/me').then((r) => { setMe(r.user); setTemporary(r.temporary); setError(''); }, (e) => setError(e.message));
  useEffect(() => {
    void load();
    const out = () => setMe(null);
    window.addEventListener('signed-out', out);
    return () => window.removeEventListener('signed-out', out);
  }, []);
  if (me === undefined) {
    return (
      <div className="grid min-h-dvh place-items-center p-6 text-center">
        {error ? <div><p className="mb-4">{error}</p><button className="btn btn-gold" onClick={load}>Try again</button></div> : <p className="text-mute">Opening the club…</p>}
      </div>
    );
  }
  return <Ctx.Provider value={{ me, setMe, temporary }}>{children}</Ctx.Provider>;
}
