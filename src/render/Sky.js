import * as THREE from '../../vendor/three.min.js';

// A day lasts five minutes of game time and is only for show: nothing in the
// rules reads it. Matches open mid-morning.
export const DAY_SECONDS = 300;
const START = 0.33;

const KEYS = [ // hour, sun colour, sun strength, sky, ground bounce, firelight
  [0.0, [0.5, 0.66, 1.0], 0.78, [0.33, 0.44, 0.76], [0.18, 0.23, 0.38], 1.0],
  [5.0, [0.5, 0.64, 1.0], 0.74, [0.34, 0.43, 0.72], [0.19, 0.23, 0.36], 1.0],
  [6.3, [1.0, 0.68, 0.5], 0.62, [0.5, 0.46, 0.58], [0.3, 0.26, 0.24], 0.7],
  [8.0, [1.0, 0.92, 0.74], 1.02, [0.62, 0.66, 0.74], [0.42, 0.4, 0.3], 0.18],
  [12.0, [1.0, 0.97, 0.86], 1.12, [0.66, 0.72, 0.82], [0.46, 0.45, 0.34], 0.12],
  [16.5, [1.0, 0.9, 0.7], 1.04, [0.62, 0.64, 0.7], [0.44, 0.4, 0.3], 0.18],
  [18.6, [1.0, 0.56, 0.32], 0.8, [0.5, 0.42, 0.5], [0.32, 0.25, 0.22], 0.65],
  [20.0, [0.54, 0.63, 0.97], 0.68, [0.36, 0.44, 0.72], [0.2, 0.24, 0.37], 1.0],
  [24.0, [0.5, 0.66, 1.0], 0.78, [0.33, 0.44, 0.76], [0.18, 0.23, 0.38], 1.0],
];

export const hourAt = (time) => ((time / DAY_SECONDS + START) % 1) * 24;
export const isNight = (hour) => hour < 6 || hour >= 18.8;

export class Sky {
  constructor(scene) {
    this.sun = new THREE.DirectionalLight(0xffffff, 1);
    this.fill = new THREE.HemisphereLight(0xffffff, 0xffffff, Math.PI);
    this.dir = new THREE.Vector3(-0.55, 0.8, 0.35).normalize();
    scene.add(this.sun, this.sun.target, this.fill);
    this.glow = 0; this.hour = 9;
  }

  update(time) {
    const hour = this.hour = hourAt(time);
    let i = 0;
    while (KEYS[i + 1][0] < hour) i++;
    const a = KEYS[i], b = KEYS[i + 1], t = (hour - a[0]) / (b[0] - a[0]);
    const lerp = (p, q) => p.map((v, k) => v + (q[k] - v) * t);
    this.sun.color.setRGB(...lerp(a[1], b[1]));
    this.sun.intensity = (a[2] + (b[2] - a[2]) * t) * Math.PI;
    this.fill.color.setRGB(...lerp(a[3], b[3]));
    this.fill.groundColor.setRGB(...lerp(a[4], b[4]));
    this.glow = a[5] + (b[5] - a[5]) * t;
    // Light always comes over the viewer's left shoulder, swinging a little
    // through the day so shadows lengthen and turn.
    const day = Math.min(1, Math.max(0, (hour - 6) / 13)), swing = isNight(hour) ? 0.15 : (day - 0.5) * 1.1;
    const lift = isNight(hour) ? 0.95 : 0.62 + Math.sin(day * Math.PI) * 0.5, az = 2.45 + swing;
    this.dir.lerp(new THREE.Vector3(Math.cos(az), lift, Math.sin(az)).normalize(), this.ready ? 0.03 : 1).normalize();
    this.ready = true;
  }
}
