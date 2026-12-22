/**
 * The Long Workshop Hall: one source of truth for room size, station placement, the dais
 * and aisle routing. Pure (no three.js) so the layout and pathing are unit-tested.
 *
 * Axes: x across the hall (aisle at x = 0), z along it (entrance +z, dais -z), y up, metres.
 * A station's local +z faces its agent; benches face the aisle so their monitors and status
 * strips read from the entrance camera.
 */

export interface Vec2 {
  readonly x: number;
  readonly z: number;
}

export const HALL = { width: 12, length: 21, height: 4.2, zFront: 9, zBack: -12 } as const;

/** Raised platform at the far end carrying the GPU core and the server racks. */
export const DAIS = { width: 8, height: 0.32, depth: 3.6, centerZ: -9.8 } as const;
export const DAIS_FRONT_Z = DAIS.centerZ + DAIS.depth / 2;

export const CORE_POS: Vec2 = { x: 0, z: -9.6 };
export const RACK_POSITIONS: readonly Vec2[] = [
  { x: -3.0, z: -10.6 },
  { x: 3.0, z: -10.6 },
];

/** Benches sit along both walls; toe-in turns them slightly toward the entrance. */
export const BENCH_X = 4.2;
export const BENCH_TOE_IN = 0.25;
/** Walking lane agents use to travel the aisle without cutting through desks. */
export const AISLE_LANE_X = 2.2;
/** Half-width of the aisle that must stay clear of furniture. */
export const AISLE_HALF_WIDTH = 1.5;

const LEFT_ROT = Math.PI / 2 - BENCH_TOE_IN; // local +z → mostly +x (toward the aisle)
const RIGHT_ROT = -(Math.PI / 2 - BENCH_TOE_IN);

export interface BenchCoord {
  readonly pos: { readonly x: number; readonly y: number; readonly z: number };
  readonly rotY: number;
}

const bench = (side: -1 | 1, z: number): BenchCoord => ({
  pos: { x: side * BENCH_X, y: 0, z },
  rotY: side < 0 ? LEFT_ROT : RIGHT_ROT,
});

/** Specialist stations: closest to the dais are the Forge (left) and the Archive (right). */
export const HALL_STATIONS = {
  "drafting-table": bench(-1, -2.4),
  "pal-forge": bench(-1, -5.4),
  "dialogue-desk": bench(1, -2.4),
  "rag-archive": bench(1, -5.4),
} as const;

/** Worker benches nearest the entrance, two per side. */
export const HALL_WORKBENCHES: readonly BenchCoord[] = [bench(-1, 3.6), bench(-1, 0.6), bench(1, 3.6), bench(1, 0.6)];

/** Where an agent stands to attend the GPU core: on the floor just in front of the dais. */
export const CORE_AGENT_SLOT: Vec2 = { x: 0, z: DAIS_FRONT_Z + 0.65 };
/** Spacing of agents lined up at the dais (escalated steps queue there side by side). */
export const CORE_SLOT_SPACING = 0.6;

/**
 * Standing point for the n-th agent at the dais (0 = centre, then 1, -1, 2, -2… as the station's slot
 * offsets go), on the floor in front of it and never wider than the dais itself.
 */
export function coreAgentSlot(slotOffset: number): Vec2 {
  const maxOffset = Math.floor((DAIS.width / 2 - 0.4) / CORE_SLOT_SPACING);
  const clamped = Math.max(-maxOffset, Math.min(maxOffset, slotOffset));
  return { x: CORE_AGENT_SLOT.x + clamped * CORE_SLOT_SPACING, z: CORE_AGENT_SLOT.z };
}

/**
 * Next point an agent should walk toward on its way to `target`. Agents step out of their
 * bench into the aisle lane, travel the lane to the target's row, then step in, so they never
 * cut diagonally through neighbouring desks. Same-row moves go straight.
 */
export function hallWaypoint(current: Vec2, target: Vec2): Vec2 {
  const sameRow = Math.abs(target.z - current.z) < 0.8;
  if (sameRow) return target;
  const lane = AISLE_LANE_X + 0.05;
  if (Math.abs(current.x) > lane) return { x: Math.sign(current.x) * AISLE_LANE_X, z: current.z };
  if (Math.abs(target.x) > lane) return { x: Math.sign(target.x) * AISLE_LANE_X, z: target.z };
  return target;
}

/** Walnut pilasters (with sconces and wall washes) on both side walls. */
export const PILASTER_Z: readonly number[] = [-10, -6, -2, 2, 6];
export const PILASTER_HALF_DEPTH = 0.18;
/** Highest bench furniture (monitors, beacons, archive shelves): wall art hangs clear above it. */
export const BENCH_FURNITURE_TOP = 2.0;

/** Oriental-style runner down the aisle, from the entrance to the dais nosing. */
export const RUNNER = { width: 2.4, zStart: HALL.zFront - 1.2, zEnd: DAIS_FRONT_Z - 0.02 } as const;

/** Grandfather clock in the back-left corner beside the dais, facing the entrance camera. */
export const CLOCK = { width: 0.62, depth: 0.44, height: 2.25 } as const;
export const CLOCK_SLOT: Vec2 & { readonly rotY: number } = { x: -5.05, z: HALL.zBack + 0.06 + CLOCK.depth / 2, rotY: 0 };

export type ArtworkId = "clockwork-isles" | "escapement-blueprint" | "harbour-dusk" | "orrery" | "pocket-watch" | "gear-patent" | "clocktower-nocturne" | "brass-abstraction";

export interface WallArtSlot {
  readonly id: ArtworkId;
  readonly title: string;
  /** -1 = left wall (x < 0), +1 = right wall. */
  readonly side: -1 | 1;
  readonly z: number;
  readonly width: number;
  readonly height: number;
  readonly centerY: number;
}

/**
 * The generated gilt frame (models/gilt_frame.glb, landscape) has a deep carved border: its opening is
 * this fraction of its outer width and height. Portrait paintings use the same frame turned 90°.
 */
export const FRAME_OPENING = { x: 0.69, y: 0.62 } as const;

/** Outer size of the framed painting on the wall (canvas + carved border). */
export function framedSize(art: Pick<WallArtSlot, "width" | "height">): { width: number; height: number } {
  const landscape = art.width >= art.height;
  const ox = landscape ? FRAME_OPENING.x : FRAME_OPENING.y;
  const oy = landscape ? FRAME_OPENING.y : FRAME_OPENING.x;
  return { width: art.width / ox, height: art.height / oy };
}

const LANDSCAPE = { width: 1.24, height: 0.93, centerY: 2.86 } as const;
const PORTRAIT = { width: 0.81, height: 1.08, centerY: 2.86 } as const;

/** One painting per side-wall bay (between pilasters). */
export const WALL_ART: readonly WallArtSlot[] = [
  { id: "clockwork-isles", title: "Map of the Clockwork Isles", side: -1, z: -8, ...LANDSCAPE },
  { id: "orrery", title: "The Orrery", side: -1, z: -4, ...PORTRAIT },
  { id: "harbour-dusk", title: "Harbour at Dusk", side: -1, z: 0, ...LANDSCAPE },
  { id: "gear-patent", title: "Patent No. 1887: Gear Train", side: -1, z: 4, ...PORTRAIT },
  { id: "escapement-blueprint", title: "Escapement, Fig. 1", side: 1, z: -8, ...LANDSCAPE },
  { id: "clocktower-nocturne", title: "Clocktower Nocturne", side: 1, z: -4, ...PORTRAIT },
  { id: "pocket-watch", title: "Still Life with Pocket Watch", side: 1, z: 0, ...LANDSCAPE },
  { id: "brass-abstraction", title: "Composition in Brass", side: 1, z: 4, ...LANDSCAPE },
];

// ---------- Furnishings, lighting and architecture (Higgsfield-generated models, procedural fallbacks) ----------

export interface FloorSlot extends Vec2 {
  /** Facing: the model's local +z (its front) is turned by this angle about y. */
  readonly rotY: number;
}

/**
 * Brass chandeliers: a pair either side of the dais steps, framing the tower clock without covering it or the
 * status board from the overview, and a smaller pair over the entrance bays beside the windows. The aisle itself
 * stays clear: a fixture there sat in the middle of the default overview.
 */
export const CHANDELIER = { width: 1.05, height: 0.95 } as const;
export const CHANDELIER_SLOTS: readonly (Vec2 & { readonly scale: number })[] = [
  { x: -3.0, z: -6.3, scale: 0.9 },
  { x: 3.0, z: -6.3, scale: 0.9 },
  { x: -4.3, z: 7.7, scale: 0.8 },
  { x: 4.3, z: 7.7, scale: 0.8 },
];

/** Wall sconce on each pilaster face (replaces the old emissive block), above the wall wash. */
export const SCONCE = { width: 0.26, height: 0.42, depth: 0.3, y: 2.95 } as const;

/** Arched windows in the empty entrance bays (between the last pilaster and the front wall). */
export const WINDOW = { width: 1.3, sillY: 0.95, height: 2.55 } as const;
export const WINDOW_SLOTS: readonly { readonly side: -1 | 1; readonly z: number }[] = [
  { side: -1, z: 7.6 },
  { side: 1, z: 7.6 },
];

/** Double doors centred in the entrance wall, facing into the hall (only drawn when the camera is inside). */
export const DOOR = { width: 2.0, height: 3.1, depth: 0.22 } as const;
export const DOOR_SLOT: FloorSlot = { x: 0, z: HALL.zFront - DOOR.depth / 2 - 0.02, rotY: Math.PI };

/** Bookcase in the back-right corner, mirroring the grandfather clock. */
export const BOOKCASE = { width: 1.05, height: 2.3, depth: 0.42 } as const;
export const BOOKCASE_SLOT: FloorSlot = { x: 5.0, z: HALL.zBack + 0.06 + BOOKCASE.depth / 2, rotY: 0 };

/** Floor globe between the Forge and the dais; card catalogue opposite it, against the right wall. */
export const GLOBE = { width: 0.72, height: 1.25 } as const;
export const GLOBE_SLOT: FloorSlot = { x: -5.15, z: -7.35, rotY: Math.PI * 0.75 };
export const CATALOG = { width: 0.95, height: 1.05, depth: 0.5 } as const;
export const CATALOG_SLOT: FloorSlot = { x: HALL.width / 2 - 0.06 - CATALOG.depth / 2, z: -7.45, rotY: -Math.PI / 2 };

/** Potted palms framing the entrance: in the corners and either side of the runner. */
export const PLANT = { width: 0.85, height: 1.65 } as const;
export const PLANT_SLOTS: readonly Vec2[] = [
  { x: -5.3, z: 8.35 },
  { x: 5.3, z: 8.35 },
  { x: -1.95, z: 8.5 },
  { x: 1.95, z: 8.5 },
];

/** Banker's-lamp desk set at the right end of each flat bench top, in front of the monitor plane. */
export const DESK_SET = { width: 0.3, height: 0.36, depth: 0.22, topY: 0.78 } as const;

/** Walnut wainscot on the lower walls. */
export const WAINSCOT_HEIGHT = 1.05;

/** Pneumatic message tube along both side walls, just under the crown; capsules fly to newly busy stations. */
export const TUBE = { y: 3.72, inset: 0.32, radius: 0.045, zStart: HALL.zBack + 0.6, zEnd: 6.05 } as const;

/** Exposed gear trains on the back wall above the clock and the bookcase. */
export const GEAR_CLUSTERS: readonly { readonly x: number; readonly y: number }[] = [
  { x: CLOCK_SLOT.x, y: 3.12 },
  { x: BOOKCASE_SLOT.x, y: 3.12 },
];

/** Split-flap status board above the back-lit grille. */
export const STATUS_BOARD = { width: 6.4, height: 0.38, y: 3.79, cells: 52 } as const;

/** Back-lit tower clock in the window behind the core. */
export const TOWER_CLOCK = { radius: 1.32, y: 2.06 } as const;

/** Opening view: just inside the entrance, below the ceiling beams, looking down the aisle to the dais. */
export const OVERVIEW_CAMERA = { position: { x: 0, y: 3.55, z: 11.2 }, lookAt: { x: 0, y: 1.25, z: -4 } } as const;

/** Centres of the light pools along the aisle, baked into the floor and followed by the dust motes. */
export const AISLE_POOL_Z: readonly number[] = [4.2, 0.2, -3.8];

/** Bench footprint that casts the baked floor shadow (the widest bench top). */
const BENCH_SHADOW = { hx: 0.95, hz: 0.45 } as const;

export interface FloorShadowRect extends Vec2 {
  readonly hx: number;
  readonly hz: number;
  readonly rotY: number;
}

/** Everything fixed that rests on the floor, for the baked contact shadows. */
export function floorShadowRects(): FloorShadowRect[] {
  return [
    ...[...Object.values(HALL_STATIONS), ...HALL_WORKBENCHES].map((b) => ({ x: b.pos.x, z: b.pos.z, rotY: b.rotY, ...BENCH_SHADOW })),
    ...furnishingFootprints().map((f) => ({ x: f.x, z: f.z, hx: f.hx * 0.8, hz: f.hz * 0.8, rotY: 0 })),
    { x: 0, z: DAIS.centerZ, hx: DAIS.width / 2, hz: DAIS.depth / 2, rotY: 0 },
  ];
}

/** Floor footprint (half-extents in x/z after rotation) of every free-standing furnishing, for clearance checks. */
export function furnishingFootprints(): { readonly id: string; readonly x: number; readonly z: number; readonly hx: number; readonly hz: number }[] {
  const across = (rotY: number) => Math.abs(Math.sin(rotY)) > 0.7;
  return [
    { id: "bookcase", x: BOOKCASE_SLOT.x, z: BOOKCASE_SLOT.z, hx: BOOKCASE.width / 2, hz: BOOKCASE.depth / 2 },
    { id: "globe", x: GLOBE_SLOT.x, z: GLOBE_SLOT.z, hx: GLOBE.width / 2, hz: GLOBE.width / 2 },
    {
      id: "catalog",
      x: CATALOG_SLOT.x,
      z: CATALOG_SLOT.z,
      hx: across(CATALOG_SLOT.rotY) ? CATALOG.depth / 2 : CATALOG.width / 2,
      hz: across(CATALOG_SLOT.rotY) ? CATALOG.width / 2 : CATALOG.depth / 2,
    },
    ...PLANT_SLOTS.map((p, i) => ({ id: `plant-${i}`, x: p.x, z: p.z, hx: PLANT.width / 2, hz: PLANT.width / 2 })),
    { id: "clock", x: CLOCK_SLOT.x, z: CLOCK_SLOT.z, hx: CLOCK.width / 2, hz: CLOCK.depth / 2 },
  ];
}
