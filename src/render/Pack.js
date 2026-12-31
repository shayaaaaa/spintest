import * as THREE from '../../vendor/three.min.js';

// Reads what tools/build_assets.py wrote: world.json says what there is,
// models.bin holds every model's vertices, img/ the textures and icons.
const DIR = 'assets/world/';
const get = async (file) => {
  const res = await fetch(DIR + file).catch(() => null);
  if (!res?.ok) throw new Error('The game art could not be loaded. Check your connection and reload.');
  return res;
};

export async function loadPack(onProgress = () => {}) {
  const pictures = new Map(); // fetched together, kept until the page closes
  const picture = (name) => {
    if (!pictures.has(name)) pictures.set(name, get(`img/${name}.webp`).then((r) => r.blob()));
    return pictures.get(name);
  };
  const models = get('models.bin').then((r) => r.arrayBuffer());
  models.catch(() => {}); // reported where it is awaited
  const head = await (await get('world.json')).json();
  onProgress(0.05);
  const names = [...Object.values(head.tex).flat(2), ...Object.values(head.ground), ...Object.values(head.icons)].filter(Boolean);
  let here = 0;
  await Promise.all([models, ...names.map((n) => picture(n).then(() => onProgress(0.05 + 0.45 * (++here / names.length))))]);

  const pack = { head, raw: await models, base: 0, picture, textures: {}, ground: null, icons: {}, refill };
  const layers = Object.values(head.tex).reduce((n, l) => n + l.length, 0) + Object.keys(head.ground).length;
  let done = 0;
  const step = () => onProgress(0.5 + 0.48 * (++done / layers));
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
  for (const [name, at] of Object.entries(head.icons)) pack.icons[name] = URL.createObjectURL(await picture(at));
  // Plain stone and wood for the interface to be built out of.
  pack.rock = await createImageBitmap(await picture(head.ground.rock));
  return pack;
}

// Colour and transparency are stored as separate images: a canvas premultiplies
// alpha, so a combined image would lose the colour of see-through texels, and
// with it the team-colour masks.
async function decodeLayers(pack, list, size, step) {
  const out = new Uint8Array(size * size * 4 * list.length);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const c = canvas.getContext('2d', { willReadFrequently: true });
  const pixels = async (at) => {
    const bmp = await createImageBitmap(await pack.picture(at));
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
