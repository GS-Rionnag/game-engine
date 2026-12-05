import type { BlueprintPlace, DesignerOutput, TilePos } from "@ce/contracts";

type Side = DesignerOutput["rooms"][number]["exits"][number]["side"];

const FLOOR = 0;
const WALL = 1;
const DOOR = 2;

const OPPOSITE: Record<Side, Side> = { north: "south", south: "north", east: "west", west: "east" };
const STEPS: readonly TilePos[] = [
  { x: 0, y: -1 },
  { x: 0, y: 1 },
  { x: -1, y: 0 },
  { x: 1, y: 0 },
];
/** Where the floor tile in front of a door lies, relative to the door. */
const INWARD: Record<Side, { dx: number; dy: number }> = {
  north: { dx: 0, dy: 1 },
  south: { dx: 0, dy: -1 },
  west: { dx: 1, dy: 0 },
  east: { dx: -1, dy: 0 },
};

export interface RoomLayout {
  places: BlueprintPlace[];
  /** Human-readable notes on everything the layout had to fix up. */
  adjustments: string[];
  /** Final tile of each `design.cast[i]` and `design.objects[i]`, index-aligned with the design. */
  positions: { cast: TilePos[]; objects: TilePos[] };
}

const key = (p: TilePos) => `${p.x},${p.y}`;

/** Door tile on `side`, centred, shifted along the wall (never into a corner) if already taken. */
function doorTile(
  side: Side,
  width: number,
  height: number,
  taken: ReadonlySet<string>,
): TilePos | undefined {
  const horizontal = side === "north" || side === "south";
  const length = horizontal ? width : height;
  const centre = Math.floor(length / 2);
  for (let offset = 0; offset < length; offset++) {
    for (const along of offset === 0 ? [centre] : [centre - offset, centre + offset]) {
      if (along < 1 || along > length - 2) continue;
      const at: TilePos = horizontal
        ? { x: along, y: side === "north" ? 0 : height - 1 }
        : { x: side === "west" ? 0 : width - 1, y: along };
      if (!taken.has(key(at))) return at;
    }
  }
  return undefined;
}

const isFloor = (width: number, height: number, p: TilePos) =>
  p.x >= 1 && p.y >= 1 && p.x <= width - 2 && p.y <= height - 2;

/** Nearest tile (breadth-first over the floor, from `start`) for which `free` holds. */
function nearestFree(
  width: number,
  height: number,
  start: TilePos,
  free: (p: TilePos) => boolean,
): TilePos | undefined {
  const seen = new Set([key(start)]);
  const queue: TilePos[] = [start];
  for (let i = 0; i < queue.length; i++) {
    const at = queue[i] as TilePos;
    if (free(at)) return at;
    for (const s of STEPS) {
      const next = { x: at.x + s.x, y: at.y + s.y };
      if (!isFloor(width, height, next) || seen.has(key(next))) continue;
      seen.add(key(next));
      queue.push(next);
    }
  }
  return undefined;
}

/**
 * Turns the Designer's abstract rooms into tile grids and settles where everything stands.
 *
 * Walls run round each border, floor fills the inside, and each exit becomes a walk-through door
 * tile centred on its wall. A door the Designer forgot to put on the far side is added (the
 * player must be able to come back). Positions are clamped onto the floor and de-duplicated by
 * moving the later entity to the nearest free floor tile; characters also keep clear of the tile
 * just inside a door, since a character there would seal the exit. Every fix is in `adjustments`.
 */
export function layoutRooms(design: DesignerOutput): RoomLayout {
  const adjustments: string[] = [];
  const rooms = new Map(design.rooms.map((r) => [r.placeId, r]));

  // 1. Resolve exits: drop dangling ones, then make every door reciprocal.
  const exits = new Map<string, { to: string; side: Side }[]>();
  for (const room of design.rooms) {
    const list: { to: string; side: Side }[] = [];
    for (const e of room.exits) {
      if (!rooms.has(e.toPlaceId) || e.toPlaceId === room.placeId) {
        adjustments.push(`${room.placeId}: dropped exit to unknown or own room ${e.toPlaceId}`);
      } else if (list.some((x) => x.to === e.toPlaceId)) {
        adjustments.push(`${room.placeId}: dropped duplicate exit to ${e.toPlaceId}`);
      } else {
        list.push({ to: e.toPlaceId, side: e.side });
      }
    }
    exits.set(room.placeId, list);
  }
  for (const room of design.rooms) {
    for (const e of [...(exits.get(room.placeId) ?? [])]) {
      const back = exits.get(e.to);
      if (back && !back.some((x) => x.to === room.placeId)) {
        back.push({ to: room.placeId, side: OPPOSITE[e.side] });
        adjustments.push(
          `${e.to}: added missing exit back to ${room.placeId} on the ${OPPOSITE[e.side]} wall`,
        );
      }
    }
  }

  // 2. Tiles, collision, doors.
  const doorFronts = new Map<string, Set<string>>();
  const places: BlueprintPlace[] = design.rooms.map((room) => {
    const { width, height } = room;
    const tiles: number[][] = Array.from({ length: height }, (_, y) =>
      Array.from({ length: width }, (_, x) =>
        x === 0 || y === 0 || x === width - 1 || y === height - 1 ? WALL : FLOOR,
      ),
    );
    const placeExits: BlueprintPlace["exits"] = [];
    const taken = new Set<string>();
    const fronts = new Set<string>();
    for (const e of exits.get(room.placeId) ?? []) {
      const at = doorTile(e.side, width, height, taken);
      if (!at) {
        adjustments.push(`${room.placeId}: no room on the ${e.side} wall for a door to ${e.to}`);
        continue;
      }
      taken.add(key(at));
      const row = tiles[at.y];
      if (row) row[at.x] = DOOR;
      const { dx, dy } = INWARD[e.side];
      fronts.add(key({ x: at.x + dx, y: at.y + dy }));
      placeExits.push({ to: e.to, at });
    }
    doorFronts.set(room.placeId, fronts);
    return {
      placeId: room.placeId,
      width,
      height,
      tiles,
      collision: tiles.map((row) => row.map((t) => t === WALL)),
      exits: placeExits,
      provenance: room.provenance,
    };
  });

  // 3. Positions. Player first (spawn safety), other cast next, then objects.
  const occupied = new Map<string, Set<string>>();
  const used = (placeId: string) => {
    const existing = occupied.get(placeId);
    if (existing) return existing;
    const set = new Set<string>();
    occupied.set(placeId, set);
    return set;
  };
  const cast: TilePos[] = design.cast.map((c) => ({ x: c.x, y: c.y }));
  const objects: TilePos[] = design.objects.map((o) => ({ x: o.x, y: o.y }));

  const settle = (
    what: string,
    placeId: string,
    want: TilePos,
    blockedByFront: boolean,
  ): TilePos => {
    const room = rooms.get(placeId);
    if (!room) {
      adjustments.push(`${what}: room ${placeId} is not in the design; position left as is`);
      return want;
    }
    const taken = used(placeId);
    const fronts = doorFronts.get(placeId) ?? new Set<string>();
    const clamped = {
      x: Math.min(Math.max(want.x, 1), room.width - 2),
      y: Math.min(Math.max(want.y, 1), room.height - 2),
    };
    const free = (p: TilePos) => !taken.has(key(p)) && !(blockedByFront && fronts.has(key(p)));
    const spot = nearestFree(room.width, room.height, clamped, free);
    if (!spot) {
      adjustments.push(`${what}: ${placeId} has no free floor tile left; stacked at the edge`);
      return clamped;
    }
    taken.add(key(spot));
    if (spot.x !== want.x || spot.y !== want.y) {
      const why = key(spot) === key(clamped) ? "clamped onto the floor" : "moved off a taken tile";
      adjustments.push(
        `${what} in ${placeId}: (${want.x},${want.y}) ${why} -> (${spot.x},${spot.y})`,
      );
    }
    return spot;
  };

  const order = design.cast
    .map((c, i) => ({ c, i }))
    .sort((a, b) => Number(b.c.role === "player") - Number(a.c.role === "player") || a.i - b.i);
  for (const { c, i } of order) {
    cast[i] = settle(c.characterId, c.placeId, cast[i] as TilePos, c.role !== "player");
  }
  design.objects.forEach((o, i) => {
    objects[i] = settle(o.objectId, o.placeId, objects[i] as TilePos, false);
  });

  return { places, adjustments, positions: { cast, objects } };
}
