import * as THREE from '../../vendor/three.min.js';
import { Terrain } from '../world/Map.js';
import { WORLD_PARS, useWorld, world } from './shade.js';

export const BORDER = 11;       // tiles of wild forest drawn beyond the playable edge
const RES = 4;                  // field samples per tile
const WATER_LEVEL = -0.16;

// ---- noise ----------------------------------------------------------------
export function hash(x, y, s = 0) {
  let h = (x * 374761393 + y * 668265263 + s * 1274126177) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function valueNoise(x, y, s) {
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  const a = hash(x0, y0, s), b = hash(x0 + 1, y0, s), c = hash(x0, y0 + 1, s), d = hash(x0 + 1, y0 + 1, s);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
const fbm = (x, y, s) => valueNoise(x, y, s) * 0.6 + valueNoise(x * 2.1, y * 2.1, s + 7) * 0.28 + valueNoise(x * 4.3, y * 4.3, s + 13) * 0.12;
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export function noiseTexture() {
  const N = 128, d = new Uint8Array(N * N * 4);
  const tile = (x, y, f, s) => { // wraps every N texels
    const p = N / f, x0 = Math.floor(x / f), y0 = Math.floor(y / f), fx = x / f - x0, fy = y / f - y0;
    const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy), h = (i, j) => hash((x0 + i) % p, (y0 + j) % p, s);
    return h(0, 0) * (1 - u) * (1 - v) + h(1, 0) * u * (1 - v) + h(0, 1) * (1 - u) * v + h(1, 1) * u * v;
  };
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    for (let c = 0; c < 4; c++) d[(y * N + x) * 4 + c] = 255 * (tile(x, y, 32, c) * 0.5 + tile(x, y, 16, c + 9) * 0.27 + tile(x, y, 8, c + 19) * 0.15 + tile(x, y, 4, c + 29) * 0.08);
  }
  const t = new THREE.DataTexture(d, N, N);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

// ---- the land -------------------------------------------------------------
export class Ground {
  constructor(scene, pack, map, resourceNodes, noise) {
    this.scene = scene; this.map = map;
    this.w = map.width; this.h = map.height;
    this.fw = (this.w + BORDER * 2) * RES + 1; this.fh = (this.h + BORDER * 2) * RES + 1;
    this.group = new THREE.Group();
    scene.add(this.group);

    this._fields(resourceNodes);
    this._land(pack, noise);
    this._water(noise);
    this._scatter(resourceNodes);
  }

  // Terrain is worked out on a fine grid from the map's tiles: height, and how
  // much of each ground type shows. Everything else samples these.
  _fields(nodes) {
    const { fw, fh, map } = this;
    const wet = new Float32Array(fw * fh), tilled = new Float32Array(fw * fh);
    const at = (i, j) => [i / RES - BORDER, j / RES - BORDER];
    for (let j = 0; j < fh; j++) for (let i = 0; i < fw; i++) {
      const [x, y] = at(i, j), tx = Math.floor(x), ty = Math.floor(y);
      const t = map.grid.inBounds(tx, ty) ? map.terrainAt(tx, ty) : Terrain.GRASS;
      wet[j * fw + i] = t === Terrain.WATER ? 1 : 0;
      tilled[j * fw + i] = t === Terrain.DIRT ? 1 : 0;
    }
    this.wet = blur(blur(wet, fw, fh, 3), fw, fh, 3);
    const dirt = blur(tilled, fw, fh, 4);

    this.height = new Float32Array(fw * fh);
    this.base = new Float32Array(fw * fh * 4); // dirt, rock, paving, forest floor
    const mines = nodes.filter((n) => n.resourceType !== 'lumber');
    const wild = new Float32Array(fw * fh);
    for (const t of map.trees) this._stamp(wild, t.x + 0.5, t.y + 0.5, 1.7, 1);
    for (let j = 0; j < fh; j++) for (let i = 0; i < fw; i++) {
      const [x, y] = at(i, j), k = j * fw + i;
      const out = Math.max(-x, -y, x - this.w, y - this.h, 0);
      const shore = this.wet[k] + (fbm(x * 0.9, y * 0.9, 3) - 0.5) * 0.18 * smooth(0.02, 0.4, this.wet[k]);
      this.wet[k] = shore;
      const bumps = (fbm(x * 0.22, y * 0.22, 1) - 0.5) * 0.34 + (fbm(x * 0.8, y * 0.8, 2) - 0.5) * 0.07;
      this.height[k] = bumps * (1 - smooth(0, 0.35, shore)) - smooth(0.18, 0.95, shore) * 1.05
        + smooth(0.5, BORDER, out) * (0.9 + fbm(x * 0.3, y * 0.3, 5) * 0.9);
      const patch = smooth(0.6, 0.74, fbm(x * 0.17 + 40, y * 0.17, 11));
      this.base[k * 4] = Math.max(dirt[k] * 0.85, patch * 0.8, smooth(0.08, 0.3, shore) * 0.95);
      this.base[k * 4 + 1] = smooth(0.66, 0.8, fbm(x * 0.24, y * 0.24 + 70, 17)) * 0.7 + smooth(0.4, 0.8, shore);
      this.base[k * 4 + 3] = Math.max(Math.min(1, wild[k]) * 0.8, smooth(-0.2, 1.2, out));
    }
    const grow = (x, y, r, c, a) => this._stamp(this.base, x, y, r, a, 4, c);
    for (const m of mines) { grow(m.x, m.y + 0.3, 2.7, 0, 1); grow(m.x, m.y, 1.7, 1, 0.9); }
    for (const road of map.roads) for (let i = 1; i < road.length; i++) {
      const [ax, ay] = road[i - 1], [bx, by] = road[i], n = Math.ceil(Math.hypot(bx - ax, by - ay) * 2);
      for (let k = 0; k <= n; k++) { const x = ax + (bx - ax) * k / n, y = ay + (by - ay) * k / n; grow(x + (fbm(x * 0.4, y * 0.4, 21) - 0.5) * 1.6, y + (fbm(x * 0.4, y * 0.4, 22) - 0.5) * 1.6, 1.25, 0, 0.74); }
    }
    for (const s of map.spawnPoints) { grow(s.x, s.y + 0.5, 4.2, 0, 0.72); }
    this.mix = Float32Array.from(this.base);
    this.pixels = new Uint8Array(fw * fh * 4);
    this.mixTexture = new THREE.DataTexture(this.pixels, fw, fh);
    this.mixTexture.magFilter = this.mixTexture.minFilter = THREE.LinearFilter;
    this._upload();
  }

  _stamp(field, x, y, r, amount, stride = 1, channel = 0) {
    const cx = (x + BORDER) * RES, cy = (y + BORDER) * RES, R = r * RES;
    for (let j = Math.max(0, Math.floor(cy - R)); j <= Math.min(this.fh - 1, cy + R); j++) {
      for (let i = Math.max(0, Math.floor(cx - R)); i <= Math.min(this.fw - 1, cx + R); i++) {
        const d = Math.hypot(i - cx, j - cy) / R;
        if (d >= 1) continue;
        const k = (j * this.fw + i) * stride + channel;
        field[k] = Math.max(field[k], amount * (1 - smooth(0.45, 1, d)));
      }
    }
  }

  _upload() {
    for (let i = 0; i < this.pixels.length; i++) this.pixels[i] = Math.min(255, this.mix[i] * 255);
    this.mixTexture.needsUpdate = true;
  }

  // Paves and wears down the ground around buildings as they come and go.
  setBuildings(list) {
    const key = list.map((b) => `${b.id}${b.underConstruction ? 'c' : ''}`).join();
    if (key === this.buildKey) return;
    this.buildKey = key;
    this.mix.set(this.base);
    for (const b of list) {
      const r = Math.max(b.footprint.w, b.footprint.h) / 2;
      this._stamp(this.mix, b.x, b.y, r + 1.5, 1, 4, 0);
      if (!b.underConstruction && b.paved) this._stamp(this.mix, b.x, b.y + 0.1, r + 0.95, 1, 4, 2);
    }
    this._upload();
  }

  heightAt(x, y) {
    const i = Math.min(Math.max((x + BORDER) * RES, 0), this.fw - 1.001), j = Math.min(Math.max((y + BORDER) * RES, 0), this.fh - 1.001);
    const i0 = Math.floor(i), j0 = Math.floor(j), fx = i - i0, fy = j - j0, k = j0 * this.fw + i0, h = this.height;
    return (h[k] * (1 - fx) + h[k + 1] * fx) * (1 - fy) + (h[k + this.fw] * (1 - fx) + h[k + this.fw + 1] * fx) * fy;
  }

  _land(pack, noise) {
    const step = 2, nx = (this.fw - 1) / step + 1, ny = (this.fh - 1) / step + 1;
    const pos = new Float32Array(nx * ny * 3), idx = [];
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      pos.set([i * step / RES - BORDER, this.height[j * step * this.fw + i * step], j * step / RES - BORDER], (j * nx + i) * 3);
      if (i < nx - 1 && j < ny - 1) { const a = j * nx + i, b = a + nx; idx.push(a, b, a + 1, a + 1, b, b + 1); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();

    const layer = (n) => pack.groundOrder.indexOf(n).toFixed(1);
    const mat = new THREE.MeshLambertMaterial();
    mat.onBeforeCompile = (s) => {
      useWorld(s);
      Object.assign(s.uniforms, {
        uLand: { value: pack.ground }, uMix: { value: this.mixTexture }, uNoise: { value: noise },
        uArea: { value: new THREE.Vector4(-BORDER, -BORDER, this.w + BORDER * 2, this.h + BORDER * 2) },
      });
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nout vec3 vWorld;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWorld = position;');
      s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\n${WORLD_PARS}
        in vec3 vWorld; uniform highp sampler2DArray uLand; uniform sampler2D uMix; uniform sampler2D uNoise; uniform vec4 uArea;
        vec3 land(float l, vec2 uv){ return texture(uLand, vec3(uv, l)).rgb; }
        float lum(vec3 c){ return dot(c, vec3(.34)); }
        // Ragged, texture-following edges rather than an even fade.
        void lay(inout vec3 c, vec3 t, float k, float n){
          float e = k + (n - .5) * .75 * step(.02, k) + (lum(t) - .42) * .4;
          float w = smoothstep(.44, .56, e);
          c = mix(c, c * .62, smoothstep(.3, .46, e) * (1. - w)); c = mix(c, t, w);
        }`)
        .replace('#include <map_fragment>', `
          vec2 g = vWorld.xz; vec4 k = texture(uMix, (g - uArea.xy) / uArea.zw);
          float big = texture(uNoise, g * .021).r, mid = texture(uNoise, g * .13 + .3).g, fine = texture(uNoise, g * .45).b;
          vec3 c = mix(land(${layer('grass')}, g * .23), land(${layer('grass2')}, g * .27), smoothstep(.42, .62, big * .6 + mid * .4));
          c *= .86 + .3 * mid; c = mix(c, c * vec3(1.12, 1.04, .7), smoothstep(.5, .75, texture(uNoise, g * .05 + .6).a) * .55);
          lay(c, land(${layer('forest')}, g * .25), k.a * .92, mid * .5 + fine * .5);
          lay(c, land(${layer('dirt')}, g * .24), k.r * .95, mid * .6 + fine * .4);
          lay(c, land(${layer('rock')}, g * .3), k.g * .8, mid * .4 + fine * .6);
          lay(c, land(${layer('pave')}, g * .36), k.b, fine * .7 + mid * .3);
          c *= mix(1., .45, smoothstep(-.12, -.5, vWorld.y));
          diffuseColor.rgb = c;`)
        .replace('#include <opaque_fragment>', 'outgoingLight += diffuseColor.rgb * glowAt(vWorld.xz);\n#include <opaque_fragment>')
        .replace('#include <dithering_fragment>', 'gl_FragColor.rgb = fogged(gl_FragColor.rgb, vWorld.xz);');
    };
    const mesh = new THREE.Mesh(g, mat);
    mesh.receiveShadow = true; mesh.frustumCulled = false;
    this.group.add(mesh);
  }

  _water(noise) {
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    for (let y = 0; y < this.h; y++) for (let x = 0; x < this.w; x++) {
      if (this.map.terrainAt(x, y) === Terrain.WATER) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + 1); y1 = Math.max(y1, y + 1); }
    }
    this.waterUniforms = { uNoise: { value: noise }, uLight: { value: new THREE.Color(1, 1, 1) }, uSun: { value: new THREE.Color(1, 1, 1) }, uSunDir: { value: new THREE.Vector3(0, 1, 0) } };
    if (x1 < x0) return;
    x0 -= 1.5; y0 -= 1.5; x1 += 1.5; y1 += 1.5;
    const nx = Math.ceil((x1 - x0) * 3) + 1, ny = Math.ceil((y1 - y0) * 3) + 1, pos = [], deep = [], idx = [];
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const x = x0 + (x1 - x0) * i / (nx - 1), y = y0 + (y1 - y0) * j / (ny - 1);
      pos.push(x, WATER_LEVEL, y); deep.push(WATER_LEVEL - this.heightAt(x, y));
      if (i < nx - 1 && j < ny - 1) { const a = j * nx + i, b = a + nx; idx.push(a, b, a + 1, a + 1, b, b + 1); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('deep', new THREE.Float32BufferAttribute(deep, 1));
    g.setIndex(idx);
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, glslVersion: THREE.GLSL3,
      uniforms: { ...world, ...this.waterUniforms },
      vertexShader: 'in float deep; out float vDeep; out vec3 vWorld; void main(){ vDeep = deep; vWorld = position; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.); }',
      fragmentShader: `${WORLD_PARS} uniform sampler2D uNoise; uniform vec3 uLight; uniform vec3 uSun; uniform vec3 uSunDir; in float vDeep; in vec3 vWorld; out vec4 oColor;
        float wave(vec2 p){ float t = uTime; return texture(uNoise, p * .19 + vec2(t * .011, t * .006)).r * .55 + texture(uNoise, p * .43 - vec2(t * .013, -t * .017)).g * .3 + texture(uNoise, p * .95 + vec2(-t * .02, t * .024)).b * .15; }
        void main(){
          vec2 g = vWorld.xz; float t = uTime, h = wave(g);
          vec3 n = normalize(vec3((h - wave(g + vec2(.09, 0.))) * 5.5, 1., (h - wave(g + vec2(0., .09))) * 5.5));
          float edge = (h - .5) * .2, d = vDeep + edge; if (d < 0.) discard;
          vec3 c = mix(vec3(.23, .5, .47), vec3(.05, .21, .33), smoothstep(.03, .62, d));
          vec3 toEye = vec3(0., .83, .56), mid = normalize(uSunDir + toEye);
          c *= uLight * (.82 + .55 * n.x + .5 * n.z + .18);
          c += vec3(.3, .42, .52) * uLight * pow(1. - max(dot(n, toEye), 0.), 2.) * .8;
          c += uSun * pow(max(dot(n, mid), 0.), 190.) * .7;
          float foam = smoothstep(.11, .02, d + (texture(uNoise, g * .8).a - .5) * .1) * (.6 + .4 * sin(t * 1.2 - vDeep * 24. + h * 14.));
          c = mix(c, vec3(.86, .93, .95) * uLight, foam * .7) + glowAt(g) * .22;
          oColor = vec4(fogged(c, g), smoothstep(0., .07, d) * mix(.66, .95, smoothstep(.04, .45, d)));
        }`,
    });
    const mesh = new THREE.Mesh(g, mat);
    mesh.renderOrder = 1; mesh.frustumCulled = false;
    this.group.add(mesh);
  }

  // Trees past the map edge, and the small stuff: tufts, flowers, reeds, stones.
  _scatter(nodes) {
    this.forest = []; this.props = [];
    const { w, h, map } = this;
    for (let j = -BORDER; j < h + BORDER; j++) for (let i = -BORDER; i < w + BORDER; i++) {
      const x = i + 0.5 + (hash(i, j, 1) - 0.5) * 0.8, y = j + 0.5 + (hash(i, j, 2) - 0.5) * 0.8;
      const out = Math.max(-x, -y, x - w, y - h);
      if (out > 0.35 && out < BORDER - 0.6 && hash(i, j, 3) < 0.78) this.forest.push({ x, y, seed: hash(i, j, 4) * 1000 | 0 });
    }
    const clear = (x, y, r) => !nodes.some((n) => n.resourceType !== 'lumber' && Math.hypot(n.x - x, n.y - y) < r);
    const add = (model, x, y, scale, tint) => this.props.push({ model, x, y, z: this.heightAt(x, y), scale, yaw: hash(x * 97 | 0, y * 89 | 0) * 6.28, tint });
    for (let n = 0; n < 1500; n++) {
      const x = -4 + hash(n, 1) * (w + 8), y = -4 + hash(n, 2) * (h + 8), r = hash(n, 3), size = 0.7 + hash(n, 4) * 0.5;
      const k = Math.round((y + BORDER) * RES) * this.fw + Math.round((x + BORDER) * RES), wet = this.wet[k];
      const bare = this.base[k * 4], shade = this.base[k * 4 + 3], green = [0.62 + hash(n, 5) * 0.25, 0.68 + hash(n, 6) * 0.2, 0.55];
      if (wet > 0.16 && wet < 0.42) { if (r < 0.6) add('reeds', x, y, size, green); continue; }
      if (wet > 0.1 || map.spawnPoints.some((s) => Math.hypot(s.x - x, s.y - y) < 3.4)) continue;
      if (r < 0.62) { if (bare < 0.35) add('grassA', x, y, size * 0.7, green); }
      else if (r < 0.7) { if (bare < 0.25 && shade < 0.3) add('flowers', x, y, size * 0.8, WHITE); }
      else if (r < 0.82) { if (shade > 0.35) add('ferns', x, y, size, green); }
      else if (r < 0.85) { if (shade > 0.35 && clear(x, y, 3)) add('bushA', x, y, size * 0.6, green); }
      else if (r < 0.93 && clear(x, y, 2)) add('cragA', x, y, 0.1 + hash(n, 7) * 0.16, [0.95, 0.92, 0.88]);
    }
  }

  dispose() {
    this.scene.remove(this.group);
    this.group.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
    this.mixTexture.dispose();
  }
}
const WHITE = [1, 1, 1];

function blur(src, w, h, r) {
  const tmp = new Float32Array(src.length), out = new Float32Array(src.length), n = r * 2 + 1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0; for (let k = -r; k <= r; k++) s += src[y * w + Math.min(w - 1, Math.max(0, x + k))]; tmp[y * w + x] = s / n; }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0; for (let k = -r; k <= r; k++) s += tmp[Math.min(h - 1, Math.max(0, y + k)) * w + x]; out[y * w + x] = s / n; }
  return out;
}
