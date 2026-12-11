// Studio → Memory: the memory test (memory-test.html) and its results on this device. Model ratings use them
// (platform.modelMemory). Each phone, tablet or computer measures itself: results stay in its browser.
import { html, useState } from '../../../vendor/preact.mjs';
import { useStore, createStore } from '../../core/store.js';
import { Icon } from '../icons.js';
import { toast, confirmDialog } from '../kit.js';
import { env, modelMemory } from '../../core/platform.js';
import { memTests, clearMemTests, describeDevice, fmtGB, runLine, ENDS, kindName, finishedText } from '../../core/mem-test.js';
import { unloadLocal } from '../../models/registry.js';
import { fmtBytes } from '../../core/util.js';

const thisDevice = (gpu) => ({ ua: navigator.userAgent, cores: navigator.hardwareConcurrency || 0, touch: navigator.maxTouchPoints > 1, gpu: gpu ? { vendor: gpu.vendor, arch: gpu.arch } : null });

// The test inside the app runs on this page (its progress lives here, so the panel can be left and come back to).
const appTest = createStore({ running: false, bytes: 0, stop: null });
const TITLES = { gpu: 'Test GPU memory?', cpu: 'Test CPU memory?', upload: 'Test GPU memory filled by uploads?', wasm: "Test the engine's kind of memory?" };

async function startAppTest(gpu) {
  const ios = env.get().ios;
  const ok = await confirmDialog({
    title: 'Test GPU memory inside the app?',
    message: `Fills GPU memory step by step right here, with everything the app has running, to see how much room the app leaves for a model. ${ios ? 'iOS will most likely close the app at its limit; it opens again with the result: that is expected.' : 'It stops at the device\'s or the browser\'s limit.'} A loaded model is unloaded first.`,
    ok: 'Start the test',
  });
  if (!ok || appTest.get().running) return;
  await unloadLocal().catch(() => {});
  const { runTest } = await import('../../probe/fills.js');
  const testOnly = (k) => (navigator.webdriver ? Number(localStorage.getItem(k)) || 0 : 0);
  const t = runTest('app', { device: { ...thisDevice(gpu), dm: navigator.deviceMemory || 0 }, maxBytes: testOnly('aia.memTestMaxMB') * 1048576, pauseMs: testOnly('aia.memTestPauseMs'), onHeld: (bytes) => appTest.set({ bytes }) });
  appTest.set({ running: true, bytes: 0, stop: t.stop });
  const run = await t.done;
  appTest.set({ running: false, stop: null });
  toast(run.end === 'closed' ? finishedText(run) : `Memory test inside the app: ${runLine(run)}.`, 'info', 8000);
}

async function startTest(kind) {
  const ios = env.get().ios;
  const ok = await confirmDialog({
    title: TITLES[kind],
    message: `The app makes way for a test page that fills memory step by step, for about half a minute, until ${ios ? 'iOS stops it. iOS does that by closing the page, which then opens again with the result: that is expected.' : 'the device or the browser stops it.'} Close other apps first. A loaded model is unloaded; downloads continue when you're back in the app.`,
    ok: 'Start the test',
  });
  if (!ok) return;
  await unloadLocal().catch(() => {});
  location.replace(`memory-test.html?run=${kind}`);
}

function resultsText(runs, mm, gpu) {
  const m = mm.measured;
  return [
    'Ai Agent memory test results',
    `Device: ${describeDevice(thisDevice(gpu))}`,
    `Browser: ${navigator.userAgent}`,
    m ? `Used for model ratings: ${m.exact ? 'about' : 'at least'} ${fmtGB(m.run.bytes)} (${kindName(m.run.kind)}, ${ENDS[m.run.end]})` : `Used for model ratings: a guess of ${mm.guess.toFixed(1)} GB (no test yet)`,
    `Ratings use now: ${mm.gb.toFixed(2)} GB`,
    gpu ? `WebGPU: ${[gpu.vendor, gpu.arch].filter(Boolean).join(' ') || 'yes'} · max buffer ${fmtBytes(gpu.maxBuffer)}` : 'WebGPU: not available',
    '', 'Runs (newest first):', ...runs.map(r => `- ${runLine(r)}${r.device?.ua && r.device.ua !== navigator.userAgent ? ` [${r.device.ua}]` : ''}`),
  ].join('\n');
}

export function MemoryPanel() {
  const gpu = useStore(env, s => s.webgpu);
  const at = useStore(appTest);
  const [, setTick] = useState(0);
  const { runs } = memTests();
  const mm = modelMemory();
  const m = mm.measured;
  const used = m?.run?.id;
  const copy = async () => {
    try { await navigator.clipboard.writeText(resultsText(runs, mm, gpu)); toast('Results copied. Paste them anywhere to compare devices.', 'ok', 5000); }
    catch { toast("Couldn't copy here", 'err'); }
  };
  const clear = async () => {
    if (!(await confirmDialog({ title: 'Clear the memory test results?', message: 'Model ratings go back to a guess for this device until you run the test again.', ok: 'Clear', danger: true }))) return;
    clearMemTests();
    setTick(t => t + 1);
  };
  return html`<div class="page">
    <div class="section-title"><${Icon} name="layers" size=${14} />Memory test</div>
    <div class="card">
      ${m ? html`<div style="font-size:17px;font-weight:650">This device lets a web page use ${m.exact ? 'about' : 'at least'} ${fmtGB(m.run.bytes)}</div>
        <div class="small dim" style="margin-top:4px">Measured ${new Date(m.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })} with the ${kindName(m.run.kind)}: ${ENDS[m.run.end]}. Model ratings in Studio → Models use ${mm.gb.toFixed(1)} GB.</div>`
      : html`<div style="font-size:17px;font-weight:650">Not measured on this device yet</div>
        <div class="small dim" style="margin-top:4px">Model ratings use a guess of ${mm.gb.toFixed(1)} GB until you run the test.</div>`}
    </div>
    <div class="row" style="gap:8px;margin:12px 0 6px;flex-wrap:wrap">
      <button class="btn primary" disabled=${gpu === false} onClick=${() => startTest('gpu')}><${Icon} name="zap" />Test GPU memory</button>
      <button class="btn" onClick=${() => startTest('cpu')}><${Icon} name="cpu" />Test CPU memory</button>
    </div>
    <div class="help">The test fills memory in 64 MB steps until the device or the browser stops it, then shows how far it got. ${env.get().ios ? "iOS doesn't warn a web page before its limit: it closes it, and the page opens again with the result. " : ''}It takes about half a minute. Free memory varies a little with what else is running (on an iPhone, Apple Intelligence loads its own model now and then), so run it twice: ratings use the smallest of the last three results. ${gpu === false ? "WebGPU isn't available here, so only the CPU test can run." : 'The GPU test measures what models use on the GPU, the usual case; the CPU test is for models that run without it.'}</div>

    <div class="section-title"><${Icon} name="search" size=${14} />More tests</div>
    ${at.running ? html`<div class="card">
        <div class="small dim">Testing GPU memory inside the app. Held so far:</div>
        <div style="font-size:24px;font-weight:700;margin:4px 0" class="mem-app-held">${fmtGB(at.bytes)}</div>
        <div class="progress indet"><div style="width:35%"></div></div>
        <div class="small dim" style="margin-top:8px">${env.get().ios ? 'If the app closes and opens again, the test reached the limit: the result shows then. ' : ''}Keep the app open until it finishes.</div>
        <div class="row" style="margin-top:10px"><button class="btn sm" onClick=${() => at.stop?.()}>Stop</button></div>
      </div>`
    : html`<div class="row" style="gap:8px;margin:4px 0 6px;flex-wrap:wrap">
        <button class="btn sm" disabled=${gpu === false} onClick=${() => startAppTest(gpu).then(() => setTick(t => t + 1))}><${Icon} name="layers" />Inside the app</button>
        <button class="btn sm" disabled=${gpu === false} onClick=${() => startTest('upload')}><${Icon} name="upload" />GPU uploads</button>
        <button class="btn sm" onClick=${() => startTest('wasm')}><${Icon} name="cpu" />Engine memory</button>
      </div>`}
    <div class="help">These find out where memory goes when a model loads. <b>Inside the app</b> runs the GPU test here, with everything the app has running: the difference from the GPU test is what the app itself holds. <b>GPU uploads</b> fills GPU memory the way the model engine does (uploads from its memory): the difference is what uploading costs. <b>Engine memory</b> fills the kind of memory the engine keeps its data in: compare it with the CPU test. Run the GPU test first, then each of these once, and tap Copy results.</div>

    <div class="section-title"><${Icon} name="phone" size=${14} />This device</div>
    <div class="card kv">
      <span>Device</span><span>${describeDevice(thisDevice(gpu))}</span>
      <span>GPU</span><span>${gpu ? `${[gpu.vendor, gpu.arch].filter(Boolean).join(' ') || 'WebGPU'} · largest buffer ${fmtBytes(gpu.maxBuffer)}` : gpu === false ? 'No WebGPU in this browser' : 'Checking…'}</span>
      <span>Memory</span><span>${navigator.deviceMemory ? `at least ${navigator.deviceMemory} GB (as the browser reports it)` : 'not reported by this browser'}</span>
    </div>

    <div class="section-title"><${Icon} name="history" size=${14} />Results${runs.length ? ` (${runs.length})` : ''}</div>
    ${runs.length ? html`<div class="card">${runs.map(r => html`<div class="small" style="padding:6px 0;border-bottom:1px solid var(--border)">
        ${r.id === used && html`<span class="tag ok" style="margin-right:6px">Used for ratings</span>`}${runLine(r)}</div>`)}</div>
      <div class="row" style="gap:8px;margin-top:10px;flex-wrap:wrap">
        <button class="btn sm" onClick=${copy}><${Icon} name="copy" />Copy results</button>
        <button class="btn sm danger" onClick=${clear}><${Icon} name="trash" />Clear results</button>
      </div>`
    : html`<div class="card small dim">No results yet.</div>`}
    <div class="help" style="margin-top:10px">Results stay on this device. To measure another phone, tablet or computer, open Ai Agent there and run the test; Copy results lets you compare them.</div>
  </div>`;
}
