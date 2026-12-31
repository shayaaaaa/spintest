import * as THREE from '../../vendor/three.min.js';

// Everything standing in the world is lit the same way: sun and sky from the
// renderer, plus two maps laid flat over the ground. One is the fog of war,
// the other is firelight (braziers, burning buildings, spells) that takes over
// after dark. Sampling them by ground position means any number of torches
// costs the same.
export const world = {
  uFog: { value: null },        // r: 0 hidden .. 1 in sight
  uGlow: { value: null },       // rgb light added on top of the sun
  uMap: { value: new THREE.Vector4(0, 0, 44, 44) },   // fog map origin and size, in tiles
  uGlowMap: { value: new THREE.Vector4(-10, -10, 64, 64) },
  uGlowGain: { value: 0 },
  uTime: { value: 0 },
  uFogTint: { value: new THREE.Color(0.35, 0.4, 0.55) },
};

export const WORLD_PARS = /* glsl */`
uniform sampler2D uFog; uniform sampler2D uGlow; uniform vec4 uMap; uniform vec4 uGlowMap;
uniform float uGlowGain; uniform float uTime; uniform vec3 uFogTint;
float sightAt(vec2 g){ return texture(uFog, (g - uMap.xy) / uMap.zw).r; }
vec3 fogged(vec3 c, vec2 g){
  float s = sightAt(g);
  vec3 dim = mix(vec3(dot(c, vec3(.3,.59,.11))), c, .6) * uFogTint;
  // Land never visited still shows, very dark; past the map's edge there is nothing.
  vec2 out_ = max(uMap.xy - g, g - uMap.xy - uMap.zw);
  float beyond = 1. - smoothstep(.5, 7., max(out_.x, out_.y));
  return mix(dim, c, smoothstep(.5, 1., s)) * mix(.4, 1., smoothstep(.04, .46, s)) * mix(beyond, 1., smoothstep(.5, 1., s) * beyond);
}
vec3 glowAt(vec2 g){ return texture(uGlow, (g - uGlowMap.xy) / uGlowMap.zw).rgb * uGlowGain; }
`;

export function useWorld(shader) { Object.assign(shader.uniforms, world); }
