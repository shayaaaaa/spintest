// The memory test's ways of filling memory, 64 MB per step, and the runner that saves each step before the next one
// (when iOS ends the page at its limit, the page that opens next finishes the run from the last saved step).
// Used by the test page (memory-test.html) and, for the test inside the app, by Studio → Memory.
//   gpu     GPU storage buffers filled by a compute shader: what a page can hold on the GPU.
//   cpu     plain JavaScript memory.
//   upload  GPU buffers filled the way the model engine fills them: uploads (writeBuffer) of 32 MB from shared
//           WebAssembly memory, waiting for the GPU after each step. Compared with gpu: what uploads cost on top.
//   wasm    a shared WebAssembly memory with a 4 GB maximum, grown 64 MB at a time, like the engine's own memory.
//           Compared with cpu: whether that kind of memory costs more.
//   app     the gpu fill, run inside the app with everything the app has running. Compared with gpu: how much the
//           app itself holds, which models then can't use.
import { memTests, saveMemTests, recordRun, STEP } from '../core/mem-test.js';

export const KINDS = ['gpu', 'cpu', 'upload', 'wasm', 'app'];
// Safety limits for computers, which have no per-page limit (the engine's memory can't grow past 4 GB anyway).
const MAX = { gpu: 32 * 2 ** 30, cpu: 16 * 2 ** 30, upload: 32 * 2 ** 30, wasm: 4 * 2 ** 30, app: 32 * 2 ** 30 };
const SLOW_MS = 8000; // one 64 MB step taking this long: the device is swapping or compressing hard
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const msg = (e) => String(e?.message || e).slice(0, 200);

// Random 16 KB pages (the system compresses pages that repeat or are empty, which would let a test hold far more
// than a model could). getRandomValues can't write into shared memory, so pages are made here and copied.
function fillRandom(u32, salt) {
  const page = new Uint32Array(4096);
  crypto.getRandomValues(page);
  for (let off = 0; off < u32.length; off += page.length) { page[0] = off ^ salt; u32.set(page.subarray(0, Math.min(page.length, u32.length - off)), off); }
}

async function gpuDevice() {
  const a = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!a) return null;
  const dev = await a.requestDevice();
  dev.__lost = null;
  dev.lost.then(i => { dev.__lost = i; });
  return dev;
}
const NO_GPU = { end: 'unsupported', note: 'WebGPU is not available in this browser.' };

// GPU: storage buffers of 64 MB, each filled by a compute shader (different values everywhere, so nothing can be
// shared or compressed) and finished before the step is saved. WebKit charges these buffers to the page's process.
const FILL = `@group(0) @binding(0) var<storage, read_write> b: array<u32>;
@compute @workgroup_size(256) fn main(@builtin(workgroup_id) w: vec3u, @builtin(local_invocation_index) l: u32) {
  let i = (w.y * 256u + w.x) * 256u + l;
  if (i < arrayLength(&b)) { b[i] = (i ^ 0x9e3779b9u) * 2654435761u; }
}`;
async function fillGPU(step) {
  const dev = await gpuDevice();
  if (!dev) return NO_GPU;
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
      if (dev.__lost) return { end: 'lost', bytes: (n - 1) * STEP, note: dev.__lost.message || dev.__lost.reason || '' };
      const r = await step(n * STEP, performance.now() - t0);
      if (r) return r;
    }
  } finally {
    for (const b of bufs) b.destroy();
    dev.destroy();
  }
}

// GPU, filled the way llama.cpp's WebGPU backend fills its weights: writeBuffer from the engine's shared
// WebAssembly memory, in 32 MB uploads (as the app's Safari engine splits them), waiting for the GPU after each step.
async function fillUpload(step) {
  const dev = await gpuDevice();
  if (!dev) return NO_GPU;
  let src, note = '';
  try { src = new Uint32Array(new WebAssembly.Memory({ initial: STEP / 65536, maximum: STEP / 65536, shared: true }).buffer); }
  catch (e) { src = new Uint32Array(STEP / 4); note = `uploads from plain memory: shared memory unavailable (${msg(e)})`; }
  const bytes = new Uint8Array(src.buffer);
  const bufs = [];
  try {
    for (let n = 1; ; n++) {
      const t0 = performance.now();
      fillRandom(src, n); // new data every step, as every weight is different
      dev.pushErrorScope('out-of-memory');
      dev.pushErrorScope('validation');
      const b = dev.createBuffer({ size: STEP, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      bufs.push(b);
      dev.queue.writeBuffer(b, 0, bytes, 0, STEP / 2);
      dev.queue.writeBuffer(b, STEP / 2, bytes, STEP / 2, STEP / 2);
      const bad = await dev.popErrorScope(), oom = await dev.popErrorScope();
      if (oom) return { end: 'refused', bytes: (n - 1) * STEP, note: oom.message };
      if (bad) return { end: 'error', bytes: (n - 1) * STEP, note: bad.message };
      await dev.queue.onSubmittedWorkDone();
      if (dev.__lost) return { end: 'lost', bytes: (n - 1) * STEP, note: dev.__lost.message || dev.__lost.reason || '' };
      const r = await step(n * STEP, performance.now() - t0);
      if (r) return note ? { ...r, note: r.note || note } : r;
    }
  } finally {
    for (const b of bufs) b.destroy();
    dev.destroy();
  }
}

// CPU: plain memory in 64 MB blocks.
async function fillCPU(step) {
  const keep = [];
  try {
    for (let n = 1; ; n++) {
      const t0 = performance.now();
      let u32;
      try { u32 = new Uint32Array(STEP / 4); } catch (e) { return { end: 'refused', bytes: (n - 1) * STEP, note: e.message }; }
      fillRandom(u32, n);
      keep.push(u32);
      const r = await step(n * STEP, performance.now() - t0);
      if (r) return r;
    }
  } finally { keep.length = 0; }
}

// The engine's own kind of memory: shared WebAssembly memory with a 4 GB maximum (what Safari's engine reserves),
// grown 64 MB at a time and filled. Starting at 64 MB, as nothing else is in it.
async function fillWasm(step) {
  let mem;
  try { mem = new WebAssembly.Memory({ initial: STEP / 65536, maximum: 65536, shared: true }); }
  catch (e) { return { end: 'unsupported', note: `shared WebAssembly memory with a 4 GB maximum: ${msg(e)}` }; }
  for (let n = 1; ; n++) {
    const t0 = performance.now();
    if (n > 1) {
      try { mem.grow(STEP / 65536); } catch (e) { return { end: 'refused', bytes: (n - 1) * STEP, note: msg(e) }; }
    }
    fillRandom(new Uint32Array(mem.buffer, (n - 1) * STEP, STEP / 4), n);
    const r = await step(n * STEP, performance.now() - t0);
    if (r) return r;
  }
}

const FILLS = { gpu: fillGPU, cpu: fillCPU, upload: fillUpload, wasm: fillWasm, app: fillGPU };

// Runs one test. Each step is saved (memTests().cur) before the next allocation; leaving the page stops the run
// (a hidden page may be suspended or closed, which isn't a limit). Returns { done: Promise<run>, stop() }.
export function runTest(kind, { device = {}, onHeld = () => {}, maxBytes = 0, pauseMs = 0 } = {}) {
  const ctl = { stop: null };
  const cur = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), kind, started: Date.now(), last: Date.now(), bytes: 0, steps: 0, device, state: 'running' };
  const save = () => { const s = memTests(); s.cur = cur; saveMemTests(s); };
  const leaving = () => { if (!ctl.stop) { ctl.stop = 'left'; cur.state = 'left'; save(); } };
  const hidden = () => { if (document.visibilityState === 'hidden') leaving(); };
  addEventListener('pagehide', leaving);
  document.addEventListener('visibilitychange', hidden);
  save();
  const step = async (bytes, ms) => {
    cur.bytes = bytes; cur.steps++; cur.last = Date.now();
    save();
    onHeld(bytes);
    await sleep(20 + pauseMs); // also gives the saved step time to reach storage before the next allocation
    if (ctl.stop) return { end: ctl.stop };
    if (bytes >= (maxBytes || MAX[kind])) return { end: 'limit' };
    if (ms > SLOW_MS) return { end: 'slow' };
    return null;
  };
  const done = (async () => {
    let res;
    try { res = await FILLS[kind](step); }
    catch (e) { res = { end: 'error', note: msg(e) }; }
    finally { removeEventListener('pagehide', leaving); document.removeEventListener('visibilitychange', hidden); }
    const { state, ...run } = { ...cur, ...res, ended: Date.now() };
    return recordRun(run);
  })();
  return { done, stop: () => { if (!ctl.stop) ctl.stop = 'stopped'; } };
}
