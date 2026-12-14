// Boot: service worker (offline + cross-origin isolation), Hub in OPFS, settings, then the UI.
import { html, render } from '../vendor/preact.mjs';
import * as vfs from './core/vfs.js';
import { bootstrapHub } from './core/hub.js';
import { loadSettings } from './core/settings.js';
import { applyTheme, probeWebGPU, refreshStorage, env } from './core/platform.js';
import { bus } from './core/bus.js';

const bootText = (t) => { const el = document.getElementById('boot-text'); if (el) el.textContent = t; };

function showFatal(err) {
  console.error(err);
  document.getElementById('app').innerHTML = `<div class="boot"><div class="boot-error"><h2>Ai Agent couldn't start</h2>
    <p class="dim">${String(err?.message || err).replace(/</g, '&lt;')}</p>
    <pre>${String(err?.stack || '').replace(/</g, '&lt;').slice(0, 1500)}</pre>
    <p class="small dim">Use Safari 17 or later (iOS 17+). Private browsing has no file storage.</p></div></div>`;
}

async function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.register('./sw.js', { scope: './' });
    // Fallback file reads for the service worker when OPFS isn't available inside it.
    navigator.serviceWorker.addEventListener('message', async (e) => {
      if (e.data?.type === 'hub-read') {
        const port = e.ports[0];
        try {
          const file = await vfs.getFile('/' + e.data.path.split('/').map(decodeURIComponent).join('/'));
          let blob = file, contentRange = null;
          const m = /bytes=(\d*)-(\d*)/.exec(e.data.range || '');
          if (m) {
            const s = m[1] === '' ? file.size - Number(m[2]) : Number(m[1]);
            const end = m[1] === '' || m[2] === '' ? file.size - 1 : Math.min(Number(m[2]), file.size - 1);
            blob = file.slice(s, end + 1); contentRange = `bytes ${s}-${end}/${file.size}`;
          }
          const bytes = await blob.arrayBuffer();
          port.postMessage({ bytes, contentRange }, [bytes]);
        } catch (err) { port.postMessage({ error: String(err?.message || err) }); }
      }
      if (e.data?.type?.startsWith('cache-engines')) bus.emit(e.data.type, e.data);
    });
    // Reload once when the worker first takes control, so this page gets cross-origin isolation headers.
    if (!self.crossOriginIsolated && !sessionStorage.getItem('coi-reloaded')) {
      const reloadIfControlled = () => {
        if (navigator.serviceWorker.controller && !self.crossOriginIsolated) {
          sessionStorage.setItem('coi-reloaded', '1');
          location.reload();
        }
      };
      if (navigator.serviceWorker.controller) reloadIfControlled();
      else navigator.serviceWorker.addEventListener('controllerchange', reloadIfControlled, { once: true });
    }
    reg.addEventListener?.('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => { if (w.state === 'activated' && navigator.serviceWorker.controller) bus.emit('app-updated'); });
    });
    setInterval(() => reg.update().catch(() => {}), 30 * 60 * 1000);
  } catch (e) { console.warn('Service worker registration failed', e); }
}

async function boot() {
  registerSW();
  bootText('Opening your Hub…');
  await vfs.root();
  vfs.persist();
  await bootstrapHub();
  await loadSettings();
  applyTheme();
  probeWebGPU();
  refreshStorage();
  bootText('Loading…');
  const { App } = await import('./ui/app.js');
  render(html`<${App} />`, document.getElementById('app'));
  // Share target / deep links: ?share=1&text=…  or #agent / #code / #chat / #studio / #hub
  const q = new URLSearchParams(location.search);
  if (q.get('share')) bus.emit('share', { title: q.get('title') || '', text: q.get('text') || '', url: q.get('url') || '' });
  if (q.get('shortcut-result')) bus.emit('shortcut-result', { id: q.get('id'), result: q.get('shortcut-result') });
  if (q.toString()) history.replaceState(null, '', location.pathname + location.hash);
  // First launch: install everything the app needs automatically (offline files, Linux VM with its first boot,
  // Python, ffmpeg and the search model). Chat models are the user's choice (Studio → Models).
  // Only missing pieces run on later launches.
  import('./runtimes/linux.js').then(L => L.isPrepared()).catch(() => {});
  // If iOS closed the app while a model was loading (usually: not enough memory), say so instead of failing silently.
  import('./models/registry.js').then(r => r.checkLoadCrash()).then(async (c) => {
    if (!c) return;
    const { toast } = await import('./ui/kit.js');
    const times = c.count > 1 ? ` This has happened ${c.count} times.` : '';
    const pick = c.suggest ? `, such as ${c.suggest}` : '';
    const measure = c.measured ? '' : ' Studio → Memory can measure how much memory this phone really allows.';
    if (c.reserving) return toast(`iOS closed the app while loading ${c.name}, ${c.where}. The model needs more memory than iOS lets a web app use on this phone, so this file can't run here.${times} Pick a smaller model${pick} in Studio → Models.${measure}`, 'warn', 14000);
    if (c.preparing) return toast(`The app was closed while preparing ${c.name} for this phone, ${c.where.replace(/ of preparing it for this phone$/, '')}. That step shouldn't need much memory: please tap Copy details on it in Studio → Models and send the report.${times}`, 'warn', 14000);
    toast(`The app was closed while loading ${c.name}${c.where ? ', ' + c.where : ''}. It most likely needs more memory than iOS gives a web app.${times} Pick a smaller model${pick}. Copy details on it in Studio → Models has more.${measure}`, 'warn', 14000);
  }).catch(() => {});
  // A memory test that the system ended while the app was reopened instead of the test page: show its result.
  import('./core/mem-test.js').then(async (mt) => {
    const r = mt.finishClosedTest();
    if (!r) return;
    console.info(`[aia] memory test finished at app start: ${mt.runLine(r)}`);
    const [{ toast }, { showTab }] = await Promise.all([import('./ui/kit.js'), import('./ui/layout.js')]);
    // Studio may not be on screen yet: it reads the tab to open from sessionStorage when it appears.
    try { sessionStorage.setItem('aia.studioTab', 'memory'); } catch {}
    showTab('studio');
    setTimeout(() => bus.emit('studio-tab', 'memory'), 50);
    toast(mt.finishedText(r), r.end === 'closed' ? 'ok' : 'info', 9000);
  }).catch((e) => console.warn('Finishing the memory test failed', e));
  // Downloads the app was closed under continue where they stopped.
  import('./models/downloader.js').then(d => d.restorePending({ resumeInterrupted: true })).then(async (names) => {
    if (!names?.length) return;
    const { toast } = await import('./ui/kit.js');
    toast(`Continuing the download of ${names.join(', ')} where it stopped. Progress is in Studio → Models.`, 'info', 6000);
  }).catch(() => {});
  setTimeout(async () => {
    try {
      const { runSetup } = await import('./core/setup.js');
      const { toast } = await import('./ui/kit.js');
      const offS = bus.on('setup-started', () => toast('Setting up Ai Agent: installing everything it needs in the background. You can keep using the app.', 'info', 6000));
      const offF = bus.on('setup-finished', ({ failed }) => {
        offS(); offF();
        if (!failed.length) toast('Ai Agent is set up and works offline. Pick a model in Studio → Models whenever you like.', 'ok', 7000);
        else toast('Setup paused (network or storage). It continues automatically next time the app opens.', 'warn', 7000);
      });
      await runSetup();
    } catch (e) { console.warn('Automatic setup did not finish; it continues on the next launch', e); }
  }, 4000);
}

window.addEventListener('unhandledrejection', (e) => console.warn('Unhandled rejection:', e.reason));
boot().catch(showFatal);
export { env };
