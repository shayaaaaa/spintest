# Resonance finder

A tone generator for finding resonances: in a room, a speaker cabinet, a car panel, a glass, a shelf that buzzes. Play any frequency from 1 Hz to 20 kHz, sweep through a range, and let the microphone show you where things ring.

Everything runs in the browser with Web Audio. Nothing is uploaded, and a service worker caches every file, so after the first visit it works offline.

## Use it on a phone, offline

1. Host this `resonance/` folder anywhere that serves HTTPS (GitHub Pages works). The microphone only works over HTTPS.
2. Open the page in **Safari**, tap **Share**, then **Add to Home Screen**. On Android or a computer, choose **Install app** in Chrome or Edge.
3. Open it once while online. The **Use it offline** section at the bottom of the app turns green ("Ready offline") once every file is saved. After that it runs with no connection, microphone included.

When you publish a new version, the app picks it up the next time it opens online and reloads into it, but never while a tone, sweep or listen is running. On iPhones that support it, the tone plays even with the ring/silent switch on silent.

## The three modes

**Tone**: set the frequency by dragging along the scale, typing it (`440`, `1.5k`, `A4`, `C#3`), the step buttons (÷2, −10, −1, −0.1, +0.1, +1, +10, ×2), or the fine-tune strip (half a cent per pixel). Reference tones and a room-mode calculator are below: enter the room's length, width and height and it lists the axial modes (`n × c / 2L`) up to 300 Hz.

**Sweep**: glides from one frequency to another. With **Measure with the microphone** on, it records the level the mic hears at each frequency and draws the response curve on the scale. Peaks that stand at least 3 dB above the surrounding third of an octave are listed, with Play and Save. Each new sweep keeps the previous one as a dashed line, so you can compare (for example with and without a damping pad). Without the microphone, press **Mark now** (or `M`) when you hear or feel something buzz.

**Listen**: shows a live spectrum from the microphone with peak hold. Tap or knock the object near the mic and read its strongest peak, then play it back. You can also open a recording (WAV, MP3, M4A and others the browser can decode) and get the same analysis.

Saved frequencies are kept on the device. Tap one to play it again, add a note, or copy the whole list.

## Keyboard

| Key | Action |
| --- | --- |
| Space | Play or stop (start or stop the sweep on the Sweep tab) |
| ← → | −1 / +1 Hz, with Shift ±10 Hz |
| , . | −0.1 / +0.1 Hz |
| ↑ ↓ | Up or down a semitone |
| M | Save the current frequency (or the sweep's current frequency, or the strongest peak) |

## How the measurement works

- Sweeps are exponential (even per octave) by default, or linear (even per Hz).
- While sweeping, each animation frame takes the newest microphone samples, applies a Hann window and an FFT, and finds the loudest bin in the band of frequencies the tone could have reached the mic at, allowing for up to 0.35 s of latency. The FFT length adapts to the sweep speed so the tone stays within about one bin during the window, which keeps fast high-frequency sweeps from reading low.
- Readings are binned at 1/48 octave and the loudest reading in each bin is kept.
- The curve includes your speaker's and microphone's own response, so a phone speaker puts out very little below a few hundred Hz. The peaks still point at resonances, and comparing two sweeps cancels most of the gear's effect.
- Echo cancellation, noise suppression and automatic gain are switched off where the browser allows it.

## Files

- `index.html`: layout and styles
- `app.js`: audio engine, sweep measurement, FFT and peak finding, drawing, controls
- `sw.js`: offline cache. Bump `CACHE` when you change any file so phones pick up the update.
- `manifest.webmanifest`, `icons/`: install metadata

Fonts: Geist and Geist Mono (SIL Open Font License, see `fonts/OFL.txt`).
