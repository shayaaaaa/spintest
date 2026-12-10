// OPFS writer on sync access handles (a worker-only API): for browsers without FileSystemFileHandle.createWritable,
// and for writing at any position of a file whose bytes must land in the file at once (parallel, resumable downloads).
const streams = new Map();
let seq = 0;

// A handle left open by a page that was just closed or reloaded can hold the file's lock for a moment.
async function syncHandle(fh) {
  for (let i = 0; ; i++) {
    try { return await fh.createSyncAccessHandle(); }
    catch (e) { if (i >= 20 || e?.name !== 'NoModificationAllowedError') throw e; await new Promise(r => setTimeout(r, 250)); }
  }
}

async function handleFor(rootName, path) {
  let d = await (await navigator.storage.getDirectory()).getDirectoryHandle(rootName, { create: true });
  const parts = path.split('/').filter(Boolean);
  const name = parts.pop();
  for (const p of parts) d = await d.getDirectoryHandle(p, { create: true });
  return d.getFileHandle(name, { create: true });
}

self.onmessage = async (e) => {
  const { id, op, root, path } = e.data;
  try {
    let result = null;
    if (op === 'write') {
      const ah = await (await handleFor(root, path)).createSyncAccessHandle();
      try {
        const bytes = new Uint8Array(e.data.data);
        if (e.data.append) ah.write(bytes, { at: ah.getSize() });
        else { ah.truncate(0); ah.write(bytes, { at: 0 }); }
        ah.flush();
      } finally { ah.close(); }
    } else if (op === 'open') {
      const ah = await (await handleFor(root, path)).createSyncAccessHandle();
      if (!e.data.offset) ah.truncate(0);
      const sid = ++seq;
      streams.set(sid, { ah, pos: e.data.offset || 0 });
      result = sid;
    } else if (op === 'chunk') {
      const s = streams.get(e.data.sid);
      const bytes = new Uint8Array(e.data.data);
      s.ah.write(bytes, { at: s.pos });
      s.pos += bytes.byteLength;
    } else if (op === 'openAt') {
      // Random-access writer; size (if given) sets the file's final length up front, so a full disk shows at once.
      const ah = await syncHandle(await handleFor(root, path));
      try { if (e.data.size != null && ah.getSize() !== e.data.size) ah.truncate(e.data.size); }
      catch (err) { ah.close(); throw err; }
      const sid = ++seq;
      streams.set(sid, { ah, pos: 0 });
      result = sid;
    } else if (op === 'writeAt') {
      const s = streams.get(e.data.sid);
      if (!s) throw new Error('Writer is closed');
      const bytes = new Uint8Array(e.data.data);
      const n = s.ah.write(bytes, { at: e.data.pos });
      if (n !== bytes.byteLength) throw new Error(`Short write (${n} of ${bytes.byteLength} bytes)`);
    } else if (op === 'flush') {
      streams.get(e.data.sid)?.ah.flush();
    } else if (op === 'close') {
      const s = streams.get(e.data.sid);
      if (s) { s.ah.flush(); s.ah.close(); streams.delete(e.data.sid); }
    }
    self.postMessage({ id, result });
  } catch (err) {
    self.postMessage({ id, error: String(err?.message || err), name: err?.name });
  }
};
