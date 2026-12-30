// A single colour cast and vignette over the whole battlefield.
//
// Painted scenes for this genre are never neutral: each one is pushed hard
// toward one temperature — warm amber for an orcish waste, cold blue for a
// night forest — and that unified light is a large part of why they read as a
// place rather than as assets arranged on a field. The terrain, sprites and
// props here are each lit individually but share no common light, which leaves
// the scene looking assembled. One warm pass over everything ties it together,
// and darkening the edges keeps the eye on the middle of the screen where the
// play is.
//
// Drawn over the world but under the fog, so unexplored ground stays genuinely
// black rather than being tinted amber.

const WARM = 'rgba(255, 196, 92, 0.11)';

export function drawAtmosphere(ctx2d, camera) {
  const w = camera.viewportWidth, h = camera.viewportHeight;

  const prev = ctx2d.globalCompositeOperation;
  // Overlay keeps the shadows dark while warming the midtones, where a plain
  // alpha wash would just fog the whole picture toward beige.
  ctx2d.globalCompositeOperation = 'overlay';
  ctx2d.fillStyle = WARM;
  ctx2d.fillRect(0, 0, w, h);
  ctx2d.globalCompositeOperation = prev;

  const g = ctx2d.createRadialGradient(w / 2, h * 0.46, Math.min(w, h) * 0.3,
                                       w / 2, h * 0.46, Math.max(w, h) * 0.78);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, 'rgba(8,6,12,0.46)');
  ctx2d.fillStyle = g;
  ctx2d.fillRect(0, 0, w, h);
}
