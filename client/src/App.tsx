import { BookOpenText, House, ShieldCheck, Spade, Trophy, UserRound, Users } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link, Navigate, NavLink, Route, Routes, useLocation } from 'react-router';
import { useMe } from './lib/auth.tsx';
import { Avatar } from './lib/ui.tsx';
import { Admin } from './pages/Admin.tsx';
import { Auth } from './pages/Auth.tsx';
import { Home } from './pages/Home.tsx';
import { Join } from './pages/Join.tsx';
import { Leaderboard } from './pages/Leaderboard.tsx';
import { Ledger } from './pages/Ledger.tsx';
import { Profile } from './pages/Profile.tsx';
import { RoomPage, Rooms } from './pages/Rooms.tsx';
import { Play, PlayPick } from './table/Play.tsx';

const NAV = [
  ['/', 'Home', House], ['/rooms', 'Poker rooms', Users], ['/play', 'Play', Spade], ['/leaderboard', 'Leaderboard', Trophy],
  ['/ledger', 'Financial ledger', BookOpenText], ['/profile', 'Player profile', UserRound], ['/admin', 'Admin dashboard', ShieldCheck],
] as const;
const SHORT: Record<string, string> = { '/rooms': 'Rooms', '/leaderboard': 'Leaders', '/ledger': 'Ledger' };

function Shell({ children }: { children: ReactNode }) {
  const { me, temporary } = useMe();
  return (
    <div className="lg:pl-60">
      {temporary && <p className="bg-gold px-4 py-2 text-center font-[600] text-[#241405]">The database is not connected yet. Accounts and results are erased when the server restarts.</p>}
      <nav aria-label="Main" className="fixed inset-y-0 left-0 hidden w-60 flex-col gap-1 bg-[#160d26] p-4 lg:flex">
        <Link to="/" className="mb-5 mt-2 flex items-center gap-3 px-2"><img src="/icon.svg" alt="" className="size-10" /><span className="font-display text-xl leading-none">Friends<br />Poker Club</span></Link>
        {NAV.map(([to, label, Icon]) => (
          <NavLink key={to} to={to} end={to === '/'} className={({ isActive }) => `flex min-h-11 items-center gap-3 rounded-xl px-3 font-[580] ${isActive ? 'bg-plum2 text-gold' : 'text-mute hover:text-ivory'}`}><Icon size={20} />{label}</NavLink>
        ))}
      </nav>
      <header className="flex items-center justify-between px-4 pb-1 pt-[calc(env(safe-area-inset-top)+.75rem)] lg:hidden">
        <Link to="/" className="flex min-h-11 items-center gap-2.5"><img src="/icon.svg" alt="" className="size-8" /><span className="font-display text-lg">Friends Poker Club</span></Link>
        <div className="flex items-center gap-1">
          <NavLink to="/admin" aria-label="Admin dashboard" className={({ isActive }) => `grid size-11 place-items-center rounded-full ${isActive ? 'text-gold' : 'text-mute'}`}><ShieldCheck size={23} /></NavLink>
          <NavLink to="/profile" aria-label="Player profile" className="grid size-11 place-items-center"><Avatar name={me!.name} n={me!.avatar} size={34} /></NavLink>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 pb-[calc(env(safe-area-inset-bottom)+6.5rem)] pt-3 lg:px-8 lg:pb-12 lg:pt-9">{children}</main>
      <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-20 grid grid-cols-5 border-t border-line bg-[#160d26] pb-[env(safe-area-inset-bottom)] lg:hidden">
        {NAV.slice(0, 5).map(([to, label, Icon]) => (
          <NavLink key={to} to={to} end={to === '/'} className={({ isActive }) => `flex min-h-[60px] flex-col items-center justify-center gap-1 text-[12.5px] font-[580] leading-none ${isActive ? 'text-gold' : 'text-mute'}`}><Icon size={22} />{SHORT[to] ?? label}</NavLink>
        ))}
      </nav>
    </div>
  );
}

export function App() {
  const { me } = useMe();
  const { pathname } = useLocation();
  if (pathname.startsWith('/join/')) return <Routes><Route path="/join/:token" element={<Join />} /></Routes>;
  if (!me) return <Auth />;
  const page = (el: ReactNode) => <Shell>{el}</Shell>;
  return (
    <Routes>
      <Route path="/" element={page(<Home />)} />
      <Route path="/rooms" element={page(<Rooms />)} />
      <Route path="/rooms/:roomId" element={page(<RoomPage />)} />
      <Route path="/play" element={page(<PlayPick />)} />
      <Route path="/play/:roomId" element={<Play />} />
      <Route path="/leaderboard" element={page(<Leaderboard />)} />
      <Route path="/ledger" element={page(<Ledger />)} />
      <Route path="/profile" element={page(<Profile />)} />
      <Route path="/profile/:userId" element={page(<Profile />)} />
      <Route path="/admin" element={page(<Admin />)} />
      <Route path="/admin/:roomId" element={page(<Admin />)} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
