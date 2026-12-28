// The hot part of Crowd.step() in a packed crowd: how the neighbours push the one that is thinking. The same rules as the
// plain loop there and as squeeze() and spots() in js/crowd.js, which stay in use where WebAssembly is not allowed.
// Build: sh wasm/build.sh   (writes js/press.js)
typedef double f; typedef unsigned u32;
#define W 80
#define H 100
#define X0 40
#define Z0 90
#define CELL 1.6
#define BIG 1.6
#define ROOM 300
#define STRIPS 4
#define STRIP (CELL / STRIPS)
#define BIGS 12
#define EX(n) __attribute__((export_name(#n))) n
#define floor __builtin_floor
#define sqrt __builtin_sqrt

static int from[W * H + 1], bigAt[W * H * BIGS]; static f full[W * H]; static float strip[W * H * STRIPS], mean[W * H]; static unsigned char bigN[W * H];
static f out[2], soften[8];
static int *list, *seenBy; static f *lx, *lz, *ls;
extern unsigned char __heap_base;
static u32 dice = 88675123;
static f px, pz, S; static int me; static u32 id;

// Where the lists are: the fixed ones, then list, seenBy, lx, lz, ls with `size` places each.
int EX(place)(int what, int size) {
  char *p = (char *)(((u32)&__heap_base + 15) & ~15u);
  list = (int *)p; seenBy = list + size; lx = (f *)(((u32)(seenBy + size) + 15) & ~15u); lz = lx + size; ls = lz + size;
#define AT(n, a) case n: return (int)(a);
  switch (what) { AT(0, from) AT(1, full) AT(2, strip) AT(3, mean) AT(4, bigN) AT(5, bigAt) AT(6, out) AT(7, soften) AT(8, list) AT(9, seenBy) AT(10, lx) AT(11, lz) AT(12, ls) }
  return (int)(ls + size);   // where it all ends
}
static inline f roll(void) { dice ^= dice << 13; dice ^= dice >> 17; dice ^= dice << 5; return dice * 2.3283064365386963e-10; }
static inline f log2of(f v) { union { f d; unsigned long long b; } q = { v }; int e = (int)(q.b >> 52) - 1023; q.b = (q.b & 0xfffffffffffffull) | 0x3ff0000000000000ull; f m = q.d - 1; return e + m * (1.4249 - 0.4249 * m); }

static inline void shove(int e) {
  f ox = px - lx[e], oz = pz - lz[e], od = ox * ox + oz * oz, min = 0.35 * (S + ls[e]);
  if (od >= min * min || od <= 0.0001 || list[e] == me) return;
  if (ls[e] > BIG) { int o = list[e]; if (seenBy[o] == (int)id) return; seenBy[o] = id; }
  f k = min * 0.5 / sqrt(od) - 0.5;
  px += ox * k; pz += oz * k;
}

static void spots(int c, f n, f soft) {
  f x0 = (c / H - X0) * CELL, x1 = x0 + CELL, z0 = (c % H - Z0) * CELL, min = 0.35 * (S + mean[c]), min2 = min * min, even = soft / STRIPS, own = 1 - soft;
  const float *st = strip + c * STRIPS;
  f x = px, z = pz, reach[STRIPS], start[STRIPS], deepBy[STRIPS];
  while (n > 0) {
    f xa = x - min > x0 ? x - min : x0, wide = (x + min < x1 ? x + min : x1) - xa, za = z - min, zb = z + min, near = 0;
    if (wide <= 0) break;
    for (int b = 0; b < STRIPS; b++) {
      f a = z0 + b * STRIP, lo = a > za ? a : za, deep = (a + STRIP < zb ? a + STRIP : zb) - lo, v = st[b], r = deep > 0 && v > 0 ? (v * own + even) * deep / STRIP : 0;
      reach[b] = r; start[b] = lo; deepBy[b] = r > 0 ? deep / r : 0; near += r;
    }
    f share = near * wide / CELL;
    if (share < 1e-6) break;
    int todo = (int)(n * share + roll()), now = todo > 6 ? 6 : todo;
    f perX = wide / 65536, perZ = near / 65536;
    for (int j = 0; j < now; j++) {
      dice ^= dice << 13; dice ^= dice >> 17; dice ^= dice << 5;
      f r = (dice >> 16) * perZ; int b = 0;
      while (b < STRIPS - 1 && r >= reach[b]) r -= reach[b++];
      f ox = x - xa - (dice & 65535) * perX, oz = z - start[b] - r * deepBy[b], od = ox * ox + oz * oz;
      if (od >= min2 || od <= 0.0001) continue;
      f k = min * 0.5 / sqrt(od) - 0.5;
      x += ox * k; z += oz * k;
    }
    if (todo <= 6) break;
    n -= 6 / share;
  }
  px = x; pz = z;
}

static void squeeze(int c0, int n, int type) {
  f count[5], all = 0, sum = 0, soft = 0, more = 1; int many = 0;
  for (int b = 0; b < n; b++) { f v = count[b] = full[c0 + b]; all += v; if (v > 40) { many++; sum += v; } }
  if (all > ROOM) {
    f crush = all / ROOM;
    more = crush > 4 ? 2 : 1 + (crush - 1) / 3;
    f l = log2of(crush), u = l * soften[6];
    soft = type > 4 ? 0 : soften[type] * (u > 1 ? 1 : u) + (l > 3 ? (l - 3) * soften[7] : 0);
    if (soft > 0.95) soft = 0.95;
  }
  if (many > 1) { f mid = sum / many; all = 0; for (int b = 0; b < n; b++) { f v = full[c0 + b]; if (v > 40) count[b] = v + (mid - v) * soft; all += count[b]; } }
  f left = all > ROOM ? ROOM : all, skip = 0; int b = 0;
  if (all > ROOM) { skip = roll() * all; while (b < n - 1 && skip >= count[b]) skip -= count[b++]; }
  for (int q = 0; q <= n && left > 1e-9; q++) {
    int c = c0 + b, s = from[c], rows = from[c + 1] - s; f room = count[b] - skip, m = left < room ? left : room, has = full[c];
    if (m > 0 && has > rows) {
      int bigs = bigN[c], half = bigs >> 1; f share = m / has, rest = m - bigs * share;
      for (int k = 0; k < half; k++) if (roll() < share) shove(bigAt[c * BIGS + k]);
      if (rest > 0) spots(c, rest * more, soft);
      for (int k = half; k < bigs; k++) if (roll() < share) shove(bigAt[c * BIGS + k]);
    } else if (m > 0) {
      int k = m >= rows ? 0 : (int)(roll() * rows), j = (int)(m + roll());
      for (j = j > rows ? rows : j; j > 0; j--) { shove(s + k); if (++k == rows) k = 0; }
    }
    left -= m; skip = 0;
    if (++b == n) b = 0;
  }
}

// One of row `i`, size `size`, at x, z: its new place is left in `out`.
void EX(press)(int i, int stamp, f x, f z, f size, int type, int ca, int cb) {
  px = x; pz = z; S = size; me = i; id = stamp;
  int reach = S > BIG ? 2 : 1, b0 = cb - reach < 0 ? 0 : cb - reach, b1 = (cb + reach > H - 1 ? H - 1 : cb + reach) + 1, a0 = ca - reach < 0 ? 0 : ca - reach, a1 = ca + reach > W - 1 ? W - 1 : ca + reach;
  for (int a = a0; a <= a1; a++) {
    int start = from[a * H + b0], m = from[a * H + b1] - start, most = m > ROOM ? ROOM : m; f all = 0;
    for (int c = a * H + b0; c < a * H + b1; c++) all += full[c];
    if (all > m) { squeeze(a * H + b0, b1 - b0, type); continue; }
    int q = m > ROOM ? (int)((id * 7u) % (u32)m) : 0;
    for (int j = 0; j < most; j++) { shove(start + q); if (++q == m) q = 0; }
  }
  out[0] = px; out[1] = pz;
}
