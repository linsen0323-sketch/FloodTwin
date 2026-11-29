import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { AGENT_SAFE, AGENT_TRAPPED, AGENT_VULNERABLE } from "../engine/evacuationSolver";
import { soundscape } from "../engine/soundscape";
import type {
  AiRiskHotspot,
  EngineeringPlanBlueprint,
  EngineeringState,
  EngineeringTool,
  EvacuationState,
  LayerVisibility,
  Point2,
  SceneDefinition,
  SimulationState,
  VisualStyleMode,
} from "../engine/types";
import {
  createArchitecturalPlinth,
  createAtmosphereSkyDome,
  createContactShadowTexture,
  createContourLines,
  createGridGeometry,
  createHippedRoofGeometry,
  createLabelPinStem,
  createMiniatureTrees,
  createRealisticBuildingTextures,
  createRealisticTerrainTextures,
  createRescueDroneFleet,
  createRoofTexture,
  createSceneInfrastructure,
  createStreetLights,
  createWaterCutawaySkirt,
  scaleBoxUVs,
  type BuildingTextureKind,
  type BuildingTextureSet,
} from "./sceneGeometry";
import { createPhysicalWaterMaterial } from "./waterShader";

export type CameraPresetId = "aerial" | "focus" | "street" | "cutaway";

export interface TerrainProbe {
  x: number;
  z: number;
  elevation: number;
  depth: number;
  velocity: number;
}

interface Scene3DProps {
  scene: SceneDefinition;
  getState: () => SimulationState;
  getEvacuationState: () => EvacuationState;
  layers: LayerVisibility;
  visualStyle: VisualStyleMode;
  hudsVisible: boolean;
  aiOpen: boolean;
  engineering: EngineeringState;
  previewPlan?: EngineeringPlanBlueprint | null;
  hotspots?: AiRiskHotspot[];
  showHotspots?: boolean;
  showCrossSection?: boolean;
  crossSectionZ?: number;
  focusTarget?: { x: number; z: number; seq: number } | null;
  activeTool: EngineeringTool;
  cameraPreset?: { id: CameraPresetId; seq: number };
  onAddWall: (points: Point2[]) => void;
  onAddPump: (point: Point2) => void;
  onAddShelter: (point: Point2) => void;
  onHoverProbe?: (probe: TerrainProbe | null) => void;
  onFocusHotspot?: (hotspot: AiRiskHotspot) => void;
  registerCapture: (capture: () => string) => void;
  rainIntensity: number;
  drainageEfficiency: number;
  running: boolean;
  onFps: (fps: number) => void;
}

const shallowColor = new THREE.Color("#2A85D2");
const mediumColor = new THREE.Color("#0E5499");
const warningColor = new THREE.Color("#CF7112");
const dangerColor = new THREE.Color("#BF2B22");
const waterColor = new THREE.Color();

const sunnySunColor = new THREE.Color("#FFF4E2");
const stormSunColor = new THREE.Color("#C6D4E4");
const sunnyFogColor = new THREE.Color("#D4E4F4");
const stormFogColor = new THREE.Color("#9EB0C2");
const sunnyZenith = new THREE.Color("#2B6BB8");
const stormZenith = new THREE.Color("#51677E");
const sunnyHorizon = new THREE.Color("#D4E4F4");
const stormHorizon = new THREE.Color("#A8B9CA");

function smoothstep(min: number, max: number, value: number): number {
  const ratio = Math.max(0, Math.min(1, (value - min) / (max - min)));
  return ratio * ratio * (3 - 2 * ratio);
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function setWaterColor(depth: number, target: THREE.Color): void {
  if (depth < 0.35) target.copy(shallowColor).lerp(mediumColor, smoothstep(0.02, 0.35, depth));
  else if (depth < 0.6) target.copy(mediumColor).lerp(warningColor, (depth - 0.35) / 0.25);
  else target.copy(warningColor).lerp(dangerColor, Math.min(1, (depth - 0.6) / 0.3));
}

function terrainElevationAt(scene: SceneDefinition, x: number, z: number): number {
  const column = Math.max(0, Math.min(scene.grid.width - 1, Math.round(x / scene.grid.cellSize + (scene.grid.width - 1) / 2)));
  const row = Math.max(0, Math.min(scene.grid.height - 1, Math.round(z / scene.grid.cellSize + (scene.grid.height - 1) / 2)));
  return scene.terrain[row * scene.grid.width + column];
}

function sampleTerrainBilinear(scene: SceneDefinition, x: number, z: number): number {
  const { width, height, cellSize } = scene.grid;
  const gx = Math.max(0, Math.min(width - 1.0001, x / cellSize + (width - 1) / 2));
  const gz = Math.max(0, Math.min(height - 1.0001, z / cellSize + (height - 1) / 2));
  const col0 = Math.floor(gx);
  const row0 = Math.floor(gz);
  const col1 = Math.min(width - 1, col0 + 1);
  const row1 = Math.min(height - 1, row0 + 1);
  const fx = gx - col0;
  const fz = gz - row0;
  const h00 = scene.terrain[row0 * width + col0];
  const h10 = scene.terrain[row0 * width + col1];
  const h01 = scene.terrain[row1 * width + col0];
  const h11 = scene.terrain[row1 * width + col1];
  return (h00 * (1 - fx) + h10 * fx) * (1 - fz) + (h01 * (1 - fx) + h11 * fx) * fz;
}

function gridCellAt(scene: SceneDefinition, x: number, z: number): number {
  const column = Math.max(0, Math.min(scene.grid.width - 1, Math.round(x / scene.grid.cellSize + (scene.grid.width - 1) / 2)));
  const row = Math.max(0, Math.min(scene.grid.height - 1, Math.round(z / scene.grid.cellSize + (scene.grid.height - 1) / 2)));
  return row * scene.grid.width + column;
}

function computeFov(width: number, height: number): number {
  const aspect = width / Math.max(1, height);
  return aspect < 1.05 ? Math.min(58, 41 / Math.max(0.72, aspect)) : 41;
}

function computePresetPose(scene: SceneDefinition, preset: CameraPresetId): { pos: THREE.Vector3; target: THREE.Vector3 } {
  const focus = scene.nursingHome;
  if (preset === "focus") {
    return {
      pos: new THREE.Vector3(focus.x + 34, 24, focus.z + 38),
      target: new THREE.Vector3(focus.x, 2.5, focus.z),
    };
  }
  if (preset === "street") {
    return {
      pos: new THREE.Vector3(focus.x + 44, 11.5, focus.z + 48),
      target: new THREE.Vector3(focus.x, 4.2, focus.z),
    };
  }
  if (preset === "cutaway") {
    return {
      pos: new THREE.Vector3(68, 16, 82),
      target: new THREE.Vector3(2, 0.5, 16),
    };
  }
  return {
    pos: new THREE.Vector3(76, 33, 85),
    target: new THREE.Vector3(0, 4.5, 0),
  };
}

function segmentHitsAABB(
  p0: THREE.Vector3,
  p1: THREE.Vector3,
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
  maxT: number,
): boolean {
  let tMin = 0.008;
  let tMax = maxT;
  const checkAxis = (o: number, d: number, mn: number, mx: number) => {
    if (Math.abs(d) < 1e-6) return o >= mn && o <= mx;
    const inv = 1 / d;
    let t1 = (mn - o) * inv;
    let t2 = (mx - o) * inv;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    return tMin <= tMax;
  };
  return (
    checkAxis(p0.x, p1.x - p0.x, minX, maxX) &&
    checkAxis(p0.y, p1.y - p0.y, minY, maxY) &&
    checkAxis(p0.z, p1.z - p0.z, minZ, maxZ)
  );
}

function pointToAABBDistance(
  p: THREE.Vector3,
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
): number {
  const dx = Math.max(minX - p.x, 0, p.x - maxX);
  const dy = Math.max(minY - p.y, 0, p.y - maxY);
  const dz = Math.max(minZ - p.z, 0, p.z - maxZ);
  return Math.hypot(dx, dy, dz);
}

export default function Scene3D({
  scene,
  getState,
  getEvacuationState,
  layers,
  visualStyle,
  hudsVisible,
  aiOpen,
  engineering,
  previewPlan = null,
  hotspots = [],
  showHotspots = false,
  showCrossSection = false,
  crossSectionZ,
  focusTarget = null,
  activeTool,
  cameraPreset,
  onAddWall,
  onAddPump,
  onAddShelter,
  onHoverProbe,
  onFocusHotspot,
  registerCapture,
  rainIntensity,
  drainageEfficiency,
  running,
  onFps,
}: Scene3DProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const pinElementsRef = useRef<(HTMLDivElement | null)[]>([]);
  const hotspotElementsRef = useRef<(HTMLButtonElement | null)[]>([]);
  const propsRef = useRef({
    getState,
    getEvacuationState,
    layers,
    visualStyle,
    hudsVisible,
    aiOpen,
    engineering,
    previewPlan,
    hotspots,
    showHotspots,
    showCrossSection,
    crossSectionZ,
    focusTarget,
    activeTool,
    cameraPreset,
    onAddWall,
    onAddPump,
    onAddShelter,
    onHoverProbe,
    rainIntensity,
    drainageEfficiency,
    running,
    onFps,
  });
  const [renderError, setRenderError] = useState(false);
  propsRef.current = {
    getState,
    getEvacuationState,
    layers,
    visualStyle,
    hudsVisible,
    aiOpen,
    engineering,
    previewPlan,
    hotspots,
    showHotspots,
    showCrossSection,
    crossSectionZ,
    focusTarget,
    activeTool,
    cameraPreset,
    onAddWall,
    onAddPump,
    onAddShelter,
    onHoverProbe,
    rainIntensity,
    drainageEfficiency,
    running,
    onFps,
  };

  const pinAnchors = useMemo(() => {
    const labels = scene.labels.map((labelConfig) => {
      const accent = labelConfig.id === "care" || labelConfig.id === "metro" || labelConfig.id === "teaching" ? "#D97706" : "#0A66E6";
      const pinX = labelConfig.id === "canal" ? -12 : labelConfig.x;
      const pinZ = labelConfig.id === "canal" ? 40 : labelConfig.z;
      const baseY = terrainElevationAt(scene, pinX, pinZ);
      const topY = baseY + Math.max(labelConfig.yOffset, 4.8);
      return {
        id: `label-${labelConfig.id}`,
        title: labelConfig.title,
        accent,
        x: pinX,
        z: pinZ,
        baseY: baseY + 0.1,
        topY,
        hasStem: true,
      };
    });
    const baseShelters = scene.shelters.filter((s) => !s.id.startsWith("T-")).map((shelter) => ({
      id: `shelter-${shelter.id}`,
      title: shelter.name,
      accent: "#14805A",
      x: shelter.x,
      z: shelter.z,
      baseY: shelter.elevation + 0.35,
      topY: shelter.elevation + 8.6,
      hasStem: true,
    }));
    const tempShelters = engineering.temporaryShelters.map((shelter, idx) => ({
      id: `temp-shelter-${shelter.id}`,
      title: `临时避难所 #${idx + 1}`,
      accent: "#14805A",
      x: shelter.x,
      z: shelter.z,
      baseY: shelter.elevation + 0.25,
      topY: shelter.elevation + 4.2,
      hasStem: false,
    }));
    const pumps = engineering.pumps.map((pump, idx) => {
      const elev = scene.terrain[pump.gridY * scene.grid.width + pump.gridX];
      return {
        id: `pump-${pump.id}`,
        title: `强排泵站 #${idx + 1}`,
        accent: "#0A66E6",
        x: pump.x,
        z: pump.z,
        baseY: elev + 0.2,
        topY: elev + 3.2,
        hasStem: false,
      };
    });
    return [...labels, ...baseShelters, ...tempShelters, ...pumps];
  }, [scene, engineering.pumps, engineering.temporaryShelters]);

  const pinAnchorsRef = useRef(pinAnchors);
  pinAnchorsRef.current = pinAnchors;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: false,
        powerPreference: "high-performance",
        preserveDrawingBuffer: true,
      });
    } catch {
      setRenderError(true);
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2.5));
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.04;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.domElement.setAttribute("aria-label", "可旋转缩放的城市暴雨内涝三维地质剖面沙盘");
    container.appendChild(renderer.domElement);

    const world = new THREE.Scene();
    const fog = new THREE.FogExp2("#D4E4F4", 0.00115);
    world.fog = fog;

    const sunDir = new THREE.Vector3().setFromSphericalCoords(
      1,
      THREE.MathUtils.degToRad(90 - 32),
      THREE.MathUtils.degToRad(-48),
    ).normalize();

    const sky = createAtmosphereSkyDome(sunDir);
    const skyUniforms = (sky.material as THREE.ShaderMaterial).uniforms;
    world.add(sky);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const skyEnvScene = new THREE.Scene();
    const envSky = createAtmosphereSkyDome(sunDir);
    envSky.scale.setScalar(0.025);
    skyEnvScene.add(envSky);
    const envRT = pmrem.fromScene(skyEnvScene, 0.02);
    envSky.geometry.dispose();
    (envSky.material as THREE.Material).dispose();
    world.environment = envRT.texture;
    world.environmentIntensity = 0.78;

    const camera = new THREE.PerspectiveCamera(
      computeFov(container.clientWidth, container.clientHeight),
      container.clientWidth / container.clientHeight,
      0.2,
      4000,
    );
    camera.position.set(96, 40, 108);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 5.5, 0);
    controls.enableDamping = true;
    controls.dampingFactor = 0.065;
    controls.screenSpacePanning = false;
    controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: null };
    controls.minDistance = 24;
    controls.maxDistance = 240;
    controls.maxPolarAngle = Math.PI / 2.02;
    controls.minPolarAngle = 0.12;
    controls.update();

    const preventMiddleAutoscroll = (event: MouseEvent) => {
      if (event.button === 1) event.preventDefault();
    };
    renderer.domElement.addEventListener("mousedown", preventMiddleAutoscroll);
    renderer.domElement.addEventListener("auxclick", preventMiddleAutoscroll);

    const initialPose = computePresetPose(scene, "aerial");
    let flyActive = true;
    let flyProgress = 0;
    const flyDuration = 1.05;
    const flyFromPos = camera.position.clone();
    const flyFromTarget = controls.target.clone();
    const flyToPos = initialPose.pos.clone();
    const flyToTarget = initialPose.target.clone();
    let activePresetSeq = propsRef.current.cameraPreset?.seq ?? 0;
    let activeFocusSeq = propsRef.current.focusTarget?.seq ?? 0;

    const cancelFly = () => {
      flyActive = false;
    };
    controls.addEventListener("start", cancelFly);

    const hemi = new THREE.HemisphereLight("#C2DDF5", "#8B9588", 0.76);
    world.add(hemi);
    const sun = new THREE.DirectionalLight("#FFF5E4", 2.95);
    sun.position.copy(sunDir).multiplyScalar(118);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.radius = 2.4;
    sun.shadow.camera.left = -76;
    sun.shadow.camera.right = 76;
    sun.shadow.camera.top = 76;
    sun.shadow.camera.bottom = -76;
    sun.shadow.camera.near = 20;
    sun.shadow.camera.far = 260;
    sun.shadow.bias = -0.0003;
    sun.shadow.normalBias = 0.022;
    world.add(sun);

    const rim = new THREE.DirectionalLight("#CBE0F5", 0.38);
    rim.position.set(-sunDir.x * 75, 46, -sunDir.z * 75);
    world.add(rim);

    // 博物馆级三维地质剖面实体沙盘台座（取代原粗糙草地）
    const plinth = createArchitecturalPlinth(scene);
    world.add(plinth.group);

    // 三维水体横截面亚克力裙边
    const waterSkirt = createWaterCutawaySkirt(scene);
    world.add(waterSkirt.mesh);

    const terrainMaps = createRealisticTerrainTextures(scene);
    const terrainGeometry = createGridGeometry(scene);
    const terrainMaterial = new THREE.MeshStandardMaterial({
      map: terrainMaps.map,
      roughnessMap: terrainMaps.roughnessMap,
      bumpMap: terrainMaps.bumpMap,
      bumpScale: 0.05,
      roughness: 0.88,
      metalness: 0.0,
    });
    const terrain = new THREE.Mesh(terrainGeometry, terrainMaterial);
    terrain.receiveShadow = true;
    world.add(terrain);

    let contourLines = createContourLines(scene, propsRef.current.visualStyle);
    world.add(contourLines);

    const treesGroup = createMiniatureTrees(scene);
    world.add(treesGroup);

    const streetLightsGroup = createStreetLights(scene);
    world.add(streetLightsGroup);
    const streetLampMat = streetLightsGroup.userData.lampMaterial as THREE.MeshStandardMaterial | undefined;

    // 跨渠/跨溪桥梁、信息龙门架、河道护栏与涉水双闪车辆
    const infrastructure = createSceneInfrastructure(scene);
    world.add(infrastructure.group);

    // 自主应急救援无人机编队
    const droneFleet = createRescueDroneFleet(3);
    world.add(droneFleet.group);

    // 风暴天际三维分叉闪电电弧
    const lightningGroup = new THREE.Group();
    const lightningMat = new THREE.LineBasicMaterial({
      color: "#E0F2FE",
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    const buildLightningBolt = (ox: number, oz: number) => {
      const pts: number[] = [];
      let cx = ox;
      let cy = 62;
      let cz = oz;
      for (let seg = 0; seg < 8; seg += 1) {
        const nx = cx + (Math.random() - 0.5) * 9.5;
        const ny = cy - (6.8 + Math.random() * 2.5);
        const nz = cz + (Math.random() - 0.5) * 9.5;
        pts.push(cx, cy, cz, nx, ny, nz);
        if (seg >= 2 && seg <= 5 && Math.random() > 0.45) {
          pts.push(nx, ny, nz, nx + (Math.random() - 0.5) * 14, ny - 9, nz + (Math.random() - 0.5) * 14);
        }
        cx = nx;
        cy = ny;
        cz = nz;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
      return new THREE.LineSegments(geo, lightningMat);
    };
    let lightningBolt = buildLightningBolt(-28, -42);
    lightningGroup.add(lightningBolt);
    world.add(lightningGroup);

    // 三维水力横断面激光切割面（z = crossSectionZ）
    const crossSectionGroup = new THREE.Group();
    const csPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(scene.grid.worldSize, 16),
      new THREE.MeshBasicMaterial({
        color: "#0EA5E9",
        transparent: true,
        opacity: 0.10,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    csPlane.position.set(0, 5.5, 0);
    const csFrameGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-scene.grid.worldSize * 0.5, -1, 0),
      new THREE.Vector3(-scene.grid.worldSize * 0.5, 13.5, 0),
      new THREE.Vector3(-scene.grid.worldSize * 0.5, 13.5, 0),
      new THREE.Vector3(scene.grid.worldSize * 0.5, 13.5, 0),
      new THREE.Vector3(scene.grid.worldSize * 0.5, 13.5, 0),
      new THREE.Vector3(scene.grid.worldSize * 0.5, -1, 0),
    ]);
    const csFrame = new THREE.LineSegments(
      csFrameGeo,
      new THREE.LineBasicMaterial({ color: "#38BDF8", transparent: true, opacity: 0.78 }),
    );
    crossSectionGroup.add(csPlane, csFrame);
    crossSectionGroup.position.z = propsRef.current.crossSectionZ ?? scene.nursingHome.z;
    crossSectionGroup.visible = false;
    world.add(crossSectionGroup);

    const waterGeometry = createGridGeometry(scene, true);
    const waterPositions = waterGeometry.getAttribute("position") as THREE.BufferAttribute;
    const cellCount = scene.grid.width * scene.grid.height;
    const waterColors = new Float32Array(cellCount * 4);
    const waterMeta = new Float32Array(cellCount * 3);
    waterGeometry.setAttribute("aWaterColor", new THREE.BufferAttribute(waterColors, 4));
    waterGeometry.setAttribute("aWaterMeta", new THREE.BufferAttribute(waterMeta, 3));
    const waterMaterial = createPhysicalWaterMaterial();
    waterMaterial.uniforms.uSunDir.value.copy(sunDir);
    const water = new THREE.Mesh(waterGeometry, waterMaterial);
    water.renderOrder = 3;
    world.add(water);

    // 建筑群（支持实景幕墙暖窗 与 瑞士建筑事务所石膏白模 一键切换）
    const buildingGroup = new THREE.Group();
    const residentialKinds: BuildingTextureKind[] = [
      "residential-warm",
      "residential-slate",
      "residential-brick",
      "residential-balcony",
    ];
    const kinds: BuildingTextureKind[] = [
      ...residentialKinds,
      "nursing-home",
      "shelter",
      "metro",
      "education",
    ];
    const buildingTextureSets: BuildingTextureSet[] = [];
    const facadeMaterials = new Map<BuildingTextureKind, THREE.MeshStandardMaterial>();

    for (const kind of kinds) {
      const texSet = createRealisticBuildingTextures(kind);
      buildingTextureSets.push(texSet);
      facadeMaterials.set(
        kind,
        new THREE.MeshStandardMaterial({
          map: texSet.map,
          emissive: new THREE.Color("#FFE4B8"),
          emissiveMap: texSet.emissiveMap,
          emissiveIntensity: 0.08,
          roughnessMap: texSet.roughnessMap,
          metalnessMap: texSet.metalnessMap,
          bumpMap: texSet.bumpMap,
          bumpScale: 0.045,
          roughness: 0.90,
          metalness: 0.22,
        }),
      );
    }

    const clayBodyMat = new THREE.MeshStandardMaterial({ color: "#F7F5F0", roughness: 0.86, metalness: 0.02 });
    const clayFocusMat = new THREE.MeshStandardMaterial({ color: "#FFF2E2", roughness: 0.82, metalness: 0.02 });
    const clayShelterMat = new THREE.MeshStandardMaterial({ color: "#E6F4EE", roughness: 0.82, metalness: 0.02 });
    const darkHeatBodyMat = new THREE.MeshStandardMaterial({ color: "#CBD5E1", roughness: 0.78, metalness: 0.08 });

    const roofTexture = createRoofTexture();
    const aoShadowTexture = createContactShadowTexture();
    const lobbyPodiumMat = new THREE.MeshStandardMaterial({ color: "#68707A", roughness: 0.62, metalness: 0.08 });
    const hvacMetalMat = new THREE.MeshStandardMaterial({ color: "#C4CAD0", roughness: 0.42, metalness: 0.4 });
    const roofConcreteMat = new THREE.MeshStandardMaterial({ map: roofTexture, color: "#CFD4D8", roughness: 0.88, metalness: 0 });
    const nursingRoofMat = new THREE.MeshStandardMaterial({ map: roofTexture, color: "#CD704E", roughness: 0.84, metalness: 0 });
    const pitchedTerracottaMat = new THREE.MeshStandardMaterial({ color: "#C26242", roughness: 0.82, metalness: 0 });
    const metroRoofMat = new THREE.MeshStandardMaterial({ map: roofTexture, color: "#C68624", roughness: 0.65, metalness: 0.18 });
    const shelterRoofMat = new THREE.MeshStandardMaterial({ map: roofTexture, color: "#1E825E", roughness: 0.78, metalness: 0.06 });
    const vaultEmeraldMat = new THREE.MeshStandardMaterial({ color: "#187E5A", roughness: 0.46, metalness: 0.22 });
    const canopyGlassMat = new THREE.MeshPhysicalMaterial({ color: "#2F6694", roughness: 0.12, metalness: 0.25, transparent: true, opacity: 0.78 });
    const solarPanelMat = new THREE.MeshStandardMaterial({ color: "#1C3554", roughness: 0.18, metalness: 0.62 });
    const educationRoofMat = new THREE.MeshStandardMaterial({ map: roofTexture, color: "#8B97A4", roughness: 0.84, metalness: 0.05 });
    const aoShadowMat = new THREE.MeshBasicMaterial({ map: aoShadowTexture, transparent: true, opacity: 0.50, depthWrite: false });

    const buildingGeometries: THREE.BufferGeometry[] = [];
    const towerMeshes: Array<{ mesh: THREE.Mesh; realisticMat: THREE.MeshStandardMaterial; kind: BuildingTextureKind }> = [];
    interface BuildingPartEntry {
      mesh: THREE.Mesh;
      kind: BuildingTextureKind | "fixed";
      realisticMat: THREE.Material;
    }
    interface BuildingVisualEntry {
      x: number;
      z: number;
      width: number;
      depth: number;
      height: number;
      baseElevation: number;
      parts: BuildingPartEntry[];
      aoMesh: THREE.Mesh;
      wireframe: THREE.LineSegments;
      wireMat: THREE.LineBasicMaterial;
      ghostCache: Map<THREE.Material, THREE.Material>;
      opacity: number;
      isGhost: boolean;
    }
    const buildingVisuals: BuildingVisualEntry[] = [];
    const ghostLineGeometries: THREE.BufferGeometry[] = [];
    const ghostMaterialsToDispose: Array<{ dispose: () => void }> = [];

    const sharedBuildingResources: Array<{ dispose: () => void }> = [
      terrainMaps.map,
      terrainMaps.clayMap,
      terrainMaps.heatmapBaseMap,
      terrainMaps.roughnessMap,
      terrainMaps.bumpMap,
      roofTexture,
      aoShadowTexture,
      clayBodyMat,
      clayFocusMat,
      clayShelterMat,
      darkHeatBodyMat,
      lobbyPodiumMat,
      hvacMetalMat,
      roofConcreteMat,
      nursingRoofMat,
      pitchedTerracottaMat,
      metroRoofMat,
      shelterRoofMat,
      vaultEmeraldMat,
      canopyGlassMat,
      solarPanelMat,
      educationRoofMat,
      aoShadowMat,
    ];
    for (const texSet of buildingTextureSets) {
      sharedBuildingResources.push(texSet.map, texSet.emissiveMap, texSet.roughnessMap, texSet.metalnessMap, texSet.bumpMap);
    }
    for (const mat of facadeMaterials.values()) sharedBuildingResources.push(mat);

    scene.buildings.forEach((building, bIndex) => {
      const centerColumn = Math.round(building.x / scene.grid.cellSize + (scene.grid.width - 1) / 2);
      const centerRow = Math.round(building.z / scene.grid.cellSize + (scene.grid.height - 1) / 2);
      const baseElevation = scene.terrain[centerRow * scene.grid.width + centerColumn];
      const texKind: BuildingTextureKind =
        building.kind === "residential" ? residentialKinds[bIndex % residentialKinds.length] : building.kind;
      const facadeMat = facadeMaterials.get(texKind)!;

      const aoGeo = new THREE.PlaneGeometry(building.width + 2.6, building.depth + 2.6);
      buildingGeometries.push(aoGeo);
      const aoMesh = new THREE.Mesh(aoGeo, aoShadowMat);
      aoMesh.rotation.x = -Math.PI / 2;
      aoMesh.position.set(building.x, baseElevation + 0.035, building.z);
      aoMesh.renderOrder = 1;
      buildingGroup.add(aoMesh);

      const parts: BuildingPartEntry[] = [];
      const addPart = (partMesh: THREE.Mesh, partKind: BuildingTextureKind | "fixed", opaqueMat: THREE.Material) => {
        buildingGroup.add(partMesh);
        parts.push({ mesh: partMesh, kind: partKind, realisticMat: opaqueMat });
      };

      const podiumH = Math.min(1.85, building.height * 0.25);
      const podiumGeo = new RoundedBoxGeometry(building.width + 0.28, podiumH, building.depth + 0.28, 2, 0.08);
      buildingGeometries.push(podiumGeo);
      const podium = new THREE.Mesh(podiumGeo, lobbyPodiumMat);
      podium.position.set(building.x, baseElevation + podiumH * 0.5 - 0.12, building.z);
      podium.castShadow = true;
      podium.receiveShadow = true;
      addPart(podium, "fixed", lobbyPodiumMat);

      const bodyGeo = new RoundedBoxGeometry(building.width, building.height + 1.4, building.depth, 2, 0.14);
      scaleBoxUVs(bodyGeo, building.width, building.height + 1.4, building.depth, 10.5);
      buildingGeometries.push(bodyGeo);
      const mesh = new THREE.Mesh(bodyGeo, facadeMat);
      mesh.position.set(building.x, baseElevation + (building.height - 1.4) / 2 + 0.12, building.z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      addPart(mesh, texKind, facadeMat);
      towerMeshes.push({ mesh, realisticMat: facadeMat, kind: texKind });

      // 冰蓝色建筑透视轮廓线框（仅在遮挡隐身时亮起，保留空间体量参照）
      const edgeGeo = new THREE.EdgesGeometry(bodyGeo, 24);
      ghostLineGeometries.push(edgeGeo);
      const wireMat = new THREE.LineBasicMaterial({
        color: "#0EA5E9",
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      ghostMaterialsToDispose.push(wireMat);
      const wireframe = new THREE.LineSegments(edgeGeo, wireMat);
      wireframe.position.copy(mesh.position);
      wireframe.visible = false;
      wireframe.renderOrder = 10;
      buildingGroup.add(wireframe);

      const roofSurface =
        building.kind === "nursing-home"
          ? nursingRoofMat
          : building.kind === "metro"
            ? metroRoofMat
            : building.kind === "shelter"
              ? shelterRoofMat
              : building.kind === "education"
                ? educationRoofMat
                : roofConcreteMat;
      const roofGeo = new RoundedBoxGeometry(building.width + 0.36, 0.34, building.depth + 0.36, 2, 0.06);
      buildingGeometries.push(roofGeo);
      const roof = new THREE.Mesh(roofGeo, roofSurface);
      roof.position.set(building.x, baseElevation + building.height + 0.22, building.z);
      roof.castShadow = true;
      roof.receiveShadow = true;
      addPart(roof, "fixed", roofSurface);

      if (building.kind === "nursing-home") {
        const hipGeo = createHippedRoofGeometry(building.width + 0.5, building.depth + 0.5, 1.35);
        buildingGeometries.push(hipGeo);
        const hipRoof = new THREE.Mesh(hipGeo, pitchedTerracottaMat);
        hipRoof.position.set(building.x, baseElevation + building.height + 0.36, building.z);
        hipRoof.castShadow = true;
        hipRoof.receiveShadow = true;
        addPart(hipRoof, "fixed", pitchedTerracottaMat);

        if (building.id === "N-01") {
          const crossMat = new THREE.MeshStandardMaterial({
            color: "#FFFFFF",
            emissive: new THREE.Color("#F59E0B"),
            emissiveIntensity: 0.65,
          });
          sharedBuildingResources.push(crossMat);
          const barA = new THREE.Mesh(new THREE.BoxGeometry(2.8, 0.24, 0.72), crossMat);
          const barB = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.24, 2.8), crossMat);
          barA.position.set(building.x, baseElevation + building.height + 1.76, building.z);
          barB.position.set(building.x, baseElevation + building.height + 1.76, building.z);
          addPart(barA, "fixed", crossMat);
          addPart(barB, "fixed", crossMat);
        }
      } else if (building.kind === "shelter") {
        const vaultGeo = new THREE.CylinderGeometry(0.5, 0.5, 1, 16, 1, false, 0, Math.PI);
        buildingGeometries.push(vaultGeo);
        const vault = new THREE.Mesh(vaultGeo, vaultEmeraldMat);
        vault.rotation.z = Math.PI / 2;
        vault.scale.set(2.4, building.width * 0.92, building.depth * 0.9);
        vault.position.set(building.x, baseElevation + building.height + 0.36, building.z);
        vault.castShadow = true;
        vault.receiveShadow = true;
        addPart(vault, "fixed", vaultEmeraldMat);

        // 避难所屋顶应急停机坪 H 标识与绿色安全灯塔
        const padMat = new THREE.MeshBasicMaterial({ color: "#34D399", side: THREE.DoubleSide });
        const beaconMat = new THREE.MeshStandardMaterial({ color: "#10B981", emissive: new THREE.Color("#34D399"), emissiveIntensity: 1.2 });
        sharedBuildingResources.push(padMat, beaconMat);
        const padRing = new THREE.Mesh(new THREE.RingGeometry(1.75, 2.1, 24), padMat);
        padRing.rotation.x = -Math.PI / 2;
        padRing.position.set(building.x, baseElevation + building.height + 1.62, building.z);
        const beaconLight = new THREE.Mesh(new THREE.SphereGeometry(0.32, 12, 8), beaconMat);
        beaconLight.position.set(building.x + building.width * 0.36, baseElevation + building.height + 1.5, building.z);
        addPart(padRing, "fixed", padMat);
        addPart(beaconLight, "fixed", beaconMat);
      } else if (building.kind === "metro") {
        const canopyGeo = new RoundedBoxGeometry(building.width + 1.5, 0.18, building.depth + 1.3, 2, 0.04);
        buildingGeometries.push(canopyGeo);
        const canopy = new THREE.Mesh(canopyGeo, canopyGlassMat);
        canopy.position.set(building.x, baseElevation + building.height + 0.95, building.z);
        canopy.rotation.x = 0.08;
        canopy.castShadow = true;
        const metroWarnMat = new THREE.MeshStandardMaterial({ color: "#EF4444", emissive: new THREE.Color("#EF4444"), emissiveIntensity: 0.7 });
        sharedBuildingResources.push(metroWarnMat);
        const metroWarnBar = new THREE.Mesh(new THREE.BoxGeometry(building.width + 0.8, 0.22, 0.24), metroWarnMat);
        metroWarnBar.position.set(building.x, baseElevation + building.height + 0.55, building.z + building.depth * 0.52);
        addPart(canopy, "fixed", canopyGlassMat);
        addPart(metroWarnBar, "fixed", metroWarnMat);
      } else if (building.height >= 12) {
        const penthouseGeo = new RoundedBoxGeometry(building.width * 0.32, 0.9, building.depth * 0.34, 2, 0.06);
        buildingGeometries.push(penthouseGeo);
        const penthouse = new THREE.Mesh(penthouseGeo, lobbyPodiumMat);
        penthouse.position.set(building.x - building.width * 0.14, baseElevation + building.height + 0.80, building.z - building.depth * 0.08);
        penthouse.castShadow = true;
        addPart(penthouse, "fixed", lobbyPodiumMat);

        const hvacGeo = new THREE.BoxGeometry(building.width * 0.18, 0.55, building.depth * 0.20);
        buildingGeometries.push(hvacGeo);
        const hvac = new THREE.Mesh(hvacGeo, hvacMetalMat);
        hvac.position.set(building.x + building.width * 0.18, baseElevation + building.height + 0.62, building.z + building.depth * 0.12);
        hvac.castShadow = true;
        addPart(hvac, "fixed", hvacMetalMat);

        if (building.kind === "residential" && bIndex % 2 === 0) {
          const solarGeo = new THREE.BoxGeometry(building.width * 0.28, 0.1, building.depth * 0.26);
          buildingGeometries.push(solarGeo);
          const solar = new THREE.Mesh(solarGeo, solarPanelMat);
          solar.rotation.x = 0.36;
          solar.position.set(building.x + building.width * 0.16, baseElevation + building.height + 0.66, building.z - building.depth * 0.18);
          solar.castShadow = true;
          addPart(solar, "fixed", solarPanelMat);
        }
      }

      buildingVisuals.push({
        x: building.x,
        z: building.z,
        width: building.width,
        depth: building.depth,
        height: building.height,
        baseElevation,
        parts,
        aoMesh,
        wireframe,
        wireMat,
        ghostCache: new Map(),
        opacity: 1,
        isGhost: false,
      });
    });
    world.add(buildingGroup);

    // 静态地标测绘引线
    const pinHeadGeo = new THREE.SphereGeometry(0.24, 10, 8);
    const pinHeadMaterials = new Map<string, THREE.MeshBasicMaterial>();
    for (const anchor of pinAnchorsRef.current) {
      if (!anchor.hasStem) continue;
      world.add(createLabelPinStem(anchor.x, anchor.baseY, anchor.topY, anchor.z));
      let headMat = pinHeadMaterials.get(anchor.accent);
      if (!headMat) {
        headMat = new THREE.MeshBasicMaterial({ color: anchor.accent });
        pinHeadMaterials.set(anchor.accent, headMat);
      }
      const head = new THREE.Mesh(pinHeadGeo, headMat);
      head.position.set(anchor.x, anchor.topY, anchor.z);
      world.add(head);
    }

    const drainGroup = new THREE.Group();
    const drainBaseGeometry = new THREE.CylinderGeometry(0.34, 0.42, 0.22, 16);
    const drainRingGeometry = new THREE.TorusGeometry(0.55, 0.055, 8, 28);
    const drainMaterial = new THREE.MeshStandardMaterial({ color: "#363A40", metalness: 0.45, roughness: 0.44 });
    const drainRingMaterial = new THREE.MeshBasicMaterial({ color: "#0A66E6", transparent: true, opacity: 0.68 });
    scene.drains.forEach((drain, drainIndex) => {
      const index = drain.gridY * scene.grid.width + drain.gridX;
      const elevation = scene.terrain[index];
      const baseMesh = new THREE.Mesh(drainBaseGeometry, drainMaterial);
      baseMesh.position.set(drain.x, elevation + 0.12, drain.z);
      drainGroup.add(baseMesh);
      const ring = new THREE.Mesh(drainRingGeometry, drainRingMaterial);
      ring.rotation.x = Math.PI / 2;
      ring.position.set(drain.x, elevation + 0.25, drain.z);
      ring.userData.phase = drainIndex * 0.55;
      drainGroup.add(ring);
    });
    world.add(drainGroup);

    for (const shelter of scene.shelters) {
      const shelterRing = new THREE.Mesh(
        new THREE.TorusGeometry(shelter.radius, 0.1, 8, 80),
        new THREE.MeshBasicMaterial({ color: "#14805A", transparent: true, opacity: 0.58 }),
      );
      shelterRing.rotation.x = Math.PI / 2;
      shelterRing.position.set(shelter.x, shelter.elevation + 0.3, shelter.z);
      world.add(shelterRing);
    }

    // 工程设施三维实体 + 强排泵站应急工程抢险泵车 + 向心吸水涡流粒子
    let engineeringGroup = new THREE.Group();
    let pumpRingMeshes: THREE.Mesh[] = [];
    let pumpBeacons: THREE.Mesh[] = [];
    let pumpVortexPoints: THREE.Points | null = null;
    let pumpCenters: Array<{ x: number; y: number; z: number }> = [];
    world.add(engineeringGroup);

    // AI 全息蓝图三维预演层（悬停 AI 帕累托策略卡片时实时点亮防线/泵车/避难光柱虚影）
    let previewGroup = new THREE.Group();
    world.add(previewGroup);
    let lastPreviewPlan: EngineeringPlanBlueprint | null | undefined = undefined;

    const rebuildPreviewVisuals = (plan: EngineeringPlanBlueprint | null | undefined) => {
      world.remove(previewGroup);
      previewGroup.traverse((obj) => {
        const m = obj as THREE.Mesh;
        m.geometry?.dispose();
        const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
        for (const mat of mats) mat.dispose();
      });
      previewGroup = new THREE.Group();
      if (!plan) {
        world.add(previewGroup);
        return;
      }

      const wallHoloMat = new THREE.MeshBasicMaterial({
        color: "#22D3EE",
        transparent: true,
        opacity: 0.62,
        depthWrite: false,
      });
      for (const seg of plan.walls) {
        if (seg.length < 2) continue;
        for (let i = 0; i < seg.length - 1; i += 1) {
          const a = seg[i];
          const b = seg[i + 1];
          const len = Math.hypot(b.x - a.x, b.z - a.z);
          if (len < 0.2) continue;
          const cx = (a.x + b.x) * 0.5;
          const cz = (a.z + b.z) * 0.5;
          const y = terrainElevationAt(scene, cx, cz) + 0.85;
          const bar = new THREE.Mesh(new THREE.BoxGeometry(len, 1.35, 0.85), wallHoloMat);
          bar.position.set(cx, y, cz);
          bar.rotation.y = -Math.atan2(b.z - a.z, b.x - a.x);
          previewGroup.add(bar);
        }
      }

      const pumpHoloMat = new THREE.MeshBasicMaterial({
        color: "#0EA5E9",
        transparent: true,
        opacity: 0.78,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      for (const p of plan.pumps) {
        const y = terrainElevationAt(scene, p.x, p.z) + 0.25;
        const ring = new THREE.Mesh(new THREE.RingGeometry(1.1, 1.8, 28), pumpHoloMat);
        ring.rotation.x = -Math.PI / 2;
        ring.position.set(p.x, y, p.z);
        const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 5.5, 12), pumpHoloMat);
        pillar.position.set(p.x, y + 2.75, p.z);
        previewGroup.add(ring, pillar);
      }

      const shelterHoloMat = new THREE.MeshBasicMaterial({
        color: "#10B981",
        transparent: true,
        opacity: 0.45,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      for (const s of plan.shelters) {
        const y = terrainElevationAt(scene, s.x, s.z) + 0.22;
        const beam = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 4.2, 7.5, 24, 1, true), shelterHoloMat);
        beam.position.set(s.x, y + 3.75, s.z);
        previewGroup.add(beam);
      }

      previewGroup.renderOrder = 10;
      world.add(previewGroup);
    };

    const rebuildEngineeringVisuals = () => {
      world.remove(engineeringGroup);
      engineeringGroup.traverse((object) => {
        const renderable = object as THREE.Mesh;
        renderable.geometry?.dispose();
        const materials = Array.isArray(renderable.material) ? renderable.material : renderable.material ? [renderable.material] : [];
        for (const material of materials) {
          (material as THREE.MeshStandardMaterial).map?.dispose();
          material.dispose();
        }
      });
      engineeringGroup = new THREE.Group();
      pumpRingMeshes = [];
      pumpBeacons = [];
      pumpCenters = [];
      pumpVortexPoints = null;

      const currentEngineering = propsRef.current.engineering;
      const bagPlacements: Array<{ x: number; z: number; baseY: number; rotY: number; seed: number }> = [];
      for (const wall of currentEngineering.walls) {
        if (!wall.points.length) continue;
        const segments: Array<{ a: Point2; b: Point2 }> =
          wall.points.length === 1
            ? [{ a: { x: wall.points[0].x - 0.5, z: wall.points[0].z }, b: { x: wall.points[0].x + 0.5, z: wall.points[0].z } }]
            : wall.points.slice(1).map((b, idx) => ({ a: wall.points[idx], b }));
        let wallSeed = 0;
        for (const seg of segments) {
          const dx = seg.b.x - seg.a.x;
          const dz = seg.b.z - seg.a.z;
          const len = Math.hypot(dx, dz);
          const steps = Math.max(1, Math.round(len / 0.84));
          const rotY = len > 1e-4 ? -Math.atan2(dz, dx) : 0;
          for (let s = 0; s <= steps; s += 1) {
            if (s === steps && wall.points.length > 1 && seg !== segments[segments.length - 1]) continue;
            const ratio = steps === 0 ? 0.5 : s / steps;
            const x = seg.a.x + dx * ratio;
            const z = seg.a.z + dz * ratio;
            const cell = gridCellAt(scene, x, z);
            if (scene.buildingHeights[cell] > 0) continue;
            bagPlacements.push({
              x,
              z,
              baseY: sampleTerrainBilinear(scene, x, z),
              rotY,
              seed: wallSeed++,
            });
          }
        }
      }

      if (bagPlacements.length > 0) {
        const sandbags = new THREE.InstancedMesh(
          new RoundedBoxGeometry(0.84, 0.24, 0.68, 2, 0.08),
          new THREE.MeshStandardMaterial({ color: "#FFFFFF", roughness: 0.88, metalness: 0.03 }),
          bagPlacements.length * 4,
        );
        const capStripe = new THREE.InstancedMesh(
          new RoundedBoxGeometry(0.86, 0.07, 0.34, 2, 0.025),
          new THREE.MeshStandardMaterial({
            color: "#E57A16",
            emissive: new THREE.Color("#D97706"),
            emissiveIntensity: 0.25,
            roughness: 0.48,
          }),
          bagPlacements.length,
        );
        const burlapPalette = ["#D9BF8C", "#CFAF78", "#E0C99B", "#C7A66E"].map((c) => new THREE.Color(c));
        const courseScaleZ = [1.08, 0.96, 0.84, 0.72];
        const transform = new THREE.Object3D();
        let instance = 0;
        let capIdx = 0;
        for (const p of bagPlacements) {
          const tx = Math.cos(p.rotY);
          const tz = -Math.sin(p.rotY);
          for (let layer = 0; layer < 4; layer += 1) {
            const stagger = layer % 2 ? 0.18 : -0.18;
            transform.position.set(
              p.x + tx * stagger,
              p.baseY + 0.10 + layer * 0.22,
              p.z + tz * stagger,
            );
            transform.rotation.set(0, p.rotY + (((p.seed + layer) % 3) - 1) * 0.03, 0);
            transform.scale.set(1, 1, courseScaleZ[layer]);
            transform.updateMatrix();
            sandbags.setMatrixAt(instance, transform.matrix);
            sandbags.setColorAt(instance, burlapPalette[(p.seed + layer) % burlapPalette.length]);
            instance += 1;
          }
          transform.position.set(p.x, p.baseY + 0.96, p.z);
          transform.rotation.set(0, p.rotY, 0);
          transform.scale.set(1, 1, 1);
          transform.updateMatrix();
          capStripe.setMatrixAt(capIdx++, transform.matrix);
        }
        sandbags.instanceMatrix.needsUpdate = true;
        if (sandbags.instanceColor) sandbags.instanceColor.needsUpdate = true;
        capStripe.instanceMatrix.needsUpdate = true;
        sandbags.castShadow = true;
        sandbags.receiveShadow = true;
        capStripe.castShadow = true;
        capStripe.receiveShadow = true;
        engineeringGroup.add(sandbags, capStripe);
      }

      const pumpBodyGeometry = new THREE.CylinderGeometry(0.46, 0.56, 0.88, 16);
      const pumpBodyMaterial = new THREE.MeshStandardMaterial({ color: "#0A66E6", metalness: 0.35, roughness: 0.36 });
      const pumpCapGeometry = new THREE.CylinderGeometry(0.38, 0.38, 0.24, 16);
      const pumpCapMaterial = new THREE.MeshStandardMaterial({
        color: "#F8FAFC",
        emissive: new THREE.Color("#38BDF8"),
        emissiveIntensity: 0.35,
        roughness: 0.3,
      });
      const pumpRingGeometry = new THREE.TorusGeometry(1.25, 0.075, 8, 36);
      const pumpRingMaterial = new THREE.MeshBasicMaterial({ color: "#0EA5E9", transparent: true, opacity: 0.78, depthWrite: false });
      const truckChassisMat = new THREE.MeshStandardMaterial({ color: "#F59E0B", roughness: 0.35, metalness: 0.25 });
      const truckCabMat = new THREE.MeshStandardMaterial({ color: "#F8FAFC", roughness: 0.32, metalness: 0.18 });
      const truckWheelMat = new THREE.MeshStandardMaterial({ color: "#1E293B", roughness: 0.85, metalness: 0.1 });
      const truckHoseMat = new THREE.MeshStandardMaterial({ color: "#0284C7", roughness: 0.45, metalness: 0.1 });

      for (const pump of currentEngineering.pumps) {
        const index = pump.gridY * scene.grid.width + pump.gridX;
        const elevation = scene.terrain[index];
        pumpCenters.push({ x: pump.x, y: elevation + 0.25, z: pump.z });

        const body = new THREE.Mesh(pumpBodyGeometry, pumpBodyMaterial);
        body.position.set(pump.x, elevation + 0.45, pump.z);
        body.castShadow = true;
        engineeringGroup.add(body);

        const cap = new THREE.Mesh(pumpCapGeometry, pumpCapMaterial);
        cap.position.set(pump.x, elevation + 0.96, pump.z);
        engineeringGroup.add(cap);

        const ring = new THREE.Mesh(pumpRingGeometry, pumpRingMaterial);
        ring.rotation.x = Math.PI / 2;
        ring.position.set(pump.x, elevation + 0.20, pump.z);
        engineeringGroup.add(ring);
        pumpRingMeshes.push(ring);

        // 市政橙黄应急强排泵车实体 + 爆闪工程警灯 + 蓝色排水水带
        const truckGroup = new THREE.Group();
        const chassis = new THREE.Mesh(new THREE.BoxGeometry(1.45, 0.76, 2.4), truckChassisMat);
        chassis.position.set(0, 0.56, 0);
        chassis.castShadow = true;
        const cab = new THREE.Mesh(new THREE.BoxGeometry(1.38, 0.78, 0.82), truckCabMat);
        cab.position.set(0, 0.72, 1.35);
        cab.castShadow = true;
        const beacon = new THREE.Mesh(
          new THREE.BoxGeometry(0.86, 0.20, 0.26),
          new THREE.MeshStandardMaterial({ color: "#EF4444", emissive: new THREE.Color("#EF4444"), emissiveIntensity: 1.4 }),
        );
        beacon.position.set(0, 1.22, 1.32);
        pumpBeacons.push(beacon);

        const wheelGeo = new THREE.CylinderGeometry(0.26, 0.26, 0.22, 12);
        wheelGeo.rotateZ(Math.PI / 2);
        for (const [wx, wz] of [[-0.72, -0.75], [0.72, -0.75], [-0.72, 1.05], [0.72, 1.05]]) {
          const wheel = new THREE.Mesh(wheelGeo, truckWheelMat);
          wheel.position.set(wx, 0.26, wz);
          truckGroup.add(wheel);
        }
        const hose = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 1.65, 10), truckHoseMat);
        hose.rotation.z = Math.PI / 2;
        hose.position.set(-1.35, 0.25, 0);
        truckGroup.add(chassis, cab, beacon, hose);
        truckGroup.position.set(pump.x + 1.85, elevation, pump.z);
        engineeringGroup.add(truckGroup);
      }

      if (pumpCenters.length > 0) {
        const particlesPerPump = 36;
        const vPos = new Float32Array(pumpCenters.length * particlesPerPump * 3);
        const vGeo = new THREE.BufferGeometry();
        vGeo.setAttribute("position", new THREE.BufferAttribute(vPos, 3));
        pumpVortexPoints = new THREE.Points(
          vGeo,
          new THREE.PointsMaterial({ color: "#38BDF8", size: 0.42, transparent: true, opacity: 0.85, depthWrite: false }),
        );
        pumpVortexPoints.renderOrder = 8;
        engineeringGroup.add(pumpVortexPoints);
      }

      for (const shelter of currentEngineering.temporaryShelters) {
        const ring = new THREE.Mesh(
          new THREE.TorusGeometry(shelter.radius, 0.14, 10, 64),
          new THREE.MeshBasicMaterial({ color: "#14805A", transparent: true, opacity: 0.82, depthWrite: false }),
        );
        ring.rotation.x = Math.PI / 2;
        ring.position.set(shelter.x, shelter.elevation + 0.24, shelter.z);
        engineeringGroup.add(ring);

        // 绿色应急帐篷塔顶信标
        const tent = new THREE.Mesh(
          new THREE.ConeGeometry(2.2, 2.1, 6),
          new THREE.MeshStandardMaterial({ color: "#14805A", roughness: 0.55, metalness: 0.1 }),
        );
        tent.position.set(shelter.x, shelter.elevation + 1.05, shelter.z);
        tent.castShadow = true;
        engineeringGroup.add(tent);
      }
      world.add(engineeringGroup);
    };

    // 1,200 束动态平流荧光水文示踪流线 (Hydro-Tracers)
    const tracerCount = 1200;
    const tracerX = new Float32Array(tracerCount);
    const tracerZ = new Float32Array(tracerCount);
    const tracerAge = new Float32Array(tracerCount);
    for (let i = 0; i < tracerCount; i += 1) {
      tracerX[i] = (Math.random() - 0.5) * (scene.grid.worldSize - 6);
      tracerZ[i] = (Math.random() - 0.5) * (scene.grid.worldSize - 6);
      tracerAge[i] = Math.random();
    }
    const flowPositions = new Float32Array(tracerCount * 6);
    const flowColors = new Float32Array(tracerCount * 6);
    const flowGeometry = new THREE.BufferGeometry();
    flowGeometry.setAttribute("position", new THREE.BufferAttribute(flowPositions, 3));
    flowGeometry.setAttribute("color", new THREE.BufferAttribute(flowColors, 3));
    const flowLines = new THREE.LineSegments(
      flowGeometry,
      new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.85, depthWrite: false }),
    );
    flowLines.frustumCulled = false;
    flowLines.renderOrder = 5;
    world.add(flowLines);

    const initialEvacuation = propsRef.current.getEvacuationState();
    const agentTransform = new THREE.Object3D();
    const agentColor = new THREE.Color();
    const residentColor = new THREE.Color("#1E477A");
    const vulnerableColor = new THREE.Color("#D97706");
    const safeAgentColor = new THREE.Color("#14805A");
    const trappedAgentColor = new THREE.Color("#D92D20");
    const agentBodies = new THREE.InstancedMesh(
      new THREE.CapsuleGeometry(0.16, 0.48, 3, 6),
      new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.52, metalness: 0 }),
      initialEvacuation.count,
    );
    const agentHeads = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.15, 7, 5),
      new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.58, metalness: 0 }),
      initialEvacuation.count,
    );
    agentBodies.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    agentHeads.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    agentBodies.frustumCulled = false;
    agentHeads.frustumCulled = false;
    agentBodies.renderOrder = 5;
    agentHeads.renderOrder = 5;
    world.add(agentBodies, agentHeads);

    const sosGeometry = new THREE.RingGeometry(0.45, 0.65, 28);
    sosGeometry.rotateX(-Math.PI / 2);
    const sosRings = new THREE.InstancedMesh(
      sosGeometry,
      new THREE.MeshBasicMaterial({ color: "#D92D20", transparent: true, opacity: 0.86, depthWrite: false, side: THREE.DoubleSide }),
      initialEvacuation.count,
    );
    sosRings.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    sosRings.frustumCulled = false;
    sosRings.renderOrder = 7;
    world.add(sosRings);

    const evacuationFieldCells: number[] = [];
    for (let row = 4; row < scene.grid.height - 4; row += 8) {
      for (let column = 4; column < scene.grid.width - 4; column += 8) {
        const index = row * scene.grid.width + column;
        if (!scene.buildingMask[index]) evacuationFieldCells.push(index);
      }
    }
    const evacuationFieldPositions = new Float32Array(evacuationFieldCells.length * 18);
    const evacuationFieldColors = new Float32Array(evacuationFieldCells.length * 18);
    const evacuationFieldGeometry = new THREE.BufferGeometry();
    evacuationFieldGeometry.setAttribute("position", new THREE.BufferAttribute(evacuationFieldPositions, 3));
    evacuationFieldGeometry.setAttribute("color", new THREE.BufferAttribute(evacuationFieldColors, 3));
    const evacuationField = new THREE.LineSegments(
      evacuationFieldGeometry,
      new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.72, depthWrite: false }),
    );
    evacuationField.frustumCulled = false;
    evacuationField.renderOrder = 6;
    world.add(evacuationField);

    const vulnerableFieldPositions = new Float32Array(evacuationFieldCells.length * 18);
    const vulnerableFieldColors = new Float32Array(evacuationFieldCells.length * 18);
    const vulnerableFieldGeometry = new THREE.BufferGeometry();
    vulnerableFieldGeometry.setAttribute("position", new THREE.BufferAttribute(vulnerableFieldPositions, 3));
    vulnerableFieldGeometry.setAttribute("color", new THREE.BufferAttribute(vulnerableFieldColors, 3));
    const vulnerableField = new THREE.LineSegments(
      vulnerableFieldGeometry,
      new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.72, depthWrite: false }),
    );
    vulnerableField.frustumCulled = false;
    vulnerableField.renderOrder = 6;
    world.add(vulnerableField);

    const fieldSafeColor = new THREE.Color("#0A66E6");
    const fieldRiskColor = new THREE.Color("#D97706");
    const vulnerableSafeColor = new THREE.Color("#E07414");
    const vulnerableRiskColor = new THREE.Color("#D92D20");
    const fieldColor = new THREE.Color();
    const vulnerableFieldColor = new THREE.Color();

    // 加密双层斜向风暴雨丝（1,400 束动态雨线）
    const rainDrops = 1400;
    const rainPositions = new Float32Array(rainDrops * 6);
    const rainSpeeds = new Float32Array(rainDrops);
    for (let drop = 0; drop < rainDrops; drop += 1) {
      const offset = drop * 6;
      const x = (Math.random() - 0.5) * 148;
      const y = Math.random() * 72 + 2;
      const z = (Math.random() - 0.5) * 148;
      rainPositions[offset] = x;
      rainPositions[offset + 1] = y;
      rainPositions[offset + 2] = z;
      rainPositions[offset + 3] = x - 0.22;
      rainPositions[offset + 4] = y - 1.65;
      rainPositions[offset + 5] = z + 0.12;
      rainSpeeds[drop] = 26 + Math.random() * 20;
    }
    const rainGeometry = new THREE.BufferGeometry();
    rainGeometry.setAttribute("position", new THREE.BufferAttribute(rainPositions, 3));
    const rainMaterial = new THREE.LineBasicMaterial({ color: "#DCEBF8", transparent: true, opacity: 0.24, depthWrite: false });
    const rain = new THREE.LineSegments(rainGeometry, rainMaterial);
    rain.renderOrder = 8;
    world.add(rain);

    const hoverRingGeo = new THREE.RingGeometry(0.95, 1.32, 36);
    hoverRingGeo.rotateX(-Math.PI / 2);
    const hoverRingMat = new THREE.MeshBasicMaterial({
      color: "#0A66E6",
      transparent: true,
      opacity: 0.82,
      depthTest: false,
      side: THREE.DoubleSide,
    });
    const hoverRing = new THREE.Mesh(hoverRingGeo, hoverRingMat);
    hoverRing.visible = false;
    hoverRing.renderOrder = 11;
    world.add(hoverRing);

    const resizeObserver = new ResizeObserver(() => {
      const width = container.clientWidth;
      const height = container.clientHeight;
      if (!width || !height) return;
      camera.aspect = width / height;
      camera.fov = computeFov(width, height);
      camera.updateProjectionMatrix();
      renderer.setSize(width, height);
    });
    resizeObserver.observe(container);

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const wallPreviewGeometry = new THREE.BufferGeometry();
    const wallPreview = new THREE.Line(
      wallPreviewGeometry,
      new THREE.LineBasicMaterial({ color: "#D97706", transparent: true, opacity: 0.96, depthTest: false }),
    );
    wallPreview.visible = false;
    wallPreview.renderOrder = 12;
    world.add(wallPreview);
    let drawingWall = false;
    let wallPoints: Point2[] = [];
    let lastProbeSent = 0;

    const pickTerrain = (event: PointerEvent): Point2 | null => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      pointer.set((event.clientX - rect.left) / rect.width * 2 - 1, -(event.clientY - rect.top) / rect.height * 2 + 1);
      raycaster.setFromCamera(pointer, camera);
      const hit = raycaster.intersectObject(terrain, false)[0];
      return hit ? { x: hit.point.x, z: hit.point.z } : null;
    };

    const updateWallPreview = () => {
      const positions = new Float32Array(wallPoints.length * 3);
      wallPoints.forEach((point, index) => {
        positions[index * 3] = point.x;
        positions[index * 3 + 1] = sampleTerrainBilinear(scene, point.x, point.z) + 0.45;
        positions[index * 3 + 2] = point.z;
      });
      wallPreviewGeometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      wallPreview.visible = wallPoints.length > 1;
    };

    const onPointerDown = (event: PointerEvent) => {
      const tool = propsRef.current.activeTool;
      if (event.button !== 0 || tool === "orbit") return;
      const point = pickTerrain(event);
      if (!point) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      renderer.domElement.setPointerCapture(event.pointerId);
      if (tool === "wall") {
        drawingWall = true;
        wallPoints = [point];
        updateWallPreview();
      } else if (tool === "pump") {
        propsRef.current.onAddPump(point);
        soundscape.playChime("deploy");
      } else if (tool === "shelter") {
        propsRef.current.onAddShelter(point);
        soundscape.playChime("deploy");
      }
    };

    const onPointerMove = (event: PointerEvent) => {
      const point = pickTerrain(event);
      if (point) {
        const cell = gridCellAt(scene, point.x, point.z);
        const elevation = scene.terrain[cell];
        const st = propsRef.current.getState();
        const depth = st.water[cell];
        const velocity = Math.hypot(st.velX[cell], st.velY[cell]);
        const tool = propsRef.current.activeTool;
        hoverRingMat.color.set(tool === "wall" ? "#D97706" : tool === "shelter" ? "#14805A" : "#0A66E6");
        hoverRing.position.set(point.x, elevation + Math.max(0.06, depth + 0.06), point.z);
        hoverRing.visible = true;
        const now = performance.now();
        if (now - lastProbeSent > 60) {
          lastProbeSent = now;
          propsRef.current.onHoverProbe?.({ x: point.x, z: point.z, elevation, depth, velocity });
        }
      } else {
        hoverRing.visible = false;
        propsRef.current.onHoverProbe?.(null);
      }

      if (!drawingWall || !point) return;
      const previous = wallPoints[wallPoints.length - 1];
      if (Math.hypot(point.x - previous.x, point.z - previous.z) < 1.1) return;
      wallPoints.push(point);
      updateWallPreview();
    };

    const onPointerLeave = () => {
      hoverRing.visible = false;
      propsRef.current.onHoverProbe?.(null);
    };

    const finishWall = (event: PointerEvent, apply: boolean) => {
      if (!drawingWall) return;
      drawingWall = false;
      wallPreview.visible = false;
      if (renderer.domElement.hasPointerCapture(event.pointerId)) renderer.domElement.releasePointerCapture(event.pointerId);
      if (apply && wallPoints.length) {
        propsRef.current.onAddWall([...wallPoints]);
        soundscape.playChime("deploy");
      }
      wallPoints = [];
    };
    const onPointerUp = (event: PointerEvent) => finishWall(event, true);
    const onPointerCancel = (event: PointerEvent) => finishWall(event, false);

    renderer.domElement.addEventListener("pointerdown", onPointerDown);
    renderer.domElement.addEventListener("pointermove", onPointerMove);
    renderer.domElement.addEventListener("pointerleave", onPointerLeave);
    renderer.domElement.addEventListener("pointerup", onPointerUp);
    renderer.domElement.addEventListener("pointercancel", onPointerCancel);

    const anchorVector = new THREE.Vector3();
    const droneTargetVec = new THREE.Vector3();
    let frame = 0;
    let previousTime = performance.now();
    let fpsTime = previousTime;
    let fpsFrames = 0;
    let elapsed = 0;
    let previousStep = -1;
    let previousEngineeringRevision = -1;
    let previousStyleMode: VisualStyleMode | null = null;
    let normalFrame = 0;
    let previousFieldVersion = -1;
    let previousFieldWaterStep = -1;
    let fieldWasVisible = false;
    let lightningFlash = 0;
    let nextLightningAt = 6.5;

    const focusCenterWorld = new THREE.Vector3(
      scene.nursingHome.x,
      terrainElevationAt(scene, scene.nursingHome.x, scene.nursingHome.z) + 2.4,
      scene.nursingHome.z,
    );
    const focusNdc = new THREE.Vector3();

    const getStyleOpaqueMat = (part: BuildingPartEntry, styleMode: VisualStyleMode): THREE.Material => {
      if (part.kind === "fixed") return part.realisticMat;
      if (styleMode === "swiss-clay") {
        return part.kind === "nursing-home"
          ? clayFocusMat
          : part.kind === "shelter"
            ? clayShelterMat
            : clayBodyMat;
      }
      if (styleMode === "hydro-heatmap") return darkHeatBodyMat;
      return part.realisticMat;
    };

    const getGhostMat = (entry: BuildingVisualEntry, baseMat: THREE.Material): THREE.Material => {
      let cloned = entry.ghostCache.get(baseMat);
      if (!cloned) {
        cloned = baseMat.clone();
        cloned.transparent = true;
        cloned.depthWrite = false;
        entry.ghostCache.set(baseMat, cloned);
        ghostMaterialsToDispose.push(cloned);
      }
      return cloned;
    };

    const animate = (now: number) => {
      const delta = Math.min(0.05, (now - previousTime) / 1000);
      previousTime = now;
      elapsed += delta;
      const currentProps = propsRef.current;

      // 切换三大视觉风格（实景沙盘 / 瑞士白模 / 水深热力）
      if (currentProps.visualStyle !== previousStyleMode) {
        previousStyleMode = currentProps.visualStyle;
        const isClay = currentProps.visualStyle === "swiss-clay";
        const isHeat = currentProps.visualStyle === "hydro-heatmap";
        terrainMaterial.map = isClay
          ? terrainMaps.clayMap
          : isHeat
            ? terrainMaps.heatmapBaseMap
            : terrainMaps.map;
        terrainMaterial.needsUpdate = true;
        treesGroup.visible = !isHeat;
        const foliageMat = treesGroup.userData.foliageMaterial as THREE.MeshStandardMaterial | undefined;
        if (foliageMat) {
          foliageMat.color.set(isClay ? "#E8ECE9" : "#FFFFFF");
        }
        for (const item of towerMeshes) {
          if (isClay) {
            item.mesh.material =
              item.kind === "nursing-home"
                ? clayFocusMat
                : item.kind === "shelter"
                  ? clayShelterMat
                  : clayBodyMat;
          } else if (isHeat) {
            item.mesh.material = darkHeatBodyMat;
          } else {
            item.mesh.material = item.realisticMat;
          }
        }
        waterMaterial.uniforms.uStyleMode.value = isHeat ? 2 : isClay ? 1 : 0;
        world.remove(contourLines);
        contourLines.geometry.dispose();
        (contourLines.material as THREE.Material).dispose();
        contourLines = createContourLines(scene, currentProps.visualStyle);
        world.add(contourLines);
      }

      if (currentProps.cameraPreset && currentProps.cameraPreset.seq !== activePresetSeq) {
        activePresetSeq = currentProps.cameraPreset.seq;
        const targetPose = computePresetPose(scene, currentProps.cameraPreset.id);
        flyFromPos.copy(camera.position);
        flyFromTarget.copy(controls.target);
        flyToPos.copy(targetPose.pos);
        flyToTarget.copy(targetPose.target);
        flyProgress = 0;
        flyActive = true;
      }

      if (currentProps.focusTarget && currentProps.focusTarget.seq !== activeFocusSeq) {
        activeFocusSeq = currentProps.focusTarget.seq;
        const fx = currentProps.focusTarget.x;
        const fz = currentProps.focusTarget.z;
        const fy = terrainElevationAt(scene, fx, fz);
        flyFromPos.copy(camera.position);
        flyFromTarget.copy(controls.target);
        flyToPos.set(fx + 22, fy + 18, fz + 24);
        flyToTarget.set(fx, fy + 1.2, fz);
        flyProgress = 0;
        flyActive = true;
      }

      if (currentProps.previewPlan !== lastPreviewPlan) {
        lastPreviewPlan = currentProps.previewPlan;
        rebuildPreviewVisuals(currentProps.previewPlan);
      }
      crossSectionGroup.visible = Boolean(currentProps.showCrossSection);
      if (crossSectionGroup.visible) {
        crossSectionGroup.position.z = currentProps.crossSectionZ ?? scene.nursingHome.z;
      }

      if (flyActive) {
        flyProgress = Math.min(1, flyProgress + delta / flyDuration);
        const eased = easeOutCubic(flyProgress);
        camera.position.lerpVectors(flyFromPos, flyToPos, eased);
        controls.target.lerpVectors(flyFromTarget, flyToTarget, eased);
        if (flyProgress >= 1) flyActive = false;
      }

      controls.update();
      controls.mouseButtons.LEFT = currentProps.activeTool === "orbit" ? THREE.MOUSE.ROTATE : null;
      controls.mouseButtons.MIDDLE = THREE.MOUSE.PAN;
      controls.mouseButtons.RIGHT = currentProps.activeTool === "orbit" ? null : THREE.MOUSE.ROTATE;
      renderer.domElement.style.cursor = currentProps.activeTool === "orbit" ? "grab" : "crosshair";

      // 智能视线遮挡建筑透视隐身 (Smart X-Ray Occlusion Fade：仅近景/低俯仰聚焦触发，保持默认鸟瞰完整实景建筑)
      const xrayActive = camera.position.y < 27;
      focusNdc.copy(focusCenterWorld).project(camera);
      const focusInCenterView =
        xrayActive &&
        focusNdc.z > -1 &&
        focusNdc.z < 1 &&
        Math.abs(focusNdc.x) < 0.72 &&
        Math.abs(focusNdc.y) < 0.72;
      const probeActive = camera.position.y < 25 && hoverRing.visible;
      const fadeAlpha = 1 - Math.exp(-delta * 11);

      for (const entry of buildingVisuals) {
        const halfW = entry.width * 0.5;
        const halfD = entry.depth * 0.5;
        const minY = entry.baseElevation - 0.3;
        const maxY = entry.baseElevation + entry.height + 1.2;

        const nearCamera =
          pointToAABBDistance(
            camera.position,
            entry.x - halfW,
            minY,
            entry.z - halfD,
            entry.x + halfW,
            maxY,
            entry.z + halfD,
          ) < 9.5;

        const pad = 2.8;
        const blocksRay =
          xrayActive &&
          entry.height >= 7.0 &&
          (segmentHitsAABB(
            camera.position,
            controls.target,
            entry.x - halfW - pad,
            minY,
            entry.z - halfD - pad,
            entry.x + halfW + pad,
            maxY,
            entry.z + halfD + pad,
            0.94,
          ) ||
            (focusInCenterView &&
              segmentHitsAABB(
                camera.position,
                focusCenterWorld,
                entry.x - halfW - pad,
                minY,
                entry.z - halfD - pad,
                entry.x + halfW + pad,
                maxY,
                entry.z + halfD + pad,
                0.90,
              )) ||
            (probeActive &&
              segmentHitsAABB(
                camera.position,
                hoverRing.position,
                entry.x - halfW - pad,
                minY,
                entry.z - halfD - pad,
                entry.x + halfW + pad,
                maxY,
                entry.z + halfD + pad,
                0.95,
              )));

        const targetOpacity = nearCamera || blocksRay ? 0.14 : 1.0;
        entry.opacity += (targetOpacity - entry.opacity) * fadeAlpha;
        if (Math.abs(targetOpacity - entry.opacity) < 0.008) entry.opacity = targetOpacity;

        if (entry.opacity < 0.985) {
          entry.isGhost = true;
          entry.aoMesh.visible = false;
          entry.wireframe.visible = true;
          entry.wireMat.opacity = (1 - entry.opacity) * 0.46;
          for (const part of entry.parts) {
            const baseOpaque = getStyleOpaqueMat(part, currentProps.visualStyle);
            const ghostMat = getGhostMat(entry, baseOpaque);
            ghostMat.opacity = Math.max(0.08, entry.opacity);
            if ("emissiveIntensity" in ghostMat && "emissiveIntensity" in baseOpaque) {
              (ghostMat as THREE.MeshStandardMaterial).emissiveIntensity =
                (baseOpaque as THREE.MeshStandardMaterial).emissiveIntensity * entry.opacity;
            }
            part.mesh.material = ghostMat;
            part.mesh.castShadow = entry.opacity > 0.45;
            part.mesh.renderOrder = 9;
          }
        } else if (entry.isGhost) {
          entry.isGhost = false;
          entry.aoMesh.visible = true;
          entry.wireframe.visible = false;
          for (const part of entry.parts) {
            part.mesh.material = getStyleOpaqueMat(part, currentProps.visualStyle);
            part.mesh.castShadow = true;
            part.mesh.renderOrder = 0;
          }
        }
      }

      // 动态特大暴雨雷暴闪电与室内暖色避险窗光耦合
      const storm = Math.min(1, Math.max(0, currentProps.rainIntensity / 120));
      if (currentProps.running && currentProps.rainIntensity >= 100 && elapsed >= nextLightningAt) {
        lightningFlash = 1.0;
        nextLightningAt = elapsed + 5.5 + Math.random() * 6.5;
        lightningGroup.remove(lightningBolt);
        lightningBolt.geometry.dispose();
        lightningBolt = buildLightningBolt((Math.random() - 0.5) * 90, -35 - Math.random() * 35);
        lightningGroup.add(lightningBolt);
        soundscape.triggerThunder();
      }
      lightningFlash = Math.max(0, lightningFlash - delta * 4.2);
      lightningMat.opacity = lightningFlash > 0.08 ? Math.min(1, lightningFlash * 1.15) : 0;
      soundscape.updateAmbience(currentProps.rainIntensity, currentProps.engineering.pumps.length, currentProps.running);

      skyUniforms.uTime.value = elapsed;
      skyUniforms.uStorm.value = storm;
      skyUniforms.uLightning.value = lightningFlash;

      sun.intensity = 2.95 - storm * 1.15 + lightningFlash * 1.65;
      sun.color.copy(sunnySunColor).lerp(stormSunColor, storm);
      fog.color.copy(sunnyFogColor).lerp(stormFogColor, storm * 0.72);
      skyUniforms.uHorizonColor.value.copy(fog.color);
      fog.density = 0.0011 + storm * 0.00055;
      world.environmentIntensity = 0.78 - storm * 0.16 + lightningFlash * 0.25;
      terrainMaterial.roughness = 0.92 - storm * 0.34;
      if (streetLampMat) streetLampMat.emissiveIntensity = 0.35 + storm * 1.25;

      const windowGlow = 0.08 + smoothstep(45, 115, currentProps.rainIntensity) * 0.46;
      for (const mat of facadeMaterials.values()) {
        mat.emissiveIntensity = windowGlow;
      }

      waterMaterial.uniforms.uTime.value = elapsed;
      waterMaterial.uniforms.uRainIntensity.value = Math.min(1, Math.max(0, currentProps.rainIntensity / 150));
      waterMaterial.uniforms.uLightning.value = lightningFlash;
      waterMaterial.uniforms.uSunColor.value.copy(sun.color);
      waterMaterial.uniforms.uSkyZenith.value.copy(sunnyZenith).lerp(stormZenith, storm);
      waterMaterial.uniforms.uSkyHorizon.value.copy(sunnyHorizon).lerp(stormHorizon, storm);

      if (hoverRing.visible) {
        const pulse = 1 + Math.sin(elapsed * 4.5) * 0.08;
        hoverRing.scale.setScalar(pulse);
      }

      const state = currentProps.getState();
      if (currentProps.engineering.revision !== previousEngineeringRevision) {
        rebuildEngineeringVisuals();
        previousEngineeringRevision = currentProps.engineering.revision;
        previousStep = -1;
      }

      if (state.stepCount !== previousStep) {
        previousStep = state.stepCount;
        const positions = waterPositions.array as Float32Array;
        const colors = waterGeometry.getAttribute("aWaterColor").array as Float32Array;
        const meta = waterGeometry.getAttribute("aWaterMeta").array as Float32Array;
        let stepMaxDepth = 0;
        for (let index = 0; index < state.water.length; index += 1) {
          const depth = Number.isFinite(state.water[index]) ? Math.max(0, state.water[index]) : 0;
          if (depth > stepMaxDepth) stepMaxDepth = depth;
          const wet = smoothstep(0.008, 0.05, depth);
          const wave = Math.sin(elapsed * 1.8 + positions[index * 3] * 0.24) * Math.cos(elapsed * 1.3 + positions[index * 3 + 2] * 0.2) * 0.009 * wet;
          positions[index * 3 + 1] = scene.terrain[index] + depth + 0.034 + wave;
          setWaterColor(depth, waterColor);
          colors[index * 4] = waterColor.r;
          colors[index * 4 + 1] = waterColor.g;
          colors[index * 4 + 2] = waterColor.b;
          colors[index * 4 + 3] = wet * (0.76 + Math.min(0.22, depth * 0.34));
          meta[index * 3] = depth;
          meta[index * 3 + 1] = state.velX[index];
          meta[index * 3 + 2] = state.velY[index];
        }
        waterPositions.needsUpdate = true;
        waterGeometry.getAttribute("aWaterColor").needsUpdate = true;
        waterGeometry.getAttribute("aWaterMeta").needsUpdate = true;
        waterSkirt.update(state.water, scene.terrain);
        plinth.updateCulvertFlow(currentProps.drainageEfficiency, stepMaxDepth, elapsed);
        infrastructure.updateVehicles(state.water, elapsed);
        normalFrame += 1;
        if (normalFrame % 2 === 0) waterGeometry.computeVertexNormals();
      }

      // 1,200 束水文荧光示踪粒子实时平流渲染
      if (currentProps.layers.waterVelocity) {
        const halfWorld = scene.grid.worldSize * 0.5 - 2;
        for (let i = 0; i < tracerCount; i += 1) {
          tracerAge[i] += delta * 0.55;
          let x = tracerX[i];
          let z = tracerZ[i];
          const cell = gridCellAt(scene, x, z);
          const depth = state.water[cell];
          const vx = state.velX[cell];
          const vz = state.velY[cell];
          const speed = Math.hypot(vx, vz);

          if (tracerAge[i] > 1 || depth < 0.02 || scene.buildingMask[cell] || Math.abs(x) > halfWorld || Math.abs(z) > halfWorld) {
            x = (Math.random() - 0.5) * (scene.grid.worldSize - 6);
            z = (Math.random() - 0.5) * (scene.grid.worldSize - 6);
            tracerX[i] = x;
            tracerZ[i] = z;
            tracerAge[i] = 0;
          } else if (currentProps.running && speed > 0.01) {
            x += vx * delta * 3.8;
            z += vz * delta * 3.8;
            tracerX[i] = x;
            tracerZ[i] = z;
          }

          const c2 = gridCellAt(scene, x, z);
          const d2 = state.water[c2];
          const off = i * 6;
          if (d2 > 0.02 && speed > 0.015 && !scene.buildingMask[c2]) {
            const y = scene.terrain[c2] + d2 + 0.14;
            const len = Math.min(3.4, 0.55 + speed * 2.2);
            const nx = vx / speed;
            const nz = vz / speed;
            flowPositions[off] = x;
            flowPositions[off + 1] = y;
            flowPositions[off + 2] = z;
            flowPositions[off + 3] = x + nx * len;
            flowPositions[off + 4] = y + 0.02;
            flowPositions[off + 5] = z + nz * len;

            const fast = Math.min(1, speed / 1.4);
            // 尾端淡青 -> 头端高对比亮青/琥珀示踪流丝
            flowColors[off] = 0.35 + fast * 0.65;
            flowColors[off + 1] = 0.85 - fast * 0.18;
            flowColors[off + 2] = 1.0 - fast * 0.72;
            flowColors[off + 3] = 0.85 + fast * 0.15;
            flowColors[off + 4] = 0.96 - fast * 0.25;
            flowColors[off + 5] = 1.0 - fast * 0.80;
          } else {
            flowPositions[off] = 0;
            flowPositions[off + 1] = -99;
            flowPositions[off + 2] = 0;
            flowPositions[off + 3] = 0;
            flowPositions[off + 4] = -99;
            flowPositions[off + 5] = 0;
          }
        }
        flowGeometry.getAttribute("position").needsUpdate = true;
        flowGeometry.getAttribute("color").needsUpdate = true;
      }

      const evacuationState = currentProps.getEvacuationState();
      let sosCount = 0;
      let trappedSumX = 0;
      let trappedSumZ = 0;
      let trappedCenterCount = 0;

      for (let agent = 0; agent < evacuationState.count; agent += 1) {
        const x = evacuationState.x[agent];
        const z = evacuationState.z[agent];
        const column = Math.max(0, Math.min(scene.grid.width - 1, Math.round(x / scene.grid.cellSize + (scene.grid.width - 1) / 2)));
        const row = Math.max(0, Math.min(scene.grid.height - 1, Math.round(z / scene.grid.cellSize + (scene.grid.height - 1) / 2)));
        const cell = row * scene.grid.width + column;
        const elevation = scene.terrain[cell];
        const status = evacuationState.status[agent];
        const vulnerable = evacuationState.kind[agent] === AGENT_VULNERABLE;
        const scale = status === AGENT_SAFE ? 0.78 : vulnerable ? 0.90 : 1.02;
        const heading = Math.atan2(evacuationState.vx[agent], evacuationState.vz[agent]);
        agentTransform.rotation.set(0, heading, 0);
        agentTransform.scale.setScalar(scale);
        agentTransform.position.set(x, elevation + 0.52 * scale, z);
        agentTransform.updateMatrix();
        agentBodies.setMatrixAt(agent, agentTransform.matrix);
        agentTransform.position.y = elevation + 0.98 * scale;
        agentTransform.updateMatrix();
        agentHeads.setMatrixAt(agent, agentTransform.matrix);
        agentColor.copy(status === AGENT_TRAPPED ? trappedAgentColor : status === AGENT_SAFE ? safeAgentColor : vulnerable ? vulnerableColor : residentColor);
        agentBodies.setColorAt(agent, agentColor);
        agentHeads.setColorAt(agent, agentColor);
        if (status === AGENT_TRAPPED) {
          const pulse = 1 + Math.sin(elapsed * 6 + agent * 0.7) * 0.32;
          agentTransform.rotation.set(0, 0, 0);
          agentTransform.scale.setScalar(pulse);
          agentTransform.position.set(x, elevation + state.water[cell] + 0.11, z);
          agentTransform.updateMatrix();
          sosRings.setMatrixAt(sosCount, agentTransform.matrix);
          sosCount += 1;
          trappedSumX += x;
          trappedSumZ += z;
          trappedCenterCount += 1;
        }
      }
      agentBodies.count = evacuationState.count;
      agentHeads.count = evacuationState.count;
      agentBodies.instanceMatrix.needsUpdate = true;
      agentHeads.instanceMatrix.needsUpdate = true;
      if (agentBodies.instanceColor) agentBodies.instanceColor.needsUpdate = true;
      if (agentHeads.instanceColor) agentHeads.instanceColor.needsUpdate = true;
      sosRings.count = sosCount;
      sosRings.instanceMatrix.needsUpdate = true;

      // 应急救援无人机编队自动巡航与追踪受困人员集群
      const showDrones = currentProps.rainIntensity >= 70 || sosCount > 0 || currentProps.engineering.pumps.length > 0;
      const patrolCenterX = trappedCenterCount > 0 ? trappedSumX / trappedCenterCount : scene.nursingHome.x;
      const patrolCenterZ = trappedCenterCount > 0 ? trappedSumZ / trappedCenterCount : scene.nursingHome.z;
      droneFleet.drones.forEach((drone, idx) => {
        drone.visible = showDrones;
        if (!showDrones) return;
        const orbitAngle = elapsed * 0.65 + (idx * Math.PI * 2) / droneFleet.drones.length;
        const radius = 11 + idx * 4.5;
        const dx = patrolCenterX + Math.cos(orbitAngle) * radius;
        const dz = patrolCenterZ + Math.sin(orbitAngle) * radius;
        const hoverY = 16.5 + Math.sin(elapsed * 2.4 + idx) * 0.65 + idx * 1.4;
        droneTargetVec.set(dx, hoverY, dz);
        drone.position.lerp(droneTargetVec, 0.045);
        drone.rotation.y = -orbitAngle + Math.PI * 0.5;
        drone.rotation.z = Math.sin(elapsed * 2 + idx) * 0.06;
      });
      for (const rotor of droneFleet.rotors) {
        rotor.rotation.y += delta * 34;
      }

      // 移动泵站向心吸水涡流粒子动画
      if (pumpVortexPoints && pumpCenters.length > 0) {
        const pArr = (pumpVortexPoints.geometry.getAttribute("position") as THREE.BufferAttribute).array as Float32Array;
        const perPump = 36;
        pumpCenters.forEach((center, pIdx) => {
          for (let j = 0; j < perPump; j += 1) {
            const phase = ((elapsed * 1.15 + j / perPump + pIdx * 0.31) % 1);
            const r = (1 - phase) * 3.8 + 0.35;
            const theta = phase * 9.5 + (j / perPump) * Math.PI * 2;
            const base = (pIdx * perPump + j) * 3;
            pArr[base] = center.x + Math.cos(theta) * r;
            pArr[base + 1] = center.y + Math.sin(phase * Math.PI) * 0.45;
            pArr[base + 2] = center.z + Math.sin(theta) * r;
          }
        });
        pumpVortexPoints.geometry.getAttribute("position").needsUpdate = true;
      }

      flowLines.visible = currentProps.layers.waterVelocity;
      evacuationField.visible = currentProps.layers.residentField;
      vulnerableField.visible = currentProps.layers.vulnerableField;
      const anyFieldVisible = currentProps.layers.residentField || currentProps.layers.vulnerableField;
      if (anyFieldVisible && (evacuationState.fieldVersion !== previousFieldVersion || state.stepCount !== previousFieldWaterStep || !fieldWasVisible)) {
        const positions = waterGeometry.getAttribute("position").array as Float32Array;
        const updateLayer = (
          dirX: Float32Array,
          dirY: Float32Array,
          layerPositions: Float32Array,
          layerColors: Float32Array,
          safeColor: THREE.Color,
          riskColor: THREE.Color,
          vulnerable: boolean,
          yOffset: number,
        ) => {
          evacuationFieldCells.forEach((cell, fieldIndex) => {
            const directionX = dirX[cell];
            const directionZ = dirY[cell];
            const x = positions[cell * 3];
            const z = positions[cell * 3 + 2];
            const y = scene.terrain[cell] + state.water[cell] + yOffset;
            const length = Math.hypot(directionX, directionZ) > 0.01 ? 2.5 : 0;
            const endX = x + directionX * length;
            const endZ = z + directionZ * length;
            const perpendicularX = -directionZ;
            const perpendicularZ = directionX;
            const head1X = endX - directionX * 0.7 + perpendicularX * 0.38;
            const head1Z = endZ - directionZ * 0.7 + perpendicularZ * 0.38;
            const head2X = endX - directionX * 0.7 - perpendicularX * 0.38;
            const head2Z = endZ - directionZ * 0.7 - perpendicularZ * 0.38;
            const offset = fieldIndex * 18;
            layerPositions.set(
              [
                x, y, z, endX, y + 0.02, endZ,
                endX, y + 0.02, endZ, head1X, y + 0.02, head1Z,
                endX, y + 0.02, endZ, head2X, y + 0.02, head2Z,
              ],
              offset,
            );
            const color = vulnerable
              ? vulnerableFieldColor.copy(safeColor).lerp(riskColor, smoothstep(0.05, 0.3, state.water[cell]))
              : fieldColor.copy(safeColor).lerp(riskColor, smoothstep(0.08, 0.45, state.water[cell]));
            for (let vertex = 0; vertex < 6; vertex += 1) {
              const colorOffset = offset + vertex * 3;
              layerColors[colorOffset] = color.r;
              layerColors[colorOffset + 1] = color.g;
              layerColors[colorOffset + 2] = color.b;
            }
          });
        };
        updateLayer(evacuationState.flowField.residentDirX, evacuationState.flowField.residentDirY, evacuationFieldPositions, evacuationFieldColors, fieldSafeColor, fieldRiskColor, false, 0.18);
        updateLayer(evacuationState.flowField.vulnerableDirX, evacuationState.flowField.vulnerableDirY, vulnerableFieldPositions, vulnerableFieldColors, vulnerableSafeColor, vulnerableRiskColor, true, 0.26);
        evacuationFieldGeometry.getAttribute("position").needsUpdate = true;
        evacuationFieldGeometry.getAttribute("color").needsUpdate = true;
        vulnerableFieldGeometry.getAttribute("position").needsUpdate = true;
        vulnerableFieldGeometry.getAttribute("color").needsUpdate = true;
        previousFieldVersion = evacuationState.fieldVersion;
        previousFieldWaterStep = state.stepCount;
      }
      fieldWasVisible = anyFieldVisible;

      if (currentProps.running && currentProps.rainIntensity > 0) {
        const positions = rainGeometry.getAttribute("position").array as Float32Array;
        const intensity = currentProps.rainIntensity / 150;
        for (let drop = 0; drop < rainDrops; drop += 1) {
          const offset = drop * 6;
          positions[offset + 1] -= rainSpeeds[drop] * delta * (0.75 + intensity * 0.9);
          positions[offset + 4] = positions[offset + 1] - 0.95 - intensity * 1.65;
          if (positions[offset + 1] < 0) {
            positions[offset] = (Math.random() - 0.5) * 148;
            positions[offset + 1] = 48 + Math.random() * 28;
            positions[offset + 2] = (Math.random() - 0.5) * 148;
            positions[offset + 3] = positions[offset] - 0.22 - intensity * 0.18;
            positions[offset + 4] = positions[offset + 1] - 1.5;
            positions[offset + 5] = positions[offset + 2] + 0.12;
          }
        }
        rainGeometry.getAttribute("position").needsUpdate = true;
      }
      rain.visible = currentProps.rainIntensity > 0.5;
      rainMaterial.opacity = 0.08 + (currentProps.rainIntensity / 150) * 0.28;

      drainGroup.children.forEach((child) => {
        if (child.userData.phase === undefined) return;
        const pulse = 1 + Math.sin(elapsed * 3 + child.userData.phase) * 0.08 * currentProps.drainageEfficiency;
        child.scale.setScalar(pulse);
      });
      drainRingMaterial.opacity = 0.25 + currentProps.drainageEfficiency * 0.65;
      pumpRingMeshes.forEach((ring, index) => {
        const pulse = 1 + Math.sin(elapsed * 5 + index) * 0.2;
        ring.scale.setScalar(pulse);
        ring.rotation.z += delta * 1.2;
      });
      pumpBeacons.forEach((beacon, idx) => {
        const mat = beacon.material as THREE.MeshStandardMaterial;
        const redPhase = Math.sin(elapsed * 11 + idx * 1.7) > 0;
        mat.color.set(redPhase ? "#EF4444" : "#3B82F6");
        mat.emissive.set(redPhase ? "#EF4444" : "#3B82F6");
      });

      renderer.render(world, camera);

      // 视口防碰撞测绘浮签（自动避让左右 HUD 面板、顶部导航栏、底部工具坞与 AI 指挥舱，绝不叠字！）
      const viewWidth = container.clientWidth;
      const viewHeight = container.clientHeight;
      const isDesktop = viewWidth > 900;
      const safeLeft = isDesktop && currentProps.hudsVisible ? 296 : 18;
      const safeRight = isDesktop && currentProps.hudsVisible ? viewWidth - 296 : viewWidth - 18;
      const safeTop = isDesktop ? 82 : 16;
      const safeBottom = isDesktop ? viewHeight - 92 : viewHeight - 16;

      // AI 空间病灶三维浮标投影（含与地标、病灶互相之间的防重叠偏移与边界避让）
      const placedPins: Array<{ sx: number; sy: number; w: number; h: number }> = [];
      pinAnchorsRef.current.forEach((anchor, index) => {
        const el = pinElementsRef.current[index];
        if (!el) return;
        anchorVector.set(anchor.x, anchor.topY, anchor.z).project(camera);
        if (anchorVector.z < -1 || anchorVector.z > 1) {
          el.style.opacity = "0";
          return;
        }
        const sx = (anchorVector.x * 0.5 + 0.5) * viewWidth;
        const sy = (-anchorVector.y * 0.5 + 0.5) * viewHeight;
        const boxW = Math.max(88, el.offsetWidth || 96);
        const halfW = boxW * 0.5 + 6;

        const insideAiModal = currentProps.aiOpen && isDesktop && sx > viewWidth * 0.5 - 260 && sx < viewWidth * 0.5 + 260 && sy > 76 && sy < 560;
        if (sx - halfW < safeLeft || sx + halfW > safeRight || sy < safeTop || sy > safeBottom || insideAiModal) {
          el.style.opacity = "0";
          return;
        }
        placedPins.push({ sx, sy, w: boxW, h: 28 });
        el.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -100%)`;
        el.style.opacity = "1";
      });

      const placedHotspots: Array<{ sx: number; sy: number; w: number; h: number }> = [...placedPins];
      currentProps.hotspots.forEach((hs, idx) => {
        const btn = hotspotElementsRef.current[idx];
        if (!btn) return;
        if (!currentProps.showHotspots) {
          btn.style.opacity = "0";
          btn.style.pointerEvents = "none";
          return;
        }
        const hy = terrainElevationAt(scene, hs.x, hs.z) + 5.6;
        anchorVector.set(hs.x, hy, hs.z).project(camera);
        if (anchorVector.z < -1 || anchorVector.z > 1) {
          btn.style.opacity = "0";
          btn.style.pointerEvents = "none";
          return;
        }
        const sx = (anchorVector.x * 0.5 + 0.5) * viewWidth;
        let sy = (-anchorVector.y * 0.5 + 0.5) * viewHeight;
        const boxW = Math.max(150, btn.offsetWidth || 168);
        const boxH = Math.max(38, btn.offsetHeight || 42);
        const halfW = boxW * 0.5;

        for (let pass = 0; pass < 3; pass += 1) {
          for (const prev of placedHotspots) {
            const overlapX = Math.abs(sx - prev.sx) < (halfW + prev.w * 0.5 + 10);
            const overlapY = Math.abs(sy - prev.sy) < (boxH + 8);
            if (overlapX && overlapY) {
              sy = prev.sy - prev.h - 10;
            }
          }
        }
        placedHotspots.push({ sx, sy, w: boxW, h: boxH });

        const insideAiModal = currentProps.aiOpen && isDesktop && sx > viewWidth * 0.5 - 260 && sx < viewWidth * 0.5 + 260 && sy > 76 && sy < 560;
        if (sx - halfW < safeLeft || sx + halfW > safeRight || sy - boxH < safeTop || sy > safeBottom || insideAiModal) {
          btn.style.opacity = "0";
          btn.style.pointerEvents = "none";
          return;
        }
        btn.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -100%)`;
        btn.style.opacity = "1";
        btn.style.pointerEvents = "auto";
      });

      fpsFrames += 1;
      if (now - fpsTime > 650) {
        currentProps.onFps(Math.round((fpsFrames * 1000) / (now - fpsTime)));
        fpsFrames = 0;
        fpsTime = now;
      }
      frame = requestAnimationFrame(animate);
    };
    frame = requestAnimationFrame(animate);

    registerCapture(() => {
      renderer.render(world, camera);
      return renderer.domElement.toDataURL("image/png");
    });

    return () => {
      cancelAnimationFrame(frame);
      resizeObserver.disconnect();
      controls.removeEventListener("start", cancelFly);
      renderer.domElement.removeEventListener("mousedown", preventMiddleAutoscroll);
      renderer.domElement.removeEventListener("auxclick", preventMiddleAutoscroll);
      renderer.domElement.removeEventListener("pointerdown", onPointerDown);
      renderer.domElement.removeEventListener("pointermove", onPointerMove);
      renderer.domElement.removeEventListener("pointerleave", onPointerLeave);
      renderer.domElement.removeEventListener("pointerup", onPointerUp);
      renderer.domElement.removeEventListener("pointercancel", onPointerCancel);
      registerCapture(() => "");
      controls.dispose();
      world.traverse((object) => {
        const renderable = object as THREE.Mesh;
        renderable.geometry?.dispose();
        const materials = Array.isArray(renderable.material) ? renderable.material : renderable.material ? [renderable.material] : [];
        for (const material of materials) {
          const mapped = material as THREE.MeshStandardMaterial;
          mapped.map?.dispose();
          mapped.emissiveMap?.dispose();
          mapped.roughnessMap?.dispose();
          mapped.metalnessMap?.dispose();
          mapped.bumpMap?.dispose();
          material.dispose();
        }
      });
      for (const geometry of buildingGeometries) geometry.dispose();
      for (const geometry of ghostLineGeometries) geometry.dispose();
      for (const resource of sharedBuildingResources) resource.dispose();
      for (const resource of ghostMaterialsToDispose) resource.dispose();
      for (const material of pinHeadMaterials.values()) material.dispose();
      pinHeadGeo.dispose();
      sky.geometry.dispose();
      (sky.material as THREE.Material).dispose();
      lightningBolt.geometry.dispose();
      lightningMat.dispose();
      waterMaterial.dispose();
      hoverRingGeo.dispose();
      hoverRingMat.dispose();
      envRT.dispose();
      pmrem.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [scene, registerCapture]);

  return (
    <div className="scene-canvas" ref={containerRef}>
      {!renderError && (
        <div className="scene-pin-layer" aria-hidden="true">
          {pinAnchors.map((anchor, index) => (
            <div
              key={anchor.id}
              ref={(el) => {
                pinElementsRef.current[index] = el;
              }}
              className="scene-pin"
            >
              <i style={{ backgroundColor: anchor.accent }} />
              <span>{anchor.title}</span>
            </div>
          ))}
        </div>
      )}
      {!renderError && showHotspots && hotspots.length > 0 && (
        <div className="scene-hotspot-layer">
          {hotspots.map((hs, index) => (
            <button
              key={hs.id}
              type="button"
              ref={(el) => {
                hotspotElementsRef.current[index] = el;
              }}
              className={`scene-hotspot-pin ${hs.severity}`}
              onClick={() => onFocusHotspot?.(hs)}
              title={`点击飞抵「${hs.title}」`}
            >
              <i />
              <span><strong>{hs.title}</strong><small>{hs.metric}</small></span>
            </button>
          ))}
        </div>
      )}
      {renderError && <div className="render-error">当前环境无法初始化 WebGL，请启用浏览器硬件加速后重试。</div>}
    </div>
  );
}
