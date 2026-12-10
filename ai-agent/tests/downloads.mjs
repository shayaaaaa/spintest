// Downloads: big files in pieces over several connections, progress that survives the app being killed, the
// single-connection fallback for servers without Range, migrating a download started by an older version, and
// cancel. Needs network access to huggingface.co.
import { createHash } from 'node:crypto';
import { setupPersistent, openApp, DUO, stopServer, assert } from './lib.mjs';
import { testBytes } from './serve.mjs';

const { ctx, base, close } = await setupPersistent({ port: 8095, size: DUO.unfolded });
let failed = 0;
async function test(name, fn) {
  const t0 = Date.now();
  try { await fn(); console.log('ok  ', name, `(${((Date.now() - t0) / 1000).toFixed(1)}s)`); }
  catch (e) { failed++; console.log('FAIL', name, '\n     ', e.message); }
}

// Every page records the requests the downloader makes: when, which URL, which byte range.
await ctx.addInitScript(() => {
  const orig = window.fetch;
  window.__dl = [];
  window.fetch = function (url, opts) {
    const u = String(url?.url || url);
    if (/\.gguf|__test\/bytes/.test(u)) window.__dl.push({ t: performance.now(), u, range: opts?.headers?.Range || null });
    return orig.apply(this, arguments);
  };
});

const REPO = 'unsloth/Qwen3-0.6B-GGUF';
const FILE = 'Qwen3-0.6B-Q4_K_M.gguf', SIZE = 396705472, SHA = 'ac2d97712095a558e31573f62f466a3f9d93990898b0ec79d7c974c1780d524a';
const FILE2 = 'Qwen3-0.6B-Q4_0.gguf', SIZE2 = 382156480, SHA2 = '33bcc57074ec7b6eada5a90651ee546ec0c2b271002c22baf9f1b2dd1e8f75cb';
const DIR = '/models/llm/Qwen3-0.6B-Q4_K_M';
const PIECE = 64e6;
const pieceStart = (range) => Number(/bytes=(\d+)-/.exec(range)?.[1]);

// Reads a file and the manifest straight from OPFS, on a page of the app's origin that doesn't start the app.
async function onDisk(dir, file) {
  const p = await ctx.newPage();
  await p.goto(base + 'manifest.webmanifest');
  const r = await p.evaluate(async ({ dir, file }) => {
    let d = await (await navigator.storage.getDirectory()).getDirectoryHandle('Hub');
    for (const s of dir.split('/').filter(Boolean)) d = await d.getDirectoryHandle(s);
    const man = JSON.parse(await (await (await d.getFileHandle('manifest.json')).getFile()).text());
    const size = (await (await d.getFileHandle(file)).getFile()).size;
    return { man, size };
  }, { dir, file });
  await p.close();
  return r;
}

const sha256 = (page, path) => page.evaluate(async (path) => {
  const vfs = await import('./src/core/vfs.js');
  const f = await vfs.getFile(path);
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', await f.arrayBuffer()))].map(b => b.toString(16).padStart(2, '0')).join('');
}, path);

// About what a phone gets over Wi-Fi, so a download can be stopped half way (unthrottled it takes seconds here).
async function throttle(page) {
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 20, downloadThroughput: 25e6, uploadThroughput: -1 });
}
let { page } = await openApp(null, base, { ctx });
page.setDefaultTimeout(600000);
await throttle(page);

await test('a big file downloads in 64 MB pieces over 4 connections at once', async () => {
  const r = await page.evaluate(async ({ REPO, FILE }) => {
    const reg = await import('./src/models/registry.js');
    const dl = await import('./src/models/downloader.js');
    const { GGUF_CATALOG } = await import('./src/models/catalog.js');
    const id = await reg.installGGUF(GGUF_CATALOG.find(x => x.repo === REPO && x.file === FILE));
    // Until at least two pieces are in and the manifest has been saved with them.
    while (true) {
      await new Promise(r => setTimeout(r, 300));
      const j = dl.downloads.get().jobs.find(x => x.id === id);
      if (j.status !== 'downloading') return { status: j.status, error: j.error };
      const f = j.job.files[0];
      if ((f.pieces?.split('1').length - 1) >= 2 && j.loaded > 200e6) break;
    }
    await new Promise(r => setTimeout(r, 3500));
    const j = dl.downloads.get().jobs.find(x => x.id === id);
    return { status: j.status, loaded: j.loaded, total: j.total, pieces: j.job.files[0].pieces, reqs: window.__dl };
  }, { REPO, FILE });
  console.log('       loaded', r.loaded, 'of', r.total, 'pieces', r.pieces, 'first requests', JSON.stringify(r.reqs?.slice(0, 5).map(q => [Math.round(q.t), q.range])));
  assert(r.status === 'downloading', 'still downloading: ' + r.error);
  assert(r.pieces.length === Math.ceil(SIZE / PIECE), 'one entry per 64 MB piece');
  const first = r.reqs.slice(0, 4);
  assert(first.length === 4 && first.every((q, i) => q.range === `bytes=${i * PIECE}-${(i + 1) * PIECE - 1}`), 'the first four requests are the first four pieces: ' + first.map(q => q.range));
  assert(first[3].t - first[0].t < 1500, 'and they start together');
  page.__pieces = r.pieces;
});

let disk;
await test('the app being killed keeps the finished pieces, and the download continues on its own at the next launch', async () => {
  const cdp = await ctx.newCDPSession(page);
  cdp.send('Page.crash').catch(() => {});
  await new Promise(r => setTimeout(r, 1500));
  await page.close().catch(() => {});
  disk = await onDisk(DIR, FILE);
  const f = disk.man.files[0];
  console.log('       on disk after the kill:', disk.man.status, f.pieces, 'file', disk.size);
  assert(disk.man.status === 'downloading', 'manifest still says downloading');
  assert(disk.size === SIZE, 'the file has its full length from the start');
  assert((f.pieces.match(/1/g) || []).length >= 2, 'finished pieces are recorded');
  ({ page } = await openApp(null, base, { ctx }));
  page.setDefaultTimeout(600000);
  await throttle(page);
  const r = await page.evaluate(async () => {
    const dl = await import('./src/models/downloader.js');
    let j;
    for (let i = 0; i < 100 && !(j = dl.downloads.get().jobs[0]); i++) await new Promise(r => setTimeout(r, 100));
    if (!j) return { none: true };
    const atStart = { status: j.status, loaded: j.loaded };
    let toast = '';
    for (let i = 0; i < 40 && !/Continuing the download/.test(toast); i++) { toast = [...document.querySelectorAll('.toast')].map(t => t.textContent).join(' | '); await new Promise(r => setTimeout(r, 100)); }
    while (!['done', 'error', 'paused'].includes(dl.downloads.get().jobs[0].status)) await new Promise(r => setTimeout(r, 300));
    const end = dl.downloads.get().jobs[0];
    const reg = await import('./src/models/registry.js');
    const local = await reg.refreshModels();
    return { atStart, status: end.status, error: end.error, reqs: window.__dl, ready: local.find(m => m.ref === 'local:llm/Qwen3-0.6B-Q4_K_M')?.status, toast };
  });
  assert(!r.none, 'the interrupted download was found at launch');
  const have = [...f.pieces].reduce((a, c, i) => a + (c === '1' ? Math.min(PIECE, SIZE - i * PIECE) : 0), 0);
  console.log('       at launch', JSON.stringify(r.atStart), 'requests', JSON.stringify(r.reqs.map(q => q.range)), 'toast', r.toast);
  assert(['queued', 'downloading', 'done'].includes(r.atStart.status), 'it continued without a tap: ' + r.atStart.status);
  assert(r.atStart.loaded >= have, `progress kept (${r.atStart.loaded} of the ${have} on disk)`);
  assert(r.status === 'done', 'finished: ' + r.error);
  const missing = [...f.pieces].map((c, i) => (c === '0' ? i : -1)).filter(i => i >= 0);
  const starts = r.reqs.map(q => pieceStart(q.range));
  const fetched = starts.map(s => Math.floor(s / PIECE));
  assert(fetched.every(i => missing.includes(i)), `only missing pieces were fetched (${fetched} vs missing ${missing})`);
  assert(missing.every(i => fetched.includes(i)), 'every missing piece was fetched');
  assert(Object.keys(f.partial || {}).length > 0, 'how far the unfinished pieces got was saved');
  assert(starts.every(s => s === (f.partial?.[Math.floor(s / PIECE)] ?? Math.floor(s / PIECE) * PIECE)), 'unfinished pieces continue where they stopped: ' + starts);
  assert(r.ready === 'ready', 'the model is ready');
  assert(/Continuing the download of Qwen3 0\.6B/.test(r.toast), 'a notice says so: ' + r.toast);
  const h = await sha256(page, `${DIR}/${FILE}`);
  assert(h === SHA, 'SHA-256 matches Hugging Face: ' + h);
});

await test('a download started by an older version (one connection) keeps its whole pieces', async () => {
  const dir = '/models/llm/Migrate-Test';
  const r = await page.evaluate(async ({ dir, REPO, FILE2, SIZE2 }) => {
    const vfs = await import('./src/core/vfs.js');
    const dl = await import('./src/models/downloader.js');
    const { fileUrl } = await import('./src/models/hf.js');
    const url = fileUrl(REPO, FILE2);
    // What the old downloader left: the first 150 MB of the file, a manifest without a piece map.
    const head = await (await fetch(url, { headers: { Range: 'bytes=0-149999999' } })).arrayBuffer();
    await vfs.write(`${dir}/${FILE2}`, head);
    await vfs.writeJSON(`${dir}/manifest.json`, { id: 'Migrate-Test', name: 'Migrate test', kind: 'llm', engine: 'gguf', gguf: { files: [FILE2], mmproj: null }, status: 'partial', files: [{ path: FILE2, size: SIZE2, url, done: false }], bytes: SIZE2 });
    window.__dl = [];
    await dl.restorePending();
    const j = dl.downloads.get().jobs.find(x => x.dir === dir);
    const before = { status: j.status, loaded: j.loaded };
    dl.resume(j.id);
    while (!['done', 'error'].includes(dl.downloads.get().jobs.find(x => x.dir === dir).status)) await new Promise(r => setTimeout(r, 300));
    const end = dl.downloads.get().jobs.find(x => x.dir === dir);
    return { before, status: end.status, error: end.error, reqs: window.__dl.map(q => q.range) };
  }, { dir, REPO, FILE2, SIZE2 });
  console.log('       before', JSON.stringify(r.before), 'requests', JSON.stringify(r.reqs));
  assert(r.before.status === 'paused' && r.before.loaded === 150e6, 'a paused download shows what is on disk');
  assert(r.status === 'done', 'finished: ' + r.error);
  const starts = r.reqs.map(pieceStart);
  assert(starts.every(s => s >= 150e6), 'nothing it had was fetched again: ' + starts);
  assert(starts.includes(150e6), 'the third piece continues at 150 MB');
  const h = await sha256(page, `${dir}/${FILE2}`);
  assert(h === SHA2, 'SHA-256 matches Hugging Face: ' + h);
  await page.evaluate(async (dir) => (await import('./src/core/vfs.js')).rm(dir), dir);
});

await test('a server that ignores Range gets the whole file on one connection', async () => {
  const N = 151e6;
  const want = createHash('sha256').update(testBytes(0, N)).digest('hex');
  const r = await page.evaluate(async (N) => {
    const dl = await import('./src/models/downloader.js');
    const vfs = await import('./src/core/vfs.js');
    window.__dl = [];
    const id = dl.enqueue({ name: 'no range', dir: '/tmp-tests/norange', manifest: { id: 'norange', name: 'no range' }, files: [{ url: `${location.origin}/__test/bytes/${N}`, path: 'big.bin', size: N }] });
    while (!['done', 'error'].includes(dl.downloads.get().jobs.find(x => x.id === id).status)) await new Promise(r => setTimeout(r, 300));
    const j = dl.downloads.get().jobs.find(x => x.id === id);
    const man = await vfs.readJSON('/tmp-tests/norange/manifest.json');
    return { status: j.status, error: j.error, size: (await vfs.stat('/tmp-tests/norange/big.bin')).size, pieces: man.files[0].pieces, reqs: window.__dl.map(q => q.range) };
  }, N);
  console.log('       requests', JSON.stringify(r.reqs));
  assert(r.status === 'done', 'finished: ' + r.error);
  assert(r.reqs.length >= 2 && r.reqs.at(-1) === null, 'tried pieces, then asked for the whole file');
  assert(r.size === N && !r.pieces, 'whole file, no piece map');
  const h = await sha256(page, '/tmp-tests/norange/big.bin');
  assert(h === want, 'content intact');
  await page.evaluate(async () => (await import('./src/core/vfs.js')).rm('/tmp-tests'));
});

await test('cancel stops the download and removes its folder for good', async () => {
  const r = await page.evaluate(async ({ REPO, FILE2, SIZE2 }) => {
    const dl = await import('./src/models/downloader.js');
    const vfs = await import('./src/core/vfs.js');
    const { fileUrl } = await import('./src/models/hf.js');
    const dir = '/models/llm/Cancel-Test';
    const id = dl.enqueue({ name: 'cancel test', dir, manifest: { id: 'Cancel-Test', name: 'cancel test', kind: 'llm', engine: 'gguf', gguf: { files: [FILE2], mmproj: null } }, files: [{ url: fileUrl(REPO, FILE2), path: FILE2, size: SIZE2 }] });
    while ((dl.downloads.get().jobs.find(x => x.id === id).loaded || 0) < 20e6) await new Promise(r => setTimeout(r, 100));
    await dl.cancel(id);
    const gone = !(await vfs.stat(dir).catch(() => null));
    await new Promise(r => setTimeout(r, 4000));
    return { gone, stillGone: !(await vfs.stat(dir).catch(() => null)), jobs: dl.downloads.get().jobs.filter(x => x.dir === dir).length };
  }, { REPO, FILE2, SIZE2 });
  console.log('      ', JSON.stringify(r));
  assert(r.gone && r.stillGone, 'folder removed and not brought back');
  assert(r.jobs === 0, 'job removed');
});

await close();
stopServer();
process.exit(failed ? 1 : 0);
