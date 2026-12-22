import * as THREE from "three";
import { AISLE_POOL_Z, DAIS, DAIS_FRONT_Z, HALL, TOWER_CLOCK, floorShadowRects } from "../lib/hall-layout.ts";
import { clockAngles } from "../lib/hall-motion.ts";
import type { DecorDeps } from "./hall-decor.ts";

/**
 * How the hall is lit without shadow maps or post-processing: a small captured room that brass, glass and
 * polished wood reflect, contact shadows baked into one floor texture, and the back-lit tower clock behind the
 * core. The floor often renders on a laptop's integrated GPU, so everything here is either baked once or a
 * single textured plane.
 */

type Theme = DecorDeps["theme"];

/**
 * Renders a stand-in hall (warm ceiling lights, bright back window, cool side windows, dark floor) into a
 * prefiltered environment map. Only reflections and ambient light read it, so plain boxes are enough.
 * The caller disposes the returned target.
 */
export function buildHallEnvironment(renderer: THREE.WebGLRenderer, theme: Theme): THREE.WebGLRenderTarget {
  const dark = theme !== "paper";
  const scene = new THREE.Scene();
  const geo = new THREE.BoxGeometry(1, 1, 1);
  const mats: THREE.Material[] = [];
  const add = (color: number, gain: number, size: readonly [number, number, number], pos: readonly [number, number, number], side: THREE.Side = THREE.FrontSide) => {
    const m = new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(gain), side });
    mats.push(m);
    const mesh = new THREE.Mesh(geo, m);
    mesh.scale.set(...size);
    mesh.position.set(...pos);
    scene.add(mesh);
  };
  const warm = theme === "walnut" ? 0xffc27a : theme === "graphite" ? 0xffd3a0 : 0xfff4e2;
  // Shell, then a darker floor so undersides fall off.
  add(dark ? 0x3a3230 : 0xe8e0d2, dark ? 0.9 : 1, [12, 6, 21], [0, 1.4, 0], THREE.BackSide);
  add(dark ? 0x2a1a14 : 0xb8a888, dark ? 0.8 : 0.8, [11.9, 0.1, 20.9], [0, -1.5, 0]);
  // Ceiling lights down the aisle, sconces along both walls, the bright window at the far end.
  for (const z of [-6, -1, 4, 8]) add(warm, dark ? 10 : 3, [1.6, 0.1, 0.9], [0, 4.2, z]);
  for (const z of [-8, -4, 0, 4, 8]) for (const sx of [-1, 1]) add(warm, dark ? 9 : 2, [0.1, 0.9, 0.5], [sx * 5.8, 2, z]);
  add(warm, dark ? 5 : 1.6, [7, 2.8, 0.1], [0, 1.2, -10.3]);
  for (const sx of [-1, 1]) add(0x9dbbe8, dark ? 4 : 1.6, [0.1, 2.2, 1.3], [sx * 5.8, 1.2, 9.6]);

  const pmrem = new THREE.PMREMGenerator(renderer);
  const target = pmrem.fromScene(scene, 0.03);
  pmrem.dispose();
  geo.dispose();
  for (const m of mats) m.dispose();
  return target;
}

// ---------- Baked floor shading ----------

const FLOOR_PX = 48; // canvas pixels per metre: soft shadows need no more

function floorCanvas(): [HTMLCanvasElement, CanvasRenderingContext2D | null] {
  const c = document.createElement("canvas");
  c.width = Math.round(HALL.width * FLOOR_PX);
  c.height = Math.round(HALL.length * FLOOR_PX);
  return [c, c.getContext("2d")];
}

/** Soft dark shapes under every fixed piece plus a falloff along the walls, painted once into one texture. */
function paintFloorShadows(): HTMLCanvasElement {
  const [c, g] = floorCanvas();
  if (!g) return c;
  const px = (x: number) => (x + HALL.width / 2) * FLOOR_PX;
  const pz = (z: number) => (z - HALL.zBack) * FLOOR_PX;
  // Drawn off-canvas so only the blurred shadow lands on it (ctx.filter is missing in Safari).
  const OFF = c.width * 3;
  const soft = (x: number, z: number, hx: number, hz: number, rotY: number, blur: number, alpha: number) => {
    g.save();
    g.shadowColor = `rgba(0,0,0,${alpha})`;
    g.shadowBlur = blur * FLOOR_PX;
    g.shadowOffsetX = OFF;
    g.translate(px(x) - OFF, pz(z));
    g.rotate(-rotY); // canvas y runs along +z, so a turn about +y is a negative canvas turn
    g.fillStyle = "#000";
    g.fillRect(-hx * FLOOR_PX, -hz * FLOOR_PX, hx * 2 * FLOOR_PX, hz * 2 * FLOOR_PX);
    g.restore();
  };
  for (const r of floorShadowRects()) {
    soft(r.x, r.z, r.hx + 0.12, r.hz + 0.12, r.rotY, 0.9, 0.55); // wide, faint penumbra
    soft(r.x, r.z, r.hx - 0.04, r.hz - 0.04, r.rotY, 0.25, 0.7); // tight contact
  }
  // Where the walls meet the floor.
  for (const sx of [-1, 1]) soft(sx * (HALL.width / 2 + 0.1), (HALL.zFront + HALL.zBack) / 2, 0.25, HALL.length / 2, 0, 1.6, 0.8);
  soft(0, HALL.zBack - 0.1, HALL.width / 2, 0.25, 0, 1.4, 0.8);
  return c;
}

/** The back window mirrored in the polish: a bright pool at the dais that stretches toward the entrance. */
function paintFloorSheen(): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 256;
  const g = c.getContext("2d");
  if (!g) return c;
  g.scale(1, 2);
  const grad = g.createRadialGradient(64, 0, 0, 64, 0, 64);
  grad.addColorStop(0, "rgba(255,255,255,0.9)");
  grad.addColorStop(0.35, "rgba(255,255,255,0.4)");
  grad.addColorStop(0.7, "rgba(255,255,255,0.1)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  return c;
}

/** Pools of light from the ceiling down the aisle: baked, because a real spotlight each cost a quarter of the frame rate. */
function paintAislePools(): HTMLCanvasElement {
  const [c, g] = floorCanvas();
  if (!g) return c;
  const r = 2.5 * FLOOR_PX;
  for (const z of AISLE_POOL_Z) {
    const x = c.width / 2;
    const y = (z - HALL.zBack) * FLOOR_PX;
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, "rgba(255,255,255,0.85)");
    grad.addColorStop(0.45, "rgba(255,255,255,0.5)");
    grad.addColorStop(0.8, "rgba(255,255,255,0.1)");
    grad.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = grad;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  return c;
}

/**
 * Lightens (or darkens) what is already on the floor by multiplying it: result = floor × (1 + texture × strength).
 * Plain additive light would lay a grey haze over the dark walnut.
 */
const BRIGHTEN = { blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.DstColorFactor, blendDst: THREE.OneFactor, premultipliedAlpha: true } as const;

export function buildFloorShading(d: DecorDeps, sheenColor: number, poolColor: number): void {
  const dark = d.theme !== "paper";
  const plane = (w: number, h: number, x: number, y: number, z: number, map: HTMLCanvasElement, params: THREE.MeshBasicMaterialParameters, order: number) => {
    const tex = d.trackTex(new THREE.CanvasTexture(map));
    tex.colorSpace = THREE.SRGBColorSpace;
    const m = new THREE.Mesh(
      d.trackGeo(new THREE.PlaneGeometry(w, h)),
      d.trackMat(new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3, ...params })),
    );
    m.rotation.x = -Math.PI / 2;
    m.position.set(x, y, z);
    m.renderOrder = order;
    d.scene.add(m);
  };
  const centerZ = (HALL.zFront + HALL.zBack) / 2;
  plane(HALL.width, HALL.length, 0, 0.011, centerZ, paintAislePools(), { color: new THREE.Color(poolColor).multiplyScalar(dark ? 1 : 0.2), ...BRIGHTEN, toneMapped: false, fog: false }, -3);
  const sheenLength = 8.5;
  plane(9, sheenLength, 0, 0.012, DAIS_FRONT_Z + sheenLength / 2, paintFloorSheen(), { color: sheenColor, opacity: dark ? 0.3 : 0.12, blending: THREE.AdditiveBlending, fog: false }, -2);
  plane(HALL.width, HALL.length, 0, 0.016, centerZ, paintFloorShadows(), { color: 0x000000, opacity: dark ? 0.95 : 0.35, fog: false }, -1);
}

/** Round soft contact shadow for things that move (the agents). */
export function makeBlobShadowTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 64;
  const g = c.getContext("2d");
  if (g) {
    const grad = g.createRadialGradient(32, 32, 2, 32, 32, 32);
    grad.addColorStop(0, "rgba(0,0,0,1)");
    grad.addColorStop(0.4, "rgba(0,0,0,0.6)");
    grad.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
  }
  return new THREE.CanvasTexture(c);
}

// ---------- Tower clock ----------

const PANEL = { width: 7.6, height: 2.9 } as const;
const PANEL_PX = 256; // per metre
const PANEL_Y = DAIS.height + 0.25 + PANEL.height / 2;

/** Leaded opal glass lit from behind, with a skeleton clock face in the middle. Grey values; the material tints it. */
function paintTowerWindow(dark: boolean): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = Math.round(PANEL.width * PANEL_PX);
  c.height = Math.round(PANEL.height * PANEL_PX);
  const g = c.getContext("2d");
  if (!g) return c;
  const W = c.width;
  const H = c.height;
  const cx = W / 2;
  const cy = H / 2 - (TOWER_CLOCK.y - PANEL_Y) * PANEL_PX;
  const R = TOWER_CLOCK.radius * PANEL_PX;
  let seed = 11;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

  // Light falls off from the clock toward the corners.
  const back = g.createRadialGradient(cx, cy, R * 0.6, cx, cy, W * 0.56);
  back.addColorStop(0, "#d2d2d2");
  back.addColorStop(0.4, dark ? "#8c8c8c" : "#d0d0d0");
  back.addColorStop(1, dark ? "#2e2e2e" : "#a8a8a8");
  g.fillStyle = back;
  g.fillRect(0, 0, W, H);

  // Rectangular panes, each a slightly different thickness of glass.
  const cols = 22;
  const rows = 6;
  const pw = W / cols;
  const ph = H / rows;
  for (let x = 0; x < cols; x++) {
    for (let y = 0; y < rows; y++) {
      g.fillStyle = rand() < 0.5 ? `rgba(0,0,0,${rand() * 0.16})` : `rgba(255,255,255,${rand() * 0.07})`;
      g.fillRect(x * pw, y * ph, pw, ph);
    }
  }
  const lead = dark ? "#0d0b0a" : "#2b2622";
  g.strokeStyle = lead;
  g.lineWidth = 4;
  g.beginPath();
  for (let x = 1; x < cols; x++) g.moveTo(x * pw, 0), g.lineTo(x * pw, H);
  for (let y = 1; y < rows; y++) g.moveTo(0, y * ph), g.lineTo(W, y * ph);
  g.stroke();
  // Heavier iron mullions split the wall into five bays.
  g.lineWidth = 16;
  g.beginPath();
  for (const f of [0.14, 0.27, 0.73, 0.86]) g.moveTo(W * f, 0), g.lineTo(W * f, H);
  g.stroke();

  // Clock face: brightest glass in the hall.
  const face = g.createRadialGradient(cx, cy, 0, cx, cy, R);
  face.addColorStop(0, "#ffffff");
  face.addColorStop(0.7, "#ececec");
  face.addColorStop(1, "#b4b4b4");
  g.fillStyle = face;
  g.beginPath();
  g.arc(cx, cy, R, 0, Math.PI * 2);
  g.fill();
  const ring = (r: number, w: number) => {
    g.lineWidth = w;
    g.beginPath();
    g.arc(cx, cy, r * R, 0, Math.PI * 2);
    g.stroke();
  };
  ring(0.985, 26);
  ring(0.885, 7);
  ring(0.6, 9);
  ring(0.2, 7);
  for (let i = 0; i < 60; i++) {
    const a = (i / 60) * Math.PI * 2;
    g.lineWidth = i % 5 === 0 ? 12 : 4;
    g.beginPath();
    g.moveTo(cx + Math.cos(a) * R * 0.885, cy + Math.sin(a) * R * 0.885);
    g.lineTo(cx + Math.cos(a) * R * 0.96, cy + Math.sin(a) * R * 0.96);
    g.stroke();
  }
  // Glazing bars between the hub and the numeral ring.
  g.lineWidth = 5;
  for (let i = 0; i < 12; i++) {
    const a = ((i + 0.5) / 12) * Math.PI * 2;
    g.beginPath();
    g.moveTo(cx + Math.cos(a) * R * 0.2, cy + Math.sin(a) * R * 0.2);
    g.lineTo(cx + Math.cos(a) * R * 0.6, cy + Math.sin(a) * R * 0.6);
    g.stroke();
  }
  g.fillStyle = lead;
  g.font = `700 ${Math.round(R * 0.2)}px Georgia, 'Times New Roman', serif`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  ["XII", "I", "II", "III", "IIII", "V", "VI", "VII", "VIII", "IX", "X", "XI"].forEach((n, i) => {
    const a = (i / 12) * Math.PI * 2;
    g.save();
    g.translate(cx + Math.sin(a) * R * 0.745, cy - Math.cos(a) * R * 0.745);
    g.rotate(a);
    g.fillText(n, 0, 0);
    g.restore();
  });
  return c;
}

/** Back-lit window behind the core with a tower clock showing the local time. */
export function buildTowerClock(d: DecorDeps, lightColor: number, glowTex: THREE.Texture): { update(now?: Date): void } {
  const dark = d.theme !== "paper";
  const z = HALL.zBack + 0.04;
  const tex = d.trackTex(new THREE.CanvasTexture(paintTowerWindow(dark)));
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, d.maxAnisotropy);
  const window = new THREE.Mesh(d.trackGeo(new THREE.PlaneGeometry(PANEL.width, PANEL.height)), d.trackMat(new THREE.MeshBasicMaterial({ map: tex, color: lightColor, fog: false })));
  window.position.set(0, PANEL_Y, z);
  d.scene.add(window);

  const brassBox = (w: number, h: number, x: number, y: number) => {
    const m = new THREE.Mesh(d.trackGeo(new THREE.BoxGeometry(w, h, 0.1)), d.brass);
    m.position.set(x, y, z + 0.02);
    d.scene.add(m);
  };
  for (const s of [-1, 1]) {
    brassBox(PANEL.width + 0.16, 0.08, 0, PANEL_Y + s * (PANEL.height / 2 + 0.04));
    brassBox(0.08, PANEL.height + 0.16, s * (PANEL.width / 2 + 0.04), PANEL_Y);
  }
  const bezel = new THREE.Mesh(d.trackGeo(new THREE.TorusGeometry(TOWER_CLOCK.radius, 0.045, 12, 96)), d.brass);
  bezel.position.set(0, TOWER_CLOCK.y, z + 0.02);
  d.scene.add(bezel);

  // Light spilling off the glass into the room.
  const bloom = new THREE.Sprite(
    d.trackMat(new THREE.SpriteMaterial({ map: glowTex, color: lightColor, transparent: true, opacity: dark ? 0.3 : 0.12, blending: THREE.AdditiveBlending, depthWrite: false, fog: false })),
  );
  bloom.position.set(0, TOWER_CLOCK.y, z + 0.5);
  bloom.scale.set(8.5, 5, 1);
  d.scene.add(bloom);

  const iron = d.trackMat(new THREE.MeshStandardMaterial({ color: 0x120e0c, roughness: 0.5, metalness: 0.6 }));
  const hand = (length: number, width: number, depth: number) => {
    const s = new THREE.Shape();
    s.moveTo(-width * 0.35, -length * 0.2);
    s.lineTo(width * 0.35, -length * 0.2);
    s.lineTo(width * 0.5, length * 0.7);
    s.lineTo(0, length);
    s.lineTo(-width * 0.5, length * 0.7);
    s.closePath();
    const m = new THREE.Mesh(d.trackGeo(new THREE.ShapeGeometry(s)), iron);
    m.position.set(0, TOWER_CLOCK.y, z + depth);
    d.scene.add(m);
    return m;
  };
  const hour = hand(TOWER_CLOCK.radius * 0.56, 0.13, 0.05);
  const minute = hand(TOWER_CLOCK.radius * 0.86, 0.09, 0.07);
  const hub = new THREE.Mesh(d.trackGeo(new THREE.CylinderGeometry(0.09, 0.09, 0.06, 24)), d.brass);
  hub.rotation.x = Math.PI / 2;
  hub.position.set(0, TOWER_CLOCK.y, z + 0.08);
  d.scene.add(hub);

  return {
    update(now = new Date()) {
      const a = clockAngles(now);
      hour.rotation.z = a.hour;
      minute.rotation.z = a.minute;
    },
  };
}
