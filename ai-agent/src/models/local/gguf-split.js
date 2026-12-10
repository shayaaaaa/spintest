// Presents one GGUF file as llama.cpp "gguf-split" parts (name-00001-of-0000N.gguf) for Safari's engine.
// Why: Safari's build of llama.cpp is 32-bit, and it can't read far into one file:
// - file positions are 32-bit signed numbers there, so a read past 2,147,483,647 bytes (2 GiB) gets position -1 and
//   fails with "unexpectedly reached end of file" (a 2.9 GB file failed at 2.0 GB on an iPhone);
// - its GGUF reader adds up the sizes of all tensors in one file in a 32-bit number, so one file with more than 4 GB
//   of tensor data fails ("size overflow, cannot accumulate size").
// llama.cpp loads split parts one by one, as one model, so every read stays within a ~1 GB part.
// The parts are normally built on the fly (virtualParts): each is a small new header followed by a slice of the
// original file, so nothing is copied or written. splitGGUF, which writes the parts out, is the fallback for a browser
// that can't read such combined files correctly.
import * as vfs from '../../core/vfs.js';

export const SPLIT_OVER = 2.0e9;        // split single files bigger than this (reads past 2,147,483,647 bytes fail)
export const PART_BYTES = 1024 ** 3;    // about 1 GB per part (a part is bigger only if one tensor is)
const CHUNK = 16 * 1024 * 1024;

const T = { U8: 0, I8: 1, U16: 2, I16: 3, U32: 4, I32: 5, F32: 6, BOOL: 7, STR: 8, ARR: 9, U64: 10, I64: 11, F64: 12 };
const FIXED = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };

// Parses the header: KV records (raw byte ranges, so they can be copied as they are) and tensor infos.
function parseHeader(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let p = 0;
  const u32 = () => { const x = v.getUint32(p, true); p += 4; return x; };
  const u64 = () => { const x = v.getBigUint64(p, true); p += 8; return Number(x); };
  const str = () => { const n = u64(); if (p + n > bytes.length) throw new RangeError('header'); const s = new TextDecoder().decode(bytes.subarray(p, p + n)); p += n; return s; };
  const skip = (type) => {
    if (type in FIXED) { p += FIXED[type]; return; }
    if (type === T.STR) { const n = u64(); p += n; return; } // (not `p += u64()`: that reads p before u64 moves it)
    if (type === T.ARR) {
      const et = u32(), n = u64();
      if (et in FIXED) p += FIXED[et] * n;
      else for (let i = 0; i < n; i++) skip(et);
      return;
    }
    throw new Error('Unknown GGUF value type ' + type);
  };
  if (u32() !== 0x46554747) throw new Error('Not a GGUF file');
  const version = u32();
  if (version < 2) throw new Error('GGUF version 1 files can\'t be split');
  const nTensors = u64(), nKV = u64();
  const kvs = [];
  let alignment = 32, splitCount = 0;
  for (let i = 0; i < nKV; i++) {
    const start = p, key = str(), type = u32(), vstart = p;
    skip(type);
    if (p > bytes.length) throw new RangeError('header');
    if (key === 'general.alignment' && type === T.U32) alignment = v.getUint32(vstart, true);
    if (key === 'split.count') splitCount = type === T.U16 ? v.getUint16(vstart, true) : type === T.U32 ? v.getUint32(vstart, true) : 0;
    kvs.push({ key, type, vstart, start, end: p });
  }
  const tensors = [];
  for (let i = 0; i < nTensors; i++) {
    const start = p;
    const name = str();
    const nd = u32();
    const dims = [];
    for (let d = 0; d < nd; d++) dims.push(u64());
    const type = u32();
    const offset = u64();
    if (p > bytes.length) throw new RangeError('header');
    tensors.push({ start, end: p, offset, name, dims, type });
  }
  const dataStart = Math.ceil(p / alignment) * alignment;
  return { version, kvs, tensors, alignment, splitCount, dataStart };
}

// Reads as much of the file as the header needs (tokenizer metadata can be tens of MB).
export async function readHeader(file) {
  for (let n = 16 * 1024 * 1024; ; n *= 2) {
    const bytes = new Uint8Array(await file.slice(0, Math.min(n, file.size)).arrayBuffer());
    try { return { h: parseHeader(bytes), bytes }; }
    catch (e) { if (!(e instanceof RangeError) || n >= file.size || n > 512 * 1024 * 1024) throw e; }
  }
}

export const partName = (stem, i, n) => `${stem}-${String(i + 1).padStart(5, '0')}-of-${String(n).padStart(5, '0')}.gguf`;

// Plans the parts: consecutive tensors (they are stored in order), about PART_BYTES of data each.
export async function planSplit(file, { partBytes = PART_BYTES } = {}) {
  const { h, bytes } = await readHeader(file);
  if (h.splitCount > 1) return null; // already a split part
  const t = h.tensors;
  for (let i = 1; i < t.length; i++) if (t[i].offset < t[i - 1].offset) throw new Error('This GGUF stores its tensors out of order and can\'t be split here.');
  const dataBytes = file.size - h.dataStart;
  const size = (i) => (i + 1 < t.length ? t[i + 1].offset : dataBytes) - t[i].offset;
  const groups = [];
  let cur = null;
  for (let i = 0; i < t.length; i++) {
    const s = size(i);
    if (!cur || (cur.bytes + s > partBytes && cur.count > 0)) { cur = { first: i, count: 0, base: t[i].offset, bytes: 0 }; groups.push(cur); }
    cur.count++; cur.bytes += s;
  }
  return { h, bytes, groups };
}

function kvBytes(key, type, value) {
  const k = new TextEncoder().encode(key);
  const valueSize = type === T.U16 ? 2 : 4;
  const out = new Uint8Array(8 + k.length + 4 + valueSize);
  const v = new DataView(out.buffer);
  v.setBigUint64(0, BigInt(k.length), true); out.set(k, 8);
  v.setUint32(8 + k.length, type, true);
  if (type === T.U16) v.setUint16(12 + k.length, value, true); else v.setInt32(12 + k.length, value, true);
  return out;
}

function partHeader({ h, bytes }, g, i, n) {
  const pieces = [];
  const head = new Uint8Array(24);
  const hv = new DataView(head.buffer);
  hv.setUint32(0, 0x46554747, true); hv.setUint32(4, 3, true);
  hv.setBigUint64(8, BigInt(g.count), true);
  // First part: every original key (except any old split.* keys); other parts: just alignment (if any) and split keys.
  const keep = i === 0 ? h.kvs.filter(k => !k.key.startsWith('split.')) : h.kvs.filter(k => k.key === 'general.alignment');
  hv.setBigUint64(16, BigInt(keep.length + 3), true);
  pieces.push(head);
  for (const k of keep) pieces.push(bytes.subarray(k.start, k.end));
  pieces.push(kvBytes('split.no', T.U16, i), kvBytes('split.count', T.U16, n), kvBytes('split.tensors.count', T.I32, h.tensors.length));
  for (let j = g.first; j < g.first + g.count; j++) {
    const ti = h.tensors[j];
    const rec = bytes.slice(ti.start, ti.end);
    new DataView(rec.buffer).setBigUint64(rec.length - 8, BigInt(ti.offset - g.base), true);
    pieces.push(rec);
  }
  let len = pieces.reduce((a, b) => a + b.length, 0);
  const pad = (Math.ceil(len / h.alignment) * h.alignment) - len;
  if (pad) pieces.push(new Uint8Array(pad));
  len += pad;
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of pieces) { out.set(p, o); o += p.length; }
  return out;
}

// The parts as Files made from the original without copying it: header bytes plus a slice of the original's tensor
// data (a Blob slice is read from storage only when the engine asks for those bytes). Returns null when the file needs
// no split. Each part has of(src): the same part made from another handle of the original (for reading it again).
export async function virtualParts(file, name, { partBytes = PART_BYTES } = {}) {
  const plan = await planSplit(file, { partBytes });
  if (!plan || plan.groups.length < 2) return null;
  const n = plan.groups.length;
  const stem = name.replace(/\.gguf$/i, '');
  const parts = plan.groups.map((g, i) => {
    const header = partHeader(plan, g, i, n), from = plan.h.dataStart + g.base, pname = partName(stem, i, n);
    const of = (src) => new File([header, src.slice(from, from + g.bytes)], pname);
    return { name: pname, size: header.length + g.bytes, of, file: of(file), header, from };
  });
  // Where the second part's header meets the original's bytes, it must read as exactly those bytes.
  const p = parts[1], h = p.header.length, want = new Uint8Array(64);
  want.set(p.header.subarray(h - 16));
  want.set(new Uint8Array(await file.slice(p.from, p.from + 48).arrayBuffer()), 16);
  const got = new Uint8Array(await p.file.slice(h - 16, h + 48).arrayBuffer());
  if (p.file.size !== p.size || got.length !== 64 || got.some((x, i) => x !== want[i])) throw new Error('This browser read a combined file wrongly.');
  return parts;
}

// Splits dir/file into parts written in the same folder (the fallback). Returns the part file names, or null if it
// isn't needed.
// onProgress(fraction); shouldStop() → true aborts (parts are removed, the original is kept).
export async function splitGGUF(dir, name, { onProgress, shouldStop, partBytes = PART_BYTES } = {}) {
  const file = await vfs.getFile(`${dir}/${name}`);
  const plan = await planSplit(file, { partBytes });
  if (!plan || plan.groups.length < 2) return null;
  const n = plan.groups.length;
  const stem = name.replace(/\.gguf$/i, '');
  const names = plan.groups.map((_, i) => partName(stem, i, n));
  let done = 0;
  try {
    for (let i = 0; i < n; i++) {
      const g = plan.groups[i];
      const header = partHeader(plan, g, i, n);
      const w = await vfs.createWriteStream(`${dir}/${names[i]}`);
      try {
        await w.write(header);
        const from = plan.h.dataStart + g.base;
        for (let a = 0; a < g.bytes; a += CHUNK) {
          if (shouldStop?.()) throw Object.assign(new Error('Loading stopped.'), { cancelled: true });
          const b = Math.min(g.bytes, a + CHUNK);
          await w.write(new Uint8Array(await file.slice(from + a, from + b).arrayBuffer()));
          done += b - a;
          onProgress?.(done / (file.size - plan.h.dataStart));
        }
        await w.close();
      } catch (e) { await w.abort(); throw e; }
      const size = (await vfs.getFile(`${dir}/${names[i]}`)).size;
      if (size !== header.length + g.bytes) throw new Error(`Writing part ${i + 1} of ${n} came out the wrong size.`);
    }
  } catch (e) {
    for (const p of names) await vfs.rm(`${dir}/${p}`, { silent: true }).catch(() => {});
    if (/quota|space/i.test(String(e.name) + e.message)) throw Object.assign(new Error(`The phone ran out of space while preparing this model: it is rewritten once as smaller files, which needs about ${(file.size / 1e9).toFixed(1)} GB free for a few minutes. Nothing was lost. Free some space and try again.`), { stage: 'split' });
    throw e;
  }
  return names;
}
