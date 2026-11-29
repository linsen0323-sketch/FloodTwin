import { applyCustomEngineeringPlan, createEngineeringStore } from "./engineeringTools";
import { blueprintStats, type CandidatePlan } from "./planOptimizer";
import { createScenario } from "./scenarios";
import {
  SURROGATE_GRID_SIZE,
  SURROGATE_INPUT_CHANNELS,
  buildSurrogateInputTensor,
} from "./surrogateFeatures";
import type {
  EngineeringPlanBlueprint,
  PlanProbe,
  Point2,
  ScenarioId,
  SceneDefinition,
  SimulationParameters,
  StormProfile,
} from "./types";

type OrtWasmModule = typeof import("onnxruntime-web/wasm");
type OrtSession = Awaited<ReturnType<OrtWasmModule["InferenceSession"]["create"]>>;

export interface SurrogateFieldPrediction {
  peakDepth: Float32Array;
  peakFlux: Float32Array;
  maxDepthM: number;
  focusPeakDepthM: number;
  focusMeanDepthM: number;
  warningCoverage: number;
  dangerCoverage: number;
  elapsedMs: number;
}

export interface SurrogateInterventionPreview {
  baselineFocusPeakM: number;
  engineeredFocusPeakM: number;
  focusDepthDropCm: number;
  baselineFocusMeanM: number;
  engineeredFocusMeanM: number;
  focusVolumeCutPct: number;
  dangerCutPct: number;
  elapsedMs: number;
}

export interface SurrogateScreeningResult {
  topCandidates: CandidatePlan[];
  screenedCount: number;
  elapsedMs: number;
}

export interface SurrogatePrecisionBenchmark {
  modelName: string;
  paramCount: number;
  fp32SizeMb: number;
  int8SizeMb: number;
  compressionRatio: number;
  fp32Ms: number;
  int8Ms: number;
  wasmSpeedup: number;
  vsNumericSweSpeedup: number;
  sceneMaeCm: number;
  sceneMaxDiffCm: number;
  testFp32MaeCm: number;
  testInt8MaeCm: number;
  testFp32Iou15: number;
  testInt8Iou15: number;
}

interface SurrogateMetaJson {
  modelName?: string;
  paramCount?: number;
  compressionRatio?: number;
  fp32?: { depth_mae_cm?: number; iou_15cm?: number; size_mb?: number };
  int8?: { depth_mae_cm?: number; iou_15cm?: number; size_mb?: number };
}

const CELLS = SURROGATE_GRID_SIZE * SURROGATE_GRID_SIZE;
const NUMERIC_BASELINE_MS = 3297.4;

let ortPromise: Promise<OrtWasmModule> | null = null;
let int8SessionPromise: Promise<OrtSession> | null = null;
let fp32SessionPromise: Promise<OrtSession> | null = null;
let metaPromise: Promise<SurrogateMetaJson> | null = null;
const baselineCache = new Map<string, SurrogateFieldPrediction>();

function baseUrl(): string {
  return import.meta.env.BASE_URL ?? "/";
}

function yieldFrame(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

function clampCoord(v: number): number {
  return Math.round(Math.max(-58, Math.min(58, v)) * 10) / 10;
}

async function getOrt(): Promise<OrtWasmModule> {
  if (!ortPromise) {
    ortPromise = import("onnxruntime-web/wasm").then((mod) => {
      mod.env.wasm.wasmPaths = `${baseUrl()}ort/`;
      mod.env.wasm.numThreads = 1;
      mod.env.wasm.proxy = false;
      return mod;
    });
  }
  return ortPromise;
}

async function createSession(modelPath: string): Promise<OrtSession> {
  const ort = await getOrt();
  const resp = await fetch(modelPath);
  if (!resp.ok) {
    throw new Error(`Failed to fetch ONNX model (${resp.status}): ${modelPath}`);
  }
  const buffer = await resp.arrayBuffer();
  return ort.InferenceSession.create(new Uint8Array(buffer), {
    executionProviders: ["wasm"],
    graphOptimizationLevel: "all",
  });
}

async function getSession(precision: "int8" | "fp32"): Promise<OrtSession> {
  if (precision === "fp32") {
    if (!fp32SessionPromise) {
      fp32SessionPromise = createSession(`${baseUrl()}models/flood_surrogate_fp32.onnx`).catch((err) => {
        fp32SessionPromise = null;
        throw err;
      });
    }
    return fp32SessionPromise;
  }
  if (!int8SessionPromise) {
    int8SessionPromise = createSession(`${baseUrl()}models/flood_surrogate_int8.onnx`).catch((err) => {
      int8SessionPromise = null;
      throw err;
    });
  }
  return int8SessionPromise;
}

async function loadMetaJson(): Promise<SurrogateMetaJson> {
  if (!metaPromise) {
    metaPromise = fetch(`${baseUrl()}models/flood_surrogate_meta.json`)
      .then((r) => (r.ok ? (r.json() as Promise<SurrogateMetaJson>) : {}))
      .catch(() => ({}));
  }
  return metaPromise;
}

function summarizeOutput(
  scene: SceneDefinition,
  outputData: Float32Array,
  elapsedMs: number,
): SurrogateFieldPrediction {
  const peakDepth = outputData.slice(0, CELLS);
  const peakFlux = outputData.slice(CELLS, CELLS * 2);

  let maxDepthM = 0;
  let focusPeakDepthM = 0;
  let focusDepthSum = 0;
  let focusCells = 0;
  let openCells = 0;
  let warningCells = 0;
  let dangerCells = 0;

  for (let i = 0; i < CELLS; i += 1) {
    if (scene.buildingMask[i]) {
      peakDepth[i] = 0;
      peakFlux[i] = 0;
      continue;
    }
    const h = Math.max(0, peakDepth[i]);
    peakDepth[i] = h;
    peakFlux[i] = Math.max(0, peakFlux[i]);
    openCells += 1;
    if (h > maxDepthM) maxDepthM = h;
    if (h >= 0.15) warningCells += 1;
    if (h >= 0.4) dangerCells += 1;
    if (scene.nursingHomeMask[i]) {
      focusCells += 1;
      focusDepthSum += h;
      if (h > focusPeakDepthM) focusPeakDepthM = h;
    }
  }

  return {
    peakDepth,
    peakFlux,
    maxDepthM,
    focusPeakDepthM,
    focusMeanDepthM: focusCells > 0 ? focusDepthSum / focusCells : 0,
    warningCoverage: openCells > 0 ? warningCells / openCells : 0,
    dangerCoverage: openCells > 0 ? dangerCells / openCells : 0,
    elapsedMs,
  };
}

export async function predictSurrogateScene(
  scene: SceneDefinition,
  baseParams: SimulationParameters,
  stormProfile: StormProfile,
  precision: "int8" | "fp32" = "int8",
): Promise<SurrogateFieldPrediction> {
  const [ort, session] = await Promise.all([getOrt(), getSession(precision)]);
  const inputData = buildSurrogateInputTensor(scene, baseParams, stormProfile);
  const inputTensor = new ort.Tensor("float32", inputData, [
    1,
    SURROGATE_INPUT_CHANNELS,
    SURROGATE_GRID_SIZE,
    SURROGATE_GRID_SIZE,
  ]);
  const t0 = performance.now();
  const outputs = await session.run({ [session.inputNames[0]]: inputTensor });
  const elapsedMs = performance.now() - t0;
  const outputTensor = outputs[session.outputNames[0]];
  const outputData = outputTensor.data as Float32Array;
  return summarizeOutput(scene, outputData, elapsedMs);
}

function baselineCacheKey(
  scenarioId: ScenarioId,
  baseParams: SimulationParameters,
  stormProfile: StormProfile,
): string {
  return `${scenarioId}|${stormProfile}|${baseParams.rainIntensityMmH.toFixed(1)}|${baseParams.runoffMultiplier.toFixed(2)}|${baseParams.drainageEfficiency.toFixed(2)}`;
}

async function getBaselineSurrogate(
  scenarioId: ScenarioId,
  baseParams: SimulationParameters,
  stormProfile: StormProfile,
): Promise<SurrogateFieldPrediction> {
  const key = baselineCacheKey(scenarioId, baseParams, stormProfile);
  const cached = baselineCache.get(key);
  if (cached) return cached;
  const baseScene = createScenario(scenarioId);
  const pred = await predictSurrogateScene(baseScene, baseParams, stormProfile, "int8");
  if (baselineCache.size > 24) {
    baselineCache.clear();
  }
  baselineCache.set(key, pred);
  return pred;
}

export async function predictInterventionDelta(
  scenarioId: ScenarioId,
  engineeringBlueprint: EngineeringPlanBlueprint,
  baseParams: SimulationParameters,
  stormProfile: StormProfile,
): Promise<SurrogateInterventionPreview> {
  const baseline = await getBaselineSurrogate(scenarioId, baseParams, stormProfile);
  const scene = createScenario(scenarioId);
  const store = createEngineeringStore(scene);
  applyCustomEngineeringPlan(scene, store, engineeringBlueprint);
  const engineered = await predictSurrogateScene(scene, baseParams, stormProfile, "int8");

  const focusDepthDropCm = (baseline.focusPeakDepthM - engineered.focusPeakDepthM) * 100;
  const focusVolumeCutPct =
    baseline.focusMeanDepthM > 1e-4
      ? ((baseline.focusMeanDepthM - engineered.focusMeanDepthM) / baseline.focusMeanDepthM) * 100
      : 0;
  const dangerCutPct =
    baseline.dangerCoverage > 1e-4
      ? ((baseline.dangerCoverage - engineered.dangerCoverage) / baseline.dangerCoverage) * 100
      : 0;

  return {
    baselineFocusPeakM: baseline.focusPeakDepthM,
    engineeredFocusPeakM: engineered.focusPeakDepthM,
    focusDepthDropCm,
    baselineFocusMeanM: baseline.focusMeanDepthM,
    engineeredFocusMeanM: engineered.focusMeanDepthM,
    focusVolumeCutPct,
    dangerCutPct,
    elapsedMs: engineered.elapsedMs,
  };
}

function makePerpWall(center: Point2, ux: number, uz: number, halfSpan: number): Point2[] {
  const perpX = -uz;
  const perpZ = ux;
  return [
    { x: clampCoord(center.x - perpX * halfSpan), z: clampCoord(center.z - perpZ * halfSpan) },
    { x: clampCoord(center.x + perpX * halfSpan), z: clampCoord(center.z + perpZ * halfSpan) },
  ];
}

function generateParametricPlans(
  scene: SceneDefinition,
  probe: PlanProbe,
  count: number,
): EngineeringPlanBlueprint[] {
  const focus = scene.nursingHome;
  const flowMag = Math.hypot(probe.breachFlow.x, probe.breachFlow.z);
  const ux = flowMag > 1e-4 ? probe.breachFlow.x / flowMag : 0;
  const uz = flowMag > 1e-4 ? probe.breachFlow.z / flowMag : 1;

  const plans: EngineeringPlanBlueprint[] = [];
  const offsets = [-8, -4, 0, 4, 8, 12];
  const halfSpans = [8, 14];

  // 1. 12 breach intercept sweeps + flanking pump configurations
  for (let i = 0; i < offsets.length && plans.length < 12; i += 1) {
    const off = offsets[i];
    for (let sIdx = 0; sIdx < halfSpans.length && plans.length < 12; sIdx += 1) {
      const halfSpan = halfSpans[sIdx];
      const anchor = { x: clampCoord(probe.breach.x + ux * off), z: clampCoord(probe.breach.z + uz * off) };
      const mainWall = makePerpWall(anchor, ux, uz, halfSpan);
      const pumps: Point2[] = [
        probe.focusPeak,
        ...(sIdx === 1 || i % 2 === 0 ? [probe.basinPeak] : []),
        ...(sIdx === 1 && i % 2 === 1 ? [{ x: clampCoord(anchor.x - ux * 3), z: clampCoord(anchor.z - uz * 3) }] : []),
      ];
      plans.push({ walls: [mainWall], pumps, shelters: [] });
    }
  }

  // 2. U / L perimeter cofferdams around vulnerable focus zone
  const margins = [1, 3, 6];
  for (const m of margins) {
    const minX = clampCoord(focus.minX - m);
    const maxX = clampCoord(focus.maxX + m);
    const minZ = clampCoord(focus.minZ - m);
    const maxZ = clampCoord(focus.maxZ + m);
    plans.push({
      walls: [
        [{ x: minX, z: minZ }, { x: maxX, z: minZ }],
        [{ x: minX, z: minZ }, { x: minX, z: maxZ }],
        [{ x: maxX, z: minZ }, { x: maxX, z: maxZ }],
      ],
      pumps: [probe.focusPeak, probe.basinPeak, { x: clampCoord(focus.x), z: clampCoord(focus.z) }],
      shelters: [],
    });
    plans.push({
      walls: [
        [{ x: minX, z: minZ }, { x: maxX, z: minZ }],
        [{ x: minX, z: maxZ }, { x: maxX, z: maxZ }],
      ],
      pumps: [probe.focusPeak, probe.breach],
      shelters: [],
    });
  }

  // 3. Multi-pump drainage & dual-barrier diversion combos
  const dualAngles = [0, 0.35, -0.35, 0.7, -0.7, 1.1];
  for (const ang of dualAngles) {
    if (plans.length >= count) break;
    const rx = ux * Math.cos(ang) - uz * Math.sin(ang);
    const rz = ux * Math.sin(ang) + uz * Math.cos(ang);
    const w1 = makePerpWall(probe.breach, rx, rz, 12);
    const w2 = makePerpWall(
      { x: clampCoord((focus.x + probe.basinPeak.x) * 0.5), z: clampCoord((focus.z + probe.basinPeak.z) * 0.5) },
      -rz,
      rx,
      11,
    );
    plans.push({
      walls: [w1, w2],
      pumps: [probe.focusPeak, probe.basinPeak, probe.breach, { x: clampCoord(focus.x), z: clampCoord(focus.maxZ + 2) }],
      shelters: [],
    });
  }

  return plans.slice(0, count);
}

export async function screenParametricCandidatesWithInt8(
  scenarioId: ScenarioId,
  probe: PlanProbe,
  baseParams: SimulationParameters,
  stormProfile: StormProfile,
  count = 24,
): Promise<SurrogateScreeningResult> {
  try {
    const started = performance.now();
    const baseline = await getBaselineSurrogate(scenarioId, baseParams, stormProfile);
    const templateScene = createScenario(scenarioId);
    const blueprints = generateParametricPlans(templateScene, probe, count);
    const store = createEngineeringStore(templateScene);

    const scored: Array<{
      plan: EngineeringPlanBlueprint;
      score: number;
      wallLength: number;
      pumps: number;
      focusPeakDropCm: number;
      focusCutPct: number;
    }> = [];

    for (let i = 0; i < blueprints.length; i += 1) {
      const plan = blueprints[i];
      applyCustomEngineeringPlan(templateScene, store, plan);
      const pred = await predictSurrogateScene(templateScene, baseParams, stormProfile, "int8");
      const stats = blueprintStats(plan);
      const focusPeakDrop = baseline.focusPeakDepthM - pred.focusPeakDepthM;
      const focusMeanDrop = baseline.focusMeanDepthM - pred.focusMeanDepthM;
      const dangerDrop = baseline.dangerCoverage - pred.dangerCoverage;
      const score = focusPeakDrop * 120 + focusMeanDrop * 180 + dangerDrop * 60 - stats.deployMinutes * 0.45;
      const focusCutPct =
        baseline.focusMeanDepthM > 1e-4 ? (focusMeanDrop / baseline.focusMeanDepthM) * 100 : 0;

      scored.push({
        plan,
        score,
        wallLength: stats.wallLength,
        pumps: stats.pumps,
        focusPeakDropCm: focusPeakDrop * 100,
        focusCutPct,
      });

      if ((i + 1) % 4 === 0) {
        await yieldFrame();
      }
    }

    scored.sort((a, b) => b.score - a.score);
    const picked: typeof scored = [];
    for (const item of scored) {
      if (item.score <= 0) continue;
      const duplicate = picked.some(
        (existing) =>
          Math.abs(existing.wallLength - item.wallLength) < 4 && existing.pumps === item.pumps,
      );
      if (!duplicate) picked.push(item);
      if (picked.length >= 2) break;
    }

    const topCandidates: CandidatePlan[] = picked.map((item, idx) => ({
      id: idx === 0 ? "nn-int8-alpha" : "nn-int8-beta",
      title: idx === 0 ? "AI 神经寻优 α｜INT8 粗筛防线" : "AI 神经寻优 β｜INT8 协同排涝",
      subtitle:
        idx === 0
          ? `INT8 代理预估重点削峰 ${item.focusPeakDropCm.toFixed(1)}cm · 蓄水↓${Math.max(0, item.focusCutPct).toFixed(0)}%`
          : `INT8 次优多点联动 · ${item.pumps} 泵 ${item.wallLength.toFixed(0)}m 墙`,
      plan: item.plan,
    }));

    return {
      topCandidates,
      screenedCount: blueprints.length,
      elapsedMs: performance.now() - started,
    };
  } catch {
    return {
      topCandidates: [],
      screenedCount: 0,
      elapsedMs: 0,
    };
  }
}

export async function runSurrogatePrecisionBenchmark(
  scene: SceneDefinition,
  baseParams: SimulationParameters,
  stormProfile: StormProfile,
): Promise<SurrogatePrecisionBenchmark> {
  const [ort, fp32Sess, int8Sess, meta] = await Promise.all([
    getOrt(),
    getSession("fp32"),
    getSession("int8"),
    loadMetaJson(),
  ]);

  const inputData = buildSurrogateInputTensor(scene, baseParams, stormProfile);
  const inputTensor = new ort.Tensor("float32", inputData, [
    1,
    SURROGATE_INPUT_CHANNELS,
    SURROGATE_GRID_SIZE,
    SURROGATE_GRID_SIZE,
  ]);
  const fp32Feed = { [fp32Sess.inputNames[0]]: inputTensor };
  const int8Feed = { [int8Sess.inputNames[0]]: inputTensor };

  for (let i = 0; i < 2; i += 1) {
    await fp32Sess.run(fp32Feed);
    await int8Sess.run(int8Feed);
  }
  await yieldFrame();

  const runs = 10;
  let fp32Out: Float32Array = new Float32Array(CELLS * 2);
  const fp32Start = performance.now();
  for (let i = 0; i < runs; i += 1) {
    const res = await fp32Sess.run(fp32Feed);
    if (i === runs - 1) fp32Out = (res[fp32Sess.outputNames[0]].data as Float32Array).slice();
  }
  const fp32Ms = (performance.now() - fp32Start) / runs;
  await yieldFrame();

  let int8Out: Float32Array = new Float32Array(CELLS * 2);
  const int8Start = performance.now();
  for (let i = 0; i < runs; i += 1) {
    const res = await int8Sess.run(int8Feed);
    if (i === runs - 1) int8Out = (res[int8Sess.outputNames[0]].data as Float32Array).slice();
  }
  const int8Ms = (performance.now() - int8Start) / runs;

  let openCount = 0;
  let absErrSum = 0;
  let maxErr = 0;
  for (let i = 0; i < CELLS; i += 1) {
    if (scene.buildingMask[i]) continue;
    openCount += 1;
    const diff = Math.abs(int8Out[i] - fp32Out[i]);
    absErrSum += diff;
    if (diff > maxErr) maxErr = diff;
  }

  return {
    modelName: meta.modelName ?? "FloodResUNet-Tiny",
    paramCount: meta.paramCount ?? 2335618,
    fp32SizeMb: meta.fp32?.size_mb ?? 8.914,
    int8SizeMb: meta.int8?.size_mb ?? 2.285,
    compressionRatio: meta.compressionRatio ?? 3.9,
    fp32Ms,
    int8Ms,
    wasmSpeedup: fp32Ms / Math.max(0.01, int8Ms),
    vsNumericSweSpeedup: NUMERIC_BASELINE_MS / Math.max(0.01, int8Ms),
    sceneMaeCm: (absErrSum / Math.max(1, openCount)) * 100,
    sceneMaxDiffCm: maxErr * 100,
    testFp32MaeCm: meta.fp32?.depth_mae_cm ?? 0.3329,
    testInt8MaeCm: meta.int8?.depth_mae_cm ?? 1.1766,
    testFp32Iou15: meta.fp32?.iou_15cm ?? 0.9849,
    testInt8Iou15: meta.int8?.iou_15cm ?? 0.964,
  };
}
