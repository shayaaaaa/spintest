// What loading a GGUF file costs in memory beyond the file itself, from its header (for catalog.memNeedGB):
// - extraGB: llama.cpp keeps the input layer's vocabulary table (token_embd) on the CPU while the GPU holds the
//   rest. A model with tied embeddings uses that table as its output layer too, so the GPU gets its own copy, read
//   through a buffer of the same size: two more copies of the table. Otherwise the biggest GPU tensor (the output
//   layer) goes through that buffer.
// - kv: KV cache bytes per token of context (full-attention layers); swa: fixed bytes for sliding-window layers.
// - embP, tied: the table's size in parameters, to scale the estimate to other quantizations of the same model.
// - heads: attention heads (the compute buffers grow with them, catalog.computeGB); ctxTrain: the context it was
//   trained for (the most the context setting offers).
// - outB: bytes of the output layer's weights (the table itself when tied); otherB: the biggest other tensor. On the
//   iPhone the output layer stays in CPU memory (catalog.tableCap), and then only otherB goes through that buffer.
// A model split into part files is read from all of their headers.
import { readHeader } from './gguf-split.js';

const INT = { 0: 'getUint8', 1: 'getInt8', 2: 'getUint16', 3: 'getInt16', 4: 'getUint32', 5: 'getInt32', 6: 'getFloat32', 7: 'getUint8' };
const SIZE = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };

function reader(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const one = (type, at) => {
    if (type in INT) return v[INT[type]](at, true);
    if (type === 10 || type === 11) return Number(v.getBigUint64(at, true));
    if (type === 12) return v.getFloat64(at, true);
    if (type === 8) { const n = Number(v.getBigUint64(at, true)); return new TextDecoder().decode(bytes.subarray(at + 8, at + 8 + n)); }
    return undefined;
  };
  // A KV record's value: numbers, strings, or arrays of numbers (as used for per-layer head counts).
  return (kv) => {
    if (!kv) return undefined;
    if (kv.type !== 9) return one(kv.type, kv.vstart);
    const et = v.getUint32(kv.vstart, true), n = Number(v.getBigUint64(kv.vstart + 4, true));
    if (!(et in SIZE) || n > 4096) return undefined;
    return Array.from({ length: n }, (_, i) => one(et, kv.vstart + 12 + i * SIZE[et]));
  };
}

export async function ggufMemInfo(fileOrParts) {
  const files = Array.isArray(fileOrParts) ? fileOrParts : [fileOrParts];
  const hdrs = [];
  for (const f of files) hdrs.push({ f, ...(await readHeader(f)) });
  const { h, bytes } = hdrs[0];
  const value = reader(bytes);
  const byKey = new Map(h.kvs.map(k => [k.key, k]));
  const arch = value(byKey.get('general.architecture'));
  const get = (k, d) => value(byKey.get(`${arch}.${k}`)) ?? d;
  // Tensor sizes, from where each one's data starts to where the next one's does (in its own file).
  const size = new Map();
  let emb = null;
  for (const { f, h: hh } of hdrs) {
    const sorted = [...hh.tensors].sort((a, b) => a.offset - b.offset);
    const dataBytes = f.size - hh.dataStart;
    sorted.forEach((t, i) => size.set(t.name, (i + 1 < sorted.length ? sorted[i + 1].offset : dataBytes) - t.offset));
    emb ||= hh.tensors.find(t => t.name === 'token_embd.weight');
  }
  const tied = !size.has('output.weight');
  let extra = 0, otherB = 0;
  for (const [name, b] of size) if (name !== 'token_embd.weight' && name !== 'output.weight' && b > otherB) otherB = b;
  const outB = size.get(tied ? 'token_embd.weight' : 'output.weight') || 0;
  if (tied) extra = 2 * (size.get('token_embd.weight') || 0);
  else extra = Math.max(outB, otherB);
  // KV cache per token: each attention layer keeps K and V (16-bit) for its KV heads.
  const n = get('block_count', 0), heads = get('attention.head_count', 1), embd = get('embedding_length', 0);
  const kvHeads = get('attention.head_count_kv', heads);
  const kl = get('attention.key_length', Math.floor(embd / (Array.isArray(heads) ? Math.max(...heads) : heads))), vl = get('attention.value_length', kl);
  let layers = Array.from({ length: n }, (_, i) => (Array.isArray(kvHeads) ? kvHeads[i] || 0 : kvHeads) * (kl + vl) * 2);
  const every = get('full_attention_interval');          // Qwen3.5: every 4th layer attends; the others are recurrent
  if (every) layers = layers.map((b, i) => ((i + 1) % every === 0 ? b : 0));
  let swa = 0;
  const window = get('attention.sliding_window');
  if (window && /^gemma3/.test(arch)) {                    // Gemma 3: 5 of 6 layers (Gemma 3n: 4 of 5) see a window only
    const pattern = arch === 'gemma3n' ? 5 : 6, own = n - (get('attention.shared_kv_layers', 0) || 0);
    const mine = layers.slice(0, own);
    swa = mine.filter((_, i) => (i + 1) % pattern !== 0).reduce((a, b) => a + b, 0) * window;
    layers = mine.filter((_, i) => (i + 1) % pattern === 0);
  }
  return {
    extraGB: +(extra / 1e9).toFixed(3), embP: emb ? emb.dims.reduce((a, b) => a * b, 1) : 0, tied,
    kv: layers.reduce((a, b) => a + b, 0), swa, outB, otherB,
    heads: Array.isArray(heads) ? Math.max(...heads) : heads, ctxTrain: get('context_length', 0) || undefined,
  };
}
