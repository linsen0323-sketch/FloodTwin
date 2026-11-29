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
  strategies: AiStrategyOption[] | null;
  allCandidates: AiStrategyOption[] | null;
  screeningInfo?: { screenedCount: number; elapsedMs: number } | null;
  optimizerStatus: "idle" | "running" | "done" | "error";
  optimizerProgress: { done: number; total: number };
  onRequestOptimization: (override?: Partial<SimulationParameters>, scenarioOverride?: ScenarioId) => Promise<AiStrategyOption[]>;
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
  topStrategy?: AiStrategyOption,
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
        ...(topStrategy ? { topStrategyTitle: topStrategy.title, topStrategyScore: topStrategy.paretoScore } : {}),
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

function pickStrategyByIntent(list: AiStrategyOption[], text: string): AiStrategyOption {
  if (text.includes("方案B") || text.includes("方案 B") || text.includes("强排")) {
    return list[1] ?? list[0];
  }
  if (text.includes("方案C") || text.includes("方案 C") || text.includes("低成本") || text.includes("快速")) {
    return list[2] ?? list[0];
  }
  return list[0];
}

function measureElapsedMs(start: number): number {
  return Math.max(0, Math.round((performance.now() - start) * 10) / 10);
}

export function executeAgentCommand(promptText: string, ctx: AgentCommandHandlers): Omit<AiCommanderMessage, "id" | "role" | "timestamp"> {
  const text = promptText.trim();
  const lower = text.toLowerCase();
  const steps: AiToolStep[] = [];
  const actionsDone: string[] = [];
  let appliedStrategyTitle: string | undefined;
  const hydrologyOverride: Partial<SimulationParameters> = {};
  let paramChanged = false;

  const tRoute = performance.now();
  const switchTarget =
    text.includes("立交") || text.includes("地铁") || lower.includes("metro") || lower.includes("underpass")
      ? "underpass-metro"
      : text.includes("高校") || text.includes("山谷") || text.includes("校园") || lower.includes("campus")
        ? "mountain-campus"
        : text.includes("养老院") || text.includes("老旧") || text.includes("低洼社区")
          ? "old-town-care-home"
          : null;
  steps.push({
    tool: "intent_router_v3",
    detail: `${text.slice(0, 24)}${text.length > 24 ? "…" : ""}`,
    durationMs: measureElapsedMs(tRoute),
  });

  // 1. 场景切换识别
  if (switchTarget && ctx.scene.id !== switchTarget) {
    const tScene = performance.now();
    ctx.onSwitchScenario(switchTarget);
    const label = switchTarget === "underpass-metro" ? "下穿立交" : switchTarget === "mountain-campus" ? "山谷高校" : "低洼社区";
    actionsDone.push(`切换至「${label}」`);
    steps.push({ tool: "switch_scenario", detail: switchTarget, durationMs: measureElapsedMs(tScene) });
  }

  // 2. 视觉模式、横断面与 AI 病灶透视控制
  if (text.includes("白模") || text.includes("石膏") || lower.includes("clay") || lower.includes("swiss")) {
    const tMode = performance.now();
    ctx.onSetVisualStyle("swiss-clay");
    actionsDone.push("切换「白模」渲染");
    steps.push({ tool: "set_render_mode", detail: "swiss-clay", durationMs: measureElapsedMs(tMode) });
  } else if (text.includes("热力") || text.includes("等深") || lower.includes("heatmap")) {
    const tMode = performance.now();
    ctx.onSetVisualStyle("hydro-heatmap");
    actionsDone.push("切换「热力」渲染");
    steps.push({ tool: "set_render_mode", detail: "hydro-heatmap", durationMs: measureElapsedMs(tMode) });
  } else if (text.includes("实景") || text.includes("写实")) {
    const tMode = performance.now();
    ctx.onSetVisualStyle("maquette");
    actionsDone.push("切换「实景」渲染");
    steps.push({ tool: "set_render_mode", detail: "maquette", durationMs: measureElapsedMs(tMode) });
  }

  if (text.includes("势场") || text.includes("流场") || text.includes("矢量")) {
    const tLayer = performance.now();
    ctx.onSetLayers({
      waterVelocity: true,
      residentField: true,
      vulnerableField: true,
    });
    actionsDone.push("开启流速矢量与双人群势场");
    steps.push({ tool: "toggle_vector_fields", detail: "流速 + 疏散场已激活", durationMs: measureElapsedMs(tLayer) });
  }

  if (text.includes("断面") || text.includes("剖面")) {
    const tCross = performance.now();
    ctx.onSelectCameraPreset("cutaway");
    ctx.onSetShowCrossSection(true);
    actionsDone.push("切换「剖面」并开启水力断面");
    steps.push({ tool: "hydraulic_profiler", detail: `z=${ctx.scene.nursingHome.z}m`, durationMs: measureElapsedMs(tCross) });
  }

  if (text.includes("病灶") || text.includes("诊断") || text.includes("风险点") || text.includes("哪里最深")) {
    const tSpot = performance.now();
    ctx.onSetShowHotspots(true);
    const primary = ctx.hotspots[0];
    if (primary) {
      ctx.onFocusPoint(primary.x, primary.z);
    }
    actionsDone.push("点亮病灶浮标并飞抵特写");
    steps.push({ tool: "spatial_hotspot_scan", detail: `${ctx.hotspots.length} 处病灶`, durationMs: measureElapsedMs(tSpot) });
  }

  // 3. 降雨与芝加哥雨峰、排水参数调控
  if (text.includes("芝加哥") || text.includes("雨峰") || text.includes("脉冲")) {
    const tRain = performance.now();
    ctx.onSetStormProfile("chicago-peak");
    ctx.onSetTimeScale(12);
    ctx.onSetRunning(true);
    paramChanged = true;
    actionsDone.push("开启芝加哥雨峰（12×）");
    steps.push({ tool: "chicago_hyetograph", detail: "峰值 148 mm/h", durationMs: measureElapsedMs(tRain) });
  } else {
    const rainMatch = text.match(/(\d{2,3})\s*(?:mm|毫米)/i);
    if (rainMatch) {
      const tRain = performance.now();
      const targetRain = Math.max(0, Math.min(150, Number(rainMatch[1])));
      const runoff = targetRain >= 100 ? 5.5 : 3.5;
      ctx.onSetStormProfile("constant");
      ctx.onUpdateParameters({ rainIntensityMmH: targetRain, runoffMultiplier: runoff });
      ctx.onSetRunning(true);
      hydrologyOverride.rainIntensityMmH = targetRain;
      hydrologyOverride.runoffMultiplier = runoff;
      paramChanged = true;
      actionsDone.push(`雨强 ${targetRain} mm/h`);
      steps.push({ tool: "update_hydrology", detail: `${targetRain} mm/h`, durationMs: measureElapsedMs(tRain) });
    } else if (text.includes("百年一遇") || text.includes("极端暴雨") || text.includes("特大暴雨") || text.includes("最大暴雨")) {
      const tRain = performance.now();
      const targetRain = text.includes("百年") || text.includes("极端") ? 142 : 120;
      ctx.onSetStormProfile("constant");
      ctx.onUpdateParameters({ rainIntensityMmH: targetRain, runoffMultiplier: 5.8 });
      ctx.onSetTimeScale(12);
      ctx.onSetRunning(true);
      hydrologyOverride.rainIntensityMmH = targetRain;
      hydrologyOverride.runoffMultiplier = 5.8;
      paramChanged = true;
      actionsDone.push(`触发 ${targetRain} mm/h 暴雨（12×）`);
      steps.push({ tool: "update_hydrology", detail: `${targetRain} mm/h · ×5.8`, durationMs: measureElapsedMs(tRain) });
    } else if (text.includes("停雨") || text.includes("晴天") || text.includes("无雨")) {
      const tRain = performance.now();
      ctx.onSetStormProfile("constant");
      ctx.onUpdateParameters({ rainIntensityMmH: 0 });
      hydrologyOverride.rainIntensityMmH = 0;
      paramChanged = true;
      actionsDone.push("雨强归零退水");
      steps.push({ tool: "update_hydrology", detail: "0 mm/h", durationMs: measureElapsedMs(tRain) });
    }
  }

  if (text.includes("清淤") || text.includes("疏通") || text.includes("畅通")) {
    const tDrain = performance.now();
    ctx.onUpdateParameters({ drainageEfficiency: 0.92 });
    hydrologyOverride.drainageEfficiency = 0.92;
    paramChanged = true;
    actionsDone.push("排水畅通度提升至 92%");
    steps.push({ tool: "drainage_dispatch", detail: "92%", durationMs: measureElapsedMs(tDrain) });
  } else if (text.includes("堵塞") || text.includes("瘫痪")) {
    const tDrain = performance.now();
    ctx.onUpdateParameters({ drainageEfficiency: 0.18 });
    hydrologyOverride.drainageEfficiency = 0.18;
    paramChanged = true;
    actionsDone.push("管网堵塞（18%）");
    steps.push({ tool: "drainage_dispatch", detail: "18%", durationMs: measureElapsedMs(tDrain) });
  }

  // 4. 全自动路演大片模式
  if (text.includes("大片") || text.includes("导播") || text.includes("自动演练") || text.includes("全流程演示")) {
    const tShow = performance.now();
    ctx.onStartShowcase();
    steps.push({ tool: "director_showcase", detail: "5 幕自动演练", durationMs: measureElapsedMs(tShow) });
    return {
      content: "已启动五幕全链路导播演练，请观看中央沙盘与字幕条。",
      toolSteps: steps,
      appliedStrategyTitle: "五幕自动导播演练",
      sourceMode: "physics-agent",
    };
  }

  const vulnerableLabel = getVulnerableLabel(ctx.scene.id);
  // 5. AI 多目标寻优布防 / 清空 / 复演
  const tSample = performance.now();
  const sampleDetail = `峰值 ${ctx.telemetry.maxDepth.toFixed(2)}m · 重点 ${ctx.telemetry.nursingHomeDepth.toFixed(2)}m · 受困${vulnerableLabel} ${ctx.evacuation.trappedElderly}`;
  steps.push({
    tool: "sample_swe_grid",
    detail: sampleDetail,
    durationMs: measureElapsedMs(tSample),
  });

  const usableStrategies = !paramChanged && !switchTarget && ctx.strategies?.length ? ctx.strategies : null;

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
    const tOpt = performance.now();
    if (usableStrategies) {
      const chosen = pickStrategyByIntent(usableStrategies, text);
      ctx.onApplyPlan(chosen.plan);
      appliedStrategyTitle = chosen.title;
      actionsDone.push(`部署「${chosen.title}」`);
      steps.push({
        tool: "pareto_sim_optimizer",
        detail: `${chosen.paretoScore.toFixed(1)}分 · 重点蓄水削减 ${chosen.focusVolumeCutPct}%`,
        durationMs: measureElapsedMs(tOpt),
      });
      if (ctx.screeningInfo && ctx.screeningInfo.screenedCount > 0) {
        steps.push({
          tool: "flood_resunet_int8",
          detail: `${ctx.screeningInfo.screenedCount} 方案神经粗筛`,
          durationMs: Math.round(ctx.screeningInfo.elapsedMs),
        });
      }
    } else {
      const overrideArg = Object.keys(hydrologyOverride).length ? hydrologyOverride : undefined;
      void ctx.onRequestOptimization(overrideArg, switchTarget ?? undefined).then((s) => {
        if (s.length) {
          const chosen = pickStrategyByIntent(s, text);
          ctx.onApplyPlan(chosen.plan);
        }
      });
      actionsDone.push("已启动物理寻优，完成后自动部署");
      steps.push({
        tool: "pareto_sim_optimizer",
        detail: "后台 Worker 池物理寻优已启动",
        durationMs: measureElapsedMs(tOpt),
      });
    }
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
  const best = usableStrategies?.[0];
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

  const suggestionLine = best
    ? `**建议：** ${best.title}（${best.paretoScore.toFixed(1)}分 · 受困 ${best.expectedTrappedDrop} · 控深 ${best.expectedDepthDrop}）`
    : "**建议：** 寻优计算中，后台多目标仿真完成后将输出实测帕累托方案。";

  const content =
    `${actionSummary}**态势：** ${dangerTone}${hotspotBrief ? `\n\n${hotspotBrief}` : ""}\n\n${suggestionLine}${mechanismNote}${comparisonSummary}`;

  return {
    content,
    toolSteps: steps,
    appliedStrategyTitle,
    sourceMode: "physics-agent",
  };
}
