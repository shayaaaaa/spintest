// Reads the columnar tile container written by tools/geo.py.
const T = { u1: Uint8Array, i1: Int8Array, u2: Uint16Array, i2: Int16Array, u4: Uint32Array, f4: Float32Array };
// Hosts that limit the number of files get the tiles joined into packs by tools/pack.py:
// index.i maps a name such as "t/12_29" to [pack, offset, length].
let packs = null; const recent = new Map();
export const usePacks = (index, base) => { packs = index && { ...index, base }; };
async function raw(url) {
  const e = packs && url.startsWith(packs.base) && packs.i[url.slice(packs.base.length + 1).replace(/\.bin$/, '')];
  if (!e) { const r = await fetch(url); if (!r.ok) throw new Error(`${url}: ${r.status}`); return new Uint8Array(await r.arrayBuffer()); }
  let p = recent.get(e[0]); if (p) recent.delete(e[0]); else p = fetch(`${packs.base}/p/${e[0]}.bin`).then(r => { if (!r.ok) throw new Error(`pack ${e[0]}: ${r.status}`); return r.arrayBuffer(); });
  recent.set(e[0], p); if (recent.size > 8) recent.delete(recent.keys().next().value);
  try { return new Uint8Array(await p).slice(e[1], e[1] + e[2]); } catch (x) { recent.delete(e[0]); throw x; }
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
