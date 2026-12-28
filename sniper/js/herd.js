// Draws the infected of a Survival crowd together: one shape per look, one short row of numbers per infected.
// The graphics chip does the walk, the fall and the flying heads and arms, from the same numbers as game.js.
import * as THREE from './three.module.min.js';
import { buildHumanoid, zombieLook, disposeOwned, CIRCLE } from './models.js';
import { EASE, ST } from './crowd.js';

export const LOOKS = 30;                 // outfits per type
const SINK = 5.1;                        // seconds after death when a body starts to sink
const ROW = 12;
// Dots (pixels) per metre at which an infected stops needing its full shape, and its front one. One is 1.75 m tall.
const DOTS_FULL = 60, DOTS_FRONT = 26;
const CIRCLE6 = new THREE.CircleGeometry(1.06, 6);   // a far shadow is a dot or two high
const V = new THREE.Vector3(), SEEN = new THREE.Vector3(), CAM = new THREE.Vector3(), INV = new THREE.Matrix4(), SPHERE = new THREE.Sphere();
const seeded = s => () => (s = (s * 16807) % 2147483647) / 2147483647;

// An outfit is always built the same way, so an infected keeps its clothes when a full model takes over.
export function buildLook(type, look) {
  let h = 7; for (const c of type) h = h * 31 + c.charCodeAt(0);
  const rng = seeded(h * 97 + look * 7919 + 1);
  for (let i = 0; i < 5; i++) rng();
  return buildHumanoid(zombieLook(type, rng), rng);
}

const POSE = `
attribute float part; attribute float glow; attribute vec4 iA; attribute vec4 iB; attribute vec4 iC;
uniform vec3 uT; varying float vGlow;   // uT: lean, boss, width
mat3 rx(float a){float s=sin(a),c=cos(a);return mat3(1.,0.,0.,0.,c,s,0.,-s,c);}
mat3 ry(float a){float s=sin(a),c=cos(a);return mat3(c,0.,-s,0.,1.,0.,s,0.,c);}
mat3 rz(float a){float s=sin(a),c=cos(a);return mat3(c,s,0.,-s,c,0.,0.,0.,1.);}
mat3 gR; vec3 gT;
float rnd(float k){ return fract(sin(iC.z*12.9898+k*78.233)*43758.5453); }
// a head or arm blown off: it flies, bounces once and lies still, with the speeds and gravity of fx.throwPart
void fly(vec3 v, float spin, float hf, float age, float life){
  float g=14., y0=gT.y-hf, t1=(v.y+sqrt(max(0.,v.y*v.y+2.*g*max(0.,y0))))/g, v2=.3*(g*t1-v.y), t2=v2>.5?2.*v2/g:0.;
  float a=min(age,t1), b=clamp(age-t1,0.,t2);
  vec3 w=(vec3(rnd(7.),rnd(8.),rnd(9.))-.5)*spin*(a+.6*b);
  gT.xz+=v.xz*(a+.6*b); gT.y+=v.y*a-.5*g*a*a; if(age>t1) gT.y=hf+v2*b-.5*g*b*b; gT.y=max(gT.y,hf);
  gR=rx(w.x)*ry(w.y)*rz(w.z)*gR*clamp(life-age,0.,1.);
}
void pose(){
  float lean=uT.x, W=uT.z, ph=iB.y, st=mod(iB.z,8.), v=iB.w, s=sin(ph), c=cos(ph);
  bool dead=st>2.5; float react=dead?0.:v;
  float amp=lean>0.?.95:.55, hl=s*amp, hr=-hl, al, ar, by=abs(c)*.05, bx=lean-react*.45, bz=s*(uT.y>.5?.09:.06), nx=.12, nz=sin(ph*.5)*.2;
  if(lean>0.){ al=-1.1-s*.6; ar=-1.1+s*.6; } else { al=-1.42+sin(ph*.5)*.14; ar=-1.32+cos(ph*.5)*.14; }
  if(st>.5&&st<1.5){ al=-1.95+s*.75; ar=-1.95-s*.75; hl=.12; hr=-.12; bx=.16+s*.06-react*.45; bz=0.; by=0.; nx=.25+s*.1; nz=0.; }
  if(st>1.5&&st<2.5){ al=-2.7+s*.2; ar=-2.6-s*.2; hl=hr=by=bx=bz=nx=nz=0.; }
  float head=mod(iC.w,2.), arms=mod(floor(iC.w/2.),2.), gone=mod(floor(iC.w/8.),2.);
  bool isHead=part>4.5, isArm=part>2.5&&part<4.5, off=dead&&((isHead&&head>.5)||(isArm&&arms>.5));
  if(dead&&!off){ float e=min(1.,v/.55); e*=e; float f=mod(floor(iC.w/4.),2.)>.5?1.:-1., q=max(0.,1.-v*6.);
    hl*=q; hr*=q; bz*=q; bx=mix(bx,f*1.5,e); by=mix(by,.17,e); al=mix(al,f<0.?-2.9:-.3,e); ar=mix(ar,f<0.?-2.6:-.5,e); }
  mat3 R=mat3(1.); vec3 T=vec3(0.);
  if(isHead){ R=rx(nx)*rz(nz); T=vec3(0.,1.17,0.)+R*vec3(0.,.3,0.); }
  else if(part>3.5){ R=rx(ar)*rz(.1); T=vec3(.26*W+.08,1.1,0.); }
  else if(part>2.5){ R=rx(al)*rz(-.1); T=vec3(-(.26*W+.08),1.1,0.); }
  else if(part>1.5){ R=rx(hr); T=vec3(.12*W,.6,0.); }
  else if(part>.5){ R=rx(hl); T=vec3(-.12*W,.6,0.); }
  mat3 B=rx(bx)*rz(bz), Y=ry(iA.w);
  gR=Y*B*R; gT=iA.xyz+iB.x*(Y*(vec3(0.,by,0.)+B*T));
  if(off){ vec3 d=vec3(iC.x,0.,iC.y)*5.;
    if(isHead) fly(d+vec3(rnd(1.)*4.-2.,5.+rnd(2.)*3.,rnd(3.)*4.-2.),12.,.29*iB.x,v,6.);
    else { float o=part*10.; fly(d+vec3(rnd(o+1.)*6.-3.,3.+rnd(o+2.)*4.,rnd(o+3.)*6.-3.),14.,.1*iB.x,v,5.); }
  } else if(dead){ gT.y-=max(0.,v-${SINK.toFixed(1)})*.35; if(gone>.5) gR*=0.; }
  if(part>5.5&&iB.z>7.5) gR*=0.;   // helmet knocked off
}`;

// Every part of one outfit in a single shape, each corner tagged with the part it moves with. Made in several
// versions, because most of a big crowd is far away and only a few dozen dots tall:
//   0 full     everything that can ever be seen
//   1 front    the same without the sides a standing infected never shows the tower
//   2 far      also without teeth and other details about a dot big at that distance
//   3 fallen   for the far dead, who tumble and show every side, without those details
export const FULL = 0, FRONT = 1, DISTANT = 2, FALLEN = 3;
const HIP = 1, HIP2 = 2, ARM = 3, ARM2 = 4;

function mergeLook(type, look) {
  const m = buildLook(type, look), blocks = [];
  const parts = new Map([[m.hipL, 1], [m.hipR, 2], [m.shL, 3], [m.shR, 4], [m.headG, 5], [m.helmet, 6]]);
  m.body.traverse(o => {
    if (!o.isMesh) return;
    let p = o.parent, part = 0;
    while (p && p !== m.body) { if (parts.has(p)) { part = parts.get(p); break; } p = p.parent; }
    const a = o.geometry.attributes, up = part === 6 ? m.helmet.position.y : 0, lit = o.material.isMeshBasicMaterial ? 1 : 0, list = o.geometry.userData.blocks;
    list.forEach((b, k) => blocks.push({ ...b, y: b.y + up, up, part, lit, a, end: k + 1 < list.length ? list[k + 1].at : a.position.count }));
  });
  const shapes = [FULL, FRONT, DISTANT, FALLEN].map(version => {
    const out = { position: [], normal: [], color: [], part: [], glow: [] }, index = [];
    const corner = (b, i) => {
      out.position.push(b.a.position.getX(i), b.a.position.getY(i) + b.up, b.a.position.getZ(i));
      out.normal.push(b.a.normal.getX(i), b.a.normal.getY(i), b.a.normal.getZ(i));
      out.color.push(b.a.color.getX(i), b.a.color.getY(i), b.a.color.getZ(i));
      out.part.push(b.part); out.glow.push(b.lit);
      return out.part.length - 1;
    };
    for (const b of blocks) {
      if (!b.box) { for (let i = b.at; i < b.end; i++) index.push(corner(b, i)); continue; }
      for (let f = 0; f < 6; f++) {
        if (buried(b, f, blocks) || !shows(b, f, version)) continue;
        const i = b.at + f * 6, p = corner(b, i), q = corner(b, i + 1), r = corner(b, i + 4), t = corner(b, i + 2);
        index.push(p, q, t, q, r, t);
      }
    }
    const attrs = {};
    for (const k in out) attrs[k] = new THREE.Float32BufferAttribute(out[k], k === 'part' || k === 'glow' ? 1 : 3);
    return { attrs, index: new THREE.Uint16BufferAttribute(index, 1) };
  });
  disposeOwned(m.root);
  return { shapes, W: m.W };
}

// The six sides of a box, in the order of its corners: right, left, top, bottom, front, back.
const RIGHT = 0, LEFT = 1, TOP = 2, BOTTOM = 3, FACE = 4, BACK = 5;

// Is this side of a box inside another box that always moves with it?
function buried(b, f, blocks) {
  const axis = f >> 1, c = [b.x, b.y, b.z], s = [b.w / 2, b.h / 2, b.d / 2], at = c[axis] + (f & 1 ? -1 : 1) * s[axis], e = 1e-4;
  return blocks.some(o => {
    if (o === b || !o.box || o.part !== b.part) return false;
    const C = [o.x, o.y, o.z], S = [o.w / 2, o.h / 2, o.d / 2];
    return [0, 1, 2].every(k => k === axis ? Math.abs(at - C[k]) < S[k] - e : c[k] - s[k] >= C[k] - S[k] - e && c[k] + s[k] <= C[k] + S[k] + e);
  });
}

function shows(b, f, version) {
  if (version === FULL) return true;
  const arm = b.part === ARM || b.part === ARM2, leg = b.part === HIP || b.part === HIP2;
  const flat = b.d < 0.045, strip = !leg && !arm && b.h < 0.08;   // painted-on details: mouth, eyes, stain, pockets; the belt
  if (version === FALLEN) return flat ? b.lit && f === FACE : !strip;
  if (f === TOP && ((b.part === 0 && b.w < 0.6 && b.d < 0.5) || (leg && b.h > 0.2))) return false;   // under the head, inside the hips
  if (flat) return f === FACE && (version === FRONT || b.lit || b.w * b.h > 0.012);
  if (arm) return f !== TOP && !(f === BOTTOM && b.y > -0.3) && !(f === BACK && version === DISTANT);
  if (f === BACK) return false;
  if (strip && version === DISTANT) return f === FACE;
  if (f === BOTTOM) return leg && b.h < 0.2 && version === FRONT;   // soles
  if (leg && b.h < 0.2 && version === DISTANT) return f === FACE;
  return true;
}

class Batch {
  constructor(attrs, index, material) {
    this.attrs = attrs; this.index = index; this.n = 0;
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), material);
    this.mesh.frustumCulled = false;
    this.grow(32);
  }
  grow(cap) {
    const g = new THREE.InstancedBufferGeometry(), old = this.data;
    for (const k in this.attrs) g.setAttribute(k, this.attrs[k]);
    if (this.index) g.setIndex(this.index);
    this.cap = cap; this.data = new Float32Array(cap * ROW);
    if (old) this.data.set(old);
    this.buf = new THREE.InstancedInterleavedBuffer(this.data, ROW);
    this.buf.setUsage(THREE.DynamicDrawUsage);
    ['iA', 'iB', 'iC'].forEach((k, i) => g.setAttribute(k, new THREE.InterleavedBufferAttribute(this.buf, 4, i * 4)));
    this.mesh.geometry.dispose();
    this.mesh.geometry = g;
  }
  row() { if (this.n >= this.cap) this.grow(this.cap * 2); return this.n++ * ROW; }
  send() {
    this.mesh.visible = this.n > 0;
    this.mesh.geometry.instanceCount = this.n;
    this.buf.clearUpdateRanges(); this.buf.addUpdateRange(0, this.n * ROW);
    this.buf.needsUpdate = true;
  }
}

export class Herd {
  constructor(scene, defs, wallZ) {
    this.wallZ = wallZ;
    this.group = new THREE.Group();
    scene.add(this.group);
    this.batches = {}; this.models = new Map(); this.types = Object.keys(defs); this.helmets = this.types.map(k => !!defs[k].helmet);
    this.drawn = { zombies: 0, triangles: 0 };
    for (const type in defs) {
      const d = defs[type];
      const uT = { value: new THREE.Vector3(d.lean || 0, d.boss ? 1 : 0, 1) };
      const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
      mat.onBeforeCompile = s => {
        s.uniforms.uT = uT;
        s.vertexShader = POSE + '\n' + s.vertexShader
          .replace('#include <beginnormal_vertex>', 'pose(); vGlow=glow; vec3 objectNormal=gR*normal;')
          .replace('#include <begin_vertex>', 'vec3 transformed=gR*(position*iB.x)+gT;');
        s.fragmentShader = 'varying float vGlow;\n' + s.fragmentShader
          .replace('#include <opaque_fragment>', 'outgoingLight=mix(outgoingLight,diffuseColor.rgb,vGlow);\n#include <opaque_fragment>');
      };
      mat.customProgramCacheKey = () => 'herd';
      this.batches[type] = Array.from({ length: LOOKS }, (_, look) => {
        const { shapes, W } = mergeLook(type, look);
        uT.value.z = W;   // the same for every outfit of a type
        return shapes.map(({ attrs, index }) => {
          const b = new Batch(attrs, index, mat);
          b.W = W;
          this.group.add(b.mesh);
          return b;
        });
      });
    }
    const sm = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.32, depthWrite: false });
    sm.onBeforeCompile = s => {
      s.vertexShader = 'attribute vec4 iA; attribute vec4 iB;\n' + s.vertexShader
        .replace('#include <begin_vertex>', 'vec3 transformed=vec3(position.x*iB.x+iA.x,.03+iA.y,-position.y*iB.x+iA.z);');
    };
    this.shadows = [CIRCLE, CIRCLE6].map(({ attributes: c, index }) => {
      const b = new Batch({ position: c.position, normal: c.normal, uv: c.uv }, index, sm);
      b.mesh.renderOrder = 1;
      this.group.add(b.mesh);
      return b;
    });
  }

  // Where an infected is right now. It thinks every few frames and glides on in between; what a thought
  // changed about its place (room for its neighbours, a turn) is eased in over EASE seconds, not jumped to.
  now(z, t, out = V) { return this.spot(z.c, z.slot, t, out); }
  spot(c, i, t, out) {
    const age = Math.max(0, t - c.seen[i]), st = c.state[i], walk = st === ST.walk, k = walk ? c.pace[i] * age : 0, h = c.turn[i], z = c.z[i];
    out.x = c.x[i] + Math.sin(h) * k;
    out.z = walk ? Math.min(z + Math.cos(h) * k, Math.max(z, this.wallZ - 0.6)) : z;
    const e = c.live[i] ? Math.max(0, 1 - age / EASE) : 0;
    out.x += c.ex[i] * e; out.z += c.ez[i] * e;
    out.y = st === ST.rise ? Math.min(0, c.y[i] + age * 1.1 * c.scale[i]) : c.y[i];
    out.phase = c.phase[i] + age * (walk ? 1.8 + c.pace[i] * 1.7 : st === ST.attack ? 6.5 : st === ST.rise ? 5 : 0);
    return out;
  }

  // Draw the crowd as `camera` sees it. `dots` is the height of the picture in dots: what is out of the picture is left
  // out, and what is only a few dots tall gets a simpler shape. A scope makes things taller, so it always shows full ones.
  draw(c, t, camera, dots) {
    const S = this.shadows, B = this.batches, K = this.types, C = CAM, F = SEEN;
    for (const b of S) b.n = 0;
    for (const type of K) for (const look of B[type]) for (const b of look) b.n = 0;
    camera.updateWorldMatrix(true, false);
    C.setFromMatrixPosition(camera.matrixWorld);
    INV.copy(camera.matrixWorld).invert();
    const e = INV.elements, up = Math.tan(camera.fov * Math.PI / 360), side = up * camera.aspect;
    const upLen = Math.sqrt(1 + up * up), sideLen = Math.sqrt(1 + side * side), scale = dots / (2 * up);
    const home = Math.abs(C.x) < 2 && Math.abs(C.z) < 2;   // seen from the tower, not by the kill cam
    const leaving = c.leaving, crowded = c.packed;   // no shadows under a heap: nobody sees the ground there
    let count = 0;
    for (let i = 0; i < c.n; i++) {
      if (c.gone[i]) continue;
      const q = this.spot(c, i, t, F), size = c.scale[i], live = c.live[i] === 1, off = c.off[i], age = live ? 0 : t - c.died[i];
      const X = q.x, Y = q.y + 0.9 * size, Z = q.z, R = (live || !(off & 3) ? 1.6 : 12) * size;   // heads and arms can fly far
      const depth = -(e[2] * X + e[6] * Y + e[10] * Z + e[14]);
      if (depth < -R) continue;
      if (Math.abs(e[0] * X + e[4] * Y + e[8] * Z + e[12]) > depth * side + R * sideLen) continue;
      if (Math.abs(e[1] * X + e[5] * Y + e[9] * Z + e[13]) > depth * up + R * upLen) continue;
      count++;
      const tall = scale / Math.max(0.1, depth), h = c.turn[i], st = c.state[i];   // dots per metre there
      let v = FULL;
      if (!live) { if (tall < DOTS_FRONT) v = FALLEN; }
      else if (home && tall < DOTS_FULL && Math.sin(h) * (C.x - X) + Math.cos(h) * (C.z - Z) > 0.45 * Math.hypot(C.x - X, C.z - Z)) v = tall < DOTS_FRONT && st === ST.walk ? DISTANT : FRONT;
      const b = B[K[c.type[i]]][c.look[i]][v], o = b.row(), d = b.data;
      d[o] = X; d[o + 1] = q.y; d[o + 2] = Z; d[o + 3] = h;
      const left = !live && c.leave[i] > 0 ? Math.max(0, 1 - (t - c.leave[i]) / leaving) : 1;
      d[o + 4] = size * left; d[o + 5] = q.phase;
      d[o + 6] = (!live ? 3 : st) + (this.helmets[c.type[i]] && !c.helmet[i] ? 8 : 0);
      d[o + 7] = live ? c.react[i] : age;
      if (!live) { d[o + 8] = c.fx[i]; d[o + 9] = c.fz[i]; d[o + 10] = c.seed[i]; d[o + 11] = off; } else d[o + 11] = 0;
      if (live ? !crowded || !c.crowded(c.x[i], c.z[i]) : left === 1 && age < SINK && !(off & 8)) {
        const sh = S[tall < DOTS_FRONT ? 1 : 0], k = sh.row(), w = sh.data;
        w[k] = X; w[k + 1] = q.y; w[k + 2] = Z; w[k + 4] = 0.45 * b.W * size;
      }
    }
    let tri = 0;
    for (const type of K) for (const look of B[type]) for (const b of look) { b.send(); tri += b.n * b.index.count / 3; }
    for (const b of S) { b.send(); tri += b.n * b.index.count / 3; }
    this.drawn.zombies = count; this.drawn.triangles = tri;
  }

  // seconds a fallen infected stays: until the body has sunk and its flying parts are gone
  stays(off, scale) { return off & 8 ? 6 : Math.max(off & 3 ? 6 : 0, SINK + scale / 0.35); }

  // A full model standing exactly as this infected is drawn. Shared per outfit unless `own` is set.
  model(z, t, own = false) {
    const key = z.type + z.look;
    let m = own ? null : this.models.get(key);
    if (!m) { m = buildLook(z.type, z.look); if (!own) this.models.set(key, m); }
    const q = this.now(z, t);
    m.root.position.set(q.x, q.y, q.z);
    m.root.rotation.y = z.c.turn[z.slot];
    m.root.scale.setScalar(z.scale);
    z.strike(m, q.phase);
    m.root.updateMatrixWorld(true);
    return m;
  }

  // What a ray hits, in the form Raycaster gives: only infected close to its path are checked, on the full model.
  cast(ray, c, t, parts = m => m.hit) {
    const hits = [], o = ray.ray.origin, d = ray.ray.direction, far = ray.far;
    for (let i = 0; i < c.n; i++) {
      if (!c.live[i]) continue;
      // well clear of the ray? (it can have moved a little since its last thought)
      const size = c.scale[i], x = c.x[i] - o.x, y = c.y[i] + 0.9 * size - o.y, w = c.z[i] - o.z, along = x * d.x + y * d.y + w * d.z, clear = 1.45 * size + 3;
      if (x * x + y * y + w * w - along * along > clear * clear || along - clear > far) continue;
      const q = this.spot(c, i, t, V);
      SPHERE.center.set(q.x, q.y + 0.9 * size, q.z); SPHERE.radius = 1.45 * size;
      if (o.distanceTo(SPHERE.center) - SPHERE.radius > far || !ray.ray.intersectsSphere(SPHERE)) continue;
      const z = c.who[i];
      for (const h of ray.intersectObjects(parts(this.model(z, t)), false)) {
        const part = h.object.userData.part;
        if (part === 'helmet' && !z.helmet) continue;
        hits.push({ distance: h.distance, point: h.point, object: { userData: { zombie: z, part } } });
      }
    }
    return hits;
  }
}
