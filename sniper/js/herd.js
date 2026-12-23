// Draws the infected of a Survival crowd together: one shape per look, one short row of numbers per infected.
// The graphics chip does the walk, the fall and the flying heads and arms, from the same numbers as game.js.
import * as THREE from './three.module.min.js';
import { buildHumanoid, zombieLook, disposeOwned, CIRCLE } from './models.js';

export const LOOKS = 30;                 // outfits per type
const SINK = 5.1;                        // seconds after death when a body starts to sink
const ROW = 12;
const EASE = 0.2;
const V = new THREE.Vector3(), SPHERE = new THREE.Sphere();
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

// every part of one outfit in a single shape, each corner tagged with the part it moves with
function mergeLook(type, look) {
  const m = buildLook(type, look), out = { position: [], normal: [], color: [], part: [], glow: [] };
  const parts = new Map([[m.hipL, 1], [m.hipR, 2], [m.shL, 3], [m.shR, 4], [m.headG, 5], [m.helmet, 6]]);
  m.body.traverse(o => {
    if (!o.isMesh) return;
    let p = o.parent, k = 0;
    while (p && p !== m.body) { if (parts.has(p)) { k = parts.get(p); break; } p = p.parent; }
    const a = o.geometry.attributes, up = k === 6 ? m.helmet.position.y : 0, lit = o.material.isMeshBasicMaterial ? 1 : 0;
    for (let i = 0; i < a.position.count; i++) {
      out.position.push(a.position.getX(i), a.position.getY(i) + up, a.position.getZ(i));
      out.normal.push(a.normal.getX(i), a.normal.getY(i), a.normal.getZ(i));
      out.color.push(a.color.getX(i), a.color.getY(i), a.color.getZ(i));
      out.part.push(k); out.glow.push(lit);
    }
  });
  disposeOwned(m.root);
  const attrs = {};
  for (const k in out) attrs[k] = new THREE.Float32BufferAttribute(out[k], k === 'part' || k === 'glow' ? 1 : 3);
  return { attrs, W: m.W };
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
    this.batches = {}; this.models = new Map();
    for (const type in defs) {
      const d = defs[type];
      this.batches[type] = Array.from({ length: LOOKS }, (_, look) => {
        const { attrs, W } = mergeLook(type, look);
        const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
        const uT = { value: new THREE.Vector3(d.lean || 0, d.boss ? 1 : 0, W) };
        mat.onBeforeCompile = s => {
          s.uniforms.uT = uT;
          s.vertexShader = POSE + '\n' + s.vertexShader
            .replace('#include <beginnormal_vertex>', 'pose(); vGlow=glow; vec3 objectNormal=gR*normal;')
            .replace('#include <begin_vertex>', 'vec3 transformed=gR*(position*iB.x)+gT;');
          s.fragmentShader = 'varying float vGlow;\n' + s.fragmentShader
            .replace('#include <opaque_fragment>', 'outgoingLight=mix(outgoingLight,diffuseColor.rgb,vGlow);\n#include <opaque_fragment>');
        };
        mat.customProgramCacheKey = () => 'herd';
        const b = new Batch(attrs, null, mat);
        b.W = W;
        this.group.add(b.mesh);
        return b;
      });
    }
    const sm = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.32, depthWrite: false });
    sm.onBeforeCompile = s => {
      s.vertexShader = 'attribute vec4 iA; attribute vec4 iB;\n' + s.vertexShader
        .replace('#include <begin_vertex>', 'vec3 transformed=vec3(position.x*iB.x+iA.x,.03+iA.y,-position.y*iB.x+iA.z);');
    };
    const c = CIRCLE.attributes;
    this.shadows = new Batch({ position: c.position, normal: c.normal, uv: c.uv }, CIRCLE.index, sm);
    this.shadows.mesh.renderOrder = 1;
    this.group.add(this.shadows.mesh);
  }

  // Where an infected is right now. It thinks every few frames and glides on in between; what a thought
  // changed about its place (room for its neighbours, a turn) is eased in over EASE seconds, not jumped to.
  now(z, t, out = V) {
    const p = z.pos, age = Math.max(0, t - z.seenAt), walk = z.state === 'walk', k = walk ? z.spd * age : 0, h = z.root.rotation.y;
    out.x = p.x + Math.sin(h) * k;
    out.z = walk ? Math.min(p.z + Math.cos(h) * k, Math.max(p.z, this.wallZ - 0.6)) : p.z;
    const e = z.alive ? Math.max(0, 1 - age / EASE) : 0;
    out.x += z.ex * e; out.z += z.ez * e;
    out.y = z.state === 'rise' ? Math.min(0, p.y + age * (z.riseRate || 1.1) * z.scale) : p.y;
    out.phase = z.phase + age * (walk ? 1.8 + z.spd * 1.7 : z.state === 'attack' ? 6.5 : z.state === 'rise' ? 5 : 0);
    return out;
  }

  draw(list, t) {
    const S = this.shadows;
    S.n = 0;
    for (const type in this.batches) for (const b of this.batches[type]) b.n = 0;
    for (const z of list) {
      if (z.m) continue;
      const b = this.batches[z.type][z.look], o = b.row(), d = b.data, q = this.now(z, t), age = z.alive ? 0 : t - z.diedAt;
      d[o] = q.x; d[o + 1] = q.y; d[o + 2] = q.z; d[o + 3] = z.root.rotation.y;
      d[o + 4] = z.scale; d[o + 5] = q.phase;
      d[o + 6] = (!z.alive ? 3 : z.state === 'attack' ? 1 : z.state === 'rise' ? 2 : 0) + (z.def.helmet && !z.helmet ? 8 : 0);
      d[o + 7] = z.alive ? z.react : age;
      if (!z.alive) { d[o + 8] = z.fx; d[o + 9] = z.fz; d[o + 10] = z.seed; d[o + 11] = z.off; } else d[o + 11] = 0;
      if (z.alive || (age < SINK && !(z.off & 8))) {
        const k = S.row(), e = S.data;
        e[k] = q.x; e[k + 1] = q.y; e[k + 2] = q.z; e[k + 4] = 0.45 * b.W * z.scale;
      }
    }
    for (const type in this.batches) for (const b of this.batches[type]) b.send();
    S.send();
  }

  // seconds a fallen infected stays: until the body has sunk and its flying parts are gone
  gone(z) { return z.off & 8 ? 6 : Math.max(z.off & 3 ? 6 : 0, SINK + z.scale / 0.35); }

  // A full model standing exactly as this infected is drawn. Shared per outfit unless `own` is set.
  model(z, t, own = false) {
    const key = z.type + z.look;
    let m = own ? null : this.models.get(key);
    if (!m) { m = buildLook(z.type, z.look); if (!own) this.models.set(key, m); }
    const q = this.now(z, t);
    m.root.position.set(q.x, q.y, q.z);
    m.root.rotation.y = z.root.rotation.y;
    m.root.scale.setScalar(z.scale);
    z.strike(m, q.phase);
    m.root.updateMatrixWorld(true);
    return m;
  }

  // What a ray hits, in the form Raycaster gives: only infected close to its path are checked, on the full model.
  cast(ray, list, t, parts = m => m.hit) {
    const hits = [], o = ray.ray.origin, dir = ray.ray.direction;
    for (const z of list) {
      if (z.m || !z.alive) continue;
      // well clear of the ray? (it can have moved a little since its last thought)
      const x = z.pos.x - o.x, y = z.pos.y + 0.9 * z.scale - o.y, w = z.pos.z - o.z, along = x * dir.x + y * dir.y + w * dir.z, clear = 1.45 * z.scale + 3;
      if (x * x + y * y + w * w - along * along > clear * clear) continue;
      const q = this.now(z, t);
      SPHERE.center.set(q.x, q.y + 0.9 * z.scale, q.z); SPHERE.radius = 1.45 * z.scale;
      const d = ray.ray.origin.distanceTo(SPHERE.center);
      if (d - SPHERE.radius > ray.far || !ray.ray.intersectsSphere(SPHERE)) continue;
      for (const h of ray.intersectObjects(parts(this.model(z, t)), false)) {
        const part = h.object.userData.part;
        if (part === 'helmet' && !z.helmet) continue;
        hits.push({ distance: h.distance, point: h.point, object: { userData: { zombie: z, part } } });
      }
    }
    return hits;
  }
}
