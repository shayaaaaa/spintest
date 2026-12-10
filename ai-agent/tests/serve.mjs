// Static server that behaves like GitHub Pages (no special headers), serving the repo root so the app lives at
// http://localhost:PORT/ai-agent/. Usage: node tests/serve.mjs [port]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const port = Number(process.argv[2] || process.env.PORT || 8080);
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.woff2': 'font/woff2', '.bin': 'application/octet-stream', '.md': 'text/markdown' };

// Test bytes: byte i is testByte(i). /__test/bytes/N serves N of them and, like some servers, ignores Range.
export const testByte = (i) => (i * 31 + Math.floor(i / 2048)) & 255;
export function testBytes(start, len) { const b = Buffer.alloc(len); for (let k = 0; k < len; k++) b[k] = testByte(start + k); return b; }

export function start(p = port) {
  const server = http.createServer((req, res) => {
    let u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const tb = /^\/__test\/bytes\/(\d+)$/.exec(u);
    if (tb) {
      const n = Number(tb[1]);
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': n, 'Cache-Control': 'no-store' });
      if (req.method === 'HEAD') return res.end();
      let at = 0;
      const pump = () => { while (at < n) { const len = Math.min(1 << 20, n - at); const ok = res.write(testBytes(at, len)); at += len; if (!ok) return res.once('drain', pump); } res.end(); };
      res.on('close', () => { at = n + 1; });
      return pump();
    }
    let f = path.join(root, u);
    if (!f.startsWith(root)) { res.writeHead(403); return res.end(); }
    try { if (fs.statSync(f).isDirectory()) f = path.join(f, 'index.html'); } catch {}
    fs.stat(f, (err, st) => {
      if (err) { res.writeHead(404); return res.end('not found'); }
      const headers = { 'Content-Type': types[path.extname(f)] || 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': 'no-cache' };
      res.writeHead(200, headers);
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(f).pipe(res);
    });
  });
  return new Promise(r => server.listen(p, () => r(server)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) start().then(() => console.log(`serving ${root} on http://localhost:${port}/ai-agent/`));
