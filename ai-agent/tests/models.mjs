// Real-model test: downloads a small GGUF from Hugging Face into the Hub, runs chat + tool calling with llama.cpp
// (wllama), and runs ONNX embeddings. Needs network access to huggingface.co.
import { setup, openApp, DUO, stopServer, assert } from './lib.mjs';

const { browser, base } = await setup({ port: 8093 });
let failed = 0;
async function test(name, fn) {
  const t0 = Date.now();
  try { await fn(); console.log('ok  ', name, `(${((Date.now() - t0) / 1000).toFixed(1)}s)`); }
  catch (e) { failed++; console.log('FAIL', name, '\n     ', e.message); }
}
const { page, logs } = await openApp(browser, base, { size: DUO.unfolded });
page.setDefaultTimeout(600000);

await test('download Qwen3 0.6B GGUF into the Hub (resumable)', async () => {
  const r = await page.evaluate(async () => {
    const reg = await import('./src/models/registry.js');
    const dl = await import('./src/models/downloader.js');
    const { GGUF_CATALOG } = await import('./src/models/catalog.js');
    const e = GGUF_CATALOG.find(x => x.repo === 'unsloth/Qwen3-0.6B-GGUF');
    const id = await reg.installGGUF(e);
    // pause after a bit, then resume, to exercise Range resume
    await new Promise(r => setTimeout(r, 2500));
    dl.pause(id);
    await new Promise(r => setTimeout(r, 800));
    const mid = dl.downloads.get().jobs.find(j => j.id === id);
    dl.resume(id);
    while (!['done', 'error'].includes(dl.downloads.get().jobs.find(j => j.id === id).status)) await new Promise(r => setTimeout(r, 500));
    const job = dl.downloads.get().jobs.find(j => j.id === id);
    const local = await reg.refreshModels();
    return { midStatus: mid.status, midLoaded: mid.loaded, status: job.status, error: job.error, total: job.total, models: local.map(m => [m.ref, m.status, m.engine]) };
  });
  console.log('      ', JSON.stringify(r));
  assert(r.midStatus === 'paused', 'paused mid-download');
  assert(r.status === 'done', 'download finished: ' + r.error);
  assert(r.models.some(m => m[0] === 'local:llm/Qwen3-0.6B-Q4_K_M' && m[1] === 'ready'), 'manifest ready');
});

await test('llama.cpp chat + tool call on Qwen3 0.6B', async () => {
  const r = await page.evaluate(async () => {
    const reg = await import('./src/models/registry.js');
    const ref = 'local:llm/Qwen3-0.6B-Q4_K_M';
    // SwiftShader WebGPU is very slow here; test llama.cpp on the CPU path.
    reg.manifestFor(ref).gpu = false;
    let streamed = '';
    const tools = [{ name: 'get_weather', description: 'Get the current weather for a city', input_schema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] } }];
    const t0 = performance.now();
    const res = await reg.chat(ref, { system: 'You are a helpful assistant. Use tools when useful.', messages: [{ role: 'user', content: 'What is the weather in Paris right now?' }], tools, maxTokens: 400, thinking: 'off', onEvent: (e) => { if (e.type === 'text') streamed += e.text; } });
    const ms = performance.now() - t0;
    const plain = await reg.chat(ref, { messages: [{ role: 'user', content: 'Reply with exactly the word: pineapple' }], maxTokens: 60, thinking: 'off' });
    return { ms, stop: res.stopReason, content: res.content, streamed, plain: plain.content, usage: res.usage, status: reg.modelsStore.get().status };
  });
  console.log('      ', JSON.stringify(r).slice(0, 900));
  const call = r.content.find(b => b.type === 'tool_use');
  assert(call && call.name === 'get_weather' && /paris/i.test(call.input.city || ''), 'tool call produced');
  assert(r.plain.some(b => b.type === 'text' && /pineapple/i.test(b.text)), 'plain answer');
});

await test('ONNX embeddings saved into the Hub', async () => {
  const r = await page.evaluate(async () => {
    const { embed, cosine } = await import('./src/models/embeddings.js');
    const [a, b, c] = await embed(['The cat sat on the mat.', 'A kitten is sitting on a rug.', 'Quarterly revenue grew by 8 percent.']);
    const vfs = await import('./src/core/vfs.js');
    const files = await vfs.glob('**/*', '/models/embeddings');
    return { dim: a.length, sim: cosine(a, b), far: cosine(a, c), files };
  });
  console.log('      ', JSON.stringify(r));
  assert(r.dim === 384, 'dim 384');
  assert(r.sim > r.far + 0.2, 'similar texts closer');
  assert(r.files.some(f => f.endsWith('.onnx')), 'onnx stored in hub');
});

await test('model cards say which quantization they are, and "Other sizes" lists the other files', async () => {
  await page.evaluate(async () => { const { showTab } = await import('./src/ui/layout.js'); showTab('studio'); });
  await page.waitForTimeout(800);
  const card = page.locator('.mcard').filter({ hasText: 'Qwen3.5 4B' }).filter({ hasText: 'Other sizes' }).first();
  const ms = await card.locator('.ms').textContent();
  assert(/2\.7 GB · 4B · Q4_K_M \(4-bit\) · llama\.cpp/.test(ms), 'catalog card shows the quantization: ' + ms);
  const every = await page.locator('.mcard').filter({ hasText: 'Other sizes' }).locator('.ms').allTextContents();
  assert(every.length >= 10 && every.every(t => /\((2|3|4|5|6|8|16)-bit\)/.test(t)), 'every catalog card has one: ' + every.filter(t => !/-bit\)/.test(t)));
  const mine = await page.locator('.mcard').filter({ hasText: 'unsloth/Qwen3-0.6B-GGUF' }).first().locator('.ms').textContent();
  assert(/Q4_K_M \(4-bit\)/.test(mine), 'downloaded model card shows it too: ' + mine);
  await card.getByRole('button', { name: 'Other sizes' }).click();
  const sheet = page.locator('.sheet').last();
  await sheet.locator('.li-title', { hasText: 'Qwen3.5-4B-Q6_K.gguf' }).waitFor({ timeout: 30000 });
  const titles = await sheet.locator('.li-title').allTextContents();
  const q6 = await sheet.locator('.li', { hasText: 'Qwen3.5-4B-Q6_K.gguf' }).locator('.li-sub').textContent();
  console.log('      ', titles.length, 'files;', q6);
  assert(/^unsloth\/Qwen3\.5-4B-GGUF/.test(await sheet.textContent()) || (await page.textContent('body')).includes('unsloth/Qwen3.5-4B-GGUF'), 'sheet is for the repo');
  assert(titles.includes('Qwen3.5-4B-Q4_K_M.gguf') && titles.includes('Qwen3.5-4B-Q8_0.gguf') && !titles.some(t => /mmproj/i.test(t)), 'lists the model files: ' + titles.join(', '));
  assert(/3\.5\d? GB · 6-bit/.test(q6), 'each file says its size and bits: ' + q6);
  await page.keyboard.press('Escape');
});

await test('on an iPhone, the catalog rates each model against the memory iOS gives a web app (with one vocabulary table), and starts with one that fits', async () => {
  await page.evaluate(async () => {
    const p = await import('./src/core/platform.js'); localStorage.removeItem('aia.modelMemory'); p.env.set({ ios: true });
    await (await import('./src/models/registry.js')).refreshModels(); // re-renders the catalog
  });
  await page.waitForTimeout(600);
  const tags = (name) => page.locator('.mcard').filter({ has: page.locator('.mt', { hasText: new RegExp('^' + name.replace(/\./g, '\\.') + '(Runs|Tight|Probably|Fits)') }) }).first().locator('.mt .tag').allTextContents();
  const four = await tags('Qwen3.5 4B'), two = await tags('Qwen3.5 2B'), q3 = await tags('Qwen3 4B Instruct 2507');
  const starts = await page.locator('.mcard .tag.accent', { hasText: 'Start here' }).count();
  await page.evaluate(async () => { (await import('./src/core/platform.js')).env.set({ ios: false }); await (await import('./src/models/registry.js')).refreshModels(); });
  console.log('      ', JSON.stringify({ four, two, q3 }));
  // Qwen3.5 4B needs a little more than that at 8K (with one copy of its vocabulary table, catalog.tableCap, and the
  // compute buffers of a GPU without flash attention, catalog.computeGB), but fits with 4K; Qwen3 4B's KV cache is too big.
  assert(four.includes('Fits with 4K context') && q3.includes('Probably too big'), 'Qwen3.5 4B fits with 4K context, Qwen3 4B too big: ' + JSON.stringify({ four, q3 }));
  assert((two.includes('Runs great') || two.includes('Runs well')) && two.includes('Start here') && starts === 1, 'Qwen3.5 2B fits and starts the list: ' + JSON.stringify(two) + ' ' + starts);
});

const errs = logs.filter(l => /pageerror|\[error\]/.test(l) && !/404/.test(l));
if (errs.length) console.log('console errors:\n' + errs.slice(0, 20).join('\n'));
await browser.close();
stopServer();
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
