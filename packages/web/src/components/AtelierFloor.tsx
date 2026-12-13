import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader, type GLTF } from "three/addons/loaders/GLTFLoader.js";
import * as SkeletonUtils from "three/addons/utils/SkeletonUtils.js";
import { glowModeForBeacon, glowModeForPosture, type GlowColorKey } from "../lib/office-glow.ts";
import {
  CORE_POS,
  DAIS,
  DAIS_FRONT_Z,
  HALL,
  PILASTER_Z,
  RACK_POSITIONS,
  coreAgentSlot,
  hallWaypoint,
} from "../lib/hall-layout.ts";
import { buildHallDecor } from "./hall-decor.ts";
import { buildHallFurnishings } from "./hall-furnishings.ts";
import {
  OFFICE_ASSETS,
  applyHeadLook,
  applyTypingPose,
  attachVisorGlow,
  findBone,
  createGlowMaterial,
  findTypingRig,
  fitToBox,
  loadOfficeGlb,
  loadOfficeTexture,
  makeLightboxTexture,
  makeWallWashTexture,
  updateGlow,
  type GlowMaterial,
  type TypingRig,
} from "./office-scene.ts";
import type {
  CognitiveEffort,
  Conversation,
  EngineStatus,
  StoredMessage,
  TaskSummary,
  TaskView,
  Workspace,
} from "@co/core";
import { outsideContentBefore } from "@co/core";
import {
  deriveAtelierScene,
  type AgentDescriptor,
  type AgentPosture,
  type AtelierSceneModel,
  type BeaconKind,
  type StationDescriptor,
  type StationId,
} from "../lib/atelier-state.ts";
import { clearCustomAvatarGlb, loadCustomAvatarGlb, saveCustomAvatarGlb } from "../lib/avatar-store.ts";
import type { AtelierFrameMode, ThemeId } from "../state/prefs.ts";
import { HUE_COLOR, PALETTES, type ThemePalette } from "../lib/atelier-palette.ts";
import { idleLook, idleVariation, pickClipName, type IdleVariation } from "../lib/avatar-variation.ts";
import type { Draft } from "../state/useThread.ts";
import { ApprovalGate, PlanReview } from "./RunLedger.tsx";

export interface AtelierFloorProps {
  readonly theme: ThemeId;
  readonly fullscreen: boolean;
  readonly autoFollow: boolean;
  readonly onToggleAutoFollow: (next: boolean) => void;
  readonly frameMode: AtelierFrameMode;
  readonly onFrameModeChange: (next: AtelierFrameMode) => void;
  readonly onExitFullscreen?: () => void;
  readonly status: EngineStatus | null;
  readonly connected: boolean;
  readonly selectedModel: string | null;
  readonly draft: Draft | null;
  readonly messages: readonly StoredMessage[];
  readonly conversation: Conversation | null;
  readonly activeTask: TaskView | null;
  readonly recentRuns: readonly TaskSummary[];
  readonly activeWorkspace: Workspace | null;
  readonly workspaces: readonly Workspace[];
  readonly workspaceId: string | null;
  readonly onWorkspaceChange: (id: string) => void;
  readonly onSelectRun: (taskId: string) => void;
  readonly effort: CognitiveEffort;
  readonly onSendChat: (text: string) => Promise<boolean>;
  readonly onStopChat: () => void;
  readonly onDelegateTask: (goal: string) => Promise<boolean>;
}

interface StationRuntime {
  readonly id: StationId;
  readonly group: THREE.Group;
  readonly beaconMesh: THREE.Mesh;
  readonly beaconRing: THREE.Mesh;
  readonly screenCanvas: HTMLCanvasElement;
  readonly screenTex: THREE.CanvasTexture;
  readonly conduitPulse: THREE.Mesh;
  readonly conduitCurve: THREE.LineCurve3;
  readonly pistons?: readonly THREE.Mesh[];
  readonly archiveBooks?: readonly THREE.Mesh[];
  lastScreenSignature: string;
}

interface AgentRuntime {
  readonly id: string;
  readonly root: THREE.Group;
  readonly proceduralGroup: THREE.Group;
  readonly customGroup: THREE.Group;
  readonly body: THREE.Group;
  readonly head: THREE.Group;
  readonly visorMat: THREE.MeshStandardMaterial;
  readonly trimMat: THREE.MeshStandardMaterial;
  readonly armL: THREE.Group;
  readonly armR: THREE.Group;
  readonly legL: THREE.Group;
  readonly legR: THREE.Group;
  readonly thoughtHalo: THREE.Mesh;
  mixer: THREE.AnimationMixer | null;
  clips: readonly THREE.AnimationClip[];
  activeActionName: string | null;
  /** Task-state glow over the bundled agent's faceplate; null for procedural or custom avatars. */
  visorGlow: GlowMaterial | null;
  /** Arm bones for the procedural typing layer; null when the avatar's rig doesn't match. */
  typingRig: TypingRig | null;
  /** Height of the active .glb avatar, so halo and speech bubble clear its head. */
  glbHeight: number | null;
  /** Head bone of a rigged avatar, for the idle look-around layer. */
  headBone: THREE.Bone | null;
  /** This agent's own idle offset, pace and glances (stable per agent id). */
  readonly variation: IdleVariation;
  currentPos: THREE.Vector3;
  currentRotY: number;
  posture: AgentPosture;
  phaseOffset: number;
}

function createGearGeometry(innerR: number, outerR: number, teeth: number, thickness: number): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  const step = (Math.PI * 2) / teeth;
  const toothOuter = outerR + 0.11;
  for (let i = 0; i < teeth; i++) {
    const a0 = i * step;
    const a1 = a0 + step * 0.22;
    const a2 = a0 + step * 0.32;
    const a3 = a0 + step * 0.68;
    const a4 = a0 + step * 0.78;
    if (i === 0) shape.moveTo(Math.cos(a0) * outerR, Math.sin(a0) * outerR);
    else shape.lineTo(Math.cos(a0) * outerR, Math.sin(a0) * outerR);
    shape.lineTo(Math.cos(a1) * outerR, Math.sin(a1) * outerR);
    shape.lineTo(Math.cos(a2) * toothOuter, Math.sin(a2) * toothOuter);
    shape.lineTo(Math.cos(a3) * toothOuter, Math.sin(a3) * toothOuter);
    shape.lineTo(Math.cos(a4) * outerR, Math.sin(a4) * outerR);
  }
  shape.closePath();
  const hole = new THREE.Path();
  hole.absarc(0, 0, innerR, 0, Math.PI * 2, true);
  shape.holes.push(hole);

  const geo = new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.02, bevelSegments: 1 });
  geo.rotateX(Math.PI / 2);
  geo.center();
  return geo;
}

function paintMonitorCanvas(
  canvas: HTMLCanvasElement,
  tex: THREE.CanvasTexture,
  station: StationDescriptor,
  palette: ThemePalette,
) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.fillStyle = palette.screenBg;
  ctx.fillRect(0, 0, w, h);

  // Subtle top bar & border
  ctx.strokeStyle =
    station.beacon === "approval" || station.beacon === "plan"
      ? "#efb656"
      : station.beacon === "error"
        ? "#f3766f"
        : station.beacon === "ok"
          ? "#77cb7b"
          : palette.screenBorder;
  ctx.lineWidth = 4;
  ctx.strokeRect(2, 2, w - 4, h - 4);

  ctx.fillStyle = ctx.strokeStyle;
  ctx.fillRect(4, 4, w - 8, 28);

  ctx.fillStyle = "#081012";
  ctx.font = "bold 15px Consolas, monospace";
  ctx.fillText(station.label.toUpperCase().slice(0, 26), 12, 23);

  ctx.fillStyle = palette.screenTitle;
  ctx.font = "bold 14px Segoe UI, sans-serif";
  ctx.fillText(station.headline.slice(0, 34), 12, 52);

  ctx.fillStyle = palette.screenText;
  ctx.font = "13px Consolas, monospace";
  station.screenLines.slice(0, 3).forEach((line, idx) => {
    if (line.startsWith("Diff: +") || line.startsWith("= ")) ctx.fillStyle = "#77cb7b";
    else if (line.startsWith("⚑")) ctx.fillStyle = "#efb656";
    else ctx.fillStyle = palette.screenText;
    ctx.fillText(line.slice(0, 36), 12, 76 + idx * 22);
  });

  tex.needsUpdate = true;
}

function beaconHex(beacon: BeaconKind, palette: ThemePalette): number {
  switch (beacon) {
    case "approval":
    case "plan":
      return palette.warn;
    case "active":
      return palette.accent;
    case "thinking":
      return palette.violet;
    case "ok":
      return palette.ok;
    case "error":
      return palette.danger;
    case "none":
      return palette.ringMetal;
  }
}

/** Computes a target standing point in front of a station so the agent faces the desk cleanly. */
function computeAgentDeskSlot(station: StationDescriptor, agentIndexOffset = 0): { pos: THREE.Vector3; rotY: number } {
  if (station.id === "escapement-core") {
    // On the floor in front of the dais, facing the core; escalated steps line up side by side (Gear Train).
    const slot = coreAgentSlot(agentIndexOffset);
    return { pos: new THREE.Vector3(slot.x, 0, slot.z), rotY: Math.PI };
  }
  const offsetLocal = new THREE.Vector3(agentIndexOffset * 0.45, 0, 0.92);
  offsetLocal.applyAxisAngle(new THREE.Vector3(0, 1, 0), station.rotationY);
  return {
    pos: new THREE.Vector3(station.position.x + offsetLocal.x, 0, station.position.z + offsetLocal.z),
    // Face toward the desk (-Z in station local space)
    rotY: station.rotationY + Math.PI,
  };
}

/**
 * Moves an agent toward its target through the hall: out of its bench into the aisle lane,
 * along the lane, then into the target bench (hallWaypoint), so it never cuts through desks.
 */
function stepThroughHall(current: THREE.Vector3, target: THREE.Vector3, speed: number, dt: number): { arrived: boolean; heading: number } {
  const remaining = Math.hypot(target.x - current.x, target.z - current.z);
  if (remaining < 0.06) {
    current.copy(target);
    return { arrived: true, heading: 0 };
  }
  const wp = hallWaypoint({ x: current.x, z: current.z }, { x: target.x, z: target.z });
  const dx = wp.x - current.x;
  const dz = wp.z - current.z;
  const d = Math.hypot(dx, dz);
  if (d < 1e-6) return { arrived: false, heading: 0 };
  const step = Math.min(d, speed * dt);
  current.x += (dx / d) * step;
  current.z += (dz / d) * step;
  current.y = 0;
  return { arrived: false, heading: Math.atan2(dx, dz) };
}

export default function AtelierFloor({
  theme,
  fullscreen,
  autoFollow,
  onToggleAutoFollow,
  frameMode,
  onFrameModeChange,
  onExitFullscreen,
  status,
  connected,
  selectedModel,
  draft,
  messages,
  conversation,
  activeTask,
  recentRuns,
  activeWorkspace,
  workspaces,
  workspaceId,
  onWorkspaceChange,
  onSelectRun,
  onSendChat,
  onStopChat,
  onDelegateTask,
}: AtelierFloorProps) {
  const sceneModel = useMemo<AtelierSceneModel>(
    () =>
      deriveAtelierScene({
        status,
        connected,
        selectedModel,
        draft,
        messages,
        conversation,
        activeTask,
        recentRuns,
        activeWorkspace,
      }),
    [status, connected, selectedModel, draft, messages, conversation, activeTask, recentRuns, activeWorkspace],
  );

  const [selectedStationId, setSelectedStationId] = useState<StationId>("escapement-core");
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [gateError, setGateError] = useState<string | null>(null);
  const [avatarNotice, setAvatarNotice] = useState<string | null>(null);
  const [hasCustomGlb, setHasCustomGlb] = useState(false);
  const [quickMode, setQuickMode] = useState<"chat" | "delegate">("chat");
  const [quickPrompt, setQuickPrompt] = useState("");
  const [quickSending, setQuickSending] = useState(false);

  const mountRef = useRef<HTMLDivElement>(null);
  const bubbleRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const stationTagRefs = useRef<Map<StationId, HTMLButtonElement>>(new Map());
  const fileInputRef = useRef<HTMLInputElement>(null);

  const sceneModelRef = useRef<AtelierSceneModel>(sceneModel);
  sceneModelRef.current = sceneModel;

  const cameraGlideRef = useRef<{
    active: boolean;
    targetLookAt: THREE.Vector3;
    targetCamPos: THREE.Vector3;
  }>({
    active: false,
    targetLookAt: new THREE.Vector3(0, 0.8, -4),
    targetCamPos: new THREE.Vector3(0, 5.4, 11.5),
  });

  const customGlbLoaderRef = useRef<((buffer: ArrayBuffer | null) => void) | null>(null);
  const onToggleAutoFollowRef = useRef(onToggleAutoFollow);
  onToggleAutoFollowRef.current = onToggleAutoFollow;
  // Read by the render loop each frame, so switching modes never rebuilds the scene.
  const frameModeRef = useRef(frameMode);
  frameModeRef.current = frameMode;

  const focusStation = useCallback((stationId: StationId, openCard = true) => {
    setSelectedStationId(stationId);
    if (openCard) setInspectorOpen(true);
    const st = sceneModelRef.current.stations.find((s) => s.id === stationId);
    if (!st) return;
    if (stationId === "escapement-core") {
      cameraGlideRef.current = {
        active: true,
        targetLookAt: new THREE.Vector3(CORE_POS.x, 1.3, CORE_POS.z),
        targetCamPos: new THREE.Vector3(CORE_POS.x, 3.4, CORE_POS.z + 7.2),
      };
      return;
    }
    const look = new THREE.Vector3(st.position.x, 1.05, st.position.z);
    // Position camera nicely in front and slightly above the station
    const camOffset = new THREE.Vector3(0.7, 2.7, 3.8).applyAxisAngle(new THREE.Vector3(0, 1, 0), st.rotationY);
    cameraGlideRef.current = {
      active: true,
      targetLookAt: look,
      targetCamPos: look.clone().add(camOffset),
    };
  }, []);

  const resetOverviewCamera = useCallback(() => {
    cameraGlideRef.current = {
      active: true,
      // From the entrance, looking down the aisle to the dais.
      targetLookAt: new THREE.Vector3(0, 0.8, -4),
      targetCamPos: new THREE.Vector3(0, 5.4, 11.5),
    };
  }, []);

  const focusStationRef = useRef(focusStation);
  focusStationRef.current = focusStation;
  const lastAutoFocusedRef = useRef<StationId>("escapement-core");
  useEffect(() => {
    if (!autoFollow) return;
    const rec = sceneModel.recommendedFocusStationId;
    if (rec !== lastAutoFocusedRef.current) {
      lastAutoFocusedRef.current = rec;
      if (rec === "escapement-core") {
        setSelectedStationId("escapement-core");
        resetOverviewCamera();
      } else {
        focusStation(rec, Boolean(sceneModel.pendingApprovalStationId));
      }
    }
  }, [autoFollow, sceneModel.recommendedFocusStationId, sceneModel.pendingApprovalStationId, focusStation, resetOverviewCamera]);

  // ---------- Three.js Scene Lifecycle ----------
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const palette = PALETTES[theme];
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(palette.bg);
    scene.fog = new THREE.FogExp2(palette.fog, 0.018); // thinner: the hall is ~23 m deep from the entrance

    const camera = new THREE.PerspectiveCamera(42, Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight), 0.1, 80);
    camera.position.set(0, 5.4, 11.5);

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: false,
      });
    } catch {
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = theme === "paper" ? 1.05 : 1.15;
    container.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 2.6;
    controls.maxDistance = 22;
    controls.maxPolarAngle = Math.PI * 0.47;
    controls.target.set(0, 0.8, -4);

    let userInteracting = false;
    const onControlStart = () => {
      userInteracting = true;
      cameraGlideRef.current.active = false;
    };
    const onControlEnd = () => {
      userInteracting = false;
    };
    controls.addEventListener("start", onControlStart);
    controls.addEventListener("end", onControlEnd);

    // ---------- Lighting (zero shadow maps) ----------
    // Value ladder: lit aisle floor brightest, walls a step down (washes), racks silhouetted
    // against the back-lit dais. Ambient is kept low so those steps actually read.
    const darkRoom = theme !== "paper";
    const hemi = new THREE.HemisphereLight(darkRoom ? 0x9fb7c2 : 0xffffff, palette.floorMain, darkRoom ? 0.55 : 1.1);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(theme === "walnut" ? 0xffe2b0 : 0xf4f9fa, darkRoom ? 1.0 : 1.25);
    keyLight.position.set(4, 10, 8);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(palette.accent, darkRoom ? 0.35 : 0.2);
    rimLight.position.set(-4, 6, -10);
    scene.add(rimLight);

    const coreGlowLight = new THREE.PointLight(palette.accent, 1.6, 7, 1.6);
    coreGlowLight.position.set(CORE_POS.x, DAIS.height + 1.6, CORE_POS.z);
    scene.add(coreGlowLight);

    // Warm pools down the aisle from recessed ceiling lights (no visible fixture: a pendant
    // between the entrance camera and the dais would block the view of the core).
    const poolColor = theme === "graphite" ? 0xffe8c8 : theme === "walnut" ? 0xffdcae : 0xfff6e8;
    const aisleSpotZ = [4.2, 0.2, -3.8] as const;
    for (const z of aisleSpotZ) {
      const spot = new THREE.SpotLight(poolColor, darkRoom ? 42 : 12, 9, 0.6, 0.7, 2);
      spot.position.set(0, HALL.height - 0.25, z);
      spot.target.position.set(0, 0, z);
      scene.add(spot, spot.target);
    }

    // Back light behind the racks: rims their edges and lights the dais from behind.
    const backlightColor = theme === "graphite" ? 0xffcf8f : theme === "walnut" ? 0xffc27a : 0xfff0d6;
    const backLight = new THREE.PointLight(backlightColor, darkRoom ? 9 : 4, 8, 2);
    backLight.position.set(0, 2.4, HALL.zBack + 0.9);
    scene.add(backLight);

    // ---------- Disposables Tracker ----------
    const geometries: THREE.BufferGeometry[] = [];
    const materials: THREE.Material[] = [];
    const textures: THREE.Texture[] = [];
    const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => (geometries.push(g), g);
    const trackMat = <T extends THREE.Material>(m: T): T => (materials.push(m), m);
    const trackTex = <T extends THREE.Texture>(t: T): T => (textures.push(t), t);

    // ---------- Long Workshop Hall: shell, trims, pendants, dais ----------
    const hallCenterZ = (HALL.zFront + HALL.zBack) / 2;
    const roomMat = (color: number, roughness: number) =>
      trackMat(new THREE.MeshStandardMaterial({ color, roughness, metalness: 0.06, side: THREE.BackSide }));
    // Paper theme keeps light polarity: pale oak floor a step below limewashed walls.
    const floorMat = roomMat(darkRoom ? palette.floorMain : 0xd6c8ae, 0.55);
    const sideWallMat = roomMat(darkRoom ? 0x2b3337 : 0xece6da, 0.92);
    const endWallMat = roomMat(darkRoom ? 0x262d31 : 0xe6dfd2, 0.92);
    const ceilingMat = roomMat(darkRoom ? 0x0b1012 : 0xd9d2c4, 1);
    // BackSide box: the wall nearest the camera (and the ceiling, seen from above) cull
    // themselves, so the overview always looks into the hall.
    const room = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(HALL.width, HALL.height, HALL.length)), [
      sideWallMat, // +x
      sideWallMat, // -x
      ceilingMat, // +y
      floorMat, // -y
      endWallMat, // +z (entrance)
      endWallMat, // -z (behind the dais)
    ]);
    room.position.set(0, HALL.height / 2, hallCenterZ);
    scene.add(room);

    const halfW = HALL.width / 2;
    const brassMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: palette.brass,
        emissive: palette.brass,
        emissiveIntensity: darkRoom ? 0.18 : 0.04,
        roughness: 0.35,
        metalness: 0.85,
      }),
    );
    const pilasterMat = trackMat(new THREE.MeshStandardMaterial({ color: darkRoom ? 0x5a3f2c : 0xb59a78, roughness: 0.55, metalness: 0.1 }));
    const addBox = (w: number, h: number, d: number, x: number, y: number, z: number, mat: THREE.Material) => {
      const m = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(w, h, d)), mat);
      m.position.set(x, y, z);
      scene.add(m);
      return m;
    };
    // Brass skirting and crown on the side and back walls draw the floor/wall/ceiling edges.
    for (const sx of [-1, 1]) {
      addBox(0.05, 0.12, HALL.length, sx * (halfW - 0.03), 0.06, hallCenterZ, brassMat);
      addBox(0.05, 0.08, HALL.length, sx * (halfW - 0.03), HALL.height - 0.18, hallCenterZ, brassMat);
    }
    addBox(HALL.width, 0.12, 0.05, 0, 0.06, HALL.zBack + 0.03, brassMat);
    addBox(HALL.width, 0.08, 0.05, 0, HALL.height - 0.18, HALL.zBack + 0.03, brassMat);

    // Walnut pilasters every 4 m with a baked wall wash on either side (the sconces are in hall-furnishings.ts).
    const washTex = trackTex(makeWallWashTexture());
    const washMat = trackMat(
      new THREE.MeshBasicMaterial({
        map: washTex,
        color: poolColor,
        transparent: true,
        opacity: darkRoom ? 0.6 : 0.14,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    for (const z of PILASTER_Z) {
      for (const sx of [-1, 1]) {
        const x = sx * (halfW - 0.15);
        addBox(0.18, HALL.height, 0.36, sx * (halfW - 0.09), HALL.height / 2, z, pilasterMat);
        addBox(0.32, 0.06, 0.4, x, 0.2, z, brassMat);
        addBox(0.32, 0.06, 0.4, x, HALL.height - 0.4, z, brassMat);
        const wash = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(2.8, 3.2)), washMat);
        wash.position.set(sx * (halfW - 0.02), 1.75, z);
        wash.rotation.y = -sx * (Math.PI / 2);
        scene.add(wash);
      }
    }

    // The dais: core and racks raised at the far end, with a brass nosing and a task-state lip.
    const daisMat = trackMat(new THREE.MeshStandardMaterial({ color: darkRoom ? 0x1a1411 : 0xcfc3ae, roughness: 0.5, metalness: 0.2 }));
    addBox(DAIS.width, DAIS.height, DAIS.depth, 0, DAIS.height / 2, DAIS.centerZ, daisMat);
    addBox(DAIS.width + 0.04, 0.04, 0.06, 0, DAIS.height, DAIS_FRONT_Z, brassMat);
    const daisGlow = trackMat(createGlowMaterial(0.9));
    const daisLip = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(DAIS.width * 0.96, 0.08)), daisGlow);
    daisLip.position.set(0, DAIS.height * 0.5, DAIS_FRONT_Z + 0.004);
    scene.add(daisLip);

    // Back-lit grille behind the racks, framed in brass.
    const lightboxW = 7.6;
    const lightboxH = 2.9;
    const lightboxY = DAIS.height + 0.25 + lightboxH / 2;
    const lightbox = new THREE.Mesh(
      trackGeo(new THREE.PlaneGeometry(lightboxW, lightboxH)),
      trackMat(new THREE.MeshBasicMaterial({ map: trackTex(makeLightboxTexture()), color: backlightColor })),
    );
    lightbox.position.set(0, lightboxY, HALL.zBack + 0.04);
    scene.add(lightbox);
    addBox(lightboxW + 0.12, 0.06, 0.06, 0, lightboxY + lightboxH / 2 + 0.03, HALL.zBack + 0.06, brassMat);
    addBox(lightboxW + 0.12, 0.06, 0.06, 0, lightboxY - lightboxH / 2 - 0.03, HALL.zBack + 0.06, brassMat);
    for (const sx of [-1, 1]) addBox(0.06, lightboxH + 0.12, 0.06, sx * (lightboxW / 2 + 0.03), lightboxY, HALL.zBack + 0.06, brassMat);

    // Furnishings: aisle runner, grandfather clock (shows the real local time), framed paintings.
    const decor = buildHallDecor({
      scene,
      theme,
      brass: brassMat,
      maxAnisotropy: renderer.capabilities.getMaxAnisotropy(),
      trackGeo,
      trackMat,
      trackTex,
      alive: () => !disposed,
    });

    // ---------- Central GPU Escapement Core ----------
    const coreGroup = new THREE.Group();
    coreGroup.position.set(CORE_POS.x, DAIS.height, CORE_POS.z);
    coreGroup.userData = { stationId: "escapement-core" };
    scene.add(coreGroup);

    const plinth = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(1.55, 1.78, 0.32, 32)),
      trackMat(new THREE.MeshStandardMaterial({ color: palette.deskBody, roughness: 0.45, metalness: 0.55 })),
    );
    plinth.position.y = 0.16;
    coreGroup.add(plinth);

    const gearMatBrass = trackMat(
      new THREE.MeshStandardMaterial({
        color: palette.brass,
        emissive: palette.brass,
        emissiveIntensity: 0.12,
        roughness: 0.32,
        metalness: 0.82,
      }),
    );
    const gearMatAccent = trackMat(
      new THREE.MeshStandardMaterial({
        color: palette.accent,
        emissive: palette.accent,
        emissiveIntensity: 0.22,
        roughness: 0.28,
        metalness: 0.75,
      }),
    );

    const mainGear = new THREE.Mesh(trackGeo(createGearGeometry(0.45, 1.18, 16, 0.12)), gearMatBrass);
    mainGear.position.y = 0.42;
    coreGroup.add(mainGear);

    const upperGear = new THREE.Mesh(trackGeo(createGearGeometry(0.28, 0.78, 12, 0.1)), gearMatAccent);
    upperGear.position.y = 0.64;
    coreGroup.add(upperGear);

    const balanceRing = new THREE.Mesh(
      trackGeo(new THREE.TorusGeometry(1.32, 0.04, 12, 48)),
      trackMat(
        new THREE.MeshStandardMaterial({
          color: palette.accent,
          emissive: palette.accent,
          emissiveIntensity: 0.45,
          roughness: 0.2,
          metalness: 0.8,
        }),
      ),
    );
    balanceRing.rotation.x = Math.PI / 2;
    balanceRing.position.y = 1.05;
    coreGroup.add(balanceRing);

    // 4-Segment VRAM Column (Weights, KV, Compute, Display)
    const vramBands = [palette.accent, palette.brass, palette.violet, palette.ok].map((col, idx) => {
      const m = new THREE.Mesh(
        trackGeo(new THREE.CylinderGeometry(0.24, 0.24, 1, 24)),
        trackMat(
          new THREE.MeshStandardMaterial({
            color: col,
            emissive: col,
            emissiveIntensity: 0.5,
            transparent: true,
            opacity: 0.88,
            roughness: 0.18,
            metalness: 0.3,
          }),
        ),
      );
      m.position.y = 0.75 + idx * 0.25;
      coreGroup.add(m);
      return m;
    });

    // ---------- Stations Builder ----------
    const stationRuntimes = new Map<StationId, StationRuntime>();
    const pickables: THREE.Object3D[] = [plinth, mainGear, upperGear];

    const deskBodyMat = trackMat(new THREE.MeshStandardMaterial({ color: palette.deskBody, roughness: 0.6, metalness: 0.25 }));
    const deskTopMat = trackMat(new THREE.MeshStandardMaterial({ color: palette.deskTop, roughness: 0.45, metalness: 0.2 }));
    // Procedural desks, kept as invisible pick proxies once the generated desk model loads.
    const deskSlots = new Map<
      StationId,
      { group: THREE.Group; proxies: readonly THREE.Mesh[]; width: number; depth: number; hasShelf: boolean }
    >();
    const deskGlows = new Map<StationId, GlowMaterial>();
    // The dais lip is the core station's status strip.
    deskGlows.set("escapement-core", daisGlow);

    for (const st of sceneModelRef.current.stations) {
      const group = new THREE.Group();
      group.position.set(st.position.x, st.position.y, st.position.z);
      group.rotation.y = st.rotationY;
      group.userData = { stationId: st.id };
      scene.add(group);

      // Screen canvas texture (shared mechanism for crisp virtual monitors)
      const screenCanvas = document.createElement("canvas");
      screenCanvas.width = 320;
      screenCanvas.height = 160;
      const screenTex = trackTex(new THREE.CanvasTexture(screenCanvas));
      screenTex.colorSpace = THREE.SRGBColorSpace;
      paintMonitorCanvas(screenCanvas, screenTex, st, palette);

      let pistons: THREE.Mesh[] | undefined;
      let archiveBooks: THREE.Mesh[] | undefined;

      if (st.id !== "escapement-core") {
        // Subtle contact shadow disc under desk
        const shadowDisc = new THREE.Mesh(
          trackGeo(new THREE.CircleGeometry(1.3, 24)),
          trackMat(
            new THREE.MeshBasicMaterial({
              color: 0x000000,
              transparent: true,
              opacity: theme === "paper" ? 0.08 : 0.24,
              depthWrite: false,
            }),
          ),
        );
        shadowDisc.rotation.x = -Math.PI / 2;
        shadowDisc.position.y = 0.024;
        group.add(shadowDisc);

        // Desk tabletop & legs
        const tableWidth = st.id === "rag-archive" ? 2.1 : 1.75;
        const tableDepth = st.id === "drafting-table" ? 1.05 : 0.85;
        const ped = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(tableWidth - 0.16, 0.7, tableDepth - 0.16)), deskBodyMat);
        ped.position.y = 0.35;
        ped.userData = { stationId: st.id };
        group.add(ped);
        pickables.push(ped);

        const top = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(tableWidth, 0.08, tableDepth)), deskTopMat);
        top.position.y = 0.74;
        if (st.id === "drafting-table") top.rotation.x = 0.14;
        top.userData = { stationId: st.id };
        group.add(top);
        pickables.push(top);
        deskSlots.set(st.id, { group, proxies: [ped, top], width: tableWidth, depth: tableDepth, hasShelf: st.id === "rag-archive" });

        // Virtual monitor displaying live telemetry/code/diffs
        const monitorGroup = new THREE.Group();
        monitorGroup.position.set(0, st.id === "drafting-table" ? 1.12 : 1.14, -0.18);
        monitorGroup.rotation.x = -0.08;
        group.add(monitorGroup);

        const bezel = new THREE.Mesh(
          trackGeo(new THREE.BoxGeometry(1.24, 0.66, 0.05)),
          trackMat(new THREE.MeshStandardMaterial({ color: 0x0f1517, roughness: 0.4, metalness: 0.6 })),
        );
        bezel.userData = { stationId: st.id };
        monitorGroup.add(bezel);
        pickables.push(bezel);

        const screenFace = new THREE.Mesh(
          trackGeo(new THREE.PlaneGeometry(1.16, 0.58)),
          trackMat(new THREE.MeshBasicMaterial({ map: screenTex })),
        );
        screenFace.position.z = 0.028;
        screenFace.userData = { stationId: st.id };
        monitorGroup.add(screenFace);
        pickables.push(screenFace);

        // Station-specific props
        if (st.id === "drafting-table") {
          const blueprintPad = new THREE.Mesh(
            trackGeo(new THREE.PlaneGeometry(1.35, 0.72)),
            trackMat(
              new THREE.MeshStandardMaterial({
                color: palette.accent,
                emissive: palette.accent,
                emissiveIntensity: 0.25,
                roughness: 0.4,
              }),
            ),
          );
          blueprintPad.rotation.x = -Math.PI / 2 + 0.14;
          blueprintPad.position.set(0, 0.8, 0.08);
          group.add(blueprintPad);
        } else if (st.id === "pal-forge") {
          pistons = [0, 1, 2].map((idx) => {
            const p = new THREE.Mesh(
              trackGeo(new THREE.CylinderGeometry(0.08, 0.08, 0.42, 16)),
              gearMatBrass,
            );
            p.position.set(-0.52 + idx * 0.22, 0.96, 0.16);
            group.add(p);
            return p;
          });
        } else if (st.id === "rag-archive") {
          // Back bookshelf frame + glowing index volumes
          const shelf = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(2.1, 1.85, 0.34)), deskBodyMat);
          shelf.position.set(0, 0.92, -0.52);
          shelf.userData = { stationId: st.id };
          group.add(shelf);
          pickables.push(shelf);

          archiveBooks = [];
          const bookColors = [palette.accent, palette.brass, palette.violet, palette.ok];
          for (let row = 0; row < 2; row++) {
            for (let b = 0; b < 6; b++) {
              const col = bookColors[(row * 6 + b) % bookColors.length]!;
              const book = new THREE.Mesh(
                trackGeo(new THREE.BoxGeometry(0.18, 0.34, 0.22)),
                trackMat(
                  new THREE.MeshStandardMaterial({
                    color: col,
                    emissive: col,
                    emissiveIntensity: 0.25,
                    roughness: 0.35,
                  }),
                ),
              );
              book.position.set(-0.72 + b * 0.28, 0.98 + row * 0.48, -0.44);
              group.add(book);
              archiveBooks.push(book);
            }
          }
        } else {
          // Keyboard pad + status desk lamp on workbenches & dialogue desk
          const kb = new THREE.Mesh(
            trackGeo(new THREE.BoxGeometry(0.56, 0.025, 0.22)),
            trackMat(new THREE.MeshStandardMaterial({ color: 0x101719, roughness: 0.5 })),
          );
          kb.position.set(0, 0.79, 0.16);
          group.add(kb);
        }
      }

      // Overhead Beacon + Halo Ring
      const beaconMat = trackMat(
        new THREE.MeshStandardMaterial({
          color: palette.accent,
          emissive: palette.accent,
          emissiveIntensity: 0.65,
          roughness: 0.2,
          metalness: 0.5,
        }),
      );
      const beaconMesh = new THREE.Mesh(trackGeo(new THREE.OctahedronGeometry(0.16, 0)), beaconMat);
      beaconMesh.position.y = st.id === "escapement-core" ? 2.25 : 1.85;
      beaconMesh.userData = { stationId: st.id };
      group.add(beaconMesh);
      pickables.push(beaconMesh);

      const beaconRing = new THREE.Mesh(
        trackGeo(new THREE.TorusGeometry(0.28, 0.022, 10, 32)),
        trackMat(
          new THREE.MeshStandardMaterial({
            color: palette.accent,
            emissive: palette.accent,
            emissiveIntensity: 0.5,
            transparent: true,
            opacity: 0.85,
          }),
        ),
      );
      beaconRing.rotation.x = Math.PI / 2;
      beaconRing.position.y = beaconMesh.position.y;
      group.add(beaconRing);

      // Radial floor conduit from Escapement Core to this station + traveling energy packet
      const startPt = new THREE.Vector3(CORE_POS.x, 0.02, DAIS_FRONT_Z);
      const endPt = new THREE.Vector3(st.position.x, 0.02, st.position.z);
      const conduitCurve = new THREE.LineCurve3(startPt, endPt);
      if (st.id !== "escapement-core") {
        const lineGeo = trackGeo(new THREE.BufferGeometry().setFromPoints([startPt, endPt]));
        const line = new THREE.Line(
          lineGeo,
          trackMat(new THREE.LineBasicMaterial({ color: palette.ringMetal, transparent: true, opacity: 0.45 })),
        );
        scene.add(line);
      }
      const conduitPulse = new THREE.Mesh(
        trackGeo(new THREE.SphereGeometry(0.075, 12, 12)),
        trackMat(new THREE.MeshBasicMaterial({ color: palette.accent })),
      );
      conduitPulse.visible = false;
      scene.add(conduitPulse);

      stationRuntimes.set(st.id, {
        id: st.id,
        group,
        beaconMesh,
        beaconRing,
        screenCanvas,
        screenTex,
        conduitPulse,
        conduitCurve,
        ...(pistons ? { pistons } : {}),
        ...(archiveBooks ? { archiveBooks } : {}),
        lastScreenSignature: `${st.headline}|${st.beacon}|${st.screenLines.join("\n")}`,
      });
    }

    // Fixtures, furniture, architecture and activity-driven motion (chandeliers, windows, gears, status board…).
    const furnishings = buildHallFurnishings({
      scene,
      theme,
      brass: brassMat,
      maxAnisotropy: renderer.capabilities.getMaxAnisotropy(),
      trackGeo,
      trackMat,
      trackTex,
      alive: () => !disposed,
      lightColor: poolColor,
      // Flat bench tops only: the drafting table's top is tilted.
      benches: [...deskSlots].filter(([id]) => id !== "drafting-table").map(([, slot]) => slot),
    });

    // ---------- Articulated Agents Builder ----------
    const agentRuntimes = new Map<string, AgentRuntime>();
    const chassisMat = trackMat(new THREE.MeshStandardMaterial({ color: palette.chassis, roughness: 0.42, metalness: 0.25 }));
    const jointMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x1c2529, roughness: 0.55, metalness: 0.5 }));

    sceneModelRef.current.agents.forEach((ag, idx) => {
      const homeSt = sceneModelRef.current.stations.find((s) => s.id === ag.homeStation) ?? sceneModelRef.current.stations[0]!;
      const slot = computeAgentDeskSlot(homeSt, 0);

      const root = new THREE.Group();
      root.position.copy(slot.pos);
      root.rotation.y = slot.rotY;
      root.userData = { stationId: ag.targetStation, agentId: ag.id };
      scene.add(root);

      const proceduralGroup = new THREE.Group();
      const customGroup = new THREE.Group();
      customGroup.visible = false;
      root.add(proceduralGroup);
      root.add(customGroup);

      const hueHex = palette[HUE_COLOR[ag.accentHue]];
      const trimMat = trackMat(
        new THREE.MeshStandardMaterial({
          color: hueHex,
          emissive: hueHex,
          emissiveIntensity: 0.22,
          roughness: 0.32,
          metalness: 0.55,
        }),
      );
      const visorMat = trackMat(
        new THREE.MeshStandardMaterial({
          color: hueHex,
          emissive: hueHex,
          emissiveIntensity: 0.85,
          roughness: 0.15,
        }),
      );

      // Ground contact shadow
      const footShadow = new THREE.Mesh(
        trackGeo(new THREE.CircleGeometry(0.32, 18)),
        trackMat(
          new THREE.MeshBasicMaterial({
            color: 0x000000,
            transparent: true,
            opacity: theme === "paper" ? 0.12 : 0.28,
            depthWrite: false,
          }),
        ),
      );
      footShadow.rotation.x = -Math.PI / 2;
      footShadow.position.y = 0.026;
      root.add(footShadow);

      const body = new THREE.Group();
      body.position.y = 0.56;
      proceduralGroup.add(body);

      const torso = new THREE.Mesh(trackGeo(new THREE.CapsuleGeometry(0.19, 0.26, 8, 16)), chassisMat);
      torso.userData = { agentId: ag.id };
      body.add(torso);
      pickables.push(torso);

      const collar = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.205, 0.215, 0.1, 18)), trimMat);
      collar.position.y = 0.14;
      collar.userData = { agentId: ag.id };
      body.add(collar);

      // Head + Visor
      const head = new THREE.Group();
      head.position.y = 0.38;
      body.add(head);

      const cranium = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.32, 0.26, 0.28)), chassisMat);
      cranium.userData = { agentId: ag.id };
      head.add(cranium);
      pickables.push(cranium);

      const visor = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.24, 0.08, 0.03)), visorMat);
      visor.position.set(0, 0.01, 0.14);
      head.add(visor);

      const antenna = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.015, 0.02, 0.12, 8)), trimMat);
      antenna.position.set(0, 0.18, 0);
      head.add(antenna);

      // Articulated Arms
      const armL = new THREE.Group();
      armL.position.set(-0.25, 0.12, 0);
      body.add(armL);
      const armLMesh = new THREE.Mesh(trackGeo(new THREE.CapsuleGeometry(0.055, 0.24, 6, 10)), jointMat);
      armLMesh.position.y = -0.14;
      armL.add(armLMesh);

      const armR = new THREE.Group();
      armR.position.set(0.25, 0.12, 0);
      body.add(armR);
      const armRMesh = new THREE.Mesh(trackGeo(new THREE.CapsuleGeometry(0.055, 0.24, 6, 10)), jointMat);
      armRMesh.position.y = -0.14;
      armR.add(armRMesh);

      // Articulated Legs
      const legL = new THREE.Group();
      legL.position.set(-0.09, 0.34, 0);
      proceduralGroup.add(legL);
      const legLMesh = new THREE.Mesh(trackGeo(new THREE.CapsuleGeometry(0.06, 0.22, 6, 10)), jointMat);
      legLMesh.position.y = -0.14;
      legL.add(legLMesh);

      const legR = new THREE.Group();
      legR.position.set(0.09, 0.34, 0);
      proceduralGroup.add(legR);
      const legRMesh = new THREE.Mesh(trackGeo(new THREE.CapsuleGeometry(0.06, 0.22, 6, 10)), jointMat);
      legRMesh.position.y = -0.14;
      legR.add(legRMesh);

      // Floating Thought Halo
      const thoughtHalo = new THREE.Mesh(
        trackGeo(new THREE.TorusGeometry(0.24, 0.018, 8, 28)),
        trackMat(new THREE.MeshBasicMaterial({ color: palette.violet })),
      );
      thoughtHalo.rotation.x = Math.PI / 2;
      thoughtHalo.position.y = 1.28;
      thoughtHalo.visible = false;
      root.add(thoughtHalo);

      agentRuntimes.set(ag.id, {
        id: ag.id,
        root,
        proceduralGroup,
        customGroup,
        body,
        head,
        visorMat,
        trimMat,
        armL,
        armR,
        legL,
        legR,
        thoughtHalo,
        mixer: null,
        clips: [],
        activeActionName: null,
        visorGlow: null,
        typingRig: null,
        glbHeight: null,
        headBone: null,
        variation: idleVariation(ag.id, idx),
        currentPos: slot.pos.clone(),
        currentRotY: slot.rotY,
        posture: ag.posture,
        phaseOffset: idx * 1.17,
      });
    });

    // ---------- Generated Office Environment (Higgsfield textures + GLB props) ----------
    // Everything below loads asynchronously and degrades to the procedural floor if a file is missing.
    let disposed = false;
    const maxAniso = renderer.capabilities.getMaxAnisotropy();
    const glowColors: Record<GlowColorKey, number> = {
      accent: palette.accent,
      violet: palette.violet,
      warn: palette.warn,
      danger: palette.danger,
    };

    // The walnut/felt/slate surfaces are dark by design; the light "paper" theme keeps its own look.
    if (theme !== "paper") {
      // ~2.4 m floor tiles over the 12 x 21 m floor.
      void loadOfficeTexture(OFFICE_ASSETS.floor, HALL.width / 2.4, HALL.length / 2.4, maxAniso).then((tex) => {
        if (disposed || !tex) return;
        floorMat.map = trackTex(tex);
        floorMat.color.setHex(0xffffff);
        floorMat.needsUpdate = true;
      });
      // The felt is already charcoal; a light cool/warm tint keeps its texture visible while
      // the washes and lit aisle carry the value separation.
      const wallTint = theme === "walnut" ? 0xc9b8a6 : 0xb4bcc4;
      void loadOfficeTexture(OFFICE_ASSETS.wall, HALL.length / 2.6, HALL.height / 2.6, maxAniso).then((tex) => {
        if (disposed || !tex) return;
        sideWallMat.map = trackTex(tex);
        sideWallMat.color.setHex(wallTint);
        sideWallMat.needsUpdate = true;
      });
      void loadOfficeTexture(OFFICE_ASSETS.wall, HALL.width / 2.6, HALL.height / 2.6, maxAniso).then((tex) => {
        if (disposed || !tex) return;
        endWallMat.map = trackTex(tex);
        endWallMat.color.setHex(wallTint);
        endWallMat.needsUpdate = true;
      });

      void loadOfficeTexture(OFFICE_ASSETS.divider, 1, 1, maxAniso).then((tex) => {
        if (disposed || !tex) return;
        trackTex(tex);
        const glassMat = trackMat(
          new THREE.MeshStandardMaterial({
            map: tex,
            transparent: true,
            opacity: 0.8,
            roughness: 0.18,
            metalness: 0.35,
            side: THREE.DoubleSide,
            depthWrite: false,
          }),
        );
        for (const slot of deskSlots.values()) {
          if (slot.hasShelf) continue; // the archive's bookshelf already backs it
          const panel = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(slot.width + 0.15, 1.5)), glassMat);
          panel.position.set(0, 0.85, -(slot.depth / 2 + 0.28));
          slot.group.add(panel);
        }
      });
    }

    void loadOfficeGlb(OFFICE_ASSETS.desk).then((gltf) => {
      if (disposed || !gltf) return;
      for (const [stationId, slot] of deskSlots) {
        const desk = gltf.scene.clone(true);
        fitToBox(desk, slot.width, 0.78, slot.depth);
        desk.traverse((o) => {
          o.userData = { stationId };
        });
        slot.group.add(desk);
        // The box proxies stay pickable (raycasts ignore visibility) and are far cheaper to hit-test.
        for (const p of slot.proxies) p.visible = false;

        const glowMat = trackMat(createGlowMaterial(0.95));
        const strip = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(slot.width * 0.8, 0.035)), glowMat);
        // Sits on the model's own recessed status strip, just under the 0.78 m tabletop edge.
        strip.position.set(0, 0.722, slot.depth / 2 + 0.006);
        slot.group.add(strip);
        deskGlows.set(stationId, glowMat);
      }
    });

    void loadOfficeGlb(OFFICE_ASSETS.serverCore).then((gltf) => {
      if (disposed || !gltf) return;
      const size = new THREE.Box3().setFromObject(gltf.scene).getSize(new THREE.Vector3());
      const s = size.y > 0.01 ? 2.1 / size.y : 1;
      // The pair of racks stands on the dais behind the core, silhouetted against the lightbox.
      for (const p of RACK_POSITIONS) {
        const rack = gltf.scene.clone(true);
        fitToBox(rack, size.x * s, 2.1, size.z * s);
        const holder = new THREE.Group();
        holder.position.set(p.x, DAIS.height, p.z);
        holder.add(rack);
        scene.add(holder);
      }
    });

    // ---------- Agent Avatars: bundled clockwork agent, or the user's custom .glb ----------
    const BUNDLED_AGENT_HEIGHT = 1.45; // a realistic humanoid; custom avatars keep the chibi 1.15 m
    const CUSTOM_AGENT_HEIGHT = 1.15;
    const gltfLoader = new GLTFLoader();
    const avatarPickables = new Set<THREE.Object3D>();
    let avatarToken = 0; // the latest request wins if a bundled load resolves after an upload

    const applyAgentModel = (gltf: GLTF | null, clips: readonly THREE.AnimationClip[], bundled: boolean) => {
      for (let i = pickables.length - 1; i >= 0; i--) if (avatarPickables.has(pickables[i]!)) pickables.splice(i, 1);
      avatarPickables.clear();
      const height = bundled ? BUNDLED_AGENT_HEIGHT : CUSTOM_AGENT_HEIGHT;
      const srcHeight = gltf ? new THREE.Box3().setFromObject(gltf.scene).getSize(new THREE.Vector3()).y : 0;
      const scale = srcHeight > 0.01 ? height / srcHeight : 1;

      for (const rt of agentRuntimes.values()) {
        rt.customGroup.clear();
        rt.mixer = null;
        rt.clips = [];
        rt.activeActionName = null;
        rt.visorGlow = null;
        rt.typingRig = null;
        rt.headBone = null;
        rt.glbHeight = null;
        if (!gltf) {
          rt.customGroup.visible = false;
          rt.proceduralGroup.visible = true;
          continue;
        }
        const cloned = SkeletonUtils.clone(gltf.scene);
        cloned.scale.setScalar(scale);
        const cBox = new THREE.Box3().setFromObject(cloned);
        cloned.position.y = -cBox.min.y;
        cloned.traverse((child) => {
          child.userData = { agentId: rt.id };
          if (child instanceof THREE.Mesh) {
            pickables.push(child);
            avatarPickables.add(child);
          }
        });
        rt.customGroup.add(cloned);
        rt.customGroup.visible = true;
        rt.proceduralGroup.visible = false;
        rt.glbHeight = height;
        if (clips.length > 0) {
          rt.mixer = new THREE.AnimationMixer(cloned);
          rt.clips = clips;
        }
        rt.typingRig = findTypingRig(cloned);
        rt.headBone = findBone(cloned, "Head");
        if (bundled) {
          const glow = trackMat(createGlowMaterial(0.9));
          const visor = attachVisorGlow(cloned, glow);
          if (visor) {
            trackGeo(visor.geometry);
            rt.visorGlow = glow;
          }
        }
      }
    };

    const applyBundledAgent = async () => {
      const token = ++avatarToken;
      const [agent, walk, ...idles] = await Promise.all([
        loadOfficeGlb(OFFICE_ASSETS.agent),
        loadOfficeGlb(OFFICE_ASSETS.agentWalk),
        ...OFFICE_ASSETS.agentIdles.map((url) => loadOfficeGlb(url)),
      ]);
      if (disposed || token !== avatarToken) return;
      // Clip names carry "Idle…" / "Casual_Walk", which pickClipName keys on; a missing extra idle
      // file just leaves fewer idle variants.
      const extraIdles = idles.flatMap((g) => g?.animations ?? []);
      applyAgentModel(agent, agent ? [...agent.animations, ...extraIdles, ...(walk?.animations ?? [])] : [], true);
    };

    const applyCustomGlbBuffer = (buffer: ArrayBuffer | null) => {
      if (!buffer) {
        setHasCustomGlb(false);
        void applyBundledAgent();
        return;
      }
      const token = ++avatarToken;
      gltfLoader.parse(
        buffer.slice(0),
        "",
        (gltf) => {
          if (disposed || token !== avatarToken) return;
          applyAgentModel(gltf, gltf.animations, false);
          setHasCustomGlb(true);
        },
        () => {
          setAvatarNotice("Couldn't parse that .glb model. Keeping the current agents.");
        },
      );
    };
    customGlbLoaderRef.current = applyCustomGlbBuffer;

    void loadCustomAvatarGlb("global").then((saved) => {
      if (disposed) return;
      if (saved) applyCustomGlbBuffer(saved);
      else void applyBundledAgent();
    });

    // ---------- Click-to-Focus Raycasting ----------
    const raycaster = new THREE.Raycaster();
    const pointerDown = new THREE.Vector2();
    const onPointerDown = (e: PointerEvent) => {
      pointerDown.set(e.clientX, e.clientY);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (Math.hypot(e.clientX - pointerDown.x, e.clientY - pointerDown.y) > 5) return;
      const rect = renderer.domElement.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1,
        -(((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1),
      );
      raycaster.setFromCamera(ndc, camera);
      const hits = raycaster.intersectObjects(pickables, true);
      const hit = hits[0];
      if (!hit) return;

      let obj: THREE.Object3D | null = hit.object;
      while (obj) {
        const agentId = obj.userData?.["agentId"] as string | undefined;
        if (agentId) {
          const ag = sceneModelRef.current.agents.find((a) => a.id === agentId);
          if (ag) {
            onToggleAutoFollowRef.current(false);
            focusStationRef.current(ag.targetStation, true);
            return;
          }
        }
        const stId = obj.userData?.["stationId"] as StationId | undefined;
        if (stId) {
          onToggleAutoFollowRef.current(false);
          focusStationRef.current(stId, true);
          return;
        }
        obj = obj.parent;
      }
    };
    renderer.domElement.addEventListener("pointerdown", onPointerDown);
    renderer.domElement.addEventListener("pointerup", onPointerUp);

    // ---------- ResizeObserver ----------
    let prevW = container.clientWidth;
    let prevH = container.clientHeight;
    const resizeObserver = new ResizeObserver(() => {
      if (!container) return;
      const w = Math.max(1, container.clientWidth);
      const h = Math.max(1, container.clientHeight);
      if (w === prevW && h === prevH) return;
      prevW = w;
      prevH = h;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      renderer.render(scene, camera);
    });
    resizeObserver.observe(container);

    // ---------- Co-Tenancy Frame-Rate Governor & Animation Loop ----------
    let rafId = 0;
    let lastTime = performance.now();
    let accumRenderMs = 0;
    const projVec = new THREE.Vector3();

    const animate = (now: number) => {
      rafId = window.requestAnimationFrame(animate);
      if (document.hidden) {
        lastTime = now;
        return;
      }
      const rawDt = Math.min(0.1, (now - lastTime) / 1000);
      lastTime = now;

      const model = sceneModelRef.current;
      const anyActiveWork =
        model.escapement.busy ||
        model.escapement.swapping ||
        model.pendingApprovalStationId !== null ||
        model.agents.some((a) => a.posture !== "idle");

      // Smooth: capped at ~60 FPS. On 144-240 Hz laptop panels an uncapped loop rendered 2-4x more frames, each
      // a full PBR + MSAA pass competing with the local model for the same GPU. 13.5 ms (just under 1000/60) keeps
      // 120/144/240 Hz panels at 60-72 FPS and 60 Hz panels at every frame.
      // Eco (GPU co-tenancy with the local model): 60 FPS while gliding/orbiting, 30 while agents work, 12 idle.
      const targetIntervalMs =
        frameModeRef.current === "smooth" ? 13.5 : userInteracting || cameraGlideRef.current.active ? 16 : anyActiveWork ? 33 : 80;
      accumRenderMs += rawDt * 1000;
      if (accumRenderMs < targetIntervalMs) return;
      const dt = Math.min(0.1, accumRenderMs / 1000);
      accumRenderMs = 0;
      const t = now * 0.001;
      decor.update(t);
      furnishings.update(t, dt, model, camera);

      // 1. Camera Glide Tween
      if (cameraGlideRef.current.active) {
        controls.target.lerp(cameraGlideRef.current.targetLookAt, Math.min(1, dt * 6.5));
        camera.position.lerp(cameraGlideRef.current.targetCamPos, Math.min(1, dt * 5.2));
        if (
          controls.target.distanceTo(cameraGlideRef.current.targetLookAt) < 0.03 &&
          camera.position.distanceTo(cameraGlideRef.current.targetCamPos) < 0.05
        ) {
          cameraGlideRef.current.active = false;
        }
      }
      controls.update();

      // 2. Escapement Core Physics
      const esc = model.escapement;
      const radPerSec = (esc.rpm * Math.PI * 2) / 60;
      const dirSign = esc.swapping ? Math.sin(t * 4) : 1;
      mainGear.rotation.y += radPerSec * dt * dirSign;
      upperGear.rotation.y -= radPerSec * 1.45 * dt * dirSign;
      balanceRing.rotation.z = Math.sin(t * (esc.busy ? 4.5 : 1.4)) * 0.14;

      const thermalColor = esc.spillover
        ? palette.danger
        : esc.temperatureC !== null && esc.temperatureC >= 80
          ? palette.warn
          : palette.accent;
      (balanceRing.material as THREE.MeshStandardMaterial).color.setHex(thermalColor);
      (balanceRing.material as THREE.MeshStandardMaterial).emissive.setHex(thermalColor);
      coreGlowLight.color.setHex(thermalColor);
      coreGlowLight.intensity = esc.busy ? 2.1 + Math.sin(t * 6) * 0.35 : 1.2;

      // Update 4-band VRAM crystal stack
      const ratios = [esc.weightsRatio, esc.kvRatio, esc.computeRatio, esc.displayRatio];
      let stackY = 0.72;
      ratios.forEach((r, idx) => {
        const band = vramBands[idx]!;
        const h = Math.max(0.06, r * 1.15);
        band.scale.set(1, h, 1);
        band.position.y = stackY + h / 2;
        stackY += h + 0.025;
      });

      // 3. Stations, Virtual Monitors, Beacons & Conduit Packets
      for (const st of model.stations) {
        const rt = stationRuntimes.get(st.id);
        if (!rt) continue;

        const sig = `${st.headline}|${st.beacon}|${st.screenLines.join("\n")}`;
        if (sig !== rt.lastScreenSignature) {
          rt.lastScreenSignature = sig;
          paintMonitorCanvas(rt.screenCanvas, rt.screenTex, st, palette);
        }

        const bHex = beaconHex(st.beacon, palette);
        const bMat = rt.beaconMesh.material as THREE.MeshStandardMaterial;
        const rMat = rt.beaconRing.material as THREE.MeshStandardMaterial;
        bMat.color.setHex(bHex);
        bMat.emissive.setHex(bHex);
        rMat.color.setHex(bHex);
        rMat.emissive.setHex(bHex);

        const deskGlow = deskGlows.get(st.id);
        if (deskGlow) updateGlow(deskGlow, glowModeForBeacon(st.beacon), glowColors, t);

        const isAlerting = st.beacon === "approval" || st.beacon === "plan" || st.beacon === "error";
        const isBusy = st.beacon === "active" || st.beacon === "thinking";
        rt.beaconMesh.visible = st.beacon !== "none";
        rt.beaconRing.visible = st.beacon !== "none";
        if (st.beacon !== "none") {
          rt.beaconMesh.rotation.y += dt * (isAlerting ? 3.4 : 1.6);
          const pulse = isAlerting ? 1 + Math.sin(t * 7) * 0.24 : isBusy ? 1 + Math.sin(t * 4) * 0.12 : 1;
          rt.beaconMesh.scale.setScalar(pulse);
          rt.beaconRing.scale.setScalar(pulse);
        }

        // Conduit energy packet traveling between Core and active station
        if (st.id !== "escapement-core" && (isBusy || isAlerting)) {
          rt.conduitPulse.visible = true;
          (rt.conduitPulse.material as THREE.MeshBasicMaterial).color.setHex(bHex);
          const progress = (t * 0.85 + st.position.x * 0.1) % 1;
          rt.conduitCurve.getPoint(progress < 0 ? progress + 1 : progress, rt.conduitPulse.position);
        } else {
          rt.conduitPulse.visible = false;
        }

        // PAL pistons animation
        if (rt.pistons) {
          const speed = st.beacon === "active" ? 9 : 1.2;
          const amp = st.beacon === "active" ? 0.14 : 0.02;
          rt.pistons.forEach((p, idx) => {
            p.position.y = 0.96 + Math.sin(t * speed + idx * 2.1) * amp;
          });
        }

        // RAG archive book glow proportional to indexedChunks
        if (rt.archiveBooks) {
          const litCount = model.indexedChunks > 0 ? Math.min(rt.archiveBooks.length, Math.max(3, Math.ceil(model.indexedChunks / 15))) : 2;
          rt.archiveBooks.forEach((book, idx) => {
            const mat = book.material as THREE.MeshStandardMaterial;
            mat.emissiveIntensity = idx < litCount ? (st.beacon === "active" ? 0.65 + Math.sin(t * 5 + idx) * 0.25 : 0.32) : 0.05;
          });
        }

        // Project station label button to 2D overlay
        const tagBtn = stationTagRefs.current.get(st.id);
        if (tagBtn) {
          projVec.set(st.position.x, st.id === "escapement-core" ? 2.55 : 2.15, st.position.z);
          projVec.project(camera);
          if (projVec.z > 1 || projVec.z < -1) {
            tagBtn.style.opacity = "0";
            tagBtn.style.pointerEvents = "none";
            tagBtn.style.visibility = "hidden";
          } else {
            const sx = (projVec.x * 0.5 + 0.5) * container.clientWidth;
            const sy = (-projVec.y * 0.5 + 0.5) * container.clientHeight;
            tagBtn.style.opacity = "1";
            tagBtn.style.pointerEvents = "auto";
            tagBtn.style.visibility = "visible";
            tagBtn.style.transform = `translate3d(${Math.round(sx)}px, ${Math.round(sy)}px, 0) translate(-50%, -100%)`;
          }
        }
      }

      // 4. Agents Movement & Articulated Posture Choreography
      const occupantsByStation = new Map<StationId, number>();
      for (const ag of model.agents) {
        const rt = agentRuntimes.get(ag.id);
        if (!rt) continue;
        const targetSt = model.stations.find((s) => s.id === ag.targetStation) ?? model.stations[0]!;
        const countAtStation = occupantsByStation.get(targetSt.id) ?? 0;
        occupantsByStation.set(targetSt.id, countAtStation + 1);
        const slotIndex = countAtStation === 0 ? 0 : countAtStation % 2 === 1 ? Math.ceil(countAtStation / 2) : -Math.ceil(countAtStation / 2);
        const slot = computeAgentDeskSlot(targetSt, slotIndex);

        const step = stepThroughHall(rt.currentPos, slot.pos, 2.35, dt);
        rt.root.position.copy(rt.currentPos);
        const desiredRot = step.arrived ? slot.rotY : step.heading;
        // Shortest-angle angular interpolation
        let diff = desiredRot - rt.currentRotY;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        rt.currentRotY += diff * Math.min(1, dt * 8);
        rt.root.rotation.y = rt.currentRotY;

        const effectivePosture: AgentPosture = !step.arrived ? "walking" : ag.posture;
        rt.posture = effectivePosture;
        const ph = t + rt.phaseOffset;

        // Thought halo visibility
        rt.thoughtHalo.visible = effectivePosture === "thinking";
        if (rt.thoughtHalo.visible) {
          rt.thoughtHalo.rotation.z = t * 2.5;
          rt.thoughtHalo.position.y = (rt.glbHeight !== null ? rt.glbHeight + 0.14 : 1.26) + Math.sin(ph * 3.5) * 0.04;
        }
        if (rt.visorGlow) updateGlow(rt.visorGlow, glowModeForPosture(effectivePosture), glowColors, t);

        // Visor color feedback
        const baseHue = palette[HUE_COLOR[ag.accentHue]];
        rt.visorMat.emissive.setHex(
          effectivePosture === "awaiting_approval"
            ? palette.warn
            : effectivePosture === "alert"
              ? palette.danger
              : effectivePosture === "thinking"
                ? palette.violet
                : baseHue,
        );

        // Update GLTF AnimationMixer if a custom .glb with clips is active
        if (rt.mixer && rt.clips.length > 0) {
          const clipNames = rt.clips.map((c) => c.name);
          const wantsTyping = effectivePosture === "typing" || effectivePosture === "computing";
          // The animation library has no typing clip, so typing plays over the agent's own idle.
          const clipKeyword =
            effectivePosture === "walking"
              ? "walk"
              : wantsTyping && clipNames.some((n) => n.toLowerCase().includes("typ"))
                ? "typ"
                : "idle";
          const clipName = pickClipName(clipNames, clipKeyword, rt.variation.clipSlot);
          const clip = rt.clips.find((c) => c.name === clipName);
          if (clip && rt.activeActionName !== clip.name) {
            const prevClip = rt.clips.find((c) => c.name === rt.activeActionName);
            const prev = prevClip ? rt.mixer.existingAction(prevClip) : null;
            const next = rt.mixer.clipAction(clip);
            next.reset();
            // Each agent enters the clip at its own point and pace, so the floor never moves in lockstep.
            next.time = rt.variation.startFraction * clip.duration;
            next.timeScale = clipKeyword === "walk" ? 1 + (rt.variation.timeScale - 1) * 0.4 : rt.variation.timeScale;
            next.play();
            if (prev && prev !== next) prev.crossFadeTo(next, 0.35, false);
            rt.activeActionName = clip.name;
          }
          rt.mixer.update(dt);
          if (rt.typingRig && wantsTyping) {
            applyTypingPose(rt.typingRig, rt.root, t);
          } else if (rt.headBone && (effectivePosture === "idle" || effectivePosture === "reading")) {
            const look = idleLook(rt.variation, t);
            applyHeadLook(rt.headBone, rt.root, look.yaw, look.pitch);
          }
        }

        // Procedural skeleton articulation
        if (rt.proceduralGroup.visible) {
          rt.body.position.y = 0.56;
          rt.head.rotation.set(0, 0, 0);
          rt.armL.rotation.set(0, 0, 0);
          rt.armR.rotation.set(0, 0, 0);
          rt.legL.rotation.set(0, 0, 0);
          rt.legR.rotation.set(0, 0, 0);

          switch (effectivePosture) {
            case "walking": {
              const swing = Math.sin(t * 10);
              rt.legL.rotation.x = swing * 0.55;
              rt.legR.rotation.x = -swing * 0.55;
              rt.armL.rotation.x = -swing * 0.45;
              rt.armR.rotation.x = swing * 0.45;
              rt.body.position.y = 0.56 + Math.abs(Math.cos(t * 10)) * 0.04;
              break;
            }
            case "typing":
            case "computing": {
              rt.armL.rotation.x = -0.95 + Math.sin(t * 18) * 0.16;
              rt.armR.rotation.x = -0.95 + Math.cos(t * 18) * 0.16;
              rt.head.rotation.y = Math.sin(ph * 2.2) * 0.14;
              rt.head.rotation.x = 0.08;
              break;
            }
            case "thinking": {
              rt.armR.rotation.x = -1.25;
              rt.armR.rotation.z = -0.25;
              rt.head.rotation.z = 0.12;
              rt.head.rotation.y = Math.sin(ph * 1.3) * 0.2;
              break;
            }
            case "reading": {
              rt.armL.rotation.x = -0.65;
              rt.armR.rotation.x = -0.65;
              rt.head.rotation.x = 0.16;
              rt.head.rotation.y = Math.sin(ph * 1.8) * 0.18;
              break;
            }
            case "awaiting_approval": {
              rt.armR.rotation.x = -2.45 + Math.sin(t * 6) * 0.25;
              rt.armR.rotation.z = -0.2;
              rt.body.position.y = 0.56 + Math.abs(Math.sin(t * 4)) * 0.03;
              break;
            }
            case "celebrating": {
              rt.armL.rotation.x = -2.6;
              rt.armL.rotation.z = 0.3;
              rt.armR.rotation.x = -2.6;
              rt.armR.rotation.z = -0.3;
              rt.body.position.y = 0.56 + Math.abs(Math.sin(t * 6)) * 0.07;
              break;
            }
            case "alert": {
              rt.head.rotation.y = Math.sin(t * 12) * 0.25;
              rt.armL.rotation.z = 0.35;
              rt.armR.rotation.z = -0.35;
              break;
            }
            case "idle": {
              rt.body.position.y = 0.56 + Math.sin(ph * 1.8) * 0.015;
              rt.head.rotation.y = Math.sin(ph * 0.7) * 0.16;
              break;
            }
          }
        }

        // Project Agent Speech Bubble to 2D overlay
        const bubbleBtn = bubbleRefs.current.get(ag.id);
        if (bubbleBtn) {
          if (!ag.speechBubble) {
            bubbleBtn.style.opacity = "0";
            bubbleBtn.style.pointerEvents = "none";
            bubbleBtn.style.visibility = "hidden";
          } else {
            projVec.set(rt.currentPos.x, rt.glbHeight !== null ? rt.glbHeight + 0.34 : 1.48, rt.currentPos.z);
            projVec.project(camera);
            if (projVec.z > 1 || projVec.z < -1) {
              bubbleBtn.style.opacity = "0";
              bubbleBtn.style.pointerEvents = "none";
              bubbleBtn.style.visibility = "hidden";
            } else {
              const sx = (projVec.x * 0.5 + 0.5) * container.clientWidth;
              const sy = (-projVec.y * 0.5 + 0.5) * container.clientHeight;
              bubbleBtn.style.opacity = "1";
              bubbleBtn.style.pointerEvents = "auto";
              bubbleBtn.style.visibility = "visible";
              bubbleBtn.style.transform = `translate3d(${Math.round(sx)}px, ${Math.round(sy)}px, 0) translate(-50%, -100%)`;
            }
          }
        }
      }

      renderer.render(scene, camera);
    };

    // Render initial frame immediately so the canvas and projected tags never flash blank on mount
    accumRenderMs = 1000;
    renderer.render(scene, camera);
    rafId = window.requestAnimationFrame(animate);

    return () => {
      disposed = true;
      window.cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      renderer.domElement.removeEventListener("pointerdown", onPointerDown);
      renderer.domElement.removeEventListener("pointerup", onPointerUp);
      controls.removeEventListener("start", onControlStart);
      controls.removeEventListener("end", onControlEnd);
      controls.dispose();
      // Cached GLB scenes are cloned, so this renderer's 'dispose' listeners sit on *shared* geometries,
      // materials and textures. renderer.dispose() never removes those listeners, so their closures kept every
      // old WebGL context (~150 MB of MSAA buffers each) alive across Desk/Split toggles and theme switches.
      // Disposing them here releases this renderer's GPU copies only. CPU data and images stay in the module
      // cache, and the next renderer re-uploads them.
      scene.traverse((o) => {
        const mesh = o as THREE.Mesh;
        mesh.geometry?.dispose();
        const mats = mesh.material ? (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) : [];
        for (const mat of mats) {
          for (const value of Object.values(mat)) if (value instanceof THREE.Texture) value.dispose();
          mat.dispose();
        }
      });
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
      for (const tx of textures) tx.dispose();
      renderer.dispose();
      // Free the drawing buffer and context now, not at GC or Chrome's 16-context eviction.
      renderer.forceContextLoss();
      renderer.domElement.remove();
      customGlbLoaderRef.current = null;
    };
  }, [theme]);

  // ---------- Custom .GLB Upload / Reset ----------
  const onPickGlbFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      await saveCustomAvatarGlb("global", buf);
      customGlbLoaderRef.current?.(buf);
      setAvatarNotice(`Loaded custom 3D avatar (${file.name}).`);
    } catch (err) {
      setAvatarNotice(err instanceof Error ? err.message : "Couldn't load .glb file.");
    }
  };

  const onResetAvatars = async () => {
    await clearCustomAvatarGlb("global");
    customGlbLoaderRef.current?.(null);
    setAvatarNotice("Restored the default clockwork agents.");
  };

  // ---------- Quick Dispatch (Fullscreen Mode) ----------
  const onQuickSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = quickPrompt.trim();
    if (!trimmed || quickSending) return;
    setQuickSending(true);
    try {
      const ok = quickMode === "chat" ? await onSendChat(trimmed) : await onDelegateTask(trimmed);
      if (ok) setQuickPrompt("");
    } finally {
      setQuickSending(false);
    }
  };

  const selectedStation =
    sceneModel.stations.find((s) => s.id === selectedStationId) ?? sceneModel.stations[0]!;
  const stationAgents = sceneModel.agents.filter((a) => a.targetStation === selectedStation.id);
  const pendingGateCall = selectedStation.pendingCall;
  const showPlanReviewIn3D =
    selectedStation.id === "drafting-table" && activeTask?.task.state === "awaiting_plan_approval";

  return (
    <section className="atelier" aria-label="3D office view" data-fullscreen={fullscreen ? "true" : "false"}>
      <div className="atelier__canvas" ref={mountRef} />

      {/* Projected 3D Station Header Pills */}
      <div className="atelier__overlay-layer" aria-hidden="false">
        {sceneModel.stations.map((st) => (
          <button
            key={st.id}
            type="button"
            ref={(el) => {
              if (el) stationTagRefs.current.set(st.id, el);
              else stationTagRefs.current.delete(st.id);
            }}
            className="atelier__tag"
            data-beacon={st.beacon}
            data-selected={st.id === selectedStation.id ? "true" : "false"}
            onClick={() => {
              onToggleAutoFollow(false);
              focusStation(st.id, true);
            }}
          >
            <span className="atelier__tag-name">{st.label}</span>
            {st.badge ? <span className="atelier__tag-badge">{st.badge}</span> : null}
          </button>
        ))}

        {/* Projected 3D Agent Speech Bubbles */}
        {sceneModel.agents.map((ag) => (
          <button
            key={ag.id}
            type="button"
            ref={(el) => {
              if (el) bubbleRefs.current.set(ag.id, el);
              else bubbleRefs.current.delete(ag.id);
            }}
            className="atelier__bubble"
            data-approval={ag.pendingApproval ? "true" : "false"}
            onClick={() => {
              onToggleAutoFollow(false);
              focusStation(ag.targetStation, true);
            }}
          >
            <strong>{ag.name}:</strong> {ag.speechBubble ?? ""}
          </button>
        ))}
      </div>

      {/* Top-Left Toolbar & Agent Roster Strip */}
      <header className="atelier__hud-top">
        <div className="atelier__toolbar">
          <button
            type="button"
            className="btn"
            onClick={() => {
              onToggleAutoFollow(false);
              setSelectedStationId("escapement-core");
              resetOverviewCamera();
            }}
            title="Reset camera to full Atelier floor overview"
          >
            Overview
          </button>
          <button
            type="button"
            className="btn"
            aria-pressed={autoFollow}
            onClick={() => onToggleAutoFollow(!autoFollow)}
            title="Automatically pan camera to active agents and approval gates"
            style={autoFollow ? { borderColor: "var(--accent)", color: "var(--accent)" } : undefined}
          >
            {autoFollow ? "● Auto-Follow" : "○ Auto-Follow"}
          </button>
          {sceneModel.pendingApprovalStationId ? (
            <button
              type="button"
              className="btn btn--primary"
              style={{ background: "var(--warn)", color: "#1c1200" }}
              onClick={() => focusStation(sceneModel.pendingApprovalStationId!, true)}
            >
              ⚑ Jump to Pending Gate
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn--quiet"
            onClick={() => fileInputRef.current?.click()}
            title="Load a local .glb 3D character model (Mixamo / Synty / custom) — zero cloud"
          >
            {hasCustomGlb ? "Change .glb Avatar" : "+ Custom .glb Avatar"}
          </button>
          {hasCustomGlb ? (
            <button type="button" className="btn btn--quiet" onClick={() => void onResetAvatars()}>
              Reset Avatars
            </button>
          ) : null}
          <input ref={fileInputRef} type="file" accept=".glb" hidden onChange={(e) => void onPickGlbFile(e)} />
          <button
            type="button"
            className="btn"
            style={frameMode === "smooth" ? { borderColor: "var(--accent)", color: "var(--accent)" } : undefined}
            aria-pressed={frameMode === "smooth"}
            title={
              frameMode === "smooth"
                ? "Smooth: renders up to 60 FPS. Click for Eco, which caps frames (12 idle / 30 busy) to leave GPU headroom for the local model."
                : "Eco: frame caps (12 idle / 30 busy / 60 while moving) leave GPU headroom for the local model. Click for Smooth."
            }
            onClick={() => onFrameModeChange(frameMode === "smooth" ? "eco" : "smooth")}
          >
            {frameMode === "smooth" ? "Smooth animation" : "Battery-saver animation"}
          </button>
          {fullscreen && onExitFullscreen ? (
            <button type="button" className="btn" onClick={onExitFullscreen}>
              Split View
            </button>
          ) : null}
        </div>

        {/* Quick Clickable Specialist Roster */}
        <div className="atelier__roster" role="list" aria-label="Atelier agents">
          {sceneModel.agents.map((ag) => (
            <button
              key={ag.id}
              type="button"
              role="listitem"
              className="atelier__agent-chip"
              data-posture={ag.posture}
              data-approval={ag.pendingApproval ? "true" : "false"}
              onClick={() => {
                onToggleAutoFollow(false);
                focusStation(ag.targetStation, true);
              }}
              title={`${ag.name} (${ag.role}) — ${ag.posture.replaceAll("_", " ")}`}
            >
              <span className="atelier__agent-dot" data-hue={ag.accentHue} />
              <span>{ag.name}</span>
              {ag.pendingApproval ? <span style={{ color: "var(--warn)" }}>⚑</span> : null}
            </button>
          ))}
        </div>

        {avatarNotice ? (
          <div className="atelier__notice" role="status">
            <span>{avatarNotice}</span>
            <button type="button" className="btn btn--quiet icon-btn" aria-label="Dismiss notice" onClick={() => setAvatarNotice(null)}>
              ✕
            </button>
          </div>
        ) : null}
      </header>

      {/* Top-Right / Docked Station Inspector + Direct In-3D Approval Gate / Plan Review */}
      {inspectorOpen ? (
        <aside className="atelier__inspector" aria-label={`Station inspector: ${selectedStation.label}`}>
          <div className="atelier__inspector-head">
            <div>
              <div className="ledger__eyebrow">{selectedStation.roleTitle.toUpperCase()}</div>
              <h3 className="atelier__inspector-title">{selectedStation.label}</h3>
            </div>
            <button
              type="button"
              className="btn btn--quiet icon-btn"
              aria-label="Collapse station inspector"
              onClick={() => setInspectorOpen(false)}
            >
              ✕
            </button>
          </div>

          <p className="atelier__inspector-headline">{selectedStation.headline}</p>

          <pre className="atelier__terminal">
            {selectedStation.screenLines.join("\n")}
          </pre>

          {stationAgents.length > 0 ? (
            <div className="atelier__inspector-agents">
              {stationAgents.map((ag) => (
                <span key={ag.id} className="pill">
                  {ag.name} · {ag.posture.replaceAll("_", " ")}
                </span>
              ))}
            </div>
          ) : null}

          {gateError ? (
            <div className="turn__error" role="alert">
              <p>{gateError}</p>
              <button type="button" className="btn btn--quiet" onClick={() => setGateError(null)}>
                Dismiss
              </button>
            </div>
          ) : null}

          {/* Direct In-3D Plan Review or Tool Approval Gate! */}
          {showPlanReviewIn3D && activeTask ? (
            <div className="atelier__gate-embed">
              <PlanReview view={activeTask} onError={setGateError} />
            </div>
          ) : null}

          {pendingGateCall ? (
            <div className="atelier__gate-embed">
              <ApprovalGate
                call={pendingGateCall}
                onError={setGateError}
                outside={activeTask ? outsideContentBefore(activeTask.toolCalls, pendingGateCall.id) : null}
              />
            </div>
          ) : null}

          {fullscreen && recentRuns.length > 0 ? (
            <div className="atelier__runs-bar">
              <label htmlFor="atelier-run-select" className="ledger__eyebrow">
                ACTIVE DELEGATION RUN
              </label>
              <select
                id="atelier-run-select"
                value={activeTask?.task.id ?? ""}
                onChange={(e) => e.target.value && onSelectRun(e.target.value)}
              >
                {!activeTask ? <option value="">Select a run to inspect…</option> : null}
                {recentRuns.slice(0, 12).map((r) => (
                  <option key={r.id} value={r.id}>
                    [{r.state.replaceAll("_", " ")}] {r.goal.slice(0, 48)}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
        </aside>
      ) : (
        <button
          type="button"
          className="btn atelier__reopen-btn"
          onClick={() => setInspectorOpen(true)}
        >
          Inspect: {selectedStation.label}
        </button>
      )}

      {/* Fullscreen Quick-Dispatch Composer */}
      {fullscreen ? (
        <form className="atelier__dispatch" onSubmit={(e) => void onQuickSubmit(e)}>
          <div className="mode-switch" role="group" aria-label="Dispatch mode">
            <button type="button" aria-pressed={quickMode === "chat"} onClick={() => setQuickMode("chat")}>
              Chat
            </button>
            <button type="button" aria-pressed={quickMode === "delegate"} onClick={() => setQuickMode("delegate")}>
              Delegate
            </button>
          </div>
          {quickMode === "delegate" && workspaces.length > 0 ? (
            <select
              aria-label="Target workspace"
              value={workspaceId ?? ""}
              onChange={(e) => onWorkspaceChange(e.target.value)}
            >
              {workspaces.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          ) : null}
          <input
            className="atelier__dispatch-input"
            placeholder={
              quickMode === "chat"
                ? "Ask anything…"
                : "Describe a task for the AI team, e.g. \"summarize this folder into notes.md\"…"
            }
            value={quickPrompt}
            onChange={(e) => setQuickPrompt(e.target.value)}
          />
          {draft ? (
            <button type="button" className="btn btn--danger" onClick={onStopChat}>
              Stop
            </button>
          ) : (
            <button
              type="submit"
              className="btn btn--primary"
              disabled={quickSending || quickPrompt.trim().length === 0 || (quickMode === "delegate" && !workspaceId)}
            >
              {quickMode === "chat" ? "Send" : "Plan & Dispatch"}
            </button>
          )}
        </form>
      ) : null}
    </section>
  );
}
