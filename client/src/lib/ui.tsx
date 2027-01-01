import { X } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';

// ---- player medallions: round, like old Ganjifa playing cards ----
const INK = ['#c0303f', '#1f6fb5', '#0f7a55', '#b8651b', '#7a3fa8', '#a92c6f', '#26717c', '#6b6f1d'];
export const AVATARS = 32;
export function Avatar({ name, n, size = 44, dim }: { name: string; n: number; size?: number; dim?: boolean }) {
  const ink = INK[n % 8];
  const kind = Math.floor(n / 8) % 4;
  const dots = Array.from({ length: 12 }, (_, i) => { const a = (i * Math.PI) / 6; return [20 + 16.2 * Math.cos(a), 20 + 16.2 * Math.sin(a)] as const; });
  return (
    <svg viewBox="0 0 40 40" width={size} height={size} className={`shrink-0 ${dim ? 'opacity-45 grayscale' : ''}`} aria-hidden>
      <circle cx="20" cy="20" r="20" fill="#f6e3b4" />
      <circle cx="20" cy="20" r="18.4" fill={ink} />
      {dots.map(([x, y], i) => kind === 0 ? <circle key={i} cx={x} cy={y} r="1.3" fill="#f6e3b4" />
        : kind === 1 ? <rect key={i} x={x - 1.3} y={y - 1.3} width="2.6" height="2.6" fill="#f6e3b4" transform={`rotate(45 ${x} ${y})`} />
        : kind === 2 ? <circle key={i} cx={x} cy={y} r={i % 2 ? 0.8 : 1.9} fill="#f6e3b4" />
        : <line key={i} x1={x} y1={y} x2={20 + (x - 20) * 0.83} y2={20 + (y - 20) * 0.83} stroke="#f6e3b4" strokeWidth="1.5" strokeLinecap="round" />)}
      <circle cx="20" cy="20" r="12.2" fill="#f6e3b4" />
      <text x="20" y="25.6" textAnchor="middle" fontFamily="'Rozha One'" fontSize="16" fill={ink}>{[...name.trim()][0]?.toUpperCase() ?? '?'}</text>
    </svg>
  );
}

// ---- cards ----
const SUIT: Record<string, string> = {
  s: 'M12 1.500c3.600 5 9.500 8.300 9.500 13.300a4.800 4.800 0 0 1-8.100 3.400c.2 2.300 1 3.700 2.300 4.800H8.300c1.300-1.100 2.100-2.500 2.300-4.800a4.800 4.800 0 0 1-8.100-3.400C2.500 9.800 8.400 6.500 12 1.500z',
  h: 'M12 22.500C8.500 17.800 1.800 13.500 1.800 7.900A5.400 5.400 0 0 1 12 5.100a5.400 5.400 0 0 1 10.200 2.800c0 5.600-6.700 9.900-10.200 14.600z',
  d: 'M12 1.200 20.500 12 12 22.800 3.500 12z',
  c: 'M12 1.500a4.900 4.900 0 0 1 4.300 7.300 4.900 4.900 0 1 1-2.900 8.900c.2 2.400 1 4 2.300 5.300H8.300c1.300-1.300 2.100-2.900 2.300-5.300a4.900 4.900 0 1 1-2.900-8.900A4.900 4.900 0 0 1 12 1.500z',
};
const NAMES: Record<string, string> = { A: 'Ace', K: 'King', Q: 'Queen', J: 'Jack', T: 'Ten', s: 'spades', h: 'hearts', d: 'diamonds', c: 'clubs' };
export function Card({ c, w, dim, hit, tint, four, className = '', delay }: { c: string | null; w: number; dim?: boolean; hit?: boolean; tint?: string; four?: boolean; className?: string; delay?: number }) {
  const style = { '--w': `${w}px`, ...(tint ? { '--c': tint } : {}), ...(delay ? { animationDelay: `${delay}ms` } : {}) } as React.CSSProperties;
  if (!c) return <div className={`card back ${className}`} style={style} aria-hidden />;
  const [r, s] = [c[0]!, c[1]!];
  return (
    <div role="img" aria-label={`${NAMES[r] ?? r} of ${NAMES[s]}`} style={style}
      className={`card ${s} ${s === 'h' || s === 'd' ? 'red' : ''} ${four ? 'four' : ''} ${dim ? 'dim' : ''} ${hit ? 'hit' : ''} ${className}`}>
      <span className="r">{r === 'T' ? '10' : r}</span>
      <svg className="s" viewBox="0 0 24 24" fill="currentColor"><path d={SUIT[s]} /></svg>
    </div>
  );
}
export const Chip = ({ k = '#c0303f', size = 18 }: { k?: string; size?: number }) => <span className="chip" style={{ '--k': k, width: size, height: size } as React.CSSProperties} />;
/** A pile that grows with the amount, measured in big blinds. */
export function ChipStack({ amount, bb }: { amount: number; bb: number }) {
  if (amount <= 0) return null;
  const n = Math.min(7, 1 + Math.floor(Math.log2(1 + amount / bb)));
  const k = ['#c0303f', '#1f6fb5', '#1b1030', '#0f7a55'];
  return <span className="stack" style={{ height: 7 + (n - 1) * 3 }} aria-hidden>{Array.from({ length: n }, (_, i) => <i key={i} style={{ bottom: i * 3, '--k': k[(n - i) % 4] } as React.CSSProperties} />)}</span>;
}

// ---- messages ----
type Toast = { id: number; text: string; bad: boolean };
const ToastCtx = createContext<(text: string, bad?: boolean) => void>(() => {});
export const useToast = () => useContext(ToastCtx);
export function Toasts({ children }: { children: ReactNode }) {
  const [list, set] = useState<Toast[]>([]);
  const n = useRef(0);
  const push = useCallback((text: string, bad = false) => {
    const id = ++n.current;
    set((l) => [...l.filter((t) => t.text !== text).slice(-2), { id, text, bad }]);
    setTimeout(() => set((l) => l.filter((t) => t.id !== id)), bad ? 5500 : 3800);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 top-0 z-[60] flex flex-col items-center gap-2 p-3 pt-[calc(env(safe-area-inset-top)+.45rem)]" role="status">
        {list.map((t) => <div key={t.id} className={`sheet max-w-sm rounded-xl px-4 py-2.5 text-[15px] font-[560] shadow-lg ${t.bad ? 'bg-[#a8273c] text-white' : 'bg-ivory text-[#241733]'}`}>{t.text}</div>)}
      </div>
    </ToastCtx.Provider>
  );
}
/** Run an action, block repeat taps while it runs, and show what went wrong. */
export function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const run = useCallback(async (fn: () => Promise<unknown>, done?: string) => {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    try {
      await fn();
      if (done) toast(done);
      return true;
    } catch (e) {
      toast((e as Error).message, true);
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  }, [toast]);
  return { busy, run };
}

// ---- layout pieces ----
export function Sheet({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const label = useId();
  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = ''; };
  }, []);
  return (
    <dialog ref={ref} aria-labelledby={label} onCancel={(e) => { e.preventDefault(); onClose(); }} onClick={(e) => e.target === ref.current && onClose()}
      className={`sheet m-0 mt-auto max-h-[88dvh] w-full max-w-none overflow-hidden rounded-t-2xl bg-plum text-ivory backdrop:bg-[#0c0618c0] sm:m-auto sm:rounded-2xl ${wide ? 'sm:max-w-2xl' : 'sm:max-w-md'}`}>
      <div className="flex max-h-[88dvh] flex-col">
        <div className="flex items-center justify-between gap-3 px-5 pb-2 pt-4">
          <h2 id={label} className="text-2xl">{title}</h2>
          <button onClick={onClose} className="-mr-2 grid size-11 place-items-center rounded-full text-mute hover:text-ivory" aria-label="Close"><X size={22} /></button>
        </div>
        <div className="min-h-0 overflow-y-auto px-5 pb-[calc(env(safe-area-inset-bottom)+1.25rem)]">{children}</div>
      </div>
    </dialog>
  );
}
export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return <label className="block"><span className="mb-1 block font-[560]">{label}</span>{children}{hint && <span className="mt-1 block text-sm text-mute">{hint}</span>}</label>;
}
export function NumberField({ label, hint, value, onChange, min = 0 }: { label: string; hint?: string; value: number; onChange: (n: number) => void; min?: number }) {
  const [text, setText] = useState(String(value));
  useEffect(() => { setText((t) => (Number(t) === value && t !== '' ? t : String(value))); }, [value]);
  return (
    <Field label={label} hint={hint}>
      <input className="field num" inputMode="numeric" value={text} onBlur={() => { if (text === '') { setText(String(min)); onChange(min); } }}
        onChange={(e) => { const t = e.target.value.replace(/\D/g, '').slice(0, 8); setText(t); if (t !== '') onChange(Number(t)); }} />
    </Field>
  );
}
export function Toggle({ label, hint, on, onChange }: { label: string; hint?: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} onClick={() => onChange(!on)} className="flex min-h-12 w-full items-center justify-between gap-4 text-left">
      <span><span className="block font-[560]">{label}</span>{hint && <span className="block text-sm text-mute">{hint}</span>}</span>
      <span className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${on ? 'bg-gold' : 'bg-[#160d26]'}`}><span className={`absolute top-1 size-5 rounded-full transition-all ${on ? 'left-6 bg-[#241405]' : 'left-1 bg-mute'}`} /></span>
    </button>
  );
}
export function Tabs<T extends string>({ value, options, onChange, label }: { value: T; options: readonly (readonly [T, ReactNode])[]; onChange: (v: T) => void; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  // Keep the chosen tab in sight when the row is wider than the phone.
  useEffect(() => {
    const row = ref.current!;
    const tab = row.querySelector<HTMLElement>('[aria-selected=true]');
    if (tab) row.scrollLeft = tab.offsetLeft - (row.clientWidth - tab.offsetWidth) / 2;
  }, [value]);
  return (
    <div ref={ref} role="tablist" aria-label={label} className="noscroll relative -mx-4 flex gap-1 overflow-x-auto px-4">
      {options.map(([k, t]) => (
        <button key={k} role="tab" aria-selected={k === value} onClick={() => onChange(k)}
          className={`min-h-11 shrink-0 whitespace-nowrap border-b-[3px] px-3 font-[600] ${k === value ? 'border-gold text-ivory' : 'border-transparent text-mute hover:text-ivory'}`}>{t}</button>
      ))}
    </div>
  );
}
export const Loading = () => <p className="py-10 text-center text-mute">Loading…</p>;
export function Problem({ text, retry }: { text: string; retry?: () => void }) {
  return <div className="panel p-6 text-center"><p>{text}</p>{retry && <button className="btn btn-plain mt-4" onClick={retry}>Try again</button>}</div>;
}
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="panel px-6 py-10 text-center"><h3 className="text-xl">{title}</h3><div className="mx-auto mt-2 max-w-sm text-mute">{children}</div></div>;
}
export function Form({ onSubmit, children, className = '' }: { onSubmit: () => void; children: ReactNode; className?: string }) {
  return <form className={className} noValidate onSubmit={(e: FormEvent) => { e.preventDefault(); onSubmit(); }}>{children}</form>;
}
/** Ask before something that cannot be taken back. */
export function useConfirm() {
  const [q, set] = useState<{ title: string; text: string; yes: string; run: () => void } | null>(null);
  const node = q && (
    <Sheet title={q.title} onClose={() => set(null)}>
      <p className="text-mute">{q.text}</p>
      <div className="mt-5 grid grid-cols-2 gap-3"><button className="btn btn-plain" onClick={() => set(null)}>Go back</button><button className="btn btn-red" onClick={() => { set(null); q.run(); }}>{q.yes}</button></div>
    </Sheet>
  );
  return [node, set] as const;
}
