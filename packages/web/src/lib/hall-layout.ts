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
