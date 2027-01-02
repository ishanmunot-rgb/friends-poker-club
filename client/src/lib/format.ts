export type Unit = 'chips' | 'inr';
export const money = (n: number, unit: Unit = 'chips') => `${n < 0 ? '−' : ''}${unit === 'inr' ? '₹' : ''}${Math.abs(n).toLocaleString('en-IN')}`;
export const signed = (n: number, unit: Unit = 'chips') => `${n > 0 ? '+' : ''}${money(n, unit)}`;
export const tone = (n: number) => (n > 0 ? 'text-win' : n < 0 ? 'text-loss' : 'text-ivory');
/** Short form for tight spots on the table: 12,500 becomes 12.5k once it stops fitting. */
export const short = (n: number, unit: Unit = 'chips') => (n < 100_000 ? money(n, unit) : `${unit === 'inr' ? '₹' : ''}${(n / 100_000).toLocaleString('en-IN', { maximumFractionDigits: 2 })}L`);

const opt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-IN', o);
const day = opt({ day: 'numeric', month: 'short', year: 'numeric' });
const dayTime = opt({ day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
const clock = opt({ hour: 'numeric', minute: '2-digit', hour12: true });
export const date = (d: string | number) => day.format(new Date(d));
export const dateTime = (d: string | number) => dayTime.format(new Date(d));
export const time = (d: string | number) => clock.format(new Date(d));
export const ago = (d: string | number) => {
  const m = Math.floor((Date.now() - new Date(d).getTime()) / 60_000);
  return m < 1 ? 'under a minute' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};

export const GAME: Record<string, string> = { holdem: "Texas Hold'em", omaha: 'Pot-Limit Omaha', twotwo: '2-2 Texas', worldcup: 'World Cup', lines: '3 Poker Lines' };
export const GAME_NOTE: Record<string, string> = {
  holdem: 'Two private cards, one board.',
  omaha: 'Four private cards. Exactly two of them play.',
  twotwo: 'Two Omaha boards at once, one point each. Most points takes the pot. If it is level, a Texas board decides.',
  worldcup: 'Seven private cards across Omaha, Closest To and Teen Patti. One point for each game, and most points takes the pot.',
  lines: 'Six private cards in three lines of two, each on its own board. One point a line, and most points takes the pot.',
};
export const LIMIT: Record<string, string> = { NL: 'No limit', PL: 'Pot limit', FL: 'Fixed limit' };
export const KIND: Record<string, string> = {
  initial_buy_in: 'Buy-in', rebuy: 'Rebuy', add_on: 'Add-on', cash_out: 'Cash-out', correction_buy_in: 'Buy-in corrected', correction_cash_out: 'Cash-out corrected',
};
/** Points as people say them: 2, 1.5, 0.33. */
export const pts = (n: number): string => String(Number(n.toFixed(2)));
export const points = (n: number): string => `${pts(n)} ${n === 1 ? 'point' : 'points'}`;
/** The colour of each game at a three-game table: first, second, third. */
export const TINT = ['#e9ad3b', '#f07d92', '#6cc3ea'];
