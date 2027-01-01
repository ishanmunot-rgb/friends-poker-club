import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { App } from './App.tsx';
import { AuthProvider } from './lib/auth.tsx';
import { unlockSound } from './lib/sound.ts';
import { Toasts } from './lib/ui.tsx';
import './styles.css';

// Browsers only allow sound after a tap.
for (const e of ['pointerdown', 'keydown'] as const) window.addEventListener(e, unlockSound, { passive: true });

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter><Toasts><AuthProvider><App /></AuthProvider></Toasts></BrowserRouter>
  </StrictMode>,
);
