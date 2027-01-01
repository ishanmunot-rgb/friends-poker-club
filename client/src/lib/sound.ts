import { getPrefs } from './prefs.ts';

/** Every sound is made in the browser, so there is nothing to download. */
let ctx: AudioContext | null = null;
export function unlockSound() {
  try {
    ctx ??= new AudioContext();
    if (ctx.state === 'suspended') void ctx.resume();
  } catch { /* no audio on this device */ }
}
function gain(at: number, peak: number, length: number) {
  const g = ctx!.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak * getPrefs().volume), at + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, at + length);
  g.connect(ctx!.destination);
  return g;
}
function tone(freq: number, delay: number, length: number, peak = 0.25, type: OscillatorType = 'sine') {
  const at = ctx!.currentTime + delay;
  const o = ctx!.createOscillator();
  o.type = type;
  o.frequency.value = freq;
  o.connect(gain(at, peak, length));
  o.start(at);
  o.stop(at + length);
}
function noise(delay: number, length: number, freq: number, peak = 0.3) {
  const at = ctx!.currentTime + delay;
  const buf = ctx!.createBuffer(1, Math.ceil(ctx!.sampleRate * length), ctx!.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  const s = ctx!.createBufferSource();
  s.buffer = buf;
  const f = ctx!.createBiquadFilter();
  f.type = 'bandpass';
  f.frequency.value = freq;
  s.connect(f).connect(gain(at, peak, length));
  s.start(at);
}
const chip = (d: number) => { tone(2300, d, 0.05, 0.12, 'triangle'); tone(3400, d + 0.015, 0.04, 0.08, 'triangle'); };
const sounds: Record<string, () => void> = {
  deal: () => [0, 0.09, 0.18, 0.27].forEach((d) => noise(d, 0.07, 2600)),
  street: () => noise(0, 0.1, 2200, 0.35),
  chips: () => [0, 0.06, 0.12].forEach(chip),
  check: () => { noise(0, 0.04, 320, 0.7); noise(0.11, 0.04, 320, 0.7); },
  fold: () => noise(0, 0.16, 900, 0.2),
  turn: () => { tone(660, 0, 0.16); tone(880, 0.13, 0.24); },
  tick: () => tone(1100, 0, 0.04, 0.1, 'square'),
  win: () => [523, 659, 784, 1047].forEach((f, i) => tone(f, i * 0.09, 0.3, 0.18, 'triangle')),
  chat: () => tone(1250, 0, 0.09, 0.1),
};
export function play(name: keyof typeof sounds | string) {
  if (!ctx || ctx.state !== 'running' || !getPrefs().sound) return;
  sounds[name]?.();
}
