import { useCallback, useEffect, useRef, useState } from 'react';

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function call<T = any>(method: string, path: string, body?: object): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`/api${path}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, ...(body ? { body: JSON.stringify(body) } : {}) });
  } catch {
    throw new ApiError('No connection to the server. Check your internet and try again', 0);
  }
  const data = await r.json().catch(() => null);
  if (!r.ok) {
    if (r.status === 401 && path !== '/login') window.dispatchEvent(new Event('signed-out'));
    throw new ApiError(data?.error ?? 'The server did not answer properly. Try again', r.status);
  }
  return data as T;
}
export const get = <T = any>(path: string) => call<T>('GET', path);
export const post = <T = any>(path: string, body: object = {}) => call<T>('POST', path, body);
export const patch = <T = any>(path: string, body: object) => call<T>('PATCH', path, body);
export const del = (path: string) => call('DELETE', path);
export const key = (): string => (crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(''));

/** Load something and keep showing it while it refreshes. */
export function useData<T = any>(path: string | null, every = 0) {
  const [state, set] = useState<{ data: T | null; error: string | null; path: string | null }>({ data: null, error: null, path: null });
  const latest = useRef(path);
  latest.current = path;
  const reload = useCallback(async () => {
    if (!path) return;
    try {
      const data = await get<T>(path);
      if (latest.current === path) set({ data, error: null, path });
    } catch (e) {
      if (latest.current === path) set((s) => ({ data: s.path === path ? s.data : null, error: (e as Error).message, path }));
    }
  }, [path]);
  useEffect(() => {
    void reload();
    if (!every) return;
    const t = setInterval(() => document.visibilityState === 'visible' && void reload(), every);
    return () => clearInterval(t);
  }, [reload, every]);
  const fresh = state.path === path;
  return { data: fresh ? state.data : null, error: fresh ? state.error : null, loading: !fresh, reload };
}
