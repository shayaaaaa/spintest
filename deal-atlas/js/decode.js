// Reads the columnar tile container written by tools/geo.py.
const T = { u1: Uint8Array, i1: Int8Array, u2: Uint16Array, i2: Int16Array, u4: Uint32Array, f4: Float32Array };
export async function load(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  const head = new Uint8Array(await r.arrayBuffer());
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
