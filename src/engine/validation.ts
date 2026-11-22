import { CpuSweSolver, WebGpuSweSolver } from "./sweSolver";
import type { SceneDefinition, SimulationParameters } from "./types";

export interface ValidationCase {
  id: string;
  title: string;
  metricLabel: string;
  value: number;
  threshold: number;
  passed: boolean;
  detail: string;
  elapsedMs: number;
}

export const VALIDATION_PARAMETERS: SimulationParameters = {
  rainIntensityMmH: 0,
  runoffMultiplier: 1,
  drainageEfficiency: 0,
  evaporationMmH: 0,
  infiltrationMmH: 0,
  gravity: 9.81,
  fluxDamping: 1,
  manningN: 0,
  cflFactor: 0.32,
};

export function createSyntheticScene(
  width: number,
  height: number,
  cellSize: number,
  terrain: Float32Array,
  initialWater: Float32Array,
): SceneDefinition {
  const count = width * height;
  return {
    id: "old-town-care-home",
    name: "数值验证合成域",
    description: "标准物理基准验证算例",
    grid: {
      width,
      height,
      cellSize,
      worldSize: width * cellSize,
    },
    terrain,
    initialWater,
    buildingMask: new Uint8Array(count),
    buildingHeights: new Float32Array(count),
    roadMask: new Uint8Array(count),
    waterMask: new Uint8Array(count),
    catchmentMask: new Uint8Array(count),
    inflowWeights: new Float32Array(count),
    nursingHomeMask: new Uint8Array(count),
    drainRates: new Float32Array(count),
    buildings: [],
    drains: [],
    shelters: [],
    nursingHome: { name: "验证区域", x: 0, z: 0, minX: 0, maxX: 0, minZ: 0, maxZ: 0 },
    labels: [],
    spawnZones: [],
  };
}

/**
 * Stoker (1957) 湿床一维溃坝解析解（xRel 为相对溃坝断面坐标，t > 0）
 */
export function stokerSolution(
  xRel: number,
  t: number,
  hL: number,
  hR: number,
  g: number,
): number {
  if (t <= 0) return xRel <= 0 ? hL : hR;
  const cL = Math.sqrt(g * hL);
  let lo = hR;
  let hi = hL;
  for (let iter = 0; iter < 80; iter += 1) {
    const mid = 0.5 * (lo + hi);
    const f =
      2 * (cL - Math.sqrt(g * mid)) -
      (mid - hR) * Math.sqrt((0.5 * g * (mid + hR)) / (mid * hR));
    if (f > 0) lo = mid;
    else hi = mid;
  }
  const hm = 0.5 * (lo + hi);
  const cm = Math.sqrt(g * hm);
  const um = 2 * (cL - cm);
  const shockSpeed = (hm * um) / (hm - hR);

  if (xRel <= -cL * t) return hL;
  if (xRel <= (um - cm) * t) {
    const c = (2 * cL - xRel / t) / 3;
    return (c * c) / g;
  }
  if (xRel <= shockSpeed * t) return hm;
  return hR;
}

function buildLakeAtRestScene(): SceneDefinition {
  const width = 64;
  const height = 64;
  const cellSize = 1;
  const count = width * height;
  const terrain = new Float32Array(count);
  const water = new Float32Array(count);
  for (let row = 0; row < height; row += 1) {
    for (let col = 0; col < width; col += 1) {
      const idx = row * width + col;
      const x = (col - (width - 1) / 2) * cellSize;
      const z = (row - (height - 1) / 2) * cellSize;
      const b = 0.3 + 0.3 * Math.sin(x / 7) * Math.cos(z / 9);
      terrain[idx] = b;
      water[idx] = Math.max(0, 1 - b);
    }
  }
  return createSyntheticScene(width, height, cellSize, terrain, water);
}

function buildMassConservationScene(): SceneDefinition {
  const width = 64;
  const height = 64;
  const cellSize = 1;
  const count = width * height;
  const terrain = new Float32Array(count);
  const water = new Float32Array(count);
  for (let row = 0; row < height; row += 1) {
    for (let col = 0; col < width; col += 1) {
      const idx = row * width + col;
      const x = (col - (width - 1) / 2) * cellSize;
      const z = (row - (height - 1) / 2) * cellSize;
      terrain[idx] = 0.01 * x;
      water[idx] = 0.05 + 0.5 * Math.exp(-(x * x + z * z) / 72);
    }
  }
  return createSyntheticScene(width, height, cellSize, terrain, water);
}

function buildDamBreakScene(): SceneDefinition {
  const width = 256;
  const height = 4;
  const cellSize = 0.25;
  const count = width * height;
  const terrain = new Float32Array(count);
  const water = new Float32Array(count);
  for (let row = 0; row < height; row += 1) {
    for (let col = 0; col < width; col += 1) {
      const idx = row * width + col;
      const xDomain = (col + 0.5) * cellSize;
      water[idx] = xDomain < 32 ? 1.0 : 0.1;
    }
  }
  return createSyntheticScene(width, height, cellSize, terrain, water);
}

async function runLakeAtRestValidation(): Promise<ValidationCase> {
  const started = performance.now();
  const scene = buildLakeAtRestScene();
  const solver = new CpuSweSolver(scene);
  for (let step = 0; step < 600; step += 1) {
    await solver.step(0.1, VALIDATION_PARAMETERS);
  }
  let maxEtaError = 0;
  let maxSpeed = 0;
  for (let i = 0; i < solver.state.water.length; i += 1) {
    const h = solver.state.water[i];
    if (h > 1e-6) {
      const eta = scene.terrain[i] + h;
      maxEtaError = Math.max(maxEtaError, Math.abs(eta - 1));
    }
    maxSpeed = Math.max(maxSpeed, Math.hypot(solver.state.velX[i], solver.state.velY[i]));
  }
  solver.dispose();
  const threshold = 1e-4;
  return {
    id: "lake-at-rest",
    title: "静水守恒（变地形 C-property）",
    metricLabel: "max|η−1|",
    value: maxEtaError,
    threshold,
    passed: maxEtaError <= threshold,
    detail: `60 s 后 max|η−1|=${maxEtaError.toExponential(2)} m，max|v|=${maxSpeed.toExponential(2)} m/s`,
    elapsedMs: performance.now() - started,
  };
}

async function runMassConservationValidation(): Promise<ValidationCase> {
  const started = performance.now();
  const scene = buildMassConservationScene();
  const cellArea = scene.grid.cellSize * scene.grid.cellSize;
  let initialVolume = 0;
  for (let i = 0; i < scene.initialWater.length; i += 1) {
    initialVolume += scene.initialWater[i] * cellArea;
  }
  const solver = new CpuSweSolver(scene);
  for (let step = 0; step < 600; step += 1) {
    await solver.step(0.1, VALIDATION_PARAMETERS);
  }
  let finalVolume = 0;
  for (let i = 0; i < solver.state.water.length; i += 1) {
    finalVolume += solver.state.water[i] * cellArea;
  }
  solver.dispose();
  const relError = Math.abs(finalVolume - initialVolume) / Math.max(1e-12, initialVolume);
  const threshold = 1e-4;
  return {
    id: "mass-conservation",
    title: "质量守恒（斜坡封闭域）",
    metricLabel: "|V−V₀|/V₀",
    value: relError,
    threshold,
    passed: relError <= threshold,
    detail: `V₀=${initialVolume.toFixed(4)} m³ → V₆₀=${finalVolume.toFixed(4)} m³，相对误差 ${relError.toExponential(2)}`,
    elapsedMs: performance.now() - started,
  };
}

async function runDamBreakValidation(): Promise<ValidationCase> {
  const started = performance.now();
  const scene = buildDamBreakScene();
  const solver = new CpuSweSolver(scene);
  const tEnd = 4;
  for (let step = 0; step < 40; step += 1) {
    await solver.step(0.1, VALIDATION_PARAMETERS);
  }
  const width = scene.grid.width;
  const cellSize = scene.grid.cellSize;
  const rowOffset = 1 * width;
  let l1Diff = 0;
  let l1Exact = 0;
  for (let col = 0; col < width; col += 1) {
    const xRel = (col + 0.5) * cellSize - 32;
    const exact = stokerSolution(xRel, tEnd, 1.0, 0.1, VALIDATION_PARAMETERS.gravity);
    const simulated = solver.state.water[rowOffset + col];
    l1Diff += Math.abs(simulated - exact);
    l1Exact += exact;
  }
  solver.dispose();
  const relL1 = l1Diff / Math.max(1e-12, l1Exact);
  const threshold = 0.15;
  return {
    id: "dam-break-stoker",
    title: "1D 湿床溃坝（Stoker 解析解）",
    metricLabel: "L1 相对误差",
    value: relL1,
    threshold,
    passed: relL1 <= threshold,
    detail: `t=4 s 第 1 行 L1 相对误差 ${(relL1 * 100).toFixed(2)}%（hL=1.0m, hR=0.1m）`,
    elapsedMs: performance.now() - started,
  };
}

/**
 * 运行全套 CPU 数值验证算例（静水守恒 / 质量守恒 / Stoker 湿床溃坝）
 */
export async function runAllValidations(): Promise<ValidationCase[]> {
  const cases: ValidationCase[] = [];
  cases.push(await runLakeAtRestValidation());
  cases.push(await runMassConservationValidation());
  cases.push(await runDamBreakValidation());
  return cases;
}

/**
 * 浏览器端 CPU vs WebGPU 同算例数值一致性检验
 */
export async function runGpuConsistency(): Promise<ValidationCase | null> {
  if (typeof navigator === "undefined" || !navigator.gpu) return null;
  const started = performance.now();
  const scene = buildMassConservationScene();
  const cpu = new CpuSweSolver(scene);
  let gpu: WebGpuSweSolver | null = null;
  try {
    gpu = await WebGpuSweSolver.create(scene);
    for (let step = 0; step < 20; step += 1) {
      await cpu.step(0.1, VALIDATION_PARAMETERS);
      await gpu.step(0.1, VALIDATION_PARAMETERS);
    }
    let maxDiff = 0;
    for (let i = 0; i < cpu.state.water.length; i += 1) {
      maxDiff = Math.max(maxDiff, Math.abs(cpu.state.water[i] - gpu.state.water[i]));
    }
    const threshold = 1e-4;
    return {
      id: "gpu-cpu-consistency",
      title: "CPU vs WebGPU 数值一致性",
      metricLabel: "max|Δh|",
      value: maxDiff,
      threshold,
      passed: maxDiff <= threshold,
      detail: `2 s 推进后 max|h_CPU − h_GPU|=${maxDiff.toExponential(2)} m`,
      elapsedMs: performance.now() - started,
    };
  } catch (error) {
    return {
      id: "gpu-cpu-consistency",
      title: "CPU vs WebGPU 数值一致性",
      metricLabel: "max|Δh|",
      value: Number.NaN,
      threshold: 1e-4,
      passed: false,
      detail: error instanceof Error ? error.message : "WebGPU 初始化失败",
      elapsedMs: performance.now() - started,
    };
  } finally {
    cpu.dispose();
    gpu?.dispose();
  }
}
