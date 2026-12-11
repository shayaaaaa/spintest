// The memory test (memory-test.html, Studio → Memory): measures how much memory this device really lets a web page
// hold, by filling memory in 64 MB steps until the system closes the page, the browser refuses more, or a safety
// limit is reached. iOS gives no warning and no error: it ends the page's process (WebKit charges the page's GPU
// buffers to that process too), so every step is saved first and the page that opens next finishes the result.
// Results stay in this browser's localStorage, so each phone, tablet or computer measures itself.

export const MEMTEST_KEY = 'aia.memTest';
export const MODEL_MEMORY_KEY = 'aia.modelMemory'; // what loads have taught platform.modelMemoryGB
export const STEP = 64 * 1024 * 1024;
const KEEP = 30;

export function memTests() {
  try {
    const s = JSON.parse(localStorage.getItem(MEMTEST_KEY) || 'null');
    if (s && Array.isArray(s.runs)) return { runs: s.runs, cur: s.cur || null };
  } catch {}
  return { runs: [], cur: null };
}
export function saveMemTests(s) { try { localStorage.setItem(MEMTEST_KEY, JSON.stringify(s)); } catch {} }
export function clearMemTests() { try { localStorage.removeItem(MEMTEST_KEY); } catch {} }

// How a test ended. closed/refused/lost found the limit; limit/slow mean the device has at least that much.
export const ENDS = {
  closed: 'the system closed the page at its limit',
  refused: 'the browser refused to give more',
  lost: 'the GPU was reset by the browser',
  limit: "stopped at the test's safety limit, before the device's limit",
  slow: 'stopped because the device slowed down a lot (it was running out of memory)',
  stopped: 'you stopped it',
  left: 'stopped when the page was left',
  interrupted: 'the page was closed or left during the test',
  unsupported: 'not available in this browser',
  error: 'failed',
};
const EXACT = new Set(['closed', 'refused', 'lost']);
const FLOOR = new Set(['limit', 'slow']);

// Adds a finished run to the history. A run that found the limit replaces what model loads had taught the app about
// crashes (platform.modelMemoryGB): the measurement is better than those guesses.
export function recordRun(run) {
  const s = memTests();
  s.cur = null;
  s.runs = [run, ...s.runs.filter(r => r.id !== run.id)].slice(0, KEEP);
  saveMemTests(s);
  if (EXACT.has(run.end) && run.bytes > 0) {
    try {
      const m = JSON.parse(localStorage.getItem(MODEL_MEMORY_KEY) || '{}');
      delete m.crash; delete m.crashAt;
      localStorage.setItem(MODEL_MEMORY_KEY, JSON.stringify(m));
    } catch {}
  }
  return run;
}

// A test still marked running when a page opens: the page that ran it went away without saying so (leaving it on
// purpose marks the run), so the system closed it. Its last saved step is about how much the page held.
export function finishClosedTest(now = Date.now()) {
  const c = memTests().cur;
  if (!c) return null;
  const { state, ...run } = c;
  run.end = state === 'left' ? 'left' : now - (c.last || c.started || 0) < 15 * 60e3 ? 'closed' : 'interrupted';
  run.ended = now;
  return recordRun(run);
}

// What the tests say a model can use here: {gb, exact, run, at} or null. A limit the GPU test found comes first
// (models run on the GPU), then one the CPU test found (on iOS both count against the same limit). Of a kind's last
// three such results the smallest, since free memory varies with what else runs (on an iPhone, Apple Intelligence
// loads its own model now and then). A run that stopped before any limit only says "at least this much".
export function measuredMemory(runs = memTests().runs) {
  const at = (r) => r.ended || r.started;
  const exactOf = (kind) => {
    const xs = runs.filter(r => r.kind === kind && r.bytes > 0 && EXACT.has(r.end)).slice(0, 3);
    return xs.length ? { run: xs.reduce((a, b) => (b.bytes < a.bytes ? b : a)), at: at(xs[0]) } : null;
  };
  const floorOf = (kind) => runs.find(r => r.kind === kind && r.bytes > 0 && FLOOR.has(r.end)) || null;
  const exact = (x) => ({ gb: x.run.bytes / 1e9, exact: true, run: x.run, at: x.at });
  const floor = (r) => ({ gb: r.bytes / 1e9, exact: false, run: r, at: at(r) });
  const g = exactOf('gpu');
  if (g) return exact(g);
  const c = exactOf('cpu'), gf = floorOf('gpu');
  if (c) return gf && gf.bytes > c.run.bytes ? floor(gf) : exact(c);
  const f = [gf, floorOf('cpu')].filter(Boolean).sort((a, b) => b.bytes - a.bytes)[0];
  return f ? floor(f) : null;
}

export function describeDevice(d = {}) {
  const ua = d.ua || '';
  const kind = /iPad/.test(ua) || (/Macintosh/.test(ua) && d.touch) ? 'iPad' : /iPhone/.test(ua) ? 'iPhone' : /Android/.test(ua) ? (/Mobile/.test(ua) ? 'Android phone' : 'Android tablet')
    : /Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows PC' : /CrOS/.test(ua) ? 'Chromebook' : /Linux/.test(ua) ? 'Linux computer' : 'Device';
  let r;
  const browser = (r = /(?:Edg|EdgiOS|EdgA)\/([\d.]+)/.exec(ua)) ? `Edge ${r[1].split('.')[0]}` : (r = /(?:CriOS|Chrome)\/([\d]+)/.exec(ua)) ? `Chrome ${r[1]}`
    : (r = /(?:FxiOS|Firefox)\/([\d.]+)/.exec(ua)) ? `Firefox ${r[1].split('.')[0]}` : (r = /Version\/([\d.]+).*Safari/.exec(ua)) ? `Safari ${r[1]}` : 'browser';
  return [kind, browser, d.cores ? `${d.cores} CPU cores` : '', d.gpu ? `GPU ${[d.gpu.vendor, d.gpu.arch].filter(Boolean).join(' ') || 'yes'}` : ''].filter(Boolean).join(' · ');
}

export const fmtGB = (b) => `${(b / 1e9).toFixed(b >= 10e9 ? 1 : 2)} GB`;

export function runLine(r) {
  const when = new Date(r.ended || r.started).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  return `${when} · ${r.kind === 'gpu' ? 'GPU' : 'CPU'} test · ${fmtGB(r.bytes || 0)} · ${ENDS[r.end] || r.end}${r.note ? ` (${r.note})` : ''}`;
}

// One line for load reports ("Copy details").
export function memTestSummary() {
  const m = measuredMemory();
  if (!m) return 'Memory test: not run on this device (Studio → Memory)';
  return `Memory test: ${m.exact ? 'about' : 'at least'} ${fmtGB(m.run.bytes)} (${m.run.kind === 'gpu' ? 'GPU' : 'CPU'} test, ${ENDS[m.run.end]}, ${new Date(m.at).toISOString().slice(0, 10)}; ${memTests().runs.length} run(s) saved)`;
}
