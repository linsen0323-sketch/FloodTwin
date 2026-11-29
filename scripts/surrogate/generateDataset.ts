import { closeSync, mkdirSync, openSync, writeFileSync, writeSync } from "node:fs";
import { cpus } from "node:os";
import { resolve } from "node:path";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { detectSpatialRiskHotspots } from "../../src/engine/aiCommander";
import { applyCustomEngineeringPlan, createEngineeringStore } from "../../src/engine/engineeringTools";
import { buildCandidatePlans } from "../../src/engine/planOptimizer";
import { createScenario } from "../../src/engine/scenarios";
import { stormParametersAt } from "../../src/engine/storm";
import {
  SURROGATE_CHANNEL_NAMES,
  SURROGATE_GRID_SIZE,
  SURROGATE_HORIZON_SEC,
  SURROGATE_INPUT_CHANNELS,
  SURROGATE_MACRO_DT,
  SURROGATE_OUTPUT_CHANNELS,
  SURROGATE_TARGET_NAMES,
  buildSurrogateInputTensor,
} from "../../src/engine/surrogateFeatures";
import { CpuSweSolver, calculateTelemetry } from "../../src/engine/sweSolver";
import {
  DEFAULT_SIMULATION_PARAMETERS,
  type EngineeringPlanBlueprint,
  type PlanProbe,
  type Point2,
  type ScenarioId,
  type SceneDefinition,
  type SimulationParameters,
  type StormProfile,
} from "../../src/engine/types";

type SplitName = "train" | "val" | "test";

interface GroupTask {
  split: SplitName;
  splitCode: number;
  slotBase: number;
  groupId: number;
  scenarioIdx: number;
  scenarioId: ScenarioId;
  seed: number;
}

interface GroupStats {
  nanCount: number;
  maxAbsDeltaDepthM: number;
  focusDepthDropsM: number[];
  xSum: Float64Array;
  xSqSum: Float64Array;
  xMin: Float64Array;
  xMax: Float64Array;
  ySum: Float64Array;
  ySqSum: Float64Array;
  yMin: Float64Array;
  yMax: Float64Array;
}

interface GroupResultMessage {
  type: "group_done";
  split: SplitName;
  slotBase: number;
  xBuffer: ArrayBuffer;
  yBuffer: ArrayBuffer;
  metaBuffer: ArrayBuffer;
  nanCount: number;
  maxAbsDeltaDepthM: number;
  focusDepthDropsM: number[];
  xSum: number[];
  xSqSum: number[];
  xMin: number[];
  xMax: number[];
  ySum: number[];
  ySqSum: number[];
  yMin: number[];
  yMax: number[];
}

const SCENARIO_IDS: readonly ScenarioId[] = [
  "old-town-care-home",
  "underpass-metro",
  "mountain-campus",
];

const VARIANTS_PER_GROUP = 4;
const CELLS = SURROGATE_GRID_SIZE * SURROGATE_GRID_SIZE;
const X_FLOATS = SURROGATE_INPUT_CHANNELS * CELLS;
const Y_FLOATS = SURROGATE_OUTPUT_CHANNELS * CELLS;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function clampCoord(v: number): number {
  return Math.round(clamp(v, -58, 58) * 10) / 10;
}

function cloneScene(src: SceneDefinition): SceneDefinition {
  return {
    ...src,
    grid: { ...src.grid },
    terrain: new Float32Array(src.terrain),
    initialWater: new Float32Array(src.initialWater),
    buildingMask: new Uint8Array(src.buildingMask),
    buildingHeights: new Float32Array(src.buildingHeights),
    roadMask: new Uint8Array(src.roadMask),
    waterMask: new Uint8Array(src.waterMask),
    catchmentMask: new Uint8Array(src.catchmentMask),
    inflowWeights: new Float32Array(src.inflowWeights),
    nursingHomeMask: new Uint8Array(src.nursingHomeMask),
    drainRates: new Float32Array(src.drainRates),
    buildings: src.buildings.map((b) => ({ ...b })),
    drains: src.drains.map((d) => ({ ...d })),
    shelters: src.shelters.map((s) => ({ ...s })),
    nursingHome: { ...src.nursingHome },
    labels: src.labels.map((l) => ({ ...l })),
    spawnZones: src.spawnZones.map((z) => ({ ...z })),
  };
}

function applyTerrainDomainRandomization(scene: SceneDefinition, rng: () => number): void {
  const { width, height, cellSize } = scene.grid;
  const hillCount = 1 + Math.floor(rng() * 3);
  const hills: Array<{ cx: number; cz: number; amp: number; invTwoVar: number }> = [];
  for (let i = 0; i < hillCount; i += 1) {
    const sigma = 8 + rng() * 10;
    hills.push({
      cx: -48 + rng() * 96,
      cz: -48 + rng() * 96,
      amp: (rng() * 2 - 1) * 0.38,
      invTwoVar: 1 / (2 * sigma * sigma),
    });
  }
  const inflowScale = 0.8 + rng() * 0.4;

  for (let row = 0; row < height; row += 1) {
    const z = (row - (height - 1) / 2) * cellSize;
    for (let col = 0; col < width; col += 1) {
      const idx = row * width + col;
      const x = (col - (width - 1) / 2) * cellSize;
      scene.inflowWeights[idx] *= inflowScale;
      if (scene.buildingMask[idx]) continue;

      let delta = 0;
      for (let h = 0; h < hills.length; h += 1) {
        const hill = hills[h];
        const dx = x - hill.cx;
        const dz = z - hill.cz;
        delta += hill.amp * Math.exp(-(dx * dx + dz * dz) * hill.invTwoVar);
      }
      // Taper perturbation gently near boundaries to avoid sharp wall reflections
      const edgeDist = Math.min(col, width - 1 - col, row, height - 1 - row);
      const edgeFade = edgeDist < 6 ? edgeDist / 6 : 1;
      scene.terrain[idx] = clamp(scene.terrain[idx] + delta * edgeFade, -3.5, 8.0);
      scene.waterMask[idx] = scene.initialWater[idx] > 0.006 ? 1 : 0;
    }
  }
}

function pickWetPoints(scene: SceneDefinition, baselineDepth: Float32Array, minDepth: number): Point2[] {
  const { width, height, cellSize } = scene.grid;
  const pts: Point2[] = [];
  for (let row = 4; row < height - 4; row += 2) {
    for (let col = 4; col < width - 4; col += 2) {
      const idx = row * width + col;
      if (scene.buildingMask[idx]) continue;
      if (baselineDepth[idx] >= minDepth) {
        pts.push({
          x: (col - (width - 1) / 2) * cellSize,
          z: (row - (height - 1) / 2) * cellSize,
        });
      }
    }
  }
  return pts;
}

function samplePointNearWetOrRoad(
  scene: SceneDefinition,
  wetPoints: Point2[],
  rng: () => number,
): Point2 {
  if (wetPoints.length > 0 && rng() < 0.85) {
    return wetPoints[Math.floor(rng() * wetPoints.length)];
  }
  const focus = scene.nursingHome;
  return {
    x: clampCoord(focus.x + (rng() * 2 - 1) * 26),
    z: clampCoord(focus.z + (rng() * 2 - 1) * 26),
  };
}

function buildRandomWall(anchor: Point2, rng: () => number): Point2[] {
  const angle = rng() * Math.PI * 2;
  const halfLen = 3.5 + rng() * 14.5; // total 7m - 36m
  const p0 = {
    x: clampCoord(anchor.x - Math.cos(angle) * halfLen),
    z: clampCoord(anchor.z - Math.sin(angle) * halfLen),
  };
  const p1 = {
    x: clampCoord(anchor.x + Math.cos(angle) * halfLen),
    z: clampCoord(anchor.z + Math.sin(angle) * halfLen),
  };
  // 35% L-shaped / two-segment wall
  if (rng() < 0.35) {
    const turnAngle = angle + (rng() < 0.5 ? 1 : -1) * (Math.PI * (0.35 + rng() * 0.3));
    const seg2Len = 6 + rng() * 12;
    const p2 = {
      x: clampCoord(p1.x + Math.cos(turnAngle) * seg2Len),
      z: clampCoord(p1.z + Math.sin(turnAngle) * seg2Len),
    };
    return [p0, p1, p2];
  }
  return [p0, p1];
}

function buildStrategicVariantPlan(
  scenarioId: ScenarioId,
  scene: SceneDefinition,
  probe: PlanProbe,
  wetPoints: Point2[],
  rng: () => number,
): EngineeringPlanBlueprint {
  const candidates = buildCandidatePlans(scenarioId, probe).filter(
    (c) => c.plan.walls.length > 0 || c.plan.pumps.length > 0,
  );
  const chosen = candidates[Math.floor(rng() * candidates.length)];
  const jitterMag = 1.0 + rng() * 3.0;

  const walls = chosen.plan.walls.map((seg) =>
    seg.map((pt) => ({
      x: clampCoord(pt.x + (rng() * 2 - 1) * jitterMag),
      z: clampCoord(pt.z + (rng() * 2 - 1) * jitterMag),
    })),
  );
  const pumps = chosen.plan.pumps.map((pt) => ({
    x: clampCoord(pt.x + (rng() * 2 - 1) * jitterMag),
    z: clampCoord(pt.z + (rng() * 2 - 1) * jitterMag),
  }));

  if (rng() < 0.4) {
    walls.push(buildRandomWall(samplePointNearWetOrRoad(scene, wetPoints, rng), rng));
  }
  if (rng() < 0.4 && pumps.length < 5) {
    const p = samplePointNearWetOrRoad(scene, wetPoints, rng);
    pumps.push({ x: clampCoord(p.x), z: clampCoord(p.z) });
  }

  return { walls, pumps, shelters: [] };
}

function buildFreehandVariantPlan(
  scene: SceneDefinition,
  wetPoints: Point2[],
  rng: () => number,
): EngineeringPlanBlueprint {
  const wallCount = 1 + Math.floor(rng() * 3);
  const pumpCount = 1 + Math.floor(rng() * 4);
  const walls: Point2[][] = [];
  const pumps: Point2[] = [];

  for (let i = 0; i < wallCount; i += 1) {
    const anchor = samplePointNearWetOrRoad(scene, wetPoints, rng);
    walls.push(buildRandomWall(anchor, rng));
  }
  for (let i = 0; i < pumpCount; i += 1) {
    const anchor = samplePointNearWetOrRoad(scene, wetPoints, rng);
    pumps.push({ x: clampCoord(anchor.x + (rng() * 2 - 1) * 4), z: clampCoord(anchor.z + (rng() * 2 - 1) * 4) });
  }

  return { walls, pumps, shelters: [] };
}

function buildAblationVariantPlan(
  scene: SceneDefinition,
  wetPoints: Point2[],
  rng: () => number,
): EngineeringPlanBlueprint {
  if (rng() < 0.5) {
    const wallCount = 1 + Math.floor(rng() * 3);
    const walls: Point2[][] = [];
    for (let i = 0; i < wallCount; i += 1) {
      walls.push(buildRandomWall(samplePointNearWetOrRoad(scene, wetPoints, rng), rng));
    }
    return { walls, pumps: [], shelters: [] };
  }
  const pumpCount = 2 + Math.floor(rng() * 4);
  const pumps: Point2[] = [];
  for (let i = 0; i < pumpCount; i += 1) {
    const anchor = samplePointNearWetOrRoad(scene, wetPoints, rng);
    pumps.push({ x: clampCoord(anchor.x + (rng() * 2 - 1) * 3), z: clampCoord(anchor.z + (rng() * 2 - 1) * 3) });
  }
  return { walls: [], pumps, shelters: [] };
}

async function rolloutOneSample(
  scene: SceneDefinition,
  baseParams: SimulationParameters,
  stormProfile: StormProfile,
  wantProbe: boolean,
): Promise<{
  x: Float32Array;
  y: Float32Array;
  peakDepth: Float32Array;
  probe: PlanProbe;
  focusPeakDepth: number;
}> {
  const x = buildSurrogateInputTensor(scene, baseParams, stormProfile);
  const solver = new CpuSweSolver(scene);
  const peakDepth = new Float32Array(CELLS);
  const peakFlux = new Float32Array(CELLS);
  const totalSteps = Math.round(SURROGATE_HORIZON_SEC / SURROGATE_MACRO_DT);

  let bestFocusDepth = -1;
  let focusPeakDepth = 0;
  let probe: PlanProbe | null = null;

  for (let stepIdx = 0; stepIdx < totalSteps; stepIdx += 1) {
    const p = stormParametersAt(stormProfile, baseParams, solver.state.time);
    await solver.step(SURROGATE_MACRO_DT, p);

    const { water, velX, velY } = solver.state;
    for (let i = 0; i < CELLS; i += 1) {
      if (scene.buildingMask[i]) continue;
      const h = water[i];
      if (h > peakDepth[i]) peakDepth[i] = Math.min(5.0, h);
      const flux = h * Math.hypot(velX[i], velY[i]);
      if (flux > peakFlux[i]) peakFlux[i] = Math.min(5.0, flux);
    }

    const telemetry = calculateTelemetry(scene, solver.state);
    if (telemetry.nursingHomeDepth > focusPeakDepth) {
      focusPeakDepth = telemetry.nursingHomeDepth;
    }

    if (wantProbe && telemetry.nursingHomeDepth > bestFocusDepth) {
      bestFocusDepth = telemetry.nursingHomeDepth;
      const spots = detectSpatialRiskHotspots(scene, solver.state);
      const breach = spots.find((s) => s.kind === "breach");
      const basin = spots.find((s) => s.kind === "basin");
      const bx = breach ? breach.x : scene.nursingHome.x;
      const bz = breach ? breach.z : scene.nursingHome.minZ - 3;
      const col = Math.max(0, Math.min(SURROGATE_GRID_SIZE - 1, Math.round(bx + (SURROGATE_GRID_SIZE - 1) / 2)));
      const row = Math.max(0, Math.min(SURROGATE_GRID_SIZE - 1, Math.round(bz + (SURROGATE_GRID_SIZE - 1) / 2)));
      const bIdx = row * SURROGATE_GRID_SIZE + col;
      probe = {
        focusPeak: { x: scene.nursingHome.x, z: scene.nursingHome.z },
        basinPeak: basin ? { x: basin.x, z: basin.z } : { x: 0, z: 36 },
        breach: { x: bx, z: bz },
        breachFlow: { x: velX[bIdx] ?? 0, z: velY[bIdx] ?? 0 },
      };
    }
  }

  solver.dispose();

  const y = new Float32Array(Y_FLOATS);
  y.set(peakDepth, 0);
  y.set(peakFlux, CELLS);

  return {
    x,
    y,
    peakDepth,
    focusPeakDepth,
    probe: probe ?? {
      focusPeak: { x: scene.nursingHome.x, z: scene.nursingHome.z },
      basinPeak: { x: 0, z: 36 },
      breach: { x: scene.nursingHome.x, z: scene.nursingHome.minZ - 3 },
      breachFlow: { x: 1, z: 0 },
    },
  };
}

async function processGroup(task: GroupTask): Promise<GroupResultMessage> {
  const rng = mulberry32(task.seed);
  const groupScene = createScenario(task.scenarioId);
  if (task.split === "train" && rng() < 0.25) {
    applyTerrainDomainRandomization(groupScene, rng);
  }

  const stormProfile: StormProfile = rng() < 0.25 ? "chicago-peak" : "constant";
  const rainIntensityMmH =
    rng() < 0.05
      ? Math.round(rng() * 18 * 10) / 10
      : Math.round((18 + rng() * 132) * 10) / 10;
  const runoffMultiplier = Math.round((2.2 + rng() * 4.0) * 100) / 100;
  const drainageEfficiency = Math.round((0.12 + rng() * 0.84) * 100) / 100;

  const baseParams: SimulationParameters = {
    ...DEFAULT_SIMULATION_PARAMETERS,
    rainIntensityMmH,
    runoffMultiplier,
    drainageEfficiency,
  };

  const xAll = new Float32Array(VARIANTS_PER_GROUP * X_FLOATS);
  const yAll = new Float32Array(VARIANTS_PER_GROUP * Y_FLOATS);
  const metaAll = new Int32Array(VARIANTS_PER_GROUP * 4);

  // Variant 0: Baseline (no engineering)
  const baseScene = cloneScene(groupScene);
  const baseRollout = await rolloutOneSample(baseScene, baseParams, stormProfile, true);
  xAll.set(baseRollout.x, 0);
  yAll.set(baseRollout.y, 0);
  metaAll.set([task.scenarioIdx, task.groupId, 0, stormProfile === "chicago-peak" ? 1 : 0], 0);

  const wetPoints = pickWetPoints(groupScene, baseRollout.peakDepth, 0.08);
  const plans: EngineeringPlanBlueprint[] = [
    buildStrategicVariantPlan(task.scenarioId, groupScene, baseRollout.probe, wetPoints, rng),
    buildFreehandVariantPlan(groupScene, wetPoints, rng),
    buildAblationVariantPlan(groupScene, wetPoints, rng),
  ];

  let maxAbsDeltaDepthM = 0;
  const focusDepthDropsM: number[] = [];

  for (let v = 1; v <= 3; v += 1) {
    const varScene = cloneScene(groupScene);
    const store = createEngineeringStore(varScene);
    applyCustomEngineeringPlan(varScene, store, plans[v - 1]);
    const rollout = await rolloutOneSample(varScene, baseParams, stormProfile, false);
    xAll.set(rollout.x, v * X_FLOATS);
    yAll.set(rollout.y, v * Y_FLOATS);
    metaAll.set([task.scenarioIdx, task.groupId, v, stormProfile === "chicago-peak" ? 1 : 0], v * 4);

    let localMaxDelta = 0;
    for (let i = 0; i < CELLS; i += 1) {
      const diff = Math.abs(rollout.peakDepth[i] - baseRollout.peakDepth[i]);
      if (diff > localMaxDelta) localMaxDelta = diff;
    }
    if (localMaxDelta > maxAbsDeltaDepthM) maxAbsDeltaDepthM = localMaxDelta;
    focusDepthDropsM.push(baseRollout.focusPeakDepth - rollout.focusPeakDepth);
  }

  let nanCount = 0;
  const xSum = new Array<number>(SURROGATE_INPUT_CHANNELS).fill(0);
  const xSqSum = new Array<number>(SURROGATE_INPUT_CHANNELS).fill(0);
  const xMin = new Array<number>(SURROGATE_INPUT_CHANNELS).fill(Infinity);
  const xMax = new Array<number>(SURROGATE_INPUT_CHANNELS).fill(-Infinity);
  const ySum = new Array<number>(SURROGATE_OUTPUT_CHANNELS).fill(0);
  const ySqSum = new Array<number>(SURROGATE_OUTPUT_CHANNELS).fill(0);
  const yMin = new Array<number>(SURROGATE_OUTPUT_CHANNELS).fill(Infinity);
  const yMax = new Array<number>(SURROGATE_OUTPUT_CHANNELS).fill(-Infinity);

  for (let v = 0; v < VARIANTS_PER_GROUP; v += 1) {
    const xBase = v * X_FLOATS;
    for (let ch = 0; ch < SURROGATE_INPUT_CHANNELS; ch += 1) {
      const offset = xBase + ch * CELLS;
      for (let i = 0; i < CELLS; i += 1) {
        const val = xAll[offset + i];
        if (!Number.isFinite(val)) {
          nanCount += 1;
          continue;
        }
        xSum[ch] += val;
        xSqSum[ch] += val * val;
        if (val < xMin[ch]) xMin[ch] = val;
        if (val > xMax[ch]) xMax[ch] = val;
      }
    }
    const yBase = v * Y_FLOATS;
    for (let ch = 0; ch < SURROGATE_OUTPUT_CHANNELS; ch += 1) {
      const offset = yBase + ch * CELLS;
      for (let i = 0; i < CELLS; i += 1) {
        const val = yAll[offset + i];
        if (!Number.isFinite(val)) {
          nanCount += 1;
          continue;
        }
        ySum[ch] += val;
        ySqSum[ch] += val * val;
        if (val < yMin[ch]) yMin[ch] = val;
        if (val > yMax[ch]) yMax[ch] = val;
      }
    }
  }

  return {
    type: "group_done",
    split: task.split,
    slotBase: task.slotBase,
    xBuffer: xAll.buffer,
    yBuffer: yAll.buffer,
    metaBuffer: metaAll.buffer,
    nanCount,
    maxAbsDeltaDepthM,
    focusDepthDropsM,
    xSum,
    xSqSum,
    xMin,
    xMax,
    ySum,
    ySqSum,
    yMin,
    yMax,
  };
}

function buildNpyHeader(descr: "<f4" | "<i4", shape: number[]): Buffer {
  const shapeStr = shape.length === 1 ? `${shape[0]},` : shape.join(", ");
  const dict = `{'descr': '${descr}', 'fortran_order': False, 'shape': (${shapeStr}), }`;
  const totalLen = Math.ceil((10 + dict.length + 1) / 64) * 64;
  const headerLen = totalLen - 10;
  const header = Buffer.alloc(totalLen, 0x20);
  header[0] = 0x93;
  header.write("NUMPY", 1, "ascii");
  header[6] = 0x01;
  header[7] = 0x00;
  header.writeUInt16LE(headerLen, 8);
  header.write(dict, 10, "ascii");
  header[totalLen - 1] = 0x0a;
  return header;
}

function initStatsAccumulator(): GroupStats {
  return {
    nanCount: 0,
    maxAbsDeltaDepthM: 0,
    focusDepthDropsM: [],
    xSum: new Float64Array(SURROGATE_INPUT_CHANNELS),
    xSqSum: new Float64Array(SURROGATE_INPUT_CHANNELS),
    xMin: new Float64Array(SURROGATE_INPUT_CHANNELS).fill(Infinity),
    xMax: new Float64Array(SURROGATE_INPUT_CHANNELS).fill(-Infinity),
    ySum: new Float64Array(SURROGATE_OUTPUT_CHANNELS),
    ySqSum: new Float64Array(SURROGATE_OUTPUT_CHANNELS),
    yMin: new Float64Array(SURROGATE_OUTPUT_CHANNELS).fill(Infinity),
    yMax: new Float64Array(SURROGATE_OUTPUT_CHANNELS).fill(-Infinity),
  };
}

function finalizeChannelStats(
  countPerChannel: number,
  names: readonly string[],
  sum: Float64Array,
  sqSum: Float64Array,
  minArr: Float64Array,
  maxArr: Float64Array,
) {
  return names.map((name, idx) => {
    const mean = sum[idx] / countPerChannel;
    const variance = Math.max(0, sqSum[idx] / countPerChannel - mean * mean);
    return {
      name,
      min: Number(minArr[idx].toFixed(6)),
      max: Number(maxArr[idx].toFixed(6)),
      mean: Number(mean.toFixed(6)),
      std: Number(Math.sqrt(variance).toFixed(6)),
    };
  });
}

async function runWorker(): Promise<void> {
  const { workerIndex } = workerData as { workerIndex: number };
  parentPort?.on("message", async (msg: { type: string; task?: GroupTask }) => {
    if (msg.type === "shutdown") {
      process.exit(0);
    }
    if (msg.type === "task" && msg.task) {
      try {
        const res = await processGroup(msg.task);
        parentPort?.postMessage(res, [res.xBuffer, res.yBuffer, res.metaBuffer]);
      } catch (error) {
        parentPort?.postMessage({
          type: "error",
          workerIndex,
          message: error instanceof Error ? error.stack || error.message : String(error),
        });
      }
    }
  });
  parentPort?.postMessage({ type: "ready", workerIndex });
}

async function main(): Promise<void> {
  const startedAt = performance.now();
  const dataDir = resolve("ml/flood_surrogate/data");
  mkdirSync(dataDir, { recursive: true });

  const splitGroups: Record<SplitName, { groupsPerScenario: number; code: number }> = {
    train: { groupsPerScenario: 240, code: 0 },
    val: { groupsPerScenario: 30, code: 1 },
    test: { groupsPerScenario: 30, code: 2 },
  };

  // Write canonical scenario focus masks: shape (3, 1, 128, 128) <f4
  const focusMaskBuf = new Float32Array(SCENARIO_IDS.length * CELLS);
  for (let sIdx = 0; sIdx < SCENARIO_IDS.length; sIdx += 1) {
    const sc = createScenario(SCENARIO_IDS[sIdx]);
    for (let i = 0; i < CELLS; i += 1) {
      focusMaskBuf[sIdx * CELLS + i] = sc.nursingHomeMask[i] && !sc.buildingMask[i] ? 1.0 : 0.0;
    }
  }
  const focusHeader = buildNpyHeader("<f4", [SCENARIO_IDS.length, 1, SURROGATE_GRID_SIZE, SURROGATE_GRID_SIZE]);
  writeFileSync(
    resolve(dataDir, "scenario_focus_masks.npy"),
    Buffer.concat([focusHeader, Buffer.from(focusMaskBuf.buffer, focusMaskBuf.byteOffset, focusMaskBuf.byteLength)]),
  );

  const tasks: GroupTask[] = [];
  const fileHandles: Record<
    SplitName,
    {
      sampleCount: number;
      xFd: number;
      yFd: number;
      mFd: number;
      xHeaderLen: number;
      yHeaderLen: number;
      mHeaderLen: number;
    }
  > = {} as never;

  const statsMap: Record<SplitName, GroupStats> = {
    train: initStatsAccumulator(),
    val: initStatsAccumulator(),
    test: initStatsAccumulator(),
  };

  let globalGroupId = 0;
  for (const split of ["train", "val", "test"] as const) {
    const cfg = splitGroups[split];
    const totalGroups = cfg.groupsPerScenario * SCENARIO_IDS.length;
    const sampleCount = totalGroups * VARIANTS_PER_GROUP;

    const xHeader = buildNpyHeader("<f4", [sampleCount, SURROGATE_INPUT_CHANNELS, SURROGATE_GRID_SIZE, SURROGATE_GRID_SIZE]);
    const yHeader = buildNpyHeader("<f4", [sampleCount, SURROGATE_OUTPUT_CHANNELS, SURROGATE_GRID_SIZE, SURROGATE_GRID_SIZE]);
    const mHeader = buildNpyHeader("<i4", [sampleCount, 4]);

    const xFd = openSync(resolve(dataDir, `${split}_x.npy`), "w");
    const yFd = openSync(resolve(dataDir, `${split}_y.npy`), "w");
    const mFd = openSync(resolve(dataDir, `${split}_meta.npy`), "w");

    writeSync(xFd, xHeader, 0, xHeader.length, 0);
    writeSync(yFd, yHeader, 0, yHeader.length, 0);
    writeSync(mFd, mHeader, 0, mHeader.length, 0);

    fileHandles[split] = {
      sampleCount,
      xFd,
      yFd,
      mFd,
      xHeaderLen: xHeader.length,
      yHeaderLen: yHeader.length,
      mHeaderLen: mHeader.length,
    };

    let splitSlot = 0;
    for (let sIdx = 0; sIdx < SCENARIO_IDS.length; sIdx += 1) {
      for (let g = 0; g < cfg.groupsPerScenario; g += 1) {
        const seed = 20261127 + cfg.code * 1_000_000 + sIdx * 10_000 + g * 17;
        tasks.push({
          split,
          splitCode: cfg.code,
          slotBase: splitSlot,
          groupId: globalGroupId,
          scenarioIdx: sIdx,
          scenarioId: SCENARIO_IDS[sIdx],
          seed,
        });
        splitSlot += VARIANTS_PER_GROUP;
        globalGroupId += 1;
      }
    }
  }

  const workerCount = Math.min(24, Math.max(4, cpus().length - 4));
  console.log(
    `[FloodSurrogate Dataset] Launching ${workerCount} worker threads for ${tasks.length} storm groups (${tasks.length * VARIANTS_PER_GROUP} SWE rollouts)...`,
  );

  let nextTaskIdx = 0;
  let completedGroups = 0;
  const xBytesPerSample = X_FLOATS * 4;
  const yBytesPerSample = Y_FLOATS * 4;
  const mBytesPerSample = 4 * 4;

  await new Promise<void>((resolveAll, rejectAll) => {
    const workers: Worker[] = [];
    let failed = false;

    const cleanupWorkers = async () => {
      await Promise.allSettled(workers.map((w) => w.terminate()));
    };

    for (let wIdx = 0; wIdx < workerCount; wIdx += 1) {
      const worker = new Worker(new URL(import.meta.url), {
        workerData: { workerIndex: wIdx },
      });
      workers.push(worker);

      const dispatchNext = () => {
        if (failed) return;
        if (nextTaskIdx < tasks.length) {
          const task = tasks[nextTaskIdx];
          nextTaskIdx += 1;
          worker.postMessage({ type: "task", task });
        } else {
          worker.postMessage({ type: "shutdown" });
        }
      };

      worker.on("message", (msg: GroupResultMessage | { type: "ready" } | { type: "error"; message: string }) => {
        if (failed) return;
        if (msg.type === "ready") {
          dispatchNext();
          return;
        }
        if (msg.type === "error") {
          failed = true;
          void cleanupWorkers().finally(() => rejectAll(new Error(msg.message)));
          return;
        }
        if (msg.type === "group_done") {
          const fh = fileHandles[msg.split];
          const xView = Buffer.from(msg.xBuffer);
          const yView = Buffer.from(msg.yBuffer);
          const mView = Buffer.from(msg.metaBuffer);

          writeSync(fh.xFd, xView, 0, xView.byteLength, fh.xHeaderLen + msg.slotBase * xBytesPerSample);
          writeSync(fh.yFd, yView, 0, yView.byteLength, fh.yHeaderLen + msg.slotBase * yBytesPerSample);
          writeSync(fh.mFd, mView, 0, mView.byteLength, fh.mHeaderLen + msg.slotBase * mBytesPerSample);

          const st = statsMap[msg.split];
          st.nanCount += msg.nanCount;
          if (msg.maxAbsDeltaDepthM > st.maxAbsDeltaDepthM) {
            st.maxAbsDeltaDepthM = msg.maxAbsDeltaDepthM;
          }
          for (const drop of msg.focusDepthDropsM) {
            st.focusDepthDropsM.push(drop);
          }
          for (let ch = 0; ch < SURROGATE_INPUT_CHANNELS; ch += 1) {
            st.xSum[ch] += msg.xSum[ch];
            st.xSqSum[ch] += msg.xSqSum[ch];
            if (msg.xMin[ch] < st.xMin[ch]) st.xMin[ch] = msg.xMin[ch];
            if (msg.xMax[ch] > st.xMax[ch]) st.xMax[ch] = msg.xMax[ch];
          }
          for (let ch = 0; ch < SURROGATE_OUTPUT_CHANNELS; ch += 1) {
            st.ySum[ch] += msg.ySum[ch];
            st.ySqSum[ch] += msg.ySqSum[ch];
            if (msg.yMin[ch] < st.yMin[ch]) st.yMin[ch] = msg.yMin[ch];
            if (msg.yMax[ch] > st.yMax[ch]) st.yMax[ch] = msg.yMax[ch];
          }

          completedGroups += 1;
          if (completedGroups % 90 === 0 || completedGroups === tasks.length) {
            const elapsedSec = ((performance.now() - startedAt) / 1000).toFixed(1);
            console.log(
              `  progress: ${completedGroups}/${tasks.length} groups (${completedGroups * VARIANTS_PER_GROUP} samples) | ${elapsedSec}s`,
            );
          }

          if (completedGroups === tasks.length) {
            void cleanupWorkers().finally(() => resolveAll());
          } else {
            dispatchNext();
          }
        }
      });

      worker.on("error", (err) => {
        if (failed) return;
        failed = true;
        void cleanupWorkers().finally(() => rejectAll(err));
      });
    }
  });

  for (const split of ["train", "val", "test"] as const) {
    closeSync(fileHandles[split].xFd);
    closeSync(fileHandles[split].yFd);
    closeSync(fileHandles[split].mFd);
  }

  const totalNanCount = statsMap.train.nanCount + statsMap.val.nanCount + statsMap.test.nanCount;
  const elapsedSec = Math.round(((performance.now() - startedAt) / 1000) * 10) / 10;

  const summarizeSplit = (split: SplitName) => {
    const count = fileHandles[split].sampleCount;
    const st = statsMap[split];
    const meanFocusDrop =
      st.focusDepthDropsM.reduce((a, b) => a + b, 0) / Math.max(1, st.focusDepthDropsM.length);
    const positiveCutRatio =
      st.focusDepthDropsM.filter((d) => d > 0.005).length / Math.max(1, st.focusDepthDropsM.length);
    return {
      samples: count,
      groups: count / VARIANTS_PER_GROUP,
      xShape: [count, SURROGATE_INPUT_CHANNELS, SURROGATE_GRID_SIZE, SURROGATE_GRID_SIZE],
      yShape: [count, SURROGATE_OUTPUT_CHANNELS, SURROGATE_GRID_SIZE, SURROGATE_GRID_SIZE],
      metaShape: [count, 4],
      nanCount: st.nanCount,
      maxAbsCounterfactualDeltaDepthM: Number(st.maxAbsDeltaDepthM.toFixed(4)),
      meanFocusDepthDropM: Number(meanFocusDrop.toFixed(4)),
      effectiveInterventionRatio: Number(positiveCutRatio.toFixed(4)),
      inputChannels: finalizeChannelStats(count * CELLS, SURROGATE_CHANNEL_NAMES, st.xSum, st.xSqSum, st.xMin, st.xMax),
      targetChannels: finalizeChannelStats(count * CELLS, SURROGATE_TARGET_NAMES, st.ySum, st.ySqSum, st.yMin, st.yMax),
    };
  };

  const manifest = {
    version: 1,
    generatedAt: new Date().toISOString(),
    generationElapsedSec: elapsedSec,
    workerCount,
    gridSize: SURROGATE_GRID_SIZE,
    horizonSec: SURROGATE_HORIZON_SEC,
    macroDtSec: SURROGATE_MACRO_DT,
    scenarios: [...SCENARIO_IDS],
    inputChannels: [...SURROGATE_CHANNEL_NAMES],
    targetChannels: [...SURROGATE_TARGET_NAMES],
    metaColumns: ["scenario_idx", "group_id", "variant_idx", "is_chicago"],
    totalSamples: tasks.length * VARIANTS_PER_GROUP,
    nanCount: totalNanCount,
    splits: {
      train: summarizeSplit("train"),
      val: summarizeSplit("val"),
      test: summarizeSplit("test"),
    },
  };

  writeFileSync(resolve(dataDir, "manifest.json"), JSON.stringify(manifest, null, 2));
  console.log(
    `[FloodSurrogate Dataset] Done in ${elapsedSec}s! Total=${manifest.totalSamples} samples, nanCount=${totalNanCount}, dataDir=${dataDir}`,
  );
  if (totalNanCount > 0) {
    process.exitCode = 1;
  }
}

if (isMainThread) {
  void main().catch((err) => {
    console.error("[FloodSurrogate Dataset] Fatal error:", err);
    process.exit(1);
  });
} else {
  void runWorker().catch((err) => {
    console.error("[FloodSurrogate Worker] Fatal error:", err);
    process.exit(1);
  });
}
