# Ai Agent

An offline AI workspace for iPhone (built and tuned for the foldable **iPhone Duo**). It's a web app you add to your Home
Screen, and it runs local models on the phone's GPU. It has five tabs:

| Tab | What it is |
| --- | --- |
| **Agent** | A Claude Code–style coding/computer agent: tools, permission modes (ask → accept edits → plan → auto), slash commands, skills, subagents, hooks, memory, checkpoints/rewind, MCP. |
| **Code** | A Cursor-style editor: file explorer, AI panel, inline edit (select → Edit), ghost-text completion, diff review, terminal (jsh, Python, git, Linux VM), live preview. |
| **Chat** | A Grok-style assistant: DeepSearch, Think, voice mode, image input, personas, thumbs up/down that become training data. |
| **Studio** | An Unsloth-Studio–style lab: download models, build datasets, **fine-tune / train from scratch / DPO / GRPO on the phone**, evaluate, and offload big jobs to a GPU. |
| **Hub** | Every model, memory, skill, tool, dataset, knowledge base, chat and project, as plain files in one folder tree. |

Unfolded, two tabs sit side by side: drag the divider to resize, and tap a pane, then a tab in the side rail, to change
what it shows. Folded, it's one tab at a time. Settings → Appearance → *Layout when unfolded* switches between two
panes and a single pane.

## Install on your iPhone

1. **Publish it** (one time). On GitHub: *Settings → Pages → Build and deployment → Deploy from a branch*, branch
   `main`, folder `/ (root)`. After a minute it's live at `https://<your-user>.github.io/<repo>/ai-agent/`.
2. On the iPhone, open that address in **Safari**.
3. Tap **Share → Add to Home Screen**. Launch it from the Home Screen icon: it opens full screen and works offline.
4. First launch: **nothing to do.** Ai Agent sets itself up in the background; a slim bar above the tabs shows the
   progress (tap it for the checklist). You can use the app meanwhile. It installs, once:
   - the app files for full offline use (65 MB)
   - the **Linux VM** (official Alpine Linux image shipped in `ai-agent/runtimes/`, 49 MB) including its one-time
     first boot. After that, any command the built-in shell doesn't have (`gcc`, `vi`, `apk`, `top`…) runs in Linux
     automatically, for you and for the agent, starting in about a second.
   - **Python** with numpy, pandas and matplotlib, and **ffmpeg** for audio/video
   - the **search model** for memory and knowledge search (23 MB)

   A notice appears when everything is installed. Then pick a chat model yourself in **Studio → Models** (nothing
   large is downloaded without you choosing it); *Qwen3 4B Instruct* (2.5 GB) is a good agent model. If the app closes or the network drops, setup continues
   by itself the next time it opens. Settings → Storage & offline → *Automatic setup* shows the status, turns it off,
   or installs anything you removed. The app also asks iOS to keep its storage, so models aren't evicted.

   Optional: **Settings → Keys** for cloud models (Anthropic, OpenAI-compatible), a Hugging Face token (private repos,
   uploads, HF Jobs) and a GitHub token (git push).
5. Keep the app in the foreground while downloading or training: iOS pauses web apps in the background. Big model
   files download as 4 parts at once (up to about three times faster on a fast connection), and a download the app was closed
   under continues by itself, from where it stopped, the next time the app opens. Training runs resume too.

**Picking a file.** Each card in Studio → Models shows its quantization, for example *Q4_K_M (4-bit)*. **Other
sizes** lists every file in that model's repository (3-bit to 16-bit) with its size and how well it fits the phone.
Sizes are in 1000-based GB, like iOS and Hugging Face.

**Memory test (Studio → Memory).** Measures how much memory this device really lets a web page use, so model
ratings rest on a measurement instead of a guess. A test page fills GPU (or CPU) memory in 64 MB steps until the
device or the browser stops it, saving each step first. iOS gives a web page no warning at its limit: it closes the
page, and Safari opens it again, so the result appears when the page is back. Every iPhone, iPad, Android device or
computer measures itself (results stay in its browser, and **Copy results** lets you compare devices). Most iPhones
cap a web page at 2 GB (GPU memory included); iPads and some phones only have the overall per-app limit, so the test
matters most there. Model ratings use the smallest of the last three results, since free memory varies with what
else is running (Apple Intelligence loads its own model now and then). **More tests** find out where memory goes
when a model loads: *Inside the app* runs the GPU test in the app itself, with everything it has running (the
difference is what the app holds); *GPU uploads* fills GPU memory the way the model engine does, by uploads from its
memory (the difference is what uploading costs); *Engine memory* fills the engine's kind of memory, a shared
WebAssembly memory (compare it with the CPU test). Model ratings use only the GPU and CPU tests. A load report
(**Copy details**) after a crash also says what else was in memory while the model loaded.

**Model size on iPhone.** iOS lets a web app use far less than the phone's memory: the memory test measured 3.4 GB
on an iPhone Duo (12 GB), GPU memory included, and without a test the app assumes that much on an iPhone. A model
needs more than its file: llama.cpp in the browser keeps the input layer's vocabulary table on the CPU, and when the
output layer uses the same table (most small models), it gives the GPU a copy of its own, read through a buffer just
as big: two more copies (1 GB for Qwen3.5 4B's 248k-word vocabulary). On an iPhone the app tells llama.cpp that the
GPU can't hold a tensor that big, so the output layer stays in CPU memory and uses the one table there (a little
slower per word): Qwen3.5 2B needs about 1.8 GB instead of 2.6 GB, and the 4B Q4_K_M about 3.5 GB, just too much.
Qwen3 4B still needs about 4.5 GB at 8k context (its KV cache is big). The memory tests found that the app itself holds
little (about 60 MB); Qwen3.5 2B still got closed after reading 1.8 GB of the file with about 1 GB unaccounted for,
the size of the read buffers not yet freed, so each one is now freed as soon as it is copied. On Safari the engine
also reads the file in 16 MB pieces, lets the GPU take each upload before reading on, keeps one conversation slot,
and reports its own memory in the load log (`[aia] engine memory …`). Studio rates every model and file
against this (*Runs great* … *Probably too big*, from each file's header), marks the one to *Start here*, asks before
loading one that's likely too big, and suggests models that fit. The budget is the memory test's result when it has
run, and adjusts to the phone: a model that loads raises it, one that closes the app lowers it. Safari's version of
llama.cpp is 32-bit and can't read past 2 GB into one file, so on iPhone a GGUF file over 2 GB is handed to it as
~1 GB parts made on the fly from that file (nothing is copied, and it takes no time). While a model loads, the bar
shows how much of it has been read. If loading fails you get a plain explanation. If iOS closes the app mid-load, the
next launch says where the load had got to (for example "when it reserved 5.56 GB of memory for the model", which
means the file is too big for the phone) and marks the model with
how often it happened. Such a model is then only loaded when you tap Load and confirm, never by chat or code
completion in the background, and **Copy details** on it includes the engine's last lines before the crash.
llama.cpp's GPU code used to give the GPU 30 seconds for any piece of work and then stop the engine for good, which
a phone's first answer can exceed (Safari prepares each GPU program the first time it runs): the app gives it 5
minutes and logs how long the GPU worked. If the engine stops while answering anyway, the error says why in
llama.cpp's own words, with **Copy details**, and your next message (or *Try again*) loads the model again; if the
GPU was the cause and the model fits in CPU memory, it runs on the CPU from then on.
Safari on iOS can stop answering when it gets more than one batch of GPU work at a time ([WebKit bug
311598](https://bugs.webkit.org/show_bug.cgi?id=311598)), and on an iPhone it lost the GPU 13 seconds into a model's
first answer. Once a model has loaded on an iPhone or iPad, the app gives Safari the GPU's work one batch at a time,
and cuts the batches smaller if one keeps the GPU busy for a second or more. If Safari loses the GPU anyway, the
answer stops at once (instead of after 5 minutes) and says so. While a model is loaded, **Copy details** on its card
in Studio → Models gives its log so far: how it loaded, whether it runs on the GPU or the CPU, and how long each
answer took to read the prompt and to write the reply.
On a local model, only the first message reads the whole prompt: the prompt's start stays the same from message to
message (no time of day, the folder listing from the start of the session), so later messages only read what is new.
The Chat tab's prompt is half the size it was. Each of your messages reaches a local model with the time you sent it,
so it knows the time of day without the prompt's start changing.

**Long chats.** When a chat fills about 80% of the model's context, the model summarizes the older part and carries
on from the summary. Your own messages from that part go with the summary word for word (shortened if there are many),
so names, places and dates you mentioned aren't lost even if the model's summary leaves them out. MEMORY.md is in
every prompt and is never summarized. The older messages stay on screen; a note marks where the summary starts. Tested
in Chromium with a long chat that started "my dog is called Biscuit, and my sister Layla lives in Toronto", plus
"favorite color is teal" in MEMORY.md: after the summary, Qwen3.5 2B answered "Biscuit is my dog, Layla lives in
Toronto, and my favorite color is teal", and Qwen3 0.6B got all three too (before this change, 0.6B's summary kept
none of them and the earlier messages disappeared from the screen). Summarizing makes one reply slow: at the iPhone
GPU's measured speed (about 45 tokens a second read, 15 written) that's roughly 2 minutes with a 4096-token context
and 4 with 8192 (reading the chat, writing the summary, then reading the new, shorter prompt). After that, messages
read only what is new again.

**Context size.** Each downloaded model has a **Context** button in Studio → Models: how many tokens of a chat it sees
at once (8K by default; 4K up to 64K, never past what the model was trained for). Each size shows what the model needs
in memory with it and how that fits the phone. The memory grows faster than the KV cache alone: Safari's WebGPU has no
subgroups, so llama.cpp can't use flash attention on an iPhone, and then it keeps a whole layer's attention scores
for every token of context. Measured for Qwen3.5 2B on Safari's engine (the same numbers an iPhone reported at 8K):

| Context | KV cache | GPU compute buffer | CPU compute buffer | More than 8K |
|---|---|---|---|---|
| 8K | 96 MB | 176 MB | 32 MB | — |
| 16K | 192 MB | 328 MB | 48 MB | 264 MB |
| 32K | 384 MB | 632 MB | 80 MB | 792 MB |
| 64K | 768 MB | about 1.2 GB | about 145 MB | about 2.1 GB |

On an iPhone with 3.4 GB for a model, Qwen3.5 2B is rated: 8K 1.8 GB, 16K 2.1 GB, 32K 2.6 GB (all fit), 64K 3.7 GB
(too big). A smaller window makes room for a bigger model: Qwen3.5 4B needs about 3.5 GB at 8K but 3.2 GB at 4K, so
the catalog marks it *Fits with 4K context*, and the warning before loading a model that's too big says which smaller
context would fit. A bigger window means a chat is summarized later, but reading a whole chat takes longer (after opening a
long chat, after the model loads again, or to summarize it): at about 45 tokens a second, a full 16K window takes
at least 6 minutes on the phone's GPU, 32K at least 12. Changing the size lets a loaded model go; the next message loads it
with the new size.

Everything is stored on the phone in the app's private storage (OPFS) under the **Hub** folder. Back it up from
Settings → Storage & offline → Export Hub (a .zip without API keys) and restore it with Import.

## The Hub

```
Hub/
  models/llm|vision|speech|tts|embeddings/<id>/   downloaded and exported models (manifest.json + files)
  models/adapters/<name>/                          LoRA adapters (PEFT format)
  memory/   MEMORY.md + facts/ people/ episodes/   what the agent remembers (markdown)
  skills/<name>/SKILL.md                           reusable instructions the agent loads when relevant
  tools/<name>/                                    custom tools (JSON schema + JS, sandboxed)
  agents/<name>.md  commands/<name>.md  hooks/     subagents, slash commands, hooks
  knowledge/<collection>/                          RAG collections (docs + hybrid BM25/embedding index)
  datasets/<name>/data.jsonl                       training data
  training/runs/<run>/                             run.json, metrics.jsonl, samples.jsonl, checkpoints/
  training/offload/                                offload job records
  chats/  workspace/<project>/  runtimes/  settings/
```

Projects can override the global Hub with their own `.hub/` folder (skills, agents, commands, memory) and an `AGENT.md`.

## Training on the phone (Studio → Train)

Forge is the app's own WebGPU training engine. It supports Llama, SmolLM2, Mistral, Qwen2/2.5 and Qwen3 architectures.

- **Methods**: SFT (LoRA, QLoRA with 4-bit NF4 base weights, or full fine-tune), continued pre-training, training a
  new model from scratch (it trains its own BPE tokenizer first), DPO preference tuning, GRPO reinforcement learning
  (built-in rewards or your own JavaScript reward function).
- **Before you start**: the estimator shows memory (weights, optimizer, activations, KV cache) against the phone's
  budget, plus time per step. That speed comes from a quick benchmark of your GPU.
- **While training**: live loss/val-loss, reward, gradient-norm and learning-rate charts, sample generations and GRPO
  rollouts. You can pause, stop, and resume from the last checkpoint.
- **After training**: try the model in the panel, then export it as a LoRA adapter (PEFT), a merged safetensors model
  (which can be trained further and chatted with in Forge), or a GGUF (q8_0/f16) that runs fastest in llama.cpp.
  Exports appear in Studio → Models and can be used as the Agent's or Chat's model.
- **Evaluate**: an A/B arena between any two models (your votes become DPO data), perplexity on a dataset, and speed.

Rough guide for the Duo: LoRA on models up to ~1.5B and QLoRA up to ~3B with short sequences. For anything bigger, use
**Offload**.

### Offload to a GPU (Studio → Offload)

The same generated Unsloth/TRL script (`train.py`) runs in four places:
- **Google Colab**: download a notebook with your data embedded, then Run all on a free T4.
- **Hugging Face Jobs**: pick a GPU. The app uploads your data to a private dataset repo, starts the job, streams logs,
  and downloads the resulting GGUF into the Hub. Needs a PRO/Team account and a write token.
- **RunPod / Modal / any CUDA machine**: a zip with `run.sh` and `modal_app.py`.
- **Companion PC**: run `ai_agent_companion.py` on your own computer and expose it over HTTPS (cloudflared, Tailscale
  Funnel or ngrok). Jobs are then sent from the phone and the GGUF is imported back.

## Tools the agent can use

Files (Read/Write/Edit/MultiEdit/Glob/Grep/LS), the jsh shell (pipes, redirects, coreutils-style commands), Python
(Pyodide, with numpy/pandas/matplotlib), sandboxed JavaScript, **git** (clone/commit/push through a CORS proxy), an
**Alpine Linux VM** (`linux <cmd>` in the terminal, or type `linux` for an interactive VM shell), web search and fetch,
documents (docx/xlsx/pptx/pdf), image and media editing (ffmpeg.wasm), iOS Shortcuts, opening URLs, the clipboard, a
browser agent, memory/recall, RAG search, the training tools (Models, Dataset, Train), subagents (Task), todos, and MCP
servers (Streamable HTTP).

## Develop

No build step for the app itself: plain ES modules + Preact/htm. Third-party libraries are pre-bundled in `vendor/`.

```bash
cd ai-agent/build
npm install --ignore-scripts      # only needed to rebuild vendor/
node vendor.mjs                   # rebuild vendor bundles
node release.mjs                  # after ANY change: updates asset-manifest.json and the service-worker version
node ../tests/serve.mjs 8080      # http://localhost:8080/ai-agent/
```

Tests use Playwright's Chromium with a software WebGPU adapter (`ai-agent/tests/`). `node tests/run.mjs` runs the fast
suites; `--all` adds the slow ones that download real models (about an hour on a CPU-emulated GPU):

| Test | Covers |
| --- | --- |
| `smoke.mjs` | service worker, cross-origin isolation, OPFS, tabs, panes |
| `models.mjs` | Hugging Face GGUF download (pause/resume), llama.cpp tool calling, embeddings |
| `model-load.mjs` | loading GGUF models: progress, plain errors, the notice after iOS closes the app, Safari's engine (parts of big files, one vocabulary table, GPU waits over 30 s, one GPU batch at a time on iOS: same answer, one command buffer at a time), an answer that stops the engine (reason, Copy details, Try again on the CPU; Safari losing the GPU stops it at once), Copy details on a loaded model, a long chat summarized (the model still knows an early fact and MEMORY.md), the context setting (each size's memory need, the next load uses it), the compute-buffer estimate against llama.cpp's |
| `downloads.mjs` | big files over 4 connections, resume after the app is killed, servers without Range, cancel |
| `memory-test.mjs` | memory test: GPU, CPU, GPU upload and engine memory runs, the test inside the app, Stop, a run the system ends (renderer crashed mid-test), the result in model ratings and Studio → Memory |
| `big-model.mjs` | a real 2.9 GB GGUF on Safari's 32-bit engine: fails read whole past 2 GB, loads read as parts |
| `agent.mjs` | agent loop with a real local model, permission prompts, a local model's prompt start staying the same between messages, the short Chat prompt, message times, summarized messages staying on screen |
| `forge-kernels.mjs` | every WebGPU kernel against a JS reference |
| `forge-model.mjs` | Llama/Qwen2/Qwen3 forward, KV cache and gradients (finite differences), LoRA, QLoRA |
| `forge-train.mjs` | real SmolLM2-135M: LoRA SFT, exports (adapter, merged, GGUF) loaded back in Forge and llama.cpp; DPO; GRPO; from scratch |
| `runtimes.mjs` | git and the Alpine Linux VM |

See `docs/ARCHITECTURE.md` for the design.
