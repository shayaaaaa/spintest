# Deadeye Outpost

A zombie sniper defense game for iPhone (and any modern browser). You hold a watchtower behind a wooden wall and pick off the infected through a scope before they tear the wall down.

Everything runs locally: 3D models are generated in code, sounds come from one small file, and a service worker caches every file so the game works with no connection after the first load.

## Play it on iPhone, offline

1. Host this `sniper/` folder anywhere that serves HTTPS (GitHub Pages works).
2. Open the page in **Safari**, tap **Share**, then **Add to Home Screen**.
3. Launch it once from the home screen while online. After that it runs offline, full screen.

Progress (cash, DNA, weapons, upgrades, stars) is saved on the device as you play: earnings are written every second and whenever the app goes to the background, and a mission's result is saved the moment it is decided. A backup copy of the save is kept too.

## Controls

| Action | Touch | Keyboard / mouse |
| --- | --- | --- |
| Aim | Drag anywhere (or drag from the fire button) | Mouse drag, WASD / arrows |
| Fire | Red button (hold for automatics and semi-autos) | Space or F |
| Scope / aim down sights | Crosshair button | E, Q, Shift or right-click |
| Zoom (snipers) | Slider on the left while scoped | Mouse wheel |
| Reload | Circular arrow | R |
| Switch weapon | Weapon bar under the item buttons | 1 / 2 / 3 / 4 |
| Focus / Mortar / Repair | Item buttons, top right | Z / X / C |
| Horde: pick zombie / abilities | Cards along the bottom / buttons bottom right | 1 to 6 / Z X C |
| PvP: shop | Cart button, top right | B |
| Horde: zombies per tap | ×1 / ×5 / ×20 button, bottom left | G |

## What's in it

- 24 campaign missions across three maps (farmland at noon, a town at dusk, a harbor at night): defend, rescue and boss missions, rated with up to three stars.
- Survival mode with endless waves and a boss every 10th wave. **Send next wave** (button under the objective, or N) starts the next wave right away, on top of whatever is left, and adds **$12 to a pot for every infected on the field at that moment** (ones still to spawn don't count). Once fewer than 5 are left in total, sending adds nothing. Waves sent early come out side by side, every wave is fully out within about 2.5 minutes, and nothing limits how many infected are on the field. Clear the field to bank the whole pot on top of the normal clear bonuses; if the wall falls first, the pot is lost. Your best counts only cleared waves.
- Four weapon classes, and you carry one of each into every mission:
  - **Snipers** (6): long range, scope zoom, headshots; magnum rounds pierce several targets.
  - **Automatics** (3): hold to fire, red-dot sight, damage falls off past 35 to 50 m, spread grows during long bursts (the crosshair shows it).
  - **Pistols** (3): always carried, swap in a quarter of a second, never run out.
  - **Rockets** (2): unlimited rockets with a long reload and a splash blast. A rocket that lands next to your own wall damages it.
- Reloads keep running in the background after you switch weapons, so you can fire a rocket and go back to sniping while it reloads.
- Every weapon has 1,500 damage levels and 1,200 levels each of magazine, reload & fire rate and a class-specific fourth upgrade (stability or control; a launcher's blast radius has 200 levels and stops at 30 m). The wall has 1,500 reinforcement levels. Reloads get faster down to 1 second; from there the same levels raise the fire rate instead, up to 10×, and bolt-actions and launchers can be held to fire once they pass 4 shots a second. Prices climb gradually, so the top levels are a long-term goal: a fully upgraded Phantom X costs about $300M. ×10 and ×100 buttons buy many levels at once. Your own rockets never hurt your wall more than a level 150 one would. Older saves are converted so no upgrade loses strength.
- Five infected types: walkers, runners, brutes, helmeted soldiers (aim for the face) and bloaters that explode.
- **Horde mode** (opens after the 8 Hollow Creek campaign missions): play as the infected against an outpost held by AI defenders.
  - Spend **brains** (earned every second) to send zombies: drag a card onto the green zone, or pick a card and tap the field. Drag to pan, pinch or use +/- to zoom. The ×1 / ×5 / ×20 button sets how many each tap sends, and up to 300 can be on the field.
  - Defenders only shoot what they can see, so tall cover hides your horde. The sniper shows a red laser before it fires and its status turns green while it reloads; the rocket launcher marks its target with a red ring; the machine gunner covers the last stretch before the wall.
  - Abilities: Fog (defenders aim slower and miss more), Roar (the horde runs faster), Burrow (your next zombies dig up at the wall).
  - Earn **DNA** from sieges and spend it in the **Lab** to unlock zombie types and abilities, mutate zombies up to 1,500 levels (health, wall damage, and speed up to +50%), upgrade abilities up to 1,200 levels and raise brain income over 1,500 levels, with ×10 and ×100 buttons. DNA is separate from the campaign's cash.
  - 12 sieges across the three maps, plus an endless siege where each rebuilt outpost is stronger. After the 5th outpost, walls grow another 10% each time and the defenders' guns gain 20 upgrade levels, so there is always an outpost that needs a stronger Lab. In the endless siege, **Rush** (button under the round, or N) skips 30 seconds of the current outpost's clock and pays those 30 seconds of brain income at once, plus 10% (at 10 brains/s: 330 brains); it stacks while more than 30 seconds remain.
- **PvP** (play a friend in the same place): one player is the sniper, the other sends the horde. There is no timer: the horde keeps getting tougher until the wall falls, and the score is how long it held. A match takes about 5 to 8 minutes; then swap sides and see who holds longer.
  - The two phones connect directly, with no server and no internet: they only share a Wi-Fi network, or one phone joins the other's hotspot. One player creates a game and shows a QR code, the friend scans it and shows one back. (A web page cannot wait for incoming calls, which is why the phones swap codes first.)
  - Both start from zero, whatever they own in the other modes, and nothing from PvP changes the saved game except two best times. The cart button opens the shop without stopping the match: the **Armory** for the sniper (dollars from kills), the **Hive** for the horde (brains over time and from wall damage).
  - Seven supply crates open the match, one every two seconds, all on the ground within 20 seconds, and five more come at the one-minute mark; after those, one comes about once a minute. A bouncing arrow hangs over each crate, and the sniper's radar shows them as gold squares. The sniper shoots them open for dollars, or a zombie reaches them for brains. Every third minute a blood moon doubles both sides' earnings for 30 seconds. The horde can send fog and fakes (they fall at one hit and never hurt the wall); the sniper's flare clears the fog and marks the fakes white.
  - The sniper's phone runs the fight, so aiming never waits for the connection. Both phones need the same version of the game.
- Headshot dismemberment, slow-motion bullet kill cam on the final and boss kills, radar, wall damage, and field items.

## Files

- `index.html`: layout, styles and HUD
- `js/game.js`: gameplay, enemies, survivors, shooting and kill cam
- `js/crowd.js`: the Survival crowd as plain lists of numbers; walking and spacing run straight over them. Above 5,000 bodies the oldest are cleared early
  Above 20,000 living, infected buried deep in a heap share one row (a squad) that counts for all of them, so millions fit; below that nothing changes
- `js/press.js`: the crowd's neighbour check, compiled from `wasm/press.c` with `sh wasm/build.sh`. Where WebAssembly is not allowed, `crowd.js` does the same in plain code
- `js/herd.js`: draws the whole Survival crowd together: only what is in the picture, with simpler shapes for infected that are a few dozen dots tall
- `js/rays.js`: lets bullets check the scenery quickly
- `js/horde.js`: Horde mode (AI defenders, sending zombies, abilities, sieges)
- `js/duel.js`: PvP rules, prices and balance, and what the two phones tell each other. Raise `PVP_VERSION` when the messages or the rules change
- `js/duel-ui.js`: PvP lobby, shop, HUD and result
- `js/bot.js`: the practice bot for PvP, as the sniper or with the zombies. It plays by the players' rules, through the same orders and guns
- `js/bot-brain.js`: how the bot learns: every action is scored by what came of it and kept on the phone (`deadeye-outpost-bot-v1`). It learns from its matches against the player, from matches against itself, and from watching what the player does; the last two count for less
- `js/gym.js`: where the bot plays against itself, on a second copy of the game without screen or sound, a few milliseconds at a time while the result is on screen
- `js/ledger.js`: the bot's ledger: matches, charts, what it believes, and a plain-text report to copy
- `js/net.js`: the direct link between two phones (WebRTC), set up with QR codes
- `js/lib/qr.js`: draws and reads QR codes (see `js/lib/README.md`)
- `js/icons.js`: small pictures shared by the menus
- `js/world.js`: procedural maps
- `js/models.js`: characters, weapons and the rocket
- `js/fx.js`: blood, dust, explosions and debris
- `js/ui.js`: menus, armory, HUD, scope and radar
- `js/audio.js`: plays the recordings, gives each gun its shot, reload and echo, and synthesizes the rest (and everything, if the recordings are missing)
- `js/duel-sound.js`: the sound of a PvP match: voices from the left and right, drums that rise with the danger, a cue for each move
- `sounds/`: the recordings in one file, and the script that builds it (see `sounds/README.md`)
- `js/data.js`: weapons, enemies, missions, and Horde sieges, zombie costs and Lab prices (tweak balance here)
- `sw.js`: offline cache. Bump `CACHE` when you change any file so phones pick up the update.

Fonts: Saira Condensed and Saira Stencil One (SIL Open Font License, see `fonts/OFL.txt`). 3D: three.js r160 (MIT). Recordings: CC0.
