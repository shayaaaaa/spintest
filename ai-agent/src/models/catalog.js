// Curated starting points (all verified on Hugging Face). The Studio can also search and download any repo.
// sizeGB = download size. Tool use: "native" = trained for tool calling.
// mem = what loading it costs beyond the file (models/local/gguf-info.js; measured from each file's header).
import { env } from '../core/platform.js';

export const GGUF_CATALOG = [
  { name: 'Qwen3 4B Instruct 2507', repo: 'unsloth/Qwen3-4B-Instruct-2507-GGUF', file: 'Qwen3-4B-Instruct-2507-Q4_K_M.gguf', sizeGB: 2.5, params: '4B', context: 8192, mem: { extraGB: 0.638, embP: 388956160, tied: true, kv: 147456, swa: 0, heads: 32, ctxTrain: 262144 }, tags: ['agent', 'tools', 'recommended'], blurb: 'Best all-round on-device agent model. Strong tool use and coding.' },
  { name: 'Qwen3 4B Thinking 2507', repo: 'unsloth/Qwen3-4B-Thinking-2507-GGUF', file: 'Qwen3-4B-Thinking-2507-Q4_K_M.gguf', sizeGB: 2.5, params: '4B', context: 8192, mem: { extraGB: 0.638, embP: 388956160, tied: true, kv: 147456, swa: 0, heads: 32, ctxTrain: 262144 }, tags: ['reasoning', 'tools'], blurb: 'Thinks step by step before answering. Slower, better at math and logic.' },
  { name: 'Qwen3.5 4B', repo: 'unsloth/Qwen3.5-4B-GGUF', file: 'Qwen3.5-4B-Q4_K_M.gguf', sizeGB: 2.7, params: '4B', context: 8192, mem: { extraGB: 1.043, embP: 635699200, tied: true, kv: 32768, swa: 0, heads: 16, ctxTrain: 262144 }, tags: ['agent', 'tools', 'reasoning'], blurb: 'Newest Qwen generation, strong reasoning. On an iPhone it only just fits, if at all, even with the app keeping one copy of its large vocabulary: Qwen3.5 2B is the safe choice there.' },
  { name: 'Qwen3.5 2B', repo: 'unsloth/Qwen3.5-2B-GGUF', file: 'Qwen3.5-2B-Q4_K_M.gguf', sizeGB: 1.3, params: '2B', context: 8192, mem: { extraGB: 0.834, embP: 508559360, tied: true, kv: 12288, swa: 0, heads: 8, ctxTrain: 262144 }, tags: ['agent', 'fast', 'tools'], blurb: 'Newest Qwen generation, small and quick. The Qwen3.5 that fits on an iPhone.' },
  { name: 'Qwen3 1.7B', repo: 'unsloth/Qwen3-1.7B-GGUF', file: 'Qwen3-1.7B-Q4_K_M.gguf', sizeGB: 1.1, params: '1.7B', context: 8192, mem: { extraGB: 0.511, embP: 311164928, tied: true, kv: 114688, swa: 0, heads: 16, ctxTrain: 40960 }, tags: ['fast', 'tools'], blurb: 'Fast agent and chat model with thinking mode.' },
  { name: 'Qwen3 0.6B', repo: 'unsloth/Qwen3-0.6B-GGUF', file: 'Qwen3-0.6B-Q4_K_M.gguf', sizeGB: 0.4, params: '0.6B', context: 8192, mem: { extraGB: 0.255, embP: 155582464, tied: true, kv: 114688, swa: 0, heads: 16, ctxTrain: 40960 }, tags: ['tiny', 'tools'], blurb: 'Tiny and very fast. Good for autocomplete, titles and simple tasks.' },
  { name: 'Qwen3 8B', repo: 'unsloth/Qwen3-8B-GGUF', file: 'Qwen3-8B-Q4_K_M.gguf', sizeGB: 5.0, params: '8B', context: 4096, mem: { extraGB: 0.511, embP: 622329856, tied: false, kv: 147456, swa: 0, heads: 32, ctxTrain: 40960 }, tags: ['large', 'tools'], blurb: 'Smartest model that fits; slower and uses most of the memory.' },
  { name: 'Qwen2.5 Coder 7B', repo: 'unsloth/Qwen2.5-Coder-7B-Instruct-GGUF', file: 'Qwen2.5-Coder-7B-Instruct-Q4_K_M.gguf', sizeGB: 4.7, params: '7B', context: 4096, mem: { extraGB: 0.447, embP: 544997376, tied: false, kv: 57344, swa: 0, heads: 28, ctxTrain: 32768 }, tags: ['code', 'large'], blurb: 'Strong code model for the Code tab.' },
  { name: 'Qwen2.5 Coder 3B', repo: 'unsloth/Qwen2.5-Coder-3B-Instruct-GGUF', file: 'Qwen2.5-Coder-3B-Instruct-Q4_K_M.gguf', sizeGB: 1.9, params: '3B', context: 8192, mem: { extraGB: 0.511, embP: 311164928, tied: true, kv: 36864, swa: 0, heads: 16, ctxTrain: 32768 }, tags: ['code'], blurb: 'Good code model, balanced speed.' },
  { name: 'Qwen2.5 Coder 1.5B', repo: 'unsloth/Qwen2.5-Coder-1.5B-Instruct-GGUF', file: 'Qwen2.5-Coder-1.5B-Instruct-Q4_K_M.gguf', sizeGB: 1.0, params: '1.5B', context: 8192, mem: { extraGB: 0.383, embP: 233373696, tied: true, kv: 28672, swa: 0, heads: 12, ctxTrain: 32768 }, tags: ['code', 'fast'], blurb: 'Fast code completion (ghost text) in the editor.' },
  { name: 'Gemma 3 4B (vision)', repo: 'unsloth/gemma-3-4b-it-qat-GGUF', file: 'gemma-3-4b-it-qat-Q4_0.gguf', mmproj: 'mmproj-F16.gguf', sizeGB: 3.2, params: '4B', context: 8192, mem: { extraGB: 1.101, embP: 671252480, tied: true, kv: 20480, swa: 121634816, heads: 8, ctxTrain: 131072 }, tags: ['vision', 'chat'], blurb: 'Sees images and photos. Great writing and multilingual chat.' },
  { name: 'Gemma 3 1B', repo: 'unsloth/gemma-3-1b-it-GGUF', file: 'gemma-3-1b-it-Q4_K_M.gguf', sizeGB: 0.8, params: '1B', context: 8192, mem: { extraGB: 0.642, embP: 301989888, tied: true, kv: 4096, swa: 11534336, heads: 4, ctxTrain: 32768 }, tags: ['fast', 'chat'], blurb: 'Small, friendly chat model.' },
  { name: 'Gemma 3n E2B', repo: 'unsloth/gemma-3n-E2B-it-GGUF', file: 'gemma-3n-E2B-it-Q4_K_M.gguf', sizeGB: 3.0, params: '5B (2B active)', context: 8192, mem: { extraGB: 0.604, embP: 536870912, tied: true, kv: 8192, swa: 16777216, heads: 8, ctxTrain: 32768 }, tags: ['chat'], blurb: 'Efficient mobile-first model from Google.' },
  { name: 'Llama 3.2 3B', repo: 'unsloth/Llama-3.2-3B-Instruct-GGUF', file: 'Llama-3.2-3B-Instruct-Q4_K_M.gguf', sizeGB: 2.0, params: '3B', context: 8192, mem: { extraGB: 0.646, embP: 394002432, tied: true, kv: 114688, swa: 0, heads: 24, ctxTrain: 131072 }, tags: ['chat', 'tools'], blurb: 'Meta Llama 3.2, solid general assistant.' },
  { name: 'Llama 3.2 1B', repo: 'unsloth/Llama-3.2-1B-Instruct-GGUF', file: 'Llama-3.2-1B-Instruct-Q4_K_M.gguf', sizeGB: 0.8, params: '1B', context: 8192, mem: { extraGB: 0.431, embP: 262668288, tied: true, kv: 32768, swa: 0, heads: 32, ctxTrain: 131072 }, tags: ['fast'], blurb: 'Small Llama for quick tasks.' },
  { name: 'Phi-4 mini', repo: 'unsloth/Phi-4-mini-instruct-GGUF', file: 'Phi-4-mini-instruct-Q4_K_M.gguf', sizeGB: 2.5, params: '3.8B', context: 8192, mem: { extraGB: 1.008, embP: 614596608, tied: true, kv: 131072, swa: 0, heads: 24, ctxTrain: 131072 }, tags: ['reasoning'], blurb: 'Microsoft Phi-4 mini: math and reasoning.' },
  { name: 'SmolLM3 3B', repo: 'unsloth/SmolLM3-3B-GGUF', file: 'SmolLM3-3B-Q4_K_M.gguf', sizeGB: 1.9, params: '3B', context: 8192, mem: { extraGB: 0.431, embP: 262668288, tied: true, kv: 73728, swa: 0, heads: 16, ctxTrain: 65536 }, tags: ['reasoning', 'tools'], blurb: 'Open-data model with dual thinking mode.' },
  { name: 'DeepSeek R1 Distill 1.5B', repo: 'unsloth/DeepSeek-R1-Distill-Qwen-1.5B-GGUF', file: 'DeepSeek-R1-Distill-Qwen-1.5B-Q4_K_M.gguf', sizeGB: 1.1, params: '1.5B', context: 8192, mem: { extraGB: 0.191, embP: 233373696, tied: false, kv: 28672, swa: 0, heads: 12, ctxTrain: 131072 }, tags: ['reasoning'], blurb: 'Small reasoning model (long chains of thought).' },
  { name: 'LFM2 1.2B', repo: 'LiquidAI/LFM2-1.2B-GGUF', file: 'LFM2-1.2B-Q4_K_M.gguf', sizeGB: 0.7, params: '1.2B', context: 8192, mem: { extraGB: 0.22, embP: 134217728, tied: true, kv: 12288, swa: 0, heads: 32, ctxTrain: 128000 }, tags: ['fast', 'tools'], blurb: 'Very fast on phones, good at tool calls.' },
  { name: 'Qwen2.5-VL 3B (vision)', repo: 'ggml-org/Qwen2.5-VL-3B-Instruct-GGUF', file: 'Qwen2.5-VL-3B-Instruct-Q4_K_M.gguf', mmproj: 'mmproj-Qwen2.5-VL-3B-Instruct-Q8_0.gguf', sizeGB: 2.8, params: '3B', context: 8192, mem: { extraGB: 0.511, embP: 311164928, tied: true, kv: 36864, swa: 0, heads: 16, ctxTrain: 128000 }, tags: ['vision'], blurb: 'Reads screenshots, documents and photos.' },
  { name: 'SmolVLM2 2.2B (vision)', repo: 'ggml-org/SmolVLM2-2.2B-Instruct-GGUF', file: 'SmolVLM2-2.2B-Instruct-Q4_K_M.gguf', mmproj: 'mmproj-SmolVLM2-2.2B-Instruct-Q8_0.gguf', sizeGB: 1.7, params: '2.2B', context: 8192, mem: { extraGB: 0.083, embP: 100925440, tied: false, kv: 196608, swa: 0, heads: 32, ctxTrain: 8192 }, tags: ['vision', 'fast'], blurb: 'Small, quick image understanding.' },
];

// Bases for training in the Forge engine (safetensors, Llama/Qwen architectures).
export const TRAIN_CATALOG = [
  { name: 'SmolLM2 135M Instruct', repo: 'HuggingFaceTB/SmolLM2-135M-Instruct', params: 135e6, blurb: 'Fastest to fine-tune; good for experiments and learning.' },
  { name: 'SmolLM2 360M Instruct', repo: 'HuggingFaceTB/SmolLM2-360M-Instruct', params: 362e6, blurb: 'Small but capable; full fine-tune or LoRA.' },
  { name: 'Qwen2.5 0.5B Instruct', repo: 'Qwen/Qwen2.5-0.5B-Instruct', params: 494e6, blurb: 'Strong small base; LoRA fine-tunes in minutes.' },
  { name: 'Qwen3 0.6B', repo: 'Qwen/Qwen3-0.6B', params: 596e6, blurb: 'Qwen3 with thinking; great for GRPO experiments.' },
  { name: 'Llama 3.2 1B Instruct', repo: 'unsloth/Llama-3.2-1B-Instruct', params: 1.24e9, blurb: 'Llama base for LoRA/QLoRA.' },
  { name: 'Qwen2.5 1.5B Instruct', repo: 'Qwen/Qwen2.5-1.5B-Instruct', params: 1.54e9, blurb: 'LoRA comfortable, QLoRA recommended.' },
  { name: 'SmolLM2 1.7B Instruct', repo: 'HuggingFaceTB/SmolLM2-1.7B-Instruct', params: 1.71e9, blurb: 'QLoRA recommended.' },
  { name: 'Qwen3 1.7B', repo: 'Qwen/Qwen3-1.7B', params: 2.03e9, blurb: 'QLoRA; slow but works on the Duo.' },
  { name: 'Llama 3.2 3B Instruct', repo: 'unsloth/Llama-3.2-3B-Instruct', params: 3.21e9, blurb: 'QLoRA only, short sequences; or offload to a GPU.' },
  { name: 'Qwen3 4B', repo: 'Qwen/Qwen3-4B', params: 4.02e9, blurb: 'QLoRA with short context; offload recommended.' },
];

// transformers.js models for speech, embeddings, vision and small ONNX LLMs.
export const ONNX_CATALOG = [
  { name: 'MiniLM L6 (embeddings)', repo: 'Xenova/all-MiniLM-L6-v2', kind: 'embeddings', sizeGB: 0.023, blurb: 'Fast English embeddings for RAG and memory search. Default.' },
  { name: 'BGE small (embeddings)', repo: 'Xenova/bge-small-en-v1.5', kind: 'embeddings', sizeGB: 0.034, blurb: 'Better English retrieval quality.' },
  { name: 'EmbeddingGemma 300M', repo: 'onnx-community/embeddinggemma-300m-ONNX', kind: 'embeddings', sizeGB: 0.2, blurb: 'Multilingual, highest quality embeddings.' },
  { name: 'Whisper tiny (English)', repo: 'onnx-community/whisper-tiny.en', kind: 'speech', sizeGB: 0.05, blurb: 'Fast English speech-to-text.' },
  { name: 'Whisper base', repo: 'onnx-community/whisper-base', kind: 'speech', sizeGB: 0.08, blurb: 'Multilingual speech-to-text.' },
  { name: 'Whisper small', repo: 'onnx-community/whisper-small', kind: 'speech', sizeGB: 0.25, blurb: 'Most accurate; slower.' },
  { name: 'Kokoro 82M (voice)', repo: 'onnx-community/Kokoro-82M-v1.0-ONNX', kind: 'tts', sizeGB: 0.09, blurb: 'Natural text-to-speech voices.' },
  { name: 'SmolVLM 256M (vision)', repo: 'HuggingFaceTB/SmolVLM-256M-Instruct', kind: 'vision', sizeGB: 0.25, blurb: 'Tiny image description model; lets any LLM "see" via captions.' },
  { name: 'SmolVLM 500M (vision)', repo: 'HuggingFaceTB/SmolVLM-500M-Instruct', kind: 'vision', sizeGB: 0.5, blurb: 'Better image descriptions.' },
  { name: 'Qwen3 0.6B (ONNX)', repo: 'onnx-community/Qwen3-0.6B-ONNX', kind: 'llm', sizeGB: 0.5, blurb: 'Runs on the ONNX engine; alternative to GGUF.' },
];

// The quantization in a GGUF file name: "Qwen3.5-4B-Q4_K_M.gguf" → { name: 'Q4_K_M', bits: 4 },
// "Qwen3.5-9B-UD-IQ2_M.gguf" → { name: 'UD-IQ2_M', bits: 2 }. null if the name doesn't say.
export function quantOf(file = '') {
  const base = String(file).split('/').pop().replace(/\.gguf$/i, '').replace(/-\d{5}-of-\d{5}$/, '');
  const m = /(?:^|[-_.])((?:UD-)?(?:I?Q\d(?:_[A-Z0-9]+)*|BF16|F16|F32|MXFP4(?:_MOE)?))$/i.exec(base);
  if (!m) return null;
  const name = m[1].toUpperCase();
  const q = /^(?:UD-)?I?Q(\d)/.exec(name);
  const bits = q ? +q[1] : name === 'F32' ? 32 : /F16$/.test(name) ? 16 : /MXFP4/.test(name) ? 4 : null;
  return { name, bits };
}
export function quantLabel(file) { const q = quantOf(file); return q ? `${q.name}${q.bits ? ` (${q.bits}-bit)` : ''}` : ''; }

// Bytes per parameter of the vocabulary table in a file of this quantization: llama.cpp's quantizer stores it as Q6_K
// in most files, Q8_0 in Q8_0 files, and unquantized in F16/BF16/F32 files.
const tableBytes = (file) => { const q = quantOf(file)?.name || ''; return /F32/.test(q) ? 4 : /F16/.test(q) ? 2 : /Q8/.test(q) ? 1.0625 : 0.8203; };

// The output layer kept in CPU memory (Safari's engine on an iPhone or iPad, models/local/wllama.js LOAD_HELPERS):
// the GPU is told it can't bind a tensor as big as the output layer, so llama.cpp keeps that layer in CPU memory,
// and a model with tied embeddings then uses the input layer's vocabulary table for it instead of a second copy.
// tableCap gives that limit for a model (0: not worth it, or it would also push the layers' own tensors off the GPU).
// outB/otherB come from the file's header (gguf-info.js); for other files they are estimated.
export const TABLE_SHARE_MIN = 256e6;
// Bumped when an update changes Safari's GPU path in llama.cpp: a model the GPU failed while answering (gpuFailed in
// its manifest, WllamaEngine.answerFailure) runs on the CPU until then, and tries the GPU again after.
export const GPU_FIX = 2; // 2: one GPU batch at a time on iOS (wllama.js GPU_ONE)
export const gpuFailedNow = (m) => m?.gpuFailed?.v === GPU_FIX;
export const sharesTableHere = () => !!(env.get().ios || globalThis.__aiaShareTable);
const tensorFacts = (sizeGB, mem, file) => ({
  outB: mem?.outB ?? (mem?.tied === false && mem?.extraGB != null ? mem.extraGB * 1e9 : mem?.embP ? mem.embP * tableBytes(file) : 0),
  otherB: mem?.otherB ?? sizeGB * 1e9 * 0.01,
});
export function tableCap(sizeGB, mem, file = '', min = globalThis.__aiaShareTableMin ?? TABLE_SHARE_MIN) {
  const { outB, otherB } = tensorFacts(sizeGB, mem, file);
  if (!(outB >= min)) return 0;
  const cap = Math.floor((outB - 1048576) / 4) * 4; // just under the output layer
  return otherB * 2 <= cap ? cap : 0;
}

// Memory (GB) that loading a GGUF model with llama.cpp in the browser takes. Measured on an iPhone with Qwen3.5 4B
// (UD-Q4_K_XL, 2.91 GB): the GPU held the whole file (2.90 GB), the CPU 0.50 GB more for the vocabulary table, and the
// table went through a 0.52 GB read buffer for the GPU's copy; iOS closed the app before the context was even made.
// So: the file + mem.extraGB (the table's extra copies, see gguf-info.js) + the KV cache for `context` tokens
// + llama.cpp's compute buffers (computeGB) + the engine. Without `mem` (a file not in the catalog), rough guesses
// stand in. Where the output layer stays in CPU memory (tableCap) the table isn't copied, and only the biggest other
// tensor goes through the read buffer.
export function memNeedGB(sizeGB, context = 8192, mem = null, file = '', { shareTable = sharesTableHere(), noFlash = noFlashHere() } = {}) {
  let extra;
  if (shareTable && tableCap(sizeGB, mem, file)) extra = tensorFacts(sizeGB, mem, file).otherB / 1e9;
  else if (mem?.extraGB != null) extra = mem.extraGB;
  else if (mem?.embP) extra = (mem.tied ? 2 : 1) * mem.embP * tableBytes(file) / 1e9;
  else extra = 0.25 + 0.1 * sizeGB;
  let kv;
  if (mem?.kv != null) kv = (mem.kv * context + (mem.swa || 0)) / 1e9;
  else { const p = sizeGB * 1.8; kv = (p > 6 ? 0.14 : p > 3 ? 0.1 : 0.06) * context / 1024; }
  return sizeGB + extra + kv + computeGB(context, mem, noFlash);
}

// llama.cpp's compute buffers and the engine. They grow with the context. Safari's WebGPU has no subgroups, so
// llama.cpp turns flash attention off on an iPhone's GPU, and then the GPU keeps a whole layer's attention scores for
// a 512-token batch: 512 × heads × 4 bytes per token of context, plus about 6 bytes × 512 more; the CPU keeps the mask
// (2 KB a token). Measured for Qwen3.5 2B (8 heads) on Safari's engine without subgroups: 176 + 32 MiB at 8K tokens,
// 328 + 48 at 16K, 632 + 80 at 32K (the same 176 + 32 an iPhone reported). With flash attention (other browsers, and
// llama.cpp on the CPU) they grow by about 2 KB a token. 0.13 GB is the engine's own share (0.35 GB in all at 8K for
// Qwen3.5 2B on an iPhone, the figure the estimate used before).
export const noFlashHere = () => !!env.get().ios;
export function computeGB(context = 8192, mem = null, noFlash = noFlashHere()) {
  if (!noFlash) return 0.35 + Math.max(0, context - 8192) * 2048 / 1e9;
  return 0.13 + 0.042 + context * (512 * (4 * (mem?.heads || 16) + 6) + 2048) / 1e9;
}

// The catalog's memory facts for a file of a catalog repo: exact for the catalog's own file, scaled for its other
// quantizations (same model, so same table and KV cache).
export function catalogMem(repo, file = '') {
  const e = GGUF_CATALOG.find(m => m.repo === repo);
  if (!e?.mem) return null;
  return String(file).split('/').pop() === e.file ? e.mem : { ...e.mem, extraGB: undefined };
}
const needOf = (m) => memNeedGB(m.sizeGB, m.context, m.mem, m.file);

// usableGB: what this device lets a model use (platform.modelMemoryGB).
export function fitRating(needGB, usableGB) {
  if (needGB <= usableGB * 0.6) return { label: 'Runs great', cls: 'ok' };
  if (needGB <= usableGB * 0.85) return { label: 'Runs well', cls: 'ok' };
  if (needGB <= usableGB) return { label: 'Tight fit', cls: 'warn' };
  return { label: 'Probably too big', cls: 'err' };
}

// Catalog chat models that run well in usableGB, the same family as `like` first (e.g. a Qwen3.5 for a Qwen3.5 that
// didn't fit), then the biggest.
const family = (name) => String(name).toLowerCase().split(/[\s_-]/)[0];
const paramsOf = (m) => parseFloat(m.params) || 0;
export function modelsThatFit(usableGB, like = '') {
  return GGUF_CATALOG
    .filter(m => !m.tags.some(t => ['vision', 'code', 'tiny', 'large'].includes(t)) && needOf(m) <= usableGB * 0.85)
    .sort((a, b) => (family(b.name) === family(like)) - (family(a.name) === family(like)) || paramsOf(b) - paramsOf(a));
}
// "Qwen3.5 2B (1.3 GB) or Qwen3 1.7B (1.1 GB)": for messages that ask for a smaller model.
export function suggestSmaller(usableGB, like = '') {
  const [a, b] = modelsThatFit(usableGB, like).filter(m => family(m.name) !== family(like) || !like || paramsOf(m) < parseFloat(/(\d+(?:\.\d+)?)B/i.exec(like)?.[1] || 99));
  return [a, b].filter(Boolean).map(m => `${m.name} (${m.sizeGB} GB)`).join(' or ');
}
// The model to start with on this device: the first agent model in the catalog that runs well here.
export function startHere(usableGB) {
  return GGUF_CATALOG.find(m => m.tags.includes('agent') && needOf(m) <= usableGB * 0.85) || null;
}
