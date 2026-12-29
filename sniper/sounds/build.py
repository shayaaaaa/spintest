#!/usr/bin/env python3
"""Builds sounds.bin, every recorded sound of the game in one small file. See README.md here.

  python3 build.py <folder with the unpacked npm packages> [folder for wav copies, to listen to]

Each gun is layered from real recordings: the bang itself (`shot`), the snap of a fast bullet, a low boom, and the
gun's own moving parts, all with their own speed, tone and length, so that no two guns share a voice.
"""
import sys, os, json, struct, subprocess, functools
import numpy as np
from scipy import signal as S

SR = 48000
SRC = sys.argv[1]
WAV = sys.argv[2] if len(sys.argv) > 2 else None
A, B = SRC + '/game-sound-effects/public/sounds/', SRC + '/sfx/sounds/'
rng = np.random.default_rng(7)

# ---------------------------------------------------------------- reading and shaping
@functools.lru_cache(None)
def read(name):
    p = next((q for q in (A + name + '.mp3', B + name + '.flac') if os.path.exists(q)), None)
    if not p: sys.exit('no recording called ' + name)
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', p, '-ac', '1', '-ar', str(SR), '-f', 'f32le', '-'], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.float32).astype(float)

def norm(x, to=1.0): return x * (to / (np.abs(x).max() + 1e-9))
def cut(x, a=0.0, b=None): return x[int(a * SR):None if b is None else int(b * SR)].copy()
def onset(x, level=0.08):   # from just before the first loud moment
    i = int(np.argmax(np.abs(x) > level * np.abs(x).max())); return x[max(0, i - 24):]
def fade(x, a=0.0005, b=0.02):
    x = x.copy(); n = min(len(x), max(1, int(a * SR))); m = min(len(x), max(1, int(b * SR)))
    x[:n] *= np.linspace(0, 1, n); x[-m:] *= np.linspace(1, 0, m) ** 1.5; return x
def speed(x, r):   # faster and higher, like a tape
    n = int(len(x) / r); y = S.sosfilt(S.butter(6, min(0.98, 0.94 / r), output='sos'), x) if r > 1 else x
    return np.interp(np.arange(n) * r, np.arange(len(y)), y)
def lp(x, f, o=2): return S.sosfilt(S.butter(o, f, 'low', fs=SR, output='sos'), x)
def hp(x, f, o=2): return S.sosfilt(S.butter(o, f, 'high', fs=SR, output='sos'), x)
def bp(x, a, b, o=2): return S.sosfilt(S.butter(o, [a, b], 'band', fs=SR, output='sos'), x)
def eq(x, f, db, q=1.0):
    k, w = 10 ** (db / 40), 2 * np.pi * f / SR; al = np.sin(w) / (2 * q); c = np.cos(w)
    b = np.array([1 + al * k, -2 * c, 1 - al * k]); a = np.array([1 + al / k, -2 * c, 1 - al / k]); return S.lfilter(b / a[0], a / a[0], x)
def decay(x, hold, tau):   # after `hold` seconds, die away
    t = np.arange(len(x)) / SR; return x * np.exp(-np.maximum(0, t - hold) / tau)
def swell(x, t): n = min(len(x), int(t * SR)); x = x.copy(); x[:n] *= np.linspace(0, 1, n) ** 2; return x
def drive(x, k): return np.tanh(norm(x) * k) / np.tanh(k)
def mix(*parts, length=None):   # (sound, gain, delay in seconds)
    parts = [(p + (1.0, 0.0))[:3] if len(p) < 3 else p for p in parts]
    n = max(int(d * SR) + len(x) for x, g, d in parts); out = np.zeros(n)
    for x, g, d in parts: i = int(d * SR); out[i:i + len(x)] += x * g
    return out if length is None else fade(out[:int(length * SR)], 0, min(0.12, length * 0.3))
def noise(sec, a, b): return norm(bp(rng.standard_normal(int(sec * SR)), a, b))
def one(name, a=0.0, b=None, r=1.0): return norm(speed(cut(read(name), a, b), r))

# ---------------------------------------------------------------- the real shots, one by one
OG = 'opengameart/'
SHOTS = {
    'big': [(OG + 'gunshot-1', a, b) for a, b in ((2.03, 2.7), (3.41, 4.1), (0.0, 0.7))],
    'hard': [(OG + 'gunshot-2', a, a + 0.55) for a in (0.68, 1.40, 2.11, 2.79, 0.0)],
    'sharp': [(OG + 'gunshot-3', a, a + 0.5) for a in (0.0, 0.69)] + [(OG + 'gunshot-3', 1.41, 1.6)],
    'snap': [(OG + 'gunshot-4', a, a + 0.33) for a in (0.0, 0.45, 0.81, 1.25)],
}
def shot(kind, i, r=1.0): f, a, b = SHOTS[kind][i % len(SHOTS[kind])]; return norm(speed(onset(cut(read(f), a, b)), r))
def snap(r=1.0, length=0.05): return norm(decay(hp(speed(onset(cut(read(OG + 'whip-1'), 0, 0.5), 0.3), r), 1200), 0.004, length / 3)[:int(length * 3 * SR)])
def boom(r=1.0, tau=0.16): return norm(decay(speed(onset(cut(read('freesound/firework-3'), 0, 1.4)), r), 0.03, tau))
def beat(f0, f1, tau, n=0.5):   # a low knock, with overtones a phone's speaker can play
    t = np.arange(int(n * SR)) / SR; f = f1 + (f0 - f1) * np.exp(-t / 0.03); return drive(np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / tau), 2.2)
def thump(f0, f1, tau): return 0.42 * beat(f0 * 1.25, f1 * 1.5, tau * 0.45)   # the push of a blast: felt, never heard as a drum
def metal(name, r=1.0, a=0.0, b=0.12, tau=0.03): return norm(decay(onset(speed(cut(read(name), a, b), r)), 0.004, tau))
IM = 'impact-sounds/'

def gun(name, make, n, length, k, gain, hz=32000, low=125):
    out = []
    for i in range(n):
        x = make(i, 1 + rng.uniform(-0.02, 0.02)); x = drive(hp(x[:int(length * 1.3 * SR)], low), k); x = hp(x, low * 0.7)
        x = np.pad(x, (0, max(0, int(length * SR) - len(x))))[:int(length * SR)]; out.append(norm(fade(x, 0.0002, length * 0.45), 0.98))
    add(name, out, gain, hz)

SOUNDS = {}
def add(name, variants, gain=1.0, hz=24000): SOUNDS[name] = ([v for v in (variants if isinstance(variants, list) else [variants])], gain, hz)
def fx(name, variants, gain=1.0, hz=24000, a=0.001, b=0.05):
    variants = variants if isinstance(variants, list) else [variants]; add(name, [norm(fade(v, a, b), 0.98) for v in variants], gain, hz)

# ---------------------------------------------------------------- 14 guns
# Ranger M1: old wood-and-steel bolt rifle. Round, warm, a little woody.
gun('ranger', lambda i, r: mix((eq(lp(shot('big', i % 2, 0.98 * r), 9000), 650, 4), 1, 0), (snap(0.9), 0.16, 0), (metal(IM + 'impactWood_medium_000', 1.1, tau=0.05), 0.22, 0.004), (thump(170, 70, 0.07), 0.45, 0)), 3, 0.5, 2.0, 0.86)
# Vulture 308: harder and drier, all edge.
gun('vulture', lambda i, r: mix((shot('hard', i, 0.86 * r), 1, 0), (eq(shot('sharp', 1, 0.9 * r), 2800, 5), 0.6, 0), (snap(1.0), 0.4, 0), (thump(190, 80, 0.055), 0.35, 0)), 3, 0.45, 4.2, 0.9)
# Hornet SR: semi-automatic. A quick crack, then the bolt and its spring.
gun('hornet', lambda i, r: mix((shot('snap', i + 1, 0.95 * r), 1, 0), (snap(1.25, 0.03), 0.3, 0), (metal(IM + 'impactMetal_light_001', 1.0, tau=0.02), 0.2, 0.042), (metal(OG + 'spring-4', 1.5, tau=0.05, b=0.2), 0.1, 0.05), (metal(IM + 'impactMetal_medium_001', 1.2, tau=0.02), 0.2, 0.088), (thump(200, 95, 0.035), 0.35, 0)), 3, 0.32, 3.4, 0.8)
# Longbow .338: a long magnum whip-crack that rolls away.
gun('longbow', lambda i, r: mix((shot('big', i + 1, 0.8 * r), 1, 0), (snap(0.72, 0.08), 0.6, 0), (hp(boom(1.05, 0.2), 90), 0.5, 0.012), (thump(150, 58, 0.12), 0.55, 0)), 3, 0.7, 2.3, 0.96, low=100)
# Thunder .50: two blows, muzzle brake and boom, and the heavy steel ringing after it.
gun('thunder', lambda i, r: mix((shot('big', i, 0.6 * r), 1, 0), (shot('hard', i, 0.55 * r), 0.9, 0.009), (eq(shot('big', i + 1, 0.85 * r), 1500, 5), 0.6, 0.004), (snap(0.55, 0.09), 0.4, 0), (hp(boom(0.8, 0.32), 60), 0.85, 0.018), (thump(130, 44, 0.2), 0.8, 0), (metal(OG + 'clang-1', 0.7, b=0.6, tau=0.12), 0.10, 0.03)), 3, 0.95, 3.0, 1.0, low=80)
# Phantom X: silenced. A dull heavy punch and a rush of gas; only the bullet itself still cracks.
gun('phantom', lambda i, r: mix((eq(lp(shot('hard', i, 0.72 * r), 1500, 3), 420, 5), 1, 0), (decay(noise(0.3, 1800, 6500), 0.012, 0.045), 0.10, 0.002), (snap(1.5, 0.02), 0.13, 0.004), (metal('sci-fi-sounds/impactMetal_001', 1.5, tau=0.025), 0.12, 0.045), (thump(155, 75, 0.06), 0.65, 0)), 3, 0.42, 1.8, 0.82)
# Viper Carbine: light, high and quick.
gun('viper', lambda i, r: mix((eq(shot('hard', i, 1.22 * r), 1300, 5), 1, 0), (hp(shot('snap', i, 1.1 * r), 900), 0.6, 0), (metal(IM + 'impactMetal_light_002', 1.3, tau=0.012), 0.12, 0.038), (thump(230, 110, 0.025), 0.35, 0)), 4, 0.2, 3.6, 0.62)
# Ironclad BR: slow, deep, knocking.
gun('ironclad', lambda i, r: mix((eq(shot('hard', i, 0.93 * r), 480, 5), 1, 0), (metal(IM + 'impactWood_heavy_000', 1.6, tau=0.04), 0.35, 0.002), (metal(IM + 'impactMetal_heavy_000', 0.95, tau=0.03), 0.3, 0.05), (thump(165, 72, 0.05), 0.6, 0)), 4, 0.27, 3.4, 0.74)
# Grinder LMG: a hoarse bark with the belt rattling through it.
gun('grinder', lambda i, r: mix((lp(shot('big', i, 1.12 * r), 5500), 0.9, 0), (shot('hard', i + 2, 1.05 * r), 0.6, 0.003), (norm(decay(hp(cut(read(OG + 'chain-%d' % (2 + i % 3)), 0.09, 0.25), 2500), 0.03, 0.04)), 0.16, 0.02), (metal(IM + 'impactTin_medium_000', 0.8, tau=0.03), 0.25, 0.034), (thump(150, 80, 0.04), 0.6, 0)), 4, 0.24, 3.2, 0.7)
# Service 9: a flat pop and the slide.
gun('service', lambda i, r: mix((hp(shot('sharp', i, 1.2 * r), 160), 1, 0), (metal(OG + 'reload-3', 1.1, 0.02, 0.09, 0.012), 0.10, 0.03), (metal(IM + 'impactMetal_light_000', 1.5, tau=0.012), 0.14, 0.062), (thump(260, 130, 0.02), 0.3, 0)), 3, 0.24, 2.8, 0.6)
# Bulldog .44: a revolver's fat boom, no moving slide, a burst of gas from the cylinder.
gun('bulldog', lambda i, r: mix((shot('big', i + 2, 1.12 * r), 1, 0), (shot('snap', i, 0.8 * r), 0.55, 0), (decay(noise(0.2, 2500, 8000), 0.006, 0.02), 0.22, 0.001), (hp(boom(1.5, 0.1), 120), 0.4, 0.008), (thump(185, 72, 0.08), 0.6, 0)), 3, 0.48, 2.7, 0.88, low=105)
# Wasp MP: tiny, tight and buzzing.
gun('wasp', lambda i, r: mix((hp(shot('sharp', i, 1.6 * r), 300), 1, 0), (snap(1.8, 0.015), 0.2, 0), (metal(OG + 'turret-2', 1.5, tau=0.02), 0.35, 0), (metal(IM + 'impactMetal_light_002', 1.9, tau=0.008), 0.14, 0.026)), 4, 0.13, 3.0, 0.48)
# Thumper RPG: the tube coughs, then the motor lights and tears away.
def rocket(i, r, tube, motor, away):
    m = norm(swell(read('sci-fi-sounds/thrusterFire_00%d' % motor)[int(1.0 * SR):int(2.4 * SR)], 0.05)); t = np.arange(len(m)) / SR
    h = norm(speed(cut(read(OG + 'whoosh-1'), 0.1, 1.6), away))
    return mix((boom(1.1 * tube * r, 0.09), 1, 0), (thump(210 * tube, 62 * tube, 0.09), 0.9, 0), (shot('hard', i, 0.8 * tube), 0.4, 0), (m * np.exp(-t / 0.4), 0.45, 0.05), (h * np.exp(-np.arange(len(h)) / SR / 0.42), 0.55, 0.04))
gun('thumper', lambda i, r: rocket(i, r, 1.0, 1, 0.9), 2, 1.15, 1.9, 0.92, 24000, 95)
# Hydra-3: a ringing steel tube, sharper and faster.
gun('hydra', lambda i, r: mix((rocket(i, r, 1.4, 0, 1.35), 1, 0), (metal(OG + 'clang-2', 1.15 + 0.06 * i, b=0.7, tau=0.13), 0.3, 0)), 3, 0.9, 1.9, 0.84, 24000, 130)

# ---------------------------------------------------------------- blasts, bullets, hits
fx('boom', [drive(hp(mix((boom(0.62 + 0.05 * i, 0.3), 0.9, 0), (one('sci-fi-sounds/explosionCrunch_00%d' % (2, 1, 3)[i], 0, 1.3, 0.8), 0.6, 0), (hp(one('cinematic-hits/cinematic-thunder-big', 0, 1.6, 1.0 + 0.1 * i), 150), 0.5, 0), (thump(130, 50, 0.3), 1, 0), (shot('big', i, 0.45), 1, 0), (decay(noise(1.3, 400, 3000), 0.05, 0.2), 0.2, 0.03), length=1.6), 115), 1.7) * np.exp(-np.maximum(0, np.arange(int(1.6 * SR)) / SR - 0.08) / 0.4) for i in range(3)], 1.0, 24000, b=0.5)
fx('crack', [snap(r, 0.05) for r in (1.0, 1.2)], 0.4, 32000)
fx('flesh', [mix((hp(one(IM + 'impactPunch_heavy_00%d' % i, 0, 0.3, 1.5), 120), 0.8, 0), (one(OG + 'squish-%d' % (3 + i % 3), 0, 0.25, 1.15), 0.5, 0.004), length=0.26) for i in range(3)], 0.5)
fx('skull', [mix((metal(OG + 'twig_snap-1', 0.8, b=0.3, tau=0.05), 0.6, 0), (hp(one(IM + 'impactPunch_heavy_00%d' % i, 0, 0.3, 1.9), 200), 0.9, 0), (one(OG + 'squish-%d' % (4 + i % 2), 0, 0.28, 1.3), 0.7, 0.012), length=0.3) for i in range(2)], 0.62)

# ---------------------------------------------------------------- handling: magazines, bolts, belts, brass
ME = 'mechanical/'
fx('magout', [mix((one(ME + 'mechanical-latch-heavy', 0, 0.2, 1.2), 0.8, 0), (hp(one(ME + 'mechanical-slider-heavy', 0.42, 0.68, 1.2), 300), 0.5, 0.05), length=0.3)], 0.5)
fx('magin', [mix((hp(one(ME + 'mechanical-slider-heavy', 0.45, 0.62, 1.1), 300), 0.35, 0), (one(IM + 'impactMetal_medium_000', 0, 0.2, 0.9), 0.8, 0.10), (one(IM + 'impactPlate_heavy_000', 0, 0.2, 1.3), 0.6, 0.10), length=0.32)], 0.62)
fx('rack', [one(OG + 'reload-4', 0, 0.4)], 0.6, 32000)
fx('boltup', [metal(OG + 'lever-1', 1.0, b=0.2, tau=0.05)], 0.5); fx('boltback', [mix((hp(one(ME + 'mechanical-slider-heavy', 0.5, 0.68, 1.35), 300), 0.7, 0), (metal(IM + 'impactMetal_light_000', 0.8, tau=0.04), 0.6, 0.08), length=0.2)], 0.5)
fx('boltfwd', [mix((hp(one(ME + 'mechanical-slider-heavy', 0.5, 0.66, 1.5), 300), 0.6, 0), (metal(IM + 'impactMetal_medium_001', 0.95, tau=0.04), 0.9, 0.07), length=0.2)], 0.55); fx('boltdown', [metal(OG + 'lever-2', 0.9, b=0.2, tau=0.06)], 0.55)
fx('slide', [one(OG + 'reload-3', 0.02, 0.16)], 0.5, 32000)
fx('round', [metal('rpg-audio/metalClick', 0.8, b=0.3, tau=0.05), metal('rpg-audio/metalClick', 0.92, b=0.3, tau=0.05)], 0.4)
fx('casing', [decay(onset(cut(read('freesound/casing-1'), 0.88, 1.5), 0.2), 0.1, 0.12), decay(onset(cut(read('freesound/casing-2'), 2.15, 2.8), 0.2), 0.1, 0.12), speed(decay(onset(cut(read('freesound/casing-1'), 0.88, 1.5), 0.2), 0.08, 0.1), 1.2)], 0.22, 48000)
fx('belt', [one(OG + 'chain-2', 0, 0.42, 0.9), one(OG + 'chain-4', 0, 0.38, 0.8)], 0.42); fx('cover', [mix((metal(IM + 'impactTin_medium_001', 0.75, b=0.2, tau=0.06), 0.9, 0), (metal(IM + 'impactMetal_heavy_002', 0.9, tau=0.05), 0.8, 0.004), length=0.25)], 0.6)
fx('cylinder', [mix((one(ME + 'mechanical-ratchet-light', 0, 0.35, 1.1), 0.8, 0), (one(ME + 'mechanical-latch-light', 0, 0.1), 0.6, 0), length=0.35)], 0.45)
fx('tube', [mix((hp(one(ME + 'mechanical-slider-heavy', 0.3, 0.68, 0.7), 200), 0.6, 0), (one(IM + 'impactPlate_heavy_000', 0, 0.4, 0.8), 0.9, 0.42), (metal(ME + 'mechanical-lock-heavy', 1.0, 0.25, 0.5, 0.08), 0.5, 0.5), length=0.8)], 0.66)
fx('latch', [one('rpg-audio/metalLatch', 0, 0.25)], 0.4); fx('dry', [metal(ME + 'mechanical-switch-heavy', 1.2, b=0.1, tau=0.03)], 0.5)
fx('last', [metal(IM + 'impactMetal_light_001', 1.7, tau=0.02)], 0.3)

# ---------------------------------------------------------------- the infected
Z = OG + 'zombie-%d'
def voice(x, k=1.6): return drive(eq(hp(x, 90), 900, 5, 0.8), k)   # rougher and in reach of a phone's speaker
fx('walker', [voice(one(Z % 2, 0.05, 1.4, 0.92)), voice(one(Z % 4, 0, 0.8, 0.82)), voice(one(Z % 5, 0, 0.65, 0.8))], 0.4, b=0.2)
fx('runner', [voice(one(Z % 3, 0, 0.8, 1.45), 2.4), voice(mix((one(Z % 5, 0, 0.65, 1.5), 1, 0), (one(Z % 3, 0, 0.8, 1.8), 0.6, 0.12)), 2.4)], 0.42, b=0.12)
fx('soldier', [norm(bp(voice(one(Z % 1, 0.2, 1.6, 0.95), 2.2), 350, 2300)), norm(bp(voice(one(Z % 4, 0, 0.8, 1.0), 2.2), 350, 2300))], 0.4, b=0.2)   # from inside a helmet
fx('bloater', [voice(mix((one('freesound/burp-%d' % (3, 1)[i], (0.5, 0)[i], 1.4, 0.75), 1, 0), (one(OG + 'bubbles-2', 0, 0.6, 0.6), 0.6, 0.15), (one(Z % 4, 0, 0.8, 0.62), 0.5, 0.05))) for i in range(2)], 0.45, b=0.2)
fx('brute', [voice(one(OG + 'roar-4', 0, 0.8, 0.78), 2.6), voice(mix((one(OG + 'roar-5', 0, 0.8, 0.8), 1, 0), (one(Z % 4, 0, 0.8, 0.6), 0.6, 0.05)), 2.6)], 0.55, b=0.2)
fx('boss', [drive(eq(mix((hp(one(OG + 'roar-1', 0, 2.2, 0.8), 160), 1, 0), (hp(one(OG + 'roar-3', 0, 2.2, 0.9), 160), 0.6, 0.05), (one(OG + 'roar-4', 0, 0.8, 0.55), 0.9, 0.1), (hp(one(Z % 2, 0, 1.4, 0.55), 200), 1.0, 0.2), length=2.5), 900, 10, 0.6), 3.2)], 0.85, b=0.7)
fx('pack', [drive(eq(mix(*[(one(Z % (1 + j % 5), 0, 1.2, 0.75 + 0.09 * j), 0.6, 0.07 * j) for j in range(9)], (one(OG + 'roar-4', 0, 0.8, 0.8), 0.9, 0.1), (one(OG + 'roar-5', 0, 0.8, 1.0), 0.8, 0.35), length=1.9), 900, 6, 0.7), 2.4)], 0.8, b=0.6)
fx('die', [voice(decay(one(Z % 3, 0.05, 0.6, 1.1), 0.12, 0.14)), voice(decay(one(Z % 5, 0.05, 0.6, 0.95), 0.14, 0.12)), voice(decay(one(Z % 4, 0.1, 0.8, 1.05), 0.14, 0.14))], 0.34, b=0.1)
fx('dig', [mix((hp(one(OG + 'dig-1', 0, 0.6, 0.9), 100), 1, 0), (one(IM + 'impactMining_000', 0, 0.4, 1.4), 0.4, 0), length=0.5)], 0.4)
fx('laugh', [mix((hp(one(OG + 'laugh-1', 0, 1.7, 1.5), 200), 1, 0), (hp(one(OG + 'laugh-1', 0, 1.7, 1.75), 200), 0.5, 0.09), length=1.2)], 0.5, b=0.3)
fx('poof', [mix((decay(noise(0.3, 700, 5000), 0.01, 0.06), 0.8, 0), (one(OG + 'pop-2', 0, 0.2, 0.7), 0.8, 0), length=0.3)], 0.45)
fx('munch', [one(OG + 'eat-4', 0, 0.6, 0.8), one(OG + 'eat-2', 0, 0.6, 0.75)], 0.5)
fx('squish', [one(OG + 'squish-1', 0, 0.3, 0.8), one(OG + 'squish-3', 0, 0.3, 0.75)], 0.5)
fx('claws', [mix((one('rpg-audio/drawKnife1', 0, 0.3, 0.9), 1, 0), (one('rpg-audio/drawKnife2', 0, 0.35, 1.0), 0.8, 0.16), length=0.5)], 0.45)
fx('steps', [mix(*[(hp(one(IM + 'footstep_grass_00%d' % (j % 5), 0, 0.25, 0.9), 150), 0.7 + 0.3 * (j % 2), 0.085 * j) for j in range(7)], length=0.75)], 0.5)

# ---------------------------------------------------------------- the wall
def timber(i): return mix((eq(one(IM + 'impactPlank_medium_00%d' % i, 0, 0.4, 1.35), 700, 8), 1, 0), (one(OG + 'wood_chop-%d' % (2, 4, 5)[i], 0, 0.2, 0.8), 0.7, 0.004), length=0.3)
fx('timber', [timber(i) for i in range(3)], 0.42, b=0.1)
fx('split', [drive(mix((timber(0), 0.9, 0), (one('rpg-audio/creak3', 0, 0.3, 0.7), 0.5, 0.04), (one(OG + 'twig_snap-2', 0, 0.4, 0.55), 0.8, 0.1), (one(OG + 'wood_chop-4', 0, 0.2, 0.55), 1, 0.14), (one(OG + 'ground_slam-2', 0, 0.4, 0.9), 0.5, 0.14), length=0.9), 1.8)], 0.75, b=0.3)
fx('fall', [drive(mix(*[(speed(timber(j % 3), 0.55 + 0.07 * (j % 5)), 0.5 + 0.4 * (j % 2), 0.09 * j + 0.03 * (j % 3)) for j in range(13)], (one(OG + 'ground_slam-1', 0, 0.4, 0.6), 1, 0.15), (one(OG + 'car_crash-2', 0, 1.4, 0.7), 0.4, 0.2), (one(OG + 'ground_slam-4', 0, 0.4, 0.5), 1, 0.85), (boom(0.6, 0.4), 0.6, 0.9), length=2.3), 2.0)], 0.95, b=0.8)
fx('hammer', [one(OG + 'hammer-1', 0, 0.3), one(OG + 'hammer-2', 0, 0.25)], 0.6)

# ---------------------------------------------------------------- the match
fx('horn', [norm(eq(mix(*[(speed(cut(read('freesound/trumpet-1'), 0.75, 2.6), r), g, d) for r, g, d in ((0.42, 1, 0), (0.422, 0.8, 0.02), (0.63, 0.45, 0.03))], length=2.4), 500, 5, 0.7))], 0.6, 16000, a=0.06, b=0.9)   # the horde's war horn
fx('siren', [norm(speed(cut(read(OG + 'siren-1'), 0.35, 3.0), 1.0)[:int(2.2 * SR)])], 0.4, 16000, a=0.1, b=0.9)
fx('howl', [one('freesound/wolf_howl-2', 0, 4.2, 0.92)], 0.6, 16000, a=0.05, b=1.2)
fx('gong', [mix((one(OG + 'clang-2', 0, 2.0, 0.42), 1, 0), (one('cinematic-hits/cinematic-metal-big', 0, 2.0), 0.7, 0), length=2.6)], 0.7, 16000, b=1.2)
fx('bell', [mix((one(IM + 'impactBell_heavy_000', 0, 1.4, 1.5), 1, 0), (one(OG + 'bell-4', 0, 0.9, 0.9), 0.5, 0), length=0.9)], 0.45, b=0.4)
fx('plane', [norm(eq(drive(hp(cut(read(OG + 'airplane-1'), 8.6, 13.2), 60), 2.0), 420, 7, 0.7))], 0.5, 12000, a=0.8, b=1.5)
fx('land', [drive(mix((one(IM + 'impactWood_heavy_001', 0, 0.3, 1.1), 1, 0), (timber(1), 0.7, 0.01), (one(OG + 'ground_slam-3', 0, 0.3, 0.8), 0.8, 0), length=0.5), 2.0)], 0.65, b=0.2)
fx('smash', [drive(mix((timber(2), 1, 0), (one(OG + 'wood_chop-4', 0, 0.2, 0.7), 0.9, 0.03), (one(OG + 'twig_snap-1', 0, 0.3, 0.6), 0.7, 0.06), (timber(0), 0.6, 0.11), length=0.6), 1.8)], 0.7, b=0.2)
fx('cash', [one('money/money-register', 0, 0.9)], 0.5, 32000); fx('coins', [one('rpg-audio/handleCoins', 0, 0.8), one('money/money-coins-pour', 0, 0.8)], 0.4)
fx('coin', [decay(onset(one('money/money-coin-drop', 0, 0.35, 1.3)), 0.03, 0.06)], 0.3)
fx('flare', [mix((boom(1.6, 0.06), 1, 0), (decay(swell(one(OG + 'whoosh-1', 0.1, 1.4, 1.3), 0.05), 0.1, 0.3), 0.5, 0.03), length=1.0)], 0.6, b=0.3)
fx('fizz', [norm(cut(read(OG + 'hiss-1'), 0.15, 0.65))], 0.2)
fx('mortar', [drive(mix(*[(eq(one(IM + 'impactSoft_heavy_000', 0, 0.4, 1.7 + 0.12 * j), 400, 8), 1, 0.24 * j) for j in range(3)], length=1.0), 2.2)], 0.6, b=0.2)
fx('wind', [one(OG + 'wind-2', 0.6, 3.8)], 0.55, 16000, a=0.5, b=1.3)
fx('heart', [hp(drive(mix((beat(230, 105, 0.045, 0.25), 1, 0), (beat(205, 92, 0.04, 0.25), 0.75, 0.17), length=0.45), 3.4), 150)], 0.6, 16000, b=0.1)
fx('drum', [drive(hp(mix((eq(one(OG + 'drum-%d' % j, 0, 0.7, 1.25), 300, 9), 1, 0), (one(IM + 'impactSoft_medium_00%d' % j, 0, 0.3, 1.8), 0.7, 0), (one(OG + 'drum-1', 0, 0.4, 0.8), 0.8, 0)), 170), 2.2) for j in (3, 4)], 0.6, 16000, b=0.2); fx('tom', [one(OG + 'drum-1', 0, 0.4), one(OG + 'drum-2', 0, 0.45)], 0.5, 16000, b=0.1)
fx('hit', [drive(eq(mix((hp(one('cinematic-hits/cinematic-drum-big', 0, 1.6), 150), 1, 0), (one(OG + 'drum-4', 0, 0.8, 0.8), 0.8, 0), (shot('hard', 1, 0.4), 0.2, 0), length=1.5), 300, 8, 0.8), 2.4)], 0.8, 16000, b=0.6)
fx('cheer', [cut(read(OG + 'crowd-1'), 2.6, 5.4)], 0.4, 16000, a=0.3, b=1.4)

# ---------------------------------------------------------------- the balance
# How loud each sound is in the game: its loudest fifth of a second, in dB, counting only what a phone's speaker can play.
# Guns come first; everything else makes room for them.
LOUD = dict(
    thunder=-11.5, longbow=-13.5, bulldog=-14, ranger=-15, vulture=-15, phantom=-16.5, hornet=-17, ironclad=-17, grinder=-17.5, viper=-19, service=-20, wasp=-22, thumper=-15, hydra=-16,
    boom=-13.5, crack=-27, flesh=-25, skull=-21, fall=-16, split=-19, smash=-19.5, timber=-26, land=-22, hammer=-24,
    boss=-18, pack=-21, brute=-23, bloater=-25, runner=-25, soldier=-25, walker=-26, die=-26, dig=-28, laugh=-23, poof=-24, munch=-27, squish=-26, claws=-26, steps=-25,
    horn=-20, siren=-23, howl=-22, gong=-22, bell=-24, hit=-21, drum=-25, tom=-27, heart=-25, cheer=-22, plane=-27, wind=-29, fizz=-36, flare=-21, mortar=-20,
    cash=-25, coins=-27, coin=-28, casing=-37, magout=-25, magin=-23, rack=-23, slide=-24, boltup=-26, boltback=-25, boltfwd=-24, boltdown=-25, round=-28, belt=-28, cover=-24, cylinder=-26, tube=-24, latch=-28, dry=-26, last=-29)
def loudness(x):
    y = np.pad(hp(hp(x, 260), 260) ** 2, (0, SR // 5)); return 10 * np.log10(np.convolve(y, np.ones(SR // 5) / (SR // 5), 'valid').max() + 1e-12)

# ---------------------------------------------------------------- packing: 4 bits a sample (IMA ADPCM)
STEP = [7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767]
MOVE = [-1, -1, -1, -1, 2, 4, 6, 8]
def encode(x, start):
    p, i, out, err = 0, start, [], 0.0
    for v in x:
        s = STEP[i]; d = v - p; c = 8 if d < 0 else 0; d = abs(d); q = s >> 3
        if d >= s: c |= 4; d -= s; q += s
        if d >= s >> 1: c |= 2; d -= s >> 1; q += s >> 1
        if d >= s >> 2: c |= 1; q += s >> 2
        p = max(-32768, min(32767, p - q if c & 8 else p + q)); i = max(0, min(88, i + MOVE[c & 7])); out.append(c); err += (v - p) ** 2
    return out, err
def main():
    index, data, secs = {}, bytearray(), 0
    for name, (variants, gain, hz) in SOUNDS.items():
        rows = []; gain = 10 ** ((LOUD[name] - np.mean([loudness(v) for v in variants])) / 20)
        if gain > 1.6: print('quiet:', name, f'{gain:.2f}')
        for n, x in enumerate(variants):
            y = S.resample_poly(x, hz // 1000, SR // 1000); y = norm(y, min(0.98, np.abs(y).max())); v = [int(round(a * 32767)) for a in y]
            head = min(range(0, 89, 4), key=lambda s: encode(v[:200], s)[1]); c, err = encode(v, head)
            if len(c) % 2: c.append(0)
            rows.append([len(data), len(c), head]); data += bytes(c[k] | c[k + 1] << 4 for k in range(0, len(c), 2)); secs += len(y) / hz
            if WAV:
                import scipy.io.wavfile as W; os.makedirs(WAV, exist_ok=True); W.write(f'{WAV}/{name}_{n}.wav', SR, (norm(x, 0.95) * 32767).astype(np.int16))
            snr = 10 * np.log10(sum(a * a for a in v) / (err + 1)); 
            if snr < 14: print('rough:', name, n, f'{snr:.0f} dB')
        index[name] = [hz, round(gain, 3), rows]
    head = json.dumps(index, separators=(',', ':')).encode(); head += b' ' * (-len(head) % 4)
    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'sounds.bin')
    open(out, 'wb').write(struct.pack('<I', len(head)) + head + data)
    print(f'{len(SOUNDS)} sounds, {secs:.0f} s, {os.path.getsize(out) // 1024} KB')
main()
