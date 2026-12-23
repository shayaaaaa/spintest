// llama.cpp in WebAssembly (wllama 3): runs any GGUF with WebGPU offload, native tool calling via Jinja templates,
// reasoning, vision (mmproj) and embeddings. Safari uses the compat build (no JSPI/Memory64) from vendor/.
import * as vfs from '../../core/vfs.js';
import { StreamSplitter } from './toolcall.js';
import { blocks, toolResultText, base64ToBytes } from '../content.js';
import { fmtBytes } from '../../core/util.js';
import { suggestSmaller, tableCap, sharesTableHere, GPU_FIX, gpuFailedNow } from '../catalog.js';
import { modelMemoryGB, env } from '../../core/platform.js';

let mod = null, compatRaw = null;
const load = async () => (mod ||= await import('../../../vendor/wllama.mjs'));
const vendorUrl = (p) => new URL('../../../vendor/' + p, import.meta.url).href;

// logSink(level, line) receives llama.cpp's and wllama's log lines (errors included), so failed loads can be detected:
// wllama resolves loadModel() even when llama.cpp reports "failed to load model". onCrash(message) fires when the
// engine's worker itself fails (wllama only logs that, and the load would otherwise wait forever).
// trace: prefix the Safari engine with GPU_TRACE (off after a load where the engine got no GPU with it on).
// oneSubmit: include GPU_ONE (Safari on iOS, on the GPU).
export async function createWllama(logSink, { onCrash, trace = true, bindCap = 0, oneSubmit = false } = {}) {
  const { Wllama } = await load();
  const text = (x) => typeof x === 'string' ? x
    : x && typeof x === 'object' && 'message' in x ? `${x.message || 'worker error'}${x.filename ? ` (${String(x.filename).split('/').pop()}:${x.lineno})` : ''}`
    : x && typeof x === 'object' ? (() => { try { return JSON.stringify(x).slice(0, 300); } catch { return String(x); } })()
    : String(x);
  const fwd = (lvl) => (...a) => logSink(lvl, a.map(text).join(' '));
  const isCrash = (a) => a.some(x => x && typeof x === 'object' && ('filename' in x || x instanceof Error));
  const logger = logSink ? {
    debug: fwd('debug'), log: fwd('info'), info: fwd('info'), warn: fwd('warn'),
    error: (...a) => { fwd('error')(...a); if (isCrash(a)) onCrash?.(a.map(text).join(' ')); },
  } : undefined;
  const w = new Wllama({ default: vendorUrl('wllama/wllama.wasm') }, { suppressNativeLog: !logSink, allowOffline: true, ...(logger ? { logger } : {}) });
  try {
    compatRaw ||= await (await fetch(vendorUrl('wllama/compat/wllama.js'))).text();
    w.setCompat({ wasm: vendorUrl('wllama/compat/wllama.wasm'), worker: { code: (globalThis.__aiaCompatPrelude || '') + patchCompat(compatRaw, { trace, bindCap, oneSubmit }) } }); // prelude: tests only
  } catch (e) { console.warn('wllama compat assets unavailable', e); }
  return w;
}

// The compat build (used by Safari) reserves shared WebAssembly memory with a 4 GB maximum. If a phone can't
// reserve that much, try 2 GB, then 1 GB, instead of failing (the model's weights live on the GPU anyway).
const MEM_FROM = 'wasmMemory=new WebAssembly.Memory({initial:INITIAL_MEMORY/65536,maximum:65536,shared:true})';
const MEM_TO = 'wasmMemory=(()=>{for(const mx of [65536,32768,16384]){try{return new WebAssembly.Memory({initial:INITIAL_MEMORY/65536,maximum:mx,shared:true})}catch(e){if(mx===16384)throw e;(typeof err=="function"?err:console.warn)("wasm memory: a "+mx/16+" MB maximum failed ("+e.message+"), trying smaller")}}})()';
// Logs every big GPU buffer the engine creates and how much it has uploaded, so a load that gets the app closed
// shows how much GPU memory it had reserved and filled ("[aia] GPU buffer …", "[aia] GPU upload …"), whether the
// engine got a GPU at all ("[aia] GPU adapter found", "[aia] GPU device ready", or why not), and a GPU that is lost
// or reports an error ("[aia] GPU device lost: …", "[aia] GPU error: …"), which would otherwise leave the engine
// waiting forever. In the engine's worker, lines go out like the engine's own output (wllama's msg →
// 'console.log' → the app's log).
export const GPU_TRACE = `(()=>{try{if(typeof GPUDevice=="undefined"||GPUDevice.prototype.__aia)return;GPUDevice.prototype.__aia=1;
const say=t=>{try{if(typeof msg=="function")return msg({verb:"console.log",args:[t]})}catch(e){}console.log(t)};
const MB=x=>Math.round(x/1e6)+" MB";let tot=0,up=0,said=0;
const cb=GPUDevice.prototype.createBuffer;GPUDevice.prototype.createBuffer=function(d){if(d&&d.size>=16777216){tot+=d.size;say("[aia] GPU buffer "+MB(d.size)+", "+MB(tot)+" so far")}return cb.call(this,d)};
const wb=GPUQueue.prototype.writeBuffer;GPUQueue.prototype.writeBuffer=function(b,o,data,dOff,size){const n=size!=null?size*(data.BYTES_PER_ELEMENT||1):(data.byteLength||0)-(dOff||0)*(data.BYTES_PER_ELEMENT||1);up+=n;if(up-said>=134217728){said=up;say("[aia] GPU upload "+MB(up)+" of "+MB(tot))}return wb.apply(this,arguments)};
const em=e=>(e&&e.message)||String(e);
if(typeof GPU!="undefined"){const ra=GPU.prototype.requestAdapter;GPU.prototype.requestAdapter=function(){return ra.apply(this,arguments).then(a=>{say(a?"[aia] GPU adapter found":"[aia] GPU adapter: none");return a},e=>{say("[aia] GPU adapter request failed: "+em(e));throw e})}}
const rd=GPUAdapter.prototype.requestDevice;GPUAdapter.prototype.requestDevice=function(){return rd.apply(this,arguments).then(d=>{say("[aia] GPU device ready");try{d.lost.then(i=>say("[aia] GPU device lost: "+((i&&i.reason)||"unknown")+(i&&i.message?" ("+i.message+")":"")));let n=0;d.addEventListener("uncapturederror",e=>{if(n++<5)say("[aia] GPU error: "+((e.error&&e.error.message)||e))})}catch(e){}return d},e=>{say("[aia] GPU device request failed: "+em(e));throw e})}
}catch(e){}})();
`;
// The compat build is 32-bit: its file-read call passes the file position and the memory address as 32-bit numbers,
// which JavaScript reads as signed, so anything past 2 GB came out negative. A model held in CPU memory past 2 GB then
// stalled at that point (a 2.9 GB model stopped at 72%). Read them as unsigned.
const READ_FROM = 'await _wllama_js_file_read(UTF8ToString(Number(path_ptr)),Number(offset),Number(req_size),Number(out_ptr))';
// Reads go through LOAD_HELPERS' __aiaRead (in pieces, after the GPU has taken earlier uploads).
const READ_TO = 'await __aiaRead(UTF8ToString(Number(path_ptr)>>>0),Number(offset)>>>0,Number(req_size)>>>0,Number(out_ptr)>>>0)';
// Safari's engine loads a model with as little memory as it can: iOS counts everything a page holds, GPU memory
// included, against one limit (3.42 GB on an iPhone Duo), and a load used to be closed by copies that only existed
// for a moment, or that nothing needed.
// - llama.cpp asks for each tensor in one read, and wllama passes each read as one buffer. The vocabulary table is
//   0.4-1 GB, so reading it took that much again. Reads go in 16 MB pieces instead.
// - Each piece arrives in a new buffer, which Safari's garbage collector frees only later: a load had read 1.8 GB
//   when iOS closed it with about 1 GB it couldn't account for. Each buffer is released (transfer(0)) right after
//   wllama has copied it into the engine's memory (a timer: that copy runs in the same task as the message).
// - Safari copies the data of every GPU upload (writeBuffer) for its GPU process and frees the copy once that has
//   used it. Uploads are split into 32 MB pieces, and before reading on, the engine waits for the GPU to take what
//   was uploaded (once more than 64 MB waits), so the copies can't pile up while the file is read.
// - The vocabulary table: llama.cpp keeps the input layer's table in CPU memory, and a model with tied embeddings
//   uses the same table as its output layer, which it gives the GPU its own copy of (read through a buffer as big
//   as the table). With __aiaBindCap set (TABLE_SHARE), the GPU says it can't bind a tensor as big as that table,
//   so llama.cpp keeps the output layer in CPU memory, where it reuses the input layer's table: one copy instead of
//   three (0.8 GB less for Qwen3.5 2B). The layers' tensors are far smaller and stay on the GPU.
// - "[aia] engine memory …" lines say how far the engine's own memory has grown.
export const LOAD_HELPERS = `var __aiaRead=(()=>{const G=globalThis;
const say=t=>{try{if(typeof msg=="function")return msg({verb:"console.log",args:[t]})}catch(e){}console.log(t)};
try{if(typeof GPUQueue!="undefined"&&!GPUQueue.prototype.__aiaSplit){GPUQueue.prototype.__aiaSplit=1;const wb=GPUQueue.prototype.writeBuffer,CH=33554432;
GPUQueue.prototype.writeBuffer=function(b,o,data,dOff,size){const ta=ArrayBuffer.isView(data)&&data.BYTES_PER_ELEMENT,bpe=ta||1,off=dOff||0,n=size!=null?size:(ta?data.length:data.byteLength)-off;
G.__aiaUpQueue=this;G.__aiaUpPending=(G.__aiaUpPending||0)+n*bpe;if(n*bpe<=CH)return wb.apply(this,arguments);
const step=CH/bpe;for(let i=0;i<n;i+=step)wb.call(this,b,o+i*bpe,data,off+i,Math.min(step,n-i))}}}catch(e){}
try{if(typeof GPUAdapter!="undefined"&&!GPUAdapter.prototype.__aiaCap){GPUAdapter.prototype.__aiaCap=1;const ld=Object.getOwnPropertyDescriptor(GPUAdapter.prototype,"limits");
if(ld&&ld.get)Object.defineProperty(GPUAdapter.prototype,"limits",{configurable:true,enumerable:true,get(){const l=ld.get.call(this),cap=G.__aiaBindCap;
if(!cap||!(l.maxStorageBufferBindingSize>cap))return l;if(!G.__aiaCapSaid){G.__aiaCapSaid=1;say("[aia] GPU tensor limit "+Math.round(cap/1e6)+" MB (of "+Math.round(l.maxStorageBufferBindingSize/1e6)+"): the vocabulary table stays in CPU memory, one copy for input and output")}
return new Proxy(l,{get:(t,k)=>k==="maxStorageBufferBindingSize"?cap:t[k]})}})}}catch(e){}
try{addEventListener("message",e=>{const d=e.data,b=d&&d.verb==="fs.read_res"&&d.args&&d.args[0];if(b&&b.transfer)setTimeout(()=>{try{if(b.byteLength)b.transfer(0)}catch(e){}},0)})}catch(e){}
return async(path,offset,size,ptr)=>{let done=0;while(done<size){const q=G.__aiaUpQueue;
if(q&&G.__aiaUpPending>67108864){G.__aiaUpPending=0;try{await Promise.race([q.onSubmittedWorkDone(),new Promise(r=>setTimeout(r,10000))])}catch(e){}}
const n=Math.min(16777216,size-done),got=Number(await _wllama_js_file_read(path,offset+done,n,ptr+done));done+=got;if(got<n)break}
return typeof toSizeT=="function"?toSizeT(done):done}})();
var __aiaGrew=(()=>{let said=0;return()=>{try{const n=wasmMemory.buffer.byteLength;if(n-said<67108864)return;said=n;const t="[aia] engine memory "+Math.round(n/1e6)+" MB";
if(typeof msg=="function")msg({verb:"console.log",args:[t]});else console.log(t)}catch(e){}}})();
`;
const GROW_FROM = 'wasmMemory.grow(pages);updateMemoryViews();return 1';
const GROW_TO = 'wasmMemory.grow(pages);updateMemoryViews();__aiaGrew();return 1';
// llama.cpp's WebGPU backend gives the GPU 30 s for any piece of work, then stops the engine for good ("Queue wait
// timed out after 30000 ms": wllama then answers "wllama has crashed"). On a phone, the first answer can take
// longer than that: Safari compiles each of the GPU programs the first time it runs, and a long prompt (the
// agent's tools) is read in batches of 512 tokens. The wait gets GPU_WAIT_LIMIT instead, and says how long the GPU
// has been working ("[aia] GPU still working: 15 s", "[aia] GPU work took 41.2 s").
const WAIT_FROM = 'promises[futureCount]=new Promise(resolve=>setTimeout(resolve,timeoutMS,0))';
const WAIT_TO = 'promises[futureCount]=timeoutMS';
const RACE_FROM = 'const firstResolvedFuture=await Promise.race(promises);';
const RACE_TO = 'const firstResolvedFuture=await __aiaRace(promises,futureCount);';
export const GPU_WAIT_LIMIT = 300e3;
// A GPU that Safari has lost ("destroyed") may never answer again: on the iPhone, the engine then waited the whole
// GPU_WAIT_LIMIT. The wait ends as soon as the device is lost ("[aia] GPU lost while the engine waited for it: …").
// With GPU_ONE on, "still working" lines also say how many batches are done and how many wait.
const WAIT_HELPER = `var __aiaRace=(()=>{const G=globalThis,say=t=>{try{if(typeof msg=="function")return msg({verb:"console.log",args:[t]})}catch(e){}console.log(t)};
try{if(typeof GPUAdapter!="undefined"&&!GPUAdapter.prototype.__aiaLostHook){GPUAdapter.prototype.__aiaLostHook=1;const rd=GPUAdapter.prototype.requestDevice;
GPUAdapter.prototype.requestDevice=function(){return rd.apply(this,arguments).then(d=>{try{G.__aiaLost=d.lost.then(i=>((i&&i.reason)||"unknown")+(i&&i.message?" ("+i.message+")":""))}catch(e){}return d})}}}catch(e){}
return(ps,n)=>{if(ps.length<=n)return Promise.race(ps);const ms=ps[n],t0=Date.now(),sec=()=>Math.round((Date.now()-t0)/1000);
if(!(ms>=1000)){ps[n]=new Promise(r=>setTimeout(r,ms,0));return Promise.race(ps)}
const one=G.__aiaOneInfo,d0=one?one.done():0,note=()=>one&&one.on()?", "+(one.done()-d0)+" batches done, "+one.left()+" waiting":"";
let to,iv;ps[n]=new Promise(r=>{to=setTimeout(()=>{say("[aia] GPU work didn't finish in "+sec()+" s"+note());r(0)},Math.max(ms,G.__aiaGpuWaitLimit||${GPU_WAIT_LIMIT}))});
if(G.__aiaLost)ps.push(G.__aiaLost.then(why=>{if(!G.__aiaLostSaid){G.__aiaLostSaid=1;say("[aia] GPU lost while the engine waited for it: "+why)}return 0}));
iv=setInterval(()=>say("[aia] GPU still working: "+sec()+" s"+note()),G.__aiaGpuBusyEvery||15000);
return Promise.race(ps).finally(()=>{clearTimeout(to);clearInterval(iv);const s=(Date.now()-t0)/1000;if(s>=5)say("[aia] GPU work took "+s.toFixed(1)+" s"+note())})}})();
`;
// Safari on iOS: with more than one command buffer in flight, its GPU queue can stop answering (WebKit bug 311598;
// llama.cpp's own fix waits after every submission). This build of llama.cpp submits all of a graph's batches without
// waiting, and on an iPhone Safari lost the GPU 13 s into the first answer. GPU_ONE gives Safari one batch at a time:
// - the engine's command encoders are recorded, and each is replayed into a real one and submitted only once the GPU
//   has finished the one before (onSubmittedWorkDone), so only one real command buffer exists at a time;
// - uploads (writeBuffer: the data is copied, the engine reuses its memory), buffer releases (destroy) and reads
//   (mapAsync, and the engine's own onSubmittedWorkDone) keep their place behind the batches still waiting;
// - a batch that keeps the GPU busy for 1 s or more is cut in two from then on (at least 8 steps; a "step" is one
//   GPU program run), and one that takes under 50 ms doubles again, up to __aiaOneMax (64, llama.cpp's own batch).
//   Splitting a compute pass keeps its meaning: the next pass gets the same program and bindings, and passes run in
//   order. "[aia] GPU batch took N s" for any batch of 2 s or more.
// It starts when the app sends {__aiaOne:1} after the model has loaded (or with __aiaOneNow: tests), so loads run
// as before. The message stops there: wllama's own handler (added after this) would log "callbackId is required".
export const GPU_ONE = `(()=>{try{if(typeof GPUDevice=="undefined"||GPUDevice.prototype.__aiaOne)return;GPUDevice.prototype.__aiaOne=1;
const G=globalThis,D=GPUDevice.prototype,Q=GPUQueue.prototype,B=GPUBuffer.prototype,say=t=>{try{if(typeof msg=="function")return msg({verb:"console.log",args:[t]})}catch(e){}console.log(t)};
const cce=D.createCommandEncoder,sub=Q.submit,wb=Q.writeBuffer,owd=Q.onSubmittedWorkDone,ma=B.mapAsync,de=B.destroy,MAX=G.__aiaOneMax||64;
let on=!!G.__aiaOneNow,busy=0,fifo=[],waiters=[],done=0,K=MAX;
const start=()=>{if(on)return;on=true;say("[aia] GPU: one batch at a time, up to "+K+" steps each")};if(on)setTimeout(()=>say("[aia] GPU: one batch at a time, up to "+K+" steps each"),0);
addEventListener("message",e=>{if(e.data&&e.data.__aiaOne){e.stopImmediatePropagation();start()}});
function Enc(dev,d){this.dev=dev;this.d=d;this.r=[]}
Enc.prototype.beginComputePass=function(d){const r=this.r;r.push([0,d]);return{setPipeline:p=>{r.push([1,p])},
setBindGroup:(i,g,o,s,n)=>{r.push([2,i,g,o==null?null:Array.from(ArrayBuffer.isView(o)?o.subarray(s||0,(s||0)+(n==null?o.length-(s||0):n)):o)])},
dispatchWorkgroups:(x,y,z)=>{r.push([3,x,y==null?1:y,z==null?1:z])},end:()=>{r.push([4])}}};
Enc.prototype.copyBufferToBuffer=function(){this.r.push([5,Array.from(arguments)])};
Enc.prototype.finish=function(){return{rec:this}};
const play=o=>{const R=o.rec,r=R.r,e=cce.call(R.dev,R.d);let p=null;o.n=0;
if(o.inPass){p=e.beginComputePass(o.pd&&o.pd.label?{label:o.pd.label}:undefined);if(o.pipe)p.setPipeline(o.pipe);for(const k in o.groups){const g=o.groups[k];g[1]?p.setBindGroup(+k,g[0],g[1]):p.setBindGroup(+k,g[0])}}
for(;o.i<r.length;o.i++){const x=r[o.i];
if(x[0]===0){o.inPass=1;o.pd=x[1];o.pipe=null;o.groups={};p=e.beginComputePass(x[1])}
else if(x[0]===1){o.pipe=x[1];p.setPipeline(x[1])}
else if(x[0]===2){o.groups[x[1]]=[x[2],x[3]];x[3]?p.setBindGroup(x[1],x[2],x[3]):p.setBindGroup(x[1],x[2])}
else if(x[0]===3){p.dispatchWorkgroups(x[1],x[2],x[3]);if(++o.n>=K&&o.i+1<r.length&&r[o.i+1][0]!==4){o.i++;p.end();return e.finish()}}
else if(x[0]===4){o.inPass=0;p.end();p=null}
else if(x[0]===5)e.copyBufferToBuffer(...x[1])}
return e.finish()};
const tune=(s,n)=>{if(s>=2)say("[aia] GPU batch took "+s.toFixed(1)+" s ("+n+" steps)");
if(s>=1&&n>8){const k=Math.max(8,Math.min(K,n)>>1);if(k<K){K=k;say("[aia] GPU: batches of up to "+K+" steps from now on")}}
else if(s<0.05&&n>=K&&K<MAX)K=Math.min(MAX,K*2)};
const flush=()=>{while(!busy&&fifo.length){const o=fifo[0];try{
if(o.rec||o.real){const t=Date.now(),cb=o.rec?play(o):o.real,n=o.rec?o.n:0;if(!o.rec||o.i>=o.rec.r.length)fifo.shift();sub.call(o.q,[cb]);busy=1;
const fin=()=>{busy=0;done++;tune((Date.now()-t)/1000,n);flush()};owd.call(o.q).then(fin,fin)}
else{fifo.shift();if(o.d)wb.call(o.q,o.b,o.o,o.d,0,o.d.length);else de.call(o.b)}
}catch(e){if(fifo[0]===o)fifo.shift();busy=0;say("[aia] GPU batch failed: "+((e&&e.message)||e))}}
if(!fifo.length&&waiters.length){const w=waiters;waiters=[];for(const f of w)f()}};
const later=f=>fifo.length?new Promise(r=>waiters.push(r)).then(f):f();
D.createCommandEncoder=function(d){return on?new Enc(this,d):cce.call(this,d)};
Q.submit=function(c){if(!on)return sub.call(this,c);for(const x of c)fifo.push(x&&x.rec?{q:this,rec:x.rec,i:0,groups:{}}:{q:this,real:x});flush()};
Q.writeBuffer=function(b,o,data,dOff,size){if(!on||!fifo.length)return wb.apply(this,arguments);
const ta=ArrayBuffer.isView(data),bpe=(ta&&data.BYTES_PER_ELEMENT)||1,off=(dOff||0)*bpe,n=size!=null?size*bpe:data.byteLength-off;
fifo.push({q:this,b,o,d:new Uint8Array(ta?data.buffer:data,(ta?data.byteOffset:0)+off,n).slice()})};
Q.onSubmittedWorkDone=function(){const q=this;return on?later(()=>owd.call(q)):owd.call(q)};
B.mapAsync=function(){const b=this,a=arguments;return on?later(()=>ma.apply(b,a)):ma.apply(b,a)};
B.destroy=function(){if(on&&fifo.length)fifo.push({b:this});else de.call(this)};
G.__aiaOneInfo={on:()=>on,done:()=>done,left:()=>fifo.reduce((a,o)=>a+(o.rec||o.real?1:0),0)};
}catch(e){}})();
`;
// bindCap: the GPU tensor limit for TABLE_SHARE (0: the GPU's own). oneSubmit: include GPU_ONE.
export function patchCompat(code, { trace = true, bindCap = 0, oneSubmit = false } = {}) {
  return (bindCap ? `globalThis.__aiaBindCap=${Math.floor(bindCap)};\n` : '') + (trace ? GPU_TRACE : '') + LOAD_HELPERS + WAIT_HELPER + (oneSubmit ? GPU_ONE : '')
    + code.replace(MEM_FROM, MEM_TO).replace(READ_FROM, READ_TO).replace(GROW_FROM, GROW_TO).replace(WAIT_FROM, WAIT_TO).replace(RACE_FROM, RACE_TO);
}

// What this browser offers the engine; included in the "Copy details" report.
export async function engineReport() {
  const out = [`Browser: ${navigator.userAgent}`];
  const mem64 = WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 5, 3, 1, 4, 1]));
  const main = !!WebAssembly.Suspending && mem64 && !globalThis.__wllamaNoMemory64;
  out.push(`Cross-origin isolated: ${!!self.crossOriginIsolated} · CPU threads: ${navigator.hardwareConcurrency || '?'} · JSPI: ${!!WebAssembly.Suspending} · Memory64: ${mem64} · engine build: ${main ? 'main' : 'compat (Safari)'}`);
  for (const mx of [65536, 32768, 16384]) {
    try { new WebAssembly.Memory({ initial: 16, maximum: mx, shared: true }); out.push(`Shared memory with a ${mx / 16} MB maximum: ok`); break; }
    catch (e) { out.push(`Shared memory with a ${mx / 16} MB maximum: ${e.message}`); }
  }
  try {
    // Right after the GPU failed, the browser can take a while to answer (or not answer): the report doesn't wait.
    const SLOW = {};
    const a = navigator.gpu ? await Promise.race([navigator.gpu.requestAdapter(), new Promise(r => setTimeout(r, 4000, SLOW))]) : null;
    if (a === SLOW) out.push('WebGPU: no answer from the browser in 4 s');
    else if (!a) out.push(navigator.gpu ? 'WebGPU: no adapter' : 'WebGPU: not available');
    else {
      const i = a.info || {};
      out.push(`WebGPU: ${[i.vendor, i.architecture, i.description].filter(Boolean).join(' ') || 'adapter found'} · max buffer ${fmtBytes(a.limits.maxBufferSize)} · max storage binding ${fmtBytes(a.limits.maxStorageBufferBindingSize)} · shader-f16 ${a.features.has('shader-f16')}`);
    }
  } catch (e) { out.push('WebGPU: ' + e.message); }
  return out.join('\n');
}

// Safari's build is 32-bit (no Memory64). It can't read past 2 GB into one GGUF file, so such files are read as parts.
const MEM64_PROBE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 5, 3, 1, 4, 1]);
export const usesCompatBuild = () => !WebAssembly.Suspending || !!globalThis.__wllamaNoMemory64 || !!hints().noMemory64 || !WebAssembly.validate(MEM64_PROBE);

const HINTS_KEY = 'aia.wllama.hints';
const hints = () => { try { return JSON.parse(localStorage.getItem(HINTS_KEY) || '{}'); } catch { return {}; } };
const setHint = (k, v) => { try { localStorage.setItem(HINTS_KEY, JSON.stringify({ ...hints(), [k]: v })); } catch {} };

// After a load, the log keeps warnings, errors, the GPU's state and llama.cpp's fatal lines (those come as plain output).
const FATAL_LINE = /\.(c|cpp|h):\d+: \S|GGML_ASSERT|^Aborted\([^)]/;
const AFTER_LOAD_LINE = /^\[aia\] GPU(:| (still|work|error|device lost|lost|batch))|\.(c|cpp|h):\d+: \S|GGML_ASSERT|^Aborted\(|ggml_webgpu/;

// Load stages, recognised from the engine's log, so a slow phone shows where it is instead of a frozen 0%.
const STAGES = [
  [/Loading "wllama\.wasm"/, 'Starting the model engine…', 'engine'],
  [/Calling wllamaStart/, 'Starting llama.cpp…', 'engine'],
  [/Loading model\.\.\./, 'Opening the model…', 'open'],
  [/webgpu/i, 'Setting up the GPU…', 'open'],
  [/loaded meta data/, 'Reading the model…', 'open'],
  // llama.cpp reserves memory (GPU buffers or WebAssembly memory) for all the weights at once, before reading them.
  // On a phone this is where a model that is too big gets the app closed, so it has a stage of its own.
  // It ends when the weights start being read (after the "… model buffer size" lines), not at the first such line:
  // the CPU buffer is listed first, then the GPU's.
  [/assigned to device|load_tensors: (loading model tensors|offload)|\[aia\] GPU buffer/, 'Reserving memory for the model…', 'reserve'],
  [/load_all_data/, 'Loading model into memory…', 'tensors'],
  [/llama_context|llama_kv_cache|graph_reserve|warming up/i, 'Preparing the model…', 'context'],
];
// Engine log lines that say how a load went (attempts, GPU, buffers, warnings); kept when the rest is cut.
const KEY_LOG_LINE = /^---|webgpu|offload|\[aia\]|\[(warn|error)\]|buffer size|assigned to device|wasm memory/i;
// A log for a report: the last 120 lines, plus the lines that matter from before them (earlier attempts, the GPU,
// each answer's speed).
export function reportLines(log) {
  const early = log.slice(0, -120).filter(l => KEY_LOG_LINE.test(l));
  return [...early, ...(early.length ? ['… other earlier lines skipped …'] : []), ...log.slice(-120)];
}
const ENGINE_START_LIMIT = 45e3;
const STALL_SHOW = 10e3;           // no new data for this long while reading the weights: show how long it has waited
const READ_RETRY = 20e3;           // a read from storage this slow is started again from a fresh file handle   // the engine itself (WebAssembly + threads) starts in a few seconds when it works
const OPEN_LIMIT = 120e3;          // from "Loading model" to reading the weights (includes setting up the GPU)

// The CPU path of llama.cpp in the browser keeps the whole model in WebAssembly memory, which is capped at 4 GB.
// Models bigger than this can only run on the GPU.
export const CPU_MODEL_LIMIT = 3.2e9;
// On the iPhone (Safari's engine) the CPU path holds much less before iOS closes the app: it closed it at 2 GB into
// reading a 2.8 GB model that llama.cpp had put entirely in CPU memory.
const IOS_CPU_LIMIT = 1.4e9;
export const cpuModelLimit = () => usesCompatBuild() ? (globalThis.__aiaIosCpuLimit || IOS_CPU_LIMIT) : CPU_MODEL_LIMIT;
const gb = (n) => fmtBytes(n);

// Turns llama.cpp's log lines into a message a person can act on.
function explainLoadFailure(lines, { name, bytes, gpu, biggest = 0 }) {
  const text = lines.join('\n');
  const s = suggestSmaller(modelMemoryGB(), name), pick = `Pick a smaller model${s ? `, such as ${s}` : ''}`;
  const onCpu = /assigned to device CPU|unable to allocate CPU buffer|CPU buffer/i.test(text);
  if (lines.some(l => /webgpu/i.test(l) && /fail|unable|error|out of memory/i.test(l) && /alloc|buffer|memory/i.test(l))) {
    return `${name} (${gb(bytes)}) didn't fit in the memory the phone gives its GPU to a web app. ${pick}.`;
  }
  if (/insufficient memory|unable to allocate|failed to allocate|out of memory|OOM/i.test(text)) {
    if (onCpu && bytes > cpuModelLimit()) return `${name} (${gb(bytes)}) is too big to run here: ${gpu ? "the GPU couldn't be used for it, and" : ''} the browser's CPU memory for models is limited to about ${gb(cpuModelLimit())}. ${pick}.`;
    return `Not enough memory to load ${name} (${gb(bytes)}). ${pick}, or close other apps and try again.`;
  }
  // Safari's 32-bit engine given one big file (it normally gets parts of it): the file itself is fine.
  if (usesCompatBuild() && (/size overflow/i.test(text) || (biggest > 2 ** 31 && /unexpectedly reached end of file|failed to read/i.test(text)))) {
    return `${name} is stored as one ${gb(biggest || bytes)} file, and this browser's version of llama.cpp (32-bit) can't read past 2 GB into one file. The file itself is fine: don't delete it. Load it again; the app then gives it to llama.cpp in smaller parts.`;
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

  // Stops a load in progress (the Cancel button). The engine's worker is terminated.
  cancel() { this.cancelled = true; this.kick?.(); }

  // The model's files as the engine gets them, each with open() to get it again from storage. Safari's 32-bit engine
  // can't read past 2 GB into one file (gguf-split.js says why), so it gets a big single file as ~1 GB gguf-split
  // parts made on the fly from that file. If this browser can't read such combined files, the parts are written out
  // once instead (a few minutes; the original is deleted after).
  async modelFiles(dir, onProgress) {
    let g = this.m.gguf;
    if (g.splitFrom && !g.files.includes(g.splitFrom)) await vfs.rm(`${dir}/${g.splitFrom}`, { silent: true }).catch(() => {});
    const disk = (f) => ({ open: () => vfs.getFile(`${dir}/${f}`) });
    let list = g.files.map(disk), parts = 0;
    if (g.files.length === 1 && usesCompatBuild()) {
      const split = await import('./gguf-split.js');
      const name = g.files[0], file = await vfs.getFile(`${dir}/${name}`);
      const partBytes = globalThis.__aiaSplitPart || undefined;
      if (file.size > (globalThis.__aiaSplitOver || split.SPLIT_OVER)) {
        let made = null, why = '';
        try { made = globalThis.__aiaNoVirtualParts ? null : await split.virtualParts(file, name, { partBytes }); }
        catch (e) { why = e.message; }
        if (made) {
          list = made.map(p => ({ open: async () => p.of(await vfs.getFile(`${dir}/${name}`)), file: p.file }));
          parts = made.length;
        } else if (why || globalThis.__aiaNoVirtualParts) {
          const say = (f) => onProgress?.({ text: `Preparing this model for this phone (one time, a few minutes)… ${Math.round(f * 100)}%`, progress: 0.01 + 0.04 * f });
          say(0);
          const names = await split.splitGGUF(dir, name, { partBytes, shouldStop: () => this.cancelled, onProgress: say });
          if (names) {
            const man = await vfs.readJSON(`${dir}/manifest.json`, {});
            g = { ...(man.gguf || g), files: names, splitFrom: name };
            await vfs.writeJSON(`${dir}/manifest.json`, { ...man, gguf: g });
            this.m.gguf = g;
            await vfs.rm(`${dir}/${name}`, { silent: true }).catch(() => {});
            import('../registry.js').then(r => r.refreshModels()).catch(() => {});
            list = names.map(disk);
            this.partsNote = `[aia] ${name} was rewritten as ${names.length} part files${why ? ` (${why})` : ''}`;
          }
        }
        if (made) this.partsNote = `[aia] reading ${name} as ${made.length} parts made on the fly (this engine can't read past 2 GB into one file)`;
      }
    }
    if (g.mmproj) list.push(disk(g.mmproj));
    const files = [];
    for (const x of list) files.push(x.file || await x.open());
    return { files, reopen: list.map(x => x.open), parts };
  }

  async load(onProgress, { embeddings = false, nCtx } = {}) {
    const dir = `/models/${this.m.kind}/${this.m.id}`;
    const name = this.m.name || this.m.id;
    const gpuOk = !!navigator.gpu && this.m.gpu !== false;
    const sizeOf = async (list) => { let n = 0; for (const f of list) n += (await vfs.getFile(`${dir}/${f}`)).size; return n; };
    if (!gpuOk && await sizeOf(this.m.gguf.files) > cpuModelLimit()) {
      const b = await sizeOf(this.m.gguf.files);
      throw new Error(`${name} (${gb(b)}) needs the GPU, which isn't available here, and is too big for the CPU memory a web app gets here (about ${gb(cpuModelLimit())}). Pick a smaller version.`);
    }
    this.partsNote = '';
    let files = [], reopen = [], parts = 0, bytes = 0;
    // Real progress: llama.cpp reads the model through Blob.slice, so track how far into the files it has got.
    // (wllama first peeks at the first 128 KB itself; that isn't counted.)
    let read = 0, ends = new Map(), activity = Date.now(), stage = null, stageAt = Date.now(), t0 = Date.now();
    let finished = false, gpuReserved = 0, buffersListed = false, readAtReserve = 0;
    // Reads the engine asked for and hasn't got yet, and when data last arrived: a load that stops moving shows
    // whether it waits for storage or for the engine itself (the report says which).
    const pending = new Map();
    let readSeq = 0, lastData = Date.now(), lastAsk = Date.now(), lastWhat = '';
    const ago = (t) => `${Math.round((Date.now() - t) / 1000)} s`;
    const readState = () => {
      const p = [...pending.values()];
      if (p.length) return `Reads waiting for storage: ${p.map(x => `${x.what} for ${ago(x.since)}`).join('; ')}.`;
      return `No read waiting for storage. ${lastWhat ? `The last one (${lastWhat}) finished ${ago(lastData)} ago, so the engine itself was busy or waiting since then.` : ''}`;
    };
    this.readState = readState;
    const TENSORS = STAGES.find(st => st[2] === 'tensors');
    // Every read and log line also goes to onTrace (registry keeps the crash marker current with it).
    const trace = () => { try { this.onTrace?.(); } catch {} };
    const show = (force) => {
      const now = Date.now();
      if (finished || (!force && now - (show.last || 0) < 250)) return;
      show.last = now;
      const secs = Math.round((now - stageAt) / 1000);
      const k = stage?.[2];
      if (k === 'reserve') {
        const what = gpuReserved ? `Reserving memory for the model… ${gb(gpuReserved)} of ${gb(bytes)}` : `Reserving ${gb(bytes)} of memory for the model…`;
        onProgress?.({ text: `${what}${secs >= 3 ? ` · ${secs} s` : ''}`, progress: 0.05 });
      } else if (k === 'tensors' || (read > 4e6 && k !== 'context' && k !== 'open')) {
        const frac = Math.min(1, read / bytes), after = Math.round((now - activity) / 1000);
        const quiet = now - Math.max(lastData, lastAsk);
        const still = frac < 1 && quiet >= (globalThis.__aiaStallShow || STALL_SHOW) ? ` · waiting ${Math.round(quiet / 1000)} s` : '';
        onProgress?.({ text: `Loading model into memory… ${Math.round(frac * 100)}% (${gb(read)} of ${gb(bytes)})${frac >= 1 && after >= 3 ? ` · ${after} s` : still}`, progress: 0.05 + 0.9 * frac });
      } else {
        onProgress?.({ text: `${stage?.[1] || 'Starting the model engine…'}${secs >= 3 ? ` ${secs} s` : ''}`, progress: read >= bytes ? 0.96 : 0.05 });
      }
    };
    const hookReads = () => files.forEach((f, idx) => {
      f.slice = (a, b, c) => {
        const end = Math.min(b ?? f.size, f.size), prev = ends.get(f) || 0;
        if (!(a === 0 && b === 131072 && !stage)) {
          activity = Date.now();
          this.lastRead = `${files.length > 1 ? `file ${idx + 1} of ${files.length}, ` : ''}${gb(end - a)} at ${gb(a)}`;
          if (end > prev) { read += end - prev; ends.set(f, end); }
          // The weights are being read once every buffer has been reserved (or, failing that log line, well past it).
          if (stage?.[2] === 'reserve' && (buffersListed || read - readAtReserve > 64e6)) { stage = TENSORS; stageAt = Date.now(); show(true); }
          else if (end > prev) show(read >= bytes);
          trace();
          lastAsk = Date.now();
          const what = this.lastRead, blob = Blob.prototype.slice.call(f, a, b, c), first = blob.arrayBuffer.bind(blob);
          if (end > a) blob.arrayBuffer = () => readSlice(idx, a, end, what, first); // (not a read past the end)
          return blob;
        }
        return Blob.prototype.slice.call(f, a, b, c);
      };
    });
    // One read of the engine's, started again from a fresh file handle if storage doesn't answer (up to 3 times).
    const SLOW = Symbol('slow');
    const readSlice = async (idx, a, end, what, first) => {
      const id = ++readSeq;
      pending.set(id, { what, since: Date.now() });
      try {
        for (let i = 0; ; i++) {
          const p = i === 0 ? first() : reopen[idx]().then(x => Blob.prototype.slice.call(x, a, end).arrayBuffer());
          if (i >= 3) return await p;
          const r = await Promise.race([p, new Promise(res => setTimeout(() => res(SLOW), (globalThis.__aiaReadRetry || READ_RETRY) + (end - a) / 50e3))]);
          if (r !== SLOW) return r;
          sink('warn', `[aia] reading ${what} took over ${Math.round(((globalThis.__aiaReadRetry || READ_RETRY) + (end - a) / 50e3) / 1000)} s; reading it again`);
        }
      } finally { pending.delete(id); lastData = Date.now(); lastWhat = what; activity = Date.now(); }
    };
    const log = this.loadLog = [];   // whole load, every attempt: goes into the "Copy details" report
    let cur = [];          // this attempt only: used to detect and explain a failure
    const devices = new Set();
    let onFatal = null;    // set per attempt: the engine aborted (e.g. its WebAssembly didn't compile)
    let attemptNo = 0;     // an attempt's engine is heard only during that attempt: a stopped engine's last messages
                           // (one GPU error can abort it several times) must not stop the next attempt
    let onGpuLost = null;  // set per attempt: the GPU went away (the engine would wait for it forever)
    let onCpuBuffer = null, offloaded = false; // per attempt: did llama.cpp put layers on the GPU?
    let gpuWhy = '';       // the GPU trace's last word on why there was no GPU
    const sink = (lvl, line) => {
      activity = Date.now();
      if (/^Aborted\(|failed to asynchronously prepare wasm/.test(line)) onFatal?.(line.replace(/^Aborted\((.*)\)$/, '$1'));
      if (/^\[aia\] GPU device lost/.test(line)) onGpuLost?.(line.replace(/^\[aia\] GPU device lost: /, ''));
      if (/^\[aia\] GPU (adapter: none|adapter request failed|device request failed)/.test(line)) gpuWhy = line.replace(/^\[aia\] /, '');
      const off = /offloaded (\d+)\/\d+ layers to GPU/.exec(line);
      if (off && +off[1] > 0) offloaded = true;
      const cpuBuf = /load_tensors:\s+CPU(?:_Mapped|_REPACK)? model buffer size =\s+([\d.]+) MiB/.exec(line);
      if (cpuBuf) onCpuBuffer?.(+cpuBuf[1] * 1048576);
      const dev = /assigned to device (\S+)/.exec(line);
      if (dev) { if (devices.has(dev[1])) return; devices.add(dev[1]); line = `load_tensors: layers assigned to device ${dev[1]}`; }
      else if (/llama_model_loader: - kv|control token|load:\s+-|is not marked as EOG/.test(line)) return;
      // A fatal line from llama.cpp ("…/ggml-webgpu.cpp:509: ggml_webgpu: Queue wait timed out…") comes as plain
      // output, before the engine stops: kept, also after the load, to say why an answer failed.
      // The first one is the cause; GPU errors that follow are often "… is invalid due to a previous error".
      if (FATAL_LINE.test(line) && (!this.fatal || /^Aborted\(/.test(this.fatal) && !/^Aborted\(/.test(line))) this.fatal = line.replace(/^\/source\/llama\.cpp\//, '').trim();
      const busy = /^\[aia\] GPU still working: (\d+) s/.exec(line);
      if (busy) this.onBusy?.(+busy[1]);
      const gaveUp = /^\[aia\] GPU work didn't finish in (\d+) s/.exec(line);
      if (gaveUp) this.gaveUp = +gaveUp[1];
      // Safari lost the GPU (on the iPhone it also stopped offering one until the app was opened again).
      const lost = /^\[aia\] GPU (?:device lost|lost while the engine waited for it): (.*)$/.exec(line);
      if (lost) this.gpuLost ||= lost[1].trim();
      if (finished && lvl !== 'warn' && lvl !== 'error' && !AFTER_LOAD_LINE.test(line) && !globalThis.__aiaAllLines) return; // (__aiaAllLines: tests)
      const entry = `${((Date.now() - t0) / 1000).toFixed(1)}s [${lvl}] ${line.slice(0, 300)}`;
      log.push(entry); cur.push(entry);
      // Keep the start (how the engine started) and the most recent lines.
      if (log.length > 400) log.splice(150, 51, '… earlier lines skipped …');
      const g = /^\[aia\] GPU buffer .*, (\d+) MB so far/.exec(line);
      if (g) gpuReserved = +g[1] * 1e6;
      if (/model buffer size/.test(line)) buffersListed = true;
      const st = STAGES.find(([re]) => re.test(line));
      if (st && st !== stage && STAGES.indexOf(st) >= STAGES.indexOf(stage)) { stage = st; stageAt = Date.now(); if (st[2] === 'reserve') readAtReserve = read; show(true); }
      else if (g) show(true);
      trace();
    };

    // Which files the engine gets depends on the engine build (Safari's gets parts of a big file).
    const pickFiles = async () => {
      ({ files, reopen, parts } = await this.modelFiles(dir, onProgress));
      bytes = files.reduce((a, f) => a + f.size, 0);
      hookReads();
      if (this.partsNote && !log.includes(this.partsNote)) log.push(this.partsNote);
    };
    await pickFiles();
    // Safari's engine on an iPhone or iPad: keep the output layer in CPU memory, sharing the vocabulary table
    // (LOAD_HELPERS, catalog.tableCap). Its size comes from the file's header, kept in the manifest.
    let bindCap = 0;
    if (gpuOk && usesCompatBuild() && sharesTableHere()) {
      try {
        let mem = this.m.gguf.mem;
        if (mem?.outB == null) {
          const { ggufMemInfo } = await import('./gguf-info.js');
          mem = await ggufMemInfo(await Promise.all(this.m.gguf.files.map(f => vfs.getFile(`${dir}/${f}`))));
          const man = await vfs.readJSON(`${dir}/manifest.json`, {});
          if (man.gguf) await vfs.writeJSON(`${dir}/manifest.json`, { ...man, gguf: { ...man.gguf, mem } });
          this.m.gguf.mem = mem;
        }
        bindCap = tableCap(bytes / 1e9, mem);
      } catch (e) { log.push(`[aia] couldn't read the model's tensor sizes (${e.message}); the GPU keeps its own vocabulary table`); }
    }
    const attempt = async (gpuLayers, threads, withTrace = true) => {
      read = 0; ends = new Map(); stage = null; cur = []; devices.clear(); gpuReserved = 0; buffersListed = false; readAtReserve = 0;
      this.fatal = null; this.gpuLost = null;
      // Safari on iOS gets the GPU's work one batch at a time once the model has loaded (GPU_ONE).
      const one = this.oneSubmit = !!gpuLayers && usesCompatBuild() && !!(env.get().ios || globalThis.__aiaOneSubmitTest);
      lastData = lastAsk = Date.now(); lastWhat = '';
      const t1 = Date.now(); stageAt = activity = t1;
      let crashed = null, fail;
      const failed = new Promise((_, rej) => { fail = rej; });
      const stop = (message, extra) => fail(Object.assign(new Error(message), extra));
      onFatal = (msg) => { crashed ||= msg.replace(/^failed to asynchronously prepare wasm: /, ''); stop(crashed, { stage: 'engine' }); };
      offloaded = false; gpuWhy = '';
      // Asked for the GPU, but llama.cpp put (nearly) the whole model in CPU memory: it didn't get a GPU device. A
      // model too big for the CPU here would get the app closed while its weights are read, so stop before that.
      onCpuBuffer = (cpuBytes) => {
        if (!gpuLayers || offloaded || cpuBytes < 0.5 * bytes) return;
        if (bytes <= cpuModelLimit()) { log.push(`[aia] llama.cpp didn't use the GPU${gpuWhy ? ` (${gpuWhy})` : ''}; loading on the CPU`); return; }
        stop(`${name}: llama.cpp couldn't use the phone's GPU this time${gpuWhy ? ` (${gpuWhy})` : ''}, so all ${gb(bytes)} would have to go in CPU memory, more than iOS lets a web app use (it closes the app). It was stopped before that. Close the app completely (swipe it away), open it again and load the model again. If it keeps happening, tap Copy details and send the report.`, { stage: 'nogpu', noGpu: true });
      };
      onGpuLost = (why) => stop(`${name}: the phone's GPU stopped while loading it (${why}). iOS most likely needed its memory back. Close other apps and try again, or pick a smaller file.`, { stage: 'gpu', gpuLost: true });
      const no = ++attemptNo;
      this.w = await createWllama((lvl, line) => { if (no === attemptNo) sink(lvl, line); }, { onCrash: (msg) => { if (no === attemptNo) onFatal?.(msg); }, trace: withTrace, bindCap: gpuLayers ? bindCap : 0, oneSubmit: one });
      this.kick = () => stop('Loading stopped.', { cancelled: true });
      // Watchdog: the engine must start, then reach the weights, within a reasonable time; after that the load can
      // take as long as the phone needs (with visible progress and a Cancel button).
      const tick = setInterval(() => {
        const now = Date.now();
        show();
        if (this.cancelled) return stop('Loading stopped.', { cancelled: true });
        const engineUp = read > 0 || (stage && STAGES.indexOf(stage) >= 1);
        if (!engineUp && now - t1 > (globalThis.__aiaEngineStartLimit || ENGINE_START_LIMIT)) stop('The model engine did not start.', { stage: 'engine' });
        else if (stage?.[2] === 'open' && read <= 4e6 && now - stageAt > OPEN_LIMIT && now - activity > 30e3) stop(gpuLayers ? 'Setting up the GPU did not finish.' : 'Opening the model did not finish.', { stage: 'open' });
      }, 1000);
      const params = { n_ctx: nCtx || this.m.context || 4096, jinja: true, embeddings, n_gpu_layers: gpuLayers, warmup: false, log_level: 2 };
      if (threads) params.n_threads = threads;
      // Safari (the iPhone): one conversation slot instead of wllama's 4, and 2 context checkpoints, which each hold a
      // copy of a Qwen3.5-style model's recurrent state. The app runs one request at a time anyway.
      if (usesCompatBuild()) Object.assign(params, { n_parallel: 1, n_ctx_checkpoints: 2 });
      if (this.m.adapter) params.lora_adapters = [{ path: this.m.adapter, scale: 1 }];
      log.push(`--- attempt: ${gpuLayers ? 'GPU' : 'CPU'}, ${threads === 1 ? 'one thread' : 'default threads'}, ${gb(bytes)}${parts ? ` as ${parts} parts of one file` : files.length > 1 ? ` in ${files.length} files` : ''}${usesCompatBuild() && !withTrace ? ', without the GPU trace' : ''}${gpuLayers && bindCap ? `, output layer in CPU memory (GPU tensor limit ${gb(bindCap)})` : ''}${one ? ', one GPU batch at a time' : ''} ---`);
      let err = null;
      try { await Promise.race([this.w.loadModel(files, params), failed]); }
      catch (e) { err = e; }
      finally { clearInterval(tick); this.kick = null; onFatal = null; onGpuLost = null; onCpuBuffer = null; }
      if (!err && this.cancelled) err = Object.assign(new Error('Loading stopped.'), { cancelled: true });
      if (!err && (/failed to load model|error loading model|unable to allocate|insufficient memory|failed to allocate/i.test(cur.join('\n')) || !this.w.isModelLoaded?.())) err = Object.assign(new Error(''), { stage: 'load' });
      if (!err) return;
      const w = this.w; this.w = null;
      await Promise.race([w?.exit?.().catch(() => {}), new Promise(r => setTimeout(r, 3000))]);
      // llama.cpp stopped the engine over a GPU error ("ggml_webgpu: Device error! …"): the CPU may still do.
      // (wllama may report it first as a plain "(ABORT)".)
      if (!err.cancelled && gpuLayers && /webgpu/i.test(this.fatal || '')) { err.gpuFault = true; err.stage = 'engine'; crashed = this.fatal.replace(/^.*?ggml_webgpu: /, '').slice(0, 240); }
      if (!err.cancelled) {
        if (err.stage === 'load') err.message = explainLoadFailure(cur, { name, bytes, gpu: gpuLayers > 0, biggest: Math.max(...files.map(f => f.size)) });
        else if (err.stage === 'engine') err.message = `${name}: the model engine stopped while starting${crashed ? ` (${crashed})` : ' (no response)'}. Tap "Copy details" for a report you can share.`;
        else if (err.stage === 'open') err.message = `${name}: ${err.message} This phone's GPU may not work with llama.cpp in the browser.${bytes > cpuModelLimit() ? ` This model is too big to run without the GPU; one under ${gb(cpuModelLimit())} can run on the CPU.` : ''}`;
        log.push(`--- failed: ${err.message} ---`);
      }
      if (stage?.[2] === 'tensors' || stage?.[2] === 'reserve') log.push(`--- ${err.cancelled ? 'stopped' : 'ended'} at ${Math.round(Math.min(1, read / bytes) * 100)}% (${gb(read)} of ${gb(bytes)}). ${readState()} ---`);
      err.log = reportLines(log);
      throw err;
    };

    onProgress?.({ text: 'Starting the model engine…', progress: 0.05 });
    const gpu = gpuOk;
    let layers = gpu ? (this.m.gpuLayers ?? 99999) : 0;
    // The GPU stopped llama.cpp while this model answered (answerFailure): it runs on the CPU, if it fits there.
    if (layers && gpuFailedNow(this.m) && bytes <= cpuModelLimit()) {
      layers = 0; this.cpuFallback = true;
      log.push(`[aia] the GPU stopped llama.cpp while this model answered (${this.m.gpuFailed.why}), so it runs on the CPU here`);
    }
    let threads = hints().singleThread ? 1 : undefined, gpuRetried = false, traceOff = false;
    let useTrace = !hints().noGpuTrace;
    if (hints().noMemory64) globalThis.__wllamaNoMemory64 = true;
    for (;;) {
      try { await attempt(layers, threads, useTrace); break; }
      catch (e) {
        if (e.cancelled) throw e;
        // This browser can't compile the 64-bit engine (Safari): use the compat build, and remember that.
        if (e.stage === 'engine' && /Memory64/i.test(e.message) && !globalThis.__wllamaNoMemory64) {
          globalThis.__wllamaNoMemory64 = true; setHint('noMemory64', true);
          onProgress?.({ text: 'Switching to the Safari version of the engine…', progress: 0.05 });
          await pickFiles();
          continue;
        }
        if (e.gpuFault && layers > 0 && bytes <= cpuModelLimit()) {
          layers = 0; this.cpuFallback = true;
          onProgress?.({ text: 'GPU load failed, using the CPU…', progress: 0.05 });
          continue;
        }
        // The multi-threaded engine needs extra workers; if it didn't start, try without them (and remember that).
        if (e.stage === 'engine' && threads !== 1 && !e.gpuFault) {
          threads = 1;
          onProgress?.({ text: 'The engine didn\'t start; trying a simpler setup…', progress: 0.05 });
          continue;
        }
        // Retry on the CPU only when the model can actually fit there (not when iOS took the GPU's memory back:
        // the CPU copy would need as much).
        // llama.cpp didn't get the GPU (it then puts the whole model in CPU memory): try the GPU once more.
        if (e.noGpu && !gpuRetried) {
          gpuRetried = true;
          // Without the GPU trace this time: if the GPU works then, the trace was in its way, and is left off here.
          if (useTrace) { traceOff = true; useTrace = false; }
          onProgress?.({ text: 'The GPU wasn\'t ready; trying again…', progress: 0.05 });
          continue;
        }
        if (layers > 0 && bytes <= cpuModelLimit() && !e.gpuLost && !e.noGpu) {
          layers = 0; this.cpuFallback = true;
          onProgress?.({ text: 'GPU load failed, using the CPU…', progress: 0.05 });
          continue;
        }
        throw e;
      }
    }
    if (threads === 1 && !hints().singleThread) setHint('singleThread', true);
    this.onGpu = layers > 0 && offloaded; this.bytes = bytes;
    // GPU_ONE starts now: the worker reads this before any request (messages arrive in order).
    if (this.onGpu && this.oneSubmit) {
      try { this.w.proxy.worker.postMessage({ __aiaOne: 1 }); }
      catch (e) { log.push(`[aia] couldn't switch the GPU to one batch at a time (${e.message})`); }
    }
    if (traceOff && offloaded) { setHint('noGpuTrace', true); log.push('[aia] the GPU worked without the GPU trace (it didn\'t with it), so the trace stays off on this device'); }
    show(true);
    finished = true;
    this.vision = !!this.m.gguf.mmproj && this.w.supportInputModality?.('image');
    onProgress?.({ text: 'Ready', progress: 1 });
  }

  // A call that stops the engine (llama.cpp aborts: wllama then answers every later call with "wllama has crashed,
  // please reload the module") leaves a dead engine. The error says why, with llama.cpp's own last word
  // (this.fatal, e.g. "ggml_webgpu: Device error! … Error while parsing WGSL …"), the engine's worker is ended, and
  // the registry loads the model again for the next message. If it was the GPU, the model then runs on the CPU when
  // it fits there (gpuFailed in its manifest; GPU_FIX is bumped when an update changes the GPU path, which tries the
  // GPU again).
  async guard(fn) {
    this.fatal = null; this.gaveUp = 0;
    if (!this.w) throw new Error(`${this.m.name || this.m.id} isn't loaded. Send your message again to load it.`);
    try { return await fn(); }
    catch (e) { throw (await this.answerFailure(e)) || e; }
  }

  async answerFailure(e) {
    const raw = String(e?.message || e || '');
    if (e?.name === 'AbortError' || (!this.fatal && !/\(ABORT\)|has crashed|exit\(\d+\)|RuntimeError|unreachable/.test(raw))) return null;
    const name = this.m.name || this.m.id, why = (this.fatal || raw.replace(/^\(ABORT\)\s*/, '') || 'no reason given').replace(/\s+/g, ' ');
    // llama.cpp says "timed out after 30000 ms" whatever the app let it wait (WAIT_HELPER), also when the wait ended
    // because Safari lost the GPU.
    const lost = /webgpu/i.test(why) ? this.gpuLost : null;
    const short = lost ? `device lost: ${lost.slice(0, 160)}`
      : /timed out/i.test(why) && this.gaveUp ? `no result from the GPU in ${this.gaveUp} s` : why.replace(/^.*?ggml_webgpu: /, '').slice(0, 240);
    let next = 'Your next message loads it again.';
    if (this.onGpu && /webgpu/i.test(why) && this.bytes <= cpuModelLimit()) {
      const gpuFailed = { t: Date.now(), why: short, v: GPU_FIX };
      this.m.gpuFailed = gpuFailed;
      try { const dir = `/models/${this.m.kind}/${this.m.id}`; await vfs.writeJSON(`${dir}/manifest.json`, { ...await vfs.readJSON(`${dir}/manifest.json`, {}), gpuFailed }); } catch {}
      next = 'Your next message loads it again, on the CPU this time: slower, but it doesn\'t depend on the GPU.';
    }
    const what = lost ? `Safari stopped the phone's GPU (${short})`
      : /timed out/i.test(why) ? `the phone's GPU didn't finish its work in time (${short})`
      : /Device error|WGSL|ShaderModule|Pipeline|webgpu/i.test(why) ? `the phone's GPU reported an error (${short})`
      : `the model engine stopped (${short})`;
    this.loadLog?.push(`--- the engine stopped while answering: ${why.slice(0, 400)} ---`);
    const err = Object.assign(new Error(`${name}: ${what} while answering, which stops llama.cpp. ${next} If it happens again, tap Copy details and send the report.`), { engineCrash: true, log: this.loadLog ? reportLines(this.loadLog) : null });
    const w = this.w; this.w = null;
    try { await w?.exit?.(); } catch {}
    try { this.onDead?.(err); } catch {}
    return err;
  }

  // Where a loaded model runs, for "Copy details".
  get where() { return this.onGpu ? `on the GPU${this.oneSubmit ? ', one batch at a time' : ''}` : `on the CPU${this.cpuFallback ? ' (the GPU didn\'t work for it)' : ''}`; }

  chat(opts) { return this.guard(() => this.answer(opts)); }

  async answer({ system, messages, tools = [], maxTokens = 2048, temperature = 0.6, signal, onEvent = () => {}, thinking = 'auto' }) {
    const req = {
      messages: toOAI(system, messages, this.vision), stream: true, max_tokens: maxTokens, temperature, abortSignal: signal,
      cache_prompt: true, top_p: 0.95, top_k: 40,
    };
    if (tools.length) { req.tools = tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } })); req.tool_choice = 'auto'; }
    if (thinking === 'off') req.chat_template_kwargs = { enable_thinking: false };
    const splitter = new StreamSplitter(onEvent).expectTools(tools);
    const calls = [];
    let reasoning = '', finish = null, usage = { input: 0, output: 0 }, timings = null;
    // A long wait for the GPU before the first word (the first answer on a phone) shows in the answer's status line.
    let busy = false;
    this.onBusy = (secs) => { busy = true; onEvent({ type: 'status', text: `GPU working on it… ${secs} s` }); };
    try {
      const stream = await this.w.createChatCompletion(req);
      for await (const chunk of stream) {
        if (busy) { busy = false; onEvent({ type: 'status', text: '' }); }
        const ch = chunk.choices?.[0];
        if (chunk.usage) usage = { input: chunk.usage.prompt_tokens, output: chunk.usage.completion_tokens };
        if (chunk.timings?.predicted_per_second) usage.tps = chunk.timings.predicted_per_second;
        if (chunk.timings) timings = chunk.timings;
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
    } finally { this.onBusy = null; }
    if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
    // How long reading the prompt and writing the answer took, for "Copy details".
    if (timings) {
      const s = (ms) => `${((ms || 0) / 1000).toFixed(1)} s`;
      this.loadLog?.push(`--- answer on the ${this.onGpu ? 'GPU' : 'CPU'}: ${timings.prompt_n ?? usage.input} prompt tokens read in ${s(timings.prompt_ms)}, ${timings.predicted_n ?? usage.output} written in ${s(timings.predicted_ms)}${timings.predicted_per_second ? ` (${timings.predicted_per_second.toFixed(1)} a second)` : ''} ---`);
      if (this.loadLog?.length > 460) this.loadLog.splice(150, 60, '… earlier lines skipped …');
    }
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
  complete({ prompt, maxTokens = 64, temperature = 0.2, stop, signal }) {
    return this.guard(async () => {
      const r = await this.w.createCompletion({ prompt, max_tokens: maxTokens, temperature, top_p: 0.9, stream: false, cache_prompt: true, abortSignal: signal, ...(stop ? { stop } : {}) });
      return r?.choices?.[0]?.text ?? '';
    });
  }

  embed(texts) {
    return this.guard(async () => (await this.w.createEmbedding({ input: texts })).data.map(d => d.embedding));
  }

  async unload() { try { await this.w?.exit(); } catch {} this.w = null; }
}
