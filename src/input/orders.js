import { CLOSE_ENOUGH, moveUnitTo, stopUnit } from '../systems/MovementSystem.js';
import { issueGatherOrder, leaveGatherNode } from '../systems/GatheringSystem.js';
import { orderWork } from '../systems/BuildSystem.js';
import { attackMoveTo, clearCombatOrders, setStance } from '../systems/CombatSystem.js';

// Everything the player can tell a group of units to do, whether by tapping
// the ground or through the command card.
const FORMATION_SPACING = 0.9;

// {dx, dy} offsets arranging `count` units in a compact block, so a group
// isn't sent to one identical point to fight over.
function formationOffsets(count) {
  if (count <= 1) return [{ dx: 0, dy: 0 }];
  const cols = Math.ceil(Math.sqrt(count)), rows = Math.ceil(count / cols);
  return Array.from({ length: count }, (_, i) => ({
    dx: (i % cols - (cols - 1) / 2) * FORMATION_SPACING,
    dy: (Math.floor(i / cols) - (rows - 1) / 2) * FORMATION_SPACING,
  }));
}

// A new order replaces whatever the unit was doing, including its place at a
// mine: left behind, that would block a spot nobody ever comes back to claim.
function release(ctx, unit) {
  leaveGatherNode(ctx, unit);
  clearCombatOrders(unit);
  if (unit.stance === 'holdPosition') setStance(unit, 'aggressive');
}

// Off to (x, y), or as near as the crowd there allows.
const walk = (ctx, unit, x, y) => moveUnitTo(ctx, unit, x, y, null, CLOSE_ENOUGH);

export function orderMove(ctx, units, x, y) {
  const spread = formationOffsets(units.length);
  units.forEach((u, i) => { release(ctx, u); walk(ctx, u, x + spread[i].dx, y + spread[i].dy); });
}

export function orderAttackMove(ctx, units, x, y) {
  const spread = formationOffsets(units.length);
  units.forEach((u, i) => {
    release(ctx, u);
    (u.dmgMax > 0 ? attackMoveTo : walk)(ctx, u, x + spread[i].dx, y + spread[i].dy);
  });
}

export function orderAttack(ctx, units, target) {
  for (const u of units) {
    release(ctx, u);
    if (u.dmgMax <= 0) { walk(ctx, u, target.x, target.y); continue; }
    stopUnit(u);
    u.targetId = target.id;
    u.targetOrdered = true;
    u.state = 'attacking';
  }
}

export function orderGather(ctx, units, node) {
  for (const u of units) {
    release(ctx, u);
    if (u.canGather) issueGatherOrder(ctx, u, node);
    else walk(ctx, u, node.x, node.y);
  }
}

// Workers finish or mend it; soldiers walk over.
export function orderRepair(ctx, units, building) {
  for (const u of units) {
    if (u.canBuild) { orderWork(ctx, u, building); continue; }
    release(ctx, u);
    walk(ctx, u, building.x, building.y);
  }
}

export function orderStop(ctx, units) {
  for (const u of units) { release(ctx, u); stopUnit(u); }
}

export function orderHold(ctx, units) {
  orderStop(ctx, units);
  for (const u of units) if (u.dmgMax > 0) setStance(u, 'holdPosition');
}

export function setRally(building, x, y, node = null) {
  building.rallyPoint = { x, y, nodeId: node?.id ?? null };
}
