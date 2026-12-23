// Quick bullets: sorts a still mesh's triangles into a tree of boxes, so a ray only tests the few near its path.
// Gives the same hits as three.js's own test, which goes through every triangle.
import * as THREE from './three.module.min.js';

const LEAF = 12;
const inv = new THREE.Matrix4(), ray = new THREE.Ray(), A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3(), P = new THREE.Vector3();

export function quickRays(mesh) {
  const pos = mesh.geometry.attributes.position, idx = mesh.geometry.index, n = (idx ? idx.count : pos.count) / 3;
  const at = i => idx ? idx.getX(i) : i;
  const box = new Float32Array(n * 6), order = new Uint32Array(n);
  for (let t = 0; t < n; t++) {
    order[t] = t;
    for (let k = 0; k < 3; k++) {
      const v = at(t * 3 + k), p = [pos.getX(v), pos.getY(v), pos.getZ(v)];
      for (let a = 0; a < 3; a++) {
        if (!k || p[a] < box[t * 6 + a]) box[t * 6 + a] = p[a];
        if (!k || p[a] > box[t * 6 + 3 + a]) box[t * 6 + 3 + a] = p[a];
      }
    }
  }
  // nodes: a box, then either two children or a run of triangles
  const nodes = [];
  const build = (from, to) => {
    const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let i = from; i < to; i++) for (let a = 0; a < 3; a++) { b[a] = Math.min(b[a], box[order[i] * 6 + a]); b[a + 3] = Math.max(b[a + 3], box[order[i] * 6 + 3 + a]); }
    const node = { b, from, to, l: null, r: null };
    nodes.push(node);
    if (to - from > LEAF) {
      const s = [b[3] - b[0], b[4] - b[1], b[5] - b[2]], a = s[0] >= s[1] && s[0] >= s[2] ? 0 : s[2] >= s[1] ? 2 : 1;
      order.subarray(from, to).sort((x, y) => box[x * 6 + a] + box[x * 6 + 3 + a] - box[y * 6 + a] - box[y * 6 + 3 + a]);
      const mid = (from + to) >> 1;
      node.l = build(from, mid); node.r = build(mid, to);
    }
    return node;
  };
  const root = n ? build(0, n) : null;

  mesh.raycast = (caster, hits) => {
    if (!root) return;
    ray.copy(caster.ray).applyMatrix4(inv.copy(mesh.matrixWorld).invert());
    const o = [ray.origin.x, ray.origin.y, ray.origin.z], d = [ray.direction.x, ray.direction.y, ray.direction.z], side = mesh.material.side;
    const stack = [root];
    while (stack.length) {
      const N = stack.pop();
      let near = 0, far = Infinity;
      for (let a = 0; a < 3 && near <= far; a++) {
        if (d[a] === 0) { if (o[a] < N.b[a] || o[a] > N.b[a + 3]) far = -1; continue; }
        const x = (N.b[a] - 1e-4 - o[a]) / d[a], y = (N.b[a + 3] + 1e-4 - o[a]) / d[a];
        near = Math.max(near, Math.min(x, y)); far = Math.min(far, Math.max(x, y));
      }
      if (near > far) continue;
      if (N.l) { stack.push(N.l, N.r); continue; }
      for (let i = N.from; i < N.to; i++) {
        const t = order[i], a = at(t * 3), b = at(t * 3 + 1), c = at(t * 3 + 2);
        A.fromBufferAttribute(pos, a); B.fromBufferAttribute(pos, b); C.fromBufferAttribute(pos, c);
        const h = side === THREE.BackSide ? ray.intersectTriangle(C, B, A, true, P) : ray.intersectTriangle(A, B, C, side === THREE.FrontSide, P);
        if (!h) continue;
        const point = P.clone().applyMatrix4(mesh.matrixWorld), distance = caster.ray.origin.distanceTo(point);
        if (distance < caster.near || distance > caster.far) continue;
        hits.push({ distance, point, object: mesh, faceIndex: t, face: { a, b, c, normal: THREE.Triangle.getNormal(A, B, C, new THREE.Vector3()), materialIndex: 0 } });
      }
    }
  };
  return mesh;
}
