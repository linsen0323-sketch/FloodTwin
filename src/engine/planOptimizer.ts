import { detectSpatialRiskHotspots } from "./aiCommander";
import {
  RECOMMENDED_PLANS,
  applyCustomEngineeringPlan,
  createEngineeringStore,
} from "./engineeringTools";
import { EvacuationSolver } from "./evacuationSolver";
import { createScenario } from "./scenarios";
import { stormParametersAt } from "./storm";
import { CpuSweSolver, calculateTelemetry } from "./sweSolver";
import type {
  AiStrategyOption,
  EngineeringPlanBlueprint,
  PlanEvaluation,
  PlanProbe,
  Point2,
  ScenarioId,
  SceneDefinition,
  SimulationParameters,
  StormProfile,
} from "./types";

export interface CandidatePlan {
  id: string;
  title: string;
  subtitle: string;
  plan: EngineeringPlanBlueprint;
}

export interface EvaluatedCandidate {
  candidate: CandidatePlan;
  evaluation: PlanEvaluation;
}

export interface RankedStrategiesResult {
  top: AiStrategyOption[];
  all: AiStrategyOption[];
}

export const DEFAULT_OPTIMIZATION_HORIZON_SEC = 120;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function gridCoordToWorld(col: number, row: number, scene: SceneDefinition): Point2 {
  return {
    x: Math.round((col - (scene.grid.width - 1) / 2) * scene.grid.cellSize),
    z: Math.round((row - (scene.grid.height - 1) / 2) * scene.grid.cellSize),
  };
}

function worldToGridIndex(point: Point2, scene: SceneDefinition): number {
  const { width, height, cellSize } = scene.grid;
  const col = clamp(Math.round(point.x / cellSize + (width - 1) / 2), 0, width - 1);
  const row = clamp(Math.round(point.z / cellSize + (height - 1) / 2), 0, height - 1);
  return row * width + col;
}

/**
 * 统计工程蓝图规模，并按人工/机械施工作业假设估算部署耗时（分钟）
 * 假设：准备与调度基准 3 min + 沙袋墙 10 m/min + 每座移动泵站 2.5 min + 每处避难所 1.5 min
 */
export function blueprintStats(plan: EngineeringPlanBlueprint | null): {
  wallLength: number;
  pumps: number;
  shelters: number;
  deployMinutes: number;
} {
  if (!plan) {
    return { wallLength: 0, pumps: 0, shelters: 0, deployMinutes: 0 };
  }
  let wallLength = 0;
  for (const segment of plan.walls) {
    for (let i = 1; i < segment.length; i += 1) {
      wallLength += Math.hypot(segment[i].x - segment[i - 1].x, segment[i].z - segment[i - 1].z);
    }
  }
  const pumps = plan.pumps.length;
  const shelters = plan.shelters.length;
  const deployMinutes = 3 + wallLength / 10 + 2.5 * pumps + 1.5 * shelters;
  return { wallLength, pumps, shelters, deployMinutes };
}

function captureProbe(scene: SceneDefinition, solver: CpuSweSolver): PlanProbe {
  const { width, height, cellSize } = scene.grid;
  const { water, velX, velY } = solver.state;
  let focusCell = -1;
  let maxFocusDepth = -Infinity;
  let basinCell = -1;
  let maxBasinDepth = -Infinity;

  for (let row = 0; row < height; row += 1) {
    for (let col = 0; col < width; col += 1) {
      const idx = row * width + col;
      if (scene.buildingMask[idx]) continue;
      const h = water[idx];
      if (scene.nursingHomeMask[idx] && h > maxFocusDepth) {
        maxFocusDepth = h;
        focusCell = idx;
      }
      const x = (col - (width - 1) / 2) * cellSize;
      const z = (row - (height - 1) / 2) * cellSize;
      if (Math.abs(x) < 56 && Math.abs(z) < 56 && h > maxBasinDepth) {
        maxBasinDepth = h;
        basinCell = idx;
      }
    }
  }

  const focusPeak = focusCell >= 0
    ? gridCoordToWorld(focusCell % width, Math.floor(focusCell / width), scene)
    : { x: scene.nursingHome.x, z: scene.nursingHome.z };

  const basinPeak = basinCell >= 0
    ? gridCoordToWorld(basinCell % width, Math.floor(basinCell / width), scene)
    : { x: 0, z: 36 };

  const hotspots = detectSpatialRiskHotspots(scene, solver.state);
  const breachHotspot = hotspots.find((h) => h.kind === "breach");
  const breach: Point2 = breachHotspot
    ? { x: breachHotspot.x, z: breachHotspot.z }
    : { x: scene.nursingHome.x, z: scene.nursingHome.minZ - 3 };

  const breachIdx = worldToGridIndex(breach, scene);
  const breachFlow: Point2 = {
    x: velX[breachIdx] ?? 0,
    z: velY[breachIdx] ?? 0,
  };

  return { focusPeak, basinPeak, breach, breachFlow };
}

/**
 * 纯无头单方案全物理仿真评估（虚拟管道 2D 浅水 + 360 人双人群避水疏散）
 */
export async function evaluatePlan(
  scenarioId: ScenarioId,
  plan: EngineeringPlanBlueprint | null,
  base: SimulationParameters,
  profile: StormProfile,
  horizonSec = DEFAULT_OPTIMIZATION_HORIZON_SEC,
  wantProbe = false,
): Promise<PlanEvaluation> {
  const started = performance.now();
  const scene = createScenario(scenarioId);
  const store = createEngineeringStore(scene);
  if (plan) {
    applyCustomEngineeringPlan(scene, store, plan);
  }

  const solver = new CpuSweSolver(scene);
  const evac = new EvacuationSolver(scene, 360, {
    useWorker: false,
    fieldIntervalSec: 2,
    realtimeThrottleMs: 0,
  });

  const cellArea = scene.grid.cellSize * scene.grid.cellSize;
  const focusIndices: number[] = [];
  for (let i = 0; i < scene.nursingHomeMask.length; i += 1) {
    if (scene.nursingHomeMask[i] && !scene.buildingMask[i]) {
      focusIndices.push(i);
    }
  }

  const DT = 0.5;
  const totalSteps = Math.max(1, Math.round(horizonSec / DT));

  let peakTrapped = 0;
  let peakTrappedVulnerable = 0;
  let focusPeakDepth = 0;
  let focusVolumeIntegral = 0;
  let maxDangerCoverage = 0;
  let finalCompletion = 0;
  let bestFocusForProbe = -1;
  let probe: PlanProbe | undefined;

  for (let stepIdx = 0; stepIdx < totalSteps; stepIdx += 1) {
    const p = stormParametersAt(profile, base, solver.state.time);
    await solver.step(DT, p);
    const evacTelemetry = evac.step(DT, solver.state, p);
    const waterTelemetry = calculateTelemetry(scene, solver.state);

    peakTrapped = Math.max(peakTrapped, evacTelemetry.peakTrapped, evacTelemetry.trapped);
    peakTrappedVulnerable = Math.max(
      peakTrappedVulnerable,
      evacTelemetry.peakTrappedElderly,
      evacTelemetry.trappedElderly,
    );
    focusPeakDepth = Math.max(focusPeakDepth, waterTelemetry.nursingHomeDepth);
    maxDangerCoverage = Math.max(maxDangerCoverage, waterTelemetry.dangerCoverage);
    finalCompletion = evacTelemetry.completion;

    let stepFocusDepthSum = 0;
    for (let k = 0; k < focusIndices.length; k += 1) {
      stepFocusDepthSum += solver.state.water[focusIndices[k]];
    }
    focusVolumeIntegral += stepFocusDepthSum * cellArea * DT;

    if (wantProbe && waterTelemetry.nursingHomeDepth > bestFocusForProbe) {
      bestFocusForProbe = waterTelemetry.nursingHomeDepth;
      probe = captureProbe(scene, solver);
    }
  }

  if (wantProbe && !probe) {
    probe = captureProbe(scene, solver);
  }

  evac.dispose();
  solver.dispose();

  const stats = blueprintStats(plan);
  const lifeRisk = peakTrapped + peakTrappedVulnerable;
  const computeMs = performance.now() - started;

  return {
    horizonSec,
    peakTrapped,
    peakTrappedVulnerable,
    lifeRisk,
    focusPeakDepth,
    focusVolumeIntegral,
    maxDangerCoverage,
    finalCompletion,
    deployMinutes: stats.deployMinutes,
    wallLength: stats.wallLength,
    pumps: stats.pumps,
    shelters: stats.shelters,
    computeMs,
    ...(probe ? { probe } : {}),
  };
}

interface PlanTemplate {
  id: string;
  title: string;
  subtitle: string;
  build: (probe: PlanProbe) => EngineeringPlanBlueprint;
}

const PLAN_TEMPLATES: Record<ScenarioId, [PlanTemplate, PlanTemplate, PlanTemplate]> = {
  "old-town-care-home": [
    {
      id: "pareto-zero-casualty",
      title: "方案 A｜U 型截流 + 三泵联排",
      subtitle: "北侧断面零伤亡优先防线",
      build: (probe) => ({
        walls: [
          [{ x: -19, z: -31 }, { x: 19, z: -31 }],
          [{ x: -19, z: -31 }, { x: -19, z: -5 }],
          [{ x: 19, z: -31 }, { x: 19, z: -5 }],
        ],
        pumps: [probe.focusPeak, { x: 0, z: 35 }, { x: -10, z: -15 }],
        shelters: [{ x: 26, z: -13 }],
      }),
    },
    {
      id: "max-drainage-surge",
      title: "方案 B｜主沟导流 + 四泵强排",
      subtitle: "压减全域蓄水与排水沟壅水",
      build: (probe) => ({
        walls: [
          [{ x: -21, z: -31 }, { x: 21, z: -31 }],
          [{ x: -34, z: 35 }, { x: 28, z: 35 }],
        ],
        pumps: [probe.focusPeak, probe.basinPeak, { x: -28, z: 40 }, { x: 24, z: 40 }],
        shelters: [{ x: 27, z: -12 }],
      }),
    },
    {
      id: "agile-rapid-shield",
      title: "方案 C｜北口快封 + 单泵应急",
      subtitle: "最低物资消耗抢险预案",
      build: (probe) => ({
        walls: [[{ x: -17, z: -30 }, { x: 17, z: -30 }]],
        pumps: [probe.focusPeak],
        shelters: [{ x: 24, z: -15 }],
      }),
    },
  ],
  "underpass-metro": [
    {
      id: "pareto-metro-guard",
      title: "方案 A｜双坡道截水 + 地铁强排",
      subtitle: "阻断引道汇水守卫地铁口",
      build: () => ({
        walls: [
          [{ x: -24, z: 1 }, { x: -24, z: 15 }],
          [{ x: 24, z: 1 }, { x: 24, z: 15 }],
          [{ x: 14, z: -7 }, { x: 26, z: -7 }],
        ],
        pumps: [{ x: 0, z: 8 }, { x: 20, z: -1 }, { x: -16, z: 8 }],
        shelters: [{ x: 20, z: -19 }],
      }),
    },
    {
      id: "surge-trench-pump",
      title: "方案 B｜四联泵阵 + 双口围堰",
      subtitle: "深槽极限排空防线",
      build: () => ({
        walls: [
          [{ x: -24, z: -7 }, { x: -12, z: -7 }],
          [{ x: 14, z: -7 }, { x: 26, z: -7 }],
        ],
        pumps: [{ x: -20, z: 8 }, { x: -6, z: 8 }, { x: 8, z: 8 }, { x: 20, z: -1 }],
        shelters: [{ x: -18, z: -20 }],
      }),
    },
    {
      id: "agile-metro-gate",
      title: "方案 C｜地铁口防淹 + 北坡避难",
      subtitle: "通勤人群北坡高台疏散",
      build: () => ({
        walls: [[{ x: 14, z: -6 }, { x: 26, z: -6 }]],
        pumps: [{ x: 20, z: -1 }],
        shelters: [{ x: 14, z: -21 }],
      }),
    },
  ],
  "mountain-campus": [
    {
      id: "pareto-valley-divert",
      title: "方案 A｜梯级消能坝 + 护岸泵阵",
      subtitle: "削减山洪流速保障撤离走廊",
      build: (probe) => ({
        walls: [
          [{ x: -10, z: -19 }, { x: 11, z: -19 }],
          [{ x: -9, z: 17 }, { x: 11, z: 17 }],
        ],
        pumps: [probe.focusPeak, { x: 0, z: 48 }, { x: 1, z: -12 }],
        shelters: [{ x: 20, z: -14 }, { x: -20, z: -14 }],
      }),
    },
    {
      id: "surge-creek-channel",
      title: "方案 B｜沿溪导洪堤 + 南口强排",
      subtitle: "约束山洪不漫溢教学广场",
      build: () => ({
        walls: [
          [{ x: -11, z: -16 }, { x: -11, z: 18 }],
          [{ x: 11, z: -16 }, { x: 11, z: 18 }],
        ],
        pumps: [{ x: 0, z: 8 }, { x: 0, z: 49 }, { x: 2, z: 28 }],
        shelters: [{ x: 20, z: -14 }],
      }),
    },
    {
      id: "agile-campus-refuge",
      title: "方案 C｜双翼避难 + 咽喉截流",
      subtitle: "零涉水高地疏散策略",
      build: () => ({
        walls: [[{ x: -10, z: -20 }, { x: 10, z: -20 }]],
        pumps: [{ x: 0, z: 8 }],
        shelters: [{ x: -21, z: 10 }, { x: 21, z: -12 }],
      }),
    },
  ],
};

function clampCoord(v: number): number {
  return Math.round(clamp(v, -58, 58) * 10) / 10;
}

/**
 * 基于基准仿真探测结果生成 7 套候选工程方案（3 模板 + 推荐防线 + 3 自动生成病灶策略）
 */
export function buildCandidatePlans(scenarioId: ScenarioId, probe: PlanProbe): CandidatePlan[] {
  const templates = PLAN_TEMPLATES[scenarioId];
  const tplA = templates[0].build(probe);
  const tplB = templates[1].build(probe);
  const tplC = templates[2].build(probe);

  // G2：垂直于突破口流速方向的 16 m 截流墙
  const flowMag = Math.hypot(probe.breachFlow.x, probe.breachFlow.z);
  const flowUx = flowMag > 1e-4 ? probe.breachFlow.x / flowMag : 1;
  const flowUz = flowMag > 1e-4 ? probe.breachFlow.z / flowMag : 0;
  const perpX = -flowUz;
  const perpZ = flowUx;
  const g2Wall: Point2[] = [
    { x: clampCoord(probe.breach.x - perpX * 8), z: clampCoord(probe.breach.z - perpZ * 8) },
    { x: clampCoord(probe.breach.x + perpX * 8), z: clampCoord(probe.breach.z + perpZ * 8) },
  ];

  return [
    {
      id: templates[0].id,
      title: templates[0].title,
      subtitle: templates[0].subtitle,
      plan: tplA,
    },
    {
      id: templates[1].id,
      title: templates[1].title,
      subtitle: templates[1].subtitle,
      plan: tplB,
    },
    {
      id: templates[2].id,
      title: templates[2].title,
      subtitle: templates[2].subtitle,
      plan: tplC,
    },
    {
      id: "recommended-defense",
      title: "专家推荐防线",
      subtitle: "标准工程预案对照基线",
      plan: RECOMMENDED_PLANS[scenarioId],
    },
    {
      id: "gen-hotspot-pumps",
      title: "病灶强排（自动生成）",
      subtitle: "重点积水核与突破口三泵直排",
      plan: {
        walls: [],
        pumps: [probe.focusPeak, probe.basinPeak, probe.breach],
        shelters: tplA.shelters,
      },
    },
    {
      id: "gen-throat-intercept",
      title: "咽喉截流（自动生成）",
      subtitle: "垂直来水突破通量 16m 截流墙 + 单泵",
      plan: {
        walls: [g2Wall],
        pumps: [probe.focusPeak],
        shelters: [],
      },
    },
    {
      id: "gen-shelter-only",
      title: "仅避难疏导（自动生成）",
      subtitle: "零阻水施工纯高地避难分流",
      plan: {
        walls: [],
        pumps: [],
        shelters: tplA.shelters,
      },
    },
  ];
}

function dominates(a: PlanEvaluation, b: PlanEvaluation): boolean {
  const noWorse =
    a.lifeRisk <= b.lifeRisk &&
    a.focusPeakDepth <= b.focusPeakDepth &&
    a.deployMinutes <= b.deployMinutes;
  const strictlyBetter =
    a.lifeRisk < b.lifeRisk ||
    a.focusPeakDepth < b.focusPeakDepth ||
    a.deployMinutes < b.deployMinutes;
  return noWorse && strictlyBetter;
}

function isFeasibleImprovement(evaluation: PlanEvaluation, baseline: PlanEvaluation): boolean {
  if (evaluation.lifeRisk > baseline.lifeRisk) return false;
  return (
    evaluation.lifeRisk < baseline.lifeRisk ||
    evaluation.focusPeakDepth < baseline.focusPeakDepth - 0.004 ||
    evaluation.focusVolumeIntegral < baseline.focusVolumeIntegral * 0.98
  );
}

/**
 * 对实测候选集合执行三目标非支配排序（lifeRisk / focusPeakDepth / deployMinutes），选出展示 Top 3
 */
export function rankCandidates(
  baseline: PlanEvaluation,
  evaluated: EvaluatedCandidate[],
): RankedStrategiesResult {
  const n = evaluated.length;
  if (n === 0) return { top: [], all: [] };

  const ranks = new Array<number>(n).fill(-1);
  const allIndices = evaluated.map((_, idx) => idx);
  const feasibleIndices: number[] = [];
  const infeasibleIndices: number[] = [];
  for (const idx of allIndices) {
    if (isFeasibleImprovement(evaluated[idx].evaluation, baseline)) feasibleIndices.push(idx);
    else infeasibleIndices.push(idx);
  }
  const feasibleSet = new Set<number>(feasibleIndices);

  const assignRanks = (indices: number[], startRank: number): number => {
    const unassigned = new Set<number>(indices);
    let currentRank = startRank;
    while (unassigned.size > 0) {
      const front: number[] = [];
      for (const i of unassigned) {
        let dominated = false;
        for (const j of unassigned) {
          if (i === j) continue;
          if (dominates(evaluated[j].evaluation, evaluated[i].evaluation)) {
            dominated = true;
            break;
          }
        }
        if (!dominated) front.push(i);
      }
      for (const i of front) {
        ranks[i] = currentRank;
        unassigned.delete(i);
      }
      currentRank += 1;
    }
    return currentRank;
  };

  if (feasibleIndices.length > 0) {
    const nextRank = assignRanks(feasibleIndices, 0);
    if (infeasibleIndices.length > 0) {
      assignRanks(infeasibleIndices, Math.max(1, nextRank));
    }
  } else {
    assignRanks(allIndices, 0);
  }

  let minF1 = Infinity;
  let maxF1 = -Infinity;
  let minF2 = Infinity;
  let maxF2 = -Infinity;
  let minF3 = Infinity;
  let maxF3 = -Infinity;

  for (const { evaluation } of evaluated) {
    minF1 = Math.min(minF1, evaluation.lifeRisk);
    maxF1 = Math.max(maxF1, evaluation.lifeRisk);
    minF2 = Math.min(minF2, evaluation.focusPeakDepth);
    maxF2 = Math.max(maxF2, evaluation.focusPeakDepth);
    minF3 = Math.min(minF3, evaluation.deployMinutes);
    maxF3 = Math.max(maxF3, evaluation.deployMinutes);
  }

  const distances = evaluated.map(({ evaluation }) => {
    const n1 = maxF1 === minF1 ? 0 : (evaluation.lifeRisk - minF1) / (maxF1 - minF1);
    const n2 = maxF2 === minF2 ? 0 : (evaluation.focusPeakDepth - minF2) / (maxF2 - minF2);
    const n3 = maxF3 === minF3 ? 0 : (evaluation.deployMinutes - minF3) / (maxF3 - minF3);
    return Math.sqrt(0.5 * n1 * n1 + 0.3 * n2 * n2 + 0.2 * n3 * n3);
  });

  const options: AiStrategyOption[] = evaluated.map(({ candidate, evaluation }, idx) => {
    const d = distances[idx];
    const paretoScore = Math.round(100 * (1 - d) * 10) / 10;
    const safetyScore = baseline.lifeRisk <= 0
      ? (evaluation.lifeRisk <= 0 ? 100 : 0)
      : clamp(Math.round(100 * (1 - evaluation.lifeRisk / baseline.lifeRisk)), 0, 100);
    const depthControlScore = baseline.focusPeakDepth < 0.01
      ? 100
      : clamp(Math.round(100 * (1 - evaluation.focusPeakDepth / baseline.focusPeakDepth)), 0, 100);
    const agilityScore = clamp(Math.round(100 * (1 - evaluation.deployMinutes / 30)), 0, 100);

    let expectedTrappedDrop = "基准无受困";
    if (baseline.lifeRisk > 0) {
      const dropPct = Math.round(((baseline.lifeRisk - evaluation.lifeRisk) / baseline.lifeRisk) * 100);
      expectedTrappedDrop = dropPct >= 0 ? `↓ ${dropPct}%` : `↑ ${Math.abs(dropPct)}%`;
    }

    const depthDiff = baseline.focusPeakDepth - evaluation.focusPeakDepth;
    const expectedDepthDrop = depthDiff >= 0
      ? `↓ ${depthDiff.toFixed(2)} m`
      : `↑ ${Math.abs(depthDiff).toFixed(2)} m`;

    const focusVolumeCutPct = baseline.focusVolumeIntegral <= 1e-6
      ? 0
      : Math.round(100 * (1 - evaluation.focusVolumeIntegral / baseline.focusVolumeIntegral));

    const resourceSummary = `墙${Math.round(evaluation.wallLength)}m · ${evaluation.pumps}泵 · ${evaluation.shelters}避难所`;
    const rationale = `仿真 ${Math.round(evaluation.horizonSec)} s：受困风险 ${baseline.lifeRisk}→${evaluation.lifeRisk}，重点区峰值水深 ${baseline.focusPeakDepth.toFixed(2)}→${evaluation.focusPeakDepth.toFixed(2)} m，部署约 ${Math.round(evaluation.deployMinutes)} 分钟。`;
    const defaultBadge = feasibleIndices.length > 0 && !feasibleSet.has(idx)
      ? "未达基准"
      : ranks[idx] === 0
        ? "前沿候选"
        : `Rank ${ranks[idx] + 1}`;

    return {
      id: candidate.id,
      badge: defaultBadge,
      title: candidate.title,
      subtitle: candidate.subtitle,
      paretoScore,
      paretoRank: ranks[idx],
      safetyScore,
      depthControlScore,
      agilityScore,
      deployMinutes: Math.round(evaluation.deployMinutes * 10) / 10,
      focusVolumeCutPct,
      expectedTrappedDrop,
      expectedDepthDrop,
      resourceSummary,
      rationale,
      plan: candidate.plan,
      evaluation,
      baseline,
    };
  });

  // 仅从有效减灾方案（无正收益方案不进入推荐）中挑选 Top 3
  const usedIndices = new Set<number>();

  const pickBest = (pool: number[], compare: (a: number, b: number) => number): number => {
    const sorted = [...pool].sort(compare);
    return sorted[0];
  };

  const preferredPool = feasibleIndices.length > 0 ? feasibleIndices : allIndices;
  const frontIndices = preferredPool.filter((i) => ranks[i] === 0);
  const primaryPool = frontIndices.length > 0 ? frontIndices : preferredPool;

  const idxA = pickBest(primaryPool, (a, b) => distances[a] - distances[b]);
  usedIndices.add(idxA);

  const top: AiStrategyOption[] = [];
  options[idxA].badge = "帕累托最优";
  top.push(options[idxA]);

  const remA = preferredPool.filter((i) => !usedIndices.has(i));
  const hasLowerDepth = remA.some(
    (i) => evaluated[i].evaluation.focusPeakDepth < evaluated[idxA].evaluation.focusPeakDepth - 1e-4,
  );
  if (remA.length >= 2 || hasLowerDepth) {
    const remFrontForB = frontIndices.filter((i) => !usedIndices.has(i));
    const poolB = remFrontForB.length > 0 ? remFrontForB : remA;
    const idxB = pickBest(
      poolB,
      (a, b) =>
        evaluated[a].evaluation.focusPeakDepth - evaluated[b].evaluation.focusPeakDepth ||
        distances[a] - distances[b],
    );
    usedIndices.add(idxB);
    options[idxB].badge = "极限压峰";
    top.push(options[idxB]);
  }

  const remB = preferredPool.filter((i) => !usedIndices.has(i));
  if (remB.length > 0) {
    const idxC = pickBest(
      remB,
      (a, b) =>
        evaluated[a].evaluation.deployMinutes - evaluated[b].evaluation.deployMinutes ||
        distances[a] - distances[b],
    );
    usedIndices.add(idxC);
    options[idxC].badge = evaluated[idxC].evaluation.deployMinutes <= evaluated[idxA].evaluation.deployMinutes
      ? "最快部署"
      : "均衡备选";
    top.push(options[idxC]);
  }

  const sortedAll = [...options].sort(
    (a, b) =>
      a.paretoRank - b.paretoRank ||
      b.paretoScore - a.paretoScore ||
      a.evaluation.lifeRisk - b.evaluation.lifeRisk,
  );

  return { top, all: sortedAll };
}
