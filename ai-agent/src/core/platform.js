// Device capabilities, fold state, online state, theme application.
import { createStore } from './store.js';
import { settings } from './settings.js';
import { measuredMemory, MODEL_MEMORY_KEY } from './mem-test.js';

export const TWO_PANE_MIN = 600; // iPhone Duo unfolded is ~660 pt wide in portrait, folded ~470 pt

export const env = createStore({
  width: innerWidth, height: innerHeight,
  unfolded: innerWidth >= TWO_PANE_MIN,
  online: navigator.onLine,
  standalone: matchMedia('(display-mode: standalone)').matches || navigator.standalone === true,
  isolated: !!self.crossOriginIsolated,
  webgpu: null,          // {vendor, arch, f16, maxBuffer, maxBinding} or false
  storage: { used: 0, quota: 0 },
  keyboard: false,
  ios: /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1),
  touch: matchMedia('(pointer: coarse)').matches,
});

let rT;
addEventListener('resize', () => {
  clearTimeout(rT);
  rT = setTimeout(() => env.set({ width: innerWidth, height: innerHeight, unfolded: innerWidth >= TWO_PANE_MIN }), 60);
});
addEventListener('online', () => env.set({ online: true }));
addEventListener('offline', () => env.set({ online: false }));

// Soft keyboard detection via visualViewport (iOS)
if (window.visualViewport) {
  const vv = window.visualViewport;
  const onVV = () => {
    const kb = innerHeight - vv.height > 120;
    document.documentElement.style.setProperty('--vvh', vv.height + 'px');
    if (kb !== env.get().keyboard) env.set({ keyboard: kb });
  };
  vv.addEventListener('resize', onVV);
  onVV();
}

export async function probeWebGPU() {
  try {
    if (!navigator.gpu) return env.set({ webgpu: false }), false;
    const a = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!a) return env.set({ webgpu: false }), false;
    const info = a.info || {};
    const g = { vendor: info.vendor || '', arch: info.architecture || '', f16: a.features.has('shader-f16'), maxBuffer: a.limits.maxBufferSize, maxBinding: a.limits.maxStorageBufferBindingSize, subgroups: a.features.has('subgroups') };
    env.set({ webgpu: g });
    return g;
  } catch { env.set({ webgpu: false }); return false; }
}

export async function refreshStorage() {
  try { const e = await navigator.storage.estimate(); env.set({ storage: { used: e.usage || 0, quota: e.quota || 0 } }); } catch {}
}

const mq = matchMedia('(prefers-color-scheme: light)');
export function applyTheme() {
  const s = settings.get();
  const theme = s.theme === 'system' ? (mq.matches ? 'light' : 'dark') : s.theme;
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.dataset.accent = s.accent || 'iris';
  root.style.setProperty('--fs', (s.fontSize || 15) + 'px');
  const meta = document.querySelector('meta[name=theme-color]:not([media])') || Object.assign(document.head.appendChild(document.createElement('meta')), { name: 'theme-color' });
  meta.content = theme === 'light' ? '#f7f7f8' : '#0d0d10';
}
mq.addEventListener?.('change', applyTheme);
settings.subscribe(applyTheme);

// Rough guess at the device's memory (iOS doesn't expose deviceMemory). iPhone Duo ≈ 12 GB. (Forge's training budget.)
export function memoryBudgetGB() {
  const dm = navigator.deviceMemory; // Chromium only, capped at 8
  if (env.get().ios) return 12;
  return dm ? Math.max(dm, 8) : 8;
}

// Memory a model may use here before the system closes the app (catalog.fitRating rates models against it).
// Measured by the memory test (Studio → Memory, core/mem-test.js) when it has run on this device. Otherwise a guess:
// iOS about 3.4 GB (what the memory test measured on an iPhone Duo with 12 GB, the most an iPhone has; most iPhones
// allow less);
// other phones half their memory; computers 8 GB or more. What loads do here moves it: a model that loaded raises it
// to that model's need, one that closed the app lowers it below that (by a quarter at most: an app can also be closed
// for other reasons, such as other apps using memory). A memory test that finds the limit clears what crashes taught.
const memSeen = () => { try { return JSON.parse(localStorage.getItem(MODEL_MEMORY_KEY) || '{}'); } catch { return {}; } };
export function modelMemory() {
  const dm = navigator.deviceMemory;
  const guess = env.get().ios ? 3.4 : env.get().touch ? (dm || 4) * 0.5 : (dm ? Math.max(dm, 8) : 8);
  const measured = measuredMemory();
  const base = measured ? (measured.exact ? measured.gb : Math.max(guess, measured.gb)) : guess;
  let gb = base;
  const seen = memSeen();
  if (seen.crash) gb = Math.max(Math.min(gb, seen.crash * 0.97), base * 0.75);
  if (seen.ok) gb = Math.max(gb, seen.ok);
  return { gb: Math.max(1.5, gb), measured, guess };
}
export function modelMemoryGB() { return modelMemory().gb; }
export function noteModelMemory(needGB, loaded) {
  if (!(needGB > 0)) return;
  const s = memSeen();
  if (loaded) s.ok = Math.max(s.ok || 0, needGB); else { s.crash = Math.min(s.crash || Infinity, needGB); s.crashAt = Date.now(); }
  try { localStorage.setItem(MODEL_MEMORY_KEY, JSON.stringify(s)); } catch {}
}
