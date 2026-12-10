import { describe, expect, it } from "vitest";
import {
  AISLE_HALF_WIDTH,
  CORE_AGENT_SLOT,
  CORE_POS,
  DAIS,
  DAIS_FRONT_Z,
  HALL,
  HALL_STATIONS,
  HALL_WORKBENCHES,
  RACK_POSITIONS,
  hallWaypoint,
  type Vec2,
} from "../src/lib/hall-layout.ts";

const benches = [...Object.values(HALL_STATIONS), ...HALL_WORKBENCHES];
/** Largest desk (archive) footprint radius, generous. */
const DESK_RADIUS = 1.1;
/** Where the agent stands, mirroring computeAgentDeskSlot (local +z, 0.92 m). */
const agentSpot = (b: (typeof benches)[number]): Vec2 => ({
  x: b.pos.x + Math.sin(b.rotY) * 0.92,
  z: b.pos.z + Math.cos(b.rotY) * 0.92,
});

describe("hall layout", () => {
  it("keeps every bench inside the hall walls and off the dais", () => {
    for (const b of benches) {
      expect(Math.abs(b.pos.x) + DESK_RADIUS).toBeLessThan(HALL.width / 2);
      expect(b.pos.z).toBeLessThan(HALL.zFront - DESK_RADIUS);
      expect(b.pos.z).toBeGreaterThan(DAIS_FRONT_Z + DESK_RADIUS);
    }
  });

  it("leaves the central aisle clear of furniture", () => {
    for (const b of benches) expect(Math.abs(b.pos.x) - DESK_RADIUS).toBeGreaterThan(AISLE_HALF_WIDTH);
  });

  it("spaces benches so no two desks overlap", () => {
    for (let i = 0; i < benches.length; i++)
      for (let j = i + 1; j < benches.length; j++) {
        const a = benches[i]!.pos;
        const b = benches[j]!.pos;
        expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeGreaterThan(DESK_RADIUS * 2);
      }
  });

  it("turns every bench toward the aisle, so monitors and status strips face the camera axis", () => {
    for (const b of benches) {
      const facingX = Math.sin(b.rotY); // local +z in world
      expect(Math.sign(facingX)).toBe(-Math.sign(b.pos.x));
      // and the agent stands on the aisle side of its desk
      expect(Math.abs(agentSpot(b).x)).toBeLessThan(Math.abs(b.pos.x));
    }
  });

  it("puts the core and both racks on the dais, racks behind the core", () => {
    for (const p of [CORE_POS, ...RACK_POSITIONS]) {
      expect(Math.abs(p.x)).toBeLessThan(DAIS.width / 2);
      expect(Math.abs(p.z - DAIS.centerZ)).toBeLessThan(DAIS.depth / 2);
    }
    for (const r of RACK_POSITIONS) expect(r.z).toBeLessThan(CORE_POS.z);
    expect(CORE_AGENT_SLOT.z).toBeGreaterThan(DAIS_FRONT_Z);
  });
});

describe("aisle routing", () => {
  /** Walks from a to b following hallWaypoint, returning the visited points. */
  function walk(a: Vec2, b: Vec2): Vec2[] {
    const pts: Vec2[] = [a];
    let cur = a;
    for (let i = 0; i < 400; i++) {
      const wp = hallWaypoint(cur, b);
      const dx = wp.x - cur.x;
      const dz = wp.z - cur.z;
      const d = Math.hypot(dx, dz);
      if (d < 1e-6) break;
      const step = Math.min(d, 0.1);
      cur = { x: cur.x + (dx / d) * step, z: cur.z + (dz / d) * step };
      pts.push(cur);
      if (Math.hypot(cur.x - b.x, cur.z - b.z) < 1e-6) break;
    }
    return pts;
  }

  it("reaches every destination from every bench without passing through another desk", () => {
    const spots = [...benches.map(agentSpot), CORE_AGENT_SLOT];
    for (const from of spots)
      for (const to of spots) {
        const path = walk(from, to);
        const end = path[path.length - 1]!;
        expect(Math.hypot(end.x - to.x, end.z - to.z)).toBeLessThan(1e-3);
        for (const p of path)
          for (const b of benches) {
            const own = Math.hypot(from.x - agentSpot(b).x, from.z - agentSpot(b).z) < 1e-6 || Math.hypot(to.x - agentSpot(b).x, to.z - agentSpot(b).z) < 1e-6;
            if (own) continue; // stepping out of / into your own bench is fine
            expect(Math.hypot(p.x - b.pos.x, p.z - b.pos.z)).toBeGreaterThan(0.75);
          }
      }
  });

  it("moves straight along a row", () => {
    expect(hallWaypoint({ x: -3.3, z: 1 }, { x: -3.0, z: 1.3 })).toEqual({ x: -3.0, z: 1.3 });
  });
});
