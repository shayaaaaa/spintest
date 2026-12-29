# Sounds

`sounds.bin` holds every recorded sound of the game (74 sounds, about 1.1 MB). `build.py` makes it.

All recordings are CC0 1.0 (public domain, no credit needed), taken from two npm packages:

- `game-sound-effects` 0.2.6: recordings by Kenney and by authors on OpenGameArt and Freesound
- `@fastmotion/sfx` 0.7.0: the sounds only (its `LICENSE-SOUNDS` is CC0)

Each gun is layered from real shots plus its own moving parts, with its own speed, tone and length. A few low sounds have harmonics added, because a phone's speaker plays next to nothing below 200 Hz.

## Change a sound

1. Unpack both packages into one folder, as `game-sound-effects/` and `sfx/`
2. Edit `build.py`. `LOUD` near the end sets how loud each sound is; the recipes above it say what each one is made of
3. `python3 -I build.py <that folder> [folder for wav copies to listen to]` (needs numpy, scipy and ffmpeg)
4. Bump `CACHE` in `../sw.js`

## The file

A 4-byte length (little endian), then that much JSON, padded to 4 bytes: `{name: [rate, gain, [[offset, samples, start step], ...]]}`, one entry for each take. Then the data: IMA ADPCM, 4 bits a sample, low half first. `unpackSound` in `js/audio.js` reads it.
