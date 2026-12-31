import * as THREE from 'three';

// Reads assets/world.pack (written by tools/build_assets.py): a gzipped JSON
// header plus one binary blob holding every model, texture and icon. In the
// single-file build the same bytes sit in the page as base64.
export async function loadPack(onProgress = () => {}) {
  if (typeof DecompressionStream === 'undefined') throw new Error('This browser is too old to unpack the game art.');
  const embedded = document.getElementById('worldPack');
  let gz;
  if (embedded) {
    const text = atob(embedded.textContent.trim());
    gz = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) gz[i] = text.charCodeAt(i);
    embedded.remove();
  } else {
    const res = await fetch('assets/world.pack');
    if (!res.ok) throw new Error('The game art could not be loaded.');
    gz = new Uint8Array(await res.arrayBuffer());
  }
  onProgress(0.15);
  const raw = await new Response(new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  const headLen = new DataView(raw).getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(raw, 4, headLen)));
  onProgress(0.25);

  const pack = { head, raw, base: 4 + headLen, textures: {}, ground: null, icons: {}, refill };
  const layers = Object.values(head.tex).reduce((n, l) => n + l.length, 0) + Object.keys(head.ground).length;
  let done = 0;
  const step = () => onProgress(0.25 + 0.7 * (++done / layers));
  for (const [size, list] of Object.entries(head.tex)) {
    pack.textures[size] = arrayTexture(await decodeLayers(pack, list, +size, step), +size, list.length);
  }
  pack.groundOrder = Object.keys(head.ground);
  const ground = pack.groundOrder.map((k) => [head.ground[k], null]);
  pack.ground = arrayTexture(await decodeLayers(pack, ground, 512, step), 512, ground.length);
  // The pixels are dropped once uploaded; this decodes them again for the rare
  // case where the browser throws the graphics context away.
  async function refill() {
    for (const [size, list] of Object.entries(head.tex)) refresh(pack.textures[size], await decodeLayers(pack, list, +size, () => {}));
    refresh(pack.ground, await decodeLayers(pack, ground, 512, () => {}));
  }
  for (const [name, at] of Object.entries(head.icons)) pack.icons[name] = URL.createObjectURL(blobOf(pack, at));
  // Plain stone and wood for the interface to be built out of.
  pack.rock = await createImageBitmap(blobOf(pack, head.ground.rock));
  return pack;
}

const blobOf = (pack, [off, len]) => new Blob([new Uint8Array(pack.raw, pack.base + off, len)], { type: 'image/webp' });

// Colour and transparency are stored as separate images: a canvas premultiplies
// alpha, so a combined image would lose the colour of see-through texels, and
// with it the team-colour masks.
async function decodeLayers(pack, list, size, step) {
  const out = new Uint8Array(size * size * 4 * list.length);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const c = canvas.getContext('2d', { willReadFrequently: true });
  const pixels = async (at) => {
    const bmp = await createImageBitmap(blobOf(pack, at));
    c.drawImage(bmp, 0, 0);
    bmp.close();
    return c.getImageData(0, 0, size, size).data;
  };
  for (let i = 0; i < list.length; i++) {
    const [rgb, alpha] = list[i];
    const at = i * size * size * 4;
    out.set(await pixels(rgb), at);
    if (alpha) {
      const a = await pixels(alpha);
      for (let k = 0; k < a.length; k += 4) out[at + k + 3] = a[k];
    }
    step();
  }
  return out;
}

const refresh = (t, data) => { t.image.data = data; t.needsUpdate = true; };

function arrayTexture(data, size, depth) {
  const t = new THREE.DataArrayTexture(data, size, size, depth);
  t.format = THREE.RGBAFormat;
  t.type = THREE.UnsignedByteType;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  t.onUpdate = () => { t.image.data = null; }; // the GPU has it now
  return t;
}
