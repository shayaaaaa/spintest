import { moveUnitTo } from './MovementSystem.js';
import { distanceToBuilding, spotBeside } from '../world/footprint.js';
import { canHarvest, carryPerLoad, harvestSlotPoint, openTreeSide, queueLinePoint, queueLanePoint, queueLineCoords, queueLineWithRoom, resetQueuePlaces, QUEUE_LANE_TOLERANCE } from '../entities/ResourceNode.js';

// Halfway to the next row: above this a place belongs to a folded-back row.
const QUEUE_OUTER_ROW_LATERAL = 0.45;

// A worker held up this close to its place in line just waits where it is; the
// next time the line moves it is sent on again anyway.
const QUEUE_SETTLE = 1.0;

// Two workers cutting neighbouring trees need this much room between them.
const ELBOW_ROOM = 0.62;
// How far from the tree it was sent to a worker will go for a free one before
// it settles for waiting its turn.
const NEXT_TREE_RANGE = 12;

// When somebody is standing where a worker needs to be, a soldier parked at the
// mine say, it makes do with this near instead of waiting for them to leave:
// the place is reserved for it, so meanwhile nobody else could dig either.
const WORK_AROUND = 1.5;

const HARVEST_SECONDS_PER_LOAD = 4;
const DEPOSIT_SECONDS = 0.35;
// Cargo is handed in on reaching any wall of the Townhall, not at one door.
const DEPOSIT_REACH = 0.45;

export function issueGatherOrder(ctx, unit, node) {
  if (!unit.canGather) return;
  leaveGatherNode(ctx, unit); // drop any previous reservation/queue spot before taking a new one
  unit.order = { type: 'gather', nodeId: node.id };
  unit.gatherTimer = 0;
  routeToNode(ctx, unit, node);
}

// Decides where a unit heading for `node` should actually walk to and sends
// it straight there — used both for the initial order and for every repeat
// trip after a deposit. Deliberately never routes through the node's own
// center point: if multiple workers are sent to the same node, sending them
// all toward that one shared coordinate first (even briefly) recreates the
// same "several units converging on one exact spot" instability that made
// single-unit movement oscillate a few rounds ago — just with a crowd. Each
// unit's own harvest-slot or queue-ring point (both already distinct per
// unit) is resolved immediately and used as the one and only movement
// target, so no two units traveling to the same node are ever headed to the
// same place at the same time.
function routeToNode(ctx, unit, node) {
  if (unit.cargoAmount > 0 && unit.cargoType !== node.resourceType) {
    // Switching resource types with cargo held: deposit first, then resume
    // toward this node from updateGathering's deposit-complete branch.
    return goToDropoff(ctx, unit);
  }
  if (node.amount <= 0) return sendToAnotherNode(ctx, unit, node.resourceType, node.id);
  if (node.resourceType === 'lumber' && !(canHarvest(node) && standingRoom(ctx, unit, node))) {
    // Taken, or deep in the forest: the woods are full of other trees.
    const near = nearestFreeTree(ctx, unit, node);
    if (near) {
      unit.order = { type: 'gather', nodeId: near.id };
      return grantHarvestSlot(ctx, unit, near);
    }
    if (!openTreeSide(node, ctx.map.grid, unit.x, unit.y)) return sendToAnotherNode(ctx, unit, 'lumber', node.id);
  }
  if (canHarvest(node)) {
    grantHarvestSlot(ctx, unit, node);
  } else {
    enqueue(ctx, unit, node);
  }
}

// Somewhere to stand and cut `node` that no other worker has claimed.
function standingRoom(ctx, unit, node) {
  return openTreeSide(node, ctx.map.grid, unit.x, unit.y, (p) => {
    for (const other of ctx.store.unitsOf(unit.ownerId)) {
      const spot = other !== unit && other.gatherSpot;
      if (spot && Math.abs(spot.x - p.x) < ELBOW_ROOM && Math.hypot(spot.x - p.x, spot.y - p.y) < ELBOW_ROOM) return true;
    }
    return false;
  });
}

function nearestFreeTree(ctx, unit, around) {
  const near = [];
  for (const n of ctx.store.resourceNodes) {
    if (n === around || n.resourceType !== 'lumber' || !canHarvest(n)) continue;
    const d = Math.hypot(n.x - around.x, n.y - around.y);
    if (d <= NEXT_TREE_RANGE) near.push({ n, cost: d + 0.35 * Math.hypot(n.x - unit.x, n.y - unit.y) });
  }
  near.sort((a, b) => a.cost - b.cost);
  return near.find(({ n }) => standingRoom(ctx, unit, n))?.n ?? null;
}

// Nearest node of the same resource that still has something left in it and
// can be got at.
function nearestAvailableNode(ctx, unit, resourceType, excludeId) {
  let best = null, bestDist = Infinity;
  for (const n of ctx.store.resourceNodes) {
    if (n.id === excludeId || n.resourceType !== resourceType || n.amount <= 0) continue;
    if (resourceType === 'lumber' && !openTreeSide(n, ctx.map.grid, unit.x, unit.y)) continue;
    const d = Math.hypot(n.x - unit.x, n.y - unit.y);
    if (d < bestDist) { bestDist = d; best = n; }
  }
  return best;
}

// The node `unit` was working is finished — worked out, or gone from the map
// entirely once a stripped tree finished falling. Move it to the nearest one of
// the same kind that does, so a worker whose tree is stripped carries on with
// the next tree instead of standing there — only going idle when there is
// genuinely nothing of that resource left anywhere.
function sendToAnotherNode(ctx, unit, resourceType, excludeId = null) {
  const replacement = nearestAvailableNode(ctx, unit, resourceType, excludeId);
  if (replacement) return issueGatherOrder(ctx, unit, replacement);
  unit.state = 'idle';
  unit.order = null;
  unit.gatherNodeId = null;
  unit.gatherSlot = undefined;
  unit.gatherSpot = null;
  unit.queueAheadId = null;
}

// Empties the wait line of a node that has run dry, sending everyone who was
// waiting on to their next node.
function releaseExhaustedQueue(ctx, node) {
  const waiting = node.waitQueue.splice(0, node.waitQueue.length);
  node.queueLineAngle = null;
  resetQueuePlaces(node);
  for (const id of waiting) {
    const u = ctx.store.get(id);
    if (!u || u.gatherNodeId !== node.id) continue;
    u.gatherNodeId = null;
    u.gatherSlot = undefined;
    u.gatherSpot = null;
    u.queueAheadId = null;
    sendToAnotherNode(ctx, u, node.resourceType, node.id);
  }
}

// Reserves a harvest-ring slot for `unit` and sends it straight there —
// this is what actually spreads workers around the node instead of
// stacking them on its center. The harvest timer only starts once the
// unit reaches its slot.
function grantHarvestSlot(ctx, unit, node) {
  const slot = freeSlotIndex(node);
  node.harvesterIds.add(unit.id);
  node.harvestSlots[slot] = unit.id;
  unit.gatherNodeId = node.id;
  unit.gatherSlot = slot;
  unit.queueAheadId = null; // heading for the node itself now, not queued behind anyone
  unit.cargoType = node.resourceType;
  const pt = (node.resourceType === 'lumber' && (standingRoom(ctx, unit, node) || openTreeSide(node, ctx.map.grid, unit.x, unit.y)))
    || harvestSlotPoint(node, slot);
  unit.gatherSpot = pt;
  moveUnitTo(ctx, unit, pt.x, pt.y, (ctx2, u) => {
    u.state = 'gathering';
    u.gatherTimer = HARVEST_SECONDS_PER_LOAD;
  }, WORK_AROUND);
}

function freeSlotIndex(node) {
  for (let i = 0; i < node.maxHarvesters; i++) if (!node.harvestSlots[i]) return i;
  return 0; // shouldn't happen — caller already checked canHarvest()
}

// Direction from the node continuing the line drawn from the unit's owner's
// Townhall through the node — i.e. straight out the far side of the node
// from home base. Falls back to pointing toward the unit itself if no
// Townhall can be found (e.g. it's been destroyed), so a line still forms.
function lineAngleAwayFromHome(ctx, unit, node) {
  let townhall = null;
  for (const b of ctx.store.buildingsOf(unit.ownerId)) {
    if (b.isTownHall && !b.underConstruction) { townhall = b; break; }
  }
  if (!townhall) return Math.atan2(unit.y - node.y, unit.x - node.x);
  return Math.atan2(node.y - townhall.y, node.x - townhall.x);
}

// No open slot: join the wait line — a single-file queue trailing away from
// the node, like a checkout line — and wait. Purely passive — updateGathering
// does nothing for a queued unit; it's woken up by promoteFromQueue whenever
// an active harvester's slot frees, and reflowQueueLine below re-walks it
// forward whenever the line ahead of it shortens.
function enqueue(ctx, unit, node) {
  unit.gatherNodeId = node.id;
  unit.gatherSlot = undefined;
  unit.state = 'gatherQueued';
  if (node.waitQueue.length === 0) {
    // This joiner establishes which way the line trails. Point it away from
    // the player's Townhall (continuing the townhall->node line past the
    // node) rather than back toward wherever this unit happened to approach
    // from — workers usually approach a resource FROM their Townhall, so
    // "toward the joiner" sends the line sprawling back across the same
    // ground units already walk to get here, cutting across the middle of
    // the base. Anchoring away from home keeps the line tucked beside the
    // node instead, and is deterministic rather than depending on which
    // unit happens to join first.
    //
    // That is a preference, not a promise: past a tree by the map edge there is
    // nowhere to stand, so the line swings round to the nearest direction that
    // actually has room for one.
    node.queueLineAngle = queueLineWithRoom(node, lineAngleAwayFromHome(ctx, unit, node), ctx.map.grid);
    resetQueuePlaces(node);
  }
  node.waitQueue.push(unit.id);
  walkToLineSpot(ctx, unit, node, node.waitQueue.length - 1);
}

// Sends `unit` to line position `index`, choosing between two ways of getting
// there.
//
// A worker already standing in the line just walks straight to its new spot:
// during a reflow everybody steps forward one place at once, in the same
// direction and keeping the same gap, so a convoy like that never crosses
// itself. A worker still on its way to the line is the problem case — coming
// from the Townhall it would otherwise walk the whole length of the queue and
// through every worker in it — so it is routed to a staging point out on the
// flank first and steps in sideways from there. See QUEUE_LANE_OFFSETS.
function walkToLineSpot(ctx, unit, node, index) {
  // Who this worker is queued behind, so it can hold its distance rather than
  // walking into them — see QUEUE_FOLLOW_GAP in MovementSystem.
  // Whoever this worker should hold its distance behind. For the front of the
  // line that is the worker just promoted out of it: that one is still standing
  // on the front place while it walks off to the node, and without this the new
  // front walks straight onto the spot it has not vacated yet — with a busy
  // mine promoting every few seconds, that handoff is where the queue spends
  // most of its time. The reference goes stale harmlessly, since the brake only
  // acts on someone actually ahead and within following distance.
  unit.queueAheadId = index > 0 ? node.waitQueue[index - 1] : (node.lastPromotedId ?? null);
  const spot = queueLinePoint(node, index, ctx.map.grid);
  const arriveInLine = (ctx2, u) => { u.state = 'gatherQueued'; };
  const here = queueLineCoords(node, unit.x, unit.y);
  const there = queueLineCoords(node, spot.x, spot.y);
  const targetAlong = there.along;
  // The line is one-way traffic: it only ever flows *inward*, because reflow
  // exclusively moves people closer to the node. So a worker whose place is
  // further out than where it currently stands — a returning worker rejoining
  // at the back, most often — would be travelling against that flow and meet
  // the whole queue head-on. Measured in the live game, that was every one of
  // the deepest remaining overlaps. Outward moves therefore always take the
  // flanking lane, and only inward moves use the line itself.
  const goingOutward = targetAlong > here.along + 0.15;
  const inLine = !goingOutward && Math.abs(here.lateral - there.lateral) <= QUEUE_LANE_TOLERANCE;
  if (inLine) {
    moveUnitTo(ctx, unit, spot.x, spot.y, arriveInLine, QUEUE_SETTLE);
    return;
  }
  // Which flank to stage on. For a place in the first row, whichever side the
  // worker is already nearest, so joining the lane never means crossing the
  // line to reach it. For a place in a folded-back row, always from beyond the
  // stack instead: a worker coming from the Townhall is level with the first
  // row, so going by the side it stands on would stage it on the far side of
  // the line from its own place and march it across every row in between —
  // measured as the cause of every overlap left once queues grow past one row.
  // Both rules are needed; using the row rule alone regresses single-row
  // queues, which the near-side rule already handles cleanly.
  const side = there.lateral > QUEUE_OUTER_ROW_LATERAL
    ? 1                                                     // folded-back row: come from beyond the stack
    : (Math.abs(here.lateral - there.lateral) > 0.3 ? Math.sign(here.lateral - there.lateral) : 1);
  const lane = queueLanePoint(node, index, side, ctx.map.grid);
  moveUnitTo(ctx, unit, lane.x, lane.y, (ctx2, u) => {
    moveUnitTo(ctx2, u, spot.x, spot.y, arriveInLine, QUEUE_SETTLE);
  }, QUEUE_SETTLE);
}

// Re-walks every unit still in the wait line to its current position —
// call after anything changes node.waitQueue's contents, so whoever's
// behind a gap that opened up (front promoted, or someone in the middle
// left) visibly steps forward to close it, the way a checkout line
// shuffles up when the person at the front is served.
function reflowQueueLine(ctx, node) {
  // Nobody should be shuffled forward in a line for a node with nothing left to
  // give. promoteFromQueue already releases the queue the moment a node runs
  // dry, but guarding here too means no future caller can leave a queue waiting
  // on an empty node — the failure this class of bug produces (workers standing
  // still forever) is invisible until someone notices they stopped working.
  if (node.amount <= 0) return releaseExhaustedQueue(ctx, node);
  if (node.waitQueue.length === 0) {
    node.queueLineAngle = null; // next queue that forms here picks a fresh direction
    resetQueuePlaces(node);
    return;
  }
  node.waitQueue.forEach((unitId, index) => {
    const u = ctx.store.get(unitId);
    if (!u) return;
    walkToLineSpot(ctx, u, node, index);
  });
}

// Hands a freed harvest slot to whoever's been waiting longest, skipping
// anyone who died or was reassigned elsewhere since they queued.
function promoteFromQueue(ctx, node) {
  // A node that has run dry can never promote anyone — canHarvest is false for
  // it — so its queue has to be let go here or every worker waiting on it waits
  // forever. This is what stranded whole groups of workers standing motionless
  // around a tree that had already been stripped: nothing else ever wakes a
  // queued unit, so they simply never got another order.
  if (node.amount <= 0) return releaseExhaustedQueue(ctx, node);

  while (node.waitQueue.length > 0 && canHarvest(node)) {
    const nextId = node.waitQueue.shift();
    const next = ctx.store.get(nextId);
    // A unit still listed in node.waitQueue is — by construction — still
    // validly reserved for this node: leaveGatherNode (called on every
    // reassignment and on death) is the only other thing that ever removes
    // an entry, so membership here already means "still wants this node".
    // Checking live `state` on top of that is wrong, not just redundant:
    // enqueue() briefly sets state to 'moving' for the short walk to its
    // line spot, so a unit mid-walk would get treated as stale and
    // skipped here — except it's already been shift()-ed off the queue,
    // so it would never be promoted at all, stuck forever once its walk
    // finishes and state flips back to 'gatherQueued'.
    if (!next || next.gatherNodeId !== node.id) continue; // stale entry (dead / reassigned)
    node.lastPromotedId = next.id; // the new front yields to it while it clears the spot
    grantHarvestSlot(ctx, next, node);
    reflowQueueLine(ctx, node); // everyone still waiting steps forward to close the gap
    return;
  }
  reflowQueueLine(ctx, node); // queue may have shrunk from skipped stale entries even with no promotion
}

// Removes a unit from whatever node it's currently reserved at (actively
// harvesting or waiting in the queue), if any — called whenever a unit is
// given a different order, so a stale reservation never sits around
// "holding a slot" for a unit that isn't coming back.
export function leaveGatherNode(ctx, unit) {
  const node = unit.gatherNodeId ? ctx.store.get(unit.gatherNodeId) : null;
  if (node) {
    if (node.harvesterIds.delete(unit.id)) {
      if (unit.gatherSlot !== undefined) node.harvestSlots[unit.gatherSlot] = null;
      promoteFromQueue(ctx, node); // this slot is free now — offer it to the next in line
    } else {
      const qi = node.waitQueue.indexOf(unit.id);
      if (qi !== -1) node.waitQueue.splice(qi, 1);
      reflowQueueLine(ctx, node); // whoever was behind this unit steps forward
    }
  }
  unit.order = null;
  unit.gatherNodeId = null;
  unit.gatherSlot = undefined;
  unit.gatherSpot = null;
  unit.queueAheadId = null;
}

// The node a worker is on, or means to go to once it has handed in its load.
export const assignedNode = (ctx, unit) => ctx.store.get(unit.gatherNodeId || (unit.order?.type === 'gather' ? unit.order.nodeId : null)) ?? null;

function goToDropoff(ctx, unit) {
  const dropoff = nearestDropoff(ctx, unit);
  if (!dropoff) { unit.state = 'idle'; return; }
  unit.dropoff = null;
  const spot = spotBeside(ctx, unit, dropoff, (other) => (other.dropoff && other.dropoff.trip === other.moveTarget ? other.moveTarget : null));
  moveUnitTo(ctx, unit, spot.x, spot.y, (ctx2, u) => beginDeposit(ctx2, u, dropoff), WORK_AROUND);
  // `trip` is this very walk: once the unit is sent anywhere else its
  // moveTarget is a different object, and passing the Townhall means nothing.
  unit.dropoff = { id: dropoff.id, trip: unit.moveTarget };
}

function reachedDropoff(ctx, unit) {
  if (!unit.dropoff || unit.state !== 'moving' || unit.moveTarget !== unit.dropoff.trip) return null;
  const hall = ctx.store.get(unit.dropoff.id);
  return hall && hall.hp > 0 && distanceToBuilding(unit.x, unit.y, hall) <= DEPOSIT_REACH ? hall : null;
}

function beginDeposit(ctx, unit, dropoff) {
  if (!(dropoff.hp > 0)) return goToDropoff(ctx, unit); // it came down while this one was on the way
  unit.state = 'depositing';
  unit.dropoff = null;
  unit.path = null;
  unit.moveTarget = null;
  unit.onArrive = null;
  unit.depositTimer = DEPOSIT_SECONDS;
  unit.depositBuildingId = dropoff.id;
}

function nearestDropoff(ctx, unit) {
  // Only the Townhall accepts deposits — any other qualifying building
  // being picked instead reads as "the worker isn't traveling anywhere"
  // whenever one happens to be built near a resource.
  let best = null, bestDist = Infinity;
  for (const b of ctx.store.buildingsOf(unit.ownerId)) {
    if (b.underConstruction || !b.isTownHall) continue;
    const d = Math.hypot(b.x - unit.x, b.y - unit.y);
    if (d < bestDist) { bestDist = d; best = b; }
  }
  return best;
}

export function updateGathering(ctx, dt) {
  for (const unit of ctx.store.all) {
    if (unit.kind !== 'unit') continue;

    const hall = reachedDropoff(ctx, unit);
    if (hall) beginDeposit(ctx, unit, hall);

    if (unit.state === 'gathering') {
      unit.gatherTimer -= dt;
      if (unit.gatherTimer <= 0) {
        const node = ctx.store.get(unit.gatherNodeId);
        // A full load is per-resource, not simply the worker's whole hold.
        const load = node ? carryPerLoad(node, unit) : unit.cargoCapacity;
        const want = load - unit.cargoAmount;
        const available = node ? node.amount : 0;
        const take = Math.min(want, available);
        unit.cargoAmount = Math.min(load, unit.cargoAmount + Math.max(take, 0));
        if (node) node.amount = Math.max(0, node.amount - take);

        const nodeExhausted = !node || node.amount <= 0;
        if (unit.cargoAmount >= load || nodeExhausted) {
          if (node) {
            node.harvesterIds.delete(unit.id);
            if (unit.gatherSlot !== undefined) node.harvestSlots[unit.gatherSlot] = null;
            unit.gatherSlot = undefined;
            unit.gatherSpot = null;
            promoteFromQueue(ctx, node);
          }
          goToDropoff(ctx, unit);
        } else {
          unit.gatherTimer = HARVEST_SECONDS_PER_LOAD; // keep harvesting same node
        }
      }
    } else if (unit.state === 'depositing') {
      unit.depositTimer -= dt;
      if (unit.depositTimer <= 0) {
        const player = ctx.players[unit.ownerId];
        if (player) player.resources[unit.cargoType] = (player.resources[unit.cargoType] || 0) + unit.cargoAmount;
        ctx.eventBus.emit('resourcesChanged', { ownerId: unit.ownerId });
        ctx.eventBus.emit('cargoDelivered', { unit, type: unit.cargoType, amount: unit.cargoAmount });
        unit.cargoAmount = 0;
        const node = assignedNode(ctx, unit);
        if (node && node.amount > 0) routeToNode(ctx, unit, node);
        // Whatever it was working is gone — carry on at the next one of the
        // same kind rather than stopping here holding an empty order.
        // The node may be gone from the store altogether by now — a felled tree
        // is removed once it has finished falling — so fall back to what this
        // worker was carrying to know what it was gathering.
        else sendToAnotherNode(ctx, unit, node ? node.resourceType : unit.cargoType, node ? node.id : null);
      }
    }
    // 'gatherQueued' units are passive — promoteFromQueue wakes them up.
  }
}
