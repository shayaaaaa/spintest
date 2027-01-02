// Map projection (UTM zone 10N), polygon helpers and number formats.
import C from './lib/clipper.js';
const E0 = 480000, N0 = 5427000, a = 6378137, f = 1 / 298.257222101, k0 = .9996, e2 = f * (2 - f), lon0 = -123 * Math.PI / 180;
// scene metres (x east, y north) -> [lat, lon]
export function toLatLon(x, y) {
  const E = x + E0 - 500000, M = (y + N0) / k0, mu = M / (a * (1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256)), e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
  const p = mu + (1.5 * e1 - 27 * e1 ** 3 / 32) * Math.sin(2 * mu) + (21 * e1 ** 2 / 16 - 55 * e1 ** 4 / 32) * Math.sin(4 * mu) + 151 * e1 ** 3 / 96 * Math.sin(6 * mu);
  const ep = e2 / (1 - e2), s = Math.sin(p), c = Math.cos(p), t = Math.tan(p), C1 = ep * c * c, T = t * t, N = a / Math.sqrt(1 - e2 * s * s), R = a * (1 - e2) / (1 - e2 * s * s) ** 1.5, D = E / (N * k0);
  const la = p - N * t / R * (D * D / 2 - (5 + 3 * T + 10 * C1 - 4 * C1 * C1 - 9 * ep) * D ** 4 / 24), lo = lon0 + (D - (1 + 2 * T + C1) * D ** 3 / 6 + (5 - 2 * C1 + 28 * T - 3 * C1 * C1 + 8 * ep + 24 * T * T) * D ** 5 / 120) / c;
  return [la * 180 / Math.PI, lo * 180 / Math.PI];
}
// [lat, lon] -> scene metres
export function toScene(la, lo) {
  const p = la * Math.PI / 180, l = lo * Math.PI / 180, ep = e2 / (1 - e2), s = Math.sin(p), c = Math.cos(p), t = Math.tan(p), N = a / Math.sqrt(1 - e2 * s * s), T = t * t, C1 = ep * c * c, A = c * (l - lon0);
  const M = a * ((1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256) * p - (3 * e2 / 8 + 3 * e2 ** 2 / 32 + 45 * e2 ** 3 / 1024) * Math.sin(2 * p) + (15 * e2 ** 2 / 256 + 45 * e2 ** 3 / 1024) * Math.sin(4 * p) - 35 * e2 ** 3 / 3072 * Math.sin(6 * p));
  return [500000 + k0 * N * (A + (1 - T + C1) * A ** 3 / 6 + (5 - 18 * T + T * T + 72 * C1 - 58 * ep) * A ** 5 / 120) - E0, k0 * (M + N * t * (A * A / 2 + (5 - T + 9 * C1 + 4 * C1 * C1) * A ** 4 / 24 + (61 - 58 * T + T * T + 600 * C1 - 330 * ep) * A ** 6 / 720)) - N0];
}

export const area = p => { let s = 0; for (let i = 0, j = p.length - 1; i < p.length; j = i++) s += p[j][0] * p[i][1] - p[i][0] * p[j][1]; return s / 2; };
export const centroid = p => { let x = 0, y = 0, A = 0; for (let i = 0, j = p.length - 1; i < p.length; j = i++) { const w = p[j][0] * p[i][1] - p[i][0] * p[j][1]; A += w; x += (p[j][0] + p[i][0]) * w; y += (p[j][1] + p[i][1]) * w; } return Math.abs(A) < 1e-6 ? p[0] : [x / 3 / A, y / 3 / A]; };
export const inside = (p, x, y) => { let c = false; for (let i = 0, j = p.length - 1; i < p.length; j = i++) if ((p[i][1] > y) !== (p[j][1] > y) && x < (p[j][0] - p[i][0]) * (y - p[i][1]) / (p[j][1] - p[i][1]) + p[i][0]) c = !c; return c; };
const S = 1000, up = ps => ps.map(p => p.map(q => ({ X: Math.round(q[0] * S), Y: Math.round(q[1] * S) }))), down = ps => ps.map(p => p.map(q => [q.X / S, q.Y / S]));
const keep = ps => ps.filter(p => p.length > 2 && Math.abs(area(p)) > 1.5);
// grow (+) or shrink (-) polygons by a distance in metres, square corners
export function offset(polys, d) { const o = new C.ClipperOffset(4, 250), r = new C.Paths(); o.AddPaths(C.Clipper.CleanPolygons(up(polys.map(ccw)), 20), C.JoinType.jtMiter, C.EndType.etClosedPolygon); o.Execute(r, d * S); return keep(down(r)); }
export const ccw = p => area(p) < 0 ? [...p].reverse() : p;
function op(type, A, B) { const c = new C.Clipper(), r = new C.Paths(); c.AddPaths(up(A.map(ccw)), C.PolyType.ptSubject, true); if (B) c.AddPaths(up(B.map(ccw)), C.PolyType.ptClip, true); c.Execute(type, r, C.PolyFillType.pftNonZero, C.PolyFillType.pftNonZero); return keep(down(C.Clipper.CleanPolygons(r, 20))); }
// joining lots: bridge survey slivers first so shared lines disappear
export const merge = polys => offset(op(C.ClipType.ctUnion, offset(polys, .5)), -.5);
export const minus = (A, B) => op(C.ClipType.ctDifference, A, B);
export const total = polys => polys.reduce((s, p) => s + area(p), 0);       // holes come back clockwise and subtract themselves
// length of boundary two lots share (within half a metre)
export function shared(A, B) {
  let s = 0; for (let i = 0, j = A.length - 1; i < A.length; j = i++) { const ax = A[j][0], ay = A[j][1], L = Math.hypot(A[i][0] - ax, A[i][1] - ay); if (L < .3) continue; const ux = (A[i][0] - ax) / L, uy = (A[i][1] - ay) / L;
    for (let k = 0, l = B.length - 1; k < B.length; l = k++) { const d0 = Math.abs((B[l][0] - ax) * uy - (B[l][1] - ay) * ux), d1 = Math.abs((B[k][0] - ax) * uy - (B[k][1] - ay) * ux); if (d0 > .6 || d1 > .6) continue; const t0 = (B[l][0] - ax) * ux + (B[l][1] - ay) * uy, t1 = (B[k][0] - ax) * ux + (B[k][1] - ay) * uy; s += Math.max(0, Math.min(L, Math.max(t0, t1)) - Math.max(0, Math.min(t0, t1))); } }
  return s;
}

export const SF = 10.7639104, FT = 3.2808399, AC = 4046.8564;
export const int = n => Math.round(n).toLocaleString('en-CA');
export const sf = m2 => int(m2 * SF);
export const acres = m2 => { const v = m2 / AC; return v >= 10 ? v.toFixed(1) : v.toFixed(2); };
export const money = k => k >= 1e6 ? `$${(k / 1e6).toFixed(2)}B` : k >= 1e5 ? `$${Math.round(k / 1e3)}M` : k >= 1e4 ? `$${(k / 1e3).toFixed(1)}M` : k >= 1000 ? `$${(k / 1e3).toFixed(1)}M` : `$${Math.round(k)}K`;
export const range = (lo, hi) => { if (!hi) return 'Not estimated'; if (hi < 1000) return `$${lo}–${hi}K`; const d = hi >= 1e5 ? 0 : hi >= 1e4 ? 1 : 2, s = v => (v / 1e3).toFixed(d); return `$${s(lo)}–${s(hi)}M`; };
export const pidText = p => p ? String(p).padStart(9, '0').replace(/(\d{3})(\d{3})(\d{3})/, '$1-$2-$3') : '';

// Vancouver and the North Shore write the direction first: 45 W 7th Ave, not 45 7th Ave W
export const streetName = (s, muni) => /Vancouver/.test(muni || '') ? s.replace(/^(.+?) ([EW])$/, '$2 $1') : s;
