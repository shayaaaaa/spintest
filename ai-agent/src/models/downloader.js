// Resumable downloads into the Hub (Range requests, retries, survives app restarts and backgrounding).
import * as vfs from '../core/vfs.js';
import { createStore } from '../core/store.js';
import { holdWakeLock } from '../core/net.js';
import { authHeaders } from './hf.js';
import { uid, sleep } from '../core/util.js';

export const downloads = createStore({ jobs: [] });
const controllers = new Map();

function patchJob(id, patch) {
  downloads.set(s => ({ jobs: s.jobs.map(j => j.id === id ? { ...j, ...(typeof patch === 'function' ? patch(j) : patch) } : j) }));
}

// job: {name, dir (Hub folder), manifest (object written to dir/manifest.json), files:[{url, path, size}], onDone?}
export function enqueue(job) {
  const existing = downloads.get().jobs.find(j => j.dir === job.dir && ['queued', 'downloading', 'paused', 'error'].includes(j.status));
  if (existing) { resume(existing.id); return existing.id; }
  const id = uid('dl');
  const total = job.files.reduce((a, f) => a + (f.size || 0), 0);
  downloads.set(s => ({ jobs: [...s.jobs, { id, name: job.name, dir: job.dir, total, loaded: 0, speed: 0, status: 'queued', error: null, job }] }));
  pump();
  return id;
}

let running = false;
async function pump() {
  if (running) return;
  running = true;
  try {
    while (true) {
      const next = downloads.get().jobs.find(j => j.status === 'queued');
      if (!next) break;
      await run(next.id);
    }
  } finally { running = false; }
}

async function writeManifest(job, status, extra = {}) {
  const man = { ...job.manifest, status, files: job.files.map(f => ({ path: f.path, size: f.size, url: f.url, done: !!f.done, ...(f.pieces ? { pieces: f.pieces } : {}), ...(f.partial && Object.keys(f.partial).length ? { partial: f.partial } : {}) })), bytes: job.files.reduce((a, f) => a + (f.size || 0), 0), ...extra };
  await vfs.writeJSON(`${job.dir}/manifest.json`, man);
}

async function run(id) {
  const j = downloads.get().jobs.find(x => x.id === id);
  if (!j) return;
  const job = j.job;
  const ctrl = new AbortController();
  controllers.set(id, ctrl);
  patchJob(id, { status: 'downloading', error: null });
  const release = await holdWakeLock();
  job.manifest.added ||= Date.now();
  await writeManifest(job, 'downloading');
  let loadedBase = 0;
  const t0 = performance.now();
  let lastT = t0, lastBytes = 0, speed = 0;
  try {
    // Figure out how much is already on disk (resume). A file downloaded in pieces has its full length from the
    // start, so its piece map, not its size, says what is there.
    for (const f of job.files) {
      if (f.pieces) { f.have = piecesBytes(f); f.done = !f.pieces.includes('0'); }
      else {
        const st = await vfs.stat(`${job.dir}/${f.path}`).catch(() => null);
        f.have = st?.size || 0;
        f.done = !!(f.size && f.have >= f.size);
      }
      loadedBase += Math.min(f.have, f.size || f.have);
    }
    patchJob(id, { loaded: loadedBase });
    const report = (delta) => {
      loadedBase += delta;
      const now = performance.now();
      if (now - lastT > 500) {
        const inst = (loadedBase - lastBytes) / ((now - lastT) / 1000);
        speed = speed ? speed * 0.7 + inst * 0.3 : inst;
        lastT = now; lastBytes = loadedBase;
        patchJob(id, { loaded: loadedBase, speed });
      }
    };
    lastBytes = loadedBase;
    // Small files three at a time (MLC shards). Big ones one after another, each in pieces over several connections:
    // Hugging Face serves one connection at roughly 70-80 MB/s, several at once about three times that.
    const pending = job.files.filter(f => !f.done);
    const small = pending.filter(f => (f.size || 0) < BIG), big = pending.filter(f => (f.size || 0) >= BIG);
    const worker = async (list) => { for (const f of list) await fetchFile(job, f, ctrl.signal, report); };
    const lanes = [[], [], []];
    small.forEach((f, i) => lanes[i % 3].push(f));
    await Promise.all(lanes.map(worker));
    for (const f of big) await fetchInPieces(job, f, ctrl.signal, report);
    await writeManifest(job, 'ready', { completed: Date.now() });
    patchJob(id, { status: 'done', loaded: job.files.reduce((a, f) => a + (f.size || 0), 0), speed: 0 });
    try { await job.onDone?.(); } catch (e) { console.error(e); }
  } catch (e) {
    if (ctrl.signal.aborted) { patchJob(id, { status: 'paused', speed: 0 }); await writeManifest(job, 'partial'); }
    else { console.error(e); patchJob(id, { status: 'error', error: String(e.message || e), speed: 0 }); await writeManifest(job, 'partial').catch(() => {}); }
  } finally { release(); controllers.delete(id); }
}

const BIG = 150e6;        // files from this size download in pieces
const PIECE = 64e6;       // piece size: what a download can lose when the app is closed mid-piece
const CONNECTIONS = 4;    // pieces downloading at once
const BATCH = 4 * 2 ** 20; // bytes collected from the network before each write
// Bytes on disk of a file downloaded in pieces: finished pieces, plus how far each unfinished one got.
const piecesBytes = (f) => [...f.pieces].reduce((a, c, i) => a + (c === '1' ? Math.min(PIECE, f.size - i * PIECE) : Math.max(0, (f.partial?.[i] ?? 0) - i * PIECE)), 0);

// One big file as PIECE-sized ranges over CONNECTIONS connections, written in place (vfs.openRandomWriter). The piece
// map ('1' = done) and how far each unfinished piece got (partial: {piece: position}) are saved in the manifest every
// few seconds, so a download that was paused, failed or had the app closed under it fetches only what is missing.
async function fetchInPieces(job, f, signal, report) {
  if (!f.size || !/^https?:/.test(f.url)) return fetchFile(job, f, signal, report);
  const path = `${job.dir}/${f.path}`;
  const n = Math.ceil(f.size / PIECE);
  let saving = Promise.resolve();
  const save = () => (saving = saving.then(() => writeManifest(job, 'downloading')).catch(() => {}));
  if (!f.pieces || f.pieces.length !== n) {
    // Started by an older version, one connection from the start: keep what it already has.
    const had = Math.min(f.size, (await vfs.stat(path).catch(() => null))?.size || 0);
    f.pieces = Array.from({ length: n }, (_, i) => (Math.min(f.size, (i + 1) * PIECE) <= had ? '1' : '0')).join('');
    const at = Math.floor(had / PIECE);
    f.partial = had > at * PIECE && f.pieces[at] === '0' ? { [at]: had } : {};
    report(piecesBytes(f) - had);
    await save(); // the piece map is on disk before the file is given its full length
  }
  f.partial ||= {};
  let w;
  try { w = await vfs.openRandomWriter(path, { size: f.size }); }
  catch (e) { throw /quota/i.test(`${e.name} ${e.message}`) ? new Error(`Not enough free space for ${f.path.split('/').pop()} (${(f.size / 1e9).toFixed(2)} GB). Free some space in iPhone Settings → General → iPhone Storage, then resume.`) : e; }
  const todo = [...f.pieces].map((c, i) => (c === '0' ? i : -1)).filter(i => i >= 0);
  const headers = f.url.includes('huggingface.co') ? authHeaders() : {};
  let failed = null;
  const piece = async (i) => {
    const end = Math.min(f.size, (i + 1) * PIECE);
    let pos = Math.max(i * PIECE, Math.min(end, f.partial[i] ?? 0));
    if (pos >= end) return;
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await fetch(f.url, { headers: { ...headers, Range: `bytes=${pos}-${end - 1}` }, signal });
        if (r.status !== 206) r.body?.cancel().catch(() => {});
        if (r.status !== 206) throw Object.assign(new Error(`${f.path}: HTTP ${r.status}`), { noRanges: r.status === 200, fatal: r.status === 200 || (r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429) });
        const reader = r.body.getReader();
        let buf = new Uint8Array(BATCH), fill = 0;
        const put = async () => {
          if (!fill) return;
          const out = fill === BATCH ? buf : buf.slice(0, fill);
          await w.write(pos, out);
          pos += fill; report(fill);
          f.partial[i] = pos;
          buf = new Uint8Array(BATCH); fill = 0;
        };
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          for (let off = 0; off < value.length && pos + fill < end;) {
            const take = Math.min(value.length - off, BATCH - fill, end - pos - fill);
            buf.set(value.subarray(off, off + take), fill); fill += take; off += take;
            if (fill === BATCH) await put();
          }
        }
        await put();
        if (pos !== end) throw new Error(`${f.path}: the connection ended early`);
        return;
      } catch (e) {
        if (signal.aborted || failed || e.fatal || attempt >= 5) throw e;
        await sleep(Math.min(15000, 1000 * 2 ** attempt));
        if (!navigator.onLine) await new Promise(res => addEventListener('online', res, { once: true }));
      }
    }
  };
  const lane = async () => {
    while (todo.length && !failed && !signal.aborted) {
      const i = todo.shift();
      try { await piece(i); f.pieces = f.pieces.slice(0, i) + '1' + f.pieces.slice(i + 1); delete f.partial[i]; }
      catch (e) { failed ||= e; }
    }
  };
  const tick = setInterval(save, 3000);
  try { await Promise.all(Array.from({ length: Math.min(CONNECTIONS, todo.length) }, lane)); }
  finally { clearInterval(tick); await w.close().catch(() => {}); await save(); }
  if (failed?.noRanges) {
    // The server sends whole files only: start this file over on one connection.
    report(-piecesBytes(f)); delete f.pieces; delete f.partial;
    await vfs.rm(path, { silent: true }).catch(() => {});
    await save();
    return fetchFile(job, f, signal, report);
  }
  if (failed) throw failed;
  if (signal.aborted) throw new DOMException('Download paused', 'AbortError');
  f.done = true;
}

async function fetchFile(job, f, signal, report) {
  const path = `${job.dir}/${f.path}`;
  for (let attempt = 0; ; attempt++) {
    const st = await vfs.stat(path).catch(() => null);
    let offset = st?.size || 0;
    if (f.size && offset >= f.size) { f.done = true; return; }
    try {
      const headers = { ...(f.url.includes('huggingface.co') ? authHeaders() : {}) };
      if (offset > 0) headers.Range = `bytes=${offset}-`;
      const r = await fetch(f.url, { headers, signal });
      if (r.status === 416) { f.done = true; return; }
      if (!r.ok && r.status !== 206) throw new Error(`${f.path}: HTTP ${r.status}`);
      if (offset > 0 && r.status === 200) { report(-offset); offset = 0; } // server ignored Range
      if (!f.size) f.size = Number(r.headers.get('content-length') || 0) + offset;
      const ws = await vfs.createWriteStream(path, { offset });
      const reader = r.body.getReader();
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          await ws.write(value);
          report(value.byteLength);
        }
        await ws.close();
      } catch (e) { await ws.close().catch(() => {}); throw e; }
      f.done = true;
      return;
    } catch (e) {
      if (signal.aborted) throw e;
      if (attempt >= 5) throw e;
      await sleep(Math.min(15000, 1000 * 2 ** attempt));
      if (!navigator.onLine) await new Promise(res => addEventListener('online', res, { once: true }));
    }
  }
}

export function pause(id) { controllers.get(id)?.abort(); }
export function resume(id) { patchJob(id, { status: 'queued', error: null }); pump(); }
export async function cancel(id, { deleteFiles = true } = {}) {
  const j = downloads.get().jobs.find(x => x.id === id);
  controllers.get(id)?.abort();
  // Let the download stop and close its files first: an open file can't be removed, and its last manifest write
  // would bring the folder back.
  for (const t = Date.now(); controllers.has(id) && Date.now() - t < 10000;) await sleep(50);
  downloads.set(s => ({ jobs: s.jobs.filter(x => x.id !== id) }));
  if (deleteFiles && j) await vfs.rm(j.dir).catch(() => {});
}
export function clearFinished() { downloads.set(s => ({ jobs: s.jobs.filter(j => j.status !== 'done') })); }

// Finds downloads that were interrupted and lists them. With resumeInterrupted (app launch), the ones the app was
// closed under (iOS closes web apps in the background) continue on their own; ones the user paused, or that
// failed, wait as paused. Returns the names of those that continue.
export async function restorePending({ resumeInterrupted = false } = {}) {
  const resumed = [];
  for (const kind of ['llm', 'vision', 'speech', 'tts', 'embeddings', 'adapters']) {
    for (const e of await vfs.list(`/models/${kind}`).catch(() => [])) {
      if (e.kind !== 'directory') continue;
      const man = await vfs.readJSON(`${e.path}/manifest.json`, null);
      if (!man || !['downloading', 'partial'].includes(man.status) || !man.files?.every(f => f.url)) continue;
      if (downloads.get().jobs.some(j => j.dir === e.path)) continue;
      const files = man.files.map(f => ({ url: f.url, path: f.path, size: f.size, ...(f.pieces ? { pieces: f.pieces, partial: f.partial || {} } : {}), ...(f.done ? { done: true } : {}) }));
      const { status, files: _f, ...manifest } = man;
      const total = files.reduce((a, f) => a + (f.size || 0), 0);
      let loaded = 0; // what is already on disk, so the paused download shows how far it got
      for (const f of files) loaded += f.done ? f.size || 0 : f.pieces ? piecesBytes(f) : Math.min(f.size || Infinity, (await vfs.stat(`${e.path}/${f.path}`).catch(() => null))?.size || 0);
      const go = resumeInterrupted && status === 'downloading';
      if (go) resumed.push(man.name || man.id);
      const onDone = async () => (await import('./registry.js')).refreshModels();
      downloads.set(s => ({ jobs: [...s.jobs, { id: uid('dl'), name: man.name || man.id, dir: e.path, total, loaded, speed: 0, status: go ? 'queued' : 'paused', job: { name: man.name, dir: e.path, manifest, files, onDone } }] }));
    }
  }
  if (resumed.length) pump();
  return resumed;
}

addEventListener('online', () => { for (const j of downloads.get().jobs) if (j.status === 'error') resume(j.id); });
