export interface Contribution {
  seat: number;
  total: number;
  folded: boolean;
}

export interface Pot {
  amount: number;
  eligible: number[];
}

/** Main pot first, then side pots. Folded players' chips stay in, but folded players are never eligible. */
export function buildPots(players: Contribution[]): Pot[] {
  const levels = [...new Set(players.filter((p) => !p.folded && p.total > 0).map((p) => p.total))].sort((a, b) => a - b);
  const pots: Pot[] = [];
  let prev = 0;
  for (const level of levels) {
    let amount = 0;
    for (const p of players) amount += Math.max(0, Math.min(p.total, level) - prev);
    const eligible = players.filter((p) => !p.folded && p.total >= level).map((p) => p.seat);
    const last = pots[pots.length - 1];
    if (last && last.eligible.length === eligible.length) last.amount += amount;
    else if (amount > 0) pots.push({ amount, eligible });
    prev = level;
  }
  // Chips a folded player put in above every remaining player's level belong to the last pot.
  const over = players.reduce((s, p) => s + Math.max(0, p.total - prev), 0);
  if (over > 0 && pots.length) pots[pots.length - 1]!.amount += over;
  return pots;
}

/** Split into n whole-chip parts. Leftover chips go one each to the earliest parts. */
export function splitEven(amount: number, n: number): number[] {
  const base = Math.floor(amount / n);
  const extra = amount - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < extra ? 1 : 0));
}
