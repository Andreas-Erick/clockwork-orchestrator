import * as THREE from "three";
import { CLOCK, CLOCK_SLOT, HALL, RUNNER, WALL_ART, framedSize, type ArtworkId, type WallArtSlot } from "../lib/hall-layout.ts";
import { OFFICE_ASSETS, fitToBox, loadOfficeGlb, loadOfficeTexture, officeArtUrl } from "./office-scene.ts";

/**
 * Hall furnishings: an aisle runner, a working grandfather clock and framed paintings.
 * Each piece is first drawn procedurally (canvas textures + primitives) and then upgraded to its
 * Higgsfield-generated asset when that loads: carpet and painting textures, the carved grandfather-clock
 * and gilt-frame models. The clock keeps a live dial and pendulum on top of the model, so it still
 * tells the real time. Geometry, materials and textures go through the
 * scene's trackers, so the floor's unmount cleanup disposes them with everything else.
 */

export interface DecorDeps {
  readonly scene: THREE.Scene;
  readonly theme: "graphite" | "walnut" | "paper";
  readonly brass: THREE.Material;
  readonly maxAnisotropy: number;
  readonly trackGeo: <T extends THREE.BufferGeometry>(g: T) => T;
  readonly trackMat: <T extends THREE.Material>(m: T) => T;
  readonly trackTex: <T extends THREE.Texture>(t: T) => T;
  /** False once the scene was torn down: late asset loads must not touch it. */
  readonly alive: () => boolean;
}

export interface HallDecor {
  /** Swings the pendulum and sets the clock hands to the local time. Call once per rendered frame. */
  update(t: number, now?: Date): void;
}

/** Small deterministic PRNG so the paintings and carpet wool look the same on every launch. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = a;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return [c, c.getContext("2d")!];
}

/** Gear outline with square-ish teeth, used by the carpet medallions and several paintings. */
function gearPath(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, teeth: number, toothH: number): void {
  ctx.beginPath();
  for (let i = 0; i < teeth; i++) {
    const a0 = (i / teeth) * Math.PI * 2;
    const step = (Math.PI * 2) / teeth;
    const pts: [number, number][] = [
      [a0, r],
      [a0 + step * 0.12, r + toothH],
      [a0 + step * 0.45, r + toothH],
      [a0 + step * 0.57, r],
    ];
    for (const [k, [a, rr]] of pts.entries()) {
      const x = cx + Math.cos(a) * rr;
      const y = cy + Math.sin(a) * rr;
      if (i === 0 && k === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
  }
  ctx.closePath();
}

/** Soft, irregular brush dabs: gives flat canvas fills a painted / woven surface. */
function texture(ctx: CanvasRenderingContext2D, w: number, h: number, rand: () => number, count: number, colors: readonly string[], size: number, alpha: number): void {
  ctx.save();
  ctx.globalAlpha = alpha;
  for (let i = 0; i < count; i++) {
    ctx.fillStyle = colors[Math.floor(rand() * colors.length)]!;
    const x = rand() * w;
    const y = rand() * h;
    ctx.beginPath();
    ctx.ellipse(x, y, size * (0.4 + rand()), size * (0.2 + rand() * 0.5), rand() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

// ---------------------------------------------------------------------------------------------
// Carpet
// ---------------------------------------------------------------------------------------------

const CARPET_COLORS = {
  graphite: { field: "#4a1d1c", fieldDeep: "#36120f", border: "#1d3436", motif: "#c99a4b", line: "#e0bb6a", wool: ["#5a2522", "#3c1513", "#64302a"] },
  walnut: { field: "#3d2a5a", fieldDeep: "#2a1c40", border: "#4a1d1c", motif: "#d9a957", line: "#f0c96e", wool: ["#4a3468", "#2f2047", "#574076"] },
  paper: { field: "#7d8b6c", fieldDeep: "#66735a", border: "#b9a98a", motif: "#efe4c8", line: "#8a6a3a", wool: ["#8a977a", "#707d61", "#95a185"] },
} as const;

/** One 2.4 m × 4.8 m repeat of the runner: side borders, a gear medallion and corner lozenges. */
function paintCarpetTile(theme: DecorDeps["theme"]): HTMLCanvasElement {
  const col = CARPET_COLORS[theme];
  const W = 512;
  const H = 1024;
  const [c, ctx] = canvas(W, H);
  const rand = rng(7);
  ctx.fillStyle = col.field;
  ctx.fillRect(0, 0, W, H);
  // Field: a lattice of small diamonds.
  ctx.strokeStyle = col.fieldDeep;
  ctx.lineWidth = 3;
  for (let y = -64; y < H + 64; y += 64) {
    for (let x = 64; x < W - 32; x += 64) {
      ctx.beginPath();
      ctx.moveTo(x, y - 18);
      ctx.lineTo(x + 18, y);
      ctx.lineTo(x, y + 18);
      ctx.lineTo(x - 18, y);
      ctx.closePath();
      ctx.stroke();
    }
  }
  // Central medallion: a brass gear rosette on a deep lozenge.
  const cx = W / 2;
  const cy = H / 2;
  ctx.fillStyle = col.fieldDeep;
  ctx.beginPath();
  ctx.moveTo(cx, cy - 300);
  ctx.lineTo(cx + 170, cy);
  ctx.lineTo(cx, cy + 300);
  ctx.lineTo(cx - 170, cy);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = col.line;
  ctx.lineWidth = 4;
  ctx.stroke();
  ctx.fillStyle = col.motif;
  gearPath(ctx, cx, cy, 78, 16, 16);
  ctx.fill();
  ctx.fillStyle = col.fieldDeep;
  ctx.beginPath();
  ctx.arc(cx, cy, 52, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = col.motif;
  ctx.lineWidth = 6;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * 14, cy + Math.sin(a) * 14);
    ctx.lineTo(cx + Math.cos(a) * 50, cy + Math.sin(a) * 50);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.arc(cx, cy, 14, 0, Math.PI * 2);
  ctx.fillStyle = col.motif;
  ctx.fill();
  // Small gears where the tiles meet, so the repeat reads as one continuous runner.
  for (const y of [0, H]) {
    ctx.fillStyle = col.motif;
    gearPath(ctx, cx, y, 34, 10, 9);
    ctx.fill();
    ctx.fillStyle = col.field;
    ctx.beginPath();
    ctx.arc(cx, y, 16, 0, Math.PI * 2);
    ctx.fill();
  }
  // Borders down both long edges: a dark band between two brass guard lines, with a running motif.
  const bw = 58;
  for (const side of [0, 1]) {
    const x0 = side === 0 ? 0 : W - bw;
    ctx.fillStyle = col.border;
    ctx.fillRect(x0, 0, bw, H);
    ctx.fillStyle = col.line;
    ctx.fillRect(side === 0 ? bw - 6 : W - bw, 0, 6, H);
    ctx.fillRect(side === 0 ? 8 : W - 14, 0, 6, H);
    ctx.fillStyle = col.motif;
    for (let y = 32; y < H; y += 64) {
      ctx.beginPath();
      ctx.arc(x0 + bw / 2, y, 9, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  // Wool: thousands of tiny fibres break up the flat fills.
  texture(ctx, W, H, rand, 9000, col.wool, 2.2, 0.35);
  return c;
}

function buildRunner(d: DecorDeps): void {
  const length = RUNNER.zStart - RUNNER.zEnd;
  const tex = d.trackTex(new THREE.CanvasTexture(paintCarpetTile(d.theme)));
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1, length / 4.8);
  tex.anisotropy = Math.min(8, d.maxAnisotropy); // seen at a grazing angle from the entrance
  const mat = d.trackMat(
    new THREE.MeshStandardMaterial({
      map: tex,
      roughness: 0.96,
      metalness: 0,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }),
  );
  // Generated rug (Higgsfield). Mirrored repeat makes every tile seam continuous without a seamless source.
  void loadOfficeTexture(OFFICE_ASSETS.carpet, 1, 1, d.maxAnisotropy).then((rug) => {
    if (!d.alive() || !rug) return;
    d.trackTex(rug);
    const img = rug.image as { width: number; height: number };
    const tileLength = RUNNER.width * (img.height / img.width);
    rug.wrapS = THREE.ClampToEdgeWrapping;
    rug.wrapT = THREE.MirroredRepeatWrapping;
    rug.repeat.set(1, length / tileLength);
    rug.needsUpdate = true;
    mat.map = rug;
    mat.needsUpdate = true;
  });
  const runner = new THREE.Mesh(d.trackGeo(new THREE.PlaneGeometry(RUNNER.width, length)), mat);
  runner.rotation.x = -Math.PI / 2;
  runner.position.set(0, 0.008, (RUNNER.zStart + RUNNER.zEnd) / 2);
  d.scene.add(runner);
  // Brass stair-rod style bars hold the two ends down.
  const rodGeo = d.trackGeo(new THREE.CylinderGeometry(0.012, 0.012, RUNNER.width + 0.08, 10));
  for (const z of [RUNNER.zStart, RUNNER.zEnd + 0.03]) {
    const rod = new THREE.Mesh(rodGeo, d.brass);
    rod.rotation.z = Math.PI / 2;
    rod.position.set(0, 0.014, z);
    d.scene.add(rod);
  }
}

// ---------------------------------------------------------------------------------------------
// Grandfather clock
// ---------------------------------------------------------------------------------------------

function paintDial(theme: DecorDeps["theme"]): HTMLCanvasElement {
  const S = 512;
  const [c, ctx] = canvas(S, S);
  const r = S / 2;
  ctx.fillStyle = theme === "paper" ? "#f6efdd" : "#efe4c6";
  ctx.beginPath();
  ctx.arc(r, r, r, 0, Math.PI * 2);
  ctx.fill();
  // Aged-enamel vignette.
  const g = ctx.createRadialGradient(r, r, r * 0.2, r, r, r);
  g.addColorStop(0, "rgba(0,0,0,0)");
  g.addColorStop(1, "rgba(90,60,20,0.28)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  ctx.strokeStyle = "#2a1d12";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(r, r, r * 0.9, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(r, r, r * 0.8, 0, Math.PI * 2);
  ctx.stroke();
  for (let i = 0; i < 60; i++) {
    const a = (i / 60) * Math.PI * 2;
    const inner = i % 5 === 0 ? r * 0.8 : r * 0.85;
    ctx.lineWidth = i % 5 === 0 ? 5 : 2;
    ctx.beginPath();
    ctx.moveTo(r + Math.cos(a) * inner, r + Math.sin(a) * inner);
    ctx.lineTo(r + Math.cos(a) * r * 0.9, r + Math.sin(a) * r * 0.9);
    ctx.stroke();
  }
  const numerals = ["XII", "I", "II", "III", "IIII", "V", "VI", "VII", "VIII", "IX", "X", "XI"];
  ctx.fillStyle = "#1f150d";
  ctx.font = "600 40px Georgia, 'Times New Roman', serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  numerals.forEach((n, i) => {
    const a = (i / 12) * Math.PI * 2 - Math.PI / 2;
    ctx.save();
    ctx.translate(r + Math.cos(a) * r * 0.66, r + Math.sin(a) * r * 0.66);
    ctx.rotate(a + Math.PI / 2);
    ctx.fillText(n, 0, 0);
    ctx.restore();
  });
  ctx.font = "italic 22px Georgia, serif";
  ctx.fillText("Clockwork", r, r - r * 0.32);
  ctx.font = "15px Georgia, serif";
  ctx.fillText("LOCAL · 1887", r, r + r * 0.34);
  return c;
}

interface ClockParts {
  readonly pendulum: THREE.Object3D;
  readonly hour: THREE.Object3D;
  readonly minute: THREE.Object3D;
  readonly second: THREE.Object3D;
}

/** Where the moving parts sit on a clock case, in the clock's local space (front = +z, floor = y 0). */
interface MovementSpec {
  readonly dialY: number;
  readonly dialR: number;
  readonly dialZ: number;
  readonly pivotY: number;
  readonly rodLength: number;
  readonly bobR: number;
  readonly pendulumZ: number;
  readonly weights: { readonly x: number; readonly y: number; readonly z: number; readonly r: number; readonly h: number };
}

/** Dial, bezel, live hands and the swinging pendulum with its two weights. Shared by both clock cases. */
function buildMovement(d: DecorDeps, parent: THREE.Object3D, spec: MovementSpec): ClockParts {
  const dark = d.theme !== "paper";
  const handMat = d.trackMat(new THREE.MeshStandardMaterial({ color: 0x15100c, roughness: 0.4, metalness: 0.6 }));
  const secondMat = d.trackMat(new THREE.MeshStandardMaterial({ color: 0x8a2a1f, roughness: 0.4, metalness: 0.3 }));
  const dialTex = d.trackTex(new THREE.CanvasTexture(paintDial(d.theme)));
  dialTex.colorSpace = THREE.SRGBColorSpace;
  const dial = new THREE.Mesh(
    d.trackGeo(new THREE.CircleGeometry(spec.dialR, 48)),
    d.trackMat(
      new THREE.MeshStandardMaterial({
        map: dialTex,
        roughness: 0.6,
        emissive: 0xffffff,
        emissiveMap: dialTex,
        emissiveIntensity: dark ? 0.32 : 0.05, // reads in the dim hall without a real light
      }),
    ),
  );
  dial.position.set(0, spec.dialY, spec.dialZ);
  parent.add(dial);
  const bezel = new THREE.Mesh(d.trackGeo(new THREE.TorusGeometry(spec.dialR + 0.006, spec.dialR * 0.055, 10, 48)), d.brass);
  bezel.position.set(0, spec.dialY, spec.dialZ + 0.003);
  parent.add(bezel);

  // Hands pivot at the dial centre; each is a thin bar offset so it rotates about one end.
  const hand = (lengthFrac: number, width: number, z: number, mat: THREE.Material) => {
    const length = spec.dialR * lengthFrac;
    const pivot = new THREE.Group();
    pivot.position.set(0, spec.dialY, spec.dialZ + z);
    const bar = new THREE.Mesh(d.trackGeo(new THREE.BoxGeometry(width, length, 0.004)), mat);
    bar.position.y = length / 2 - spec.dialR * 0.09;
    pivot.add(bar);
    parent.add(pivot);
    return pivot;
  };
  const hour = hand(0.56, spec.dialR * 0.065, 0.006, handMat);
  const minute = hand(0.82, spec.dialR * 0.042, 0.011, handMat);
  const second = hand(0.78, spec.dialR * 0.02, 0.016, secondMat);
  const cap = new THREE.Mesh(d.trackGeo(new THREE.CylinderGeometry(spec.dialR * 0.055, spec.dialR * 0.055, 0.01, 16)), d.brass);
  cap.rotation.x = Math.PI / 2;
  cap.position.set(0, spec.dialY, spec.dialZ + 0.02);
  parent.add(cap);

  // Seconds pendulum (2 s period): rod and lenticular bob hanging from the top of the trunk.
  const pendulum = new THREE.Group();
  pendulum.position.set(0, spec.pivotY, spec.pendulumZ);
  parent.add(pendulum);
  const rod = new THREE.Mesh(d.trackGeo(new THREE.BoxGeometry(0.012, spec.rodLength, 0.006)), d.brass);
  rod.position.y = -spec.rodLength / 2;
  pendulum.add(rod);
  const bob = new THREE.Mesh(d.trackGeo(new THREE.CylinderGeometry(spec.bobR, spec.bobR, 0.022, 32)), d.brass);
  bob.rotation.x = Math.PI / 2;
  bob.position.y = -spec.rodLength;
  pendulum.add(bob);
  // Two driving weights on their chains, still (the clock is wound).
  const w = spec.weights;
  for (const sx of [-1, 1]) {
    const weight = new THREE.Mesh(d.trackGeo(new THREE.CylinderGeometry(w.r, w.r, w.h, 20)), d.brass);
    weight.position.set(sx * w.x, w.y, w.z);
    parent.add(weight);
    const chainLen = Math.max(0.05, spec.pivotY - (w.y + w.h / 2));
    const chain = new THREE.Mesh(d.trackGeo(new THREE.BoxGeometry(0.004, chainLen, 0.004)), d.brass);
    chain.position.set(sx * w.x, w.y + w.h / 2 + chainLen / 2, w.z);
    parent.add(chain);
  }
  return { pendulum, hour, minute, second };
}

/**
 * Placement of the live movement on the generated clock (models/grandfather_clock.glb), as fractions of its
 * height and depth, measured on the Higgsfield reference render the model was generated from.
 */
const GLB_CLOCK = {
  dialY: 0.805,
  dialR: 0.074,
  /** The hood's front face, as a fraction of the half-depth from the centre. */
  hoodFront: 0.86,
  trunkFront: 0.74,
  pivotY: 0.668,
  bobY: 0.322,
  bobR: 0.037,
  window: { y: 0.456, w: 0.13, h: 0.4 },
  weights: { x: 0.032, y: 0.517, r: 0.015, h: 0.088 },
} as const;

function buildClock(d: DecorDeps): { readonly parts: () => ClockParts } {
  const dark = d.theme !== "paper";
  const wood = d.trackMat(new THREE.MeshStandardMaterial({ color: dark ? 0x3b2416 : 0x7a5236, roughness: 0.48, metalness: 0.08 }));
  const woodDark = d.trackMat(new THREE.MeshStandardMaterial({ color: dark ? 0x24150c : 0x5a3a24, roughness: 0.55, metalness: 0.05 }));
  const velvet = d.trackMat(new THREE.MeshStandardMaterial({ color: dark ? 0x120b08 : 0x2c1d14, roughness: 1 }));
  const glass = d.trackMat(
    new THREE.MeshStandardMaterial({ color: 0x9fb8c0, roughness: 0.05, metalness: 0.4, transparent: true, opacity: 0.16, depthWrite: false }),
  );

  const clock = new THREE.Group();
  clock.position.set(CLOCK_SLOT.x, 0, CLOCK_SLOT.z);
  clock.rotation.y = CLOCK_SLOT.rotY; // local +z (the dial) faces the entrance
  d.scene.add(clock);

  // ---- Procedural case: shown until (or unless) the generated model loads. ----
  const procedural = new THREE.Group();
  clock.add(procedural);
  const box = (w: number, h: number, depth: number, x: number, y: number, z: number, mat: THREE.Material) => {
    const m = new THREE.Mesh(d.trackGeo(new THREE.BoxGeometry(w, h, depth)), mat);
    m.position.set(x, y, z);
    procedural.add(m);
    return m;
  };
  const W = CLOCK.width;
  const D = CLOCK.depth;
  box(W + 0.04, 0.08, D + 0.04, 0, 0.04, 0, woodDark);
  box(W, 0.32, D, 0, 0.24, 0, wood);
  box(W + 0.02, 0.025, D + 0.02, 0, 0.4, 0, d.brass);
  const trunkW = W - 0.12;
  const trunkD = D - 0.1;
  const trunkY0 = 0.41;
  const trunkH = 1.16;
  const trunkCy = trunkY0 + trunkH / 2;
  box(trunkW, trunkH, 0.03, 0, trunkCy, -trunkD / 2 + 0.015, wood);
  for (const sx of [-1, 1]) box(0.03, trunkH, trunkD, sx * (trunkW / 2 - 0.015), trunkCy, 0, wood);
  box(trunkW - 0.06, trunkH, 0.01, 0, trunkCy, -trunkD / 2 + 0.035, velvet);
  const doorZ = trunkD / 2;
  box(0.06, trunkH, 0.03, -(trunkW / 2 - 0.03), trunkCy, doorZ, woodDark);
  box(0.06, trunkH, 0.03, trunkW / 2 - 0.03, trunkCy, doorZ, woodDark);
  box(trunkW, 0.1, 0.03, 0, trunkY0 + 0.05, doorZ, woodDark);
  box(trunkW, 0.1, 0.03, 0, trunkY0 + trunkH - 0.05, doorZ, woodDark);
  const pane = new THREE.Mesh(d.trackGeo(new THREE.PlaneGeometry(trunkW - 0.12, trunkH - 0.2)), glass);
  pane.position.set(0, trunkCy, doorZ + 0.002);
  pane.renderOrder = 2;
  procedural.add(pane);
  box(0.018, 0.04, 0.01, trunkW / 2 - 0.03, trunkCy, doorZ + 0.02, d.brass);
  const hoodY0 = trunkY0 + trunkH;
  const hoodH = 0.56;
  box(W + 0.02, 0.03, D + 0.02, 0, hoodY0 + 0.015, 0, d.brass);
  box(W, hoodH, D, 0, hoodY0 + hoodH / 2 + 0.03, 0, wood);
  const dialY = hoodY0 + 0.03 + hoodH / 2;
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) box(0.05, 0.05, 0.006, sx * (W / 2 - 0.05), dialY + sy * (hoodH / 2 - 0.06), D / 2 + 0.003, d.brass);
  box(W + 0.06, 0.05, D + 0.06, 0, hoodY0 + hoodH + 0.055, 0, woodDark);
  box(W - 0.1, 0.09, D - 0.04, 0, hoodY0 + hoodH + 0.125, 0, wood);
  const finialGeo = d.trackGeo(new THREE.SphereGeometry(0.03, 16, 12));
  for (const sx of [-1, 0, 1]) {
    const f = new THREE.Mesh(finialGeo, d.brass);
    f.position.set(sx * (W / 2 - 0.08), hoodY0 + hoodH + 0.2, D / 2 - 0.08);
    procedural.add(f);
  }
  let parts = buildMovement(d, procedural, {
    dialY,
    dialR: 0.215,
    dialZ: D / 2 + 0.003,
    pivotY: trunkY0 + trunkH - 0.08,
    rodLength: 0.86,
    bobR: 0.075,
    pendulumZ: 0,
    weights: { x: 0.1, y: trunkY0 + trunkH - 0.36, z: -0.04, r: 0.032, h: 0.2 },
  });

  // Contact shadow so it stands on the floor rather than floating (kept for both cases).
  const shadow = new THREE.Mesh(
    d.trackGeo(new THREE.PlaneGeometry(W + 0.3, D + 0.3)),
    d.trackMat(new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: dark ? 0.3 : 0.1, depthWrite: false })),
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.006;
  clock.add(shadow);

  // ---- Generated case: the carved model, with the live dial and pendulum laid over its static ones. ----
  void loadOfficeGlb(OFFICE_ASSETS.clock).then((gltf) => {
    if (!d.alive() || !gltf) return;
    const model = gltf.scene.clone(true);
    fitToBox(model, CLOCK.width, CLOCK.height, CLOCK.depth);
    const generated = new THREE.Group();
    generated.add(model);
    const H = CLOCK.height;
    const half = CLOCK.depth / 2;
    const g = GLB_CLOCK;
    // A dark back panel and glass in the trunk window hide the model's painted pendulum behind the moving one.
    const win = new THREE.Mesh(d.trackGeo(new THREE.PlaneGeometry(g.window.w * H, g.window.h * H)), velvet);
    win.position.set(0, g.window.y * H, half * g.trunkFront + 0.004);
    generated.add(win);
    const winGlass = new THREE.Mesh(d.trackGeo(new THREE.PlaneGeometry(g.window.w * H, g.window.h * H)), glass);
    winGlass.position.set(0, g.window.y * H, half * g.trunkFront + 0.04);
    winGlass.renderOrder = 2;
    generated.add(winGlass);
    const pivotY = g.pivotY * H;
    parts = buildMovement(d, generated, {
      dialY: g.dialY * H,
      dialR: g.dialR * H,
      dialZ: half * g.hoodFront + 0.004,
      pivotY,
      rodLength: pivotY - g.bobY * H,
      bobR: g.bobR * H,
      pendulumZ: half * g.trunkFront + 0.018,
      weights: { x: g.weights.x * H, y: g.weights.y * H, z: half * g.trunkFront + 0.012, r: g.weights.r * H, h: g.weights.h * H },
    });
    clock.add(generated);
    procedural.visible = false;
  });

  return { parts: () => parts };
}

// ---------------------------------------------------------------------------------------------
// Paintings
// ---------------------------------------------------------------------------------------------

type Painter = (ctx: CanvasRenderingContext2D, w: number, h: number, rand: () => number) => void;

const PAINTERS: Record<ArtworkId, Painter> = {
  "clockwork-isles": (ctx, w, h, rand) => {
    // Aged parchment.
    const paper = ctx.createRadialGradient(w / 2, h / 2, 20, w / 2, h / 2, w * 0.7);
    paper.addColorStop(0, "#efdfb8");
    paper.addColorStop(1, "#c7a66c");
    ctx.fillStyle = paper;
    ctx.fillRect(0, 0, w, h);
    texture(ctx, w, h, rand, 600, ["#b8945a", "#e8d4a6"], 8, 0.15);
    // Three islands: jittered blobs with a shoreline hatch.
    const islands: [number, number, number][] = [
      [0.32, 0.45, 0.2],
      [0.68, 0.62, 0.14],
      [0.72, 0.28, 0.08],
    ];
    for (const [ix, iy, ir] of islands) {
      const pts: [number, number][] = [];
      for (let i = 0; i < 28; i++) {
        const a = (i / 28) * Math.PI * 2;
        const r = h * ir * (0.75 + rand() * 0.45);
        pts.push([w * ix + Math.cos(a) * r * 1.3, h * iy + Math.sin(a) * r]);
      }
      for (const [lw, color] of [
        [10, "rgba(90,120,110,0.35)"],
        [2.5, "#5a3a1a"],
      ] as const) {
        ctx.beginPath();
        pts.forEach(([x, y], k) => (k === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
        ctx.closePath();
        ctx.strokeStyle = color;
        ctx.lineWidth = lw;
        ctx.stroke();
      }
      ctx.fillStyle = "rgba(160,130,70,0.35)";
      ctx.fill();
      // A little gear "town" on each island.
      ctx.fillStyle = "#7a2a1f";
      gearPath(ctx, w * ix, h * iy, 7, 8, 3);
      ctx.fill();
    }
    // Dotted voyage line between the islands.
    ctx.setLineDash([5, 6]);
    ctx.strokeStyle = "#7a2a1f";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(w * 0.32, h * 0.45);
    ctx.quadraticCurveTo(w * 0.5, h * 0.8, w * 0.68, h * 0.62);
    ctx.quadraticCurveTo(w * 0.8, h * 0.45, w * 0.72, h * 0.28);
    ctx.stroke();
    ctx.setLineDash([]);
    // Compass rose.
    const cx = w * 0.15;
    const cy = h * 0.8;
    ctx.fillStyle = "#3b2414";
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 - Math.PI / 2;
      const len = i % 2 === 0 ? 38 : 22;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * len, cy + Math.sin(a) * len);
      ctx.lineTo(cx + Math.cos(a + 0.35) * 7, cy + Math.sin(a + 0.35) * 7);
      ctx.lineTo(cx + Math.cos(a - 0.35) * 7, cy + Math.sin(a - 0.35) * 7);
      ctx.fill();
    }
    ctx.font = "600 14px Georgia, serif";
    ctx.textAlign = "center";
    ctx.fillText("N", cx, cy - 46);
    ctx.font = "italic 26px Georgia, serif";
    ctx.fillText("The Clockwork Isles", w * 0.5, h * 0.1);
    ctx.font = "italic 13px Georgia, serif";
    ctx.fillText("surveyed MDCCCLXXXVII", w * 0.5, h * 0.1 + 20);
    ctx.textAlign = "start";
    ctx.strokeStyle = "#5a3a1a";
    ctx.lineWidth = 3;
    ctx.strokeRect(10, 10, w - 20, h - 20);
  },

  "escapement-blueprint": (ctx, w, h, rand) => {
    ctx.fillStyle = "#143b6b";
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = "rgba(255,255,255,0.08)";
    ctx.lineWidth = 1;
    for (let x = 0; x < w; x += 16) (ctx.beginPath(), ctx.moveTo(x, 0), ctx.lineTo(x, h), ctx.stroke());
    for (let y = 0; y < h; y += 16) (ctx.beginPath(), ctx.moveTo(0, y), ctx.lineTo(w, y), ctx.stroke());
    ctx.strokeStyle = "#e8f1ff";
    ctx.lineWidth = 2.5;
    // Escape wheel with raked teeth.
    const cx = w * 0.38;
    const cy = h * 0.58;
    const r = h * 0.3;
    ctx.beginPath();
    for (let i = 0; i < 30; i++) {
      const a = (i / 30) * Math.PI * 2;
      const a2 = a + (Math.PI * 2) / 30;
      ctx.moveTo(cx + Math.cos(a) * r * 0.86, cy + Math.sin(a) * r * 0.86);
      ctx.lineTo(cx + Math.cos(a + 0.05) * r, cy + Math.sin(a + 0.05) * r);
      ctx.lineTo(cx + Math.cos(a2) * r * 0.86, cy + Math.sin(a2) * r * 0.86);
    }
    ctx.stroke();
    for (const rr of [0.7, 0.18, 0.06]) (ctx.beginPath(), ctx.arc(cx, cy, r * rr, 0, Math.PI * 2), ctx.stroke());
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + 0.4;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r * 0.18, cy + Math.sin(a) * r * 0.18);
      ctx.lineTo(cx + Math.cos(a) * r * 0.7, cy + Math.sin(a) * r * 0.7);
      ctx.stroke();
    }
    // Anchor (pallet fork) above the wheel.
    const ax = cx;
    const ay = cy - r * 1.12;
    ctx.beginPath();
    ctx.arc(ax, ay, 8, 0, Math.PI * 2);
    ctx.moveTo(ax, ay);
    ctx.lineTo(ax - r * 0.6, ay + r * 0.42);
    ctx.lineTo(ax - r * 0.52, ay + r * 0.55);
    ctx.moveTo(ax, ay);
    ctx.lineTo(ax + r * 0.6, ay + r * 0.42);
    ctx.lineTo(ax + r * 0.5, ay + r * 0.56);
    ctx.stroke();
    // Dimension lines and annotations.
    ctx.setLineDash([6, 5]);
    ctx.beginPath();
    ctx.moveTo(cx, 20);
    ctx.lineTo(cx, h - 20);
    ctx.moveTo(30, cy);
    ctx.lineTo(w * 0.72, cy);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "#e8f1ff";
    ctx.font = "600 22px 'Courier New', monospace";
    ctx.fillText("ESCAPEMENT", w * 0.7, h * 0.18);
    ctx.font = "16px 'Courier New', monospace";
    ctx.fillText("FIG. 1 — 30 T. WHEEL", w * 0.7, h * 0.18 + 26);
    ctx.fillText("PALLET ARC 7°", w * 0.7, h * 0.18 + 48);
    ctx.fillText(`Ø ${(80 + rand() * 4).toFixed(1)} MM`, w * 0.7, h * 0.18 + 70);
    ctx.strokeRect(w * 0.68, h * 0.78, w * 0.28, h * 0.14);
    ctx.fillText("CLOCKWORK WORKS", w * 0.695, h * 0.84);
    ctx.fillText("SHEET 1 OF 3", w * 0.695, h * 0.88);
  },

  "harbour-dusk": (ctx, w, h, rand) => {
    const sky = ctx.createLinearGradient(0, 0, 0, h * 0.62);
    sky.addColorStop(0, "#2b2346");
    sky.addColorStop(0.55, "#a34a3c");
    sky.addColorStop(1, "#f0a35a");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h * 0.62);
    ctx.fillStyle = "#ffd88a";
    ctx.beginPath();
    ctx.arc(w * 0.64, h * 0.55, h * 0.08, 0, Math.PI * 2);
    ctx.fill();
    const sea = ctx.createLinearGradient(0, h * 0.62, 0, h);
    sea.addColorStop(0, "#5a3240");
    sea.addColorStop(1, "#141a2a");
    ctx.fillStyle = sea;
    ctx.fillRect(0, h * 0.62, w, h * 0.38);
    // Sun glints on the water.
    ctx.fillStyle = "rgba(255,210,140,0.55)";
    for (let i = 0; i < 70; i++) {
      const y = h * 0.64 + rand() * h * 0.3;
      const spread = (y - h * 0.62) * 0.9;
      ctx.fillRect(w * 0.64 + (rand() - 0.5) * spread, y, 6 + rand() * 18, 2);
    }
    // Headland with a clock tower, and moored boats.
    ctx.fillStyle = "#1a1220";
    ctx.beginPath();
    ctx.moveTo(0, h * 0.62);
    ctx.quadraticCurveTo(w * 0.15, h * 0.48, w * 0.32, h * 0.6);
    ctx.lineTo(w * 0.32, h * 0.62);
    ctx.closePath();
    ctx.fill();
    ctx.fillRect(w * 0.12, h * 0.3, w * 0.05, h * 0.25);
    ctx.beginPath();
    ctx.moveTo(w * 0.11, h * 0.3);
    ctx.lineTo(w * 0.145, h * 0.22);
    ctx.lineTo(w * 0.18, h * 0.3);
    ctx.fill();
    ctx.fillStyle = "#ffd88a";
    ctx.beginPath();
    ctx.arc(w * 0.145, h * 0.34, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#120c16";
    for (const [bx, s] of [
      [0.4, 1],
      [0.82, 0.8],
    ] as const) {
      ctx.beginPath();
      ctx.moveTo(w * bx - 30 * s, h * 0.7);
      ctx.lineTo(w * bx + 30 * s, h * 0.7);
      ctx.lineTo(w * bx + 22 * s, h * 0.72);
      ctx.lineTo(w * bx - 22 * s, h * 0.72);
      ctx.fill();
      ctx.fillRect(w * bx - 1, h * 0.7 - 50 * s, 2, 50 * s);
      ctx.beginPath();
      ctx.moveTo(w * bx + 2, h * 0.7 - 48 * s);
      ctx.lineTo(w * bx + 24 * s, h * 0.7 - 6);
      ctx.lineTo(w * bx + 2, h * 0.7 - 6);
      ctx.fill();
    }
    texture(ctx, w, h, rand, 1400, ["#f4b06a", "#6b3446", "#2b2346", "#c0604a"], 5, 0.12);
  },

  orrery: (ctx, w, h, rand) => {
    const bg = ctx.createRadialGradient(w / 2, h / 2, 10, w / 2, h / 2, h * 0.7);
    bg.addColorStop(0, "#1d2a44");
    bg.addColorStop(1, "#070b16");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = "rgba(255,255,255,0.7)";
    for (let i = 0; i < 160; i++) ctx.fillRect(rand() * w, rand() * h, 1.5, 1.5);
    const cx = w / 2;
    const cy = h * 0.46;
    const sun = ctx.createRadialGradient(cx, cy, 2, cx, cy, 46);
    sun.addColorStop(0, "#fff3c4");
    sun.addColorStop(0.5, "#f0b24a");
    sun.addColorStop(1, "rgba(240,178,74,0)");
    ctx.fillStyle = sun;
    ctx.beginPath();
    ctx.arc(cx, cy, 46, 0, Math.PI * 2);
    ctx.fill();
    const planets = [
      [52, 7, "#c9a46a"],
      [86, 10, "#5aa0c8"],
      [124, 9, "#c8634a"],
      [168, 16, "#e0c07a"],
      [210, 12, "#9ac2b8"],
    ] as const;
    planets.forEach(([orbit, size, color], i) => {
      ctx.strokeStyle = "rgba(226,184,87,0.75)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(cx, cy, orbit, orbit * 0.42, 0, 0, Math.PI * 2);
      ctx.stroke();
      const a = 0.7 + i * 1.3;
      const px = cx + Math.cos(a) * orbit;
      const py = cy + Math.sin(a) * orbit * 0.42;
      // Brass arm from the hub to the planet, like a real orrery.
      ctx.strokeStyle = "rgba(226,184,87,0.5)";
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(px, py);
      ctx.stroke();
      const pg = ctx.createRadialGradient(px - size * 0.4, py - size * 0.4, 1, px, py, size);
      pg.addColorStop(0, "#ffffff");
      pg.addColorStop(0.3, color);
      pg.addColorStop(1, "#111");
      ctx.fillStyle = pg;
      ctx.beginPath();
      ctx.arc(px, py, size, 0, Math.PI * 2);
      ctx.fill();
    });
    // Brass stand and base.
    ctx.fillStyle = "#b58a3c";
    ctx.fillRect(cx - 5, cy, 10, h * 0.36);
    ctx.beginPath();
    ctx.ellipse(cx, h * 0.84, 90, 20, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#e2b857";
    ctx.beginPath();
    ctx.ellipse(cx, h * 0.83, 84, 15, 0, 0, Math.PI * 2);
    ctx.fill();
  },

  "pocket-watch": (ctx, w, h, rand) => {
    const bg = ctx.createLinearGradient(0, 0, w, h);
    bg.addColorStop(0, "#2a1a10");
    bg.addColorStop(1, "#0f0906");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
    // Candle glow from the left.
    const glow = ctx.createRadialGradient(w * 0.16, h * 0.3, 4, w * 0.16, h * 0.3, w * 0.5);
    glow.addColorStop(0, "rgba(255,200,120,0.55)");
    glow.addColorStop(1, "rgba(255,200,120,0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = "#e9dcc0";
    ctx.fillRect(w * 0.14, h * 0.32, 18, h * 0.34);
    ctx.fillStyle = "#ffcf73";
    ctx.beginPath();
    ctx.ellipse(w * 0.14 + 9, h * 0.29, 7, 14, 0, 0, Math.PI * 2);
    ctx.fill();
    // Table edge.
    ctx.fillStyle = "#3b2416";
    ctx.fillRect(0, h * 0.66, w, h * 0.34);
    ctx.fillStyle = "#4d301d";
    ctx.fillRect(0, h * 0.66, w, 8);
    // Closed book.
    ctx.fillStyle = "#5c1f1a";
    ctx.fillRect(w * 0.56, h * 0.56, w * 0.32, h * 0.12);
    ctx.fillStyle = "#e6d8b8";
    ctx.fillRect(w * 0.57, h * 0.585, w * 0.3, h * 0.07);
    // Pocket watch: gold case, crown, dial, hands, chain.
    const cx = w * 0.4;
    const cy = h * 0.62;
    const r = h * 0.17;
    ctx.fillStyle = "#c9993c";
    ctx.beginPath();
    ctx.ellipse(cx, cy, r, r * 0.62, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#f4ead2";
    ctx.beginPath();
    ctx.ellipse(cx, cy - 3, r * 0.82, r * 0.5, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#2a1d12";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(cx, cy - 3);
    ctx.lineTo(cx + r * 0.35, cy - r * 0.2);
    ctx.moveTo(cx, cy - 3);
    ctx.lineTo(cx - r * 0.1, cy - r * 0.42);
    ctx.stroke();
    ctx.fillStyle = "#c9993c";
    ctx.fillRect(cx - 7, cy - r * 0.62 - 14, 14, 14);
    ctx.strokeStyle = "#d6a84a";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(cx, cy - r * 0.62 - 14);
    ctx.bezierCurveTo(cx + 80, cy - r * 1.6, cx + 160, cy + 40, cx + 220, cy + 20);
    ctx.stroke();
    texture(ctx, w, h, rand, 900, ["#3b2416", "#5c3a22", "#1a0f08"], 6, 0.12);
  },

  "gear-patent": (ctx, w, h) => {
    ctx.fillStyle = "#efe6cf";
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = "#2b2014";
    ctx.lineWidth = 2;
    ctx.strokeRect(18, 18, w - 36, h - 36);
    ctx.lineWidth = 2.2;
    const gears: [number, number, number, number][] = [
      [w * 0.38, h * 0.36, 70, 18],
      [w * 0.38 + 70 + 44 + 10, h * 0.36 + 20, 44, 11],
      [w * 0.42, h * 0.36 + 70 + 34 + 12, 34, 9],
    ];
    for (const [x, y, r, t] of gears) {
      gearPath(ctx, x, y, r, t, 10);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, r * 0.28, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, 4, 0, Math.PI * 2);
      ctx.fillStyle = "#2b2014";
      ctx.fill();
    }
    ctx.fillStyle = "#2b2014";
    ctx.font = "italic 24px Georgia, serif";
    ctx.textAlign = "center";
    ctx.fillText("Fig. 2.", w / 2, h * 0.75);
    ctx.font = "16px Georgia, serif";
    ctx.fillText("GEAR TRAIN FOR REGULATED MOTION", w / 2, h * 0.8);
    ctx.fillText("Patented May 10, 1887", w / 2, h * 0.84);
    ctx.font = "italic 15px Georgia, serif";
    ctx.textAlign = "left";
    ctx.fillText("Witnesses:", 34, h * 0.92);
    ctx.textAlign = "right";
    ctx.fillText("Inventor: A. Clockwork", w - 34, h * 0.92);
    ctx.textAlign = "start";
  },

  "clocktower-nocturne": (ctx, w, h, rand) => {
    const sky = ctx.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, "#050914");
    sky.addColorStop(0.7, "#182746");
    sky.addColorStop(1, "#2b3a5c");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = "rgba(255,255,255,0.8)";
    for (let i = 0; i < 120; i++) ctx.fillRect(rand() * w, rand() * h * 0.6, 1.6, 1.6);
    ctx.fillStyle = "#f3ecd2";
    ctx.beginPath();
    ctx.arc(w * 0.75, h * 0.16, 28, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = sky;
    ctx.beginPath();
    ctx.arc(w * 0.75 + 12, h * 0.16 - 6, 26, 0, Math.PI * 2);
    ctx.fill();
    // Rooftops and the tower.
    ctx.fillStyle = "#070a12";
    ctx.beginPath();
    ctx.moveTo(0, h);
    ctx.lineTo(0, h * 0.82);
    for (let x = 0; x <= w; x += 40) ctx.lineTo(x, h * (0.78 + rand() * 0.06));
    ctx.lineTo(w, h);
    ctx.fill();
    const tx = w * 0.42;
    ctx.fillRect(tx, h * 0.3, w * 0.18, h * 0.6);
    ctx.beginPath();
    ctx.moveTo(tx - 8, h * 0.3);
    ctx.lineTo(tx + w * 0.09, h * 0.12);
    ctx.lineTo(tx + w * 0.18 + 8, h * 0.3);
    ctx.fill();
    const cx = tx + w * 0.09;
    const cy = h * 0.4;
    const face = ctx.createRadialGradient(cx, cy, 2, cx, cy, 40);
    face.addColorStop(0, "#fff1c2");
    face.addColorStop(1, "#d9a64a");
    ctx.fillStyle = face;
    ctx.beginPath();
    ctx.arc(cx, cy, 30, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#2a1d12";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx, cy - 22);
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + 15, cy + 6);
    ctx.stroke();
    // Lit windows.
    ctx.fillStyle = "#e9b75a";
    for (let i = 0; i < 14; i++) ctx.fillRect(rand() * w, h * (0.84 + rand() * 0.12), 6, 9);
  },

  "brass-abstraction": (ctx, w, h, rand) => {
    ctx.fillStyle = "#e9e1cf";
    ctx.fillRect(0, 0, w, h);
    const shapes: [number, number, number, string][] = [
      [0.3, 0.42, 0.28, "#c9993c"],
      [0.62, 0.55, 0.2, "#1d4a4c"],
      [0.78, 0.28, 0.1, "#8a2a1f"],
      [0.18, 0.75, 0.08, "#2b2346"],
      [0.5, 0.25, 0.05, "#2b2014"],
    ];
    for (const [x, y, r, color] of shapes) {
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.9;
      ctx.beginPath();
      ctx.arc(w * x, h * y, h * r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    ctx.strokeStyle = "#2b2014";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(w * 0.05, h * 0.9);
    ctx.lineTo(w * 0.95, h * 0.12);
    ctx.moveTo(w * 0.1, h * 0.2);
    ctx.lineTo(w * 0.7, h * 0.95);
    ctx.stroke();
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(w * 0.62, h * 0.55, h * 0.3, -0.5, 1.6);
    ctx.stroke();
    ctx.strokeStyle = "#c9993c";
    gearPath(ctx, w * 0.82, h * 0.74, h * 0.1, 12, 10);
    ctx.stroke();
    texture(ctx, w, h, rand, 700, ["#d8cfba", "#f2ebdb"], 6, 0.25);
  },
};

function paintArtwork(slot: WallArtSlot, index: number): HTMLCanvasElement {
  const landscape = slot.width >= slot.height;
  const w = landscape ? 512 : 384;
  const h = landscape ? 384 : 512;
  const [c, ctx] = canvas(w, h);
  PAINTERS[slot.id](ctx, w, h, rng(101 + index * 17));
  // Varnish: a faint warm vignette ties every piece to the same gallery light.
  const v = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.max(w, h) * 0.75);
  v.addColorStop(0, "rgba(0,0,0,0)");
  v.addColorStop(1, "rgba(40,20,5,0.35)");
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, w, h);
  return c;
}

function paintPlaque(title: string): HTMLCanvasElement {
  const [c, ctx] = canvas(256, 48);
  ctx.fillStyle = "#c9993c";
  ctx.fillRect(0, 0, 256, 48);
  ctx.strokeStyle = "#8a6420";
  ctx.lineWidth = 3;
  ctx.strokeRect(3, 3, 250, 42);
  ctx.fillStyle = "#2a1a08";
  ctx.font = "600 17px Georgia, serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(title.length > 26 ? `${title.slice(0, 25)}…` : title, 128, 25);
  return c;
}

function buildPaintings(d: DecorDeps): void {
  const dark = d.theme !== "paper";
  const frameMat = d.trackMat(new THREE.MeshStandardMaterial({ color: dark ? 0xb8862e : 0xa77a2a, roughness: 0.32, metalness: 0.8 }));
  const lampMat = d.trackMat(new THREE.MeshBasicMaterial({ color: 0xfff0d0 }));
  const halfW = HALL.width / 2;
  const FRAME_DEPTH = 0.09;
  const placed: { slot: WallArtSlot; group: THREE.Group; bars: THREE.Group; canvas: THREE.Mesh; material: THREE.MeshStandardMaterial }[] = [];

  WALL_ART.forEach((slot, i) => {
    const group = new THREE.Group();
    // Inward-facing: local +z points into the hall from whichever wall it hangs on.
    group.position.set(slot.side * (halfW - 0.02), slot.centerY, slot.z);
    group.rotation.y = -slot.side * (Math.PI / 2);
    d.scene.add(group);
    const outer = framedSize(slot);

    const tex = d.trackTex(new THREE.CanvasTexture(paintArtwork(slot, i)));
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = Math.min(4, d.maxAnisotropy);
    const material = d.trackMat(
      new THREE.MeshStandardMaterial({
        map: tex,
        roughness: 0.75,
        emissive: 0xffffff,
        emissiveMap: tex,
        // Stands in for the picture light: lifts the canvas out of the dim hall without a real light.
        emissiveIntensity: dark ? 0.34 : 0.04,
      }),
    );
    const canvas = new THREE.Mesh(d.trackGeo(new THREE.PlaneGeometry(slot.width, slot.height)), material);
    canvas.position.z = 0.012;
    group.add(canvas);

    // Simple gilt bars: the fallback frame until the carved model loads.
    const bars = new THREE.Group();
    group.add(bars);
    const fw = 0.07;
    const fd = 0.05;
    const add = (w: number, h: number, x: number, y: number) => {
      const bar = new THREE.Mesh(d.trackGeo(new THREE.BoxGeometry(w, h, fd)), frameMat);
      bar.position.set(x, y, fd / 2);
      bars.add(bar);
    };
    add(slot.width + fw * 2, fw, 0, slot.height / 2 + fw / 2);
    add(slot.width + fw * 2, fw, 0, -slot.height / 2 - fw / 2);
    add(fw, slot.height, -slot.width / 2 - fw / 2, 0);
    add(fw, slot.height, slot.width / 2 + fw / 2, 0);

    // Brass picture light above the (carved) frame's top edge.
    const lampY = outer.height / 2 + 0.07;
    const arm = new THREE.Mesh(d.trackGeo(new THREE.BoxGeometry(0.02, 0.02, 0.2)), d.brass);
    arm.position.set(0, lampY, 0.1);
    group.add(arm);
    const lampW = Math.min(0.6, slot.width * 0.5);
    const hood = new THREE.Mesh(d.trackGeo(new THREE.CylinderGeometry(0.03, 0.03, lampW, 14)), d.brass);
    hood.rotation.z = Math.PI / 2;
    hood.position.set(0, lampY, 0.21);
    group.add(hood);
    const bulb = new THREE.Mesh(d.trackGeo(new THREE.BoxGeometry(lampW * 0.92, 0.008, 0.02)), lampMat);
    bulb.position.set(0, lampY - 0.025, 0.21);
    group.add(bulb);

    // Title plaque under the frame.
    const plaqueTex = d.trackTex(new THREE.CanvasTexture(paintPlaque(slot.title)));
    plaqueTex.colorSpace = THREE.SRGBColorSpace;
    const plaque = new THREE.Mesh(
      d.trackGeo(new THREE.PlaneGeometry(0.3, 0.056)),
      d.trackMat(new THREE.MeshStandardMaterial({ map: plaqueTex, roughness: 0.35, metalness: 0.6, emissive: 0xffffff, emissiveMap: plaqueTex, emissiveIntensity: dark ? 0.2 : 0 })),
    );
    plaque.position.set(0, -outer.height / 2 - 0.06, 0.008);
    group.add(plaque);

    placed.push({ slot, group, bars, canvas, material });

    // Generated painting (Higgsfield): replaces the drawn canvas when it loads.
    void loadOfficeTexture(officeArtUrl(slot.id), 1, 1, d.maxAnisotropy).then((art) => {
      if (!d.alive() || !art) return;
      d.trackTex(art);
      art.wrapS = THREE.ClampToEdgeWrapping;
      art.wrapT = THREE.ClampToEdgeWrapping;
      art.repeat.set(1, 1);
      material.map = art;
      material.emissiveMap = art;
      material.needsUpdate = true;
    });
  });

  // Carved gilt frame: one landscape model, turned 90° for portrait paintings and fitted to each canvas.
  void loadOfficeGlb(OFFICE_ASSETS.frame).then((gltf) => {
    if (!d.alive() || !gltf) return;
    // Gilt is metallic, so in the dim hall it mostly mirrors the teal fill and reads brown-green. Let its own
    // gold texture glow a little, as if lit by the picture light (the shared cached material is set per theme).
    gltf.scene.traverse((o) => {
      const mat = (o as THREE.Mesh).material;
      for (const m of Array.isArray(mat) ? mat : mat ? [mat] : []) {
        if (!(m instanceof THREE.MeshStandardMaterial)) continue;
        m.emissive.set(0xffd9a0);
        m.emissiveMap = m.map;
        m.emissiveIntensity = d.theme === "paper" ? 0 : 0.28;
        m.needsUpdate = true;
      }
    });
    for (const p of placed) {
      const outer = framedSize(p.slot);
      const inner = gltf.scene.clone(true);
      if (p.slot.height > p.slot.width) inner.rotation.z = Math.PI / 2;
      const frame = new THREE.Group();
      frame.add(inner);
      fitToBox(frame, outer.width, outer.height, FRAME_DEPTH); // rests on y = 0, centred on x/z
      frame.position.y -= outer.height / 2;
      frame.position.z += FRAME_DEPTH / 2;
      p.group.add(frame);
      p.bars.visible = false;
      // Sit the canvas just in front of the frame's backing board, a touch larger than the opening so its
      // edges tuck under the inner lip.
      p.canvas.position.z = FRAME_DEPTH * 0.42;
      p.canvas.scale.setScalar(1.03);
    }
  });
}

export function buildHallDecor(d: DecorDeps): HallDecor {
  buildRunner(d);
  const clock = buildClock(d);
  buildPaintings(d);
  return {
    update(t, now = new Date()) {
      const parts = clock.parts();
      // Seconds pendulum: 2 s period, ±6° swing.
      parts.pendulum.rotation.z = 0.1 * Math.sin(Math.PI * t);
      const s = now.getSeconds() + now.getMilliseconds() / 1000;
      const m = now.getMinutes() + s / 60;
      const h = (now.getHours() % 12) + m / 60;
      // Hands are built pointing at 12 (+y); clockwise on the dial is negative z rotation.
      parts.second.rotation.z = -(Math.floor(s) / 60) * Math.PI * 2; // ticks once a second
      parts.minute.rotation.z = -(m / 60) * Math.PI * 2;
      parts.hour.rotation.z = -(h / 12) * Math.PI * 2;
    },
  };
}
