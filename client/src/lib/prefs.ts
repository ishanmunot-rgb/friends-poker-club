import { useSyncExternalStore } from 'react';

export interface Prefs { sound: boolean; volume: number; fourColour: boolean; lastRoom: string | null }
const initial: Prefs = { sound: true, volume: 0.6, fourColour: false, lastRoom: null };
let prefs: Prefs = initial;
try {
  prefs = { ...initial, ...JSON.parse(localStorage.getItem('fpc-prefs') ?? '{}') };
} catch { /* private browsing: keep the defaults */ }
const subs = new Set<() => void>();
export const getPrefs = () => prefs;
export function setPrefs(p: Partial<Prefs>) {
  prefs = { ...prefs, ...p };
  try { localStorage.setItem('fpc-prefs', JSON.stringify(prefs)); } catch { /* not saved, still applied */ }
  subs.forEach((f) => f());
}
export const usePrefs = () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, getPrefs);
