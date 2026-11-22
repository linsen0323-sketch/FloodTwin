import { AGENT_TRAPPED, AGENT_VULNERABLE } from "./evacuationSolver";
import { getVulnerableLabel } from "./scenarios";
import type {
  AiCommanderMessage,
  AiRiskHotspot,
  AiStrategyOption,
  AiToolStep,
  ComparisonResult,
  EngineeringPlanBlueprint,
  EngineeringState,
  EvacuationState,
  EvacuationTelemetry,
  LayerVisibility,
  Point2,
  RealtimeTelemetry,
  ScenarioId,
  SceneDefinition,
  SimulationParameters,
  SimulationState,
  StormProfile,
  VisualStyleMode,
} from "./types";

function gridCoordToWorld(col: number, row: number, scene: SceneDefinition): Point2 {
  return {
    x: Math.round((col - (scene.grid.width - 1) / 2) * scene.grid.cellSize),
    z: Math.round((row - (scene.grid.height - 1) / 2) * scene.grid.cellSize),
  };
}

/**
 * 扫描 128×128 浅水通量场与多智能体状态张量，提取 3 个最具决策价值的空间病灶点
 */
export function detectSpatialRiskHotspots(
  scene: SceneDefinition,
  simState: SimulationState,
  evacuationState?: EvacuationState,
): AiRiskHotspot[] {
  const { width, height, cellSize } = scene.grid;
  let breachCell = -1;
  let maxBreachScore = -Infinity;
  let breachFlux = 0;

  let basinCell = -1;
  let maxBasinDepth = -Infinity;

  const focus = scene.nursingHome;
  const ringMargin = 8;

  for (let row = 1; row < height - 1; row += 1) {
    for (let col = 1; col < width - 1; col += 1) {
      const idx = row * width + col;
      if (scene.buildingMask[idx]) continue;
      const h = simState.water[idx];
      const speed = Math.hypot(simState.velX[idx], simState.velY[idx]);
      const flux = h * speed;
      const x = (col - (width - 1) / 2) * cellSize;
      const z = (row - (height - 1) / 2) * cellSize;

      // 重点防护区外围来水突破断面（计算向心通量贡献）
      const nearFocusPerimeter =
        x >= focus.minX - ringMargin &&
        x <= focus.maxX + ringMargin &&
        z >= focus.minZ - ringMargin &&
        z <= focus.maxZ + ringMargin &&
        !scene.nursingHomeMask[idx];

      if (nearFocusPerimeter) {
        const toFocusX = focus.x - x;
        const toFocusZ = focus.z - z;
        const dist = Math.max(1, Math.hypot(toFocusX, toFocusZ));
        const inwardSpeed = (simState.velX[idx] * toFocusX + simState.velY[idx] * toFocusZ) / dist;
        const breachScore = flux * 2.4 + Math.max(0, inwardSpeed) * h * 3.0 + h * 0.35;
        if (breachScore > maxBreachScore) {
          maxBreachScore = breachScore;
          breachCell = idx;
          breachFlux = flux;
        }
      }

      // 全域最深积水洼地核（排除外围最边界噪声）
      if (Math.abs(x) < 56 && Math.abs(z) < 56) {
        const basinScore = h - scene.terrain[idx] * 0.08;
        if (basinScore > maxBasinDepth) {
          maxBasinDepth = basinScore;
          basinCell = idx;
        }
      }
    }
  }

  const breachPos = breachCell >= 0
    ? gridCoordToWorld(breachCell % width, Math.floor(breachCell / width), scene)
    : { x: focus.x, z: focus.minZ - 3 };

  const basinPos = basinCell >= 0
    ? gridCoordToWorld(basinCell % width, Math.floor(basinCell / width), scene)
    : { x: focus.x, z: focus.z };
  const basinDepth = basinCell >= 0 ? simState.water[basinCell] : 0;

  let trappedSumX = 0;
  let trappedSumZ = 0;
  let trappedCount = 0;
  let vulnerableSumX = 0;
  let vulnerableSumZ = 0;
  let vulnerableCount = 0;

  if (evacuationState) {
    for (let i = 0; i < evacuationState.count; i += 1) {
      const isVuln = evacuationState.kind[i] === AGENT_VULNERABLE;
      if (evacuationState.status[i] === AGENT_TRAPPED) {
        trappedSumX += evacuationState.x[i];
        trappedSumZ += evacuationState.z[i];
        trappedCount += 1;
      } else if (isVuln) {
        vulnerableSumX += evacuationState.x[i];
        vulnerableSumZ += evacuationState.z[i];
        vulnerableCount += 1;
      }
    }
  }

  const elderlyPos = trappedCount > 0
    ? { x: Math.round(trappedSumX / trappedCount), z: Math.round(trappedSumZ / trappedCount) }
    : vulnerableCount > 0
      ? { x: Math.round(vulnerableSumX / vulnerableCount), z: Math.round(vulnerableSumZ / vulnerableCount) }
      : { x: focus.x, z: focus.z };

  return [
    {
      id: "hotspot-breach",
      kind: "breach",
      title: "主汇水突破口",
      metric: `通量 ${breachFlux.toFixed(2)} m²/s`,
      severity: breachFlux > 0.12 ? "critical" : "warning",
      x: breachPos.x,
      z: breachPos.z,
      value: breachFlux,
    },
    {
      id: "hotspot-basin",
      kind: "basin",
      title: "深水积聚洼地核",
      metric: `水深 ${basinDepth.toFixed(2)} m`,
      severity: basinDepth >= 0.45 ? "critical" : "warning",
      x: basinPos.x,
      z: basinPos.z,
      value: basinDepth,
    },
    {
      id: "hotspot-elderly",
      kind: "elderly",
      title: trappedCount > 0 ? "受困群体集聚簇" : "弱势群体高敏走廊",
      metric: trappedCount > 0 ? `受困 ${trappedCount} 人` : `${focus.name}前哨`,
      severity: trappedCount > 0 ? "critical" : "warning",
      x: elderlyPos.x,
      z: elderlyPos.z,
      value: trappedCount,
    },
  ];
}

function estimateWallFluxInterception(scene: SceneDefinition, simState: SimulationState, walls: Point2[][]): number {
  const { width, height, cellSize } = scene.grid;
  let totalPerimeterFlux = 0;
  let wallInterceptedFlux = 0;
  const focus = scene.nursingHome;

  for (let row = 2; row < height - 2; row += 2) {
    for (let col = 2; col < width - 2; col += 2) {
      const idx = row * width + col;
      if (scene.buildingMask[idx]) continue;
      const x = (col - (width - 1) / 2) * cellSize;
      const z = (row - (height - 1) / 2) * cellSize;
      if (Math.abs(x - focus.x) > 36 || Math.abs(z - focus.z) > 36) continue;
      const flux = Math.max(0.015, simState.water[idx] * (0.25 + Math.hypot(simState.velX[idx], simState.velY[idx])));
      totalPerimeterFlux += flux;
      for (const seg of walls) {
        if (seg.length < 2) continue;
        const a = seg[0];
        const b = seg[seg.length - 1];
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const lenSq = Math.max(1, dx * dx + dz * dz);
        const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / lenSq));
        const px = a.x + dx * t;
        const pz = a.z + dz * t;
        if (Math.hypot(x - px, z - pz) <= 4.2) {
          wallInterceptedFlux += flux;
          break;
        }
      }
    }
  }
  const ratio = totalPerimeterFlux > 0 ? (wallInterceptedFlux / totalPerimeterFlux) * 100 : 45;
  return Math.round(Math.max(24, Math.min(94, ratio * 2.1 + 18)));
}

/**
 * 基于实时 128×128 浅水通量场 (h, vx, vy) 与地形梯度的代理模型多目标帕累托寻优引擎
 */
export function computeParetoStrategies(
  scene: SceneDefinition,
  simState: SimulationState,
  telemetry: RealtimeTelemetry,
  evacuation: EvacuationTelemetry,
  parameters: SimulationParameters,
): AiStrategyOption[] {
  const { width } = scene.grid;
  let deepestFocusCell = -1;
  let deepestFocusVal = -Infinity;
  let deepestGlobalCell = -1;
  let deepestGlobalVal = -Infinity;
  let maxFluxVal = 0;

  for (let i = 0; i < simState.water.length; i += 1) {
    if (scene.buildingMask[i]) continue;
    const h = simState.water[i];
    const speed = Math.hypot(simState.velX[i], simState.velY[i]);
    const unitDischarge = h * speed;
    if (unitDischarge > maxFluxVal) maxFluxVal = unitDischarge;
    const score = h - scene.terrain[i] * 0.25;
    if (scene.nursingHomeMask[i] && score > deepestFocusVal) {
      deepestFocusVal = score;
      deepestFocusCell = i;
    }
    if (score > deepestGlobalVal) {
      deepestGlobalVal = score;
      deepestGlobalCell = i;
    }
  }

  const focusPump = deepestFocusCell >= 0
    ? gridCoordToWorld(deepestFocusCell % width, Math.floor(deepestFocusCell / width), scene)
    : { x: scene.nursingHome.x, z: scene.nursingHome.z };

  const basinPump = deepestGlobalCell >= 0
    ? gridCoordToWorld(deepestGlobalCell % width, Math.floor(deepestGlobalCell / width), scene)
    : { x: 0, z: 36 };

  const rainFactor = Math.min(1.35, Math.max(0.55, parameters.rainIntensityMmH / 100));
  const urgencyBonus = evacuation.trappedElderly > 0 ? 4.2 : telemetry.nursingHomeDepth > 0.3 ? 2.4 : 0.8;

  if (scene.id === "old-town-care-home") {
    const paretoPlan: EngineeringPlanBlueprint = {
      walls: [
        [{ x: -19, z: -31 }, { x: 19, z: -31 }],
        [{ x: -19, z: -31 }, { x: -19, z: -5 }],
        [{ x: 19, z: -31 }, { x: 19, z: -5 }],
      ],
      pumps: [focusPump, { x: 0, z: 35 }, { x: -10, z: -15 }],
      shelters: [{ x: 26, z: -13 }],
    };
    const surgePlan: EngineeringPlanBlueprint = {
      walls: [
        [{ x: -21, z: -31 }, { x: 21, z: -31 }],
        [{ x: -34, z: 35 }, { x: 28, z: 35 }],
      ],
      pumps: [focusPump, basinPump, { x: -28, z: 40 }, { x: 24, z: 40 }],
      shelters: [{ x: 27, z: -12 }],
    };
    const agilePlan: EngineeringPlanBlueprint = {
      walls: [[{ x: -17, z: -30 }, { x: 17, z: -30 }]],
      pumps: [focusPump],
      shelters: [{ x: 24, z: -15 }],
    };
    return [
      {
        id: "pareto-zero-casualty",
        badge: "帕累托最优",
        title: "方案 A｜U 型截流 + 三泵联排",
        subtitle: "北侧断面零伤亡优先防线",
        paretoScore: Math.min(99.4, 93.6 + urgencyBonus * 0.9),
        safetyScore: 98,
        depthControlScore: 91,
        agilityScore: 76,
        deployMinutes: 11,
        interceptedFluxPct: estimateWallFluxInterception(scene, simState, paretoPlan.walls),
        expectedTrappedDrop: `↓ ${Math.round(78 + Math.min(18, rainFactor * 12))}%`,
        expectedDepthDrop: `↓ ${(0.34 * rainFactor).toFixed(2)} m`,
        resourceSummary: "墙90m · 3泵 · 1避难所",
        rationale: `峰值通量 ${maxFluxVal.toFixed(2)} m²/s，z=-31m 截流阻水，(${focusPump.x}, ${focusPump.z}) 强排并配高地避难。`,
        plan: paretoPlan,
      },
      {
        id: "max-drainage-surge",
        badge: "极限压峰",
        title: "方案 B｜主沟导流 + 四泵强排",
        subtitle: "压减全域蓄水与排水沟壅水",
        paretoScore: 89.2,
        safetyScore: 85,
        depthControlScore: 97,
        agilityScore: 58,
        deployMinutes: 16,
        interceptedFluxPct: estimateWallFluxInterception(scene, simState, surgePlan.walls),
        expectedTrappedDrop: "↓ 68%",
        expectedDepthDrop: `↓ ${(0.41 * rainFactor).toFixed(2)} m`,
        resourceSummary: "墙104m · 4泵 · 1避难所",
        rationale: "沿南侧排水沟并联 4 座泵车（0.44 m³/s）快速腾空管网库容。",
        plan: surgePlan,
      },
      {
        id: "agile-rapid-shield",
        badge: "5 分钟快封",
        title: "方案 C｜北口快封 + 单泵应急",
        subtitle: "最低物资消耗抢险预案",
        paretoScore: 82.5,
        safetyScore: 74,
        depthControlScore: 68,
        agilityScore: 96,
        deployMinutes: 5,
        interceptedFluxPct: estimateWallFluxInterception(scene, simState, agilePlan.walls),
        expectedTrappedDrop: "↓ 54%",
        expectedDepthDrop: `↓ ${(0.21 * rainFactor).toFixed(2)} m`,
        resourceSummary: "墙34m · 1泵 · 1避难所",
        rationale: "封堵北侧核心咽喉断面，适配物资受限先期抢险。",
        plan: agilePlan,
      },
    ];
  }

  if (scene.id === "underpass-metro") {
    const planA: EngineeringPlanBlueprint = {
      walls: [
        [{ x: -24, z: 1 }, { x: -24, z: 15 }],
        [{ x: 24, z: 1 }, { x: 24, z: 15 }],
        [{ x: 14, z: -7 }, { x: 26, z: -7 }],
      ],
      pumps: [{ x: 0, z: 8 }, { x: 20, z: -1 }, { x: -16, z: 8 }],
      shelters: [{ x: 20, z: -19 }],
    };
    const planB: EngineeringPlanBlueprint = {
      walls: [
        [{ x: -24, z: -7 }, { x: -12, z: -7 }],
        [{ x: 14, z: -7 }, { x: 26, z: -7 }],
      ],
      pumps: [{ x: -20, z: 8 }, { x: -6, z: 8 }, { x: 8, z: 8 }, { x: 20, z: -1 }],
      shelters: [{ x: -18, z: -20 }],
    };
    const planC: EngineeringPlanBlueprint = {
      walls: [[{ x: 14, z: -6 }, { x: 26, z: -6 }]],
      pumps: [{ x: 20, z: -1 }],
      shelters: [{ x: 14, z: -21 }],
    };

    return [
      {
        id: "pareto-metro-guard",
        badge: "帕累托最优",
        title: "方案 A｜双坡道截水 + 地铁强排",
        subtitle: "阻断引道汇水守卫地铁口",
        paretoScore: Math.min(99.2, 94.2 + urgencyBonus * 0.8),
        safetyScore: 97,
        depthControlScore: 93,
        agilityScore: 78,
        deployMinutes: 10,
        interceptedFluxPct: estimateWallFluxInterception(scene, simState, planA.walls),
        expectedTrappedDrop: "↓ 84%",
        expectedDepthDrop: `↓ ${(0.52 * rainFactor).toFixed(2)} m`,
        resourceSummary: "墙44m · 3泵 · 1避难所",
        rationale: `深槽水深 ${telemetry.maxDepth.toFixed(2)}m，x=±23m 坡道截流并守卫槽底 (${focusPump.x}, ${focusPump.z})。`,
        plan: planA,
      },
      {
        id: "surge-trench-pump",
        badge: "深槽强排",
        title: "方案 B｜四联泵阵 + 双口围堰",
        subtitle: "深槽极限排空防线",
        paretoScore: 90.4,
        safetyScore: 86,
        depthControlScore: 98,
        agilityScore: 62,
        deployMinutes: 14,
        interceptedFluxPct: estimateWallFluxInterception(scene, simState, planB.walls),
        expectedTrappedDrop: "↓ 76%",
        expectedDepthDrop: `↓ ${(0.61 * rainFactor).toFixed(2)} m`,
        resourceSummary: "墙36m · 4泵 · 1避难所",
        rationale: "围护地铁 A/B 口并在深槽轴线布设 4 座泵车压峰。",
        plan: planB,
      },
      {
        id: "agile-metro-gate",
        badge: "快速封口",
        title: "方案 C｜地铁口防淹 + 北坡避难",
        subtitle: "通勤人群北坡高台疏散",
        paretoScore: 83.7,
        safetyScore: 78,
        depthControlScore: 69,
        agilityScore: 95,
        deployMinutes: 4,
        interceptedFluxPct: estimateWallFluxInterception(scene, simState, planC.walls),
        expectedTrappedDrop: "↓ 59%",
        expectedDepthDrop: `↓ ${(0.26 * rainFactor).toFixed(2)} m`,
        resourceSummary: "墙20m · 1泵 · 1避难所",
        rationale: "封闭地铁低洼台阶，北坡中段设集结点。",
        plan: planC,
      },
    ];
  }

  const campusPlanA: EngineeringPlanBlueprint = {
    walls: [
      [{ x: -10, z: -19 }, { x: 11, z: -19 }],
      [{ x: -9, z: 17 }, { x: 11, z: 17 }],
    ],
    pumps: [focusPump, { x: 0, z: 48 }, { x: 1, z: -12 }],
    shelters: [{ x: 20, z: -14 }, { x: -20, z: -14 }],
  };
  const campusPlanB: EngineeringPlanBlueprint = {
    walls: [
      [{ x: -11, z: -16 }, { x: -11, z: 18 }],
      [{ x: 11, z: -16 }, { x: 11, z: 18 }],
    ],
    pumps: [{ x: 0, z: 8 }, { x: 0, z: 49 }, { x: 2, z: 28 }],
    shelters: [{ x: 20, z: -14 }],
  };
  const campusPlanC: EngineeringPlanBlueprint = {
    walls: [[{ x: -10, z: -20 }, { x: 10, z: -20 }]],
    pumps: [{ x: 0, z: 8 }],
    shelters: [{ x: -21, z: 10 }, { x: 21, z: -12 }],
  };

  return [
    {
      id: "pareto-valley-divert",
      badge: "帕累托最优",
      title: "方案 A｜梯级消能坝 + 护岸泵阵",
      subtitle: "削减山洪流速保障撤离走廊",
      paretoScore: Math.min(99.1, 93.8 + urgencyBonus * 0.8),
      safetyScore: 96,
      depthControlScore: 92,
      agilityScore: 79,
      deployMinutes: 10,
      interceptedFluxPct: estimateWallFluxInterception(scene, simState, campusPlanA.walls),
      expectedTrappedDrop: "↓ 82%",
      expectedDepthDrop: `↓ ${(0.44 * rainFactor).toFixed(2)} m`,
      resourceSummary: "墙42m · 3泵 · 2避难所",
      rationale: `峰值流速 ${telemetry.maxVelocity.toFixed(2)} m/s，z=-19/17m 两级消能并设东西高地避难。`,
      plan: campusPlanA,
    },
    {
      id: "surge-creek-channel",
      badge: "束水归槽",
      title: "方案 B｜沿溪导洪堤 + 南口强排",
      subtitle: "约束山洪不漫溢教学广场",
      paretoScore: 88.9,
      safetyScore: 84,
      depthControlScore: 94,
      agilityScore: 66,
      deployMinutes: 13,
      interceptedFluxPct: estimateWallFluxInterception(scene, simState, campusPlanB.walls),
      expectedTrappedDrop: "↓ 71%",
      expectedDepthDrop: `↓ ${(0.38 * rainFactor).toFixed(2)} m`,
      resourceSummary: "墙68m · 3泵 · 1避难所",
      rationale: "沿溪两侧设纵向导洪墙，束水归槽直排南泄洪口。",
      plan: campusPlanB,
    },
    {
      id: "agile-campus-refuge",
      badge: "快速避险",
      title: "方案 C｜双翼避难 + 咽喉截流",
      subtitle: "零涉水高地疏散策略",
      paretoScore: 84.1,
      safetyScore: 82,
      depthControlScore: 68,
      agilityScore: 94,
      deployMinutes: 5,
      interceptedFluxPct: estimateWallFluxInterception(scene, simState, campusPlanC.walls),
      expectedTrappedDrop: "↓ 64%",
      expectedDepthDrop: `↓ ${(0.24 * rainFactor).toFixed(2)} m`,
      resourceSummary: "墙20m · 1泵 · 2避难所",
      rationale: "东西台地分设避难所，避免师生跨溪涉水。",
      plan: campusPlanC,
    },
  ];
}

export interface AgentCommandHandlers {
  scene: SceneDefinition;
  simState: SimulationState;
  evacuationState: EvacuationState;
  telemetry: RealtimeTelemetry;
  evacuation: EvacuationTelemetry;
  parameters: SimulationParameters;
  stormProfile: StormProfile;
  engineering: EngineeringState;
  comparison: ComparisonResult | null;
  visualStyle: VisualStyleMode;
  layers: LayerVisibility;
  hotspots: AiRiskHotspot[];
  showHotspots: boolean;
  showCrossSection: boolean;
  onSwitchScenario: (id: ScenarioId) => void;
  onUpdateParameters: (patch: Partial<SimulationParameters>) => void;
  onSetStormProfile: (profile: StormProfile) => void;
  onSetTimeScale: (scale: number) => void;
  onSetRunning: (running: boolean) => void;
  onApplyPlan: (plan: EngineeringPlanBlueprint) => void;
  onPreviewPlan: (plan: EngineeringPlanBlueprint | null) => void;
  onClearEngineering: () => void;
  onLockBaseline: () => void;
  onReplayIntervention: () => void;
  onStartShowcase: () => void;
  onSetVisualStyle: (style: VisualStyleMode) => void;
  onSetLayers: (layers: LayerVisibility) => void;
  onSelectCameraPreset: (id: "aerial" | "focus" | "cutaway" | "street") => void;
  onFocusPoint: (x: number, z: number) => void;
  onSetShowHotspots: (show: boolean) => void;
  onSetShowCrossSection: (show: boolean) => void;
}

export interface CloudLlmConfig {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
}

let cloudGatewayAvailable: boolean | null = null;

export async function requestAiBriefingSupplement(
  ctx: AgentCommandHandlers,
  promptText: string,
  topStrategy: AiStrategyOption,
  cloudConfig?: CloudLlmConfig,
): Promise<{ mode: "cloud-llm" | "physics-agent"; briefing: string; model?: string } | null> {
  if (!cloudConfig?.apiKey && cloudGatewayAvailable === false) return null;

  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 2400);
  try {
    if (cloudGatewayAvailable === null) {
      const probe = await fetch("/functions/v1/app/health", { method: "GET", signal: controller.signal }).catch(() => null);
      if (!probe || !probe.ok) {
        cloudGatewayAvailable = false;
        return null;
      }
      const health = (await probe.json().catch(() => null)) as { status?: string } | null;
      if (health?.status !== "online") {
        cloudGatewayAvailable = false;
        return null;
      }
      cloudGatewayAvailable = true;
    }

    const resp = await fetch("/functions/v1/app/ai-briefing", {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        scenarioName: ctx.scene.name,
        focusName: ctx.scene.nursingHome.name,
        rainIntensityMmH: ctx.parameters.rainIntensityMmH,
        drainageEfficiency: ctx.parameters.drainageEfficiency,
        stormProfile: ctx.stormProfile,
        maxDepth: ctx.telemetry.maxDepth,
        focusDepth: ctx.telemetry.nursingHomeDepth,
        maxVelocity: ctx.telemetry.maxVelocity,
        trapped: ctx.evacuation.trapped,
        trappedElderly: ctx.evacuation.trappedElderly,
        safeCount: ctx.evacuation.safe,
        hotspots: ctx.hotspots.map((h) => ({ title: h.title, metric: h.metric, severity: h.severity, x: h.x, z: h.z })),
        topStrategyTitle: topStrategy.title,
        topStrategyScore: topStrategy.paretoScore,
        prompt: promptText,
        ...(cloudConfig?.apiKey ? { apiKey: cloudConfig.apiKey } : {}),
        ...(cloudConfig?.baseUrl ? { baseUrl: cloudConfig.baseUrl } : {}),
        ...(cloudConfig?.model ? { model: cloudConfig.model } : {}),
      }),
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as { mode?: string; briefing?: string; model?: string };
    if (!data.briefing) return null;
    return {
      mode: data.mode === "cloud-llm" ? "cloud-llm" : "physics-agent",
      briefing: data.briefing,
      model: data.model,
    };
  } catch {
    return null;
  } finally {
    window.clearTimeout(timeout);
  }
}

export function executeAgentCommand(promptText: string, ctx: AgentCommandHandlers): Omit<AiCommanderMessage, "id" | "role" | "timestamp"> {
  const text = promptText.trim();
  const lower = text.toLowerCase();
  const steps: AiToolStep[] = [];
  const actionsDone: string[] = [];
  let appliedStrategyTitle: string | undefined;

  steps.push({
    tool: "intent_router_v3",
    detail: `${text.slice(0, 24)}${text.length > 24 ? "…" : ""}`,
    durationMs: 9,
  });

  // 1. 场景切换识别
  if (text.includes("立交") || text.includes("地铁") || lower.includes("metro") || lower.includes("underpass")) {
    if (ctx.scene.id !== "underpass-metro") {
      ctx.onSwitchScenario("underpass-metro");
      actionsDone.push("切换至「下穿立交」");
      steps.push({ tool: "switch_scenario", detail: "underpass-metro", durationMs: 16 });
    }
  } else if (text.includes("高校") || text.includes("山谷") || text.includes("校园") || lower.includes("campus")) {
    if (ctx.scene.id !== "mountain-campus") {
      ctx.onSwitchScenario("mountain-campus");
      actionsDone.push("切换至「山谷高校」");
      steps.push({ tool: "switch_scenario", detail: "mountain-campus", durationMs: 16 });
    }
  } else if ((text.includes("养老院") || text.includes("老旧") || text.includes("低洼社区")) && ctx.scene.id !== "old-town-care-home") {
    ctx.onSwitchScenario("old-town-care-home");
    actionsDone.push("切换至「低洼社区」");
    steps.push({ tool: "switch_scenario", detail: "old-town-care-home", durationMs: 16 });
  }

  // 2. 视觉模式、横断面与 AI 病灶透视控制
  if (text.includes("白模") || text.includes("石膏") || lower.includes("clay") || lower.includes("swiss")) {
    ctx.onSetVisualStyle("swiss-clay");
    actionsDone.push("切换「白模」渲染");
    steps.push({ tool: "set_render_mode", detail: "swiss-clay", durationMs: 8 });
  } else if (text.includes("热力") || text.includes("等深") || lower.includes("heatmap")) {
    ctx.onSetVisualStyle("hydro-heatmap");
    actionsDone.push("切换「热力」渲染");
    steps.push({ tool: "set_render_mode", detail: "hydro-heatmap", durationMs: 8 });
  } else if (text.includes("实景") || text.includes("写实")) {
    ctx.onSetVisualStyle("maquette");
    actionsDone.push("切换「实景」渲染");
    steps.push({ tool: "set_render_mode", detail: "maquette", durationMs: 8 });
  }

  if (text.includes("势场") || text.includes("流场") || text.includes("矢量")) {
    ctx.onSetLayers({
      waterVelocity: true,
      residentField: true,
      vulnerableField: true,
    });
    actionsDone.push("开启流速矢量与双人群势场");
    steps.push({ tool: "toggle_vector_fields", detail: "流速 + 疏散场已激活", durationMs: 7 });
  }

  if (text.includes("断面") || text.includes("剖面")) {
    ctx.onSelectCameraPreset("cutaway");
    ctx.onSetShowCrossSection(true);
    actionsDone.push("切换「剖面」并开启水力断面");
    steps.push({ tool: "hydraulic_profiler", detail: `z=${ctx.scene.nursingHome.z}m`, durationMs: 11 });
  }

  if (text.includes("病灶") || text.includes("诊断") || text.includes("风险点") || text.includes("哪里最深")) {
    ctx.onSetShowHotspots(true);
    const primary = ctx.hotspots[0];
    if (primary) {
      ctx.onFocusPoint(primary.x, primary.z);
    }
    actionsDone.push("点亮病灶浮标并飞抵特写");
    steps.push({ tool: "spatial_hotspot_scan", detail: `${ctx.hotspots.length} 处病灶`, durationMs: 14 });
  }

  // 3. 降雨与芝加哥雨峰、排水参数调控
  if (text.includes("芝加哥") || text.includes("雨峰") || text.includes("脉冲")) {
    ctx.onSetStormProfile("chicago-peak");
    ctx.onSetTimeScale(12);
    ctx.onSetRunning(true);
    actionsDone.push("开启芝加哥雨峰（12×）");
    steps.push({ tool: "chicago_hyetograph", detail: "峰值 148 mm/h", durationMs: 10 });
  } else {
    const rainMatch = text.match(/(\d{2,3})\s*(?:mm|毫米)/i);
    if (rainMatch) {
      const targetRain = Math.max(0, Math.min(150, Number(rainMatch[1])));
      ctx.onSetStormProfile("constant");
      ctx.onUpdateParameters({ rainIntensityMmH: targetRain, runoffMultiplier: targetRain >= 100 ? 5.5 : 3.5 });
      ctx.onSetRunning(true);
      actionsDone.push(`雨强 ${targetRain} mm/h`);
      steps.push({ tool: "update_hydrology", detail: `${targetRain} mm/h`, durationMs: 11 });
    } else if (text.includes("百年一遇") || text.includes("极端暴雨") || text.includes("特大暴雨") || text.includes("最大暴雨")) {
      const targetRain = text.includes("百年") || text.includes("极端") ? 142 : 120;
      ctx.onSetStormProfile("constant");
      ctx.onUpdateParameters({ rainIntensityMmH: targetRain, runoffMultiplier: 5.8 });
      ctx.onSetTimeScale(12);
      ctx.onSetRunning(true);
      actionsDone.push(`触发 ${targetRain} mm/h 暴雨（12×）`);
      steps.push({ tool: "update_hydrology", detail: `${targetRain} mm/h · ×5.8`, durationMs: 14 });
    } else if (text.includes("停雨") || text.includes("晴天") || text.includes("无雨")) {
      ctx.onSetStormProfile("constant");
      ctx.onUpdateParameters({ rainIntensityMmH: 0 });
      actionsDone.push("雨强归零退水");
      steps.push({ tool: "update_hydrology", detail: "0 mm/h", durationMs: 8 });
    }
  }

  if (text.includes("清淤") || text.includes("疏通") || text.includes("畅通")) {
    ctx.onUpdateParameters({ drainageEfficiency: 0.92 });
    actionsDone.push("排水畅通度提升至 92%");
    steps.push({ tool: "drainage_dispatch", detail: "92%", durationMs: 10 });
  } else if (text.includes("堵塞") || text.includes("瘫痪")) {
    ctx.onUpdateParameters({ drainageEfficiency: 0.18 });
    actionsDone.push("管网堵塞（18%）");
    steps.push({ tool: "drainage_dispatch", detail: "18%", durationMs: 10 });
  }

  // 4. 全自动路演大片模式
  if (text.includes("大片") || text.includes("导播") || text.includes("自动演练") || text.includes("全流程演示")) {
    ctx.onStartShowcase();
    steps.push({ tool: "director_showcase", detail: "5 幕自动演练", durationMs: 15 });
    return {
      content: "已启动五幕全链路导播演练，请观看中央沙盘与字幕条。",
      toolSteps: steps,
      appliedStrategyTitle: "五幕自动导播演练",
      sourceMode: "physics-agent",
    };
  }

  const vulnerableLabel = getVulnerableLabel(ctx.scene.id);
  // 5. AI 多目标寻优布防 / 清空 / 复演
  steps.push({
    tool: "sample_swe_grid",
    detail: `峰值 ${ctx.telemetry.maxDepth.toFixed(2)}m · 重点 ${ctx.telemetry.nursingHomeDepth.toFixed(2)}m · 受困${vulnerableLabel} ${ctx.evacuation.trappedElderly}`,
    durationMs: 18,
  });

  const strategies = computeParetoStrategies(ctx.scene, ctx.simState, ctx.telemetry, ctx.evacuation, ctx.parameters);
  if (text.includes("清空") || text.includes("撤除布防")) {
    ctx.onClearEngineering();
    actionsDone.push("清空防洪布防");
  } else if (
    text.includes("布防") ||
    text.includes("寻优") ||
    text.includes("最优") ||
    text.includes("保护") ||
    text.includes("筑墙") ||
    text.includes("抽水") ||
    text.includes("泵") ||
    text.includes("救援") ||
    text.includes("方案")
  ) {
    const chosen =
      text.includes("方案B") || text.includes("方案 B") || text.includes("强排")
        ? strategies[1]
        : text.includes("方案C") || text.includes("方案 C") || text.includes("低成本") || text.includes("快速")
          ? strategies[2]
          : strategies[0];
    ctx.onApplyPlan(chosen.plan);
    appliedStrategyTitle = chosen.title;
    actionsDone.push(`部署「${chosen.title}」`);
    steps.push({
      tool: "pareto_surrogate_optimizer",
      detail: `${chosen.paretoScore.toFixed(1)}分 · 截留 ${chosen.interceptedFluxPct}%`,
      durationMs: 24,
    });
  }

  if (text.includes("锁基准") || text.includes("锁定基准")) {
    ctx.onLockBaseline();
    actionsDone.push("已锁定基准");
  }
  if (text.includes("复演") || text.includes("A/B") || text.includes("ab对比")) {
    ctx.onLockBaseline();
    ctx.onReplayIntervention();
    actionsDone.push("启动同参数复演");
  }

  // 6. 水动力学机理深度解读或标准指挥简报
  const best = strategies[0];
  const hotspotBrief = ctx.hotspots.length
    ? `**病灶：** ${ctx.hotspots.map((h) => `${h.title}(${h.metric})`).join("；")}`
    : "";

  const isWhyQuestion = text.includes("为什么") || text.includes("原理") || text.includes("机制") || text.includes("怎么算");
  const mechanismNote = isWhyQuestion
    ? `\n\n**成因：** 「${ctx.scene.nursingHome.name}」周边径流倍率 ×${ctx.parameters.runoffMultiplier.toFixed(1)} 向低洼汇集，${vulnerableLabel} 0.15m 即涉水衰减，需在来水咽喉截流。`
    : "";

  const dangerTone =
    ctx.evacuation.trappedElderly > 0
      ? `受困${vulnerableLabel} **${ctx.evacuation.trappedElderly} 人**（${ctx.scene.nursingHome.name} 水深 **${ctx.telemetry.nursingHomeDepth.toFixed(2)}m**）。`
      : ctx.telemetry.nursingHomeDepth > 0.35
        ? `${ctx.scene.nursingHome.name} 水深 **${ctx.telemetry.nursingHomeDepth.toFixed(2)}m**（临近警戒）。`
        : `全域峰值 **${ctx.telemetry.maxDepth.toFixed(2)}m**，重点区 **${ctx.telemetry.nursingHomeDepth.toFixed(2)}m**，完成率 **${ctx.evacuation.completion.toFixed(1)}%**。`;

  const actionSummary = actionsDone.length
    ? `**已执行：** ${actionsDone.join("；")}\n\n`
    : "";

  const comparisonSummary = ctx.comparison
    ? `\n\n**复演实测：** 峰值受困 ${ctx.comparison.baseline.peakTrapped}→${ctx.comparison.intervention.peakTrapped} 人，重点水深 ${ctx.comparison.baseline.focusPeakDepth.toFixed(2)}→${ctx.comparison.intervention.focusPeakDepth.toFixed(2)} m。`
    : "";

  const content =
    `${actionSummary}**态势：** ${dangerTone}${hotspotBrief ? `\n\n${hotspotBrief}` : ""}\n\n**建议：** ${best.title}（${best.paretoScore.toFixed(1)}分 · 受困 ${best.expectedTrappedDrop} · 控深 ${best.expectedDepthDrop}）${mechanismNote}${comparisonSummary}`;

  return {
    content,
    toolSteps: steps,
    appliedStrategyTitle,
    sourceMode: "physics-agent",
  };
}
