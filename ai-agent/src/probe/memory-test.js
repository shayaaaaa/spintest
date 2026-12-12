// The memory test page (memory-test.html): fills GPU or CPU memory in 64 MB steps until the system closes the page,
// the browser refuses more, the device slows to a crawl, or a safety limit is reached. Each step is saved before the
// next one, so when iOS ends the page (its only way of enforcing the limit) the page that opens next can report how
// much was held. A page of its own, so the app's own memory (engines, Linux, Python) doesn't count against the test.
import { memTests, finishClosedTest, measuredMemory, describeDevice, fmtGB, ENDS, kindName } from '../core/mem-test.js';
import { runTest } from './fills.js';

const root = document.documentElement;
root.dataset.theme = matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
root.dataset.accent = 'iris';

const q = new URLSearchParams(location.search);
const autoRun = q.get('run');
// Tests only (automated browsers): a low safety limit and slower steps.
const testMB = navigator.webdriver ? Number(q.get('maxMB')) || Number(localStorage.getItem('aia.memTestMaxMB')) || 0 : 0;
const maxBytes = testMB > 0 ? testMB * 1048576 : 0;
const pauseMs = navigator.webdriver ? Number(q.get('pauseMs')) || 0 : 0;
// The page the system reopens after closing this one must not start another test.
if (location.search) history.replaceState(null, '', location.pathname + location.hash);

const body = document.getElementById('mt-body');
const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const system = ios ? 'iOS' : 'The system';

const device = { ua: navigator.userAgent, cores: navigator.hardwareConcurrency || 0, dm: navigator.deviceMemory || 0, touch: navigator.maxTouchPoints > 1 };
async function readGPU() {
  try {
    const a = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
    if (a) device.gpu = { vendor: a.info?.vendor || '', arch: a.info?.architecture || '', maxBuffer: a.limits.maxBufferSize };
  } catch {}
  return !!device.gpu;
}

const head = (sub) => `<div class="mt-head"><img src="icons/icon-192.png" alt="" width="40" height="40"><div><h1>Memory test</h1><div class="small dim">${esc(sub)}</div></div></div>`;

function backToApp() {
  try { sessionStorage.setItem('aia.studioTab', 'memory'); } catch {}
  location.replace('index.html#studio');
}

function usedLine() {
  const m = measuredMemory();
  if (!m) return '';
  return `<p class="small dim">Model ratings in the app now use ${m.exact ? 'about' : 'at least'} <b>${fmtGB(m.run.bytes)}</b>${memTests().runs.filter(r => r.end === 'closed' || r.end === 'refused' || r.end === 'lost').length > 1 ? ' (the smallest of your last results)' : ''}.</p>`;
}

// What the diagnostic tests compare with (see fills.js).
const COMPARE = {
  upload: 'Compare it with the GPU test: the difference is what uploading costs on top.',
  wasm: "Compare it with the CPU test: the difference is what the engine's kind of memory costs on top.",
};
function resultText(r) {
  const gb = `<b>${fmtGB(r.bytes || 0)}</b>`;
  switch (r.end) {
    case 'closed': return COMPARE[r.kind] ? `${system} closed the page when the ${kindName(r.kind)} held about ${gb}. ${COMPARE[r.kind]}`
      : `${system} closed the page when it held about ${gb}. That's how much memory a web page, and so a model, can use on this device.`;
    case 'refused': return `The browser refused to give more memory after ${gb}. That's how much a model can use in this browser.`;
    case 'lost': return `The browser reset the GPU after ${gb}, which is where its limit is.`;
    case 'limit': return `This device gave ${gb} without reaching its limit; the test stops there to stay safe. Models have at least that much.`;
    case 'slow': return `Stopped at ${gb}: the device slowed down a lot, which means it was running out of memory.`;
    case 'stopped': return `You stopped the test at ${gb}.`;
    case 'left': return `The test stopped at ${gb} when the page was left. Run it again and keep this page open until it finishes.`;
    case 'interrupted': return `The test was interrupted at ${gb} (the page was closed or left a while ago), so this isn't a limit.`;
    case 'unsupported': return esc(r.note || ENDS.unsupported);
    default: return `The test failed after ${gb}${r.note ? `: ${esc(r.note)}` : ''}.`;
  }
}

function showIntro(note = '') {
  const last = memTests().runs[0];
  body.innerHTML = `${head(describeDevice(device))}
    ${note}
    <div class="card">
      <p>Finds out how much memory this device lets a web page use, so the app knows which models fit. It fills memory in 64 MB steps until the device or the browser stops it. It takes about half a minute.</p>
      <p class="small dim">${ios ? 'iOS gives no warning at its limit: it closes the page, and Safari opens it again. That is the test working; the result shows here when the page is back. ' : ''}Close other apps first. Results vary a little with what else the device is doing, so run it twice.</p>
    </div>
    <div class="mt-btns">
      <button class="btn primary" id="t-gpu" ${navigator.gpu ? '' : 'disabled'}>Test GPU memory</button>
      <button class="btn" id="t-cpu">Test CPU memory</button>
    </div>
    <div class="help">${navigator.gpu ? 'The GPU test measures what models use when they run on the GPU, the usual case. The CPU test matters for models that run without it.' : 'WebGPU isn\'t available in this browser, so only the CPU test can run.'}</div>
    ${last ? `<div class="card small"><b>Last result</b><div class="dim" style="margin-top:4px">${resultText(last)}</div></div>` : ''}
    <div class="mt-btns"><button class="btn" id="back">Back to the app</button></div>`;
  document.getElementById('t-gpu').onclick = () => start('gpu');
  document.getElementById('t-cpu').onclick = () => start('cpu');
  document.getElementById('back').onclick = backToApp;
}

function showResult(r) {
  body.innerHTML = `${head(describeDevice(r.device || device))}
    <div class="card">
      <p class="mt-result">${resultText(r)}</p>
      ${usedLine()}
      <p class="small dim">${kindName(r.kind)[0].toUpperCase() + kindName(r.kind).slice(1)}, ${new Date(r.ended || r.started).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}, ${r.steps || 0} steps of 64 MB.</p>
    </div>
    <div class="mt-btns">
      <button class="btn primary" id="back">Back to the app</button>
      <button class="btn" id="again">Run again</button>
    </div>
    <div class="help">All results are in Studio → Memory, with a button to copy them (to compare devices).</div>`;
  document.getElementById('back').onclick = backToApp;
  document.getElementById('again').onclick = () => showIntro();
}

let running = false;
const LABEL = { gpu: 'GPU memory', cpu: 'CPU memory', upload: 'GPU memory filled by uploads', wasm: "the engine's kind of memory" };
async function start(kind) {
  if (running) return;
  running = true;
  if (kind !== 'cpu' && kind !== 'wasm') await readGPU();
  body.innerHTML = `${head(describeDevice(device))}
    <div class="card">
      <div class="small dim">Testing ${LABEL[kind]}. Held so far:</div>
      <div class="mt-big" id="held">0.00 GB</div>
      <div class="progress indet"><div style="width:35%"></div></div>
      <p class="small dim" style="margin-top:10px">${ios ? 'If the page reloads by itself, the test reached the limit: the result appears then. ' : ''}Keep this page open until it finishes.</p>
    </div>
    <div class="mt-btns"><button class="btn" id="stop">Stop</button></div>`;
  const held = document.getElementById('held');
  const t = runTest(kind, { device, maxBytes, pauseMs, onHeld: (b) => { held.textContent = fmtGB(b); } });
  document.getElementById('stop').onclick = t.stop;
  const run = await t.done;
  running = false;
  showResult(run);
}

// A test that the system ended shows its result; the app's buttons start one (?run=gpu|cpu|upload|wasm); otherwise
// the intro.
const closed = finishClosedTest();
if (closed) {
  readGPU().finally(() => showResult(closed));
} else if (['gpu', 'cpu', 'upload', 'wasm'].includes(autoRun)) {
  readGPU().then(() => sleep(800)).then(() => start(autoRun)); // a moment for the app page's memory to be released
} else {
  readGPU().finally(() => showIntro());
}
