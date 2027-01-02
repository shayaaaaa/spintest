// Reads the columnar tile container written by tools/geo.py.
const T = { u1: Uint8Array, i1: Int8Array, u2: Uint16Array, i2: Int16Array, u4: Uint32Array, f4: Float32Array };
// Hosts that limit the number or type of files get the data joined into JSON packs by tools/pack.py:
// packs.json maps a name such as "t/12_29" to a pack number, and a pack lists {k: name, gz: base64 bytes}.
let packs = null; const recent = new Map();
export const usePacks = (index, base) => { packs = index && { ...index, base }; };
const bytes = s => { const b = atob(s), a = new Uint8Array(b.length); for (let i = 0; i < a.length; i++) a[i] = b.charCodeAt(i); return a; };
async function pack(n) { const r = await fetch(`${packs.base}/p/${n}.json`); if (!r.ok) throw new Error(`pack ${n}: ${r.status}`); return new Map((await r.json()).map(e => [e.k, e.gz])); }
export async function raw(url) {
  const k = packs && url.startsWith(packs.base) && url.slice(packs.base.length + 1).replace(/\.bin$/, ''), n = k && packs.i[k];
  if (n == null || n === false) { const r = await fetch(url); if (!r.ok) throw new Error(`${url}: ${r.status}`); return new Uint8Array(await r.arrayBuffer()); }
  let p = recent.get(n); if (p) recent.delete(n); else p = pack(n);
  recent.set(n, p); if (recent.size > 8) recent.delete(recent.keys().next().value);
  try { return bytes((await p).get(k)); } catch (x) { recent.delete(n); throw x; }
}
export async function load(url) {
  const head = await raw(url);
  let buf = head.buffer;
  // the host may already have undone the gzip
  if (head[0] === 0x1f && head[1] === 0x8b) buf = await new Response(new Blob([head]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  const n = new DataView(buf).getUint32(0, true);
  const h = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n)));
  const out = { m: h.m };
  for (const [name, t, off, len] of h.c) out[name] = new T[t](buf, 4 + n + off, len);
  return out;
}
export function starts(counts, mul = 1) {
  const s = new Uint32Array(counts.length + 1);
  for (let i = 0; i < counts.length; i++) s[i + 1] = s[i] + counts[i] * mul;
  return s;
}
