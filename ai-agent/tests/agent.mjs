// End-to-end agent test with a real on-device model (Qwen3 0.6B via llama.cpp, CPU in this container).
import { setup, openApp, DUO, stopServer, assert } from './lib.mjs';

const { browser, base } = await setup({ port: 8094 });
let failed = 0;
async function test(name, fn) {
  const t0 = Date.now();
  try { await fn(); console.log('ok  ', name, `(${((Date.now() - t0) / 1000).toFixed(1)}s)`); }
  catch (e) { failed++; console.log('FAIL', name, '\n     ', e.message); }
}
const { page, logs } = await openApp(browser, base, { size: DUO.folded });
page.setDefaultTimeout(600000);
const shot = (n) => page.screenshot({ path: `/tmp/claude-0/-home-user-spintest/5311f8b4-5005-59f4-8ef0-77648ed82be1/scratchpad/agent-${n}.png` });

await test('slash command /help and !shell', async () => {
  const ta = page.locator('.composer textarea');
  const send = async (t) => { await ta.fill(t); await page.locator('button[aria-label=Send]').click(); };
  await send('/help');
  await page.waitForSelector('.t-notice:has-text("Commands:")');
  await send('!echo hello from jsh && ls');
  await page.waitForSelector('.t-user:has-text("echo hello")');
  const txt = await page.locator('.term').innerText();
  assert(txt.includes('hello from jsh'), 'shell output shown');
  assert(txt.includes('index.html'), 'ls output shown');
  await shot('1-help');
});

await test('download model and run agent in auto mode (Write tool)', async () => {
  await page.evaluate(async () => {
    const reg = await import('./src/models/registry.js');
    const dl = await import('./src/models/downloader.js');
    const id = await reg.installGGUF({ name: 'Qwen3 0.6B', repo: 'unsloth/Qwen3-0.6B-GGUF', file: 'Qwen3-0.6B-Q4_K_M.gguf', params: '0.6B', context: 8192 });
    while (!['done', 'error'].includes(dl.downloads.get().jobs.find(j => j.id === id).status)) await new Promise(r => setTimeout(r, 500));
    await reg.refreshModels();
    reg.manifestFor('local:llm/Qwen3-0.6B-Q4_K_M').gpu = false;
    const { settings } = await import('./src/core/settings.js');
    settings.set(s => ({ ...s, models: { ...s.models, agent: 'local:llm/Qwen3-0.6B-Q4_K_M' }, agent: { ...s.agent, thinking: 'off', maxTurns: 6 } }));
    const { current } = await import('./src/agent/manager.js');
    current.get().agent.setMode('auto');
  });
  const ta = page.locator('.composer textarea');
  await ta.fill('Use the Write tool to create the file notes.txt containing exactly: hi there');
  await page.locator('button[aria-label=Send]').click();
  await page.waitForFunction(() => { const a = globalThis.__aiAgent.current.get().agent; return a.s.status === 'idle' && a.s.messages.length >= 3; }, null, { timeout: 600000, polling: 1000 });
  await shot('2-auto');
  const r = await page.evaluate(async () => {
    const vfs = await import('./src/core/vfs.js');
    const { current } = await import('./src/agent/manager.js');
    const s = current.get().agent.s;
    return { file: await vfs.readText('/workspace/welcome/notes.txt').catch(() => null), tools: s.messages.flatMap(m => Array.isArray(m.content) ? m.content.filter(b => b.type === 'tool_use').map(b => b.name) : []), error: s.error, saved: await vfs.exists(`/chats/${s.id}.json`) };
  });
  console.log('      ', JSON.stringify(r));
  assert(r.tools.includes('Write'), 'Write tool called');
  assert(r.file && r.file.includes('hi there'), 'file written');
  assert(r.saved, 'session saved to Hub/chats');
});

// On a local model the prompt's start must stay the same from one message to the next (llama.cpp then only reads
// what is new; an iPhone reads about 45 tokens a second): no time of day, and the folder listing from the start of
// the session. The Chat tab's prompt leaves out the agent's file, skill and coding sections and the to-do tool.
await test('local model: the prompt start stays the same, and Chat\'s prompt is short', async () => {
  const r = await page.evaluate(async () => {
    const { Session } = await import('./src/agent/session.js');
    const { buildSystemPrompt } = await import('./src/agent/context.js');
    const { toolsFor } = await import('./src/agent/tools/index.js');
    const vfs = await import('./src/core/vfs.js');
    const ref = 'local:llm/Qwen3-0.6B-Q4_K_M';
    const a = new Session({ kind: 'agent', model: ref });
    const p1 = await buildSystemPrompt(a, { compact: a.isLocal() });
    const Real = Date;
    globalThis.Date = class extends Real { constructor(...x) { if (x.length) super(...x); else super(Real.now() + 3 * 60e3); } static now() { return Real.now() + 3 * 60e3; } };
    let p2;
    try { await vfs.write(a.cwd + '/later-file.txt', new TextEncoder().encode('x')); p2 = await buildSystemPrompt(a, { compact: a.isLocal() }); }
    finally { globalThis.Date = Real; await vfs.rm(a.cwd + '/later-file.txt').catch(() => {}); }
    const c = new Session({ kind: 'chat', model: ref, allowedTools: ['Recall', 'Memory'], extraSystem: '# Chat mode\nTest.' });
    const cp = await buildSystemPrompt(c, { compact: c.isLocal() });
    return { local: a.isLocal(), same: p1 === p2, hasDate: /- Date: \w+day, /.test(p1), noTime: !/\d{1,2}:\d{2}/.test(p1.match(/- Date: .*/)?.[0] || ':'), listing: /Top level of the working directory \(when this session started/.test(p1),
      chatLen: cp.length, agentLen: p1.length, chatParts: cp.split(/\n\n(?=# )/).map(x => x.split('\n')[0]), chatTools: (await toolsFor(c)).map(t => t.name) };
  });
  assert(r.local && r.same && r.hasDate && r.noTime && r.listing, 'agent prompt start is the same minutes later and after a new file: ' + JSON.stringify(r));
  assert(JSON.stringify(r.chatParts.slice(1)) === JSON.stringify(['# Environment', '# User memory (from ~/memory/MEMORY.md, always loaded)', '# Chat mode']) && r.chatLen < r.agentLen, 'chat prompt is short: ' + JSON.stringify(r));
  assert(JSON.stringify(r.chatTools.sort()) === JSON.stringify(['Memory', 'Recall']), 'chat tools: ' + JSON.stringify(r.chatTools));
});

await test('permission prompt in ask mode', async () => {
  await page.evaluate(async () => { const { current } = await import('./src/agent/manager.js'); current.get().agent.setMode('ask'); });
  const ta = page.locator('.composer textarea');
  await ta.fill('Use the Write tool to create the file second.txt containing exactly: approved');
  await page.locator('button[aria-label=Send]').click();
  await page.waitForSelector('.prompt-box', { timeout: 600000 });
  await shot('3-permission');
  await page.locator('.prompt-opt', { hasText: /^1\.\s*Yes$/ }).click();
  await page.waitForFunction(() => globalThis.__aiAgent.current.get().agent.s.status === 'idle', null, { timeout: 600000, polling: 1000 });
  await shot('4-after');
  const f = await page.evaluate(async () => (await import('./src/core/vfs.js')).readText('/workspace/welcome/second.txt').catch(() => null));
  assert(f && f.includes('approved'), 'file written after approval: ' + f);
});

await test('local model: each message keeps the time it was sent; summarized messages stay on screen', async () => {
  const r = await page.evaluate(async () => {
    const { Session, sentAt } = await import('./src/agent/session.js');
    const { buildSystemPrompt } = await import('./src/agent/context.js');
    const local = new Session({ kind: 'chat', model: 'local:llm/Qwen3-0.6B-Q4_K_M' });
    const t1 = Date.UTC(2026, 11, 12, 17, 42), t2 = t1 + 7 * 60e3;
    local.set({ messages: [{ role: 'user', content: 'hi', _t: t1 }, { role: 'assistant', content: 'Hello!' }] });
    const before = local.messagesForModel();
    local.push({ role: 'user', content: [{ type: 'text', text: 'and now?' }], _t: t2 });
    const after = local.messagesForModel();
    const cloud = new Session({ kind: 'chat', model: 'cloud:anthropic/claude-sonnet-5-5' });
    cloud.set({ messages: [{ role: 'user', content: 'hi', _t: t1 }] });
    const sys = await buildSystemPrompt(local, { compact: true });
    // What a compaction leaves: the older messages hidden from the model, then the summary, then the kept ones.
    const s = new Session({ kind: 'chat', model: 'local:llm/Qwen3-0.6B-Q4_K_M' });
    s.set({ messages: [{ role: 'user', content: 'My dog is Biscuit.', _t: t1, _hidden: true }, { role: 'assistant', content: 'Nice!', _hidden: true },
      { role: 'user', content: 'This session is being continued … Summary of the earlier part:\n\nThe user has a dog called Biscuit.', _meta: 'summary' }, { role: 'assistant', content: 'Understood.', _meta: 'summary' },
      { role: 'user', content: 'What is the capital of Peru?', _t: t2 }, { role: 'assistant', content: 'Lima.' }] });
    const model = s.messagesForModel().map(m => typeof m.content === 'string' ? m.content : '').join(' | ');
    const { getSession } = await import('./src/agent/manager.js');
    const { showTab } = await import('./src/ui/layout.js');
    const chat = await getSession('chat');
    const saved = chat?.s.messages;
    let screen = '', note = 0;
    if (chat) {
      showTab('chat');
      chat.set({ messages: s.s.messages });
      await new Promise(res => setTimeout(res, 400));
      screen = document.querySelector('.chat-inner')?.innerText || '';
      note = document.querySelectorAll('.chat-summary').length;
      chat.cutTo(2); // regenerate an answer from before the summary: the model gets those messages back in full
    }
    const cut = chat ? chat.s.messages.map(m => [m.content, !!m._hidden, m._meta || '']) : null;
    if (chat) { chat.set({ messages: saved || [] }); showTab('agent'); }
    return { first: before[0].content, same: JSON.stringify(before) === JSON.stringify(after.slice(0, 2)), last: after[2].content.map(b => b.text).join('\n'),
      cloud: cloud.messagesForModel()[0].content, stamp: sentAt(t1), sys: /starts with the time it was sent/.test(sys), model, screen, note, cut };
  });
  assert(r.first === `[${r.stamp}] hi` && /\d:\d\d/.test(r.stamp), 'a local model sees the time a message was sent: ' + JSON.stringify(r));
  assert(r.same && r.last.startsWith('[') && r.last.endsWith('and now?'), 'older messages read the same after a new one: ' + JSON.stringify(r));
  assert(r.cloud === 'hi' && r.sys, 'cloud models get no stamp; the local prompt says what the stamp is: ' + JSON.stringify(r));
  assert(!r.model.includes('My dog is Biscuit.') && r.model.includes('Summary of the earlier part') && r.model.includes('capital of Peru'), 'the model gets the summary, not the hidden messages: ' + r.model);
  assert(r.screen.includes('My dog is Biscuit.') && r.screen.includes('Lima.') && r.note === 1, 'summarized messages stay on the Chat screen with one note: ' + JSON.stringify(r));
  assert(JSON.stringify(r.cut) === JSON.stringify([['My dog is Biscuit.', false, ''], ['Nice!', false, '']]), 'cutting back before the summary restores those messages: ' + JSON.stringify(r.cut));
});

const errs = logs.filter(l => /pageerror|\[error\]/.test(l) && !/404|Failed to load resource/.test(l));
if (errs.length) console.log('console errors:\n' + errs.slice(0, 20).join('\n'));
await browser.close();
stopServer();
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
