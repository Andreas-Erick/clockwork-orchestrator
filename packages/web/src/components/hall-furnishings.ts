import * as THREE from "three";
import type { AtelierSceneModel, StationDescriptor } from "../lib/atelier-state.ts";
import {
  AISLE_POOL_Z,
  BOOKCASE,
  BOOKCASE_SLOT,
  CATALOG,
  CATALOG_SLOT,
  CHANDELIER,
  CHANDELIER_SLOTS,
  DESK_SET,
  DOOR,
  DOOR_SLOT,
  GEAR_CLUSTERS,
  GLOBE,
  GLOBE_SLOT,
  HALL,
  PILASTER_HALF_DEPTH,
  PILASTER_Z,
  PLANT,
  PLANT_SLOTS,
  SCONCE,
  STATUS_BOARD,
  TUBE,
  WAINSCOT_HEIGHT,
  WINDOW,
  WINDOW_SLOTS,
  type FloorSlot,
} from "../lib/hall-layout.ts";
import { boardCells, boardLineAt, capsuleProgress, newlyBusyStations, statusBoardLines, wallGearSpeed } from "../lib/hall-motion.ts";
import type { DecorDeps } from "./hall-decor.ts";
import { OFFICE_ASSETS, fitWithin, loadOfficeGlb, loadOfficeTexture, makeGlowSpriteTexture } from "./office-scene.ts";

/**
 * Second pass of hall furnishing: lighting fixtures, furniture, architecture and small motion tied to real
 * activity. Every model is drawn procedurally first and swapped for its Higgsfield-generated GLB when that
 * loads (clones share one geometry and material, so repeated props cost no extra GPU memory). Nothing here
 * adds a shadow map; the two point lights are the only real lights it adds.
 */

export interface FurnishingDeps extends DecorDeps {
  /** Warm light colour used by the room's lamps. */
  readonly lightColor: number;
  /** Benches that get a desk set: their group (local +z faces the agent) and tabletop size. */
  readonly benches: readonly { readonly group: THREE.Group; readonly width: number; readonly depth: number }[];
}

export interface HallFurnishings {
  update(t: number, dt: number, model: AtelierSceneModel, camera: THREE.Camera): void;
}

type Slot3 = { readonly x: number; readonly y: number; readonly z: number; readonly rotY: number };

/**
 * One generated model placed at several slots: each slot shows `fallback()` until the GLB loads, then a
 * shared-geometry clone fitted (uniformly) inside `size`.
 */
function placeModel(
  d: FurnishingDeps,
  url: string,
  slots: readonly Slot3[],
  size: { readonly w: number; readonly h: number; readonly d: number },
  fallback: () => THREE.Object3D,
  parents?: readonly THREE.Object3D[],
): THREE.Group[] {
  const groups = slots.map((s, i) => {
    const g = new THREE.Group();
    g.position.set(s.x, s.y, s.z);
    g.rotation.y = s.rotY;
    (parents?.[i] ?? d.scene).add(g);
    const fb = fallback();
    fb.name = "fallback";
    g.add(fb);
    return g;
  });
  void loadOfficeGlb(url).then((gltf) => {
    if (!gltf || !d.alive()) return;
    for (const g of groups) {
      const model = gltf.scene.clone(true);
      fitWithin(model, size.w, size.h, size.d);
      const fb = g.getObjectByName("fallback");
      if (fb) g.remove(fb);
      g.add(model);
    }
  });
  return groups;
}

const slot = (s: FloorSlot, y = 0): Slot3 => ({ x: s.x, y, z: s.z, rotY: s.rotY });

export function buildHallFurnishings(d: FurnishingDeps): HallFurnishings {
  const dark = d.theme !== "paper";
  const halfW = HALL.width / 2;
  const mat = (color: number, roughness = 0.6, metalness = 0.1) => d.trackMat(new THREE.MeshStandardMaterial({ color, roughness, metalness }));
  const wood = mat(dark ? 0x3b2416 : 0x7a5236, 0.5, 0.08);
  const woodDark = mat(dark ? 0x24150c : 0x5a3a24, 0.55, 0.05);
  const iron = mat(0x1d2124, 0.45, 0.7);
  const leaf = mat(0x2f6b3a, 0.8, 0);
  const glowTex = d.trackTex(makeGlowSpriteTexture());
  const glowMat = (opacity: number) =>
    d.trackMat(new THREE.SpriteMaterial({ map: glowTex, color: dark ? 0xffc98a : d.lightColor, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false }));
  const box = (w: number, h: number, depth: number, m: THREE.Material, x = 0, y = 0, z = 0) => {
    const mesh = new THREE.Mesh(d.trackGeo(new THREE.BoxGeometry(w, h, depth)), m);
    mesh.position.set(x, y, z);
    return mesh;
  };
  const group = (...children: THREE.Object3D[]) => {
    const g = new THREE.Group();
    g.add(...children);
    return g;
  };

  // ---------- Lighting: chandeliers and sconces ----------
  const bulbGlow = glowMat(dark ? 0.55 : 0.25);
  const haloGlow = glowMat(dark ? 0.14 : 0.05);
  // Placed at full size and scaled per slot (clones share geometry, so a smaller one costs nothing extra).
  placeModel(
    d,
    OFFICE_ASSETS.chandelier,
    CHANDELIER_SLOTS.map((c) => ({ x: c.x, y: HALL.height - CHANDELIER.height * c.scale, z: c.z, rotY: 0 })),
    { w: CHANDELIER.width, h: CHANDELIER.height, d: CHANDELIER.width },
    () => {
      const ring = new THREE.Mesh(d.trackGeo(new THREE.TorusGeometry(0.38, 0.02, 8, 32)), d.brass);
      ring.rotation.x = Math.PI / 2;
      ring.position.y = 0.36;
      return group(ring, box(0.04, CHANDELIER.height - 0.3, 0.04, d.brass, 0, 0.3 + (CHANDELIER.height - 0.3) / 2));
    },
  ).forEach((g, i) => g.scale.setScalar(CHANDELIER_SLOTS[i]!.scale));
  for (const c of CHANDELIER_SLOTS) {
    // Shades sit on a ring about 0.4 m out and 0.4 m above the lowest point of the generated model.
    const y0 = HALL.height - CHANDELIER.height * c.scale;
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
      const s = new THREE.Sprite(bulbGlow);
      s.position.set(c.x + Math.cos(a) * 0.4 * c.scale, y0 + 0.42 * c.scale, c.z + Math.sin(a) * 0.4 * c.scale);
      s.scale.setScalar(0.2 * c.scale);
      d.scene.add(s);
    }
    const halo = new THREE.Sprite(haloGlow);
    halo.position.set(c.x, y0 + 0.42 * c.scale, c.z);
    halo.scale.setScalar(1.8 * c.scale);
    d.scene.add(halo);
  }
  // Real lights cost per pixel on every surface: the dais pair share one, and one over the aisle stands in for
  // the entrance pair and the ceiling pools. Both hang low enough not to burn out the beams above them.
  for (const [x, z, y, intensity, reach] of [
    [0, -6.3, 2.5, 8, 8],
    [0, 1.6, 2.4, 18, 13],
  ] as const) {
    const light = new THREE.PointLight(d.lightColor, dark ? intensity : intensity * 0.35, reach, 1.7);
    light.position.set(x, y, z);
    d.scene.add(light);
  }

  const sconceSlots: Slot3[] = [];
  for (const z of PILASTER_Z) {
    for (const sx of [-1, 1] as const) {
      sconceSlots.push({ x: sx * (halfW - PILASTER_HALF_DEPTH - SCONCE.depth / 2), y: SCONCE.y - SCONCE.height / 2, z, rotY: sx < 0 ? Math.PI / 2 : -Math.PI / 2 });
    }
  }
  const sconceGlow = glowMat(dark ? 0.7 : 0.25);
  placeModel(d, OFFICE_ASSETS.sconce, sconceSlots, { w: SCONCE.width, h: SCONCE.height, d: SCONCE.depth }, () =>
    group(box(0.06, 0.12, 0.1, d.brass, 0, SCONCE.height * 0.7, 0)),
  ).forEach((g) => {
    const s = new THREE.Sprite(sconceGlow);
    s.position.set(0, SCONCE.height * 0.8, SCONCE.depth * 0.15);
    s.scale.setScalar(0.32);
    g.add(s);
  });

  // ---------- Architecture: wainscot, windows, door, ceiling coffers ----------
  const wainscotMat = d.trackMat(new THREE.MeshStandardMaterial({ color: dark ? 0x4a3020 : 0x8a6446, roughness: 0.62, metalness: 0.05 }));
  const hallLength = HALL.zFront - HALL.zBack;
  const hallCenterZ = (HALL.zFront + HALL.zBack) / 2;
  const wainscotPanels: { mesh: THREE.Mesh; width: number }[] = [];
  for (const sx of [-1, 1]) {
    const m = new THREE.Mesh(d.trackGeo(new THREE.PlaneGeometry(hallLength, WAINSCOT_HEIGHT)), wainscotMat);
    m.position.set(sx * (halfW - 0.012), WAINSCOT_HEIGHT / 2, hallCenterZ);
    m.rotation.y = -sx * (Math.PI / 2);
    d.scene.add(m);
    wainscotPanels.push({ mesh: m, width: hallLength });
    d.scene.add(box(0.03, 0.035, hallLength, d.brass, sx * (halfW - 0.02), WAINSCOT_HEIGHT, hallCenterZ)); // chair rail
  }
  const backSpan = halfW - 3.92; // from the lightbox frame to the corner
  for (const sx of [-1, 1]) {
    const cx = sx * (3.92 + backSpan / 2);
    const m = new THREE.Mesh(d.trackGeo(new THREE.PlaneGeometry(backSpan, WAINSCOT_HEIGHT)), wainscotMat);
    m.position.set(cx, WAINSCOT_HEIGHT / 2, HALL.zBack + 0.012);
    d.scene.add(m);
    wainscotPanels.push({ mesh: m, width: backSpan });
    d.scene.add(box(backSpan, 0.035, 0.03, d.brass, cx, WAINSCOT_HEIGHT, HALL.zBack + 0.02));
  }
  void loadOfficeTexture(OFFICE_ASSETS.wainscot, 1, 1, d.maxAnisotropy).then((tex) => {
    if (!tex || !d.alive()) return;
    const img = tex.image as { width?: number; height?: number } | undefined;
    const aspect = img?.width && img.height ? img.width / img.height : 1.5;
    const tileWidth = WAINSCOT_HEIGHT * aspect;
    for (const p of wainscotPanels) {
      const t = d.trackTex(tex.clone());
      t.repeat.set(p.width / tileWidth, 1);
      t.needsUpdate = true;
      const m = d.trackMat(wainscotMat.clone());
      m.map = t;
      m.color.setHex(0xffffff);
      m.roughness = 0.5;
      p.mesh.material = m;
    }
  });

  buildWindows(d, wood, woodDark, glowTex);

  const door = placeModel(d, OFFICE_ASSETS.door, [slot(DOOR_SLOT)], { w: DOOR.width, h: DOOR.height, d: DOOR.depth }, () =>
    group(box(DOOR.width, DOOR.height, 0.1, wood, 0, DOOR.height / 2), box(0.04, DOOR.height - 0.2, 0.12, woodDark, 0, DOOR.height / 2)),
  )[0]!;

  const coffers = new THREE.Group();
  const beamMat = mat(dark ? 0x24150c : 0x5a3a24, 1, 0); // matt: seen edge-on, any polish turned the centre beam white
  const beamY = HALL.height - 0.08;
  for (const x of [-4, -2, 0, 2, 4]) coffers.add(box(0.14, 0.16, hallLength, beamMat, x, beamY, hallCenterZ));
  for (let z = HALL.zBack + 1.5; z < HALL.zFront; z += 2.1) {
    coffers.add(box(HALL.width, 0.16, 0.14, beamMat, 0, beamY, z));
    for (const x of [-4, -2, 0, 2, 4]) coffers.add(box(0.2, 0.03, 0.2, d.brass, x, beamY - 0.09, z)); // brass bosses
  }
  d.scene.add(coffers);

  // ---------- Furniture ----------
  placeModel(d, OFFICE_ASSETS.bookcase, [slot(BOOKCASE_SLOT)], { w: BOOKCASE.width, h: BOOKCASE.height, d: BOOKCASE.depth }, () => {
    const g = group(box(BOOKCASE.width, BOOKCASE.height, BOOKCASE.depth, wood, 0, BOOKCASE.height / 2));
    const colors = [0x5a2a1e, 0x2d4a32, 0x6b4a1e, 0x3a2a4a];
    for (let row = 0; row < 4; row++)
      for (let b = 0; b < 7; b++) g.add(box(0.1, 0.32, 0.26, mat(colors[(row + b) % 4]!, 0.8), -0.36 + b * 0.12, 0.45 + row * 0.5, 0.07));
    return g;
  });
  placeModel(d, OFFICE_ASSETS.globe, [slot(GLOBE_SLOT)], { w: GLOBE.width, h: GLOBE.height, d: GLOBE.width }, () => {
    const sphere = new THREE.Mesh(d.trackGeo(new THREE.SphereGeometry(0.3, 24, 16)), mat(0xc9b48a, 0.7));
    sphere.position.y = GLOBE.height - 0.32;
    return group(sphere, box(0.06, GLOBE.height - 0.6, 0.06, wood, 0, (GLOBE.height - 0.6) / 2));
  });
  placeModel(d, OFFICE_ASSETS.catalog, [slot(CATALOG_SLOT)], { w: CATALOG.width, h: CATALOG.height, d: CATALOG.depth }, () =>
    group(box(CATALOG.width, CATALOG.height - 0.15, CATALOG.depth, wood, 0, 0.15 + (CATALOG.height - 0.15) / 2)),
  );
  placeModel(
    d,
    OFFICE_ASSETS.plant,
    PLANT_SLOTS.map((p, i) => ({ x: p.x, y: 0, z: p.z, rotY: i * 1.7 })),
    { w: PLANT.width, h: PLANT.height, d: PLANT.width },
    () => {
      const pot = new THREE.Mesh(d.trackGeo(new THREE.CylinderGeometry(0.24, 0.18, 0.4, 16)), d.brass);
      pot.position.y = 0.2;
      const fronds = new THREE.Mesh(d.trackGeo(new THREE.ConeGeometry(0.4, 1.1, 8)), leaf);
      fronds.position.y = 0.95;
      return group(pot, fronds);
    },
  );
  placeModel(
    d,
    OFFICE_ASSETS.deskSet,
    d.benches.map((b) => ({ x: b.width / 2 - DESK_SET.width / 2 - 0.06, y: DESK_SET.topY, z: 0.12, rotY: -0.35 })),
    { w: DESK_SET.width, h: DESK_SET.height, d: DESK_SET.depth },
    () => {
      const shade = box(0.16, 0.05, 0.08, mat(0x1f6b3a, 0.3, 0.2), 0, 0.3, 0);
      return group(box(0.04, 0.28, 0.04, d.brass, 0, 0.14), shade);
    },
    d.benches.map((b) => b.group),
  );

  // ---------- Living motion ----------
  const gears = buildGearTrains(d, iron);
  buildDeskLampGlow(d, glowTex);
  const board = buildStatusBoard(d, iron);
  const tube = buildMessageTube(d);
  const motes = dark ? buildDustMotes(d, glowTex) : null;
  const prevBeacons = new Map<string, StationDescriptor["beacon"]>();

  return {
    update(t, dt, model, camera) {
      // Pieces on the entrance wall and the ceiling face into the hall: hide them while the camera is outside it.
      door.visible = camera.position.z < HALL.zFront - 0.05;
      coffers.visible = camera.position.y < HALL.height - 0.05;

      const speed = wallGearSpeed(model.escapement.rpm) * (model.escapement.swapping ? Math.sin(t * 4) : 1);
      for (const g of gears) g.mesh.rotation.z += speed * g.ratio * dt;

      board.update(t, model.stations, model.gearTrain.boardLine);
      for (const id of newlyBusyStations(model.stations, prevBeacons)) {
        const st = model.stations.find((s) => s.id === id);
        if (st) tube.launch(st, t);
      }
      tube.update(t);
      motes?.update(t);
    },
  };
}

/** Pool of lamplight on each bench top under its banker's lamp. */
function buildDeskLampGlow(d: FurnishingDeps, glowTex: THREE.Texture): void {
  const geo = d.trackGeo(new THREE.PlaneGeometry(0.8, 0.6));
  const mat = d.trackMat(
    new THREE.MeshBasicMaterial({ map: glowTex, color: 0xffd08a, transparent: true, opacity: d.theme === "paper" ? 0.12 : 0.4, blending: THREE.AdditiveBlending, depthWrite: false }),
  );
  for (const b of d.benches) {
    const pool = new THREE.Mesh(geo, mat);
    pool.rotation.x = -Math.PI / 2;
    pool.position.set(b.width / 2 - 0.36, DESK_SET.topY + 0.012, 0.12);
    b.group.add(pool);
  }
}

// ---------- Windows ----------

/** Outline of an arched window: a rectangle topped by a semicircle, bottom at y = 0, centred on x. */
function archShape(width: number, height: number, inset = 0): THREE.Shape {
  const r = width / 2 - inset;
  const springY = height - width / 2; // where the arch starts
  const s = new THREE.Shape();
  s.moveTo(-r, inset);
  s.lineTo(r, inset);
  s.lineTo(r, springY);
  s.absarc(0, springY, r, 0, Math.PI, false);
  s.lineTo(-r, inset);
  return s;
}

function buildWindows(d: FurnishingDeps, wood: THREE.Material, woodDark: THREE.Material, glowTex: THREE.Texture): void {
  const dark = d.theme !== "paper";
  const halfW = HALL.width / 2;
  const casing = 0.1;
  const viewMat = d.trackMat(new THREE.MeshBasicMaterial({ color: dark ? 0x9fb4d0 : 0xc8d4e4 }));
  void loadOfficeTexture(OFFICE_ASSETS.windowView, 1, 1, d.maxAnisotropy).then((tex) => {
    if (!tex || !d.alive()) return;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    viewMat.map = d.trackTex(tex);
    viewMat.color.setHex(dark ? 0xd4dbe6 : 0xffffff);
    viewMat.needsUpdate = true;
  });
  const glassMat = d.trackMat(
    new THREE.MeshStandardMaterial({ color: 0xbfd2dc, roughness: 0.05, metalness: 0.6, transparent: true, opacity: 0.12, depthWrite: false }),
  );
  const spillMat = d.trackMat(
    new THREE.MeshBasicMaterial({ map: glowTex, color: 0x6f8fc4, transparent: true, opacity: dark ? 0.22 : 0.07, blending: THREE.AdditiveBlending, depthWrite: false }),
  );

  // View plane with UVs spanning the arch's bounding box (so the painting is not cropped by the curve).
  const viewGeo = d.trackGeo(new THREE.ShapeGeometry(archShape(WINDOW.width, WINDOW.height, casing), 24));
  const pos = viewGeo.attributes["position"] as THREE.BufferAttribute;
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    uv[i * 2] = pos.getX(i) / WINDOW.width + 0.5;
    uv[i * 2 + 1] = pos.getY(i) / WINDOW.height;
  }
  viewGeo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  const glassGeo = d.trackGeo(new THREE.ShapeGeometry(archShape(WINDOW.width, WINDOW.height, casing), 24));

  // Walnut casing: the arch outline with the opening cut out, extruded slightly proud of the wall.
  const frameShape = archShape(WINDOW.width + casing * 2, WINDOW.height + casing);
  frameShape.holes.push(archShape(WINDOW.width, WINDOW.height, casing) as unknown as THREE.Path);
  const frameGeo = d.trackGeo(new THREE.ExtrudeGeometry(frameShape, { depth: 0.08, bevelEnabled: true, bevelSize: 0.012, bevelThickness: 0.012, bevelSegments: 1, curveSegments: 24 }));

  const innerW = WINDOW.width - casing * 2;
  const springY = WINDOW.height - WINDOW.width / 2;
  for (const w of WINDOW_SLOTS) {
    const g = new THREE.Group();
    g.position.set(w.side * (halfW - 0.015), WINDOW.sillY, w.z);
    g.rotation.y = w.side < 0 ? Math.PI / 2 : -Math.PI / 2; // local +z faces the aisle
    d.scene.add(g);

    const view = new THREE.Mesh(viewGeo, viewMat);
    view.position.z = 0.004;
    const glass = new THREE.Mesh(glassGeo, glassMat);
    glass.position.z = 0.03;
    glass.renderOrder = 2;
    const frame = new THREE.Mesh(frameGeo, wood);
    frame.position.y = -casing;
    g.add(view, glass, frame);

    // Brass glazing bars: a centre mullion, two transoms and three radial bars in the arch.
    const bar = (len: number, x: number, y: number, rotZ = 0) => {
      const m = new THREE.Mesh(d.trackGeo(new THREE.BoxGeometry(0.025, len, 0.025)), d.brass);
      m.position.set(x, y, 0.04);
      m.rotation.z = rotZ;
      g.add(m);
    };
    bar(springY - casing, 0, casing + (springY - casing) / 2);
    for (const y of [casing + (springY - casing) / 3, casing + ((springY - casing) * 2) / 3]) bar(innerW, 0, y, Math.PI / 2);
    for (const a of [Math.PI / 4, Math.PI / 2, (Math.PI * 3) / 4]) {
      const r = innerW / 2;
      bar(r, (Math.cos(a) * r) / 2, springY + (Math.sin(a) * r) / 2, a - Math.PI / 2);
    }
    const sill = new THREE.Mesh(d.trackGeo(new THREE.BoxGeometry(WINDOW.width + 0.3, 0.06, 0.2)), woodDark);
    sill.position.set(0, -casing - 0.03, 0.08);
    g.add(sill);

    // A faint cool patch of "evening light" on the floor in front of the window.
    const spill = new THREE.Mesh(d.trackGeo(new THREE.PlaneGeometry(WINDOW.width * 1.6, 2.8)), spillMat);
    spill.rotation.x = -Math.PI / 2;
    spill.position.set(w.side * (halfW - 1.15), 0.009, w.z);
    d.scene.add(spill);
  }
}

// ---------- Wall gear trains ----------

function gearShape(pitchR: number, teeth: number, toothH: number): THREE.Shape {
  const s = new THREE.Shape();
  const step = (Math.PI * 2) / teeth;
  for (let i = 0; i < teeth; i++) {
    const a = i * step;
    const pts: [number, number][] = [
      [pitchR - toothH / 2, a],
      [pitchR + toothH / 2, a + step * 0.15],
      [pitchR + toothH / 2, a + step * 0.45],
      [pitchR - toothH / 2, a + step * 0.6],
    ];
    pts.forEach(([r, ang], k) => {
      const x = Math.cos(ang) * r;
      const y = Math.sin(ang) * r;
      if (i === 0 && k === 0) s.moveTo(x, y);
      else s.lineTo(x, y);
    });
  }
  s.closePath();
  const hole = new THREE.Path();
  hole.absarc(0, 0, pitchR * 0.22, 0, Math.PI * 2, true);
  s.holes.push(hole);
  // Spoke windows lighten the big gears.
  if (teeth >= 14) {
    for (let k = 0; k < 5; k++) {
      const a0 = (k / 5) * Math.PI * 2 + 0.15;
      const w = new THREE.Path();
      w.absarc(0, 0, pitchR * 0.68, a0, a0 + 0.85, false);
      w.absarc(0, 0, pitchR * 0.36, a0 + 0.85, a0, true);
      s.holes.push(w);
    }
  }
  return s;
}

function buildGearTrains(d: FurnishingDeps, iron: THREE.Material): { mesh: THREE.Mesh; ratio: number }[] {
  const out: { mesh: THREE.Mesh; ratio: number }[] = [];
  const specs = [
    { r: 0.42, teeth: 24 },
    { r: 0.26, teeth: 15 },
    { r: 0.16, teeth: 9 },
  ] as const;
  const geos = specs.map((s) =>
    d.trackGeo(new THREE.ExtrudeGeometry(gearShape(s.r, s.teeth, 0.06), { depth: 0.035, bevelEnabled: true, bevelSize: 0.006, bevelThickness: 0.006, bevelSegments: 1, curveSegments: 8 })),
  );
  const hubGeo = d.trackGeo(new THREE.CylinderGeometry(0.05, 0.05, 0.09, 16));
  for (const c of GEAR_CLUSTERS) {
    const mirror = c.x > 0 ? -1 : 1; // the right cluster is a mirror image, so both lean toward the centre
    const big = specs[0];
    const mid = specs[1];
    const small = specs[2];
    const midAngle = 0.6;
    const smallAngle = Math.PI + 0.35;
    const place = (i: 0 | 1 | 2, x: number, y: number, ratio: number, phase: number) => {
      const m = new THREE.Mesh(geos[i]!, d.brass);
      m.position.set(c.x + x, c.y + y, HALL.zBack + 0.07);
      m.rotation.z = phase;
      d.scene.add(m);
      const hub = new THREE.Mesh(hubGeo, iron);
      hub.rotation.x = Math.PI / 2;
      hub.position.set(c.x + x, c.y + y, HALL.zBack + 0.1);
      d.scene.add(hub);
      out.push({ mesh: m, ratio });
    };
    // Meshing gears turn the other way, faster by the tooth ratio.
    place(0, 0, 0, mirror, 0);
    place(1, mirror * Math.cos(midAngle) * (big.r + mid.r), Math.sin(midAngle) * (big.r + mid.r), -mirror * (big.teeth / mid.teeth), 0.21);
    place(2, mirror * Math.cos(smallAngle) * (big.r + small.r), Math.sin(smallAngle) * (big.r + small.r), -mirror * (big.teeth / small.teeth), 0.35);
  }
  return out;
}

// ---------- Split-flap status board ----------

function buildStatusBoard(
  d: FurnishingDeps,
  iron: THREE.Material,
): { update(t: number, stations: readonly StationDescriptor[], leadLine: string | null): void } {
  const CELLS = STATUS_BOARD.cells;
  const cellW = 26;
  const H = 72;
  const canvas = document.createElement("canvas");
  canvas.width = CELLS * cellW;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  const tex = d.trackTex(new THREE.CanvasTexture(canvas));
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, d.maxAnisotropy);
  const face = new THREE.Mesh(d.trackGeo(new THREE.PlaneGeometry(STATUS_BOARD.width, STATUS_BOARD.height)), d.trackMat(new THREE.MeshBasicMaterial({ map: tex })));
  face.position.set(0, STATUS_BOARD.y, HALL.zBack + 0.08);
  d.scene.add(face);
  const frame = new THREE.Mesh(d.trackGeo(new THREE.BoxGeometry(STATUS_BOARD.width + 0.12, STATUS_BOARD.height + 0.1, 0.06)), iron);
  frame.position.set(0, STATUS_BOARD.y, HALL.zBack + 0.045);
  d.scene.add(frame);
  for (const sy of [-1, 1]) {
    const rail = new THREE.Mesh(d.trackGeo(new THREE.BoxGeometry(STATUS_BOARD.width + 0.14, 0.02, 0.07)), d.brass);
    rail.position.set(0, STATUS_BOARD.y + sy * (STATUS_BOARD.height / 2 + 0.05), HALL.zBack + 0.05);
    d.scene.add(rail);
  }

  const FLAP = " ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789·…";
  let shown = "";
  let target = boardCells("", CELLS);
  let flipStart = -1;
  let linesFor: readonly StationDescriptor[] | null = null;
  let linesLead: string | null = null;
  let lines: string[] = [];
  const paint = (text: string) => {
    if (!ctx) return;
    ctx.fillStyle = "#0b0d0e";
    ctx.fillRect(0, 0, canvas.width, H);
    ctx.font = `700 ${Math.round(H * 0.56)}px ui-monospace, Consolas, monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (let i = 0; i < CELLS; i++) {
      const x = i * cellW;
      ctx.fillStyle = "#1a1e20";
      ctx.fillRect(x + 1.5, 4, cellW - 3, H - 8);
      ctx.fillStyle = "#f1e6cf";
      ctx.fillText(text[i] ?? " ", x + cellW / 2, H / 2 + 1);
      ctx.fillStyle = "rgba(0,0,0,0.55)"; // the hinge line across each flap
      ctx.fillRect(x + 1.5, H / 2 - 0.75, cellW - 3, 1.5);
    }
    tex.needsUpdate = true;
  };
  paint(target);

  return {
    update(t, stations, leadLine) {
      // The scene model only changes on state updates: rebuild the board's lines then, not every frame.
      if (stations !== linesFor || leadLine !== linesLead) {
        linesFor = stations;
        linesLead = leadLine;
        lines = statusBoardLines(stations, leadLine);
      }
      const next = boardCells(boardLineAt(lines, t), CELLS);
      if (next !== target) {
        target = next;
        flipStart = t;
      }
      if (flipStart < 0) return;
      // Each cell flips through a few random characters, settling left to right over ~0.7 s.
      const elapsed = t - flipStart;
      let text = "";
      let settled = true;
      for (let i = 0; i < CELLS; i++) {
        const done = elapsed > 0.25 + i * 0.009;
        if (done || target[i] === shown[i]) text += target[i];
        else {
          settled = false;
          text += FLAP[Math.floor((t * 30 + i * 7) % FLAP.length)];
        }
      }
      paint(text);
      if (settled) {
        shown = target;
        flipStart = -1;
      }
    },
  };
}

// ---------- Pneumatic message tube ----------

function buildMessageTube(d: FurnishingDeps): { launch(st: StationDescriptor, t: number): void; update(t: number): void } {
  const halfW = HALL.width / 2;
  const len = TUBE.zEnd - TUBE.zStart;
  const tubeGeo = d.trackGeo(new THREE.CylinderGeometry(TUBE.radius, TUBE.radius, len, 12, 1, true));
  const glass = d.trackMat(
    new THREE.MeshStandardMaterial({ color: 0xc9a86a, roughness: 0.25, metalness: 0.75, transparent: true, opacity: 0.55, depthWrite: false }),
  );
  const bracketGeo = d.trackGeo(new THREE.BoxGeometry(0.3, 0.035, 0.06));
  for (const sx of [-1, 1]) {
    const x = sx * (halfW - TUBE.inset);
    const tube = new THREE.Mesh(tubeGeo, glass);
    tube.rotation.x = Math.PI / 2;
    tube.position.set(x, TUBE.y, (TUBE.zStart + TUBE.zEnd) / 2);
    tube.renderOrder = 2;
    d.scene.add(tube);
    for (let z = TUBE.zStart + 0.4; z < TUBE.zEnd; z += 2) {
      const b = new THREE.Mesh(bracketGeo, d.brass);
      b.position.set(sx * (halfW - TUBE.inset / 2), TUBE.y, z);
      d.scene.add(b);
    }
  }
  const capsuleGeo = d.trackGeo(new THREE.CapsuleGeometry(TUBE.radius * 0.7, 0.12, 4, 10));
  const capsuleMat = d.trackMat(new THREE.MeshStandardMaterial({ color: 0xd9b56a, emissive: 0xffc46b, emissiveIntensity: 0.6, roughness: 0.3, metalness: 0.8 }));
  const flights: { mesh: THREE.Mesh; start: number; x: number; zTo: number }[] = [];

  return {
    launch(st, t) {
      if (flights.length >= 6) return;
      const mesh = new THREE.Mesh(capsuleGeo, capsuleMat);
      mesh.rotation.x = Math.PI / 2;
      d.scene.add(mesh);
      const side = st.position.x < 0 ? -1 : 1;
      flights.push({ mesh, start: t, x: side * (halfW - TUBE.inset), zTo: Math.min(TUBE.zEnd, Math.max(TUBE.zStart, st.position.z)) });
    },
    update(t) {
      for (let i = flights.length - 1; i >= 0; i--) {
        const f = flights[i]!;
        const p = capsuleProgress(t - f.start);
        if (p === null) {
          d.scene.remove(f.mesh);
          flights.splice(i, 1);
          continue;
        }
        f.mesh.position.set(f.x, TUBE.y, TUBE.zStart + (f.zTo - TUBE.zStart) * p);
      }
    },
  };
}

// ---------- Dust motes in the aisle light ----------

function buildDustMotes(d: FurnishingDeps, glowTex: THREE.Texture): { update(t: number): void } {
  const COUNT = 240;
  const base = new Float32Array(COUNT * 3);
  const positions = new Float32Array(COUNT * 3);
  const colors = new Float32Array(COUNT * 3);
  const light = new THREE.Color(d.lightColor);
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < COUNT; i++) {
    const x = (rand() - 0.5) * 3.2;
    const y = 0.4 + rand() * 3.3;
    const z = -5 + rand() * 10.5;
    base.set([x, y, z], i * 3);
    // Brightest inside the cones of the aisle spotlights, nearly invisible between them.
    const near = Math.min(...AISLE_POOL_Z.map((p) => Math.abs(p - z)));
    const k = Math.max(0.08, 1 - near / 1.6) * (1 - Math.abs(x) / 2.2);
    colors.set([light.r * k, light.g * k, light.b * k], i * 3);
  }
  const geo = d.trackGeo(new THREE.BufferGeometry());
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  const points = new THREE.Points(
    geo,
    d.trackMat(// A round soft sprite: plain points are squares, which show up as hard white tiles when the camera is close.
    new THREE.PointsMaterial({ size: 0.035, map: glowTex, vertexColors: true, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false })),
  );
  points.frustumCulled = false;
  d.scene.add(points);
  return {
    update(t) {
      for (let i = 0; i < COUNT; i++) {
        const o = i * 3;
        const ph = i * 0.37;
        positions[o] = base[o]! + Math.sin(t * 0.13 + ph) * 0.18;
        positions[o + 1] = base[o + 1]! + Math.sin(t * 0.09 + ph * 1.3) * 0.25;
        positions[o + 2] = base[o + 2]! + Math.cos(t * 0.11 + ph) * 0.18;
      }
      (geo.attributes["position"] as THREE.BufferAttribute).needsUpdate = true;
    },
  };
}
