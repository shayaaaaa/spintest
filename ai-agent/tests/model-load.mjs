// Loading local GGUF models: real progress, clear errors when llama.cpp fails (it doesn't throw by itself), the
// "the app was closed while loading" notice after an out-of-memory restart, and the warning before loading again.
import { setupPersistent, openApp, DUO, stopServer } from './lib.mjs';

const { ctx, base, close } = await setupPersistent({ port: 8082, size: DUO.folded });
const { page, logs } = await openApp(null, base, { size: DUO.folded, ctx });
page.setDefaultTimeout(900000);
let fails = 0;
const check = (name, ok, detail = '') => { if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  ' + String(detail).slice(0, 260).replace(/\n/g, '⏎') : ''}`); };

// 1. A real small model: progress moves through the file, then it answers.
const good = await page.evaluate(async () => {
  const reg = await import('./src/models/registry.js');
  const { downloads } = await import('./src/models/downloader.js');
  await reg.installGGUF({ repo: 'unsloth/Qwen3-0.6B-GGUF', file: 'Qwen3-0.6B-Q4_K_M.gguf', name: 'Qwen3 0.6B' });
  await new Promise((res, rej) => { const off = downloads.subscribe(s => { const j = s.jobs[0]; if (j?.status === 'done') { off(); res(); } if (j?.status === 'error') { off(); rej(new Error(j.error)); } }); });
  await reg.refreshModels();
  const m = reg.modelsStore.get().local.find(x => x.name === 'Qwen3 0.6B');
  m.gpu = false; // CPU path in this test browser
  const texts = [];
  let seenMarker = null, seenReserve = null; // what the app would report if iOS closed it right now
  const off = reg.modelsStore.subscribe(s => {
    const t = s.status?.text; if (t && texts.at(-1) !== t) texts.push(t);
    const mk = JSON.parse(localStorage.getItem('aia.loadingModel') || 'null');
    if (/Loading model into memory/.test(mk?.at || '')) seenMarker = mk;
    if (/^Reserving/.test(mk?.at || '')) seenReserve = mk.at;
  });
  await reg.getEngine(m.ref);
  off();
  const r = await reg.chat(m.ref, { messages: [{ role: 'user', content: 'Say hi' }], maxTokens: 8, temperature: 0, thinking: 'off' });
  await reg.unloadLocal();
  const pcts = texts.map(t => +(/(\d+)%/.exec(t)?.[1] ?? -1)).filter(x => x >= 0);
  return { pcts, state: reg.modelsStore.get().status?.state, reply: r.content.map(b => b.text || '').join(''), marker: localStorage.getItem('aia.loadingModel'), seenMarker, seenReserve, texts };
});
check('while loading, the app records how far it got (for the notice after a crash)', /^Loading model into memory… \d+% \(/.test(good.seenMarker?.at || '') && /^\S+ \S+ at /.test(good.seenMarker?.lastRead || '') && Array.isArray(good.seenMarker?.tail) && good.seenMarker.tail.length > 0, JSON.stringify(good.seenMarker)?.slice(0, 200));
check('…and what else the app held in memory then', /^nothing else \(no Linux VM, Python, small models or setup\)$/.test(good.seenMarker?.also || ''), good.seenMarker?.also);
check('loading shows real progress through the file', good.pcts.length >= 3 && good.pcts.at(-1) >= 90 && good.pcts.every((p, i) => i === 0 || p >= good.pcts[i - 1]), JSON.stringify(good.pcts));
const iRes = good.texts.findIndex(t => /^Reserving \d.* of memory for the model…/.test(t)), iLoad = good.texts.findIndex(t => /^Loading model into memory… \d+%/.test(t));
check('the step that reserves memory for the weights is shown before reading them', iRes > 0 && iLoad > iRes && /^Reserving/.test(good.seenReserve || ''), JSON.stringify(good.texts.slice(0, 8)));
check('small model loads and answers', good.reply.length > 0, good.reply);
check('no crash marker left after a normal load', good.marker === null);

// 1b. What loading a GGUF costs in memory (catalog.memNeedGB). The facts read from the file's header match the
// catalog's and llama.cpp's own KV cache size. On an iPhone (about 4 GB for a web app) the Qwen3.5 4B file that
// closed the app there is rated too big, the app points to a model that fits, and what the phone does moves the budget.
const mem = await page.evaluate(async () => {
  const reg = await import('./src/models/registry.js');
  const vfs = await import('./src/core/vfs.js');
  const cat = await import('./src/models/catalog.js');
  const plat = await import('./src/core/platform.js');
  const { ggufMemInfo } = await import('./src/models/local/gguf-info.js');
  const m = reg.modelsStore.get().local.find(x => x.name === 'Qwen3 0.6B'); m.gpu = false;
  const info = await ggufMemInfo(await vfs.getFile(`${m.dir}/${m.gguf.files[0]}`));
  const risk = await reg.loadRisk(m.ref);
  const saved = (await vfs.readJSON(`${m.dir}/manifest.json`, {})).gguf?.mem;
  const eng = await reg.getEngine(m.ref);
  const kvLine = eng.loadLog.find(l => /KV buffer size/.test(l)) || '';
  await reg.unloadLocal();
  const wasIos = plat.env.get().ios;
  localStorage.removeItem('aia.modelMemory'); plat.env.set({ ios: true });
  const usable = plat.modelMemoryGB();
  const xl = cat.memNeedGB(2.912, 8192, cat.catalogMem('unsloth/Qwen3.5-4B-GGUF', 'Qwen3.5-4B-UD-Q4_K_XL.gguf'), 'Qwen3.5-4B-UD-Q4_K_XL.gguf');
  const xlCopies = cat.memNeedGB(2.912, 8192, cat.catalogMem('unsloth/Qwen3.5-4B-GGUF', 'Qwen3.5-4B-UD-Q4_K_XL.gguf'), 'Qwen3.5-4B-UD-Q4_K_XL.gguf', { shareTable: false });
  const two = cat.GGUF_CATALOG.find(x => x.name === 'Qwen3.5 2B');
  const out = { info, saved, catalog: cat.GGUF_CATALOG.find(x => x.name === 'Qwen3 0.6B').mem, need: risk.needGB, kvMiB: +(/KV buffer size =\s*([\d.]+) MiB/.exec(kvLine)?.[1] || 0), usable, xl, xlCopies,
    xlFit: cat.fitRating(xl, usable).label, twoFit: cat.fitRating(cat.memNeedGB(two.sizeGB, two.context, two.mem, two.file), usable).label,
    start: cat.startHere(usable)?.name, suggest: cat.suggestSmaller(usable, 'Qwen3.5-4B-UD-Q4_K_XL') };
  plat.noteModelMemory(3.2, false); out.afterCrash = plat.modelMemoryGB();
  plat.noteModelMemory(1.0, false); out.afterTinyCrash = plat.modelMemoryGB();
  plat.noteModelMemory(4.3, true); out.afterLoad = plat.modelMemoryGB();
  localStorage.removeItem('aia.modelMemory'); plat.env.set({ ios: wasIos });
  return out;
});
check('a GGUF header gives the extra memory of its vocabulary table and its KV cache per token, as in the catalog', mem.info.tied && mem.info.embP === mem.catalog.embP && Math.abs(mem.info.extraGB - mem.catalog.extraGB) < 0.005 && mem.info.kv === mem.catalog.kv && JSON.stringify(mem.saved) === JSON.stringify(mem.info), JSON.stringify({ info: mem.info, catalog: mem.catalog, saved: mem.saved }));
check('…its KV cache estimate matches what llama.cpp reserves', mem.kvMiB > 0 && Math.abs(mem.info.kv * 8192 / 2 ** 20 - mem.kvMiB) / mem.kvMiB < 0.02, `${(mem.info.kv * 8192 / 2 ** 20).toFixed(0)} MiB estimated, ${mem.kvMiB} MiB in the log; need ${mem.need?.toFixed(2)} GB`);
check('on an iPhone the Qwen3.5 4B file that closed the app is still rated too big (3.7 GB for 3.4 GB; 4.7 GB with the table\'s copies it had then)', mem.usable === 3.4 && mem.xl > 3.45 && mem.xl < 3.8 && mem.xlCopies > 4.4 && mem.xlCopies < 4.85 && mem.xlFit === 'Probably too big', JSON.stringify({ usable: mem.usable, xl: mem.xl, xlCopies: mem.xlCopies, fit: mem.xlFit }));
check('…Qwen3.5 2B runs well or better there, starts the list, and is what the app suggests instead', /^Runs (great|well)$/.test(mem.twoFit) && mem.start === 'Qwen3.5 2B' && /^Qwen3\.5 2B \(1\.3 GB\)/.test(mem.suggest), JSON.stringify({ two: mem.twoFit, start: mem.start, suggest: mem.suggest }));
check('a crash lowers the budget (by a quarter at most), a model that loaded raises it', Math.abs(mem.afterCrash - 3.104) < 0.01 && Math.abs(mem.afterTinyCrash - 2.55) < 1e-9 && mem.afterLoad === 4.3, JSON.stringify({ afterCrash: mem.afterCrash, tiny: mem.afterTinyCrash, afterLoad: mem.afterLoad }));

// 2. A broken model file: llama.cpp fails, and the app must say so instead of showing "Ready".
const bad = await page.evaluate(async () => {
  const reg = await import('./src/models/registry.js');
  const vfs = await import('./src/core/vfs.js');
  const dir = '/models/llm/broken-model';
  const junk = new Uint8Array(4096); junk.set([0x47, 0x47, 0x55, 0x46, 3, 0, 0, 0]); for (let i = 8; i < junk.length; i++) junk[i] = (i * 37) & 255;
  await vfs.write(`${dir}/broken.gguf`, junk);
  await vfs.writeJSON(`${dir}/manifest.json`, { id: 'broken-model', name: 'Broken model', kind: 'llm', engine: 'gguf', gguf: { files: ['broken.gguf'] }, bytes: junk.length, gpu: false, status: 'ready' });
  await reg.refreshModels();
  const m = reg.modelsStore.get().local.find(x => x.id === 'broken-model');
  const states = [];
  const off = reg.modelsStore.subscribe(s => states.push(s.status?.state));
  let err = null;
  try { await reg.getEngine(m.ref); } catch (e) { err = String(e.message || e); }
  off();
  return { err, sawReady: states.includes('ready'), state: reg.modelsStore.get().status?.state, ref: m.ref };
});
check('a failed load is reported as a clear error', /incomplete or damaged/.test(bad.err || '') && bad.state === 'error', bad.err);
check('a failed load never shows "Ready"', !bad.sawReady);

// 3. iOS closed the app mid-load: on the next launch the app says why and marks the model.
await page.evaluate((ref) => localStorage.setItem('aia.loadingModel', JSON.stringify({ ref, name: 'Broken model', bytes: 6e9, t: Date.now(), at: 'Loading model into memory… 62% (3.45 GB of 5.56 GB)', tail: ['load_tensors: layers assigned to device WebGPU', 'last engine line'] })), bad.ref);
const toasts = [];
await page.exposeFunction('seenToast', (t) => toasts.push(t));
await page.reload();
await page.waitForSelector('.tabbar, .rail');
await page.evaluate(() => new MutationObserver(() => document.querySelectorAll('.toast').forEach(t => { if (!t.dataset.seen) { t.dataset.seen = 1; seenToast(t.textContent); } })).observe(document.body, { childList: true, subtree: true }));
await page.waitForTimeout(4000);
const crash = await page.evaluate(async (ref) => {
  const reg = await import('./src/models/registry.js');
  await reg.refreshModels();
  let auto = null;
  try { await reg.chat(ref, { messages: [{ role: 'user', content: 'hi' }], maxTokens: 4 }); } catch (e) { auto = e.message; }
  return { flagged: !!reg.manifestFor(ref)?.loadCrashed, risk: await reg.loadRisk(ref), marker: localStorage.getItem('aia.loadingModel'), report: await reg.loadReport(ref), auto, state: reg.modelsStore.get().status?.state };
}, bad.ref);
check('next launch explains the app was closed while loading', toasts.some(t => /closed while loading Broken model, at 62% of reading it into memory \(3\.45 GB of 5\.56 GB\)/.test(t)), JSON.stringify(toasts));
check('the model is marked and the marker cleared', crash.flagged && crash.risk?.crashed && crash.risk.crashes === 1 && crash.marker === null);
check('Copy details tells where it crashed, with the last engine lines', /Last crash: iOS closed the app at 62% of reading it into memory/.test(crash.report) && /last engine line/.test(crash.report), crash.report.split('\n').slice(-6).join(' | '));
check('chat or completion never loads a model that closed the app', /isn't loaded automatically/.test(crash.auto || '') && crash.state !== 'loading', crash.auto);

// 4. Loading it again asks first (Models → Load), and Cancel doesn't load.
await page.evaluate(async () => { const { showTab } = await import('./src/ui/layout.js'); showTab('studio'); });
await page.waitForTimeout(800);
const card = page.locator('.mcard').filter({ hasText: 'Broken model' });
const tag = await card.locator('.tag.err').textContent().catch(() => '');
await card.getByRole('button', { name: 'Load' }).click();
await page.waitForTimeout(600);
const dialog = await page.locator('.sheet').last().textContent().catch(() => '');
await page.getByRole('button', { name: 'Cancel' }).last().click();
await page.waitForTimeout(800);
const afterCancel = await page.evaluate(async () => (await import('./src/models/registry.js')).modelsStore.get().status?.state);
const copyBtn = await card.getByRole('button', { name: 'Copy details' }).count();
check('model card shows it closed the app last time', /closed the app last time/.test(tag), tag);
check('model card offers Copy details after a crash', copyBtn === 1, copyBtn);
check('Load asks before trying again and says where it stopped', /closed the app last time/.test(dialog) && /Try anyway/.test(dialog) && /close the app at 62% of reading it into memory/.test(dialog), dialog.slice(0, 220));
check('Cancel does not load', afterCancel !== 'loading', afterCancel);

// 5. "Load anyway" really loads (it used to act like Cancel). The broken file then fails with its clear error.
await card.getByRole('button', { name: 'Load' }).click();
await page.waitForTimeout(600);
await page.getByRole('button', { name: 'Load anyway' }).click();
let tried = null;
for (let i = 0; i < 60 && !tried; i++) {
  await page.waitForTimeout(500);
  tried = await page.evaluate(() => [...document.querySelectorAll('.toast')].map(t => t.textContent).find(t => /could not be loaded/.test(t)) || null);
}
check('"Load anyway" starts loading', !!tried, tried);

// 5b. A second crash (this one while splitting) is counted: the card and the warning say so.
const twice = await page.evaluate(async (ref) => {
  const reg = await import('./src/models/registry.js');
  const vfs = await import('./src/core/vfs.js');
  const dir = reg.manifestFor(ref).dir;
  await vfs.write(`${dir}/broken-00001-of-00003.gguf`, new Uint8Array(1000)); // a part written before the crash
  localStorage.setItem('aia.loadingModel', JSON.stringify({ ref, name: 'Broken model', bytes: 6e9, t: Date.now(), at: 'Preparing this model for this phone (one time, a few minutes)… 40%' }));
  const c = await reg.checkLoadCrash();
  return { c, risk: await reg.loadRisk(ref), files: (await vfs.list(dir)).map(f => f.name).sort() };
}, bad.ref);
await page.waitForTimeout(500);
const tag2 = await card.locator('.tag.err').textContent().catch(() => '');
await card.getByRole('button', { name: 'Load' }).click();
await page.waitForTimeout(600);
const dialog2 = await page.locator('.sheet').last().textContent().catch(() => '');
await page.getByRole('button', { name: 'Cancel' }).last().click();
check('a second crash is counted, with where it happened', twice.c?.count === 2 && twice.c.preparing && twice.risk?.crashes === 2 && /^at 40% of preparing it for this phone$/.test(twice.risk.crashWhere), JSON.stringify(twice));
check('parts left by a split that was cut off are removed', JSON.stringify(twice.files) === '["broken.gguf","manifest.json"]', JSON.stringify(twice.files));
check('card and warning say how many times it closed the app', /closed the app 2 times/.test(tag2) && /closed the app 2 times/.test(dialog2) && /very likely close it again/.test(dialog2), tag2 + ' | ' + dialog2.slice(0, 200));

// 5c. Closed while reserving memory for the weights: the file is too big for the phone, and the warning says so.
const reserve = await page.evaluate(async (ref) => {
  const reg = await import('./src/models/registry.js');
  localStorage.setItem('aia.loadingModel', JSON.stringify({ ref, name: 'Broken model', bytes: 6e9, t: Date.now(), at: 'Reserving 5.56 GB of memory for the model…' }));
  const c = await reg.checkLoadCrash();
  return { c, risk: await reg.loadRisk(ref) };
}, bad.ref);
await page.waitForTimeout(500);
await card.getByRole('button', { name: 'Load' }).click();
await page.waitForTimeout(600);
const dialog3 = await page.locator('.sheet').last().textContent().catch(() => '');
await page.getByRole('button', { name: 'Cancel' }).last().click();
check('a crash while reserving memory is recognised', reserve.c?.reserving && reserve.c.where === 'when it reserved 5.56 GB of memory for the model' && reserve.risk?.crashReserving && reserve.risk.crashes === 3, JSON.stringify(reserve.c));
check('…and the warning says the file is too big for this phone', /closed the app 3 times/.test(dialog3) && /when it reserved 5\.56 GB of memory/.test(dialog3) && /almost certainly/.test(dialog3), dialog3.slice(0, 240));

// 6. The other dialogs return what was picked: OK → true, typed text → the text.
const dlg = await page.evaluate(async () => {
  const kit = await import('./src/ui/kit.js');
  const click = (label, ms = 300) => setTimeout(() => [...document.querySelectorAll('.sheet button')].find(b => b.textContent.trim() === label)?.click(), ms);
  click('Yes'); const yes = await kit.confirmDialog({ title: 'Q', ok: 'Yes' });
  click('No'); const no = await kit.confirmDialog({ title: 'Q', cancel: 'No' });
  setTimeout(() => { const i = document.querySelector('.sheet input'); i.value = 'hello'; i.dispatchEvent(new Event('input', { bubbles: true })); }, 300);
  click('Save', 700); const typed = await kit.promptDialog({ title: 'Name', ok: 'Save' });
  return { yes, no, typed };
});
check('confirm and prompt dialogs return the choice', dlg.yes === true && dlg.no === false && dlg.typed === 'hello', JSON.stringify(dlg));

// 7. An engine that never starts or crashes while starting (what an iPhone did) must not hang at 0% forever.
// A fake Worker stands in for the engine's worker: 'hang' never answers, 'crash' fails like an out-of-memory error.
const engineCase = (mode, limit = 2500) => page.evaluate(async ({ mode, limit }) => {
  const RealWorker = window.__RealWorker ||= Worker;
  let made = 0;
  window.Worker = class extends EventTarget {
    constructor(url, opts) {
      if (mode === 'hang-once' && made++ > 0) return new RealWorker(url, opts);
      super();
      if (mode === 'crash') setTimeout(() => this.onerror?.(new ErrorEvent('error', { message: 'RangeError: Out of memory', filename: 'blob:engine', lineno: 1 })), 50);
    }
    postMessage() {} terminate() {}
  };
  globalThis.__aiaEngineStartLimit = limit;
  localStorage.removeItem('aia.wllama.hints');
  const reg = await import('./src/models/registry.js');
  const m = reg.modelsStore.get().local.find(x => x.name === 'Qwen3 0.6B');
  m.gpu = false;
  const texts = [];
  const off = reg.modelsStore.subscribe(s => { const t = s.status?.text; if (t && texts.at(-1) !== t) texts.push(t); });
  const t0 = performance.now();
  let err = null;
  try { await reg.getEngine(m.ref); } catch (e) { err = e.message; }
  off();
  const ms = Math.round(performance.now() - t0);
  const st = reg.modelsStore.get().status;
  const hints = localStorage.getItem('aia.wllama.hints');
  window.Worker = RealWorker; delete globalThis.__aiaEngineStartLimit;
  if (!err) await reg.unloadLocal();
  return { err, ms, texts, log: st.log?.length || 0, state: st.state, hints };
}, { mode, limit });
const hang = await engineCase('hang');
check('an engine that never starts is stopped with a message', /engine stopped while starting \(no response\)/.test(hang.err || '') && hang.state === 'error', hang.err);
check('…after retrying with a simpler setup', hang.texts.some(t => /simpler setup/.test(t)) && hang.ms < 15000, `${hang.ms} ms`);
check('…and shows how long it has been waiting', hang.texts.some(t => /Starting the model engine… \d+ s/.test(t)), JSON.stringify(hang.texts.slice(0, 4)));
const crash2 = await engineCase('crash', 60000);
check('an engine crash fails at once with the real error', /Out of memory/.test(crash2.err || '') && crash2.ms < 10000, `${crash2.ms} ms: ${crash2.err}`);
const once = await engineCase('hang-once');
check('if only the multi-threaded engine fails, one thread works and is remembered', !once.err && /singleThread/.test(once.hints || ''), once.err || once.hints);
await page.evaluate(() => localStorage.removeItem('aia.wllama.hints'));

// 7b. The iPhone's Safari: JSPI yes, Memory64 no (but it accepts a Memory({address:'i64'}) object). The engine must
// pick its compat build instead of the 64-bit one Safari can't compile.
const iphone = await page.evaluate(async () => {
  const validate = WebAssembly.validate;
  WebAssembly.validate = (b) => (b && b.length === 13 && b[11] === 4) ? false : validate(b);
  const reg = await import('./src/models/registry.js');
  const m = reg.modelsStore.get().local.find(x => x.name === 'Qwen3 0.6B'); m.gpu = true;
  // The biggest single read of the model file (its vocabulary table alone is about 130 MB).
  const slice = Blob.prototype.slice; let maxRead = 0;
  Blob.prototype.slice = function (a, b, c) { if (this.size > 1e8 && b - a > maxRead) maxRead = b - a; return slice.call(this, a, b, c); };
  let out = {};
  try {
    const eng = await reg.getEngine(m.ref);
    const r = await reg.chat(m.ref, { messages: [{ role: 'user', content: 'Say hi' }], maxTokens: 8, temperature: 0, thinking: 'off' });
    out = { compat: eng.loadLog.some(l => /compat\/wllama\.wasm/.test(l)), reply: r.content.map(b => b.text || '').join(''), maxRead, seqs: eng.loadLog.find(l => /n_seq_max/.test(l)) };
  } catch (e) { out = { err: e.message }; }
  Blob.prototype.slice = slice;
  await reg.unloadLocal();
  WebAssembly.validate = validate;
  return out;
});
check('Safari without Memory64 gets the compat engine and it answers', iphone.compat && iphone.reply?.length > 0, JSON.stringify(iphone));
check('…reading the model in pieces of at most 16 MB, with one conversation slot', iphone.maxRead > 0 && iphone.maxRead <= 16777216 && /n_seq_max\s+=\s+1\b/.test(iphone.seqs || ''), JSON.stringify(iphone));

// 7c. If the 64-bit engine still fails to compile ("Memory64 is not enabled"), switch builds at once and remember it.
const mem64 = await page.evaluate(async () => {
  const RealWorker = window.__RealWorker ||= Worker;
  let made = 0;
  window.Worker = class extends EventTarget {
    constructor(url, opts) {
      if (made++ > 0) return new RealWorker(url, opts);
      super();
      setTimeout(() => this.onmessage?.({ data: { verb: 'console.log', args: ["Aborted(CompileError: WebAssembly.Module doesn't parse at byte 4853: Memory64 is not enabled)"] } }), 50);
    }
    postMessage() {} terminate() {}
  };
  localStorage.removeItem('aia.wllama.hints');
  const reg = await import('./src/models/registry.js');
  const m = reg.modelsStore.get().local.find(x => x.name === 'Qwen3 0.6B'); m.gpu = false;
  const t0 = performance.now();
  let out = {};
  try { const eng = await reg.getEngine(m.ref); out = { ok: true, compat: eng.loadLog.some(l => /compat\/wllama\.wasm/.test(l)) }; }
  catch (e) { out = { err: e.message }; }
  out.ms = Math.round(performance.now() - t0);
  out.hints = localStorage.getItem('aia.wllama.hints');
  await reg.unloadLocal();
  window.Worker = RealWorker; delete globalThis.__wllamaNoMemory64; localStorage.removeItem('aia.wllama.hints');
  return out;
});
check('a Memory64 compile error switches to the compat engine at once', mem64.ok && mem64.compat && mem64.ms < 20000 && /noMemory64/.test(mem64.hints || ''), JSON.stringify(mem64));

// 8. "Copy details" on the failed model writes a report with the browser's capabilities and the engine log.
await page.evaluate(async () => {
  const reg = await import('./src/models/registry.js');
  window.Worker = class extends EventTarget { postMessage() {} terminate() {} constructor() { super(); setTimeout(() => this.onerror?.(new ErrorEvent('error', { message: 'RangeError: Out of memory' })), 50); } };
  const m = reg.modelsStore.get().local.find(x => x.name === 'Qwen3 0.6B'); m.gpu = false;
  await reg.getEngine(m.ref).catch(() => {});
  window.Worker = window.__RealWorker;
});
const qcard = page.locator('.mcard').filter({ hasText: 'Qwen3 0.6B' });
await qcard.getByRole('button', { name: 'Copy details' }).click();
let report = '';
for (let i = 0; i < 20 && !report; i++) {
  await page.waitForTimeout(300);
  report = await page.evaluate(async () => { try { return await (await (await import('./src/core/vfs.js')).getFile('/logs/model-load.txt')).text(); } catch { return ''; } });
}
check('Copy details saves a report with capabilities and the engine log', /Shared memory with a 4096 MB maximum/.test(report) && /Memory64: true/.test(report) && /WebGPU:/.test(report) && /Engine log:/.test(report) && /Out of memory/.test(report), report.slice(0, 200));

// 9. Cancel stops a load that is taking too long, without an error message.
await page.evaluate(() => { window.Worker = class extends EventTarget { postMessage() {} terminate() {} }; globalThis.__aiaEngineStartLimit = 600000; });
await qcard.getByRole('button', { name: 'Load' }).click();
await page.getByRole('button', { name: 'Cancel' }).first().waitFor({ timeout: 10000 });
await page.waitForTimeout(1500);
await qcard.getByRole('button', { name: 'Cancel' }).click();
await page.waitForTimeout(2000);
const cancelled = await page.evaluate(async () => {
  window.Worker = window.__RealWorker; delete globalThis.__aiaEngineStartLimit;
  const st = (await import('./src/models/registry.js')).modelsStore.get().status;
  return { state: st.state, text: st.text, cancelled: st.cancelled, toasts: [...document.querySelectorAll('.toast')].map(t => t.textContent) };
});
check('Cancel stops loading quietly', cancelled.cancelled && /Loading stopped/.test(cancelled.text) && !cancelled.toasts.some(t => /stopped/.test(t)), JSON.stringify(cancelled));

// 10. The memory patch for Safari's engine build still applies to the bundled file.
const patched = await page.evaluate(async () => {
  const { patchCompat } = await import('./src/models/local/wllama.js');
  const code = await (await fetch('./vendor/wllama/compat/wllama.js')).text();
  const p = patchCompat(code);
  return { mem: p.includes('for(const mx of [65536,32768,16384])'), read: p.includes('Number(offset)>>>0,Number(req_size)>>>0,Number(out_ptr)>>>0') };
});
check('Safari engine retries with a smaller memory reservation', patched.mem);
check('Safari engine reads file positions and memory addresses past 2 GB as unsigned', patched.read);

// 9b. The Safari engine logs the GPU memory it reserves and fills (what an iPhone runs out of on a big model).
const gpuTrace = await page.evaluate(async () => {
  const { GPU_TRACE, patchCompat } = await import('./src/models/local/wllama.js');
  const lines = [], orig = console.log;
  console.log = (...a) => { lines.push(a.join(' ')); };
  try {
    (0, eval)(GPU_TRACE);
    (0, eval)(GPU_TRACE); // a second copy (pthread workers load the same code) must not double count
    const dev = await (await navigator.gpu.requestAdapter()).requestDevice();
    const small = dev.createBuffer({ size: 1024, usage: GPUBufferUsage.COPY_DST });
    const big = dev.createBuffer({ size: 64 * 1048576, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    const big2 = dev.createBuffer({ size: 96 * 1048576, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    const data = new Uint8Array(32 * 1048576);
    for (let i = 0; i < 5; i++) dev.queue.writeBuffer(i < 2 ? big : big2, 0, data);
    await dev.queue.onSubmittedWorkDone();
    small.destroy(); big.destroy(); big2.destroy(); dev.destroy();
    await new Promise(r => setTimeout(r, 200)); // the device's lost promise
  } finally { console.log = orig; }
  // Inside a worker laid out like wllama's (engine code inside wModuleInit, msg posts to the page).
  const code = `const msg = (data, transfer) => postMessage(data, transfer);
function wModuleInit() { ${patchCompat('var Module = {};')}; return Module; }
wModuleInit();
(async () => { const dev = await (await navigator.gpu.requestAdapter()).requestDevice(); dev.createBuffer({ size: 32 * 1048576, usage: GPUBufferUsage.STORAGE }); postMessage({ done: 1 }); })();`;
  const worker = new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
  const fromWorker = await new Promise((res) => { const got = []; worker.onmessage = (e) => { if (e.data.done) res(got); else got.push(e.data); }; setTimeout(() => res(got), 15000); });
  worker.terminate();
  return { lines, prefixed: patchCompat('x').startsWith(GPU_TRACE), fromWorker };
});
check('the Safari engine says whether it got a GPU', JSON.stringify(gpuTrace.lines.slice(0, 2)) === JSON.stringify(['[aia] GPU adapter found', '[aia] GPU device ready']), JSON.stringify(gpuTrace.lines));
check('…logs the GPU memory it reserves and uploads', gpuTrace.prefixed && JSON.stringify(gpuTrace.lines.slice(2, 5)) === JSON.stringify(['[aia] GPU buffer 67 MB, 67 MB so far', '[aia] GPU buffer 101 MB, 168 MB so far', '[aia] GPU upload 134 MB of 168 MB']), JSON.stringify(gpuTrace.lines));
check('…and a GPU that goes away', gpuTrace.lines.length === 6 && /^\[aia\] GPU device lost: destroyed/.test(gpuTrace.lines[5]), JSON.stringify(gpuTrace.lines));
check('…and in the engine worker those lines reach the app the way the engine log does', JSON.stringify(gpuTrace.fromWorker) === JSON.stringify(['[aia] GPU adapter found', '[aia] GPU device ready', '[aia] GPU buffer 34 MB, 34 MB so far'].map(t => ({ verb: 'console.log', args: [t] }))), JSON.stringify(gpuTrace.fromWorker));

// 9c. Safari's engine uploads to the GPU in pieces of at most 32 MB (exactly the same bytes arrive), and reads the
// file in 16 MB pieces, waiting for the GPU to take earlier uploads before reading on.
const helpers = await page.evaluate(async () => {
  const { LOAD_HELPERS } = await import('./src/models/local/wllama.js');
  const MB = 1048576, out = {};
  const proto = GPUQueue.prototype, before = proto.writeBuffer;
  let calls = [];
  proto.writeBuffer = function (b, o, d, dOff, size) { calls.push(size); return before.apply(this, arguments); };
  const reads = [];
  const fakeRead = async (path, offset, size, ptr) => { reads.push([path, offset, size, ptr]); return Math.max(0, Math.min(size, 1000 * MB - offset)); }; // a 1000 MB file
  const read = new Function('_wllama_js_file_read', 'toSizeT', LOAD_HELPERS + 'return __aiaRead;')(fakeRead, (n) => n);
  try {
    const dev = await (await navigator.gpu.requestAdapter()).requestDevice();
    const check = async (data, dOff, size, bpe) => {
      calls = [];
      const buf = dev.createBuffer({ size: size * bpe + 8, usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
      dev.queue.writeBuffer(buf, 4, data, dOff, size);
      const back = dev.createBuffer({ size: size * bpe + 8, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const enc = dev.createCommandEncoder(); enc.copyBufferToBuffer(buf, 0, back, 0, size * bpe + 8); dev.queue.submit([enc.finish()]);
      await back.mapAsync(GPUMapMode.READ);
      const got = new Uint8Array(back.getMappedRange()), want = new Uint8Array(data.buffer, data.byteOffset + dOff * bpe, size * bpe);
      let same = got[0] === 0 && got[size * bpe + 4] === 0;
      for (let i = 0; same && i < want.length; i++) if (got[i + 4] !== want[i]) same = false;
      back.unmap(); buf.destroy(); back.destroy();
      return { same, calls: [...calls] };
    };
    const u8 = new Uint8Array(84 * MB); for (let i = 0; i < u8.length; i++) u8[i] = (i * 7 + (i >> 12)) & 255;
    out.bytes = await check(u8, 3, 80 * MB, 1);
    const u32 = new Uint32Array(21 * MB); for (let i = 0; i < u32.length; i++) u32[i] = i * 2654435761;
    out.words = await check(u32, 1, 20 * MB, 4);
    out.small = await check(u8, 0, 4 * MB, 1);
    // Reads: in 16 MB pieces, each into the right place, and a short read (end of file) ends it.
    out.r1 = await read('m.gguf', 100, 40 * MB, 5000);
    out.reads1 = reads.splice(0).map(r => r.slice(1));
    // More than 64 MB of uploads waiting: the next read waits for the GPU first.
    let waited = 0;
    globalThis.__aiaUpQueue = { onSubmittedWorkDone: async () => { waited++; } };
    globalThis.__aiaUpPending = 70 * MB;
    out.r2 = await read('m.gguf', 0, 1 * MB, 0);
    out.waited = waited; out.pendingAfter = globalThis.__aiaUpPending;
    out.r3 = await read('m.gguf', 990 * MB, 30 * MB, 0);
    out.reads3 = reads.splice(0).slice(1).map(r => r.slice(1));
    dev.destroy();
  } finally { proto.writeBuffer = before; delete proto.__aiaSplit; delete globalThis.__aiaUpQueue; delete globalThis.__aiaUpPending; }
  return out;
});
{
  const MB = 1048576, h = helpers;
  check('Safari\'s engine uploads big data to the GPU in 32 MB pieces, the same bytes arriving', h.bytes?.same && JSON.stringify(h.bytes.calls) === JSON.stringify([32 * MB, 32 * MB, 16 * MB]) && h.words?.same && JSON.stringify(h.words.calls) === JSON.stringify([8 * MB, 8 * MB, 4 * MB]) && h.small?.same && JSON.stringify(h.small.calls) === JSON.stringify([4 * MB]), JSON.stringify(h).slice(0, 400));
  check('…reads the model file in 16 MB pieces', h.r1 === 40 * MB && JSON.stringify(h.reads1) === JSON.stringify([[100, 16 * MB, 5000], [100 + 16 * MB, 16 * MB, 5000 + 16 * MB], [100 + 32 * MB, 8 * MB, 5000 + 32 * MB]]), JSON.stringify(h.reads1));
  check('…waits for the GPU to take earlier uploads before reading on', h.waited === 1 && h.pendingAfter === 0 && h.r2 === MB, JSON.stringify(h));
  check('…and stops at the end of the file', h.r3 === 10 * MB && h.reads3.length === 1, JSON.stringify(h));
}

// 9d. Safari's engine frees each piece of the file once wllama has copied it, reports how far its own memory has
// grown, and can tell llama.cpp a lower GPU tensor limit (so the output layer and its vocabulary table stay in CPU
// memory, one copy instead of three).
const share = await page.evaluate(async () => {
  const { LOAD_HELPERS, patchCompat } = await import('./src/models/local/wllama.js');
  const cat = await import('./src/models/catalog.js');
  const out = {};
  new Function('_wllama_js_file_read', 'toSizeT', LOAD_HELPERS + 'return __aiaRead;')(async () => 0, (n) => n);
  // A read's buffer, as wllama's worker receives it (fs.read_res), is released after the message's task.
  const ab = new ArrayBuffer(1 << 20), other = new ArrayBuffer(1 << 20);
  dispatchEvent(new MessageEvent('message', { data: { verb: 'fs.read_res', args: [ab] } }));
  dispatchEvent(new MessageEvent('message', { data: { verb: 'something.else', args: [other] } }));
  out.sameTask = ab.byteLength;
  await new Promise(r => setTimeout(r, 30));
  out.after = ab.byteLength; out.other = other.byteLength;
  // The engine's memory growth, in 64 MB steps.
  const said = [], mem = new WebAssembly.Memory({ initial: 2048, maximum: 8192, shared: true });
  const grew = new Function('wasmMemory', 'msg', LOAD_HELPERS + 'return __aiaGrew;')(mem, (m) => said.push(m.args[0]));
  grew(); mem.grow(512); grew(); mem.grow(1024); grew();
  out.grew = said;
  // The GPU tensor limit.
  const real = (await navigator.gpu.requestAdapter()).limits;
  out.realMax = real.maxStorageBufferBindingSize; out.realBuf = real.maxBufferSize;
  globalThis.__aiaBindCap = 200e6;
  const lines = [], orig = console.log; console.log = (...a) => lines.push(a.join(' '));
  try {
    const a = await navigator.gpu.requestAdapter();
    out.capped = a.limits.maxStorageBufferBindingSize; out.cappedBuf = a.limits.maxBufferSize;
    const d = await a.requestDevice({ requiredLimits: { maxStorageBufferBindingSize: a.limits.maxStorageBufferBindingSize } });
    out.device = !!d; d.destroy();
  } finally { console.log = orig; delete globalThis.__aiaBindCap; }
  out.capLine = lines.find(l => /tensor limit/.test(l)) || '';
  out.uncapped = (await navigator.gpu.requestAdapter()).limits.maxStorageBufferBindingSize;
  out.prefix = patchCompat('x', { bindCap: 123.7 }).startsWith('globalThis.__aiaBindCap=123;\n');
  out.noPrefix = !patchCompat('x').includes('__aiaBindCap=');
  out.grow = patchCompat(await (await fetch('./vendor/wllama/compat/wllama.js')).text()).includes('updateMemoryViews();__aiaGrew();return 1');
  // Which models get it: the limit sits just under the output layer, and well above every other tensor.
  const q35 = cat.GGUF_CATALOG.find(m => m.name === 'Qwen3.5 2B');
  out.cap2b = cat.tableCap(1.34, { tied: true, outB: 417177600, otherB: 10321920 });
  out.capSmall = cat.tableCap(0.48, { tied: true, outB: 127e6, otherB: 6e6 });
  out.capBigLayer = cat.tableCap(3, { tied: true, outB: 400e6, otherB: 250e6 });
  out.capCatalog = cat.tableCap(q35.sizeGB, q35.mem, q35.file);
  out.need = [cat.memNeedGB(1.34, 8192, { ...q35.mem, outB: 417177600, otherB: 10321920 }, 'x-Q4_K_M.gguf', { shareTable: false }), cat.memNeedGB(1.34, 8192, { ...q35.mem, outB: 417177600, otherB: 10321920 }, 'x-Q4_K_M.gguf', { shareTable: true })];
  return out;
});
check('Safari\'s engine frees each piece of the file once wllama has copied it', share.sameTask === 1 << 20 && share.after === 0 && share.other === 1 << 20, JSON.stringify(share));
check('…logs how far its own memory has grown, in 64 MB steps', JSON.stringify(share.grew) === JSON.stringify(['[aia] engine memory 134 MB', '[aia] engine memory 235 MB']) && share.grow, JSON.stringify(share.grew));
check('…can give llama.cpp a lower GPU tensor limit (and only that limit), which the GPU accepts', share.capped === 200e6 && share.cappedBuf === share.realBuf && share.device && share.uncapped === share.realMax && share.prefix && share.noPrefix, JSON.stringify(share));
check('…and says so in the log', /^\[aia\] GPU tensor limit 200 MB \(of \d+\): the vocabulary table stays in CPU memory/.test(share.capLine), share.capLine);
check('the limit sits just under the output layer, only for big tables and never over the layers\' own tensors', share.cap2b === 416129024 && share.capSmall === 0 && share.capBigLayer === 0 && share.capCatalog > 4e8 && share.capCatalog < 4.2e8, JSON.stringify(share));
check('…and the iPhone estimate drops the table\'s two extra copies', share.need[0] - share.need[1] > 0.8 && share.need[0] - share.need[1] < 0.83, JSON.stringify(share.need));

// 9e. End to end, on the WebGPU path of Safari's engine: with the lower limit, llama.cpp keeps the output layer in CPU
// memory and the GPU holds the layers only. (This browser's software GPU has no f16 shaders; the engine is told it
// has, and the shaders are turned to f32: the results are wrong, but where the tensors go is real.)
const FAKE_F16 = `(()=>{if(typeof GPUAdapter=="undefined")return;
const fd=Object.getOwnPropertyDescriptor(GPUAdapter.prototype,"features");Object.defineProperty(GPUAdapter.prototype,"features",{configurable:true,get(){const s=new Set(fd.get.call(this));s.add("shader-f16");return s}});
const rd=GPUAdapter.prototype.requestDevice;GPUAdapter.prototype.requestDevice=function(d){if(d&&d.requiredFeatures)d={...d,requiredFeatures:[...d.requiredFeatures].filter(f=>f!=="shader-f16")};return rd.call(this,d)};
const cs=GPUDevice.prototype.createShaderModule;GPUDevice.prototype.createShaderModule=function(d){return cs.call(this,{...d,code:String(d.code).replace(/enable f16;/g,"").replace(/\\bf16\\b/g,"f32")})};
})();\n`;
const placed = await page.evaluate(async (FAKE) => {
  const val = WebAssembly.validate; WebAssembly.validate = (b) => (b && b.length === 13 && b[11] === 4) ? false : val(b);
  globalThis.__aiaCompatPrelude = FAKE; globalThis.__aiaShareTableMin = 1e8;
  const reg = await import('./src/models/registry.js');
  const m = reg.modelsStore.get().local.find(x => x.name === 'Qwen3 0.6B');
  const out = {};
  const MiB = (log, re) => { const l = log.find(x => re.test(x)); return l ? +/= +([\d.]+) MiB/.exec(l)[1] : null; };
  try {
    for (const shareOn of [false, true]) {
      globalThis.__aiaShareTable = shareOn;
      reg.allowLoadAfterCrash(m.ref); m.gpu = true;
      try { await reg.unloadLocal(); } catch {}
      let log;
      try { log = (await reg.getEngine(m.ref)).loadLog; } catch (e) { log = e.log || []; }
      const gpuPart = log.slice(0, Math.max(0, log.findIndex(l => /^--- attempt: CPU/.test(l))) || undefined);
      out[shareOn ? 'on' : 'off'] = { gpu: MiB(gpuPart, /WebGPU model buffer size/), cpu: MiB(gpuPart, /CPU model buffer size/), attempt: gpuPart.find(l => /^--- attempt: GPU/.test(l)) || '', limit: gpuPart.some(l => /\[aia\] GPU tensor limit/.test(l)), mem: gpuPart.filter(l => /engine memory/.test(l)).length };
      // It answers that way (the words are wrong here), and a long wait for the GPU shows in the answer's status.
      if (shareOn) {
        const status = [];
        try { const r = await reg.chat(m.ref, { messages: [{ role: 'user', content: 'Hi' }], maxTokens: 1, temperature: 0, thinking: 'off', onEvent: (e) => { if (e.type === 'status') status.push(e.text); } }); out.answer = { ok: r.stopReason === 'max_tokens' || r.stopReason === 'end_turn', status }; }
        catch (e) { out.answer = { err: e.message, status }; }
      }
      try { await reg.unloadLocal(); } catch {}
    }
    await reg.refreshModels();
    out.manifest = reg.manifestFor(m.ref)?.gguf?.mem || null;
  } finally {
    WebAssembly.validate = val; delete globalThis.__aiaCompatPrelude; delete globalThis.__aiaShareTable; delete globalThis.__aiaShareTableMin;
    m.gpu = false; localStorage.removeItem('aia.wllama.hints');
  }
  return out;
}, FAKE_F16);
{
  const { off, on } = placed;
  check('without the limit the GPU holds the vocabulary table too', off?.gpu > 300 && off.cpu > 100 && !off.limit && !/output layer in CPU/.test(off.attempt), JSON.stringify(placed));
  check('with it the GPU holds the layers only, and the CPU the one table', on?.limit && /output layer in CPU memory \(GPU tensor limit/.test(on.attempt) && Math.abs(on.cpu - off.cpu) < 1 && Math.abs((off.gpu - on.gpu) - off.cpu) < 2, JSON.stringify(placed));
  check('…it answers that way, and the answer\'s status says while the GPU works', placed.answer?.ok && /^GPU working on it… \d+ s$/.test(placed.answer.status[0] || '') && placed.answer.status.at(-1) === '', JSON.stringify(placed.answer));
  check('…the engine reports its memory, and the model\'s tensor sizes are kept in its manifest', on?.mem >= 1 && placed.manifest?.outB > 1e8 && placed.manifest?.otherB > 0, JSON.stringify(placed.manifest));
}

// 9f. An answer that stops the engine. Here the GPU fails the first new program of the answer (once the model has
// loaded, this test gives the GPU invalid code for each new matrix multiply: "Error while parsing WGSL"), and llama.cpp answers
// a GPU error by stopping the engine; wllama then answers everything with "wllama has crashed". The Chat tab says
// why, with llama.cpp's own words and "Copy details"; "Try again" loads the model again, on the CPU (the GPU failed
// it), and gets an answer. (Loading on the GPU also needs more than llama.cpp's 30 s for one wait on this software
// GPU: "GPU work took".) Then the same GPU error while loading: the load goes on on the CPU.
const BREAK_GPU = `(()=>{if(typeof GPUDevice=="undefined")return;let on=!!globalThis.__aiaBreakNow;addEventListener("message",e=>{if(e.data&&e.data.__aiaBreak)on=true});
const cp=GPUDevice.prototype.createComputePipeline;GPUDevice.prototype.createComputePipeline=function(d){if(on&&d&&/^mul_mat/.test(d.label||""))d={...d,compute:{...d.compute,module:this.createShaderModule({code:"not wgsl"})}};return cp.call(this,d)}})();\n`;
const dead = await page.evaluate(async (FAKE) => {
  const val = WebAssembly.validate; WebAssembly.validate = (b) => (b && b.length === 13 && b[11] === 4) ? false : val(b);
  globalThis.__aiaCompatPrelude = FAKE;
  const reg = await import('./src/models/registry.js');
  const { newSession } = await import('./src/agent/manager.js');
  const { showTab } = await import('./src/ui/layout.js');
  const { settings, setSetting } = await import('./src/core/settings.js');
  const vfs = await import('./src/core/vfs.js');
  const m = reg.modelsStore.get().local.find(x => x.name === 'Qwen3 0.6B');
  const out = {}, maxTokens = settings.get().agent?.maxTokens, thinking = settings.get().agent?.thinking;
  const gpuOn = () => { for (const x of reg.modelsStore.get().local) if (x.ref === m.ref) x.gpu = true; };
  const sub = reg.modelsStore.subscribe(gpuOn);
  try {
    setSetting('agent.maxTokens', 8); setSetting('agent.thinking', 'off');
    reg.allowLoadAfterCrash(m.ref); gpuOn();
    try { await reg.unloadLocal(); } catch {}
    const eng = await reg.getEngine(m.ref);
    out.onGpu = eng.onGpu; out.waits = eng.loadLog.filter(l => /\[aia\] GPU work took/.test(l)).length;
    eng.w.proxy.worker.postMessage({ __aiaBreak: 1 });
    showTab('chat');
    const s = newSession('chat', { model: m.ref });
    await s.send('Say hi');
    out.error = s.s.error; out.errorRef = s.s.errorRef;
    const st = reg.modelsStore.get();
    out.loaded = st.loaded; out.status = st.status?.state;
    await new Promise(r => setTimeout(r, 300));
    const box = document.querySelector('.chat .err-box');
    out.buttons = box ? [...box.querySelectorAll('button')].map(b => b.textContent.trim()) : [];
    await vfs.rm('/logs/model-load.txt', { silent: true }).catch(() => {});
    box?.querySelector('button:last-child')?.click();
    // (The report asks the browser for a GPU, which can take seconds right after a GPU error.)
    for (let i = 0; i < 150 && !(await vfs.exists('/logs/model-load.txt')); i++) await new Promise(r => setTimeout(r, 100));
    out.report = (await vfs.readText('/logs/model-load.txt').catch(() => '')).split('\n').filter(l => /^Result:|stopped while answering/.test(l));
    out.flag = reg.manifestFor(m.ref)?.gpuFailed || (await vfs.readJSON(m.dir + '/manifest.json', {})).gpuFailed || null;
    [...(document.querySelector('.chat .err-box')?.querySelectorAll('button') || [])].find(b => /Try again/.test(b.textContent))?.click();
    for (let i = 0; i < 1200 && (s.s.status !== 'idle' || !s.s.messages.some(x => x.role === 'assistant')) && !s.s.error; i++) await new Promise(r => setTimeout(r, 250));
    out.error2 = s.s.error;
    out.second = s.s.messages.filter(x => x.role === 'assistant').length;
    const eng2 = await reg.getEngine(m.ref);
    out.cpuLine = eng2.loadLog.some(l => /the GPU stopped llama\.cpp while this model answered/.test(l));
    out.onGpu2 = eng2.onGpu;
    // The same GPU error while loading (llama.cpp runs the model once at the end of a load).
    await reg.unloadLocal();
    const man = await vfs.readJSON(m.dir + '/manifest.json', {}); delete man.gpuFailed; await vfs.writeJSON(m.dir + '/manifest.json', man);
    await reg.refreshModels(); gpuOn();
    globalThis.__aiaCompatPrelude = 'globalThis.__aiaBreakNow=1;' + FAKE;
    try { const eng3 = await reg.getEngine(m.ref); out.load3 = { cpu: eng3.cpuFallback === true && eng3.onGpu === false, attempts: eng3.loadLog.filter(l => /^--- /.test(l)) }; }
    catch (e) { out.load3 = { err: e.message, attempts: (e.log || []).filter(l => /^--- /.test(l)) }; }
  } finally {
    sub();
    setSetting('agent.maxTokens', maxTokens); setSetting('agent.thinking', thinking);
    try { await reg.unloadLocal(); } catch {}
    const man = await vfs.readJSON(m.dir + '/manifest.json', {}); delete man.gpuFailed; await vfs.writeJSON(m.dir + '/manifest.json', man);
    await vfs.rm('/logs/model-load.txt', { silent: true }).catch(() => {});
    WebAssembly.validate = val; delete globalThis.__aiaCompatPrelude; localStorage.removeItem('aia.wllama.hints');
    await reg.refreshModels();
  }
  return out;
}, FAKE_F16 + BREAK_GPU);
check('on this software GPU, loading needs more than llama.cpp\'s 30 s for one wait, and gets it', dead.onGpu && dead.waits >= 1, JSON.stringify(dead));
check('an answer that stops the engine says why, in llama.cpp\'s words', /the phone's GPU reported an error \(Device error! .*WGSL.*\) while answering/.test(dead.error || '') && /on the CPU this time/.test(dead.error) && !/has crashed/.test(dead.error), dead.error);
check('…with "Try again" and "Copy details", and the report says it too', dead.errorRef && dead.buttons.join('|') === 'Try again|Copy details' && dead.report.some(l => /^Result: .*GPU reported an error/.test(l)) && dead.report.some(l => /stopped while answering: .*Device error/.test(l)), JSON.stringify({ b: dead.buttons, r: dead.report }));
check('…the dead engine is let go, and the model is marked to run on the CPU', !dead.loaded && dead.status === 'error' && /Device error/.test(dead.flag?.why || ''), JSON.stringify({ loaded: dead.loaded, status: dead.status, flag: dead.flag }));
check('"Try again" loads it again on the CPU and gets an answer', !dead.error2 && dead.second >= 1 && dead.cpuLine && dead.onGpu2 === false, JSON.stringify({ e: dead.error2, n: dead.second, cpu: dead.cpuLine, gpu: dead.onGpu2 }));
check('a GPU error while loading goes on on the CPU (not again on the GPU)', dead.load3?.cpu && dead.load3.attempts.length === 3 && /^--- attempt: GPU/.test(dead.load3.attempts[0]) && /^--- failed: .*while starting \(Device error! .*WGSL/.test(dead.load3.attempts[1]) && /^--- attempt: CPU/.test(dead.load3.attempts[2]), JSON.stringify(dead.load3));

// 9g. Safari on iOS gets the GPU's work one batch at a time (GPU_ONE; WebKit bug 311598: its GPU queue can stop
// answering with more than one command buffer in flight). Once the model has loaded, only one real command buffer
// exists at a time, batches are cut smaller when asked (here 8 steps), and the answer is the same as without it.
// Then Safari loses the GPU, which never answers again (as on the iPhone): the answer stops at once instead of
// waiting GPU_WAIT_LIMIT, says so, and the model is marked to run on the CPU.
const COUNT_GPU = `(()=>{if(typeof GPUQueue=="undefined")return;const G=globalThis,Q=GPUQueue.prototype,D=GPUDevice.prototype,B=GPUBuffer.prototype,s=Q.submit,o=Q.onSubmittedWorkDone,m=B.mapAsync,ce=D.createCommandEncoder;
let n=0,enc=0;G.__t={max:0,subs:0,encMax:0};const never=new Promise(()=>{});
D.createCommandEncoder=function(d){enc++;if(enc>G.__t.encMax)G.__t.encMax=enc;return ce.call(this,d)};
Q.submit=function(c){n+=c.length;enc-=c.length;G.__t.subs+=c.length;if(n>G.__t.max)G.__t.max=n;const r=s.call(this,c);o.call(this).then(()=>{n-=c.length});return r};
Q.onSubmittedWorkDone=function(){return G.__tHang?never:o.call(this)};B.mapAsync=function(){return G.__tHang?never:m.apply(this,arguments)};
const rd=GPUAdapter.prototype.requestDevice;GPUAdapter.prototype.requestDevice=function(){return rd.apply(this,arguments).then(d=>{G.__tDev=d;return d})};
addEventListener("message",e=>{const d=e.data;if(d&&d.__tLose){G.__tHang=1;G.__tDev.destroy()}
if(d&&d.__tStats){msg({verb:"console.log",args:["[aia] GPU: test "+JSON.stringify({...G.__t,on:G.__aiaOneInfo?G.__aiaOneInfo.on():null})]});if(d.reset)G.__t={max:0,subs:0,encMax:0}}})})();\n`;
// The counts come back through the engine's log (the worker posts them when asked).
const gpuStats = (reset) => page.evaluate(async (reset) => {
  const reg = await import('./src/models/registry.js');
  const eng = await reg.getEngine(reg.modelsStore.get().local.find(x => x.name === 'Qwen3 0.6B').ref);
  const n = eng.loadLog.length;
  eng.w.proxy.worker.postMessage({ __tStats: 1, reset });
  for (let i = 0; i < 50; i++) {
    const l = eng.loadLog.slice(n).find(x => /\[aia\] GPU: test \{/.test(x));
    if (l) return JSON.parse(l.replace(/^.*?\[aia\] GPU: test /, ''));
    await new Promise(r => setTimeout(r, 100));
  }
  return null;
}, reset);
const oneLoad = (one) => page.evaluate(async ({ FAKE, one }) => {
  const val = WebAssembly.validate; WebAssembly.validate = (b) => (b && b.length === 13 && b[11] === 4) ? false : val(b);
  globalThis.__aiaRestoreValidate = val;
  globalThis.__aiaCompatPrelude = FAKE + 'globalThis.__aiaOneMax=8;'; globalThis.__aiaOneSubmitTest = one;
  const reg = await import('./src/models/registry.js');
  const m = reg.modelsStore.get().local.find(x => x.name === 'Qwen3 0.6B');
  reg.allowLoadAfterCrash(m.ref); m.gpu = true;
  try { await reg.unloadLocal(); } catch {}
  const eng = await reg.getEngine(m.ref);
  return { onGpu: eng.onGpu, attempt: eng.loadLog.filter(l => /^--- attempt/.test(l)).at(-1) };
}, { FAKE: FAKE_F16 + COUNT_GPU, one });
const oneAsk = () => page.evaluate(async () => {
  const reg = await import('./src/models/registry.js');
  const eng = await reg.getEngine(reg.modelsStore.get().local.find(x => x.name === 'Qwen3 0.6B').ref);
  try { return { text: await eng.complete({ prompt: 'The capital of France is', maxTokens: 2, temperature: 0 }), log: eng.loadLog.filter(l => /\[aia\] GPU(:| batch| work)/.test(l)) }; }
  catch (e) { return { err: e.message }; }
});
const one = {};
try {
  one.plain = await oneLoad(false);
  one.plainAsk = await oneAsk();
  one.plainStats = await gpuStats(false);
  one.load = await oneLoad(true);
  await new Promise(r => setTimeout(r, 300));
  one.loadStats = await gpuStats(true);
  one.ask = await oneAsk();
  one.stats = await gpuStats(false);
  one.lost = await page.evaluate(async () => {
    const reg = await import('./src/models/registry.js');
    const vfs = await import('./src/core/vfs.js');
    const m = reg.modelsStore.get().local.find(x => x.name === 'Qwen3 0.6B');
    const eng = await reg.getEngine(m.ref);
    eng.w.proxy.worker.postMessage({ __tLose: 1 });
    await new Promise(r => setTimeout(r, 200));
    const t0 = Date.now(), out = {};
    try { await reg.chat(m.ref, { messages: [{ role: 'user', content: 'Hi' }], maxTokens: 1, temperature: 0, thinking: 'off' }); out.answered = true; }
    catch (e) { out.err = e.message; out.log = (e.log || []).filter(l => /\[aia\] GPU (device )?lost|stopped while answering/.test(l)); }
    out.s = (Date.now() - t0) / 1000;
    out.status = reg.modelsStore.get().status?.state; out.loaded = reg.modelsStore.get().loaded;
    out.flag = (await vfs.readJSON(m.dir + '/manifest.json', {})).gpuFailed || null;
    return out;
  });
} finally {
  await page.evaluate(async () => {
    const reg = await import('./src/models/registry.js');
    const vfs = await import('./src/core/vfs.js');
    const m = reg.modelsStore.get().local.find(x => x.name === 'Qwen3 0.6B');
    try { await reg.unloadLocal(); } catch {}
    const man = await vfs.readJSON(m.dir + '/manifest.json', {}); delete man.gpuFailed; await vfs.writeJSON(m.dir + '/manifest.json', man);
    if (globalThis.__aiaRestoreValidate) WebAssembly.validate = globalThis.__aiaRestoreValidate;
    delete globalThis.__aiaRestoreValidate; delete globalThis.__aiaCompatPrelude; delete globalThis.__aiaOneSubmitTest;
    m.gpu = false; localStorage.removeItem('aia.wllama.hints');
    await reg.refreshModels();
  });
}
check('without it, llama.cpp has several batches in flight at once on the GPU', one.plain?.onGpu && one.plainStats?.max > 1 && !/one GPU batch/.test(one.plain.attempt), JSON.stringify({ p: one.plain, s: one.plainStats }));
check('Safari on iOS: the load runs as before, then the GPU gets one batch at a time', one.load?.onGpu && /, one GPU batch at a time ---$/.test(one.load.attempt) && one.loadStats?.on === true && one.ask?.log?.some(l => /\[aia\] GPU: one batch at a time, up to 8 steps each$/.test(l)), JSON.stringify({ l: one.load, s: one.loadStats, log: one.ask?.log }));
check('…only one real command buffer exists at a time, and the answer is the same', one.stats?.subs > 10 && one.stats.max === 1 && one.stats.encMax === 1 && one.ask.text === one.plainAsk?.text && typeof one.ask.text === 'string' && one.ask.text.length > 0 && one.ask.log.some(l => /GPU work took .*, \d+ batches done, 0 waiting/.test(l)), JSON.stringify({ s: one.stats, a: one.ask?.text, b: one.plainAsk?.text }));
check('Safari losing the GPU stops the answer at once, and says so', one.lost?.err && one.lost.s < 60 && /Safari stopped the phone's GPU \(device lost: destroyed/.test(one.lost.err) && /on the CPU this time/.test(one.lost.err) && one.lost.log.some(l => /\[aia\] GPU lost while the engine waited for it: destroyed/.test(l)), JSON.stringify(one.lost));
check('…the engine is let go, and the model is marked to run on the CPU', one.lost && !one.lost.loaded && one.lost.status === 'error' && /^device lost: destroyed/.test(one.lost.flag?.why || '') && one.lost.flag?.v === 2, JSON.stringify(one.lost));

// 9h. "Copy details" also works on a model that loaded and answered fine: the card offers it while the model is
// loaded, and the report has the engine's log so far (how it loaded, each answer's speed) and where it runs.
await page.evaluate(async () => {
  const reg = await import('./src/models/registry.js');
  const vfs = await import('./src/core/vfs.js');
  const { showTab } = await import('./src/ui/layout.js');
  const m = reg.modelsStore.get().local.find(x => x.name === 'Qwen3 0.6B'); m.gpu = false;
  try { await reg.unloadLocal(); } catch {}
  await reg.getEngine(m.ref);
  await reg.chat(m.ref, { messages: [{ role: 'user', content: 'Say hi' }], maxTokens: 4, thinking: 'off' });
  await vfs.rm('/logs/model-load.txt', { silent: true }).catch(() => {});
  showTab('studio');
});
const okCard = page.locator('.mcard').filter({ hasText: 'Qwen3 0.6B' });
const okBtn = okCard.getByRole('button', { name: 'Copy details' });
await okBtn.first().waitFor({ timeout: 10000 }).catch(() => {});
const okBtns = await okBtn.count();
if (okBtns) await okBtn.first().click();
let okReport = '';
for (let i = 0; i < 30 && !okReport; i++) {
  await page.waitForTimeout(300);
  okReport = await page.evaluate(async () => { try { return await (await (await import('./src/core/vfs.js')).getFile('/logs/model-load.txt')).text(); } catch { return ''; } });
}
await page.evaluate(async () => { const reg = await import('./src/models/registry.js'); try { await reg.unloadLocal(); } catch {} });
check('a loaded model\'s card offers Copy details', okBtns === 1, okBtns);
check('…its report says where it runs and has the load and each answer\'s speed', /^Status: loaded on the CPU/m.test(okReport) && /^--- attempt: CPU/m.test(okReport) && /^--- answer on the CPU: \d+ prompt tokens read in [\d.]+ s, \d+ written in [\d.]+ s/m.test(okReport) && !/\(no log\)/.test(okReport), okReport.split('\n').filter(l => /^Status|^--- /.test(l)).join(' | ').slice(0, 600));

// 9i. A chat that outgrows the model's context (scaled down to 2048 tokens): the older part is summarized, the user's
// own words go with the summary, and the model still knows a fact from the start of the chat and one from MEMORY.md.
// The summarized messages stay in the session (hidden from the model), and the next message only reads what is new.
const long = await page.evaluate(async () => {
  const reg = await import('./src/models/registry.js');
  const vfs = await import('./src/core/vfs.js');
  const { Session } = await import('./src/agent/session.js');
  const { buildSystemPrompt } = await import('./src/agent/context.js');
  const { toolsFor } = await import('./src/agent/tools/index.js');
  const { textOf } = await import('./src/models/content.js');
  const { settings, setSetting } = await import('./src/core/settings.js');
  const old = { mem: await vfs.readText('/memory/MEMORY.md').catch(() => null), agent: { ...settings.get().agent } };
  await vfs.write('/memory/MEMORY.md', "# Memory\n- The user's favorite color is teal.\n");
  setSetting('agent.maxTokens', 60); setSetting('agent.thinking', 'off'); setSetting('agent.temperature', 0);
  const m = reg.modelsStore.get().local.find(x => x.name === 'Qwen3 0.6B'); m.gpu = false;
  const ctx0 = m.context; m.context = 2048;
  try { await reg.unloadLocal(); } catch {}
  const eng = await reg.getEngine(m.ref);
  const s = new Session({ kind: 'chat', model: m.ref, allowedTools: ['Recall', 'Memory'], extraSystem: '# Chat mode\nYou are chatting with the user in the Chat tab. Answer briefly.' });
  const facts = ['Tea began in southwest China and reached Europe in the 1600s.', 'Suspension bridges hang the deck from cables over towers.', 'Sourdough rises with wild yeast from a starter.', 'The moon pulls the oceans into two bulges, so most coasts get two tides a day.'];
  let t = Date.now() - 3600e3;
  const msgs = [{ role: 'user', content: 'Hi! My dog is called Biscuit.', _t: t }, { role: 'assistant', content: 'Hi! Nice to meet you and Biscuit.' }];
  const system = await buildSystemPrompt(s, { compact: true }), tools = await toolsFor(s);
  for (let i = 0; i < 60; i++) {
    s.set({ messages: msgs.slice() });
    if (s.estimateTokens(system, tools) >= 2048 * 0.81) break;
    t += 5 * 60e3;
    msgs.push({ role: 'user', content: `Tell me a fact, number ${i + 1}.`, _t: t }, { role: 'assistant', content: facts[i % facts.length] + ' ' + facts[(i + 1) % facts.length] });
  }
  const before = s.s.messages.length, day = new Date().toDateString();
  const n0 = eng.loadLog.length;
  await s.send('What is my dog called, and what is my favorite color? One short sentence.');
  const reply = textOf([...s.s.messages].reverse().find(x => x.role === 'assistant')?.content || '');
  const sum = s.s.messages.find(x => x._meta === 'summary' && x.role === 'user' && !x._hidden);
  await s.send('Thanks. Was that the same day? One word.');
  const newDay = new Date().toDateString() !== day; // the prompt's date changed: one full read is right then
  const reads = eng.loadLog.slice(n0).filter(l => /^--- answer/.test(l)).map(l => +l.match(/(\d+) prompt tokens/)[1]);
  const hidden = s.s.messages.filter(x => x._hidden).length;
  const inModel = s.messagesForModel().some(x => typeof x.content === 'string' && /^\[[^\]]+\] Hi! My dog/.test(x.content));
  m.context = ctx0;
  try { await reg.unloadLocal(); } catch {}
  if (old.mem != null) await vfs.write('/memory/MEMORY.md', old.mem); else await vfs.rm('/memory/MEMORY.md').catch(() => {});
  for (const k of ['maxTokens', 'thinking', 'temperature']) setSetting('agent.' + k, old.agent[k]);
  return { before, err: s.s.error, reply, said: /their own words/.test(sum?.content || '') && (sum?.content || '').includes('My dog is called Biscuit.'), hidden, inModel, reads, newDay };
});
check('a long chat is summarized when it outgrows the context, without an error', long.err == null && long.hidden >= 4 && long.reads.length >= 3, JSON.stringify(long));
check('…the user\'s own words from the summarized part go with the summary', long.said && !long.inModel, JSON.stringify(long));
check('…the model still knows a fact from the start of the chat and one from MEMORY.md', /biscuit/i.test(long.reply) && /teal/i.test(long.reply), long.reply);
check('…and the next message only reads what is new', long.reads[long.reads.length - 1] < 150 || long.newDay, JSON.stringify(long.reads) + (long.newDay ? ' (the date changed meanwhile)' : ''));

// 9j. The context window is a setting per model (Studio → Models → Context). Each size shows what the model needs
// with it: the KV cache and llama.cpp's compute buffers grow with the context (catalog.computeGB, from Qwen3.5 2B
// measured on Safari's engine without subgroups: 176 + 32 MiB at 8K, 328 + 48 at 16K, 632 + 80 at 32K). Picking one
// lets a loaded model go, and the next load uses it.
const ctxSet = await page.evaluate(async () => {
  const reg = await import('./src/models/registry.js');
  const cat = await import('./src/models/catalog.js');
  const vfs = await import('./src/core/vfs.js');
  const { ggufMemInfo } = await import('./src/models/local/gguf-info.js');
  const { showTab } = await import('./src/ui/layout.js');
  const { bus } = await import('./src/core/bus.js');
  const m = reg.modelsStore.get().local.find(x => x.name === 'Qwen3 0.6B'); m.gpu = false;
  const info = await ggufMemInfo(await vfs.getFile(`${m.dir}/${m.gguf.files[0]}`));
  const two = { heads: 8 };
  const compute = [8192, 16384, 32768].map(n => +(cat.computeGB(n, two, true) - 0.13).toFixed(3));
  const measured = [176 + 32, 328 + 48, 632 + 80].map(x => +(x * 2 ** 20 / 1e9).toFixed(3));
  try { await reg.unloadLocal(); } catch {}
  await reg.getEngine(m.ref);
  showTab('studio'); bus.emit('studio-tab', 'models');
  return { info: { heads: info.heads, ctxTrain: info.ctxTrain }, catalog: cat.GGUF_CATALOG.find(x => x.name === 'Qwen3 0.6B').mem, compute, measured,
    choices: reg.contextChoices(reg.manifestFor(m.ref)), loaded: reg.modelsStore.get().loaded === m.ref };
});
const ctxCard = page.locator('.mcard').filter({ hasText: 'Qwen3 0.6B' }).first();
const ctxBtn = ctxCard.getByRole('button', { name: /^Context 8K$/ });
await ctxBtn.waitFor({ timeout: 10000 }).catch(() => {});
const hadBtn = await ctxBtn.count();
let menuItems = [];
if (hadBtn) {
  await ctxBtn.click();
  await page.locator('.menu .menu-item').first().waitFor({ timeout: 10000 }).catch(() => {});
  menuItems = await page.locator('.menu .menu-item').allInnerTexts();
  await page.locator('.menu .menu-item', { hasText: /^16K/ }).click().catch(() => {});
  await page.waitForTimeout(1500);
}
const ctxAfter = await page.evaluate(async () => {
  const reg = await import('./src/models/registry.js');
  const vfs = await import('./src/core/vfs.js');
  const m = reg.modelsStore.get().local.find(x => x.name === 'Qwen3 0.6B');
  const out = { saved: (await vfs.readJSON(`${m.dir}/manifest.json`, {})).context, window: reg.contextWindow(m.ref), unloaded: reg.modelsStore.get().loaded !== m.ref, card: [...document.querySelectorAll('.mcard')].find(c => c.innerText.includes('Qwen3 0.6B'))?.innerText.includes('16K context') };
  m.gpu = false;
  const eng = await reg.getEngine(m.ref);
  out.nctx = +(eng.loadLog.find(l => /n_ctx\s+=/.test(l))?.match(/=\s*(\d+)/)?.[1] || 0);
  await reg.setContextSize(m.ref, 8192);
  out.back = reg.contextWindow(m.ref);
  try { await reg.unloadLocal(); } catch {}
  return out;
});
check('a GGUF header gives the model\'s attention heads and trained context, as in the catalog', ctxSet.info.heads === ctxSet.catalog.heads && ctxSet.info.ctxTrain === ctxSet.catalog.ctxTrain && ctxSet.info.heads === 16, JSON.stringify(ctxSet.info));
check('the compute-buffer estimate matches what llama.cpp reserved for Qwen3.5 2B on Safari\'s GPU path', ctxSet.compute.every((c, i) => Math.abs(c - ctxSet.measured[i]) / ctxSet.measured[i] < 0.03), JSON.stringify({ estimate: ctxSet.compute, measured: ctxSet.measured }));
check('a loaded model\'s card offers its context sizes up to what it was trained for, each with what it needs', hadBtn === 1 && JSON.stringify(ctxSet.choices) === '[4096,8192,16384,32768]' && menuItems.length === 4 && menuItems.every(t => /needs about \d+\.\d GB · (Runs|Tight|Probably)/.test(t)), JSON.stringify({ hadBtn, choices: ctxSet.choices, menuItems }));
// A model too big at its context that fits with a smaller one: the warning before loading says which (here Qwen3
// 0.6B set to 32K on an iPhone's 3.4 GB: its KV cache alone is 3.8 GB; 16K fits).
const guard = await page.evaluate(async () => {
  const reg = await import('./src/models/registry.js');
  const plat = await import('./src/core/platform.js');
  const { confirmBigModel } = await import('./src/ui/load-guard.js');
  const m = reg.modelsStore.get().local.find(x => x.name === 'Qwen3 0.6B');
  const was = plat.env.get().ios, ctx0 = m.context;
  localStorage.removeItem('aia.modelMemory'); plat.env.set({ ios: true });
  m.context = 32768; m.gpu = false;
  try {
    const risk = await reg.loadRisk(m.ref);
    const asked = confirmBigModel(m.ref);
    await new Promise(r => setTimeout(r, 600));
    const text = document.querySelector('.sheet-body')?.innerText || '';
    [...document.querySelectorAll('.sheet button')].find(b => b.innerText.trim() === 'Cancel')?.click();
    return { tooBig: risk.tooBig, fitsAt: risk.fitsAt, text, loaded: await asked };
  } finally { m.context = ctx0; plat.env.set({ ios: was }); }
});
check('a model too big at its context, but not at a smaller one, is told which size fits before loading', guard.tooBig && guard.fitsAt?.context === 16384 && /With a 16K context \(its Context button in Studio → Models\) it needs about \d\.\d GB, which fits/.test(guard.text) && guard.loaded === false, JSON.stringify(guard));
check('…picking one saves it, lets the loaded model go, and the next load uses it', ctxAfter.saved === 16384 && ctxAfter.window === 16384 && ctxAfter.unloaded && ctxAfter.card && ctxAfter.nctx === 16384 && ctxAfter.back === 8192, JSON.stringify(ctxAfter));

// 11. Engine updates reach phones that already cached the engine. A phone had the old (unpatched) vendor/wllama.mjs
// in its engine cache, which was never refreshed. After an update, stale engine files are dropped and fetched anew.
const cache = await page.evaluate(async () => {
  const base = new URL('./', location.href).href;
  const url = base + 'vendor/wllama.mjs';
  const old = await caches.open('ai-agent-engines-v1');            // the old cache name
  await old.put(url, new Response('// stale engine v1', { headers: { 'Content-Type': 'text/javascript' } }));
  const cur = await caches.open('ai-agent-engines-v2');
  await cur.put(url, new Response('// stale engine', { headers: { 'Content-Type': 'text/javascript', 'X-Aia-Hash': '0000000000000000' } }));
  const good = base + 'vendor/wllama/compat/wllama.js';            // an up-to-date entry must be kept
  await (await fetch(good)).text();
  const goodBefore = (await cur.match(good))?.headers.get('X-Aia-Hash');
  const reg = await navigator.serviceWorker.ready;
  await new Promise((res) => { navigator.serviceWorker.addEventListener('message', function on(e) { if (e.data?.type === 'engines-pruned') { navigator.serviceWorker.removeEventListener('message', on); res(); } }); reg.active.postMessage({ type: 'prune-engines' }); });
  const out = {
    v1Gone: !(await caches.keys()).includes('ai-agent-engines-v1'),
    staleGone: !(await cur.match(url)),
    goodKept: !!goodBefore && (await cur.match(good))?.headers.get('X-Aia-Hash') === goodBefore,
  };
  const text = await (await fetch(url)).text();
  const m = await (await fetch(base + 'asset-manifest.json', { cache: 'no-store' })).json();
  out.fresh = text.includes('__wllamaNoMemory64');
  out.recachedWithHash = (await cur.match(url))?.headers.get('X-Aia-Hash') === m.hashes['vendor/wllama.mjs'];
  return out;
});
check('a stale cached engine is replaced after an update', cache.v1Gone && cache.staleGone && cache.fresh && cache.recachedWithHash, JSON.stringify(cache));
check('up-to-date cached engine files are kept', cache.goodKept, JSON.stringify(cache));

// 12. Safari's 32-bit engine can't read past 2 GB into one GGUF file (it reads at position -1: "unexpectedly reached
// end of file"), so it gets a big single file as gguf-split parts made on the fly from it: nothing is written. If a
// browser can't read such combined files, the parts are written out once instead (onDisk). Here the limits are scaled
// down (split over 100 MB, ~120 MB parts) to do it with the 0.6B model. (tests/big-model.mjs does it with a 2.9 GB
// file.)
const splitCase = (cancelAt, { onDisk = false, hang = false } = {}) => page.evaluate(async ({ cancelAt, onDisk, hang }) => {
  const validate = WebAssembly.validate;
  WebAssembly.validate = (b) => (b && b.length === 13 && b[11] === 4) ? false : validate(b); // the iPhone: no Memory64
  globalThis.__aiaSplitOver = 100e6; globalThis.__aiaSplitPart = 120e6;
  if (onDisk) globalThis.__aiaNoVirtualParts = true;
  const reg = await import('./src/models/registry.js');
  const vfs = await import('./src/core/vfs.js');
  await reg.refreshModels();
  const m = reg.modelsStore.get().local.find(x => x.name === 'Qwen3 0.6B'); m.gpu = true;
  const dir = '/models/llm/' + m.id;
  const texts = [];
  const off = reg.modelsStore.subscribe(s => {
    const t = s.status?.text; if (t && texts.at(-1) !== t) texts.push(t);
    if (cancelAt && /Preparing this model/.test(t || '') && (s.status?.progress || 0) > 0.01 + 0.04 * cancelAt) reg.cancelLoad();
  });
  // hang: the second big read of the weights never answers, so it is read again from a fresh part.
  const ab = Blob.prototype.arrayBuffer;
  let n = 0;
  if (hang) {
    globalThis.__aiaReadRetry = 3000;
    Blob.prototype.arrayBuffer = function () { if (this.size > 1e6 && /^Loading model into memory/.test(reg.modelsStore.get().status?.text || '') && ++n === 2) return new Promise(() => {}); return ab.call(this); };
  }
  const out = {};
  try {
    const eng = await reg.getEngine(m.ref);
    const c = await reg.chat(m.ref, { messages: [{ role: 'user', content: 'What is the capital of France? One word.' }], maxTokens: 12, temperature: 0, thinking: 'off' });
    out.reply = c.content.map(b => b.text || '').join('');
    out.compat = eng.loadLog.some(l => /compat\/wllama\.wasm/.test(l));
    out.parts = eng.loadLog.find(l => /^\[aia\] (reading .* parts made on the fly|.* rewritten as)/.test(l)) || '';
    out.attempt = eng.loadLog.find(l => /^--- attempt/.test(l));
    out.retried = eng.loadLog.filter(l => /\[aia\] reading .* took over \d+ s; reading it again/.test(l)).length;
    await reg.unloadLocal();
  } catch (e) { out.err = e.message; out.cancelled = !!e.cancelled; }
  off();
  Blob.prototype.arrayBuffer = ab; delete globalThis.__aiaReadRetry;
  out.split = texts.some(t => /Preparing this model/.test(t));
  out.files = (await vfs.list(dir)).map(f => f.name).filter(n => n.endsWith('.gguf')).sort();
  out.manifest = (await vfs.readJSON(dir + '/manifest.json', {})).gguf?.files;
  WebAssembly.validate = validate; delete globalThis.__aiaSplitOver; delete globalThis.__aiaSplitPart; delete globalThis.__aiaNoVirtualParts;
  return out;
}, { cancelAt, onDisk, hang });
const v1 = await splitCase(0, { hang: true });
check('the 32-bit engine gets a big GGUF as parts made on the fly, without writing anything', !v1.split && /as [3-9] parts made on the fly/.test(v1.parts) && / as [3-9] parts of one file ---$/.test(v1.attempt || '') && v1.files.length === 1 && !/-of-/.test(v1.files[0]) && v1.manifest?.length === 1, JSON.stringify(v1));
check('…and it loads in that engine and answers, a stalled read of a part read again from a fresh one', v1.compat && /paris/i.test(v1.reply || '') && v1.retried === 1, JSON.stringify({ reply: v1.reply, err: v1.err, retried: v1.retried }));
const sc = await splitCase(0.3, { onDisk: true });
check('(fallback: parts written out) stopping it keeps the original file and leaves no parts', sc.cancelled && sc.files.length === 1 && !/-of-/.test(sc.files[0]) && sc.manifest?.length === 1, JSON.stringify(sc));
const s1 = await splitCase(0, { onDisk: true });
check('(fallback) a big GGUF is written once as parts for the 32-bit engine', s1.split && s1.files.length >= 3 && s1.files.every(f => /-\d{5}-of-\d{5}\.gguf$/.test(f)) && JSON.stringify(s1.manifest) === JSON.stringify(s1.files) && /rewritten as \d+ part files/.test(s1.parts), JSON.stringify(s1.files) + ' ' + s1.parts);
check('…and the split model loads in that engine and answers', s1.compat && /paris/i.test(s1.reply || ''), s1.reply || s1.err);
const s2 = await splitCase(0);
check('…later loads use the parts without splitting again', !s2.split && !s2.parts && /paris/i.test(s2.reply || ''), JSON.stringify({ split: s2.split, parts: s2.parts, reply: s2.reply, err: s2.err }));

// 13. A load that stops moving: a read storage never answers is started again from a fresh file, and meanwhile the
// progress says how long it has waited (limits scaled down: show after 1 s, read again after 3 s).
const slow = await page.evaluate(async () => {
  const reg = await import('./src/models/registry.js');
  await reg.refreshModels();
  const m = reg.modelsStore.get().local.find(x => x.name === 'Qwen3 0.6B'); m.gpu = false;
  globalThis.__aiaStallShow = 1000; globalThis.__aiaReadRetry = 3000;
  const ab = Blob.prototype.arrayBuffer;
  let n = 0, hung = 0;
  // The second big read while the weights are being read never answers.
  Blob.prototype.arrayBuffer = function () { if (!hung && this.size > 1e6 && /^Loading model into memory/.test(reg.modelsStore.get().status?.text || '') && ++n === 2) { hung = this.size; return new Promise(() => {}); } return ab.call(this); };
  const texts = [];
  const off = reg.modelsStore.subscribe(s => { const t = s.status?.text; if (t && texts.at(-1) !== t) texts.push(t); });
  const out = {};
  try {
    const eng = await reg.getEngine(m.ref);
    out.retried = eng.loadLog.filter(l => /\[aia\] reading .* took over \d+ s; reading it again/.test(l));
    const c = await reg.chat(m.ref, { messages: [{ role: 'user', content: 'Say hi' }], maxTokens: 8, temperature: 0, thinking: 'off' });
    out.reply = c.content.map(b => b.text || '').join('');
    await reg.unloadLocal();
  } catch (e) { out.err = e.message; }
  off(); Blob.prototype.arrayBuffer = ab; delete globalThis.__aiaStallShow; delete globalThis.__aiaReadRetry;
  out.hung = hung; out.waiting = texts.filter(t => /^Loading model into memory… \d+% \(.*\) · waiting \d+ s$/.test(t));
  return out;
});
check('a read that storage never answers is started again from a fresh file, and the load finishes', !slow.err && slow.hung > 0 && slow.retried?.length === 1 && slow.reply?.length > 0, JSON.stringify(slow));
check('…and while it waits, the progress says for how long', slow.waiting?.length >= 1, JSON.stringify(slow.waiting));

// 14. The GPU going away mid-load (iOS taking its memory back) stops the load with a message instead of leaving the
// engine waiting forever, and doesn't retry on the CPU. The line is the one GPU_TRACE writes when the device is lost
// (checked above with a real device); this test browser's Safari engine doesn't use WebGPU, so it is sent on cue.
const lost = await page.evaluate(async () => {
  const validate = WebAssembly.validate;
  WebAssembly.validate = (b) => (b && b.length === 13 && b[11] === 4) ? false : validate(b);
  globalThis.__aiaCompatPrelude = 'setTimeout(()=>{if(typeof msg=="function")msg({verb:"console.log",args:["[aia] GPU device lost: destroyed (Device was destroyed.)"]})},1000);';
  const reg = await import('./src/models/registry.js');
  const m = reg.modelsStore.get().local.find(x => x.name === 'Qwen3 0.6B'); m.gpu = true;
  const t0 = performance.now();
  const out = {};
  try { await reg.getEngine(m.ref); out.loaded = true; await reg.unloadLocal(); }
  catch (e) { out.err = e.message; }
  out.ms = Math.round(performance.now() - t0);
  const st = reg.modelsStore.get().status;
  out.attempts = (st?.log || []).filter(l => /^--- attempt/.test(l));
  out.lostLine = (st?.log || []).find(l => /\[aia\] GPU device lost/.test(l)) || null;
  out.endLine = (st?.log || []).find(l => /^--- (stopped|ended) at/.test(l)) || null;
  WebAssembly.validate = validate; delete globalThis.__aiaCompatPrelude;
  return out;
});
check('the GPU going away mid-load stops it with a clear message', /GPU stopped while loading it \(destroyed/.test(lost.err || '') && !!lost.lostLine, JSON.stringify(lost));
check('…without retrying on the CPU', lost.attempts?.length === 1 && lost.attempts.every(l => /attempt: GPU/.test(l)), JSON.stringify(lost.attempts));
check('…and the report says where it was and whether storage was answering', /^--- ended at \d+% \(.*\)\. (No read waiting for storage|Reads waiting for storage)/.test(lost.endLine || ''), lost.endLine);

// 15. llama.cpp didn't get the GPU (seen on the iPhone: "CPU model buffer size = 2766 MiB", no layers offloaded, then
// iOS closed the app while the weights were read into CPU memory). A model too big for the CPU here is stopped before
// its weights are read, after one more try on the GPU. This test browser's Safari engine never gets a GPU device, so
// that is the case here; the limit is scaled down below the 0.6B model's size.
const nogpu = await page.evaluate(async () => {
  const validate = WebAssembly.validate;
  WebAssembly.validate = (b) => (b && b.length === 13 && b[11] === 4) ? false : validate(b);
  globalThis.__aiaIosCpuLimit = 100e6;
  const reg = await import('./src/models/registry.js');
  const m = reg.modelsStore.get().local.find(x => x.name === 'Qwen3 0.6B'); m.gpu = true;
  const texts = [];
  const off = reg.modelsStore.subscribe(s => { const t = s.status?.text; if (t && texts.at(-1) !== t) texts.push(t); });
  const out = {};
  try { await reg.getEngine(m.ref); out.loaded = true; await reg.unloadLocal(); }
  catch (e) { out.err = e.message; }
  off();
  const log = reg.modelsStore.get().status?.log || [];
  out.attempts = log.filter(l => /^--- attempt/.test(l));
  out.maxPct = Math.max(0, ...texts.map(t => +(/Loading model into memory… (\d+)%/.exec(t)?.[1] ?? 0)));
  out.retryShown = texts.some(t => /The GPU wasn't ready; trying again/.test(t));
  out.gpuLines = log.filter(l => /\[aia\] GPU (adapter|device)/.test(l)).length;
  out.untraced = log.some(l => /^--- attempt: GPU.*without the GPU trace ---$/.test(l));
  out.hints = localStorage.getItem('aia.wllama.hints');
  WebAssembly.validate = validate; delete globalThis.__aiaIosCpuLimit;
  return out;
});
check("a model that would land wholly in CPU memory on the iPhone is stopped before its weights are read", /couldn't use the phone's GPU this time/.test(nogpu.err || '') && nogpu.maxPct < 50, JSON.stringify(nogpu));
check('…after trying the GPU once more, and never on the CPU', nogpu.retryShown && nogpu.attempts.length >= 1 && nogpu.attempts.every(l => /attempt: GPU/.test(l)), JSON.stringify(nogpu));
check('…and the log shows what the GPU did', nogpu.gpuLines >= 1, String(nogpu.gpuLines));
check('…the second try runs without the GPU trace, and the trace stays on when that changes nothing', nogpu.untraced && !/noGpuTrace/.test(nogpu.hints || ''), JSON.stringify({ untraced: nogpu.untraced, hints: nogpu.hints }));
// The crash report keeps the engine lines that tell the story (attempts, GPU, buffers), not just the last ones.
const keyRep = await page.evaluate(async () => {
  const reg = await import('./src/models/registry.js');
  const m = reg.modelsStore.get().local.find(x => x.name === 'Qwen3 0.6B');
  const tail = Array.from({ length: 30 }, (_, i) => `2.0s [debug] print_info: token ${i}`);
  localStorage.setItem('aia.loadingModel', JSON.stringify({ ref: m.ref, name: m.name, bytes: 4e8, t: Date.now(), at: 'Loading model into memory… 67% (1.96 GB of 2.91 GB)', also: 'Linux VM, Python', key: ['--- attempt: GPU, default threads, 2.91 GB ---', '0.1s [info] [aia] GPU device request failed: test'], tail }));
  await reg.checkLoadCrash(); await reg.refreshModels();
  const text = await reg.loadReport(m.ref);
  const mm = reg.manifestFor(m.ref);
  const vfs = await import('./src/core/vfs.js');
  const man = await vfs.readJSON(`${mm.dir}/manifest.json`);
  delete man.loadCrashed; delete man.loadCrashes; delete man.lastCrash;
  await vfs.writeJSON(`${mm.dir}/manifest.json`, man); await reg.refreshModels();
  return text;
});
check('the crash report says what else was in memory', /\nAlso in memory while it loaded: Linux VM, Python\.\nKey engine lines:/.test(keyRep), keyRep.split('\n').slice(-10).join(' | '));
check('the crash report keeps the key engine lines', /Key engine lines:\n--- attempt: GPU.*\n.*GPU device request failed: test/.test(keyRep), keyRep.split('\n').slice(-8).join(' | '));

const errs = logs.filter(l => /pageerror/.test(l));
if (errs.length) console.log(errs.slice(0, 5).join('\n'));
console.log(fails ? `${fails} failed` : 'all passed');
await close(); stopServer();
process.exit(fails ? 1 : 0);
