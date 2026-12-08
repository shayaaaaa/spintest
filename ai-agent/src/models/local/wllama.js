// llama.cpp in WebAssembly (wllama 3): runs any GGUF with WebGPU offload, native tool calling via Jinja templates,
// reasoning, vision (mmproj) and embeddings. Safari uses the compat build (no JSPI/Memory64) from vendor/.
import * as vfs from '../../core/vfs.js';
import { StreamSplitter } from './toolcall.js';
import { blocks, toolResultText, base64ToBytes } from '../content.js';
import { fmtBytes } from '../../core/util.js';

let mod = null, compatCode = null;
const load = async () => (mod ||= await import('../../../vendor/wllama.mjs'));
const vendorUrl = (p) => new URL('../../../vendor/' + p, import.meta.url).href;

// logSink(level, line) receives llama.cpp's own log lines (errors included), so failed loads can be detected:
// wllama resolves loadModel() even when llama.cpp reports "failed to load model".
export async function createWllama(logSink) {
  const { Wllama } = await load();
  const fwd = (lvl) => (...a) => logSink(lvl, a.map(x => typeof x === 'string' ? x : x?.message || String(x)).join(' '));
  const logger = logSink ? { debug: () => {}, log: fwd('info'), info: fwd('info'), warn: fwd('warn'), error: fwd('error') } : undefined;
  const w = new Wllama({ default: vendorUrl('wllama/wllama.wasm') }, { suppressNativeLog: !logSink, allowOffline: true, ...(logger ? { logger } : {}) });
  try {
    compatCode ||= await (await fetch(vendorUrl('wllama/compat/wllama.js'))).text();
    w.setCompat({ wasm: vendorUrl('wllama/compat/wllama.wasm'), worker: { code: compatCode } });
  } catch (e) { console.warn('wllama compat assets unavailable', e); }
  return w;
}

// The CPU path of llama.cpp in the browser keeps the whole model in WebAssembly memory, which is capped at 4 GB.
// Models bigger than this can only run on the GPU.
export const CPU_MODEL_LIMIT = 3.2e9;
const gb = (n) => fmtBytes(n);

// Turns llama.cpp's log lines into a message a person can act on.
function explainLoadFailure(lines, { name, bytes, gpu }) {
  const text = lines.join('\n');
  const onCpu = /assigned to device CPU|unable to allocate CPU buffer|CPU buffer/i.test(text);
  if (/insufficient memory|unable to allocate|failed to allocate|out of memory|OOM/i.test(text)) {
    if (onCpu && bytes > CPU_MODEL_LIMIT) return `${name} (${gb(bytes)}) is too big to run here: ${gpu ? "the GPU couldn't be used for it, and" : ''} the browser's CPU memory for models is limited to about 4 GB. Pick a smaller version (a 4B model, or a 3-bit file of this one).`;
    return `Not enough memory to load ${name} (${gb(bytes)}). Pick a smaller version (a 4B model, or a 3-bit file of this one), or close other apps and try again.`;
  }
  if (/unknown model architecture|unsupported/i.test(text)) return `${name} uses a model type this version of llama.cpp doesn't support.`;
  return `${name} could not be loaded: the file looks incomplete or damaged, or isn't a model llama.cpp can read. Delete it and download it again, or pick another file.`;
}

function toOAI(system, messages, vision) {
  const out = [];
  if (system) out.push({ role: 'system', content: system });
  for (const m of messages) {
    const bl = blocks(m.content);
    if (m.role === 'assistant') {
      const text = bl.filter(b => b.type === 'text').map(b => b.text).join('');
      const calls = bl.filter(b => b.type === 'tool_use').map(b => ({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }));
      out.push(calls.length ? { role: 'assistant', content: text || null, tool_calls: calls } : { role: 'assistant', content: text });
      continue;
    }
    for (const b of bl) if (b.type === 'tool_result') out.push({ role: 'tool', tool_call_id: b.tool_use_id, content: (b.is_error ? 'Error: ' : '') + toolResultText(b.content) });
    const parts = [];
    for (const b of bl) {
      if (b.type === 'text') parts.push({ type: 'text', text: b.text });
      else if (b.type === 'image') parts.push(vision ? { type: 'image', data: base64ToBytes(b.source.data).buffer } : { type: 'text', text: '[an image was attached, but this model cannot see images]' });
    }
    if (parts.length) out.push({ role: 'user', content: parts.every(p => p.type === 'text') ? parts.map(p => p.text).join('\n') : parts });
  }
  return out;
}

export class WllamaEngine {
  constructor(manifest) { this.m = manifest; this.w = null; }

  async load(onProgress, { embeddings = false, nCtx } = {}) {
    const dir = `/models/${this.m.kind}/${this.m.id}`;
    const files = [];
    for (const f of this.m.gguf.files) files.push(await vfs.getFile(`${dir}/${f}`));
    if (this.m.gguf.mmproj) files.push(await vfs.getFile(`${dir}/${this.m.gguf.mmproj}`));
    const name = this.m.name || this.m.id;
    const bytes = files.reduce((a, f) => a + f.size, 0);
    // Real progress: llama.cpp reads the model through Blob.slice, so track how far into the files it has got.
    let read = 0, lastReport = 0;
    const report = (force) => {
      const now = performance.now();
      if (!force && now - lastReport < 250) return;
      lastReport = now;
      const frac = Math.min(1, read / bytes);
      onProgress?.({ text: `Loading model into memory… ${Math.round(frac * 100)}% (${gb(read)} of ${gb(bytes)})`, progress: 0.05 + 0.9 * frac });
    };
    for (const f of files) {
      let maxEnd = 0;
      f.slice = (a, b, c) => { if (b > maxEnd) { read += Math.min(b, f.size) - maxEnd; maxEnd = Math.min(b, f.size); report(); } return Blob.prototype.slice.call(f, a, b, c); };
    }
    const lines = [];
    const sink = (lvl, line) => { if (lvl !== 'info' || /device|offload|buffer|memory|failed|error/i.test(line)) { lines.push(line); if (lines.length > 200) lines.shift(); } };
    const attempt = async (gpuLayers) => {
      lines.length = 0; read = 0;
      this.w = await createWllama(sink);
      const params = { n_ctx: nCtx || this.m.context || 4096, jinja: true, embeddings, n_gpu_layers: gpuLayers, warmup: false, log_level: 2 };
      if (this.m.adapter) params.lora_adapters = [{ path: this.m.adapter, scale: 1 }];
      try { await this.w.loadModel(files, params); }
      catch (e) { lines.push(String(e.message || e)); }
      if (lines.some(l => /failed to load model|error loading model|unable to allocate|insufficient memory|failed to allocate/i.test(l)) || !this.w.isModelLoaded?.()) {
        try { await this.w.exit(); } catch {}
        this.w = null;
        const err = new Error(explainLoadFailure(lines, { name, bytes, gpu: gpuLayers > 0 }));
        err.log = lines.slice(-30);
        throw err;
      }
    };
    onProgress?.({ text: 'Loading model into memory…', progress: 0.05 });
    const gpu = !!navigator.gpu && this.m.gpu !== false;
    if (!gpu && bytes > CPU_MODEL_LIMIT) throw new Error(`${name} (${gb(bytes)}) needs the GPU, which isn't available here, and is too big for the browser's CPU memory (about 4 GB). Pick a smaller version.`);
    try { await attempt(gpu ? (this.m.gpuLayers ?? 99999) : 0); }
    catch (e) {
      // Retry on the CPU only when the model can actually fit there.
      if (!gpu || bytes > CPU_MODEL_LIMIT) throw e;
      onProgress?.({ text: 'GPU load failed, using CPU…', progress: 0.05 });
      await attempt(0);
      this.cpuFallback = true;
    }
    report(true);
    this.vision = !!this.m.gguf.mmproj && this.w.supportInputModality?.('image');
    onProgress?.({ text: 'Ready', progress: 1 });
  }

  async chat({ system, messages, tools = [], maxTokens = 2048, temperature = 0.6, signal, onEvent = () => {}, thinking = 'auto' }) {
    const req = {
      messages: toOAI(system, messages, this.vision), stream: true, max_tokens: maxTokens, temperature, abortSignal: signal,
      cache_prompt: true, top_p: 0.95, top_k: 40,
    };
    if (tools.length) { req.tools = tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } })); req.tool_choice = 'auto'; }
    if (thinking === 'off') req.chat_template_kwargs = { enable_thinking: false };
    const splitter = new StreamSplitter(onEvent).expectTools(tools);
    const calls = [];
    let reasoning = '', finish = null, usage = { input: 0, output: 0 };
    const stream = await this.w.createChatCompletion(req);
    for await (const chunk of stream) {
      const ch = chunk.choices?.[0];
      if (chunk.usage) usage = { input: chunk.usage.prompt_tokens, output: chunk.usage.completion_tokens };
      if (chunk.timings?.predicted_per_second) usage.tps = chunk.timings.predicted_per_second;
      if (!ch) continue;
      const d = ch.delta || {};
      if (d.reasoning_content) { reasoning += d.reasoning_content; onEvent({ type: 'thinking', text: d.reasoning_content }); }
      if (d.content) splitter.push(d.content);
      for (const tc of d.tool_calls || []) {
        const i = tc.index ?? calls.length;
        if (!calls[i]) { calls[i] = { id: tc.id || 'call_' + Math.random().toString(36).slice(2, 10), name: '', args: '' }; }
        if (tc.function?.name) { calls[i].name += tc.function.name; onEvent({ type: 'tool_start', id: calls[i].id, name: calls[i].name }); }
        if (tc.function?.arguments) { calls[i].args += tc.function.arguments; onEvent({ type: 'tool_delta', id: calls[i].id, partial: tc.function.arguments }); }
      }
      if (ch.finish_reason) finish = ch.finish_reason;
    }
    if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
    const res = splitter.finish();
    const content = [];
    if (reasoning.trim()) content.push({ type: 'thinking', thinking: reasoning.trim() });
    content.push(...res.content);
    for (const c of calls.filter(Boolean)) {
      let input = {};
      try { input = c.args ? JSON.parse(c.args) : {}; } catch { input = { _invalid_json: c.args }; }
      content.push({ type: 'tool_use', id: c.id, name: c.name, input });
    }
    const hasCalls = content.some(b => b.type === 'tool_use');
    return { content, stopReason: hasCalls ? 'tool_use' : finish === 'length' ? 'max_tokens' : 'end_turn', usage };
  }

  // Raw text completion (no chat template): fill-in-the-middle ghost text in the Code tab.
  async complete({ prompt, maxTokens = 64, temperature = 0.2, stop, signal }) {
    const r = await this.w.createCompletion({ prompt, max_tokens: maxTokens, temperature, top_p: 0.9, stream: false, cache_prompt: true, abortSignal: signal, ...(stop ? { stop } : {}) });
    return r?.choices?.[0]?.text ?? '';
  }

  async embed(texts) {
    const r = await this.w.createEmbedding({ input: texts });
    return r.data.map(d => d.embedding);
  }

  async unload() { try { await this.w?.exit(); } catch {} this.w = null; }
}
