// The memory test (memory-test.html, Studio → Memory): GPU and CPU runs up to a test-sized safety limit, a run the
// "system" ends (the renderer is crashed mid-test, as iOS ends a page at its limit), the result reaching the app's
// model budget, the Studio section, and the rules for which result the budget uses.
import { setup, openApp, DUO, stopServer, assert } from './lib.mjs';

const { browser, base } = await setup({ port: 8093 });
let failed = 0;
async function test(name, fn) {
  try { await fn(); console.log('ok  ', name); }
  catch (e) { failed++; console.log('FAIL', name, '\n     ', e.message); }
}
const MB64 = 64 * 1048576;
const state = (p) => p.evaluate(() => JSON.parse(localStorage.getItem('aia.memTest') || 'null'));
const clear = (p) => p.evaluate(() => { localStorage.removeItem('aia.memTest'); localStorage.removeItem('aia.modelMemory'); });

const { page, logs, ctx } = await openApp(browser, base, { size: DUO.folded });
const errors = () => logs.filter(l => l.startsWith('[pageerror]'));

await test('Studio → Memory says the device has not been measured, and shows the guess', async () => {
  await page.locator('.tabbar .tab[aria-label="Studio"]').click();
  await page.locator('.subtab', { hasText: 'Memory' }).click();
  await page.getByText('Not measured on this device yet').waitFor({ timeout: 10000 });
  assert(await page.getByText('Model ratings use a guess of 8.0 GB').count() === 1, 'guess shown (8 GB on a computer)');
  assert(await page.getByText('Test GPU memory').count() === 1 && await page.getByText('Test CPU memory').count() === 1, 'both buttons');
});

await test('GPU test fills 64 MB steps up to the safety limit and saves the run', async () => {
  await page.goto(base + 'memory-test.html?run=gpu&maxMB=256');
  await page.getByText("without reaching its limit").waitFor({ timeout: 60000 });
  const s = await state(page);
  const r = s.runs[0];
  assert(!s.cur, 'no test left running');
  assert(r.kind === 'gpu' && r.end === 'limit' && r.bytes === 4 * MB64 && r.steps === 4, JSON.stringify({ ...r, device: undefined }));
  assert(r.device?.gpu?.vendor, 'GPU recorded with the run');
  assert(await page.evaluate(() => location.search) === '', 'the start parameter is removed, so a reload never starts another test');
});

await test('CPU test does the same with memory the system cannot compress', async () => {
  await page.goto(base + 'memory-test.html?run=cpu&maxMB=192');
  await page.getByText("without reaching its limit").waitFor({ timeout: 30000 });
  const r = (await state(page)).runs[0];
  assert(r.kind === 'cpu' && r.end === 'limit' && r.bytes === 3 * MB64, JSON.stringify({ ...r, device: undefined }));
});

await test('Stop ends a test where it is', async () => {
  await page.goto(base + 'memory-test.html?pauseMs=300');
  await page.getByText('Test CPU memory').click();
  await page.waitForFunction(() => (JSON.parse(localStorage.getItem('aia.memTest') || '{}').cur?.steps || 0) >= 2, null, { timeout: 20000 });
  await page.getByText('Stop', { exact: true }).click();
  await page.getByText('You stopped the test at').waitFor({ timeout: 10000 });
  const r = (await state(page)).runs[0];
  assert(r.end === 'stopped' && r.bytes >= 2 * MB64, JSON.stringify({ ...r, device: undefined }));
});

let closedBytes = 0;
await test('a test the system ends mid-way (renderer crashed) is finished by the next page as the limit', async () => {
  await clear(page);
  const p = await ctx.newPage();
  await p.goto(base + 'memory-test.html?run=cpu&maxMB=4096&pauseMs=400');
  await p.waitForFunction(() => (JSON.parse(localStorage.getItem('aia.memTest') || '{}').cur?.bytes || 0) >= 3 * 64 * 1048576, null, { timeout: 30000 });
  const cdp = await ctx.newCDPSession(p);
  const crashed = p.waitForEvent('crash', { timeout: 10000 });
  cdp.send('Page.crash').catch(() => {});
  await crashed;
  const held = (await state(page)).cur;
  assert(held?.state === 'running' && held.bytes >= 3 * MB64, 'still marked running after the crash: ' + JSON.stringify(held && { ...held, device: undefined }));
  const p2 = await ctx.newPage();
  await p2.goto(base + 'memory-test.html');
  await p2.getByText('closed the page when it held about').waitFor({ timeout: 10000 });
  const s = await state(p2);
  closedBytes = s.runs[0].bytes;
  assert(!s.cur && s.runs[0].end === 'closed' && closedBytes === held.bytes, JSON.stringify({ ...s.runs[0], device: undefined }));
  await p2.reload();
  await p2.getByText('Test GPU memory').waitFor({ timeout: 10000 });
  assert(!(await state(p2)).cur && (await state(p2)).runs.length === 1, 'a reload shows the intro and starts nothing');
  await p2.close(); await p.close().catch(() => {});
});

await test('the app rates models against the measured limit, and Studio → Memory shows it', async () => {
  await page.goto(base + 'index.html#studio');
  await page.waitForFunction(() => document.querySelector('.tabbar, .rail'), null, { timeout: 30000 });
  const mm = await page.evaluate(async () => { const p = await import('./src/core/platform.js'); const m = p.modelMemory(); return { gb: m.gb, exact: m.measured?.exact }; });
  assert(mm.exact && Math.abs(mm.gb - Math.max(1.5, closedBytes / 1e9)) < 1e-9, JSON.stringify(mm));
  await page.locator('.subtab', { hasText: 'Memory' }).click();
  await page.getByText(/^This device lets a web page use about/).waitFor({ timeout: 10000 });
  assert(await page.getByText('Used for ratings').count() === 1, 'the run used is marked');
  const line = await page.evaluate(async () => (await import('./src/core/mem-test.js')).memTestSummary());
  assert(/^Memory test: about 0\.\d\d GB \(CPU test, the system closed the page/.test(line), line);
  await page.locator('.subtab', { hasText: 'Models' }).click();
  await page.getByText('GB this device measured').waitFor({ timeout: 10000 });
});

await test('a test ended while the app itself was reopened shows the result there', async () => {
  await page.evaluate(() => { const s = JSON.parse(localStorage.getItem('aia.memTest')); s.cur = { id: 'x1', kind: 'gpu', started: Date.now() - 9000, last: Date.now() - 2000, bytes: 77 * 64 * 1048576, steps: 77, device: {}, state: 'running' }; localStorage.setItem('aia.memTest', JSON.stringify(s)); });
  // The toast comes early in startup: it must still show (a store hook used to miss changes before it subscribed).
  await page.reload();
  await page.getByText('Memory test finished: this device lets a web page use about 5.17 GB').waitFor({ timeout: 15000 });
  await page.getByText('This device lets a web page use about 5.17 GB', { exact: true }).waitFor({ timeout: 10000 });
});

await test('which result the budget uses', async () => {
  const r = await page.evaluate(async () => {
    const t = await import('./src/core/mem-test.js');
    const G = 1e9, run = (kind, end, gb, i) => ({ id: kind + i, kind, end, bytes: gb * G, ended: 1000 - i });
    const m = (runs) => { const x = t.measuredMemory(runs); return x && [x.gb, x.exact]; };
    return {
      smallestOfLastThree: m([run('gpu', 'closed', 5.1, 1), run('gpu', 'closed', 4.8, 2), run('gpu', 'closed', 5.0, 3), run('gpu', 'closed', 3.0, 4)]),
      gpuBeforeCpu: m([run('cpu', 'closed', 3.9, 1), run('gpu', 'closed', 4.9, 2)]),
      cpuWhenGpuOnlyFloor: m([run('gpu', 'limit', 0.3, 1), run('cpu', 'closed', 4.0, 2)]),
      floorAboveCpu: m([run('gpu', 'limit', 32, 1), run('cpu', 'refused', 4.0, 2)]),
      floorOnly: m([run('cpu', 'slow', 6, 1)]),
      ignored: m([run('gpu', 'stopped', 2, 1), run('cpu', 'interrupted', 3, 2), run('cpu', 'left', 1, 3)]),
    };
  });
  assert(JSON.stringify(r.smallestOfLastThree) === '[4.8,true]', 'smallest of last three: ' + r.smallestOfLastThree);
  assert(JSON.stringify(r.gpuBeforeCpu) === '[4.9,true]', 'gpu first: ' + r.gpuBeforeCpu);
  assert(JSON.stringify(r.cpuWhenGpuOnlyFloor) === '[4,true]', 'cpu limit when the gpu test only reached its safety limit: ' + r.cpuWhenGpuOnlyFloor);
  assert(JSON.stringify(r.floorAboveCpu) === '[32,false]', 'gpu floor above a cpu refusal: ' + r.floorAboveCpu);
  assert(JSON.stringify(r.floorOnly) === '[6,false]', 'floor only: ' + r.floorOnly);
  assert(r.ignored === null, 'stopped / interrupted / left runs say nothing: ' + r.ignored);
});

await test('on an iPhone the measurement replaces the 3.4 GB guess and what crashes had taught', async () => {
  const r = await page.evaluate(async () => {
    const p = await import('./src/core/platform.js'), t = await import('./src/core/mem-test.js');
    localStorage.removeItem('aia.memTest');
    p.env.set({ ios: true });
    p.noteModelMemory(4.57, false);
    const before = p.modelMemoryGB();
    t.recordRun({ id: 'i1', kind: 'gpu', end: 'closed', bytes: 5.2e9, steps: 78, started: Date.now(), ended: Date.now() });
    const after = p.modelMemoryGB(), seen = JSON.parse(localStorage.getItem('aia.modelMemory'));
    p.noteModelMemory(5.0, false);
    const crashAfter = p.modelMemoryGB();
    p.env.set({ ios: false });
    return { before, after, seen, crashAfter };
  });
  assert(Math.abs(r.before - 3.4) < 1e-9, 'guess with an older crash: ' + r.before);
  assert(Math.abs(r.after - 5.2) < 1e-9 && !('crash' in r.seen), 'measured, crash learning cleared: ' + JSON.stringify(r));
  assert(Math.abs(r.crashAfter - 4.85) < 1e-9, 'a crash after the test still lowers it: ' + r.crashAfter);
});

await test('Studio → Memory can start a test (capped for tests), and clear results', async () => {
  await page.evaluate(() => { localStorage.removeItem('aia.memTest'); localStorage.removeItem('aia.modelMemory'); localStorage.setItem('aia.memTestMaxMB', '128'); });
  await page.goto(base + 'index.html#studio');
  await page.waitForFunction(() => document.querySelector('.tabbar, .rail'), null, { timeout: 30000 });
  await page.locator('.subtab', { hasText: 'Memory' }).click();
  await page.getByText('Test GPU memory').click();
  await page.getByText('Start the test').click();
  await page.waitForURL(/memory-test\.html/, { timeout: 10000 });
  await page.getByText('without reaching its limit').waitFor({ timeout: 60000 });
  await page.getByText('Back to the app').click();
  await page.waitForURL(/index\.html#studio/, { timeout: 10000 });
  await page.getByText('This device lets a web page use at least 0.13 GB').waitFor({ timeout: 15000 });
  await page.getByText('Clear results').click();
  await page.locator('button.danger.solid', { hasText: 'Clear' }).click();
  await page.getByText('Not measured on this device yet').waitFor({ timeout: 10000 });
  await page.evaluate(() => localStorage.removeItem('aia.memTestMaxMB'));
});

await test('the GPU upload test fills GPU memory by uploads from shared engine memory', async () => {
  await clear(page);
  await page.goto(base + 'memory-test.html?run=upload&maxMB=192');
  await page.getByText('without reaching its limit').waitFor({ timeout: 60000 });
  const r = (await state(page)).runs[0];
  assert(r.kind === 'upload' && r.end === 'limit' && r.bytes === 3 * MB64 && r.steps === 3, JSON.stringify({ ...r, device: undefined }));
  assert(!r.note, 'uploaded from shared memory, as the engine does: ' + r.note);
  assert(await page.getByText('GPU upload test,').count() === 1, 'the result names the test');
});

await test('the engine memory test grows a shared memory with a 4 GB maximum', async () => {
  await page.goto(base + 'memory-test.html?run=wasm&maxMB=256');
  await page.getByText('without reaching its limit').waitFor({ timeout: 60000 });
  const r = (await state(page)).runs[0];
  assert(r.kind === 'wasm' && r.end === 'limit' && r.bytes === 4 * MB64 && r.steps === 4, JSON.stringify({ ...r, device: undefined }));
});

await test('diagnostic results never change model ratings, and are named in results and load reports', async () => {
  const out = await page.evaluate(async () => {
    const mt = await import('./src/core/mem-test.js');
    const run = (kind, end, gb, ago) => ({ id: kind + end, kind, end, bytes: gb * 1e9, steps: 1, started: Date.now() - ago, ended: Date.now() - ago });
    localStorage.setItem('aia.memTest', JSON.stringify({ runs: [run('app', 'closed', 2.1, 1), run('upload', 'closed', 2.9, 2), run('wasm', 'closed', 3.3, 3), run('gpu', 'closed', 3.42, 4)] }));
    const m = mt.measuredMemory();
    return {
      used: m.run.kind, gb: m.gb, summary: mt.memTestSummary(), line: mt.runLine(mt.memTests().runs[0]),
      app: mt.finishedText(run('app', 'closed', 2.1, 0)), up: mt.finishedText(run('upload', 'closed', 2.9, 0)), gpu: mt.finishedText(run('gpu', 'closed', 3.42, 0)),
    };
  });
  assert(out.used === 'gpu' && Math.abs(out.gb - 3.42) < 1e-9, 'ratings use the GPU test only: ' + JSON.stringify(out));
  assert(out.summary.endsWith('; GPU test inside the app 2.10 GB, GPU upload test 2.90 GB, engine memory test 3.30 GB'), out.summary);
  assert(/ · GPU test inside the app · 2\.10 GB · the system closed the page at its limit$/.test(out.line), out.line);
  assert(/with the app open, there was room for about 2\.10 GB/.test(out.app), out.app);
  assert(/the GPU upload test held about 2\.90 GB/.test(out.up), out.up);
  assert(/lets a web page use about 3\.42 GB/.test(out.gpu), out.gpu);
  await clear(page);
});

await test('"Inside the app" runs the GPU test in the app itself, shows progress, and can be stopped', async () => {
  await page.evaluate(() => localStorage.setItem('aia.memTestMaxMB', '192'));
  await page.goto(base + 'index.html#studio');
  await page.waitForFunction(() => document.querySelector('.tabbar, .rail'), null, { timeout: 30000 });
  await page.locator('.subtab', { hasText: 'Memory' }).click();
  await page.getByRole('button', { name: 'Inside the app' }).click();
  await page.getByText('Start the test').click();
  await page.getByText('Memory test inside the app:').waitFor({ timeout: 60000 });
  assert(/index\.html#studio/.test(page.url()), 'stayed in the app: ' + page.url());
  let r = (await state(page)).runs[0];
  assert(r.kind === 'app' && r.end === 'limit' && r.bytes === 3 * MB64, JSON.stringify({ ...r, device: undefined }));
  assert(await page.getByText('GPU test inside the app · 0.20 GB').count() >= 1, 'listed with the results');
  assert(await page.getByText('Not measured on this device yet').count() === 1, 'not used for ratings');
  // Stop, with a pause between steps so it is still running when Stop is pressed.
  await page.evaluate(() => { localStorage.setItem('aia.memTestMaxMB', '4096'); localStorage.setItem('aia.memTestPauseMs', '400'); });
  await page.getByRole('button', { name: 'Inside the app' }).click();
  await page.getByText('Start the test').click();
  await page.locator('.mem-app-held').waitFor({ timeout: 10000 });
  await page.waitForFunction(() => (JSON.parse(localStorage.getItem('aia.memTest') || '{}').cur?.steps || 0) >= 1, null, { timeout: 20000 });
  await page.locator('.card button', { hasText: 'Stop' }).click();
  await page.waitForFunction(() => { const s = JSON.parse(localStorage.getItem('aia.memTest') || '{}'); return !s.cur && s.runs?.[0]?.end === 'stopped'; }, null, { timeout: 20000 });
  await page.getByText('you stopped it').first().waitFor({ timeout: 10000 });
  r = (await state(page)).runs[0];
  assert(r.kind === 'app' && r.end === 'stopped' && !(await state(page)).cur, JSON.stringify({ ...r, device: undefined }));
  assert(await page.locator('.mem-app-held').count() === 0, 'the progress card is gone');
  await page.evaluate(() => { localStorage.removeItem('aia.memTestMaxMB'); localStorage.removeItem('aia.memTestPauseMs'); localStorage.removeItem('aia.memTest'); });
});

await test('the GPU upload and engine memory buttons open the test page', async () => {
  await page.evaluate(() => localStorage.setItem('aia.memTestMaxMB', '128'));
  await page.reload();
  await page.waitForFunction(() => document.querySelector('.tabbar, .rail'), null, { timeout: 30000 });
  await page.locator('.subtab', { hasText: 'Memory' }).click();
  await page.getByRole('button', { name: 'Engine memory' }).click();
  assert(await page.getByText("Test the engine's kind of memory?").count() === 1, 'its own title');
  await page.getByText('Start the test').click();
  await page.waitForURL(/memory-test\.html/, { timeout: 10000 });
  await page.getByText('without reaching its limit').waitFor({ timeout: 60000 });
  assert((await state(page)).runs[0].kind === 'wasm', 'an engine memory run');
  await page.evaluate(() => { localStorage.removeItem('aia.memTestMaxMB'); localStorage.removeItem('aia.memTest'); });
});

await test('no page errors', async () => {
  assert(!errors().length, errors().join('\n'));
});

await browser.close();
stopServer();
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
