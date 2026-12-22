import { describe, expect, it } from "vitest";
import type { StationDescriptor } from "../src/lib/atelier-state.ts";
import {
  AISLE_HALF_WIDTH,
  CHANDELIER,
  CHANDELIER_SLOTS,
  CORE_POS,
  DAIS,
  DAIS_FRONT_Z,
  HALL,
  HALL_STATIONS,
  HALL_WORKBENCHES,
  OVERVIEW_CAMERA,
  PILASTER_HALF_DEPTH,
  PILASTER_Z,
  STATUS_BOARD,
  TOWER_CLOCK,
  TUBE,
  WALL_ART,
  WINDOW,
  WINDOW_SLOTS,
  floorShadowRects,
  framedSize,
  furnishingFootprints,
} from "../src/lib/hall-layout.ts";
import { boardCells, boardLineAt, capsuleProgress, clockAngles, newlyBusyStations, statusBoardLines, wallGearSpeed } from "../src/lib/hall-motion.ts";

const benches = [...Object.values(HALL_STATIONS), ...HALL_WORKBENCHES];
const halfW = HALL.width / 2;

describe("hall furnishings stay out of the way", () => {
  const items = furnishingFootprints();

  it.each(items.map((i) => [i.id, i] as const))("%s stands inside the hall and clear of the aisle", (_id, f) => {
    expect(Math.abs(f.x) + f.hx).toBeLessThanOrEqual(halfW);
    expect(f.z - f.hz).toBeGreaterThanOrEqual(HALL.zBack);
    expect(f.z + f.hz).toBeLessThanOrEqual(HALL.zFront);
    expect(Math.abs(f.x) - f.hx, "aisle must stay walkable").toBeGreaterThanOrEqual(AISLE_HALF_WIDTH);
  });

  it.each(items.map((i) => [i.id, i] as const))("%s keeps 0.9 m from every bench and off the dais", (_id, f) => {
    for (const b of benches) expect(Math.hypot(b.pos.x - f.x, b.pos.z - f.z)).toBeGreaterThan(0.9 + Math.max(f.hx, f.hz));
    const onDais = Math.abs(f.x) - f.hx < DAIS.width / 2 && f.z - f.hz < DAIS_FRONT_Z;
    expect(onDais).toBe(false);
  });

  it("no two furnishings overlap", () => {
    for (const a of items)
      for (const b of items) {
        if (a === b) continue;
        const overlap = Math.abs(a.x - b.x) < a.hx + b.hx && Math.abs(a.z - b.z) < a.hz + b.hz;
        expect(overlap, `${a.id} vs ${b.id}`).toBe(false);
      }
  });
});

describe("lights and architecture respect the cameras and the walls", () => {
  it.each([
    ["overview", OVERVIEW_CAMERA.position],
    ["core close-up", { y: 3.4, z: CORE_POS.z + 7.2 }],
  ] as const)("no chandelier crosses the %s camera's line of sight to the core", (_name, cam) => {
    const coreTop = { y: DAIS.height + 2.2, z: CORE_POS.z };
    for (const c of CHANDELIER_SLOTS) {
      if (c.z >= cam.z || c.z <= coreTop.z) continue; // not between the camera and the core
      const innerEdge = Math.abs(c.x) - (CHANDELIER.width * c.scale) / 2;
      if (innerEdge > 1.78) continue; // hangs to one side of the core's plinth
      const sightY = cam.y + ((coreTop.y - cam.y) * (cam.z - c.z)) / (cam.z - coreTop.z);
      const lowest = HALL.height - CHANDELIER.height;
      const clear = sightY < lowest - 0.2 || sightY > HALL.height + 0.2;
      expect(clear, `chandelier at z=${c.z}: sightline at y=${sightY.toFixed(2)}, shades from ${lowest}`).toBe(true);
    }
  });

  it("no chandelier covers the tower clock or the status board from the overview", () => {
    const cam = OVERVIEW_CAMERA.position;
    const widest = Math.max(STATUS_BOARD.width / 2, TOWER_CLOCK.radius);
    for (const c of CHANDELIER_SLOTS) {
      const toBackWall = (cam.z - HALL.zBack) / (cam.z - c.z);
      const innerEdge = (Math.abs(c.x) - (CHANDELIER.width * c.scale) / 2) * toBackWall;
      expect(innerEdge, `chandelier at x=${c.x}, z=${c.z}`).toBeGreaterThan(widest);
    }
  });

  it("the overview camera stands below the ceiling beams, so the hall never opens onto a void", () => {
    expect(OVERVIEW_CAMERA.position.y).toBeLessThan(HALL.height - 0.16);
  });

  it("bakes a floor shadow under every bench, furnishing and the dais, inside the hall", () => {
    const rects = floorShadowRects();
    for (const p of [...benches.map((b) => b.pos), ...furnishingFootprints(), { x: 0, z: DAIS.centerZ }]) {
      expect(rects.some((r) => r.x === p.x && r.z === p.z), `shadow at ${p.x}, ${p.z}`).toBe(true);
    }
    for (const r of rects) expect(Math.abs(r.x)).toBeLessThan(halfW);
  });

  it("clock hands turn clockwise from 12", () => {
    const at = (h: number, m: number, s: number) => clockAngles(new Date(2026, 0, 1, h, m, s));
    expect(at(0, 0, 0)).toEqual({ hour: -0, minute: -0, second: -0 });
    expect(at(15, 0, 0).hour).toBeCloseTo(-Math.PI / 2);
    expect(at(6, 30, 0).hour).toBeCloseTo(-Math.PI * (13 / 12));
    expect(at(6, 30, 0).minute).toBeCloseTo(-Math.PI);
    expect(at(6, 30, 45).second).toBeCloseTo(-Math.PI * 1.5);
  });

  it("windows sit in bays without pilasters or paintings", () => {
    for (const w of WINDOW_SLOTS) {
      const lo = w.z - WINDOW.width / 2;
      const hi = w.z + WINDOW.width / 2;
      for (const p of PILASTER_Z) expect(hi < p - PILASTER_HALF_DEPTH || lo > p + PILASTER_HALF_DEPTH).toBe(true);
      for (const art of WALL_ART.filter((a) => a.side === w.side)) {
        const half = framedSize(art).width / 2;
        expect(hi < art.z - half || lo > art.z + half, art.title).toBe(true);
      }
      expect(WINDOW.sillY + WINDOW.height).toBeLessThan(TUBE.y + 0.4);
      expect(hi).toBeLessThan(HALL.zFront);
    }
  });

  it("the message tube stops before the window bays and the board fits under the crown", () => {
    for (const w of WINDOW_SLOTS) expect(TUBE.zEnd).toBeLessThan(w.z - WINDOW.width / 2);
    expect(STATUS_BOARD.y + STATUS_BOARD.height / 2).toBeLessThan(HALL.height - 0.18);
    expect(STATUS_BOARD.width).toBeLessThan(HALL.width);
  });
});

const station = (id: string, beacon: StationDescriptor["beacon"], label = id, headline = ""): StationDescriptor =>
  ({ id, label, beacon, headline }) as unknown as StationDescriptor;

describe("split-flap status board", () => {
  it("lists busy stations, most urgent first, and never the core", () => {
    const lines = statusBoardLines([
      station("escapement-core", "active", "GPU Escapement Core"),
      station("workbench-1", "active", "Workbench 1", "Step 2 of 4"),
      station("dialogue-desk", "approval", "Synthesis Console"),
      station("rag-archive", "ok", "Hybrid RAG Archive"),
    ]);
    expect(lines).toEqual(["SYNTHESIS CONSOLE  ·  NEEDS YOUR OK", "WORKBENCH 1  ·  WORKING  ·  STEP 2 OF 4"]);
  });

  it("says the hall is ready when nothing is busy", () => {
    expect(statusBoardLines([station("workbench-1", "none")])).toEqual(["ALL STATIONS IDLE  ·  READY FOR WORK"]);
  });

  it("flips lines on a fixed beat and pads every line to the same width", () => {
    expect([0, 3.9, 4, 8.1].map((t) => boardLineAt(["A", "B"], t))).toEqual(["A", "A", "B", "A"]);
    expect(boardCells("HELLO", 8)).toBe("HELLO   ");
    expect(boardCells("A VERY LONG LINE", 8)).toBe("A VERY …");
  });
});

describe("pneumatic capsules and wall gears", () => {
  it("launch a capsule only when a station turns busy, not on the first frame or while it stays busy", () => {
    const prev = new Map<string, StationDescriptor["beacon"]>();
    expect(newlyBusyStations([station("workbench-1", "active")], prev)).toEqual([]); // first sight: no history
    expect(newlyBusyStations([station("workbench-1", "none")], prev)).toEqual([]);
    expect(newlyBusyStations([station("workbench-1", "thinking"), station("escapement-core", "none")], prev)).toEqual(["workbench-1"]);
    expect(newlyBusyStations([station("workbench-1", "active")], prev)).toEqual([]); // still busy
  });

  it("capsules ease from the dais to the station and then land", () => {
    expect(capsuleProgress(0)).toBe(0);
    expect(capsuleProgress(0.9)).toBeCloseTo(0.5, 10);
    expect(capsuleProgress(1.8)).toBe(1);
    expect(capsuleProgress(1.81)).toBeNull();
    expect(capsuleProgress(0.3)!).toBeLessThan(capsuleProgress(0.6)!);
  });

  it("gears idle slowly, speed up with generation and stop when the engine is offline", () => {
    expect(wallGearSpeed(0)).toBe(0);
    expect(wallGearSpeed(0.6)).toBeLessThan(0.2);
    expect(wallGearSpeed(90)).toBeCloseTo(1.72, 10);
    expect(wallGearSpeed(500)).toBe(wallGearSpeed(90));
  });
});
