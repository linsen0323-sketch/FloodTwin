import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import {
  Bot,
  CircleHelp,
  Clock3,
  Download,
  Film,
  Layers,
  MapPin,
  MousePointer2,
  PanelLeftClose,
  PanelLeftOpen,
  Radar,
  ScanLine,
  Shield,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
  Waves,
} from "lucide-react";
import AiCommanderModal from "./components/AiCommanderModal";
import ComparisonCard from "./components/ComparisonCard";
import ControlHUD from "./components/ControlHUD";
import GuideOverlay from "./components/GuideOverlay";
import HydraulicProfileBar from "./components/HydraulicProfileBar";
import Scene3D, { type CameraPresetId, type TerrainProbe } from "./components/Scene3D";
import TechDrawer from "./components/TechDrawer";
import TelemetryHUD from "./components/TelemetryHUD";
import { detectSpatialRiskHotspots } from "./engine/aiCommander";
import { runSolverBenchmark } from "./engine/benchmark";
import { RECOMMENDED_PLANS } from "./engine/engineeringTools";
import { predictInterventionDelta, type SurrogateInterventionPreview } from "./engine/floodSurrogate";
import { downloadFloodReport } from "./engine/report";
import { getVulnerableLabel, SCENARIO_PRESETS } from "./engine/scenarios";
import { soundscape } from "./engine/soundscape";
import type {
  AiRiskHotspot,
  AiStrategyOption,
  BenchmarkResult,
  EngineeringPlanBlueprint,
  EngineeringTool,
  LayerVisibility,
  ScenarioId,
  VisualStyleMode,
} from "./engine/types";
import { useFloodSimulation } from "./hooks/useFloodSimulation";
import { usePlanOptimizer } from "./hooks/usePlanOptimizer";

function formatSimulationTime(seconds: number): string {
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remaining = total % 60;
  return [hours, minutes, remaining].map((value) => String(value).padStart(2, "0")).join(":");
}

const dockTools = [
  { id: "orbit", label: "漫游", icon: MousePointer2 },
  { id: "wall", label: "沙袋墙", icon: Shield },
  { id: "pump", label: "放泵站", icon: Waves },
  { id: "shelter", label: "避难所", icon: MapPin },
] as const;

const cameraPresets: readonly { id: CameraPresetId; label: string }[] = [
  { id: "aerial", label: "鸟瞰" },
  { id: "focus", label: "特写" },
  { id: "cutaway", label: "剖面" },
  { id: "street", label: "平视" },
];

const stylePresets: readonly { id: VisualStyleMode; label: string; hint: string }[] = [
  { id: "maquette", label: "实景", hint: "实景微缩地质剖面沙盘" },
  { id: "swiss-clay", label: "白模", hint: "瑞士建筑石膏白模测绘" },
  { id: "hydro-heatmap", label: "热力", hint: "水深等深线热力图谱" },
];

type ShowcasePhase = "idle" | "act1_storm" | "act2_cutaway" | "act3_ai_deploy" | "act4_replaying" | "act5_done";

const SHOWCASE_META: Record<Exclude<ShowcasePhase, "idle">, { step: number; badge: string; title: string; subtitle: string }> = {
  act1_storm: {
    step: 1,
    badge: "ACT 01 / 05 · 极端灾害注入",
    title: "135 mm/h 暴雨突袭低洼院落",
    subtitle: "虚拟管道浅水模型实时演进，无人机升空侦测险情",
  },
  act2_cutaway: {
    step: 2,
    badge: "ACT 02 / 05 · 断面锁基准",
    title: "锁定无干预基准 · 检视水体剖面与暗渠",
    subtitle: "记录未布防峰值水深与受困人数",
  },
  act3_ai_deploy: {
    step: 3,
    badge: "ACT 03 / 05 · AI 寻优布防",
    title: "AI 自动构筑 U 型防线与强排泵阵",
    subtitle: "双人群代价势场重路由引导老人避水撤离",
  },
  act4_replaying: {
    step: 4,
    badge: "ACT 04 / 05 · 同参数复演",
    title: "同降雨、同初值高速对照复演",
    subtitle: "验证干预前后水深与受困降幅",
  },
  act5_done: {
    step: 5,
    badge: "ACT 05 / 05 · 闭环验证完成",
    title: "减灾成效对比已生成",
    subtitle: "可开启 AI 指挥官问询或导出评估报告",
  },
};

const springPill = { type: "spring", stiffness: 460, damping: 35 } as const;

export default function App() {
  const simulation = useFloodSimulation();
  const optimizer = usePlanOptimizer(
    simulation.scenarioId,
    simulation.parameters,
    simulation.stormProfile,
  );
  const [layers, setLayers] = useState<LayerVisibility>({ waterVelocity: true, residentField: false, vulnerableField: false });
  const [visualStyle, setVisualStyle] = useState<VisualStyleMode>("maquette");
  const [activeTool, setActiveTool] = useState<EngineeringTool>("orbit");
  const [cameraPreset, setCameraPreset] = useState<{ id: CameraPresetId; seq: number }>({ id: "aerial", seq: 0 });
  const [hoverProbe, setHoverProbe] = useState<TerrainProbe | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [audioEnabled, setAudioEnabled] = useState(false);
  const [benchmark, setBenchmark] = useState<BenchmarkResult | null>(null);
  const [benchmarkRunning, setBenchmarkRunning] = useState(false);
  const [hudsVisible, setHudsVisible] = useState(true);
  const [guideOpen, setGuideOpen] = useState(false);
  const [guideCompleted, setGuideCompleted] = useState<Record<string, boolean>>({});
  const [showcasePhase, setShowcasePhase] = useState<ShowcasePhase>("idle");
  const [showcaseNote, setShowcaseNote] = useState<string | null>(null);
  const [previewPlan, setPreviewPlan] = useState<EngineeringPlanBlueprint | null>(null);
  const [showHotspots, setShowHotspots] = useState(false);
  const [showCrossSection, setShowCrossSection] = useState(false);
  const [crossSectionZ, setCrossSectionZ] = useState<number>(simulation.scene.nursingHome.z);
  const [focusTarget, setFocusTarget] = useState<{ x: number; z: number; seq: number } | null>(null);
  const [surrogatePreview, setSurrogatePreview] = useState<SurrogateInterventionPreview | null>(null);
  const showcaseTimersRef = useRef<number[]>([]);
  const showcaseTokenRef = useRef(0);
  const captureRef = useRef<() => string>(() => "");

  useEffect(() => {
    if (!aiOpen) return;
    const timer = window.setTimeout(() => {
      void optimizer.run().catch(() => undefined);
    }, 800);
    return () => window.clearTimeout(timer);
  }, [aiOpen, optimizer.cacheKey, optimizer.run]);

  useEffect(() => {
    setCrossSectionZ(simulation.scene.nursingHome.z);
  }, [simulation.scene.id, simulation.scene.nursingHome.z]);

  useEffect(() => {
    if (simulation.engineering.walls.length === 0 && simulation.engineering.pumps.length === 0) {
      setSurrogatePreview(null);
      return;
    }
    let cancelled = false;
    const blueprint: EngineeringPlanBlueprint = {
      walls: simulation.engineering.walls.map((w) => w.points),
      pumps: simulation.engineering.pumps.map((p) => ({ x: p.x, z: p.z })),
      shelters: [],
    };
    const timer = window.setTimeout(() => {
      void predictInterventionDelta(
        simulation.scenarioId,
        blueprint,
        simulation.parameters,
        simulation.stormProfile,
      )
        .then((res) => {
          if (!cancelled) setSurrogatePreview(res);
        })
        .catch(() => {
          if (!cancelled) setSurrogatePreview(null);
        });
    }, 90);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    simulation.scenarioId,
    simulation.engineering.revision,
    simulation.engineering.walls,
    simulation.engineering.pumps,
    simulation.parameters,
    simulation.stormProfile,
  ]);

  const hotspots = useMemo<AiRiskHotspot[]>(
    () => detectSpatialRiskHotspots(simulation.scene, simulation.getState(), simulation.getEvacuationState()),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [simulation.scene, simulation.telemetry.stepCount, simulation.evacuationTelemetry.trappedElderly],
  );

  const registerCapture = useCallback((capture: () => string) => {
    captureRef.current = capture;
  }, []);

  const markGuideDone = useCallback((id: string) => {
    setGuideCompleted((current) => (current[id] ? current : { ...current, [id]: true }));
  }, []);

  const { telemetry, evacuationTelemetry } = simulation;
  const vulnerableLabel = getVulnerableLabel(simulation.scene.id);
  const alert = evacuationTelemetry.trappedElderly > 0
    ? { text: `${evacuationTelemetry.trappedElderly} 名${vulnerableLabel}受困`, tone: "danger" }
    : telemetry.nursingHomeDepth > 0.6
      ? { text: "重点区水深危险", tone: "danger" }
      : telemetry.nursingHomeDepth > 0.35
        ? { text: "重点区积水警戒", tone: "warning" }
        : null;

  useEffect(() => {
    if (simulation.engineering.revision > 0) markGuideDone("engineering");
  }, [simulation.engineering.revision, markGuideDone]);

  useEffect(() => {
    if (simulation.baselineMetrics) markGuideDone("baseline");
  }, [simulation.baselineMetrics, markGuideDone]);

  useEffect(() => {
    if (simulation.comparison) {
      markGuideDone("replay");
      soundscape.playChime("complete");
    }
  }, [simulation.comparison, markGuideDone]);

  const clearShowcaseTimers = useCallback(() => {
    showcaseTimersRef.current.forEach((timerId) => window.clearTimeout(timerId));
    showcaseTimersRef.current = [];
  }, []);

  const stopShowcase = useCallback(() => {
    showcaseTokenRef.current += 1;
    clearShowcaseTimers();
    setShowcaseNote(null);
    setShowcasePhase("idle");
  }, [clearShowcaseTimers]);

  useEffect(() => () => clearShowcaseTimers(), [clearShowcaseTimers]);

  const handleSelectCameraPreset = useCallback((id: CameraPresetId) => {
    setCameraPreset((current) => ({ id, seq: current.seq + 1 }));
    if (id === "cutaway") setShowCrossSection(true);
  }, []);

  const handleFocusPoint = useCallback((x: number, z: number) => {
    setFocusTarget((current) => ({ x, z, seq: (current?.seq ?? 0) + 1 }));
  }, []);

  useEffect(() => {
    if (showcasePhase !== "act4_replaying" || !simulation.comparison) return;
    setShowcasePhase("act5_done");
    markGuideDone("replay");
    handleSelectCameraPreset("focus");
    const exitTimer = window.setTimeout(() => {
      setShowcasePhase("idle");
    }, 5500);
    showcaseTimersRef.current.push(exitTimer);
  }, [handleSelectCameraPreset, markGuideDone, showcasePhase, simulation.comparison]);

  const applyAiBestPlan = useCallback(async () => {
    try {
      const strategies = await optimizer.run();
      if (strategies[0]) {
        simulation.applyPlan(strategies[0].plan);
        soundscape.playChime("deploy");
        markGuideDone("engineering");
      }
    } catch {
      // ignore cancelled run
    }
  }, [markGuideDone, optimizer, simulation]);

  const startShowcase = useCallback(() => {
    const token = ++showcaseTokenRef.current;
    clearShowcaseTimers();
    simulation.resetBaseline();
    setDrawerOpen(false);
    setGuideOpen(false);
    setAiOpen(false);
    setPreviewPlan(null);
    setShowcaseNote(null);
    setActiveTool("orbit");
    setVisualStyle("maquette");
    setLayers({ waterVelocity: true, residentField: false, vulnerableField: true });
    setShowHotspots(true);
    setShowCrossSection(false);
    handleSelectCameraPreset("focus");
    setShowcasePhase("act1_storm");

    let resolvedStrategies: AiStrategyOption[] | null = null;
    const optPromise = optimizer
      .run({ rainIntensityMmH: 135, runoffMultiplier: 5.6 })
      .then((res) => {
        resolvedStrategies = res;
        return res;
      })
      .catch(() => null);

    const scheduleTimer = (fn: () => void, ms: number) => {
      const id = window.setTimeout(fn, ms);
      showcaseTimersRef.current.push(id);
    };

    scheduleTimer(() => {
      if (showcaseTokenRef.current !== token) return;
      simulation.updateParameters({ rainIntensityMmH: 135, runoffMultiplier: 5.6 });
      simulation.setTimeScale(30);
      simulation.setRunning(true);
      markGuideDone("storm");
    }, 150);

    scheduleTimer(() => {
      if (showcaseTokenRef.current !== token) return;
      simulation.lockBaseline();
      markGuideDone("baseline");
      setShowCrossSection(true);
      handleSelectCameraPreset("cutaway");
      setShowcasePhase("act2_cutaway");
    }, 4200);

    scheduleTimer(() => {
      void (async () => {
        if (showcaseTokenRef.current !== token) return;
        handleSelectCameraPreset("aerial");
        setShowcasePhase("act3_ai_deploy");

        let chosenPlan: EngineeringPlanBlueprint;
        if (resolvedStrategies?.[0]) {
          chosenPlan = resolvedStrategies[0].plan;
        } else {
          setShowcaseNote("AI 正在后台并行仿真 7 套候选方案…");
          const timeoutPromise = new Promise<null>((resolve) => {
            const tid = window.setTimeout(() => resolve(null), 25000);
            showcaseTimersRef.current.push(tid);
          });
          const result = await Promise.race([optPromise, timeoutPromise]);
          if (showcaseTokenRef.current !== token) return;
          if (result?.[0]) {
            chosenPlan = result[0].plan;
            setShowcaseNote(null);
          } else {
            chosenPlan = RECOMMENDED_PLANS[simulation.scene.id];
            setShowcaseNote("寻优超时，已采用推荐模板防线继续演练");
          }
        }

        setPreviewPlan(chosenPlan);
        scheduleTimer(() => {
          if (showcaseTokenRef.current !== token) return;
          setPreviewPlan(null);
          simulation.applyPlan(chosenPlan);
          soundscape.playChime("deploy");
          markGuideDone("engineering");

          scheduleTimer(() => {
            if (showcaseTokenRef.current !== token) return;
            setShowcaseNote(null);
            setShowCrossSection(false);
            simulation.replayIntervention();
            setShowcasePhase("act4_replaying");
          }, 1600);
        }, 1400);
      })();
    }, 6400);
  }, [clearShowcaseTimers, handleSelectCameraPreset, markGuideDone, optimizer, simulation]);

  const handleSwitchScenario = useCallback((id: ScenarioId) => {
    stopShowcase();
    simulation.switchScenario(id);
    setHoverProbe(null);
    setCameraPreset((current) => ({ id: "aerial", seq: current.seq + 1 }));
  }, [simulation, stopShowcase]);

  const runBenchmark = useCallback(async () => {
    setBenchmarkRunning(true);
    try {
      setBenchmark(await runSolverBenchmark(simulation.scene, simulation.parameters));
    } finally {
      setBenchmarkRunning(false);
    }
  }, [simulation.scene, simulation.parameters]);

  const exportReport = useCallback(() => {
    downloadFloodReport({
      scene: simulation.scene,
      simState: simulation.getState(),
      parameters: simulation.parameters,
      telemetry: simulation.telemetry,
      evacuation: simulation.evacuationTelemetry,
      engineering: simulation.engineering,
      currentMetrics: simulation.currentMetrics,
      comparison: simulation.comparison,
      strategies: optimizer.strategies,
      hotspots,
      screenshot: captureRef.current(),
    });
  }, [hotspots, optimizer.strategies, simulation]);

  const handleExtremeStorm = () => {
    simulation.triggerExtremeStorm();
    markGuideDone("storm");
  };

  const handleLockBaseline = () => {
    simulation.lockBaseline();
    markGuideDone("baseline");
  };

  const openTechDrawer = () => {
    setDrawerOpen(true);
    setAiOpen(false);
    markGuideDone("kernel");
  };

  const handleExportReport = () => {
    exportReport();
    markGuideDone("kernel");
  };

  const handleToggleAudio = () => {
    setAudioEnabled(soundscape.toggle());
  };

  const handleSelectVisualStyle = (style: VisualStyleMode) => {
    setVisualStyle(style);
    markGuideDone("kernel");
  };

  // 键盘快捷键 K 一键呼出 AI 指挥官
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setAiOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const showComparison = Boolean((simulation.comparison || (simulation.comparisonRunning && simulation.baselineMetrics)) && simulation.baselineMetrics);

  const trackLiquidSheen = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    event.currentTarget.style.setProperty("--mx", `${event.clientX - rect.left}px`);
    event.currentTarget.style.setProperty("--my", `${event.clientY - rect.top}px`);
  }, []);

  const activeShowcaseInfo = showcasePhase !== "idle" ? SHOWCASE_META[showcasePhase] : null;

  return (
    <MotionConfig reducedMotion="user">
      <main className="app-shell" data-visual-style={visualStyle}>
        <Scene3D
          scene={simulation.scene}
          getState={simulation.getState}
          getEvacuationState={simulation.getEvacuationState}
          layers={layers}
          visualStyle={visualStyle}
          hudsVisible={hudsVisible}
          aiOpen={aiOpen}
          engineering={simulation.engineering}
          previewPlan={previewPlan}
          hotspots={hotspots}
          showHotspots={showHotspots}
          showCrossSection={showCrossSection}
          crossSectionZ={crossSectionZ}
          focusTarget={focusTarget}
          activeTool={activeTool}
          cameraPreset={cameraPreset}
          onAddWall={simulation.addWall}
          onAddPump={simulation.addPump}
          onAddShelter={simulation.addShelter}
          onHoverProbe={setHoverProbe}
          onFocusHotspot={(hs) => handleFocusPoint(hs.x, hs.z)}
          registerCapture={registerCapture}
          rainIntensity={simulation.parameters.rainIntensityMmH}
          drainageEfficiency={simulation.parameters.drainageEfficiency}
          running={simulation.running}
          onFps={simulation.reportFps}
        />

        <motion.header
          className="topbar liquid-glass vellum-sheen"
          onPointerMove={trackLiquidSheen}
          initial={{ opacity: 0, y: -12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.42, ease: [0.22, 1, 0.36, 1] }}
        >
          <div className="topbar-left">
            <div className="brand">
              <div className="brand-mark"><Shield size={19} strokeWidth={1.8} /></div>
              <h1>洪盾 <span>FloodTwin</span></h1>
            </div>
            <div className="scenario-tabs" aria-label="防灾场景切换">
              {SCENARIO_PRESETS.map((scenario) => {
                const active = simulation.scenarioId === scenario.id;
                return (
                  <button
                    key={scenario.id}
                    type="button"
                    className={active ? "active" : ""}
                    onClick={() => handleSwitchScenario(scenario.id)}
                    aria-pressed={active}
                    title={scenario.name}
                  >
                    {active && <motion.span layoutId="scenario-pill" className="segment-pill" transition={springPill} />}
                    <span className="segment-label">{scenario.shortName}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="topbar-center">
            <AnimatePresence mode="wait" initial={false}>
              {activeShowcaseInfo ? (
                <motion.span
                  key={`showcase-${showcasePhase}`}
                  className="situation-pill showcase"
                  role="status"
                  initial={{ opacity: 0, scale: 0.94 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.94 }}
                  transition={{ duration: 0.18 }}
                >
                  <Film size={13} />
                  {activeShowcaseInfo.badge}
                </motion.span>
              ) : alert ? (
                <motion.span
                  key={alert.text}
                  className={`situation-pill ${alert.tone}`}
                  role="status"
                  initial={{ opacity: 0, scale: 0.94 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.94 }}
                  transition={{ duration: 0.18 }}
                >
                  <i />{alert.text}
                </motion.span>
              ) : (
                <motion.span
                  key="clock"
                  className="sim-time"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.18 }}
                >
                  <Clock3 size={14} />T+ {formatSimulationTime(telemetry.simulationTime)}
                </motion.span>
              )}
            </AnimatePresence>
          </div>

          <div className="topbar-actions">
            <motion.button
              id="open-ai-commander"
              type="button"
              className={`topbar-button ai-topbar-button ${aiOpen ? "active" : ""}`}
              onClick={() => {
                setAiOpen((prev) => !prev);
                setGuideOpen(false);
              }}
              aria-pressed={aiOpen}
              title="洪盾 AI 应急指挥智能体（Ctrl+K）"
              whileTap={{ scale: 0.96 }}
            >
              <Bot size={15} />
              <span>AI 指挥官</span>
              <i className="ai-live-dot" />
            </motion.button>

            <motion.button
              id="run-showcase"
              type="button"
              className={`topbar-button showcase-button ${showcasePhase !== "idle" ? "active" : ""}`}
              onClick={showcasePhase !== "idle" ? stopShowcase : startShowcase}
              aria-pressed={showcasePhase !== "idle"}
              title={showcasePhase !== "idle" ? "停止路演导播" : "一键启动 5 幕电影级自动运镜与 AI 减灾复演大片"}
              whileTap={{ scale: 0.96 }}
            >
              {showcasePhase !== "idle" ? <Square size={13} fill="currentColor" /> : <Sparkles size={14} />}
              <span>{showcasePhase !== "idle" ? "停止演练" : "一键演练"}</span>
            </motion.button>

            <motion.button id="open-tech-drawer" type="button" className="topbar-button" onClick={openTechDrawer} whileTap={{ scale: 0.96 }}>
              <ScanLine size={15} /><span>算法内核</span>
            </motion.button>

            <motion.button id="export-report" type="button" className="topbar-button" onClick={handleExportReport} whileTap={{ scale: 0.96 }}>
              <Download size={15} /><span>导出报告</span>
            </motion.button>

            <motion.button
              id="toggle-soundscape"
              type="button"
              className="topbar-icon"
              onClick={handleToggleAudio}
              aria-pressed={audioEnabled}
              aria-label={audioEnabled ? "关闭风暴声效" : "开启风暴环境声效"}
              title={audioEnabled ? "关闭风暴声效" : "开启 WebAudio 实时雨声与雷暴声效"}
              whileTap={{ scale: 0.94 }}
            >
              {audioEnabled ? <Volume2 size={16} /> : <VolumeX size={16} />}
            </motion.button>

            <motion.button
              id="toggle-hud-panels"
              type="button"
              className="topbar-icon"
              onClick={() => setHudsVisible((visible) => !visible)}
              aria-pressed={!hudsVisible}
              aria-label={hudsVisible ? "收起两侧面板" : "显示两侧面板"}
              title={hudsVisible ? "纯净全屏沙盘" : "展开两侧面板"}
              whileTap={{ scale: 0.94 }}
            >
              {hudsVisible ? <PanelLeftClose size={17} /> : <PanelLeftOpen size={17} />}
            </motion.button>

            <motion.button
              id="open-guide"
              type="button"
              className="topbar-icon"
              onClick={() => setGuideOpen((open) => !open)}
              aria-pressed={guideOpen}
              aria-label="打开操作说明"
              title="评委 5 步体验指引"
              whileTap={{ scale: 0.94 }}
            >
              <CircleHelp size={17} />
            </motion.button>
          </div>
        </motion.header>

        <GuideOverlay open={guideOpen} completed={guideCompleted} onDismiss={() => setGuideOpen(false)} />

        <div className="ai-commander-anchor"><AiCommanderModal
          open={aiOpen}
          onClose={() => {
            setAiOpen(false);
            setPreviewPlan(null);
          }}
          scene={simulation.scene}
          simState={simulation.getState()}
          evacuationState={simulation.getEvacuationState()}
          telemetry={telemetry}
          evacuation={evacuationTelemetry}
          parameters={simulation.parameters}
          stormProfile={simulation.stormProfile}
          engineering={simulation.engineering}
          comparison={simulation.comparison}
          visualStyle={visualStyle}
          layers={layers}
          hotspots={hotspots}
          showHotspots={showHotspots}
          showCrossSection={showCrossSection}
          strategies={optimizer.strategies}
          allCandidates={optimizer.all}
          screeningInfo={optimizer.screeningInfo}
          optimizerStatus={optimizer.status}
          optimizerProgress={optimizer.progress}
          onRequestOptimization={optimizer.run}
          onSwitchScenario={handleSwitchScenario}
          onUpdateParameters={simulation.updateParameters}
          onSetStormProfile={simulation.setStormProfile}
          onSetTimeScale={simulation.setTimeScale}
          onSetRunning={simulation.setRunning}
          onApplyPlan={(plan) => {
            simulation.applyPlan(plan);
            soundscape.playChime("deploy");
          }}
          onPreviewPlan={setPreviewPlan}
          onClearEngineering={simulation.clearEngineering}
          onLockBaseline={handleLockBaseline}
          onReplayIntervention={simulation.replayIntervention}
          onStartShowcase={startShowcase}
          onSetVisualStyle={handleSelectVisualStyle}
          onSetLayers={setLayers}
          onSelectCameraPreset={handleSelectCameraPreset}
          onFocusPoint={handleFocusPoint}
          onSetShowHotspots={setShowHotspots}
          onSetShowCrossSection={setShowCrossSection}
        /></div>

        <div className={`hud-layer ${hudsVisible ? "" : "collapsed"} ${drawerOpen || guideOpen ? "right-obscured" : ""}`}>
          <ControlHUD
            parameters={simulation.parameters}
            onParametersChange={simulation.updateParameters}
            stormProfile={simulation.stormProfile}
            onStormProfileChange={simulation.setStormProfile}
            running={simulation.running}
            onRunningChange={simulation.setRunning}
            onReset={simulation.reset}
            onExtremeStorm={handleExtremeStorm}
            timeScale={simulation.timeScale}
            onTimeScaleChange={simulation.setTimeScale}
            activeTool={activeTool}
            onToolChange={setActiveTool}
            engineering={simulation.engineering}
            onApplyRecommended={() => void applyAiBestPlan()}
            onOpenAiOptimizer={() => setAiOpen(true)}
            onClearEngineering={simulation.clearEngineering}
            baselineMetrics={simulation.baselineMetrics}
            comparisonRunning={simulation.comparisonRunning}
            onLockBaseline={handleLockBaseline}
            onResetBaseline={simulation.resetBaseline}
            onReplayIntervention={simulation.replayIntervention}
            backend={simulation.backend}
            onBackendChange={(backend) => void simulation.selectBackend(backend)}
            webgpuAvailable={simulation.webgpuAvailable}
            switching={simulation.switching}
            backendNotice={simulation.backendNotice}
            drainCount={simulation.scene.drains.length}
            layers={layers}
            onLayersChange={setLayers}
            fps={simulation.fps}
            stepMs={simulation.stepMs}
            vulnerableLabel={vulnerableLabel}
            optimizing={optimizer.status === "running"}
            optimizerProgress={optimizer.progress}
            surrogatePreview={surrogatePreview}
          />
          <TelemetryHUD
            telemetry={telemetry}
            evacuation={evacuationTelemetry}
            history={simulation.history}
            baselineHistory={simulation.baselineHistory}
            focusLabel={simulation.scene.nursingHome.name}
            vulnerableLabel={vulnerableLabel}
          />
        </div>

        <AnimatePresence>
          {activeShowcaseInfo && !showComparison && (
            <div className="director-anchor"><motion.div
              className="director-bar liquid-glass"
              role="status"
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 12 }}
              transition={{ type: "spring", stiffness: 360, damping: 30 }}
            >
              <div className="director-progress">
                {[1, 2, 3, 4, 5].map((idx) => (
                  <i key={idx} className={idx <= activeShowcaseInfo.step ? "done" : ""} />
                ))}
              </div>
              <div className="director-content">
                <span className="director-badge">{activeShowcaseInfo.badge}</span>
                <strong>{activeShowcaseInfo.title}</strong>
                <small>{showcaseNote ?? activeShowcaseInfo.subtitle}</small>
              </div>
            </motion.div></div>
          )}
        </AnimatePresence>

        <div className="comparison-anchor">
          <AnimatePresence>
            {showComparison && simulation.baselineMetrics && (
              <ComparisonCard
                comparison={simulation.comparison}
                baseline={simulation.baselineMetrics}
                current={simulation.currentMetrics}
                running={simulation.comparisonRunning}
                onClose={simulation.dismissComparison}
                vulnerableLabel={vulnerableLabel}
              />
            )}
          </AnimatePresence>
        </div>

        <div className="hydraulic-profile-anchor">
          {showCrossSection && !activeShowcaseInfo && !showComparison && !aiOpen && (
            <HydraulicProfileBar
              key="hydraulic-profile-bar"
              open={showCrossSection}
              scene={simulation.scene}
              simState={simulation.getState()}
              engineering={simulation.engineering}
              sliceZ={crossSectionZ}
              onSliceZChange={setCrossSectionZ}
              onClose={() => setShowCrossSection(false)}
            />
          )}
        </div>

        <div className="tool-dock-anchor">
          <motion.div
            className="tool-dock liquid-glass vellum-sheen"
            aria-label="三维布防与测绘视图工具坞"
            onPointerMove={trackLiquidSheen}
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.44, delay: 0.08, ease: [0.22, 1, 0.36, 1] }}
          >
            <div className="dock-tools">
              {dockTools.map((tool) => {
                const active = activeTool === tool.id;
                return (
                  <motion.button
                    key={tool.id}
                    id={`tool-${tool.id}`}
                    type="button"
                    className={active ? "active" : ""}
                    onClick={() => setActiveTool(tool.id)}
                    aria-pressed={active}
                    whileHover={{ y: -1.5 }}
                    whileTap={{ scale: 0.96 }}
                  >
                    {active && <motion.span layoutId="dock-active-pill" className="dock-active-pill" transition={springPill} />}
                    <span className="dock-label"><tool.icon size={15} /><span>{tool.label}</span></span>
                  </motion.button>
                );
              })}
            </div>

            <div className="dock-separator" />

            <div className="camera-presets" aria-label="视角预设">
              {cameraPresets.map((preset) => {
                const active = cameraPreset.id === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    className={active ? "active" : ""}
                    onClick={() => handleSelectCameraPreset(preset.id)}
                    aria-pressed={active}
                  >
                    {active && <motion.span layoutId="camera-pill" className="segment-pill" transition={springPill} />}
                    <span className="segment-label">{preset.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="dock-separator" />

            <div className="camera-presets style-presets" aria-label="沙盘渲染风格切换">
              {stylePresets.map((mode) => {
                const active = visualStyle === mode.id;
                return (
                  <button
                    key={mode.id}
                    id={`style-${mode.id}`}
                    type="button"
                    className={active ? "active" : ""}
                    onClick={() => handleSelectVisualStyle(mode.id)}
                    aria-pressed={active}
                    title={mode.hint}
                  >
                    {active && <motion.span layoutId="style-pill" className="segment-pill" transition={springPill} />}
                    <span className="segment-label">{mode.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="dock-separator" />

            <div className="dock-overlays" aria-label="透视监测图层">
              <button
                id="toggle-cross-section"
                type="button"
                className={showCrossSection ? "active" : ""}
                onClick={() => setShowCrossSection((v) => !v)}
                aria-pressed={showCrossSection}
                title="开启/关闭 重点防护区实时水力纵断面激光仪"
              >
                <Layers size={13} /><span>断面</span>
              </button>
              <button
                id="toggle-ai-hotspots"
                type="button"
                className={showHotspots ? "active" : ""}
                onClick={() => setShowHotspots((v) => !v)}
                aria-pressed={showHotspots}
                title="开启/关闭 AI 空间风险病灶三维浮标"
              >
                <Radar size={13} /><span>病灶</span>
              </button>
            </div>

            <div className="dock-separator dock-hint-sep" />
            <span className={`dock-hint ${hoverProbe ? "is-probe" : ""}`}>
              {hoverProbe
                ? `高程 ${hoverProbe.elevation.toFixed(2)}m · 深 ${hoverProbe.depth.toFixed(2)}m · 速 ${hoverProbe.velocity.toFixed(2)}m/s`
                : activeTool === "orbit"
                  ? "左旋转 · 中键平移"
                  : "左施工 · 右旋/中移"}
            </span>

            <div className="dock-separator dock-scale-sep" />
            <div className="water-scale" aria-label="水深颜色标尺"><span>0</span><i /><span>0.35</span><span>0.60m+</span></div>
          </motion.div>
        </div>

        <TechDrawer
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          layers={layers}
          onLayersChange={setLayers}
          onRunBenchmark={() => void runBenchmark()}
          benchmark={benchmark}
          benchmarkRunning={benchmarkRunning}
          parameters={simulation.parameters}
          telemetry={telemetry}
          cellSize={simulation.scene.grid.cellSize}
          webgpuAvailable={simulation.webgpuAvailable}
          vulnerableLabel={vulnerableLabel}
          scene={simulation.scene}
          stormProfile={simulation.stormProfile}
        />
      </main>
    </MotionConfig>
  );
}
