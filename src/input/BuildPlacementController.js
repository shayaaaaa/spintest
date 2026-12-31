import { placeBuilding, nearestWorker } from '../systems/BuildSystem.js';
import { canAfford } from '../systems/ProductionSystem.js';

// Placing a building by touch: choosing one puts a see-through copy on the
// ground, which can be dragged about; tapping it (or the button) commits, and
// the worker sets off.
export function startPlacement(ctx, view, ownerId, buildingTypeId) {
  const race = ctx.racesById[ctx.players[ownerId].raceId];
  const def = race.buildings[buildingTypeId];
  if (!def) return;
  const footprint = def.footprint || { w: 2, h: 2 };
  const spot = findNearestOpenSpot(ctx, ownerId, footprint, view.camera.x, view.camera.y);
  view.buildGhost = {
    ownerId, typeId: buildingTypeId, def,
    footprint,
    x: spot.x, y: spot.y,
    valid: false,
  };
  refreshValidity(ctx, view.buildGhost);
}

// The ghost has to start somewhere — camera center is the natural default,
// but that's exactly where the player's town hall (or now, trees) tend to
// sit, so a blind default there is usually invalid on the very first frame.
// Search outward in rings for the nearest fully-walkable footprint instead.
function findNearestOpenSpot(ctx, ownerId, footprint, cx, cy) {
  const isOpen = (topLeftX, topLeftY) => {
    for (let y = topLeftY; y < topLeftY + footprint.h; y++) {
      for (let x = topLeftX; x < topLeftX + footprint.w; x++) {
        if (!ctx.map.grid.isWalkable(x, y)) return false;
      }
    }
    // Not across the path between the mine and the hall.
    const mx = topLeftX + footprint.w / 2, my = topLeftY + footprint.h / 2;
    for (const n of ctx.store.resourceNodes) if (n.resourceType !== 'lumber' && Math.hypot(n.x - mx, n.y - my) < 3.6) return false;
    for (const b of ctx.store.buildingsOf(ownerId)) if (Math.max(Math.abs(b.x - mx) - b.footprint.w / 2, Math.abs(b.y - my) - b.footprint.h / 2) < footprint.w / 2 + 1) return false;
    return true;
  };

  const originX = Math.round(cx - footprint.w / 2);
  const originY = Math.round(cy - footprint.h / 2);
  if (isOpen(originX, originY)) return { x: originX + footprint.w / 2, y: originY + footprint.h / 2 };

  for (let radius = 1; radius <= 15; radius++) {
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue; // ring only
        const tx = originX + dx, ty = originY + dy;
        if (isOpen(tx, ty)) return { x: tx + footprint.w / 2, y: ty + footprint.h / 2 };
      }
    }
  }
  return { x: cx, y: cy }; // fall back — validity check will just mark it invalid
}

export function cancelPlacement(view) {
  view.buildGhost = null;
}

export function refreshValidity(ctx, ghost) {
  const { w, h } = ghost.footprint;
  const topLeftX = Math.round(ghost.x - w / 2);
  const topLeftY = Math.round(ghost.y - h / 2);
  ghost.x = topLeftX + w / 2;
  ghost.y = topLeftY + h / 2;

  let ok = true;
  for (let y = topLeftY; y < topLeftY + h && ok; y++) {
    for (let x = topLeftX; x < topLeftX + w; x++) {
      if (!ctx.map.grid.isWalkable(x, y)) { ok = false; break; }
    }
  }
  const player = ctx.players[ghost.ownerId];
  if (!canAfford(player, ghost.def.cost)) ok = false;
  if (ghost.def.requiresTech && !player.researchedTech.has(ghost.def.requiresTech)) ok = false;
  ghost.valid = ok;
  return ok;
}

export function confirmPlacement(ctx, view) {
  const ghost = view.buildGhost;
  if (!ghost || !refreshValidity(ctx, ghost)) return { ok: false };
  const left = Math.round(ghost.x - ghost.footprint.w / 2), top = Math.round(ghost.y - ghost.footprint.h / 2);
  const chosen = view.selection.entities(ctx.store).filter((u) => u.canBuild && u.ownerId === ghost.ownerId);
  const worker = nearestWorker(ctx, ghost.ownerId, ghost, chosen) || nearestWorker(ctx, ghost.ownerId, ghost);
  const building = placeBuilding(ctx, ghost.ownerId, ghost.def, left, top, worker);
  view.buildGhost = null;
  return { ok: true, building };
}
