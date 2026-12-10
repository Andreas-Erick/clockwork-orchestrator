/**
 * Generated office assets (Higgsfield textures + GLB props) and the task-state glow shader.
 *
 * Files live in packages/web/public/office/ and are served un-hashed, outside Vite's
 * immutable-cached /assets/ folder, so regenerating one never leaves a stale cached copy.
 * Every loader resolves to null on failure: the floor then keeps its procedural geometry.
 */
import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/addons/loaders/GLTFLoader.js";
import { glowParams, type GlowColorKey, type GlowMode } from "../lib/office-glow.ts";

const BASE = "/office/";

export const OFFICE_ASSETS = {
  floor: `${BASE}textures/floor_walnut_brass.png`,
  wall: `${BASE}textures/wall_acoustic_bronze.png`,
  divider: `${BASE}textures/divider_etched_glass.png`,
  desk: `${BASE}models/agent_desk.glb`,
  serverCore: `${BASE}models/orchestrator_server_core.glb`,
  agent: `${BASE}models/clockwork_agent.glb`,
  agentWalk: `${BASE}models/clockwork_agent_walk.glb`,
  /** Hall furnishings (Higgsfield-generated; 2K sources are not distributed). */
  carpet: `${BASE}textures/carpet_runner.jpg`,
  clock: `${BASE}models/grandfather_clock.glb`,
  frame: `${BASE}models/gilt_frame.glb`,
  chandelier: `${BASE}models/chandelier.glb`,
  sconce: `${BASE}models/sconce.glb`,
  bookcase: `${BASE}models/bookcase.glb`,
  plant: `${BASE}models/potted_palm.glb`,
  globe: `${BASE}models/floor_globe.glb`,
  catalog: `${BASE}models/card_catalog.glb`,
  deskSet: `${BASE}models/desk_set.glb`,
  door: `${BASE}models/double_door.glb`,
  windowView: `${BASE}textures/window_view.jpg`,
  wainscot: `${BASE}textures/wainscot.jpg`,
  /** Extra idle clips (skeleton + animation only); agents spread across these and the base idle. */
  agentIdles: [
    `${BASE}models/clockwork_agent_idle_02.glb`,
    `${BASE}models/clockwork_agent_idle_03.glb`,
    `${BASE}models/clockwork_agent_idle_5.glb`,
    `${BASE}models/clockwork_agent_idle_9.glb`,
  ],
} as const;

/** A generated painting for one of the hall's wall-art slots. */
export function officeArtUrl(id: string): string {
  return `${BASE}textures/art/${id}.jpg`;
}

const textureLoader = new THREE.TextureLoader();
const gltfLoader = new GLTFLoader();

// Module-level caches: the scene effect re-runs on every theme switch, and these files are
// 5–14 MB each. Cached objects live for the app's lifetime and are never disposed; per-scene
// users clone textures (cheap, shares the image) and SkeletonUtils-clone GLB scenes.
const textureCache = new Map<string, Promise<THREE.Texture | null>>();
const glbCache = new Map<string, Promise<GLTF | null>>();

export async function loadOfficeTexture(
  url: string,
  repeatX: number,
  repeatY: number,
  maxAnisotropy: number,
): Promise<THREE.Texture | null> {
  let pending = textureCache.get(url);
  if (!pending) {
    pending = textureLoader.loadAsync(url).then(
      (t) => t,
      (err: unknown) => {
        console.warn(`[office] texture failed to load, keeping the procedural surface: ${url}`, err);
        return null;
      },
    );
    textureCache.set(url, pending);
  }
  const base = await pending;
  if (!base) return null;
  const tex = base.clone();
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = Math.min(8, maxAnisotropy);
  tex.needsUpdate = true;
  return tex;
}

export function loadOfficeGlb(url: string): Promise<GLTF | null> {
  let pending = glbCache.get(url);
  if (!pending) {
    pending = gltfLoader.loadAsync(url).then(
      (g) => g,
      (err: unknown) => {
        console.warn(`[office] model failed to load, keeping the procedural prop: ${url}`, err);
        return null;
      },
    );
    glbCache.set(url, pending);
  }
  return pending;
}

/** Scales `obj` non-uniformly so its bounding box is exactly w × h × d, centred on x/z, resting on y = 0. */
export function fitToBox(obj: THREE.Object3D, w: number, h: number, d: number): void {
  obj.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(obj);
  const size = box.getSize(new THREE.Vector3());
  if (size.x < 1e-4 || size.y < 1e-4 || size.z < 1e-4) return;
  obj.scale.set((w / size.x) * obj.scale.x, (h / size.y) * obj.scale.y, (d / size.z) * obj.scale.z);
  obj.updateMatrixWorld(true);
  const fitted = new THREE.Box3().setFromObject(obj);
  const centre = fitted.getCenter(new THREE.Vector3());
  obj.position.x -= centre.x;
  obj.position.z -= centre.z;
  obj.position.y -= fitted.min.y;
}

/**
 * Scales `obj` uniformly (no stretching) so it fits inside w × h × d, then centres it on x/z and rests it
 * on y = 0. Generated models keep their proportions; the box is a maximum, not an exact size.
 */
export function fitWithin(obj: THREE.Object3D, w: number, h: number, d: number): THREE.Vector3 {
  obj.updateMatrixWorld(true);
  const size = new THREE.Box3().setFromObject(obj).getSize(new THREE.Vector3());
  if (size.x < 1e-4 || size.y < 1e-4 || size.z < 1e-4) return size;
  const s = Math.min(w / size.x, h / size.y, d / size.z);
  obj.scale.multiplyScalar(s);
  obj.updateMatrixWorld(true);
  const fitted = new THREE.Box3().setFromObject(obj);
  const centre = fitted.getCenter(new THREE.Vector3());
  obj.position.x -= centre.x;
  obj.position.z -= centre.z;
  obj.position.y -= fitted.min.y;
  return fitted.getSize(new THREE.Vector3());
}

/** Soft round glow for light sources (bulbs, shades): white centre fading to transparent. */
export function makeGlowSpriteTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 64;
  const g = c.getContext("2d");
  if (g) {
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, "rgba(255,255,255,1)");
    grad.addColorStop(0.25, "rgba(255,255,255,0.6)");
    grad.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// ---------- Baked light textures (zero shadow maps, zero extra lights) ----------

/**
 * Scalloped wall wash from a sconce: a soft teardrop of light hanging from the top centre.
 * Drawn additively on the wall, it lifts the wall a value step without another real light.
 */
export function makeWallWashTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 256;
  const g = c.getContext("2d");
  if (g) {
    // Elliptical falloff (3x taller than wide) that reaches zero before every edge of the
    // plane, so the wash reads as a soft scallop instead of a lit rectangle.
    g.save();
    g.scale(1, 3);
    const grad = g.createRadialGradient(64, 8, 1, 64, 8, 62);
    grad.addColorStop(0, "rgba(255,255,255,1)");
    grad.addColorStop(0.3, "rgba(255,255,255,0.55)");
    grad.addColorStop(0.7, "rgba(255,255,255,0.12)");
    grad.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 256 / 3);
    g.restore();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Back-lit grille behind the dais: a bright core fading to the edges, crossed by vertical
 * slats, so the server racks read as silhouettes against it.
 */
export function makeLightboxTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 192;
  const g = c.getContext("2d");
  if (g) {
    const grad = g.createRadialGradient(256, 96, 10, 256, 96, 300);
    grad.addColorStop(0, "#ffffff");
    grad.addColorStop(0.45, "#b8b8b8");
    grad.addColorStop(1, "#262626");
    g.fillStyle = grad;
    g.fillRect(0, 0, 512, 192);
    g.fillStyle = "rgba(0,0,0,0.55)";
    for (let x = 6; x < 512; x += 16) g.fillRect(x, 0, 3, 192);
    g.fillStyle = "rgba(0,0,0,0.35)";
    g.fillRect(0, 92, 512, 4);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// ---------- Task-state glow shader ----------
// Mirrors glowIntensity() in lib/office-glow.ts; keep the two in lockstep.

const GLOW_VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const GLOW_FRAGMENT = /* glsl */ `
uniform vec3 uColor;
uniform float uTime;
uniform float uSpeed;
uniform float uBase;
uniform float uAmp;
uniform float uPattern;
uniform float uOpacity;
varying vec2 vUv;
void main() {
  float phase = uTime * uSpeed;
  float wave;
  if (uPattern < 0.5) {
    wave = 0.5 + 0.5 * sin(phase * 6.2831853);
  } else if (uPattern < 1.5) {
    float head = fract(phase);
    float d = abs(vUv.x - head);
    d = min(d, 1.0 - d);
    wave = exp(-(d * d) / 0.012);
  } else {
    float seg = floor(vUv.x * 8.0);
    float f = fract((phase * 8.0 - seg) / 8.0);
    wave = f < 0.375 ? 1.0 : 0.15;
  }
  float intensity = min(1.0, uBase + uAmp * wave);
  float edge = smoothstep(0.0, 0.3, vUv.y) * smoothstep(1.0, 0.7, vUv.y);
  gl_FragColor = vec4(uColor * intensity * 1.7, intensity * edge * uOpacity);
  #include <colorspace_fragment>
}`;

export type GlowMaterial = THREE.ShaderMaterial & { userData: { glowMode: GlowMode | null } };

export function createGlowMaterial(opacity = 1): GlowMaterial {
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(0xffffff) },
      uTime: { value: 0 },
      uSpeed: { value: 0 },
      uBase: { value: 0 },
      uAmp: { value: 0 },
      uPattern: { value: 0 },
      uOpacity: { value: opacity },
    },
    vertexShader: GLOW_VERTEX,
    fragmentShader: GLOW_FRAGMENT,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  }) as GlowMaterial;
  mat.userData.glowMode = null;
  return mat;
}

/** Updates a glow material for this frame; uniforms other than time only change when the mode does. */
export function updateGlow(
  mat: GlowMaterial,
  mode: GlowMode,
  colors: Readonly<Record<GlowColorKey, number>>,
  timeSec: number,
): void {
  const u = mat.uniforms as Record<string, THREE.IUniform>;
  u["uTime"]!.value = timeSec;
  if (mat.userData.glowMode === mode) return;
  const p = glowParams(mode);
  (u["uColor"]!.value as THREE.Color).setHex(colors[p.colorKey]);
  u["uSpeed"]!.value = p.speed;
  u["uBase"]!.value = p.base;
  u["uAmp"]!.value = p.amp;
  u["uPattern"]!.value = p.pattern;
  mat.userData.glowMode = mode;
}

// ---------- Rigged agent helpers ----------

/** Finds the bone with exactly this name (glTF names are stable per rig). */
export function findBone(root: THREE.Object3D, name: string): THREE.Bone | null {
  let found: THREE.Bone | null = null;
  root.traverse((o) => {
    if (!found && o instanceof THREE.Bone && o.name === name) found = o;
  });
  return found;
}

export interface TypingRig {
  readonly leftArm: THREE.Bone;
  readonly rightArm: THREE.Bone;
  readonly leftForeArm: THREE.Bone;
  readonly rightForeArm: THREE.Bone;
}

/** The Meshy humanoid rig uses Mixamo-style names; null when a custom avatar uses another rig. */
export function findTypingRig(root: THREE.Object3D): TypingRig | null {
  const leftArm = findBone(root, "LeftArm");
  const rightArm = findBone(root, "RightArm");
  const leftForeArm = findBone(root, "LeftForeArm");
  const rightForeArm = findBone(root, "RightForeArm");
  return leftArm && rightArm && leftForeArm && rightForeArm ? { leftArm, rightArm, leftForeArm, rightForeArm } : null;
}

const tmpQuat = new THREE.Quaternion();
const tmpParentQuat = new THREE.Quaternion();
const tmpAxis = new THREE.Vector3();

/** Rotates `bone` by `angle` about a world-space axis, on top of whatever the mixer just posed. */
function rotateBoneWorld(bone: THREE.Bone, worldAxis: THREE.Vector3, angle: number): void {
  if (!bone.parent) return;
  bone.parent.getWorldQuaternion(tmpParentQuat);
  tmpAxis.copy(worldAxis).applyQuaternion(tmpParentQuat.invert()).normalize();
  tmpQuat.setFromAxisAngle(tmpAxis, angle);
  bone.quaternion.premultiply(tmpQuat);
}

const tmpRight = new THREE.Vector3();
const tmpRootQuat = new THREE.Quaternion();

/**
 * Procedural typing layer for rigs without a typing clip (Higgsfield's library has none):
 * pitches both arms forward over the desk and taps the forearms. Must run after mixer.update(),
 * which resets the bones every frame, so nothing accumulates.
 */
export function applyTypingPose(rig: TypingRig, agentRoot: THREE.Object3D, t: number): void {
  agentRoot.getWorldQuaternion(tmpRootQuat);
  // Model faces +Z, so the character's right is -X in its own space.
  tmpRight.set(-1, 0, 0).applyQuaternion(tmpRootQuat);
  rigUpdate(rig.leftArm, 0.95 + Math.sin(t * 17) * 0.05);
  rigUpdate(rig.rightArm, 0.95 + Math.cos(t * 17) * 0.05);
  rigUpdate(rig.leftForeArm, 0.55 + Math.max(0, Math.sin(t * 17)) * 0.18);
  rigUpdate(rig.rightForeArm, 0.55 + Math.max(0, Math.cos(t * 17)) * 0.18);
  function rigUpdate(bone: THREE.Bone, angle: number) {
    bone.updateWorldMatrix(true, false);
    rotateBoneWorld(bone, tmpRight, angle);
  }
}

const tmpUp = new THREE.Vector3(0, 1, 0);

/**
 * Idle look-around: turns the head by `yaw` about world up and tips it by `pitch` about the
 * character's right axis, layered after mixer.update() like the typing pose.
 */
export function applyHeadLook(head: THREE.Bone, agentRoot: THREE.Object3D, yaw: number, pitch: number): void {
  agentRoot.getWorldQuaternion(tmpRootQuat);
  tmpRight.set(-1, 0, 0).applyQuaternion(tmpRootQuat);
  head.updateWorldMatrix(true, false);
  rotateBoneWorld(head, tmpUp, yaw);
  rotateBoneWorld(head, tmpRight, pitch);
}

/**
 * Builds a curved glow band over the agent's dark glass faceplate and parents it to the Head
 * bone, so it follows the idle and walk clips. Sized from the rig's Head → head_end span and
 * aimed with its headfront bone; returns null if the rig lacks them.
 */
export function attachVisorGlow(root: THREE.Object3D, material: THREE.Material): THREE.Mesh | null {
  const head = findBone(root, "Head");
  const headEnd = findBone(root, "head_end");
  const headFront = findBone(root, "headfront");
  if (!head || !headEnd || !headFront) return null;
  root.updateMatrixWorld(true);
  const pHead = head.getWorldPosition(new THREE.Vector3());
  const pEnd = headEnd.getWorldPosition(new THREE.Vector3());
  const pFront = headFront.getWorldPosition(new THREE.Vector3());
  const span = pHead.distanceTo(pEnd);
  if (span < 1e-4) return null;

  const centre = pHead.clone().lerp(pEnd, 0.5);
  const forward = new THREE.Vector3(pFront.x - centre.x, 0, pFront.z - centre.z);
  if (forward.lengthSq() < 1e-8) forward.set(0, 0, 1);
  forward.normalize();

  // Measured on the Meshy rig: span ≈ 0.23 m and the glass faceplate bulges ~0.13 m ahead of the
  // head centre. The band hugs that surface and wins the depth test via polygon offset; floating it
  // further out made it read as a collar from the default high camera.
  const radius = span * 0.58;
  // Front 130° of a sphere, a band ±26° around eye level; uv.x runs across the visor.
  const geo = new THREE.SphereGeometry(radius, 40, 10, Math.PI / 2 - 1.13, 2.27, Math.PI / 2 - 0.46, 0.92);
  const mesh = new THREE.Mesh(geo, material);
  mesh.position.copy(centre).addScaledVector(forward, span * 0.06);
  material.side = THREE.FrontSide; // the outer shell only; the inside would show through the open band
  material.polygonOffset = true;
  material.polygonOffsetFactor = -2;
  material.polygonOffsetUnits = -40;
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), forward);
  mesh.renderOrder = 2;
  mesh.frustumCulled = false;
  mesh.updateMatrixWorld(true); // parentless: its local transform is the world transform computed above
  head.attach(mesh); // keeps that world transform, then follows the bone
  return mesh;
}
