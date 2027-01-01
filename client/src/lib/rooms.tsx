import { Share2 } from 'lucide-react';
import { useEffect } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useData } from './api.ts';
import { GAME, money, type Unit } from './format.ts';
import { getPrefs, setPrefs } from './prefs.ts';
import { Empty, useToast } from './ui.tsx';

export interface RoomCard {
  id: string; name: string; host: string; role: string; status: string; members: number; pending: number; format: string; smallBlind: number; bigBlind: number; unit: Unit; maxPlayers: number; myNet: number;
  session: { id: string; number: number; startedAt: string; seated: number } | null;
}
export const useRooms = (every = 0) => {
  const d = useData<{ rooms: RoomCard[] }>('/rooms', every);
  return { ...d, rooms: d.data?.rooms.filter((r) => r.status === 'active') ?? [], waiting: d.data?.rooms.filter((r) => r.status === 'pending') ?? [] };
};

/** Pages that show one room at a time share the same choice, kept in the address and remembered. */
export function useRoomChoice(rooms: RoomCard[]) {
  const [q, setQ] = useSearchParams();
  const want = q.get('room') ?? getPrefs().lastRoom;
  const room = rooms.find((r) => r.id === want) ?? rooms[0] ?? null;
  useEffect(() => { if (room) setPrefs({ lastRoom: room.id }); }, [room?.id]);
  return { room, choose: (id: string) => setQ((p) => { p.set('room', id); p.delete('session'); p.delete('player'); return p; }, { replace: true }), q, setQ };
}
export function RoomPicker({ rooms, room, choose }: { rooms: RoomCard[]; room: RoomCard; choose: (id: string) => void }) {
  if (rooms.length < 2) return <p className="text-mute">{room.name}</p>;
  return <select aria-label="Room" className="field max-w-xs" value={room.id} onChange={(e) => choose(e.target.value)}>{rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>;
}
export const NoRooms = () => <Empty title="You are not in a room yet">Create one and send the link to your friends, or open a link someone sent you.<Link to="/rooms?new=1" className="btn btn-gold mt-5">Create a room</Link></Empty>;
export const gameLine = (r: { format: string; smallBlind: number; bigBlind: number; unit: Unit }) => `${GAME[r.format]}, ${money(r.smallBlind, r.unit)}/${money(r.bigBlind, r.unit)}`;

export function InviteButtons({ url, name }: { url: string; name: string }) {
  const toast = useToast();
  const text = `Join my poker room "${name}" on Friends Poker Club: ${url}`;
  const copy = async () => {
    try { await navigator.clipboard.writeText(url); toast('Link copied'); } catch { window.prompt('Copy this link', url); }
  };
  return (
    <div className="grid grid-cols-2 gap-3">
      <a className="btn text-white" style={{ background: '#137a4b' }} href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer">Send on WhatsApp</a>
      <button className="btn btn-plain" onClick={() => (navigator.share ? navigator.share({ title: name, text, url }).catch(() => {}) : copy())}><Share2 size={18} />{typeof navigator.share === 'function' ? 'Share link' : 'Copy link'}</button>
    </div>
  );
}
