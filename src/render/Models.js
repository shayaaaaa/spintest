import * as THREE from '../../vendor/three.min.js';
import { WORLD_PARS, useWorld } from './shade.js';

// Characters carry their animation as whole meshes, one per keyframe, the way
// games of this vintage stored them. All of it lives in a single integer
// texture; the vertex shader reads two keyframes and blends. That lets every
// copy of a unit be at its own point of its own animation within one draw call.
const ATLAS_W = 2048;
const SPAN = 10, FLOOR = -3; // tiles covered by the 16-bit positions
const FLOATS = 20;

const VERT_PARS = /* glsl */`
uniform highp usampler2D uAnim;
in vec4 i0; in vec4 i1; in vec4 i2; in vec4 i3; in vec4 i4; in vec2 tuv; in vec2 tat;
out vec2 vTuv; flat out vec2 vTat; out vec3 vWorld; out float vHigh; flat out vec4 vTeam; flat out vec4 vTint; flat out float vReveal;
vec3 animAt(int o, out vec3 n){
  uvec4 t = texelFetch(uAnim, ivec2(o & ${ATLAS_W - 1}, o >> 11), 0);
  vec2 e = vec2(float(t.w & 255u), float(t.w >> 8u)) / 255. * 2. - 1.;
  n = vec3(e, 1. - abs(e.x) - abs(e.y));
  if (n.z < 0.) n.xy = (1. - abs(n.yx)) * vec2(n.x >= 0. ? 1. : -1., n.y >= 0. ? 1. : -1.);
  return vec3(t.xyz) * ${(SPAN / 65535).toFixed(10)} + ${FLOOR.toFixed(1)};
}
void placed(out vec3 p, out vec3 n){
  vec3 nb; p = animAt(int(i1.x) + gl_VertexID, n);
  if (i1.z > .001) { p = mix(p, animAt(int(i1.y) + gl_VertexID, nb), i1.z); n = mix(n, nb, i1.z); }
  p *= i2.xyz; n /= i2.xyz; vHigh = p.y;
  float c = cos(i1.w), s = sin(i1.w);
  p.yz = vec2(c * p.y - s * p.z, s * p.y + c * p.z); n.yz = vec2(c * n.y - s * n.z, s * n.y + c * n.z);
  c = cos(i0.w); s = sin(i0.w);
  p.xz = vec2(c * p.x + s * p.z, c * p.z - s * p.x); n.xz = vec2(c * n.x + s * n.z, c * n.z - s * n.x);
  p += i0.xyz; n = normalize(n);
}
`;

const FRAG_PARS = /* glsl */`
uniform highp sampler2DArray uTex;
in vec2 vTuv; flat in vec2 vTat; in vec3 vWorld; in float vHigh; flat in vec4 vTeam; flat in vec4 vTint; flat in float vReveal;
float dither(){ vec2 p = floor(mod(gl_FragCoord.xy, 4.)); vec2 q = floor(p * .5), r = mod(p, 2.); return (mod(r.x + r.y * 2. + r.x * r.y * -4. + 4., 4.) * 4. + mod(q.x + q.y * 2. + q.x * q.y * -4. + 4., 4.) + .5) / 16.; }
vec4 surface(out float glow){
  vec4 t = texture(uTex, vec3(vTuv, vTat.x)); int m = int(vTat.y + .5); glow = 0.;
  if (vHigh > vReveal || dither() > vTint.a) discard;
  if (m == 1) { if ((t.a - .45) / max(fwidth(t.a), .0001) + .5 < .5) discard; }
  else if (m == 2) t.rgb = mix(vTeam.rgb * (.35 + .9 * dot(t.rgb, vec3(.34))), t.rgb, t.a);
  else if (m == 3) { float l = dot(t.rgb, vec3(.34)); t.rgb = mix(vTeam.rgb * (.12 + 1.25 * l) + l * l * .16, t.rgb, t.a); }
  else if (m == 4) glow = 1.;
  return vec4(t.rgb * vTint.rgb, 1.);
}
`;

const inject = (shader, uniforms) => {
  Object.assign(shader.uniforms, uniforms);
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\n${VERT_PARS}`)
    .replace('#include <beginnormal_vertex>', 'vec3 objectNormal, placedAt; placed(placedAt, objectNormal);')
    .replace('#include <begin_vertex>', `
      #ifndef USE_PLACED_NORMAL
      vec3 placedAt, unusedN; placed(placedAt, unusedN);
      #endif
      vec3 transformed = placedAt; vWorld = placedAt; vTuv = tuv; vTat = tat; vTeam = i3; vTint = i4; vReveal = i2.w;`);
  shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>\n${FRAG_PARS}`);
};

export class ModelLibrary {
  constructor(pack) {
    const { head, raw, base } = pack;
    this.defs = {};
    let total = 0;
    for (const m of Object.values(head.models)) for (const c of Object.values(m.clips)) total += c.f * c.v;
    const rows = Math.ceil(total / ATLAS_W);
    const atlas = new Uint16Array(ATLAS_W * rows * 4);
    let at = 0;
    for (const [name, m] of Object.entries(head.models)) {
      const def = this.defs[name] = { name, size: m.size, stride: m.stride || 1, lights: m.lights || [], clips: {} };
      for (const [clip, c] of Object.entries(m.clips)) {
        const n = c.f * c.v;
        const pos = new Uint16Array(raw, base + c.pos, n * 3), nor = new Uint8Array(raw, base + c.nor, n * 2);
        const k = c.ext.map((e) => e / SPAN), o = c.lo.map((l) => (l - FLOOR) / SPAN * 65535);
        for (let i = 0; i < n; i++) {
          const d = (at + i) * 4;
          atlas[d] = pos[i * 3] * k[0] + o[0];
          atlas[d + 1] = pos[i * 3 + 1] * k[1] + o[1];
          atlas[d + 2] = pos[i * 3 + 2] * k[2] + o[2];
          atlas[d + 3] = nor[i * 2] | (nor[i * 2 + 1] << 8);
        }
        const uv = new THREE.Float32BufferAttribute(Float32Array.from(new Int16Array(raw, base + c.uv, c.v * 2), (x) => x / 2048), 2);
        def.clips[clip] = {
          key: `${name}/${clip}`, size: m.size, base: at, frames: c.f, verts: c.v,
          height: c.lo[1] + c.ext[1], width: Math.max(c.ext[0], c.ext[2]),
          index: new THREE.BufferAttribute(new Uint16Array(raw, base + c.idx, c.i), 1),
          uv, at: new THREE.BufferAttribute(new Uint8Array(raw, base + c.at, c.v * 2), 2),
        };
        at += n;
      }
      def.height = def.clips.idle.height;
    }
    const anim = new THREE.DataTexture(atlas, ATLAS_W, rows, THREE.RGBAIntegerFormat, THREE.UnsignedShortType);
    anim.internalFormat = 'RGBA16UI';
    anim.minFilter = anim.magFilter = THREE.NearestFilter;
    anim.needsUpdate = true;

    this.materials = {}; this.depth = {};
    for (const size of Object.keys(pack.textures)) {
      const uniforms = { uAnim: { value: anim }, uTex: { value: pack.textures[size] } };
      this.materials[size] = this._litMaterial(uniforms, true);
      this.materials[`${size}p`] = this._litMaterial(uniforms, false);
      const d = this.depth[size] = new THREE.MeshDepthMaterial({ side: THREE.DoubleSide });
      d.onBeforeCompile = (s) => {
        inject(s, uniforms);
        s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', 'float glow; surface(glow);');
      };
    }
  }

  // `inWorld` false is for the portrait: no fog of war, no firelight.
  _litMaterial(uniforms, inWorld) {
    const m = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide });
    m.customProgramCacheKey = () => (inWorld ? 'world' : 'portrait');
    m.onBeforeCompile = (s) => {
      inject(s, uniforms);
      s.vertexShader = `#define USE_PLACED_NORMAL\n${s.vertexShader}`;
      if (inWorld) { useWorld(s); s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\n${WORLD_PARS}`); }
      s.fragmentShader = s.fragmentShader
        .replace('#include <map_fragment>', 'float glow; diffuseColor = surface(glow);')
        .replace('#include <opaque_fragment>', `
          ${inWorld ? 'outgoingLight += diffuseColor.rgb * glowAt(vWorld.xz);' : ''}
          outgoingLight = mix(outgoingLight, diffuseColor.rgb, glow) + vTeam.a * vec3(1., .85, .7);
          #include <opaque_fragment>`)
        .replace('#include <dithering_fragment>', inWorld ? 'gl_FragColor.rgb = fogged(gl_FragColor.rgb, vWorld.xz);' : '');
    };
    return m;
  }

  has(name) { return !!this.defs[name]; }
  get(name) { return this.defs[name]; }
}

// A frame's worth of model instances: begin(), any number of add()s, end().
export class Batch {
  constructor(library, scene, { shadows = true, portrait = false } = {}) {
    this.library = library; this.scene = scene; this.shadows = shadows; this.portrait = portrait;
    this.meshes = new Map();
  }

  begin() { for (const m of this.meshes.values()) m.n = 0; }

  // opts: { t: 0..1 through the clip, loop, yaw, tilt, scale | sx/sy/sz,
  //         reveal, team:[r,g,b], flash, tint:[r,g,b], alpha }
  add(clip, x, y, z, opts) {
    let b = this.meshes.get(clip.key);
    if (!b) this.meshes.set(clip.key, b = this._make(clip));
    if ((b.n + 1) * FLOATS > b.data.length) this._grow(b);
    const { team = WHITE, tint = WHITE, scale = 1, t = 0, loop = true } = opts;
    const last = loop ? clip.frames : clip.frames - 1;
    const f = Math.max(0, Math.min(t, 0.99999)) * last;
    const a = Math.min(Math.floor(f), clip.frames - 1), nxt = loop ? (a + 1) % clip.frames : Math.min(a + 1, clip.frames - 1);
    const d = b.data; let i = b.n++ * FLOATS;
    d[i++] = x; d[i++] = y; d[i++] = z; d[i++] = opts.yaw || 0;
    d[i++] = clip.base + a * clip.verts; d[i++] = clip.base + nxt * clip.verts; d[i++] = f - a; d[i++] = opts.tilt || 0;
    d[i++] = opts.sx ?? scale; d[i++] = opts.sy ?? scale; d[i++] = opts.sz ?? scale; d[i++] = opts.reveal ?? 99;
    d[i++] = team[0]; d[i++] = team[1]; d[i++] = team[2]; d[i++] = opts.flash || 0;
    d[i++] = tint[0]; d[i++] = tint[1]; d[i++] = tint[2]; d[i++] = opts.alpha ?? 1;
  }

  end() {
    for (const b of this.meshes.values()) {
      b.mesh.visible = b.n > 0;
      b.mesh.geometry.instanceCount = b.n;
      if (!b.n) continue;
      b.buffer.clearUpdateRanges();
      b.buffer.addUpdateRange(0, b.n * FLOATS);
      b.buffer.needsUpdate = true;
    }
  }

  _make(clip) {
    const b = { clip, n: 0, data: new Float32Array(FLOATS * 8), mesh: null, buffer: null };
    b.mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.library.materials[clip.size + (this.portrait ? 'p' : '')]);
    b.mesh.frustumCulled = false;
    b.mesh.castShadow = b.mesh.receiveShadow = this.shadows;
    b.mesh.customDepthMaterial = this.library.depth[clip.size];
    this._geometry(b);
    this.scene.add(b.mesh);
    return b;
  }

  _grow(b) {
    const data = new Float32Array(b.data.length * 2);
    data.set(b.data);
    b.data = data;
    b.mesh.geometry.dispose();
    this._geometry(b);
  }

  _geometry(b) {
    const g = new THREE.InstancedBufferGeometry();
    b.buffer = new THREE.InstancedInterleavedBuffer(b.data, FLOATS);
    b.buffer.setUsage(THREE.DynamicDrawUsage);
    for (let k = 0; k < 5; k++) g.setAttribute(`i${k}`, new THREE.InterleavedBufferAttribute(b.buffer, 4, k * 4));
    g.setIndex(b.clip.index);
    g.setAttribute('tuv', b.clip.uv);
    g.setAttribute('tat', b.clip.at);
    b.mesh.geometry = g;
  }

  dispose() {
    for (const b of this.meshes.values()) { this.scene.remove(b.mesh); b.mesh.geometry.dispose(); }
    this.meshes.clear();
  }
}
const WHITE = [1, 1, 1];
