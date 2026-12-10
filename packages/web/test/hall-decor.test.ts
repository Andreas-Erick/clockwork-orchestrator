import { describe, expect, it } from "vitest";
import {
  AISLE_LANE_X,
  BENCH_FURNITURE_TOP,
  CLOCK,
  CLOCK_SLOT,
  DAIS,
  HALL,
  HALL_STATIONS,
  HALL_WORKBENCHES,
  PILASTER_HALF_DEPTH,
  PILASTER_Z,
  RUNNER,
  WALL_ART,
  framedSize,
} from "../src/lib/hall-layout.ts";

const benches = [...Object.values(HALL_STATIONS), ...HALL_WORKBENCHES];

describe("hall decor placement", () => {
  it("hangs every painting inside a free wall bay, clear of pilasters and above the benches", () => {
    for (const art of WALL_ART) {
      // Bounds use the outer edge of the carved frame, not just the canvas.
      const outer = framedSize(art);
      const lo = art.z - outer.width / 2;
      const hi = art.z + outer.width / 2;
      for (const pz of PILASTER_Z) expect(hi < pz - PILASTER_HALF_DEPTH || lo > pz + PILASTER_HALF_DEPTH, `${art.id} vs pilaster ${pz}`).toBe(true);
      expect(art.centerY - outer.height / 2).toBeGreaterThan(BENCH_FURNITURE_TOP);
      expect(art.centerY + outer.height / 2 + 0.12).toBeLessThan(HALL.height - 0.4); // picture light clears the crown band
      expect(lo).toBeGreaterThan(HALL.zBack);
      expect(hi).toBeLessThan(HALL.zFront);
    }
  });

  it("hangs exactly one painting in every side-wall bay", () => {
    const keys = WALL_ART.map((a) => `${a.side}:${a.z}`);
    expect(new Set(keys).size).toBe(keys.length);
    const bays = PILASTER_Z.slice(1).map((z, i) => (z + PILASTER_Z[i]!) / 2);
    for (const side of [-1, 1]) for (const z of bays) expect(keys, `bay ${side}:${z}`).toContain(`${side}:${z}`);
  });

  it("stands the clock inside the hall, against the back wall, beside (not on) the dais", () => {
    expect(CLOCK_SLOT.x - CLOCK.width / 2).toBeGreaterThan(-HALL.width / 2 + PILASTER_HALF_DEPTH * 2); // clear of the side pilasters
    expect(CLOCK_SLOT.z - CLOCK.depth / 2).toBeGreaterThanOrEqual(HALL.zBack);
    expect(Math.abs(CLOCK_SLOT.x) - CLOCK.width / 2).toBeGreaterThan(DAIS.width / 2 + 0.3);
    for (const b of benches) expect(Math.hypot(CLOCK_SLOT.x - b.pos.x, CLOCK_SLOT.z - b.pos.z), `bench at z ${b.pos.z}`).toBeGreaterThan(2);
  });

  it("keeps the runner in the aisle, inside the agents' walking lanes, from the entrance to the dais", () => {
    expect(RUNNER.width / 2).toBeLessThan(AISLE_LANE_X - 0.4);
    expect(RUNNER.zStart).toBeLessThan(HALL.zFront);
    expect(RUNNER.zEnd).toBeGreaterThan(DAIS.centerZ + DAIS.depth / 2 - 0.05);
  });
});
