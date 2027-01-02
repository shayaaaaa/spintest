// All GLSL for the city. Two looks share every material: the slate "atlas" look and a warm
// daylight look that spreads out from whatever the user has selected (uMood / uFocus).
export const COMMON = /* glsl */`
precision highp float; precision highp int; precision highp sampler2DShadow;
uniform float uMood, uFocusR, uDim, uTime, uPop, uSweep, uSweepOn, uHatch, uFog, uDusk;
uniform vec2 uFocus, uRef, uSweepDir;
uniform vec3 uSun, uEye;
const float PI = 3.14159265;
float moodAt(vec2 g) { return uMood * (1. - smoothstep(uFocusR * .5, uFocusR, distance(g, uFocus))); }
float swept(vec2 g) { return mix(1., smoothstep(0., 14., uSweep - dot(g, uSweepDir)), uSweepOn); }
float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
vec3 fogged(vec3 c, float d, float m) {
  float f = 1. - exp(-pow(d * uFog, 2.2));
  vec3 night = vec3(.043, .05, .067), dusk = vec3(.29, .23, .27);
  return mix(c, mix(night, dusk, uDusk), f * mix(1., .75, m));
}`;

export const SHADOW = /* glsl */`
uniform sampler2DShadow uShadow; uniform mat4 uShadowM; uniform float uShadowOn;
float shade(vec3 w) {
  vec4 s = uShadowM * vec4(w, 1.); vec3 c = s.xyz * .5 + .5;
  if (uShadowOn < .5 || c.x < .01 || c.x > .99 || c.y < .01 || c.y > .99 || c.z > 1.) return 1.;
  float r = 0., e = 1. / 2048.;
  for (int i = 0; i < 4; i++) { vec2 o = vec2(float(i & 1), float(i >> 1)) * 1.6 - .8; r += texture(uShadow, vec3(c.xy + o * e, c.z - .0009)); }
  float f = smoothstep(.5, .42, max(abs(c.x - .5), abs(c.y - .5)));
  return mix(1., r * .25, f);
}`;

export const STATE = /* glsl */`
uniform sampler2D uState; uniform vec3 uLine[7], uFill[7], uRoof[7];
vec4 stateOf(float lot) { if (lot > 65534.) return vec4(0.); ivec2 c = ivec2(int(lot) & 255, int(lot) >> 8); vec4 s = texelFetch(uState, c, 0); return vec4(floor(s.r * 255. + .5), s.g, s.b, s.a); }`;

export const buildingV = COMMON + STATE + /* glsl */`
in vec4 p, n, u; in vec2 q; uniform float uQ; uniform mat4 modelMatrix, modelViewMatrix, projectionMatrix;
out vec3 vW; out vec3 vN; out vec4 vU; out vec2 vG; out float vD; flat out vec4 vS; flat out vec4 vK; out vec2 vL; uniform float uLod;
void main() {
  vec3 lp = p.xyz * uQ; vec4 w = modelMatrix * vec4(lp, 1.); vW = w.xyz; vG = modelMatrix[3].xz - uRef + lp.xz; vL = lp.xz;
  vec4 mv = modelViewMatrix * vec4(lp, 1.); vD = -mv.z; gl_Position = projectionMatrix * mv;
  vN = n.xyz; vU = u * .1; vS = uLod > .5 ? vec4(0.) : stateOf(q.x);
  vK = vec4(mod(q.y, 256.), floor(q.y / 256.), n.w * .5 + .5, p.w);
  if (uLod > .5) vS = vec4(0., 0., 0., q.x); else if (vS.x > 6.5) gl_Position = vec4(2., 2., 2., 1.);
}`;

export const buildingF = COMMON + SHADOW + /* glsl */`
in vec3 vW; in vec3 vN; in vec4 vU; in vec2 vG; in float vD; flat in vec4 vS; flat in vec4 vK; in vec2 vL; out vec4 o;
uniform vec3 uLine[7], uFill[7], uRoof[7]; uniform float uLod; uniform int uMask; uniform float uLens;
vec3 dayWall(float k, float s) {
  if (k < 1.5) return s < .25 ? vec3(.80,.76,.68) : s < .5 ? vec3(.62,.66,.68) : s < .7 ? vec3(.72,.60,.47) : s < .85 ? vec3(.86,.84,.79) : vec3(.50,.55,.52);
  if (k < 2.5) return s < .35 ? vec3(.74,.60,.45) : s < .6 ? vec3(.58,.34,.26) : s < .8 ? vec3(.78,.73,.66) : vec3(.55,.58,.62);
  if (k < 3.5) return s < .6 ? vec3(.82,.76,.66) : vec3(.66,.44,.34);
  if (k < 4.5) return s < .5 ? vec3(.58,.62,.67) : vec3(.72,.66,.58);
  if (k < 5.5) return s < .5 ? vec3(.74,.73,.70) : vec3(.56,.61,.66);
  return s < .5 ? vec3(.70,.45,.34) : vec3(.78,.72,.62);
}
vec3 dayRoof(float k, float s, float face) {
  if (face > 1.5 && face < 2.5) return s < .4 ? vec3(.25,.25,.27) : s < .7 ? vec3(.34,.28,.24) : vec3(.38,.37,.37);
  if (k > 2.5 && k < 5.5) return s < .7 ? vec3(.84,.79,.71) : vec3(.66,.66,.67);
  return s < .5 ? vec3(.62,.58,.53) : vec3(.48,.47,.48);
}
void main() {
  if (uLod > .5) { ivec2 c = ivec2(floor(vec2(vL.x, -vL.y) / 1024.)); if (c.x >= 0 && c.y >= 0 && c.x < 4 && c.y < 4 && ((uMask >> (c.y * 4 + c.x)) & 1) == 1) discard; }
  vec3 N = normalize(vN); float k = vK.x, s = vK.z, face = vK.w, m = moodAt(vG);
  float sh = shade(vW + N * .25), nl = max(dot(N, uSun), 0.);
  bool wall = face < .5;
  vec3 night = wall ? vec3(.215,.229,.275) : face > 2.5 ? vec3(.30,.317,.37) : vec3(.415,.438,.505);
  night *= .86 + .28 * fract(s * 7.3); if (k > 4.5 && k < 5.5 && !wall) night *= 1.1;
  vec3 day = wall ? dayWall(k, s) : face > 2.5 ? vec3(.60,.59,.57) * (N.y > .5 ? .62 : 1.) : dayRoof(k, s, face);
  float glow = 0., glass = 0., lit = 0.;
  if (wall) {
    float fl = k > 4.5 && k < 5.5 ? 7. : k > 2.5 && k < 3.5 ? 4.6 : 3.1, bay = k > 4.5 && k < 5.5 ? 6. : k > 2.5 && k < 4.5 ? 3.4 : 2.9;
    float nb = max(1., floor(vU.z / bay)), cu = vU.x / vU.z * nb, cv = vU.y / fl;
    vec2 f = vec2(fract(cu), fract(cv)), fw = vec2(fwidth(cu), fwidth(cv));
    vec2 a = k > 2.5 && k < 3.5 ? vec2(.08, .16) : k < 1.5 ? vec2(.26, .34) : vec2(.24, .30), b = k > 2.5 && k < 3.5 ? vec2(.92, .74) : vec2(.76, .80);
    vec2 g = smoothstep(a - fw, a + fw, f) * (1. - smoothstep(b - fw, b + fw, f));
    float keep = 1. - smoothstep(.35, .8, max(fw.x, fw.y)), flo = floor(cv), ok = step(vU.y, vU.w - fl * .55) * step(3.2, vU.z);
    if (k > 6.5) ok = 0.; if (k > 4.5 && k < 5.5) ok *= .55;
    glass = g.x * g.y * keep * ok + (1. - keep) * .25 * ok;
    float r = hash(vec2(floor(cu) + s * 91., flo + s * 37.));
    lit = step(k < 2.5 ? .90 : .87, r) * glass;
    night = mix(night, vec3(.085,.092,.118), glass * .85) + vec3(.62,.58,.50) * lit * .55;
    day = mix(day, vec3(.16,.20,.25), glass * .86) + vec3(.95,.75,.42) * lit * .35 * (1. + uDusk);
    day *= 1. - .18 * smoothstep(1.2, 0., vU.y);
  } else if (face < 1.5) { day *= .96 + .06 * hash(floor(vL * .8)); }
  float dirN = wall ? .46 + 1.05 * nl : .78 + .32 * nl;
  night *= dirN * mix(.56, 1., sh);
  vec3 amb = mix(vec3(.40,.44,.54), vec3(.33,.32,.41), uDusk), sun = mix(vec3(1.02,.90,.72), vec3(.92,.70,.50) * (N.y > .5 ? .66 : 1.), uDusk);
  day *= amb * (.72 + .28 * N.y) + sun * nl * sh;
  float cls = vS.x, I = vS.y * uPop * swept(vG); int ci = int(cls);
  night *= 1. - vS.z * .45 - uDim * .3 * (1. - I);
  if (I > .01 && ci > 0) {
    vec3 tint = wall ? uRoof[ci] * (.42 + .3 * nl) : uRoof[ci] * (.80 + .22 * nl) * mix(.72, 1., sh);
    night = mix(night, tint * (1. - .55 * glass), .84 * I); day = mix(day, day * (.55 + .7 * uRoof[ci]), .6 * I);
  }
  vec3 c = mix(night, day, m);
  if (wall) {
    float eu = min(vU.x, vU.z - vU.x) / max(fwidth(vU.x), 1e-4), ev = (vU.w - vU.y) / max(fwidth(vU.y), 1e-4);
    float e = 1. - smoothstep(.5, 1.5, min(eu, ev));
    c = mix(c, ci > 0 ? uLine[ci] : vec3(.50,.53,.60), e * (ci > 0 ? I * .85 : .16 * (1. - m)));
  }
  if (uLod > .5 && uPop > 0. && vS.w > 15.) {
    int pr = int(vS.w) >> 4, bit = int(vS.w) & 15, want = uLens < .5 ? pr : ((bit >> (int(uLens) - 1)) & 1) == 1 ? int(uLens) : 0;
    if (want > 0) c = mix(c, uLine[want] * (wall ? .5 : .8), .55 * uPop * swept(vG) * (1. - m) * step(-.5, uLens));
  }
  o = vec4(fogged(c, vD, m), 1.);
}`;

export const depthV = /* glsl */`precision highp float; in vec4 p; uniform float uQ; uniform mat4 modelViewMatrix, projectionMatrix; void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(p.xyz * uQ, 1.); }`;
export const depthInstV = /* glsl */`precision highp float; in vec3 position; in vec3 iPos; uniform mat4 modelViewMatrix, projectionMatrix; void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(iPos.x + position.x * iPos.z, position.y * iPos.z, iPos.y + position.z * iPos.z, 1.); }`;
export const depthF = /* glsl */`precision highp float; out vec4 o; void main() { o = vec4(1.); }`;

const GROUND = /* glsl */`
void groundTone(float k, vec2 l, out vec3 night, out vec3 day) {
  float g = hash(floor(l * .45)) * .5 + hash(floor(l * .11)) * .5;
  night = vec3(.105,.112,.138); day = vec3(.40,.39,.37);
  if (k > .5 && k < 1.5) { night = vec3(.050,.066,.094); day = vec3(.10,.17,.24); }
  else if (k < 3.5 && k > 1.5 || k > 7.5 && k < 8.5 || k > 11.5 && k < 12.5) { night = vec3(.088,.108,.118) * (.94 + .1 * g); day = vec3(.20,.31,.115) * (.86 + .26 * g); }
  else if (k > 3.5 && k < 4.5) { float r = step(.5, fract(l.x * .09 + l.y * .05)); night = vec3(.096,.110,.112) * (.94 + .07 * r); day = vec3(.36,.37,.17) * (.9 + .12 * r); }
  else if (k > 4.5 && k < 5.5) { night = vec3(.085,.122,.120); day = vec3(.22,.38,.15); }
  else if (k > 5.5 && k < 6.5) { night = vec3(.092,.097,.120); day = vec3(.235,.235,.25); }
  else if (k > 6.5 && k < 7.5) { night = vec3(.140,.138,.140); day = vec3(.66,.58,.43); }
  else if (k > 8.5 && k < 9.5) { night = vec3(.125,.131,.155); day = vec3(.55,.53,.50); }
  else if (k > 9.5 && k < 11.5) { night = vec3(.108,.108,.122); day = vec3(.45,.38,.29); }
  else if (k > 12.5) { night = vec3(.110,.115,.135); day = vec3(.30,.30,.31); }
}`;
const LIGHT = /* glsl */`
vec3 lit(vec3 night, vec3 day, vec3 w, float m) {
  float sh = shade(w); night *= mix(.58, 1., sh) * (1. - uDim * .25);
  vec3 amb = mix(vec3(.46,.50,.60), vec3(.36,.35,.44), uDusk), sun = mix(vec3(.80,.70,.55), vec3(.58,.45,.33), uDusk);
  return mix(night, day * (amb + sun * sh), m);
}`;

export const groundV = COMMON + /* glsl */`
in vec2 p; in float k; uniform float uQ, uKind; uniform mat4 modelMatrix, modelViewMatrix, projectionMatrix; out vec3 vW; out vec2 vG, vL; out float vD; flat out float vK;
void main() { vec3 lp = vec3(p.x * uQ, 0., p.y * uQ); vW = (modelMatrix * vec4(lp, 1.)).xyz; vG = modelMatrix[3].xz - uRef + lp.xz; vL = lp.xz; vec4 mv = modelViewMatrix * vec4(lp, 1.); vD = -mv.z; vK = uKind < 0. ? k : uKind; gl_Position = projectionMatrix * mv; }`;
export const groundF = COMMON + SHADOW + GROUND + LIGHT + /* glsl */`
in vec3 vW; in vec2 vG, vL; in float vD; flat in float vK; out vec4 o;
void main() {
  float m = moodAt(vG); vec3 a, b; groundTone(vK, vL, a, b);
  if (vK > .5 && vK < 1.5) { float w = sin(vL.x * .11 + uTime * .5) * sin(vL.y * .17 - uTime * .4) * .5 + sin(vL.x * .031 - vL.y * .043 + uTime * .25) * .5; a += w * .006; b += w * .02; }
  o = vec4(fogged(lit(a, b, vW, m), vD, m), 1.);
}`;

export const lotV = COMMON + STATE + /* glsl */`
in vec2 p, q; uniform float uQ; uniform mat4 modelMatrix, modelViewMatrix, projectionMatrix; out vec3 vW; out vec2 vG, vL; out float vD; flat out vec4 vS; flat out float vU;
void main() { vec3 lp = vec3(p.x * uQ, 0., p.y * uQ); vW = (modelMatrix * vec4(lp, 1.)).xyz; vG = modelMatrix[3].xz - uRef + lp.xz; vL = lp.xz; vec4 mv = modelViewMatrix * vec4(lp, 1.); vD = -mv.z; vS = stateOf(q.x); vU = q.y; gl_Position = projectionMatrix * mv; }`;
export const lotF = COMMON + SHADOW + GROUND + LIGHT + /* glsl */`
in vec3 vW; in vec2 vG, vL; in float vD; flat in vec4 vS; flat in float vU; out vec4 o;
void main() {
  float m = moodAt(vG); vec3 a, b; groundTone(vU < 1.5 ? 2. : vU < 3.5 ? 6. : vU < 4.5 ? 9. : vU < 5.5 ? 4. : 2., vL, a, b);
  if (vU < 1.5) a = vec3(.098,.108,.127);
  o = vec4(fogged(lit(a, b, vW, m), vD, m), 1.);
}`;
export const lotGlowF = COMMON + /* glsl */`
in vec3 vW; in vec2 vG, vL; in float vD; flat in vec4 vS; flat in float vU; out vec4 o; uniform vec3 uFill[7], uLine[7];
void main() {
  int c = int(vS.x); float I = vS.y * uPop * swept(vG); if (c == 0 || c > 6 || I < .01) discard;
  float a = .46 * I, h = 0.;
  if (c == 2 && uHatch > .01) { float s = (vL.x - vL.y) * .42, w = fwidth(s); h = smoothstep(.5 - w, .5 + w, abs(fract(s) - .5) * 2.) * (1. - smoothstep(.5, 1.2, w)) + .5 * smoothstep(.5, 1.2, w); a = mix(a, .30 + .62 * h, uHatch * I); }
  vec3 col = mix(uFill[c], mix(uFill[c] * .9, uLine[c] * .82, h), uHatch * step(1.5, vS.x) * step(vS.x, 2.5));
  float f = 1. - exp(-pow(vD * uFog, 2.2)); o = vec4(col, a * (1. - f * .9) * mix(1., .55, moodAt(vG)));
}`;

export const roadV = COMMON + /* glsl */`
in vec2 p, d; in vec4 f; uniform float uQ, uPad; uniform mat4 modelMatrix, modelViewMatrix, projectionMatrix; out vec3 vW; out vec2 vG, vL; out float vD; out vec4 vF; flat out float vHw;
const float W[12] = float[12](0., 15., 14., 12.5, 11., 9.5, 8., 5., 5., 2., 3.2, 7.);
void main() {
  float k = f.z, hw = W[int(k)] * .5; if (uPad > 0.) hw = (k > 2.5 && k < 6.5) ? hw + uPad : (k < 2.5 ? hw + 1. : 0.);
  vec3 lp = vec3(p.x * uQ + d.x * hw, 0., p.y * uQ + d.y * hw); vHw = hw;
  vW = (modelMatrix * vec4(lp, 1.)).xyz; vG = modelMatrix[3].xz - uRef + lp.xz; vL = lp.xz; vec4 mv = modelViewMatrix * vec4(lp, 1.); vD = -mv.z; vF = f; gl_Position = projectionMatrix * mv;
}`;
export const roadF = COMMON + SHADOW + LIGHT + /* glsl */`
in vec3 vW; in vec2 vG, vL; in float vD; in vec4 vF; flat in float vHw; out vec4 o; uniform float uPad;
float band(float x, float c, float w, float aa) { return 1. - smoothstep(w - aa, w + aa, abs(x - c)); }
void main() {
  float m = moodAt(vG), k = vF.z, x = vF.x * vHw, aa = fwidth(vF.x) * vHw + .02; vec3 a, b;
  if (uPad > 0.) { a = vec3(.150,.157,.186); b = vec3(.56,.54,.51); }
  else {
    a = vec3(.083,.088,.108); b = vec3(.165,.168,.185);
    if (k > 9.5) { a = vec3(.115,.118,.135); b = vec3(.33,.29,.25); float r = band(abs(x), .75, .09, aa); a += r * .12; b += r * .25; if (k > 10.5) { a = vec3(.17,.178,.205); b = vec3(.62,.61,.60); } }
    else if (k > 7.5) { a = vec3(.125,.13,.152); b = vec3(.50,.48,.45); }
    else if (abs(vF.x) < 1.01 && k < 6.5) {
      float fade = smoothstep(7., 10., min(vF.y, vF.w - vF.y)) * (1. - smoothstep(.10, .45, aa)), dash = step(fract(vF.y / 9.), .34), ln = 0., yl = 0.;
      if (k < 2.5) { ln = band(abs(x), vHw * .36, .08, aa) * dash + band(abs(x), vHw - .7, .07, aa); }
      else if (k < 5.5) { yl = band(abs(x), .16, .07, aa); ln = k < 4.5 ? band(abs(x), vHw * .5, .07, aa) * dash : 0.; }
      a += fade * (ln * vec3(.20) + yl * vec3(.19,.17,.10)); b = mix(b, vec3(.88,.87,.84), ln * fade * .9); b = mix(b, vec3(.90,.66,.18), yl * fade * .95);
    }
  }
  o = vec4(fogged(lit(a, b, vW, m), vD, m), 1.);
}`;

// thick glowing segments: outlines, roof edges, arcs
export const lineV = COMMON + STATE + /* glsl */`
in vec2 position; in vec4 a, b; uniform float uQ, uPx, uMode, uOff; uniform vec2 uRes; uniform mat4 modelMatrix, modelViewMatrix, projectionMatrix;
out vec3 vC; out float vA; out float vX; out float vD;
void main() {
  vec3 pa = a.xyz * uQ, pb = b.xyz * uQ; vec4 s = uMode > .5 ? vec4(3., 1., 0., 0.) : stateOf(a.w); int c = int(s.x);
  float I = s.y * uPop; vec3 mid = mix(pa, pb, position.y); vec2 g = modelMatrix[3].xz - uRef + mid.xz; I *= swept(g);
  vec4 A = projectionMatrix * modelViewMatrix * vec4(pa, 1.), B = projectionMatrix * modelViewMatrix * vec4(pb, 1.);
  if (c == 0 || c > 6 || I < .01 || A.w < .5 || B.w < .5) { gl_Position = vec4(2., 2., 2., 1.); return; }
  vec2 sa = A.xy / A.w * uRes, sb = B.xy / B.w * uRes, dir = sb - sa; float l = length(dir); dir = l > .001 ? dir / l : vec2(1., 0.);
  vec4 P = mix(A, B, position.y); float w = uPx * (b.w < .5 ? 1.15 : .8); vec2 o = vec2(-dir.y, dir.x) * position.x * w + dir * (position.y * 2. - 1.) * w * .5;
  P.xy += o / uRes * P.w; P.z -= .00004 * P.w; gl_Position = P; vD = P.w; vX = position.x;
  float f = 1. - exp(-pow(P.w * uFog, 2.2)); vC = uLine[c]; vA = I * (b.w > 1.5 ? .5 : 1.) * (1. - f * .85) * mix(1., .35, moodAt(g) * (1. - uMode));
}`;
export const lineF = /* glsl */`precision highp float; in vec3 vC; in float vA; in float vX; in float vD; out vec4 o; uniform float uGain; void main() { float e = 1. - smoothstep(.45, 1., abs(vX)); o = vec4(vC * uGain, vA * e); }`;

export const airF = COMMON + /* glsl */`
in vec3 vW; in vec3 vN; in vec4 vU; in vec2 vG; in float vD; flat in vec4 vS; flat in vec4 vK; in vec2 vL; out vec4 o; uniform float uAir;
void main() { float I = uAir * swept(vG); if (I < .01 || vS.y < .01) discard; float up = step(.5, normalize(vN).y); vec3 c = mix(vec3(.50,.33,.90), vec3(.72,.56,1.), up); float f = 1. - exp(-pow(vD * uFog, 2.2)); o = vec4(c, (up > .5 ? .40 : .26) * I * (1. - f)); }`;

export const pinV = COMMON + STATE + /* glsl */`
in vec2 position; in vec4 a; in vec2 b; uniform float uIcon, uDpr, uLift, uMinScore, uLens; uniform vec2 uRes; uniform mat4 modelMatrix, modelViewMatrix, projectionMatrix;
out vec2 vP; out vec3 vC; out float vA; flat out float vI;
void main() {
  vec4 s = stateOf(a.w); int c = int(s.x); vec2 g = modelMatrix[3].xz - uRef + a.xy; float I = s.y * uPop * swept(g) * step(uMinScore, b.y);
  if (c == 0 || c > 6 || I < .02) { gl_Position = vec4(2., 2., 2., 1.); return; }
  bool stick = position.y > 5.; float lift = (a.z + uLift) * mix(.2, 1., I); vec3 top = vec3(a.x, lift, a.y);
  float ic = uIcon; vI = ic > .5 ? (mod(s.a * 255., 2.) > .5 ? 2. : 1.) : 0.;
  vec4 P = projectionMatrix * modelViewMatrix * vec4(top, 1.); float sz = (ic > .5 ? clamp(13000. / P.w, 9., 21.) : 5.8) * uDpr;
  if (stick) { vec4 Q = projectionMatrix * modelViewMatrix * vec4(a.x, a.z, a.y, 1.); float t = position.y - 10.; P = mix(Q, P, t); P.xy += vec2(position.x * .55 * uDpr, t * -sz * .8) / uRes * P.w; vP = vec2(0., 9.); }
  else { P.xy += position * sz / uRes * P.w; vP = position; }
  float f = 1. - exp(-pow(P.w * uFog, 2.2)); gl_Position = P; vC = uLine[c]; vA = I * (1. - f * .8) * (1. - moodAt(g));
}`;
export const pinF = /* glsl */`
precision highp float; in vec2 vP; in vec3 vC; in float vA; flat in float vI; out vec4 o;
float seg(vec2 p, vec2 a, vec2 b, float w) { vec2 d = b - a; float h = clamp(dot(p - a, d) / dot(d, d), 0., 1.); return 1. - smoothstep(w - .05, w + .05, length(p - a - d * h)); }
void main() {
  if (vP.y > 5.) { o = vec4(vC, vA * .75); return; }
  if (vI < .5) { float d = abs(vP.x) + abs(vP.y), w = fwidth(d); float a = 1. - smoothstep(.92 - w, .92, d); o = vec4(vC * 1.25, a * vA); return; }
  float r = length(vP), w = fwidth(r), disc = 1. - smoothstep(.95 - w, .95, r), ring = disc * smoothstep(.76 - w, .76, r), g;
  if (vI < 1.5) g = max(seg(vP, vec2(0., 0.), vec2(0., .46), .085), seg(vP, vec2(0., 0.), vec2(.30, -.16), .085));
  else { vec2 q = abs(vP); float bx = step(q.x, .36) * step(q.y, .46), inn = step(q.x, .25) * step(q.y, .35); g = max(bx - inn, step(q.x, .25) * max(step(abs(vP.y - .13), .055), step(abs(vP.y + .11), .055))); }
  vec3 c = mix(vec3(.07,.07,.05), vC, max(ring, g)); o = vec4(c * (1. + .2 * ring), disc * vA);
}`;

export const instV = COMMON + /* glsl */`
in vec3 position, normal; in vec3 iPos; uniform float uKindI; uniform mat4 modelMatrix, modelViewMatrix, projectionMatrix; in vec3 color; out vec3 vN, vW, vC; out vec2 vG; out float vD, vR;
void main() {
  float r = hash(iPos.xy * 3.7); vec3 l; vec3 nn = normal;
  float ca = cos(r * 6.28), sa = sin(r * 6.28); vec3 q = position * iPos.z; q.y *= .85 + .35 * hash(iPos.yx); l = vec3(iPos.x + q.x * ca - q.z * sa, q.y, iPos.y + q.x * sa + q.z * ca); nn = vec3(normal.x * ca - normal.z * sa, normal.y, normal.x * sa + normal.z * ca);
  vec4 mv = modelViewMatrix * vec4(l, 1.); vD = -mv.z; vW = (modelMatrix * vec4(l, 1.)).xyz; vG = modelMatrix[3].xz - uRef + l.xz; vN = nn; vC = color; vR = r; gl_Position = projectionMatrix * mv;
}`;
export const treeF = COMMON + SHADOW + /* glsl */`
in vec3 vN, vW, vC; in vec2 vG; in float vD, vR; out vec4 o;
void main() {
  float m = moodAt(vG); vec3 N = normalize(vN); float nl = max(dot(N, uSun), 0.) , sh = shade(vW + N * .4);
  bool trunk = vC.r > .5; vec3 leaf = vR < .80 ? mix(vec3(.24,.36,.10), vec3(.42,.52,.16), vR) : vR < .92 ? vec3(.78,.56,.14) : vec3(.72,.36,.10);
  vec3 day = trunk ? vec3(.25,.18,.13) : leaf, night = trunk ? vec3(.10,.10,.11) : vec3(.20,.245,.25) * (.85 + .3 * vR);
  night *= (.55 + .6 * nl * sh + .25 * N.y) * (1. - uDim * .3); day *= mix(vec3(.42,.46,.5), vec3(.38,.34,.42), uDusk) * (.8 + .3 * N.y) + mix(vec3(1.05,.95,.68), vec3(1.15,.72,.38), uDusk) * nl * sh;
  o = vec4(fogged(mix(night, day, m), vD, m), 1.);
}`;
export const carV = COMMON + /* glsl */`
in vec3 position, normal, color; in vec4 iCar; uniform mat4 modelMatrix, modelViewMatrix, projectionMatrix; out vec3 vN, vW, vC; out vec2 vG; out float vD, vR;
void main() { float c = cos(iCar.z), s = sin(iCar.z); vec3 l = vec3(iCar.x + position.x * c + position.z * s, position.y, iCar.y - position.x * s + position.z * c); vN = vec3(normal.x * c + normal.z * s, normal.y, -normal.x * s + normal.z * c);
  vec4 mv = modelViewMatrix * vec4(l, 1.); vD = -mv.z; vW = (modelMatrix * vec4(l, 1.)).xyz; vG = modelMatrix[3].xz - uRef + l.xz; vC = color; vR = iCar.w; gl_Position = projectionMatrix * mv; }`;
export const carF = COMMON + SHADOW + /* glsl */`
in vec3 vN, vW, vC; in vec2 vG; in float vD, vR; out vec4 o;
void main() { float m = moodAt(vG), r = fract(vR * 7.7); vec3 N = normalize(vN); float nl = max(dot(N, uSun), 0.), sh = shade(vW + N * .2);
  vec3 body = r < .34 ? vec3(.86) : r < .56 ? vec3(.16,.17,.19) : r < .74 ? vec3(.50,.52,.55) : r < .87 ? vec3(.12,.22,.42) : r < .95 ? vec3(.55,.08,.08) : vec3(.35,.38,.30);
  vec3 c = vC.r > .5 ? vec3(.07,.08,.10) : body; vec3 day = c * (vec3(.48,.50,.58) + vec3(.85,.75,.6) * nl * sh), night = mix(vec3(dot(c, vec3(.33))), c, .25) * (.30 + .30 * nl * sh) * vec3(.9,.95,1.1);
  o = vec4(fogged(mix(night, day, m), vD, m), 1.); }`;
export const markV = COMMON + /* glsl */`
in vec2 position; in vec4 iM; uniform mat4 modelMatrix, modelViewMatrix, projectionMatrix; uniform float uZeb; out vec2 vP, vG; out vec3 vW; out float vD, vHw;
void main() { vec2 s; if (uZeb > .5) { s = vec2(position.x * 1.5, position.y * iM.w); } else s = vec2(position.x * 2.5, position.y * 1.35);
  float c = cos(iM.z), q = sin(iM.z); vec3 l = vec3(iM.x + s.x * c - s.y * q * (uZeb > .5 ? 1. : 1.), 0., iM.y - s.x * q - s.y * c); vP = s; vHw = iM.w;
  vec4 mv = modelViewMatrix * vec4(l, 1.); vD = -mv.z; vW = (modelMatrix * vec4(l, 1.)).xyz; vG = modelMatrix[3].xz - uRef + l.xz; gl_Position = projectionMatrix * mv; }`;
export const markF = COMMON + SHADOW + LIGHT + /* glsl */`
in vec2 vP, vG; in vec3 vW; in float vD, vHw; out vec4 o; uniform float uZeb;
void main() { float a; if (uZeb > .5) { float w = fwidth(vP.y) / 1.1; float s = abs(fract(vP.y / 1.1) - .5) * 2.; a = smoothstep(.5 - w, .5 + w, s) * (1. - smoothstep(.4, 1., w)); } else { float w = fwidth(vP.y); a = smoothstep(1.35 - .12 - w, 1.35 - .12, abs(vP.y)) * (1. - smoothstep(.12, .5, w)); }
  float m = moodAt(vG); vec3 c = lit(vec3(.30,.31,.35), vec3(.86,.85,.82), vW, m); o = vec4(fogged(c, vD, m), a * .8); }`;

export const quadV = /* glsl */`precision highp float; in vec2 position; out vec2 v; void main() { v = position * .5 + .5; gl_Position = vec4(position, 0., 1.); }`;
export const brightF = /* glsl */`precision highp float; in vec2 v; out vec4 o; uniform sampler2D t; uniform vec2 px; void main() { vec3 c = vec3(0.); for (int i = 0; i < 4; i++) { vec3 s = texture(t, v + (vec2(float(i & 1), float(i >> 1)) * 2. - 1.) * px).rgb; c += max(s - 1., 0.) * 1.; } o = vec4(min(c * .25, 4.), 1.); }`;
export const blurF = /* glsl */`precision highp float; in vec2 v; out vec4 o; uniform sampler2D t; uniform vec2 d; void main() { vec3 c = texture(t, v).rgb * .227; c += (texture(t, v + d * 1.385).rgb + texture(t, v - d * 1.385).rgb) * .316; c += (texture(t, v + d * 3.231).rgb + texture(t, v - d * 3.231).rgb) * .0703; o = vec4(c, 1.); }`;
export const finalF = /* glsl */`precision highp float; in vec2 v; out vec4 o; uniform sampler2D t, b0, b1; uniform float uTime, uVig; void main() {
  vec3 c = texture(t, v).rgb; vec3 g = texture(b0, v).rgb * 1.0 + texture(b1, v).rgb * 1.25; c = min(c, 1.25) + g; c = c / (1. + max(c - .82, 0.) * .55);
  float y = v.y; c *= 1. - uVig * (smoothstep(.80, 1.03, y) * .62 + smoothstep(.20, -.06, y) * .55); c *= 1. - .22 * pow(length((v - .5) * vec2(1.1, .9)) * 1.35, 3.);
  float n = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453); o = vec4(c + (n - .5) * .008, 1.); }`;
export const skyF = /* glsl */`precision highp float; in vec2 v; out vec4 o; uniform float uDuskS, uHor; void main() { float h = (v.y - uHor) * 2.2; vec3 night = mix(vec3(.05,.058,.08), vec3(.02,.024,.035), clamp(h, 0., 1.)); vec3 dusk = mix(vec3(.44,.31,.30), vec3(.12,.12,.19), clamp(h * 1.3, 0., 1.)); o = vec4(mix(night, dusk, uDuskS), 1.); }`;
// simple coloured glow geometry: radar curtain, envelopes, rings
export const glowV = COMMON + /* glsl */`in vec3 position; in vec2 uv; in vec3 normal; uniform mat4 modelMatrix, modelViewMatrix, projectionMatrix; out vec2 vUv, vG; out vec3 vN; out float vD; void main() { vec4 mv = modelViewMatrix * vec4(position, 1.); vD = -mv.z; vUv = uv; vN = normal; vG = modelMatrix[3].xz - uRef + position.xz; gl_Position = projectionMatrix * mv; }`;
export const curtainF = COMMON + /* glsl */`in vec2 vUv, vG; in vec3 vN; in float vD; out vec4 o; uniform float uA; void main() { float h = vUv.y; float st = .75 + .25 * sin(vUv.x * 900. + uTime * 3.); float a = pow(1. - h, 1.5) * .50 * st + smoothstep(.03, 0., h) * 1.1; o = vec4(mix(vec3(.28,.86,.80), vec3(.75,1.,.95), smoothstep(.05, 0., h)) * 1.15, a * uA); }`;
export const solidF = COMMON + /* glsl */`in vec2 vUv, vG; in vec3 vN; in float vD; out vec4 o; uniform vec3 uCol; uniform float uA; void main() { float up = abs(normalize(vN).y); o = vec4(uCol * (.72 + .5 * up), uA * (.75 + .45 * up)); }`;
export const ringF = COMMON + /* glsl */`in vec2 vUv, vG; in vec3 vN; in float vD; out vec4 o; uniform vec3 uCol; uniform float uA, uR; void main() { float r = length(vUv * 2. - 1.), w = fwidth(r); float a = smoothstep(.97 - w * 2.5, .97 - w, r) * (1. - smoothstep(.97, .97 + w, r)); o = vec4(uCol * 1.3, a * uA); }`;
export const textF = COMMON + /* glsl */`in vec2 vUv, vG; in vec3 vN; in float vD; out vec4 o; uniform sampler2D uTex; uniform vec3 uCol; uniform float uA; void main() { float a = texture(uTex, vUv).a; if (a < .01) discard; o = vec4(uCol, a * uA); }`;
export const ptsV = COMMON + /* glsl */`in vec3 position; in vec2 aK; uniform float uPt, uA; uniform vec3 uLine[7]; uniform mat4 modelMatrix, modelViewMatrix, projectionMatrix; out vec3 vC; out float vA; void main() { vec4 mv = modelViewMatrix * vec4(position, 1.); gl_Position = projectionMatrix * mv; int c = int(aK.x); vec2 g = modelMatrix[3].xz - uRef + position.xz; if (c == 0 || uPop < .01) gl_Position = vec4(2., 2., 2., 1.); gl_PointSize = uPt * (.75 + aK.y * .006); vC = uLine[max(c, 0)]; vA = uA * uPop * swept(g); }`;
export const ptsF = /* glsl */`precision highp float; in vec3 vC; in float vA; out vec4 o; void main() { float r = length(gl_PointCoord - .5) * 2.; o = vec4(vC, (1. - smoothstep(.55, 1., r)) * .85 * vA); }`;
// explicit glowing strokes in metres around a local origin: arcs, rings, site outlines, envelope edges
export const wireV = COMMON + /* glsl */`
in vec2 position; in vec4 a, b; uniform float uW, uW2, uGrow, uYs; uniform vec2 uRes; uniform mat4 modelViewMatrix, projectionMatrix; out float vX, vT, vD;
void main() {
  vec4 A = projectionMatrix * modelViewMatrix * vec4(a.x, a.y * uYs, a.z, 1.), B = projectionMatrix * modelViewMatrix * vec4(b.x, b.y * uYs, b.z, 1.);
  if (A.w < 1. && B.w < 1.) { gl_Position = vec4(2., 2., 2., 1.); return; }
  if (A.w < 1.) A = mix(A, B, (1. - A.w) / (B.w - A.w)); if (B.w < 1.) B = mix(B, A, (1. - B.w) / (A.w - B.w));
  vec2 sa = A.xy / A.w * uRes, sb = B.xy / B.w * uRes, dir = sb - sa; float l = length(dir); dir = l > .001 ? dir / l : vec2(1., 0.);
  vec4 P = mix(A, B, position.y); float t = mix(a.w, b.w, position.y), w = mix(uW, uW2, t); vec2 o = vec2(-dir.y, dir.x) * position.x * w + dir * (position.y * 2. - 1.) * w * .3;
  P.xy += o / uRes * P.w; P.z -= .0001 * P.w; gl_Position = P; vX = position.x; vT = t; vD = P.w;
}`;
export const wireF = COMMON + /* glsl */`in float vX, vT, vD; out vec4 o; uniform vec3 uCol; uniform float uA, uGrow, uSoft; void main() { if (vT > uGrow) discard; float x = abs(vX), e = mix(1. - smoothstep(.45, 1., x), exp(-x * x * 5.) * (1. - smoothstep(.8, 1., x)), uSoft); o = vec4(uCol * (1. + uSoft * .5 * smoothstep(.5, 0., x)), uA * e * (.35 + .65 * (1. - uSoft * smoothstep(.0, .9, uGrow - vT) * .25))); }`;
export const envV = COMMON + /* glsl */`in vec4 position; in vec3 normal; uniform float uYs; uniform mat4 modelViewMatrix, projectionMatrix; out vec3 vN; out float vH; void main() { vN = normal; vH = position.w; gl_Position = projectionMatrix * modelViewMatrix * vec4(position.x, position.y * uYs, position.z, 1.); }`;
export const envF = COMMON + /* glsl */`in vec3 vN; in float vH; out vec4 o; uniform vec3 uCol; uniform float uA; void main() { float up = abs(normalize(vN).y); o = vec4(uCol * (.75 + .45 * up + .25 * (1. - vH)), uA * (up > .5 ? 1. : .62 + .5 * (1. - vH))); }`;
export const conceptV = COMMON + /* glsl */`in vec3 position, normal; in vec4 uvw; uniform mat4 modelMatrix, modelViewMatrix, projectionMatrix; out vec3 vW, vN; out vec4 vU; out vec2 vG, vL; out float vD; flat out vec4 vS, vK; void main() { vW = (modelMatrix * vec4(position, 1.)).xyz; vN = normal; vU = uvw; vL = position.xz; vG = modelMatrix[3].xz - uRef + position.xz; vec4 mv = modelViewMatrix * vec4(position, 1.); vD = -mv.z; vS = vec4(0.); vK = vec4(0., 0., 0., abs(normal.y) > .5 ? 1. : 0.); gl_Position = projectionMatrix * mv; }`;
export const conceptDepthV = /* glsl */`precision highp float; in vec3 position; uniform mat4 modelViewMatrix, projectionMatrix; void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`;
// the proposed building
export const conceptF = COMMON + SHADOW + /* glsl */`
in vec3 vW; in vec3 vN; in vec4 vU; in vec2 vG; in float vD; flat in vec4 vS; flat in vec4 vK; in vec2 vL; out vec4 o; uniform float uReveal, uTall; uniform vec2 uRevDir; uniform vec2 uRevRange; uniform vec3 uAddA, uAddB;
void main() {
  float t = mix(uRevRange.x, uRevRange.y, uReveal), e = dot(vL, uRevDir) - t; if (e > 0.) discard; vec3 N = normalize(vN); float nl = max(dot(N, uSun), 0.), sh = shade(vW + N * .3); vec3 c;
  if (vK.w < .5) {
    float fl = 3.9, mod_ = 13., nb = max(1., floor(vU.z / mod_ + .5)), cu = vU.x / vU.z * nb, id = floor(cu), fx = fract(cu) * vU.z / nb, cv = vU.y / fl, f = fract(cv); bool teal = mod(id, 2.) > .5 || uTall > .5 && mod(id, 3.) < 1.5; float w = vU.z / nb;
    vec3 brick = mod(id, 4.) < 1.5 ? vec3(.60,.39,.25) : vec3(.57,.33,.21); c = teal ? vec3(.42,.60,.58) : brick * (.94 + .08 * step(.5, fract(vU.y * 5.)));
    float bay = teal ? w : w / 5., bx = fract(fx / bay), aa = fwidth(fx / bay), ay = fwidth(cv); vec2 lo = teal ? vec2(.07, .16) : vec2(.22, .28), hi = teal ? vec2(.93, .88) : vec2(.78, .78);
    float g = smoothstep(lo.x - aa, lo.x + aa, bx) * (1. - smoothstep(hi.x - aa, hi.x + aa, bx)) * smoothstep(lo.y - ay, lo.y + ay, f) * (1. - smoothstep(hi.y - ay, hi.y + ay, f));
    if (teal) { float mu = fract(fx / 1.45); g *= step(.07, mu) * step(.06, abs(f - .52)); } if (vU.y > vU.w - .9) g = 0.; if (cv < 1.) { g *= 1.; }
    c = mix(c, vec3(.13,.17,.20) + vec3(.9,.66,.34) * step(.55, hash(vec2(floor(fx / bay) + id * 7., floor(cv)))) * .45, g);
    c = mix(c, vec3(.88,.84,.76), smoothstep(.10, .07, f) * .8 + step(vU.w - .5, vU.y) * .9);
  } else { float gr = step(.5, hash(floor(vL / 9.))); c = vec3(.60,.58,.55); vec2 pv = fract(vL / vec2(2.2, 4.)); c = mix(c, vec3(.09,.12,.20), step(.1, pv.x) * step(.14, pv.y) * step(.62, hash(floor(vL / 17.)))); }
  vec3 amb = mix(vec3(.44,.47,.56), vec3(.42,.38,.46), uDusk), sun = mix(vec3(1.0,.88,.70), vec3(1.08,.82,.58), uDusk); c *= amb + sun * nl * sh * .92;
  c += vec3(2.2, 2., 1.5) * smoothstep(-.9, 0., e) * step(.001, 1. - uReveal);
  o = vec4(fogged(c, vD, 1.), 1.);
}`;
