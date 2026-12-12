// A real model file over 2 GB on Safari's 32-bit engine (the compat build, which the iPhone uses).
// That engine can't read past 2 GB into one file: llama.cpp asks for the data at position -1 and fails with
// "unexpectedly reached end of file". Read as gguf-split parts made on the fly, the same file loads and answers.
// Downloads Qwen3.5-4B-UD-Q4_K_XL (2.91 GB). This test browser's compat build gets no GPU device, so it loads on the
// CPU (with the iPhone's CPU limit lifted): the weights then sit past 2 GB in WebAssembly memory too, which the
// engine's file-read call only handles since patchCompat reads its addresses as unsigned.
import { setupPersistent, openApp, DUO, stopServer } from './lib.mjs';

const { ctx, base, close } = await setupPersistent({ port: 8099, size: DUO.folded });
const { page } = await openApp(null, base, { size: DUO.folded, ctx });
page.setDefaultTimeout(1800000);
let fails = 0;
const check = (name, ok, detail = '') => { if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  ' + String(detail).slice(0, 400).replace(/\n/g, '⏎') : ''}`); };

const ref = await page.evaluate(async () => {
  const reg = await import('./src/models/registry.js');
  const { downloads } = await import('./src/models/downloader.js');
  await reg.installGGUF({ repo: 'unsloth/Qwen3.5-4B-GGUF', file: 'Qwen3.5-4B-UD-Q4_K_XL.gguf', name: 'Qwen3.5 4B Q4_K_XL' });
  await new Promise((res, rej) => { const off = downloads.subscribe(s => { const j = s.jobs[0]; if (j?.status === 'done') { off(); res(); } if (j?.status === 'error') { off(); rej(new Error(j.error)); } }); });
  await reg.refreshModels();
  return reg.modelsStore.get().local.find(x => x.name === 'Qwen3.5 4B Q4_K_XL').ref;
});

const load = (whole) => page.evaluate(async ({ ref, whole }) => {
  const validate = WebAssembly.validate;
  WebAssembly.validate = (b) => (b && b.length === 13 && b[11] === 4) ? false : validate(b); // the iPhone: no Memory64
  globalThis.__aiaIosCpuLimit = 3.6e9;
  if (whole) globalThis.__aiaSplitOver = 1e12; // as before the fix: one file
  const reg = await import('./src/models/registry.js');
  const vfs = await import('./src/core/vfs.js');
  reg.allowLoadAfterCrash(ref);
  const m = reg.modelsStore.get().local.find(x => x.ref === ref); m.gpu = false;
  // A load that stops moving would otherwise wait for Cancel.
  const off = reg.modelsStore.subscribe(s => { const w = /waiting (\d+) s/.exec(s.status?.text || ''); if (w && +w[1] >= 60) reg.cancelLoad(); });
  const out = {};
  try {
    const eng = await reg.getEngine(ref);
    const c = await reg.chat(ref, { messages: [{ role: 'user', content: 'What is the capital of France? One word.' }], maxTokens: 12, temperature: 0, thinking: 'off' });
    out.reply = c.content.map(b => b.text || '').join('');
    out.log = eng.loadLog.filter(l => /^\[aia\] reading|^--- attempt/.test(l));
    await reg.unloadLocal();
  } catch (e) { out.err = e.message; out.log = (e.log || []).filter(l => /\[error\]|^--- /.test(l)); }
  off();
  out.files = (await vfs.list(reg.manifestFor(ref).dir)).map(f => `${f.name} ${f.size}`).sort();
  WebAssembly.validate = validate; delete globalThis.__aiaSplitOver; delete globalThis.__aiaIosCpuLimit;
  return out;
}, { ref, whole });

const whole = await load(true);
check('read as one 2.91 GB file, the 32-bit engine fails past 2 GB ("unexpectedly reached end of file")', /unexpectedly reached end of file/.test(whole.log?.join('\n') || ''), JSON.stringify(whole).slice(0, 400));
check('…and the message says the file is fine instead of asking to delete it', /can't read past 2 GB into one file\. The file itself is fine: don't delete it/.test(whole.err || '') && !/Delete it/.test(whole.err || ''), whole.err);
const parts = await load(false);
check('read as parts made on the fly, the same file loads and answers', /paris/i.test(parts.reply || '') && parts.log?.some(l => /as 3 parts made on the fly/.test(l)), JSON.stringify(parts).slice(0, 400));
// (The model files only: the app keeps notes about loads in manifest.json.)
const ggufs = (files) => JSON.stringify((files || []).filter(f => /\.gguf /.test(f)));
check('…and the file on disk is unchanged', ggufs(parts.files) === ggufs(whole.files) && ggufs(parts.files) === JSON.stringify(['Qwen3.5-4B-UD-Q4_K_XL.gguf 2912109728']), JSON.stringify({ whole: whole.files, parts: parts.files }));

await close(); stopServer();
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
