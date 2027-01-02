import { useEffect, useState } from 'react';
import { GAME, GAME_NOTE, LIMIT } from './format.ts';
import type { Config } from './socket.ts';
import { Field, Form, NumberField, Toggle } from './ui.tsx';

export const START: Config = {
  format: 'holdem', structure: 'NL', deckMode: 'standard', tenRule: 'ten', smallBlind: 10, bigBlind: 20, startingStack: 2000, minBuyIn: 1000, maxBuyIn: 5000, rebuyLimit: null, allowAddOns: true,
  approveBuyIns: true, maxPlayers: 6, turnSeconds: 30, lockSeconds: 30, sessionMinutes: 0, autoDeal: true, dealerRotation: 'clockwise', unit: 'chips',
};
/** Cards needed per player, shared cards, and normal burns per street. The server checks this again. */
const DECK: Record<string, [number, number, number]> = { holdem: [2, 5, 1], omaha: [4, 5, 1], twotwo: [6, 15, 3], worldcup: [7, 8, 1], lines: [6, 15, 3] };
/** Games with three boards, where the number of burn cards can be changed to seat more players. */
const BOARDS = new Set(['twotwo', 'worldcup', 'lines']);
export function seatLimit(format: string, mode: string) {
  const [own, shared, burns] = DECK[format]!;
  const b = mode === 'no-burn' ? 0 : mode === 'single-burn' ? 1 : burns;
  return Math.min(9, Math.floor((52 - shared - b * 3) / own));
}
/** Switching game keeps the settings legal: Omaha is pot-limit, and the seat count has to fit one deck. */
export function switchGame(c: Config, format: string): Config {
  const deckMode = format === 'worldcup' && c.deckMode === 'single-burn' ? 'standard' : BOARDS.has(format) ? c.deckMode : 'standard';
  return { ...c, format, deckMode, structure: format === 'omaha' ? 'PL' : c.structure, maxPlayers: Math.min(c.maxPlayers, seatLimit(format, deckMode)) };
}

export function GamePicker({ value, onChange }: { value: string; onChange: (f: string) => void }) {
  return (
    <div role="radiogroup" aria-label="Game" className="grid gap-2 sm:grid-cols-2">
      {Object.entries(GAME).map(([k, name]) => (
        <button key={k} type="button" role="radio" aria-checked={k === value} onClick={() => onChange(k)} className={`rounded-xl border-2 px-4 py-3 text-left ${k === value ? 'border-gold bg-plum2' : 'border-line'}`}>
          <span className="font-display text-xl">{name}</span><span className="mt-0.5 block text-[15px] leading-snug text-mute">{GAME_NOTE[k]}</span>
        </button>
      ))}
    </div>
  );
}

export function SettingsForm({ value, busy, submit, onSubmit, children }: { value: Config; busy: boolean; submit: string; onSubmit: (c: Config) => void; children?: React.ReactNode }) {
  const [c, set] = useState(value);
  useEffect(() => set(value), [JSON.stringify(value)]);
  const up = (p: Partial<Config>) => set((x) => ({ ...x, ...p }));
  const n = (k: keyof Config) => (v: number) => up({ [k]: v });
  const cap = seatLimit(c.format, c.deckMode);
  const three = BOARDS.has(c.format);
  return (
    <Form onSubmit={() => onSubmit(c)} className="grid gap-7">
      {children}
      <section className="grid gap-4">
        <h3 className="text-xl">Game</h3>
        <GamePicker value={c.format} onChange={(f) => set((x) => switchGame(x, f))} />
        <div className="grid grid-cols-2 gap-4">
          <Field label="Betting">
            <select className="field" value={c.structure} disabled={c.format === 'omaha'} onChange={(e) => up({ structure: e.target.value })}>{Object.entries(LIMIT).map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select>
          </Field>
          <Field label="Players">
            <select className="field" value={c.maxPlayers} onChange={(e) => up({ maxPlayers: Number(e.target.value) })}>{Array.from({ length: cap - 1 }, (_, i) => <option key={i} value={i + 2}>Up to {i + 2}</option>)}</select>
          </Field>
        </div>
        {three && (
          <Field label="Deck" hint="One 52-card deck, so burning fewer cards makes room for more players. No card is ever dealt twice.">
            <select className="field" value={c.deckMode} onChange={(e) => { const deckMode = e.target.value; up({ deckMode, maxPlayers: Math.min(c.maxPlayers, seatLimit(c.format, deckMode)) }); }}>
              {(c.format !== 'worldcup' ? [['standard', 'Burn for every board'], ['single-burn', 'One burn per street'], ['no-burn', 'No burn cards']] : [['standard', 'One burn per street'], ['no-burn', 'No burn cards']])
                .map(([k, t]) => <option key={k} value={k}>{t} (up to {seatLimit(c.format, k!)} players)</option>)}
            </select>
          </Field>
        )}
        {c.format === 'worldcup' && (
          <Field label="A ten in Closest To" hint={c.tenRule === 'ten' ? 'Target ten is 1110. With target 7, a ten and a 7 make 780.' : 'A ten plays like a jack, queen or king. With target 7, a ten and a 7 make 770.'}>
            <select className="field" value={c.tenRule} onChange={(e) => up({ tenRule: e.target.value })}><option value="ten">Counts as 10</option><option value="zero">Counts as 0</option></select>
          </Field>
        )}
      </section>
      <section className="grid gap-4">
        <h3 className="text-xl">Blinds and buy-ins</h3>
        <div className="grid grid-cols-2 gap-4">
          <NumberField label="Small blind" value={c.smallBlind} onChange={n('smallBlind')} min={1} /><NumberField label="Big blind" value={c.bigBlind} onChange={n('bigBlind')} min={1} />
          <NumberField label="Minimum buy-in" value={c.minBuyIn} onChange={n('minBuyIn')} /><NumberField label="Maximum buy-in" value={c.maxBuyIn} onChange={n('maxBuyIn')} />
          <NumberField label="Starting stack" hint="Suggested buy-in" value={c.startingStack} onChange={n('startingStack')} />
          <Field label="Rebuys">
            <select className="field" value={c.rebuyLimit === null ? 'any' : c.rebuyLimit} onChange={(e) => up({ rebuyLimit: e.target.value === 'any' ? null : Number(e.target.value) })}>
              <option value="any">No limit</option><option value={0}>None</option>{[1, 2, 3, 4, 5, 10].map((x) => <option key={x} value={x}>Up to {x} each</option>)}
            </select>
          </Field>
        </div>
        <Toggle label="Add-ons" hint="Players can top up between hands, up to the maximum buy-in" on={c.allowAddOns} onChange={(v) => up({ allowAddOns: v })} />
        <Toggle label="Approve every buy-in" hint="Chips are issued only after an admin says yes" on={c.approveBuyIns} onChange={(v) => up({ approveBuyIns: v })} />
        <Field label="Show amounts as" hint="A label only. The app never takes, holds or pays out money."><select className="field" value={c.unit} onChange={(e) => up({ unit: e.target.value as Config['unit'] })}><option value="chips">Chips</option><option value="inr">₹</option></select></Field>
      </section>
      <section className="grid gap-4">
        <h3 className="text-xl">Pace</h3>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Time per turn"><select className="field" value={c.turnSeconds} onChange={(e) => up({ turnSeconds: Number(e.target.value) })}>{[10, 15, 20, 30, 45, 60, 90, 120, 180].map((s) => <option key={s} value={s}>{s} seconds</option>)}</select></Field>
          <Field label="Time to lock cards" hint="After the river betting"><select className="field" value={c.lockSeconds} onChange={(e) => up({ lockSeconds: Number(e.target.value) })}>{[10, 15, 20, 30, 45, 60, 90, 120, 180].map((s) => <option key={s} value={s}>{s} seconds</option>)}</select></Field>
          <Field label="Session length"><select className="field" value={c.sessionMinutes} onChange={(e) => up({ sessionMinutes: Number(e.target.value) })}>{[0, 60, 90, 120, 180, 240, 300, 360, 480].map((m) => <option key={m} value={m}>{m ? `${m / 60} ${m === 60 ? 'hour' : 'hours'}` : 'No limit'}</option>)}</select></Field>
          <Field label="Dealer button"><select className="field" value={c.dealerRotation} onChange={(e) => up({ dealerRotation: e.target.value })}><option value="clockwise">Moves clockwise</option><option value="random">Random each hand</option><option value="fixed">Stays put</option></select></Field>
        </div>
        <Toggle label="Deal automatically" hint="Turn off to start each hand with the Deal button" on={c.autoDeal} onChange={(v) => up({ autoDeal: v })} />
      </section>
      <div className="sticky bottom-0 -mx-5 -mb-5 bg-gradient-to-t from-plum from-70% px-5 pb-5 pt-6"><button className="btn btn-gold w-full" disabled={busy}>{submit}</button></div>
    </Form>
  );
}
