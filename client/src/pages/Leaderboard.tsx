import { Link } from 'react-router';
import { useData } from '../lib/api.ts';
import { money, signed, tone } from '../lib/format.ts';
import { NoRooms, RoomPicker, useRoomChoice, useRooms } from '../lib/rooms.tsx';
import { Avatar, Empty, Loading, Problem, Tabs } from '../lib/ui.tsx';

const PERIODS = [['session', 'Session'], ['week', 'Weekly'], ['month', 'Monthly'], ['all', 'All time']] as const;
const NOTE = { session: 'The session being played now, or the last one. ', week: 'Sessions started in the last 7 days. ', month: 'Sessions started in the last 30 days. ', all: '' };
type Period = (typeof PERIODS)[number][0];

export function Leaderboard() {
  const { rooms, loading } = useRooms();
  const { room, choose, q, setQ } = useRoomChoice(rooms);
  const period = (PERIODS.some(([k]) => k === q.get('period')) ? q.get('period') : 'all') as Period;
  const { data, error, reload } = useData(room && `/rooms/${room.id}/leaderboard?period=${period}`, 10_000);
  if (loading) return <Loading />;
  if (!room) return <NoRooms />;
  const u = room.unit;
  const h = data?.highlights;
  const live = data?.players.some((p: any) => p.in_play > 0);
  return (
    <div className="grid gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3"><h1 className="text-4xl">Leaderboard</h1><RoomPicker rooms={rooms} room={room} choose={choose} /></div>
      <Tabs label="Period" value={period} options={PERIODS} onChange={(p) => setQ((x) => { x.set('period', p); return x; }, { replace: true })} />
      {error && !data ? <Problem text={error} retry={reload} /> : !data ? <Loading /> : !data.players.length ? <Empty title="Nothing to rank yet">Results appear as soon as players buy in.</Empty> : (
        <>
          <dl className="grid gap-x-8 gap-y-4 sm:grid-cols-3">
            {([['Highest profit', h.topProfit], ['Biggest loss', h.biggestLoss], ['Best single session', h.bestSession]] as const).map(([label, x]) => (
              <div key={label} className="flex items-baseline justify-between gap-3 border-t-2 border-gold pt-2.5 sm:block"><dt className="text-mute">{label}</dt><dd className="text-right sm:text-left">{x ? <><span className={`num block font-display text-3xl ${tone(x.amount)}`}>{signed(x.amount, u)}</span><span className="font-[600]">{x.name}</span></> : <span className="text-mute">None yet</span>}</dd></div>))}
          </dl>
          <ol className="grid gap-3 lg:hidden">{data.players.map((p: any, i: number) => (
            <li key={p.user_id} className="panel p-4">
              <Link to={`/profile/${p.user_id}`} className="flex items-center gap-3"><span className="num w-6 font-display text-2xl text-mute">{i + 1}</span><Avatar name={p.name} n={p.avatar} size={42} /><span className="min-w-0 flex-1 truncate text-lg font-[640]">{p.name}</span><span className={`num text-xl font-[680] ${tone(p.net)}`}>{signed(p.net, u)}</span></Link>
              <dl className="num mt-3 grid grid-cols-3 gap-x-3 gap-y-2.5 text-[15px]">
                {([['Buy-ins', money(p.buy_ins, u)], ['Cash-outs', money(p.cash_outs, u)], ['In play', money(p.in_play, u)], ['Sessions', p.sessions], ['Hands won', `${p.hands_won} of ${p.hands_played}`], ['Win rate', pct(p)], ['Average', signed(p.average, u)], ['Best session', signed(p.best_session, u)], ['Worst', signed(p.worst_session, u)]] as const).map(([k, v]) => <div key={k}><dt className="text-sm text-mute">{k}</dt><dd className="font-[560]">{v}</dd></div>)}
              </dl>
            </li>))}</ol>
          <div className="panel hidden overflow-x-auto p-2 lg:block"><table className="ledger">
            <thead><tr><th>Player</th><th>Net P/L</th><th>Buy-ins</th><th>Cash-outs</th><th>In play</th><th>Sessions</th><th>Average</th><th>Best session</th><th>Hands played</th><th>Hands won</th><th>Win rate</th></tr></thead>
            <tbody>{data.players.map((p: any, i: number) => (
              <tr key={p.user_id}><td><Link to={`/profile/${p.user_id}`} className="flex items-center gap-2.5 font-[640]"><span className="num w-5 text-mute">{i + 1}</span><Avatar name={p.name} n={p.avatar} size={32} />{p.name}</Link></td>
                <td className={`font-[680] ${tone(p.net)}`}>{signed(p.net, u)}</td><td>{money(p.buy_ins, u)}</td><td>{money(p.cash_outs, u)}</td><td>{money(p.in_play, u)}</td><td>{p.sessions}</td><td>{signed(p.average, u)}</td><td>{signed(p.best_session, u)}</td><td>{p.hands_played}</td><td>{p.hands_won}</td><td>{pct(p)}</td></tr>))}</tbody>
          </table></div>
          <p className="text-[15px] text-mute">{NOTE[period]}{live ? 'Chips still on the table count towards net P/L until the session closes. ' : ''}A hand counts as won when a player takes any part of the pot.</p>
        </>
      )}
    </div>
  );
}
const pct = (p: any) => (p.hands_played ? `${Math.round((p.hands_won / p.hands_played) * 100)}%` : '0%');
