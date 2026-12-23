# Ai Agent — architecture and decisions

Offline-first AI agent environment for iPhone Duo (A20 Pro, ~12 GB RAM, 256 GB, 7.6" inner 1878x2670 + 5.4" outer
1398x2034, iOS 27, Safari WebGPU). Shipped first as a home-screen web app (PWA) in `ai-agent/` of the spintest repo,
served by GitHub Pages at `/spintest/ai-agent/`. A native app comes later and reuses the same Hub layout.

## User decisions (from the Q&A)

- Device: iPhone Duo 256 GB. Only an iPhone (no Mac/PC). Web app now, native later.
- UI: five tabs: Agent (Claude Code style), Code (Cursor style), Chat (Grok style), Studio (models/training), Hub
  (files/memory/skills/tools/RAG). Original name "Ai Agent", own icon, no third-party branding.
- Layout: both adaptive panes (unfolded = two panes) and a single-pane option.
- Permissions: switchable modes Ask / Accept edits / Plan / Auto (+ per-tool always-allow rules).
- Agent tools: everything (files + shell, JS + Python, vision + voice, web) plus Linux VM, iOS Shortcuts, browser agent,
  office/media files.
- Training: LoRA/QLoRA, from scratch, RL (GRPO/DPO), dataset studio, no hard caps but a memory/time estimator,
  pause/resume checkpoints, GPU offload (Colab notebook, HF Jobs, RunPod, Modal, companion PC script).
- Cloud models optional (user API keys): Anthropic, OpenAI, xAI, Gemini, OpenRouter, Groq, Mistral, DeepSeek, custom.
- Web access: all of: cloud model native web search, r.jina.ai reader/search, user proxy URL (Cloudflare Worker).
- Folder hierarchy: global Hub + per-project `.hub/` overrides (Claude Code style).
- One complete drop, polished and tested.

## Runtime layout

```
ai-agent/
  index.html, manifest.webmanifest, sw.js, icons/
  src/            app code (plain ES modules, no build step)
  vendor/         pre-bundled third-party ESM (built by build/vendor.mjs with esbuild)
  build/          vendor build script + package.json (node_modules ignored)
  tests/          playwright + unit tests (run from build/)
  docs/
```

- UI: Preact 10 + htm (no JSX build). State in small observable stores (`src/core/store.js`).
- Storage: OPFS. Everything user-visible lives under OPFS `/Hub`. Small settings mirrored in IndexedDB? No: settings are
  files in `Hub/settings/*.json`; API keys in `Hub/settings/secrets.json` (local only, never exported by default).
- Service worker (`sw.js`):
  - precaches the app shell; network-first for app files when online so updates land, cache fallback offline;
  - serves `./hub/<path>` URLs straight from OPFS (with Range), so every engine (WebLLM, wllama, transformers.js,
    Pyodide, v86, ffmpeg) loads files from the Hub without duplicating them in Cache Storage;
  - injects COOP/COEP (`require-corp`) on app responses for cross-origin isolation (SharedArrayBuffer for wllama
    threads, Pyodide, v86, onnxruntime threads). Cross-origin fetches use CORS, which COEP allows.
- Workers: `src/workers/forge.worker.js` (training/inference engine), `pyodide.worker.js`, `sandbox` iframe for RunJS
  (opaque origin, no storage access), VM worker.

## Hub layout (OPFS `/Hub`)

```
Hub/
  README.md
  models/
    llm/<id>/          manifest.json + engine files (mlc / gguf / onnx / safetensors)
    vision/ speech/ tts/ embeddings/
    adapters/<name>/   adapter_model.safetensors + adapter_config.json (PEFT compatible)
  memory/
    MEMORY.md          always loaded into the agent context
    facts/ people/ episodes/   one markdown file per memory, YAML front matter
  skills/<name>/SKILL.md (+ files)   progressive disclosure, Skill tool
  tools/<name>/tool.json + tool.js   custom tools run in sandbox
  agents/<name>.md      subagent definitions (front matter: name, description, tools, model)
  commands/<name>.md    custom slash commands ($ARGUMENTS)
  hooks/hooks.json      PreToolUse / PostToolUse / UserPromptSubmit / Stop (JS snippets)
  knowledge/<collection>/docs/ + index/   RAG
  datasets/<name>/ data.jsonl + meta.json
  training/runs/<run>/ config.json, log.jsonl, checkpoints/
  chats/<id>.json       conversations (agent, chat, code panel)
  runtimes/ pyodide/ linux/ ffmpeg/   runtimes (Linux installs on first launch; Python and ffmpeg on first use)
  settings/ settings.json, secrets.json, permissions.json, mcp.json
  workspace/<project>/  user projects; each may have AGENT.md and .hub/{skills,agents,commands,memory}
  trash/
```

## Model engines

| Engine | Files | Use |
| --- | --- | --- |
| WebLLM (MLC, WebGPU) | `mlc-chat-config.json`, `ndarray-cache.json`, shards, model lib `.wasm` | fastest local chat/agent |
| wllama (llama.cpp WASM, CPU threads) | `.gguf` | any GGUF from HF |
| transformers.js (ONNX, WebGPU/WASM) | `config.json`, `onnx/*.onnx`, tokenizer | embeddings, Whisper STT, TTS, vision, small LLMs |
| Forge (own WebGPU engine) | `config.json`, `*.safetensors`, `tokenizer.json` | training and inference of trained models |
| Cloud | API | optional |

All engines implement `src/models/llm.js` `chat({messages, tools, signal, onToken})` returning
`{text, toolCalls, usage, stop}`. Local tool calling uses Hermes/Qwen `<tool_call>{json}</tool_call>` prompting with a
tolerant parser; cloud uses native tool APIs.

**Prompts for local models** (`agent/context.js` `buildSystemPrompt`, `compact` = local): llama.cpp keeps what it
has read and, for the next message, only reads from the first token that differs (for Qwen3.5-style models, from a
context checkpoint near the end of the previous prompt). An iPhone's GPU reads about 45 tokens a second (Qwen3.5 2B),
so the prompt's start must not change between messages: the date is given without the time of day (it changed every
minute), and the agent's folder listing is the one from when the session started in that folder (`session._snap`).
Measured in Chromium (Qwen3.5 2B, CPU): a Chat message a minute after the first read 1408 tokens before, 22 after.
The **Chat tab** (`kind: 'chat'`) gets a short prompt (identity, date and network, user memory, chat mode) and no
TodoWrite: its tools are Recall and Memory (plus web search with DeepSearch), so the agent's sections on files,
skills and coding only slowed every first message (1390 → 685 tokens). The agent on a local model already uses the
`core` tool profile (15 tools with short descriptions). `tests/agent.mjs` checks both.

**Message times** (`session.messagesForModel`): since a local model's prompt has no time of day, each user message
reaches it with the time it was sent in front ("[Sat, Dec 12, 5:42 PM] …", from `_t`, set in `send`), and the
prompt says what the brackets are. A message keeps its time, so what the model already read never changes. Cloud
models get the time in the system prompt as before.

**Long conversations** (`session.maybeCompact`, `compact`): when the conversation reaches 80% of the model's context
(estimated at 3.6 characters a token), the model summarizes everything before the last exchange. The Chat tab gets a
chat summary prompt (what the user said about themselves and others, what was asked and answered); the agent keeps
the work-oriented one, which now also asks for those facts. A small model's summary can still miss things (Qwen3 0.6B
dropped every fact with the old prompt), so the user's own messages from that part go with the summary word for word,
shortened to fit 20% of the context (`fitSaid`: an equal share each; if too many, the first and latest stay), and
are carried into later summaries (`_said`). For a local model, the conversation it summarizes is cut to fit its
context with room for the summary (about 3.2 characters a token, 40% less and again if the engine says it was too
long). The summarized messages stay in the session, marked `_hidden`: the screen still shows them, the model gets the
summary instead (a note in Chat shows it). Regenerating or rewinding to a message before the summary brings those
messages back in full (`cutTo`). MEMORY.md is in every system prompt, so nothing in it is ever summarized away.
Measured in Chromium on the CPU, 4096-token context: Qwen3.5 2B read 2196 tokens and wrote 444 for the summary (its
summary kept the user's facts), then read the new prompt in full once (1857 tokens); the next message read 197.
`tests/model-load.mjs` 9i runs a scaled-down case (2048 tokens) with Qwen3 0.6B.

### Downloads (`src/models/downloader.js`)

- Models download one after another (the first one is usable sooner, and they share the same link). Inside a model,
  small files (MLC shards) go three at a time.
- Files of 150 MB or more download in 64 MB pieces over 4 connections at once. Hugging Face serves one request at
  roughly 55-80 MB/s; four at once reach 150-230 MB/s (measured in Chromium and with curl from a data center), so a
  fast link is no longer capped by one request. A link slower than one request's cap gains nothing, and Safari may
  carry the four requests over one HTTP/2 connection, so the gain on the phone depends on the network.
- Pieces are written in place through a sync access handle in `opfs-writer.worker.js` (`vfs.openRandomWriter`, ops
  `openAt`/`writeAt`/`flush`/`close`). `createWritable` can't be used: it writes to a swap file that only becomes the
  file on close (lost if iOS closes the app), and a file can't have several writers. The file gets its full length
  up front, so a full disk shows at once ("Not enough free space…").
- The manifest records a piece map (`pieces`: `'1'` = done) and how far each unfinished piece got (`partial`:
  `{piece: position}`), saved every 3 s. The map is saved before the file is given its full length, so a file's size
  never says how much of it is there; the map does. A batch (4 MiB) is written before the position moves past it.
- At launch (`restorePending({resumeInterrupted: true})` in `main.js`), a download the app was closed under (manifest
  status `downloading`) continues by itself from those positions; a paused or failed one (`partial`) waits as paused,
  showing what is on disk.
- A server that ignores Range (200 instead of 206) gets the file over one connection (`fetchFile`), as before. A file
  that an older version started on one connection keeps its bytes: they become whole pieces plus one partial piece.
- Cancel waits for the download to stop and close its file before removing the folder.
- `tests/downloads.mjs` checks all of this against Hugging Face, with the network throttled to 25 MB/s and the page
  crashed (`Page.crash`) mid-download, and compares SHA-256 with Hugging Face's.

### Updating cached engine files

`asset-manifest.json` lists the "engines" (vendor files cached on first use or by the offline setup step) with a
content hash per file (`hashes`, written by `build/release.mjs`). The service worker keeps them in
`ai-agent-engines-v2` across versions. It stores each one with an `X-Aia-Hash` header: the hash of the bytes actually
received. When a new version activates, `pruneEngines` drops entries whose hash differs from the manifest, and drops
the old `-v1` cache, whose entries had no hash. Previously engine files were never refreshed: a phone kept running an
old `vendor/wllama.mjs` after the app itself updated. The offline setup step counts as done only while every engine is
cached at the current hash, so after an update it re-fetches just the changed files.

### Loading large GGUF models (wllama)

- **Memory a model needs** (`catalog.memNeedGB`; seen on an iPhone Duo: Qwen3.5 4B UD-Q4_K_XL, 2.91 GB, read to the
  end with all 33 layers on the GPU, then iOS closed the app): the GPU holds the whole file (2.90 GB of WebGPU
  buffers); llama.cpp keeps the input layer's vocabulary table on the CPU (0.50 GB); with tied embeddings the output
  layer is a second copy of that table on the GPU, read through a `read_buf` of its size (0.52 GB of WebAssembly
  memory, which never shrinks). So a model needs the file + `extraGB` (2× the table when tied, else the biggest GPU
  tensor) + the KV cache (full-attention layers × KV heads × (key + value length) × 2 bytes per token of context, plus
  a window's worth for sliding-window layers) + llama.cpp's compute buffers and the engine (`catalog.computeGB`).
  `models/local/gguf-info.js` reads these from a file's header (kept in the manifest as `gguf.mem`, with `heads` and
  `ctxTrain`); the catalog carries them for its files (`mem`, measured from their headers), scaled by the table's
  quantization for a repo's other files. No wllama setting moves the table (no tensor overrides), so the copies stay
  until the engine itself changes.
- **Compute buffers** (`catalog.computeGB`): Safari's WebGPU offers no `subgroups`, so llama.cpp reports "Flash
  Attention not supported, set to disabled" on an iPhone's GPU, and then reserves one layer's attention scores for a
  512-token batch: 512 × heads × 4 bytes per token of context on the GPU, plus the mask (2 KB a token) on the CPU.
  Measured for Qwen3.5 2B (8 heads) with Chromium's software GPU and its subgroup features hidden (which reproduces
  the iPhone's 176 + 32 MiB at 8K exactly): 328 + 48 MiB at 16K, 632 + 80 at 32K; at 64K the KV cache (768 MiB) and
  the buffers didn't fit the software GPU. The estimate is 0.13 GB (engine) + 0.042 GB + context × (512 × (4 × heads
  + 6) + 2048) bytes on iOS (0.35 GB at 8K for Qwen3.5 2B, what the estimate used before), and 0.35 GB + 2 KB a
  token past 8K elsewhere (with flash attention, measured: about 1 KB a token on each side), and on the CPU after the
  GPU failed a model (`registry.memNeedFor`). On iOS this moves Qwen3 1.7B, Qwen2.5 Coder 3B (*Tight fit*), Llama 3.2
  3B and SmolLM3 3B (now *Probably too big*) up by 0.1 to 0.3 GB.
- **Context size** (Studio → Models → *Context*, `registry.setContextSize`, `contextChoices`): the manifest's
  `context` is llama.cpp's `n_ctx` and the window `session.maybeCompact` summarizes at. The menu offers 4K to 64K up
  to `ctxTrain`, each with `memNeedFor(m, n)` and its fit rating; a size rated too big asks first. Setting it lets a
  loaded model go, so the next message loads it with the new size. For local models the user's words kept with a
  summary are capped at 3000 tokens, so a big window doesn't make the prompt after a summary huge. A catalog model
  too big at 8K that fits at 4K is tagged *Fits with 4K context* (`FitTag`), and `loadRisk` gives the biggest smaller
  size that fits (`fitsAt`), which the warning before loading names (on iOS, Qwen3.5 4B Q4_K_M: 3.48 GB at 8K, 3.19
  GB at 4K).
- **Memory test** (`memory-test.html`, `src/probe/memory-test.js`, `probe/fills.js`, `core/mem-test.js`, Studio →
  Memory): a page of its own (the app's engines don't count against it) fills memory in 64 MB steps: GPU storage
  buffers filled by a compute shader, or CPU blocks of random 16 KB pages (the system compresses repeated or empty
  pages). Diagnostic kinds (Studio → Memory → More tests) look for where a model load's memory goes: *upload* fills
  GPU buffers by 32 MB `writeBuffer`s from a shared `WebAssembly.Memory`, as the engine does; *wasm* grows a shared
  memory with a 4 GB maximum, the engine's kind; *app* runs the GPU fill inside the app (`runTest` in place, progress
  in the panel) to show what the app itself holds. They never change model ratings; `memTestSummary` lists their
  latest limits for load reports, and crash reports say what else was in memory (`alsoInMemory`). Each step is
  saved to localStorage before the next. Ends: *closed* (the system ended the page: the next page to open, the test
  page or the app, finds the run still marked running and finishes it with the last saved step), *refused* (an
  out-of-memory error), *lost* (GPU device lost), *limit* (32 GB GPU / 16 GB CPU / 4 GB engine memory safety limit), *slow* (a step took
  over 8 s), *stopped*, *left* (pagehide or hidden). The start parameter is removed from the URL before the test runs,
  so the page iOS reopens never starts another. Why it works on iOS: WebKit charges every WebGPU buffer to the page's
  WebContent process (`setOwnerWithIdentity` in `Source/WebGPU/WebGPU/Buffer.mm`), whose limit is 1.5 GB soft / 2 GB
  hard on most iPhones and only the overall per-process limit on iPads and some phones
  (`Source/WebKit/UIProcess/MemoryFootprintMonitor.cpp`). Safari also copies each `writeBuffer` upload once more in
  the page until the GPU process takes it (`RemoteQueueProxy.cpp`), which the test avoids by filling on the GPU.
  `measuredMemory` picks: a limit the GPU test found (smallest of its last three), else one the CPU test found (unless
  a GPU run already got further), else the biggest early stop as a floor.
- **Memory a model gets** (`platform.modelMemoryGB`): the memory test's result when there is one; otherwise 3.4 GB on
  iOS (what the memory test measured on an iPhone Duo with 12 GB; most iPhones allow less), half of `deviceMemory` on other touch devices,
  `deviceMemory` (8+) on desktops. A memory test that finds the limit clears what crashes had taught. A load that succeeds raises
  it to that model's need; one that closed the app (not while starting the engine or splitting a file) lowers it to
  just under that model's need, by a quarter at most (`aia.modelMemory`). `catalog.fitRating` rates against it
  (≤ 60 % *Runs great*, ≤ 85 % *Runs well*, ≤ 100 % *Tight fit*), `catalog.startHere` marks the first agent model that
  runs well, and messages about a model that's too big name ones that fit (`catalog.suggestSmaller`).
- **Reading the file:** wllama resolves `loadModel()` even when llama.cpp fails (for example "unable to allocate CPU
  buffer"). `WllamaEngine.load` therefore captures llama.cpp's log, turns failures into plain messages, and tracks
  progress through the model file's `Blob.slice` reads. Files are read with async reads, never copied whole into
  WebAssembly memory.
- **Temporary memory on Safari** (`LOAD_HELPERS`, put before the Safari engine's code by `patchCompat`): iOS counts
  everything the page holds against one limit, and loads were closed by copies that only existed for a moment.
  llama.cpp reads each tensor in one call and wllama passed each read as one buffer, so the vocabulary table
  (0.4–1 GB) took that much again: `__aiaRead` asks for it in 16 MB pieces. Safari copies every `writeBuffer` upload
  for its GPU process until that has used it: uploads are split into 32 MB pieces, and once more than 64 MB waits,
  the next read first awaits `queue.onSubmittedWorkDone()`. The load asks for one sequence (`n_parallel: 1`; wllama's
  default is 4) and 2 context checkpoints, which each hold a copy of a Qwen3.5-style model's recurrent state
  (Qwen3.5 2B: 19 MiB per sequence). Each read's buffer (a new `ArrayBuffer` per 16 MB, from the page's
  `blob.slice().arrayBuffer()`, transferred to the worker) is released with `transfer(0)` in a timer after wllama has
  copied it (a `message` listener sees the same `fs.read_res`): JavaScriptCore frees them only at a later collection,
  and a Qwen3.5 2B load was closed with about 1 GB unaccounted for after reading 1.8 GB. Seen on the iPhone Duo
  before these: Qwen3.5 2B Q4_K_XL (1.34 GB) closed while preparing its context, 4B files two thirds into uploading.
- **One vocabulary table** (`TABLE_SHARE` in `LOAD_HELPERS`, `catalog.tableCap`, iPhone and iPad): llama.cpp keeps
  the input layer's table (`token_embd`) on the CPU. A model with tied embeddings uses it as the output layer too,
  and llama.cpp makes that a separate tensor on the GPU (`TENSOR_DUPLICATED` in `llama-model-loader.cpp`), loaded
  through a read buffer as big as the biggest GPU tensor: two more copies. `GPUAdapter.prototype.limits` is wrapped
  in the engine's worker so `maxStorageBufferBindingSize` reads just under the output layer's size
  (`__aiaBindCap`, from the file's header: `gguf-info.js` outB/otherB, kept in the manifest). ggml-webgpu then
  reports the output matmul unsupported (`ggml_backend_webgpu_device_supports_op` checks tensor sizes against that
  limit), llama.cpp falls back to the CPU buffer type for the output layer, and since the input layer's table is
  already in that buffer type's context it reuses it instead of creating a copy. WebGPU has no `offload_op`, so the
  weights never move back. Only models whose output layer is at least 256 MB and at least twice the biggest other
  tensor get it (the layers must stay on the GPU). Cost: the output matmul runs on the CPU for each generated token.
  Measured in Chromium (engine told the software GPU has f16): Qwen3.5 2B's GPU buffers 1513 → 1095 MB with the
  same 397.85 MiB on the CPU; `tests/model-load.mjs` checks the same with Qwen3 0.6B.
- **Engine memory** (`__aiaGrew`, hooked into the compat build's `growMemory`): `[aia] engine memory N MB` each time
  the engine's WebAssembly memory has grown 64 MB more (reserved size; iOS counts only the pages written).
- **GPU waits** (`WAIT_HELPER`: `__aiaRace` replaces the race in the compat build's `_emwgpuWaitAny`): ggml-webgpu
  gives every wait on the GPU (queue done, buffer map) 30 s (`WEBGPU_RUNTIME_WAIT_TIMEOUT_MS`), then `GGML_ABORT`s:
  "Queue wait timed out after 30000 ms", and wllama answers every later call with "wllama has crashed, please reload
  the module". Waits of a second or more get `GPU_WAIT_LIMIT` (5 min) instead, with `[aia] GPU still working: N s`
  every 15 s and `[aia] GPU work took N s` after 5 s. On the iPhone Duo, Qwen3.5 2B loaded and then stopped at its
  first answer (the agent's prompt, with its tools, is read in 512-token batches, and Safari compiles each GPU
  program on first use). In Chromium's software GPU every token takes 35 s of GPU work, so tests could never get an
  answer on the GPU path before.
  A wait also ends as soon as Safari loses the device (`__aiaLost`, from `device.lost`; `[aia] GPU lost while the
  engine waited for it: …`): on the iPhone the device was lost ("destroyed") at the first wait of an answer and the
  engine then waited the full 5 minutes for a GPU that never answered (Safari also stopped offering an adapter until
  the app was opened again). The answer's error then says "Safari stopped the phone's GPU (device lost: …)".
- **One GPU batch at a time** (Safari on iOS, `GPU_ONE`, `oneSubmit`): [WebKit bug
  311598](https://bugs.webkit.org/show_bug.cgi?id=311598), filed by ggml-webgpu's author: on iOS Safari the queue
  can stop answering with more than one command buffer in flight; WebKit suggested one command buffer, or a few ms
  of work in each. This llama.cpp build submits all of a graph's batches (64 GPU programs each) without waiting
  (`max_inflight_batches = UINT32_MAX`). The app can't change that without a new engine build, so the worker does it:
  `createCommandEncoder` returns a recorder (the compat build only uses `beginComputePass`, `setPipeline`,
  `setBindGroup`, `dispatchWorkgroups`, `end`, `copyBufferToBuffer` and `finish`); `submit` queues the recording; each
  is replayed into a real encoder and submitted once `onSubmittedWorkDone` says the one before is done, so one real
  command buffer exists at a time. `writeBuffer` (data copied: the engine reuses its memory), `destroy`,
  `mapAsync` and the engine's own `onSubmittedWorkDone` wait their turn behind the queued batches. A batch that
  takes 1 s or more is cut in two from then on (down to 8 programs; the cut pass gets the same pipeline and bind
  groups again), one under 50 ms doubles back up to 64. It starts after the load (`{__aiaOne:1}` posted to the
  worker), so loads run as before; the attempt line says ", one GPU batch at a time", the log says
  "[aia] GPU: one batch at a time…", any batch of 2 s or more ("[aia] GPU batch took N s (K steps)"), and how many
  batches each long wait took. Measured in Chromium (software GPU, Qwen3 0.6B, 8-program batches): the same greedy
  text as without it, 74 batches per token, 6% slower. `catalog.GPU_FIX` is 2 for this, so models that were moved to
  the CPU by a GPU failure try the GPU again.
- **Answer speed in the report:** each answer adds `--- answer on the GPU: N prompt tokens read in X s, M written in
  Y s (Z a second) ---` to the model's log (from llama.cpp's `timings` in the last chunk), so **Copy details** after
  a slow answer says whether reading the prompt or writing the answer took the time. The model card offers **Copy
  details** while the model is loaded too: `registry.loadReport` then uses the live engine's log
  (`wllama.reportLines`: the last 120 lines plus the key lines before them) and says where it runs
  (`engine.where`: "on the GPU, one batch at a time", "on the CPU").
- **An answer that stops the engine** (`WllamaEngine.guard` around `chat`, `complete` and `embed`, `answerFailure`):
  llama.cpp's last word comes as plain output before the abort ("…/ggml-webgpu.cpp:4636: ggml_webgpu: Device error!
  Reason: 2, Message: Error while parsing WGSL…"); the sink keeps it as `engine.fatal` and keeps such lines, the
  GPU's state and warnings in the log after a load (other lines stop there). The error names the cause in those
  words, the worker is ended, and `engine.onDead` (set by `registry.getEngine`) drops the engine and puts the error
  and the log in the model's status, so the next message loads it again and **Copy details** works on the model card
  and under the answer (`err.reportRef` → session `errorRef` → `ui/model-report.js`). When the GPU was the cause and
  the file fits the CPU limit, the manifest gets `gpuFailed: {why, v}`, later loads use the CPU and the model card
  says "runs on the CPU" (`v` is `catalog.GPU_FIX`, bumped when an update changes the GPU path, so the GPU is tried
  again then). The first fatal line is
  kept (the GPU errors after it say "… is invalid due to a previous error"); llama.cpp's "timed out after 30000
  ms" is reported with the time the app actually waited. While the GPU works for 15 s or more before the first word,
  the answer's status line says "GPU working on it… N s" (`engine.onBusy`, from the `[aia] GPU still working` lines).
- **A GPU error while loading** (llama.cpp runs the model once at the end of a load): the attempt is marked
  `gpuFault` (whichever way wllama reported the abort) and the load goes on on the CPU when the file fits there,
  instead of retrying the GPU with one thread. Each attempt only hears its own engine (`attemptNo`): one GPU error
  aborts an engine several times, and the stopped engine's late messages used to stop the next attempt too.
- **Where the weights go:** on the GPU they live in WebGPU buffers. Without a usable GPU device they all go on the
  CPU side, which WebAssembly caps at 4 GB, so files over ~3.2 GB never retry on the CPU.
- **When iOS closes the app mid-load:** `registry.getEngine` keeps a marker in `localStorage` (`aia.loadingModel`)
  while a model loads, rewritten on every progress update, engine log line and file read (`engine.onTrace`) with the
  progress text, the last file read and the last 25 engine log lines. `pagehide` clears it, so only a kill leaves it behind. On the next launch
  `checkLoadCrash` moves it into the model's manifest (`loadCrashed`, `loadCrashes`, `lastCrash: {at, tail}`) and the
  notice says where it stopped: "when it reserved 5.56 GB of memory for the model" (the file is too big for the
  phone; seen on an iPhone with Qwen3.5 9B at 4 bits), "at 62% of reading it into memory (3.45 GB of 5.56 GB)", or
  "at 40% of preparing it for this phone" for the one-time split. A flagged model is never loaded by a background caller (chat, code
  completion): only after Load → "Try anyway" (`allowLoadAfterCrash`). A successful load clears the flags.
- **Engine start-up watchdog:** wllama only logs a crash of its worker (for example a failed shared-memory
  reservation or a pthread worker that never starts), so a load could wait forever at 0%. `WllamaEngine.load`
  follows the stages in wllama's and llama.cpp's log ("Starting the model engine…", "Opening the model…",
  "Setting up the GPU…", "Reading the model…" for the headers, "Reserving memory for the model… X of N GB" while
  llama.cpp allocates the buffers for all the weights at once, then real % while weights are read). The reserve
  stage lasts until the first read after the "… model buffer size" lines: llama.cpp lists the CPU buffer before the
  GPU's. The Safari engine's code is prefixed with `GPU_TRACE`, which wraps `GPUDevice.createBuffer` and
  `GPUQueue.writeBuffer` and logs "[aia] GPU buffer …" / "[aia] GPU upload …" through wllama's worker messages, and
  watches each device (`GPUAdapter.requestDevice`): "[aia] GPU device lost: …" and the first "[aia] GPU error: …"
  lines. Each stage shows elapsed seconds. A worker error fails the load at once. No engine start within 45 s, or no
  progress past opening the model within 2 min, also fails it. Fallbacks: one thread, with no pthread workers
  (remembered in `aia.wllama.hints` once it works), then the CPU if the model fits. Cancel terminates the worker.
- **No GPU after all** (seen on the iPhone: Qwen3.5 4B, 2.91 GB, "CPU model buffer size = 2766 MiB" with no layers
  offloaded, then iOS closed the app 2 GB into reading the weights; earlier loads had "offloaded 33/33 layers"):
  - when the GPU was asked for but llama.cpp lists a CPU buffer of half the model or more and no "offloaded N/M
    layers to GPU" line, it got no GPU device. A model over the CPU limit is stopped right there, before its weights
    are read ("llama.cpp couldn't use the phone's GPU this time …"), after one more try on the GPU;
  - that second try runs the Safari engine without `GPU_TRACE`. If the GPU works then, the trace was in its way:
    `noGpuTrace` is remembered in `aia.wllama.hints` and the trace stays off on that device;
  - the CPU limit is 1.4 GB on Safari's engine (`cpuModelLimit()`; 3.2 GB elsewhere), also for the CPU fallback
    after a failed GPU load, which used to load a 2.9 GB model on the CPU and get the app closed;
  - `GPU_TRACE` also logs whether the engine got a GPU: "[aia] GPU adapter found" / "[aia] GPU device ready", or
    "[aia] GPU adapter: none" / "… request failed: …" (that reason goes into the message);
  - reports keep the key lines (attempts, GPU, buffers, warnings) from before the last 120 lines, and the crash
    marker keeps them too ("Key engine lines:"): the last 25 lines alone were the tokenizer's.
  - This test browser's Safari engine finds an adapter but never requests a device (its software GPU has no
    shader-f16), so `tests/model-load.mjs` covers the stop and the untraced retry there. Its sections 9e and 9f tell
    the engine the GPU has f16 and turn the shaders to f32, so the GPU path loads and answers there too.
- **A load that stops moving** (seen on the iPhone: 72% for minutes while a download ran): wllama reads the model on
  the page with `File.slice().arrayBuffer()` and hands the bytes to the engine, so a read that never answers, or an
  engine waiting on a GPU that is gone, freezes the load without an error. Now:
  - while the weights are read, after 10 s without new data the line says "· waiting N s";
  - each read is tracked; one that takes over 20 s (+1 s per 50 MB) is started again from a fresh `File` (up to
    3 times), logged as "[aia] reading … took over N s; reading it again";
  - a lost GPU device stops the load with "the phone's GPU stopped while loading it (…)" and no CPU retry (the CPU
    copy would need as much memory);
  - the report (Copy details, and the crash marker) ends with where the load was and whether a read was waiting for
    storage or the engine had all it asked for ("--- stopped at 72% (…). No read waiting for storage. The last one
    (…) finished N s ago …").
- **Choosing the build:** wllama uses its main build (64-bit memory, JSPI) when it thinks both are supported, and its
  compat build otherwise. Its Memory64 check only creates a `Memory({address:'i64'})`. Safari 27 accepts that, yet
  can't compile Memory64 code, so iPhones got the main build and failed with "Memory64 is not enabled".
  `build/vendor.mjs` patches the check to also `WebAssembly.validate` a minimal Memory64 module. As a safety net, an
  engine abort that mentions Memory64 sets `globalThis.__wllamaNoMemory64` (remembered in `aia.wllama.hints`) and
  retries with the compat build. Engine aborts ("Aborted(…)") fail the attempt at once instead of waiting for the
  watchdog.
- **GGUF files over 2 GB on Safari** (seen on the iPhone: Qwen3.5 4B UD-Q4_K_XL, 2.91 GB, on the GPU, failed with
  "unexpectedly reached end of file" after a read "at -1", with 2.00 GB read). The compat build is 32-bit:
  - llama.cpp's file position there can't go past 2,147,483,647 bytes: for data further into one file it asks for
    position -1 (0xFFFFFFFF), the read comes back empty, and the load fails;
  - its GGUF reader also sums one file's tensor sizes in a `size_t`, so one file with more than 4 GB of tensor data
    fails ("tensor … size overflow, cannot accumulate size").
  So `WllamaEngine.modelFiles` gives the compat build a single file over 2.0 GB (`SPLIT_OVER`) as llama.cpp
  gguf-split parts of about 1 GB, made on the fly by `virtualParts` in `models/local/gguf-split.js`: each part is a
  `File` of a new header plus a `Blob.slice` of the original's tensor data, so nothing is copied or written and it
  takes well under a second. Parts are named `name-00001-of-0000N.gguf`; the first carries all metadata; every part
  carries `split.no`, `split.count` and `split.tensors.count`, with tensor offsets rebased to the part. A read
  started again (see "A load that stops moving") rebuilds its part from a fresh `File`. `virtualParts` checks that
  the bytes where the second part's header meets the original's data read back right; if not (a browser that can't
  read such combined files), `splitGGUF` writes the parts out once instead ("Preparing this model for this phone…"):
  the manifest's `gguf.files` becomes the part list, `gguf.splitFrom` records the original name, and the original is
  deleted only after every part has been written and size-checked; Cancel, or running out of space, removes the
  parts and keeps the original. If the compat build still gets one big file (it was picked only after a Memory64
  failure), the message says the file is fine and to load it again, instead of "delete it".
- **Memory addresses past 2 GB on Safari's build:** its file-read call (`_wllama_js_file_read`) gets the file position
  and the destination address as 32-bit numbers that JavaScript reads as signed. A model held in CPU memory past
  2 GB then stalled with the next read (a 2.91 GB model at 72%, on the iPhone and here). `patchCompat` makes that
  call read them as unsigned (`>>> 0`). The iPhone doesn't put models that big in CPU memory anymore (see "No GPU
  after all"), but `tests/big-model.mjs` loads its 2.91 GB file on the CPU this way, once read whole (it fails at
  2 GB, as on the iPhone) and once as parts (it loads and answers).
- **Safari's compat build** reserves shared WebAssembly memory with a 4 GB maximum. `patchCompat` rewrites the glue to
  fall back to 2 GB, then 1 GB, if that reservation fails.
- **Copy details** (model card, after a failed or stopped load, and under an answer that stopped the engine): `registry.loadReport` combines the model, what the
  browser offers (isolation, threads, JSPI, shared-memory limits, WebGPU adapter and limits) and the engine log. It is
  copied to the clipboard and saved to `/logs/model-load.txt`.
- **Crash detection:** `registry.getEngine` writes a localStorage marker while loading. A marker found at startup
  means iOS closed the app (usually out of memory): the model is flagged `loadCrashed`, the user is told, and
  `ui/load-guard.js` asks before loading it (or any "Probably too big" model) again.

## Forge engine (training)

Files in `src/forge/`:
- `gpu.js`: device with the adapter's max limits, a buffer pool, a ring of uniform slots, and batched command encoding.
  Frees are deferred until submit. CPU-emulated adapters are detected, which disables split-K.
- `kernels.js` / `ops.js`: WGSL kernels and their wrappers.
  - Matmul: tiled 64×64, strided and batched (covers NN/NT/TN and GQA), plus split-K for long-K/small-output products.
  - GEMV: 16 rows × 4 lanes.
  - Row ops: RMSNorm fwd/bwd, causal softmax fwd/bwd, fused cross-entropy (per-row coefficients so SFT, DPO and GRPO
    share one kernel).
  - Others: RoPE (rotate-half; inverse for backward), SwiGLU fwd/bwd, embedding gather plus atomic-CAS scatter-add,
    AdamW, sum of squares.
  - Weights stay f32 for compute but can be stored as packed f16 (`unpack2x16float`, no shader-f16 needed) or NF4 with
    per-64 scales (QLoRA).
- `model.js`: Llama-family transformer (Llama 2/3 incl. llama3 RoPE scaling, SmolLM2, Mistral, Qwen2 biases, Qwen3
  QK-norm).
  - Training: activation checkpointing (keeps only each layer's input and recomputes in backward), hand-written
    backward per layer, chunked LM head/cross-entropy.
  - Inference: a KV cache with prefix reuse.
  - Parameters are named with HF/PEFT tensor names.
- `tokenizer.js`: HF tokenizers via transformers.js (chat templates), a streaming detokenizer, and a byte-level BPE
  trainer for from-scratch models.
- `data.js`: dataset shapes → labeled sequences. Assistant-only masking via template prefixes; packing for text.
- `rewards.js`: built-in GRPO rewards. Custom JavaScript rewards run in the sandbox iframe via the main thread.
- `host.js`: loading, generation, evaluation, benchmark, the training loop and exports.
  - Loop: LR warmup + cosine, gradient accumulation, clipping, checkpoints every N steps, resume, eval/samples.
  - SFT/pretrain/scratch: token-averaged CE.
  - DPO: −log σ(β·Δ) with reference log-probs precomputed (adapters off).
  - GRPO: group sampling, normalized advantages, k3 KL to the adapters-off reference.
- `export.js`: PEFT adapter config, HF→GGUF names (Q/K permutation for the llama arch), GGUF v3 writer (F32/F16/Q8_0,
  llama.cpp tokenizer metadata, chat template, llama3 `rope_freqs`).
- `client.js` + `src/workers/forge.worker.js`: the engine runs in a worker (main-thread fallback when workers lack
  WebGPU). `ForgeChatEngine` lets the model registry chat with Forge models.
- `jobs.js`: run records, the live-progress store, the memory/time estimator (measured GFLOPS), and
  start/pause/resume/export.
- `offload.js`: one generated Unsloth/TRL `train.py` for Colab (.ipynb), HF Jobs (REST API), RunPod/Modal (zip) and a
  companion FastAPI server.

Verification:
- Kernels vs JS references (`tests/forge-kernels.mjs`).
- Whole-model forward, KV cache and every parameter's gradient vs finite differences on tiny Llama/Qwen2/Qwen3
  (`tests/forge-model.mjs`).
- End to end on SmolLM2-135M, with merged/GGUF exports checked in Forge and llama.cpp (`tests/forge-train.mjs`).

## First-run setup

`src/core/setup.js` installs everything once, automatically, a few seconds after the first launch:
- **Steps:** offline engine cache (service worker), Linux VM (install + first boot), Python with numpy/pandas/matplotlib,
  ffmpeg, and the MiniLM search model.
- **Chat models:** never downloaded automatically; the user picks them in Studio → Models. A one-time cleanup
  removes an unfinished Qwen3 4B download started by an earlier version (a finished one is kept).
- **Records:** each finished step is recorded in settings (`setup.steps`) and never repeats; a failed step is retried
  on the next launch, and the run waits for `online` when offline.
- **UI:** `src/ui/setup-bar.js` shows progress (bar above the tabs plus a checklist sheet).
- **Settings:** the Settings card can turn it off or reinstall anything missing (`runSetup({force:true})` checks real
  presence instead of the flags).
- **Linux:** once it is set up, jsh runs unknown commands in the VM (`linuxEnabled`), re-quoting arguments.

## Shell runtimes

- `src/shell/jsh.js`: POSIX-like shell over the Hub (pipes, redirects, globbing, coreutils-style commands).
- `src/runtimes/python.js`: Pyodide in a worker. `pip install` uses the Pyodide distribution, plus micropip.
- `src/runtimes/git.js`: isomorphic-git over an OPFS `fs.promises` adapter. Network goes through the user's proxy or
  the isomorphic-git CORS proxy; tokens come from Settings → Keys.
- `src/runtimes/linux.js`: Alpine Linux (official x86 *virt* ISO, SHA-256 verified) in v86, driven over the serial
  console with exit-status markers. A snapshot after first boot makes later starts take seconds. `--put`/`--get`
  move files between the Hub and the VM. The Alpine mirror sends no CORS headers, so the official ISO ships with the
  app (`ai-agent/runtimes/alpine.iso` + `alpine.json` with its SHA-256). On first launch `autoSetup()` copies it into the Hub
  and then `prepare()` boots it once in the background, saves the snapshot (~140 MB), and stops the VM again. This
  is skipped under automation or after the user removed Linux; the install also waits while offline or in Data
  Saver. A snapshot that can't be restored (bad header, other emulator version) is discarded and replaced by a fresh
  boot. The
  fallbacks are the user's proxy, a direct download, or importing an ISO file.

## Testing environment notes

- Headless Chromium here has WebGPU via SwiftShader (no shader-f16, 1 GB max binding). No WebKit available.
- Network allowlist (env "spintest"): huggingface.co + LFS/Xet hosts, cdn.jsdelivr.net, dl-cdn.alpinelinux.org,
  github.com (+ release hosts), r.jina.ai, s.jina.ai, npm, PyPI.
