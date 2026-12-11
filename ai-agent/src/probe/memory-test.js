// The memory test page (memory-test.html): fills GPU or CPU memory in 64 MB steps until the system closes the page,
// the browser refuses more, the device slows to a crawl, or a safety limit is reached. Each step is saved before the
// next one, so when iOS ends the page (its only way of enforcing the limit) the page that opens next can report how
// much was held. A page of its own, so the app's own memory (engines, Linux, Python) doesn't count against the test.
import { memTests, saveMemTests, recordRun, finishClosedTest, measuredMemory, describeDevice, fmtGB, ENDS, STEP } from '../core/mem-test.js';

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

const MAX = { gpu: 32 * 2 ** 30, cpu: 16 * 2 ** 30 }; // safety limits for computers, which have no per-page limit
const SLOW_MS = 8000; // one 64 MB step taking this long: the device is swapping or compressing hard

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

function resultText(r) {
  const gb = `<b>${fmtGB(r.bytes || 0)}</b>`;
  switch (r.end) {
    case 'closed': return `${system} closed the page when it held about ${gb}. That's how much memory a web page, and so a model, can use on this device.`;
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
      <p class="small dim">${r.kind === 'gpu' ? 'GPU' : 'CPU'} test, ${new Date(r.ended || r.started).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}, ${r.steps || 0} steps of 64 MB.</p>
    </div>
    <div class="mt-btns">
      <button class="btn primary" id="back">Back to the app</button>
      <button class="btn" id="again">Run again</button>
    </div>
    <div class="help">All results are in Studio → Memory, with a button to copy them (to compare devices).</div>`;
  document.getElementById('back').onclick = backToApp;
  document.getElementById('again').onclick = () => showIntro();
}

let stopWith = null;
let cur = null;
const saveCur = () => { const s = memTests(); s.cur = cur; saveMemTests(s); };
// Leaving the page during a test: stop (the browser may suspend or close a hidden page, which isn't a limit).
const leaving = () => { if (cur && !stopWith) { stopWith = 'left'; cur.state = 'left'; saveCur(); } };
addEventListener('pagehide', leaving);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') leaving(); });

async function start(kind) {
  if (cur) return;
  if (kind === 'gpu') await readGPU();
  stopWith = null;
  cur = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), kind, started: Date.now(), last: Date.now(), bytes: 0, steps: 0, device, state: 'running' };
  saveCur();
  body.innerHTML = `${head(describeDevice(device))}
    <div class="card">
      <div class="small dim">Testing ${kind === 'gpu' ? 'GPU' : 'CPU'} memory. Held so far:</div>
      <div class="mt-big" id="held">0.00 GB</div>
      <div class="progress indet"><div style="width:35%"></div></div>
      <p class="small dim" style="margin-top:10px">${ios ? 'If the page reloads by itself, the test reached the limit: the result appears then. ' : ''}Keep this page open until it finishes.</p>
    </div>
    <div class="mt-btns"><button class="btn" id="stop">Stop</button></div>`;
  const held = document.getElementById('held');
  document.getElementById('stop').onclick = () => { stopWith = 'stopped'; };

  const step = async (bytes, ms) => {
    cur.bytes = bytes; cur.steps++; cur.last = Date.now();
    saveCur();
    held.textContent = fmtGB(bytes);
    await sleep(20 + pauseMs); // also gives the saved step time to reach storage before the next allocation
    if (stopWith) return { end: stopWith };
    if (bytes >= (maxBytes || MAX[kind])) return { end: 'limit' };
    if (ms > SLOW_MS) return { end: 'slow' };
    return null;
  };
  let res;
  try { res = kind === 'gpu' ? await fillGPU(step) : await fillCPU(step); }
  catch (e) { res = { end: 'error', note: String(e?.message || e).slice(0, 200) }; }
  const { state, ...run } = { ...cur, ...res, ended: Date.now() };
  cur = null;
  recordRun(run);
  showResult(run);
}

// GPU: storage buffers of 64 MB, each filled by a compute shader (different values everywhere, so nothing can be
// shared or compressed) and finished before the step is saved. WebKit charges these buffers to the page's process.
const FILL = `@group(0) @binding(0) var<storage, read_write> b: array<u32>;
@compute @workgroup_size(256) fn main(@builtin(workgroup_id) w: vec3u, @builtin(local_invocation_index) l: u32) {
  let i = (w.y * 256u + w.x) * 256u + l;
  if (i < arrayLength(&b)) { b[i] = (i ^ 0x9e3779b9u) * 2654435761u; }
}`;
async function fillGPU(step) {
  const a = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!a) return { end: 'unsupported', note: 'WebGPU is not available in this browser.' };
  const dev = await a.requestDevice();
  let lost = null;
  dev.lost.then(i => { lost = i; });
  const pipe = dev.createComputePipeline({ layout: 'auto', compute: { module: dev.createShaderModule({ code: FILL }), entryPoint: 'main' } });
  const bufs = [];
  try {
    for (let n = 1; ; n++) {
      const t0 = performance.now();
      dev.pushErrorScope('out-of-memory');
      dev.pushErrorScope('validation');
      const b = dev.createBuffer({ size: STEP, usage: GPUBufferUsage.STORAGE });
      bufs.push(b);
      const enc = dev.createCommandEncoder();
      const pass = enc.beginComputePass();
      pass.setPipeline(pipe);
      pass.setBindGroup(0, dev.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: b } }] }));
      pass.dispatchWorkgroups(256, 256); // 256 × 256 groups × 256 threads = every word of 64 MB
      pass.end();
      dev.queue.submit([enc.finish()]);
      const bad = await dev.popErrorScope(), oom = await dev.popErrorScope();
      if (oom) return { end: 'refused', bytes: (n - 1) * STEP, note: oom.message };
      if (bad) return { end: 'error', bytes: (n - 1) * STEP, note: bad.message };
      await dev.queue.onSubmittedWorkDone();
      if (lost) return { end: 'lost', bytes: (n - 1) * STEP, note: lost.message || lost.reason || '' };
      const r = await step(n * STEP, performance.now() - t0);
      if (r) return r;
    }
  } finally {
    for (const b of bufs) b.destroy();
    dev.destroy();
  }
}

// CPU: plain memory in 64 MB blocks, every 16 KB page different random data (the system compresses memory pages
// that repeat or are empty, which would let the test hold far more than a model could).
async function fillCPU(step) {
  const page = new Uint32Array(4096);
  const keep = [];
  try {
    for (let n = 1; ; n++) {
      const t0 = performance.now();
      let u32;
      try { u32 = new Uint32Array(STEP / 4); } catch (e) { return { end: 'refused', bytes: (n - 1) * STEP, note: e.message }; }
      crypto.getRandomValues(page);
      for (let off = 0; off < u32.length; off += page.length) { page[0] = off; u32.set(page, off); }
      keep.push(u32);
      const r = await step(n * STEP, performance.now() - t0);
      if (r) return r;
    }
  } finally { keep.length = 0; }
}

// A test that the system ended shows its result; the app's buttons start one (?run=gpu|cpu); otherwise the intro.
const closed = finishClosedTest();
if (closed) {
  readGPU().finally(() => showResult(closed));
} else if (autoRun === 'gpu' || autoRun === 'cpu') {
  readGPU().then(() => sleep(800)).then(() => start(autoRun)); // a moment for the app page's memory to be released
} else {
  readGPU().finally(() => showIntro());
}
