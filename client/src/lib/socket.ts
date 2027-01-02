import { useCallback, useEffect, useRef, useState } from 'react';
import { useMe } from './auth.tsx';
import type { Unit } from './format.ts';

export interface Seat { seat: number; userId: string; name: string; avatar: number; online: boolean; stack: number; pending: number; away: boolean; leaving: boolean; waiting: number }
export interface Board { key: string; label: string; hole: [number, number]; slots: number; cards: string[]; target: string | null; result?: { amount: number; winners: { seat: number; amount: number }[]; handName: string; note: string | null; cards: string[] } }
export interface HandPlayer { seat: number; userId: string; name: string; stack: number; committed: number; total: number; folded: boolean; allIn: boolean; last: string | null; cardCount: number; cards: string[] | null; /** Omaha: the two cards that play. */ pick: string[] | null; locked: boolean; lockedBy: string | null; hands: ({ name: string; note: string | null } | null)[] | null; won: number }
export interface HandView {
  id: string; number: number; format: string; formatName: string; structure: string; deckMode: string; sb: number; bb: number; button: number; sbSeat: number; bbSeat: number;
  street: string; status: 'betting' | 'runout' | 'locking' | 'third' | 'complete'; /** 2-2 Texas: the seats playing for the pot on the Texas board, when the Omaha boards did not settle it. */ third: number[] | null; lockMs: number | null; lockTotalMs: number; turnId: number; boards: Board[]; pot: number; gathered: number; pots: { amount: number; eligible: number[]; /** Once the hand is over. Board -1 means won on points. */ shares?: { board: number; winners: { seat: number; amount: number }[] }[]; points?: { seat: number; points: number }[] | null }[]; currentBet: number;
  toAct: number | null; turnMs: number | null; turnTotalMs: number; players: HandPlayer[]; result: { type: 'uncontested' | 'showdown' } | null;
}
export interface Legal { check: boolean; call: number; raise: { min: number; max: number; isBet: boolean; fixed: boolean } | null; allIn: boolean }
export interface Config {
  format: string; structure: string; deckMode: string; smallBlind: number; bigBlind: number; startingStack: number; minBuyIn: number; maxBuyIn: number; rebuyLimit: number | null; allowAddOns: boolean;
  approveBuyIns: boolean; maxPlayers: number; turnSeconds: number; lockSeconds: number; sessionMinutes: number; autoDeal: boolean; dealerRotation: string; unit: Unit;
}
export interface TableState {
  room: { id: string; name: string }; config: Config; session: { id: string; number: number; startedAt: number; endsAt: number | null; timeUp: boolean; closing: boolean } | null; paused: boolean; button: number;
  seats: (Seat | null)[]; hand: HandView | null; nextHandIn: number | null;
  you: { userId: string; admin: boolean; role: string; seat: number | null; legal: Legal | null; holding: (string | null)[]; arrange: 'swap' | 'pick' | null; mustLock: boolean; canDeal: boolean };
  requests: { id: string; userId: string; amount: number; name: string }[]; watching: string[]; events: { k: string; seat?: number; amount?: number; text?: string }[];
  /** When this update arrived, to turn "ms left" into a local deadline. */
  at: number;
}
export interface ChatMessage { id: number; user_id: string; name: string; body: string; created_at: string }

/** A live connection to one table. Reconnects by itself and asks for the full table each time. */
export function useTable(roomId: string) {
  const { setMe } = useMe();
  const [state, setState] = useState<TableState | null>(null);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [online, setOnline] = useState(false);
  const [fatal, setFatal] = useState<string | null>(null);
  const ws = useRef<WebSocket | null>(null);
  const waiting = useRef(new Map<number, { ok: (v: any) => void; no: (e: Error) => void }>());
  const n = useRef(0);

  useEffect(() => {
    let closed = false;
    let tries = 0;
    let retry: ReturnType<typeof setTimeout>;
    let silence: ReturnType<typeof setInterval>;
    let last = Date.now();
    const open = () => {
      clearTimeout(retry);
      const s = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
      ws.current = s;
      let opened = false;
      s.onopen = () => {
        opened = true;
        tries = 0;
        s.send(JSON.stringify({ t: 'join', id: 0, roomId }));
      };
      s.onmessage = (e) => {
        last = Date.now();
        const m = JSON.parse(e.data);
        if (m.t === 'state') { setOnline(true); setState({ ...m, at: Date.now() }); }
        else if (m.t === 'chat_history') setChat(m.messages);
        else if (m.t === 'chat') setChat((c) => [...c.slice(-199), m.message]);
        else if (m.t === 'removed') { closed = true; setFatal('You are no longer a member of this room'); s.close(); }
        else if (m.id === 0 && m.t === 'error') { closed = true; setFatal(m.error); s.close(); }
        else {
          const w = waiting.current.get(m.id);
          waiting.current.delete(m.id);
          if (m.t === 'error') w?.no(new Error(m.error));
          else w?.ok(m);
        }
      };
      s.onclose = () => {
        if (ws.current !== s) return;
        setOnline(false);
        for (const w of waiting.current.values()) w.no(new Error('The connection dropped. Check the table before trying again'));
        waiting.current.clear();
        if (closed) return;
        // A refused connection looks the same as a dropped one, so check whether we are still signed in.
        if (!opened && ++tries % 3 === 0) fetch('/api/me').then((r) => r.json()).then((r) => { if (!r.user) setMe(null); }).catch(() => {});
        retry = setTimeout(open, Math.min(400 * 2 ** tries, 6000));
      };
    };
    open();
    // Phones freeze connections in the background. Check as soon as the page is visible again.
    const wake = () => {
      if (document.visibilityState !== 'visible' || closed) return;
      if (ws.current?.readyState === WebSocket.OPEN) ws.current.send(JSON.stringify({ t: 'ping', id: -1 }));
      else if (ws.current?.readyState !== WebSocket.CONNECTING) open();
    };
    silence = setInterval(() => {
      if (document.visibilityState !== 'visible' || ws.current?.readyState !== WebSocket.OPEN) return;
      if (Date.now() - last > 25_000) ws.current.close();
      else if (Date.now() - last > 10_000) ws.current.send(JSON.stringify({ t: 'ping', id: -1 }));
    }, 5000);
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    return () => {
      closed = true;
      clearTimeout(retry);
      clearInterval(silence);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
      const s = ws.current;
      ws.current = null;
      s?.close();
    };
  }, [roomId, setMe]);

  const send = useCallback((m: object): Promise<any> => new Promise((ok, no) => {
    if (ws.current?.readyState !== WebSocket.OPEN) return no(new Error('Reconnecting. Try again in a moment'));
    const id = ++n.current;
    waiting.current.set(id, { ok, no });
    ws.current.send(JSON.stringify({ ...m, id }));
  }), []);
  return { state, chat, online, fatal, send };
}
