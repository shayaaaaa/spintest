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
  const off = reg.modelsStore.subscribe(s => { const t = s.status?.text; if (t && texts.at(-1) !== t) texts.push(t); });
  await reg.getEngine(m.ref);
  off();
  const r = await reg.chat(m.ref, { messages: [{ role: 'user', content: 'Say hi' }], maxTokens: 8, temperature: 0, thinking: 'off' });
  await reg.unloadLocal();
  const pcts = texts.map(t => +(/(\d+)%/.exec(t)?.[1] ?? -1)).filter(x => x >= 0);
  return { pcts, state: reg.modelsStore.get().status?.state, reply: r.content.map(b => b.text || '').join(''), marker: localStorage.getItem('aia.loadingModel') };
});
check('loading shows real progress through the file', good.pcts.length >= 3 && good.pcts.at(-1) >= 90 && good.pcts.every((p, i) => i === 0 || p >= good.pcts[i - 1]), JSON.stringify(good.pcts));
check('small model loads and answers', good.reply.length > 0, good.reply);
check('no crash marker left after a normal load', good.marker === null);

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
await page.evaluate((ref) => localStorage.setItem('aia.loadingModel', JSON.stringify({ ref, name: 'Broken model', bytes: 6e9, t: Date.now() })), bad.ref);
const toasts = [];
await page.exposeFunction('seenToast', (t) => toasts.push(t));
await page.reload();
await page.waitForSelector('.tabbar, .rail');
await page.evaluate(() => new MutationObserver(() => document.querySelectorAll('.toast').forEach(t => { if (!t.dataset.seen) { t.dataset.seen = 1; seenToast(t.textContent); } })).observe(document.body, { childList: true, subtree: true }));
await page.waitForTimeout(4000);
const crash = await page.evaluate(async (ref) => {
  const reg = await import('./src/models/registry.js');
  await reg.refreshModels();
  return { flagged: !!reg.manifestFor(ref)?.loadCrashed, risk: await reg.loadRisk(ref), marker: localStorage.getItem('aia.loadingModel') };
}, bad.ref);
check('next launch explains the app was closed while loading', toasts.some(t => /closed while loading Broken model/.test(t)), JSON.stringify(toasts));
check('the model is marked and the marker cleared', crash.flagged && crash.risk?.crashed && crash.marker === null);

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
check('model card shows it closed the app last time', /closed the app last time/.test(tag), tag);
check('Load asks before trying again', /closed the app last time/.test(dialog) && /Try anyway/.test(dialog), dialog.slice(0, 160));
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

const errs = logs.filter(l => /pageerror/.test(l));
if (errs.length) console.log(errs.slice(0, 5).join('\n'));
console.log(fails ? `${fails} failed` : 'all passed');
await close(); stopServer();
process.exit(fails ? 1 : 0);
