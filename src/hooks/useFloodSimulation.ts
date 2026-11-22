import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  addMobilePump,
  addSandbagWall,
  addTemporaryShelter,
  applyCustomEngineeringPlan,
  applyRecommendedPlan,
  clearEngineering,
  createEngineeringStore,
} from "../engine/engineeringTools";
import { EvacuationSolver } from "../engine/evacuationSolver";
import { createScenario } from "../engine/scenarios";
import { calculateTelemetry, CpuSweSolver, WebGpuSweSolver } from "../engine/sweSolver";
import {
  DEFAULT_SIMULATION_PARAMETERS,
  type ComparisonResult,
  type ComputeBackend,
  type EngineeringPlanBlueprint,
  type EngineeringState,
  type EvacuationState,
  type EvacuationTelemetry,
  type Point2,
  type RealtimeTelemetry,
  type RunMetrics,
  type ScenarioId,
  type SimulationParameters,
  type SimulationState,
  type StormProfile,
  type SweSolver,
  type TelemetrySample,
} from "../engine/types";

const HISTORY_LIMIT = 80;

function computeChicagoRainMmH(simTime: number): number {
  // 芝加哥设计暴雨过程：240s 周期，峰现系数 r=0.38（91.2s 达 148 mm/h 暴雨主峰）
  const duration = 240;
  const r = 0.38;
  const peakTime = duration * r;
  const t = simTime % duration;
  const raw =
    t <= peakTime
      ? Math.pow(1 - (peakTime - t) / peakTime, 1.45)
      : Math.pow(Math.max(0, 1 - (t - peakTime) / (duration - peakTime)), 1.75);
  return Math.round(28 + raw * 120);
}

function createSample(water: RealtimeTelemetry, evacuation: EvacuationTelemetry): TelemetrySample {
  return {
    time: water.simulationTime,
    maxDepth: water.maxDepth,
    nursingHomeDepth: water.nursingHomeDepth,
    safeCount: evacuation.safe,
    trappedCount: evacuation.trapped,
    trappedElderlyCount: evacuation.trappedElderly,
  };
}

function trackMetrics(previous: RunMetrics | null, water: RealtimeTelemetry, evacuation: EvacuationTelemetry): RunMetrics {
  return {
    peakTrapped: Math.max(previous?.peakTrapped ?? 0, evacuation.peakTrapped, evacuation.trapped),
    peakTrappedElderly: Math.max(previous?.peakTrappedElderly ?? 0, evacuation.peakTrappedElderly, evacuation.trappedElderly),
    focusPeakDepth: Math.max(previous?.focusPeakDepth ?? 0, water.nursingHomeDepth),
    maxDangerCoverage: Math.max(previous?.maxDangerCoverage ?? 0, water.dangerCoverage),
    evacuationCompletion: evacuation.completion,
    simulationTime: water.simulationTime,
  };
}

export function useFloodSimulation() {
  const [scene, setScene] = useState(() => createScenario("old-town-care-home"));
  const cpuSolver = useMemo(() => new CpuSweSolver(scene), [scene]);
  const evacuation = useMemo(() => new EvacuationSolver(scene, 360), [scene]);
  const engineeringStore = useMemo(() => createEngineeringStore(scene), [scene]);
  const solverRef = useRef<SweSolver>(cpuSolver);
  const evacuationRef = useRef(evacuation);
  if (solverRef.current.state.terrain !== scene.terrain) solverRef.current = cpuSolver;
  evacuationRef.current = evacuation;
  const gpuRef = useRef<WebGpuSweSolver | null>(null);
  const mountedRef = useRef(true);
  const runningRef = useRef(true);
  const switchingRef = useRef(false);
  const inFlightRef = useRef<Promise<void> | null>(null);
  const switchVersionRef = useRef(0);
  const comparisonRunningRef = useRef(false);
  const comparisonTargetRef = useRef(0);
  const baselineRef = useRef<{
    metrics: RunMetrics;
    parameters: SimulationParameters;
    timeScale: number;
    stormProfile: StormProfile;
    history: TelemetrySample[];
  } | null>(null);
  const runMetricsRef = useRef<RunMetrics>(trackMetrics(null, calculateTelemetry(scene, cpuSolver.state), evacuation.telemetry));
  const [backend, setBackend] = useState<ComputeBackend>("cpu");
  const [webgpuAvailable, setWebgpuAvailable] = useState(() => Boolean(typeof navigator !== "undefined" && navigator.gpu));
  const [switching, setSwitching] = useState(false);
  const [backendNotice, setBackendNotice] = useState<string | null>(null);
  const [running, setRunningState] = useState(true);
  const [timeScale, setTimeScaleState] = useState(4);
  const [stormProfile, setStormProfileState] = useState<StormProfile>("constant");
  const stormProfileRef = useRef<StormProfile>("constant");
  const [parameters, setParameters] = useState<SimulationParameters>({ ...DEFAULT_SIMULATION_PARAMETERS });
  const parametersRef = useRef(parameters);
  const timeScaleRef = useRef(timeScale);
  const [telemetry, setTelemetry] = useState<RealtimeTelemetry>(() => calculateTelemetry(scene, cpuSolver.state));
  const [evacuationTelemetry, setEvacuationTelemetry] = useState<EvacuationTelemetry>(() => ({ ...evacuation.telemetry }));
  const [engineering, setEngineering] = useState<EngineeringState>(() => ({ ...engineeringStore.state }));
  const [history, setHistory] = useState<TelemetrySample[]>([createSample(telemetry, evacuation.telemetry)]);
  const historyRef = useRef<TelemetrySample[]>(history);
  const [baselineHistory, setBaselineHistory] = useState<TelemetrySample[] | null>(null);
  const [currentMetrics, setCurrentMetrics] = useState<RunMetrics>(runMetricsRef.current);
  const [baselineMetrics, setBaselineMetrics] = useState<RunMetrics | null>(null);
  const [comparison, setComparison] = useState<ComparisonResult | null>(null);
  const [comparisonRunning, setComparisonRunning] = useState(false);
  const [fps, setFps] = useState(60);
  const [stepMs, setStepMs] = useState(0);

  runningRef.current = running;
  parametersRef.current = parameters;
  timeScaleRef.current = timeScale;
  stormProfileRef.current = stormProfile;
  historyRef.current = history;

  const getState = useCallback((): SimulationState => solverRef.current.state, []);
  const getEvacuationState = useCallback((): EvacuationState => evacuationRef.current.state, []);

  const sampleTelemetry = useCallback(() => {
    const next = calculateTelemetry(scene, solverRef.current.state);
    const nextEvacuation = { ...evacuationRef.current.telemetry };
    const metrics = trackMetrics(runMetricsRef.current, next, nextEvacuation);
    runMetricsRef.current = metrics;
    setTelemetry(next);
    setEvacuationTelemetry(nextEvacuation);
    setCurrentMetrics(metrics);
    setStepMs(solverRef.current.lastStepMs);
    setHistory((current) => {
      const updated = [...current, createSample(next, nextEvacuation)].slice(-HISTORY_LIMIT);
      historyRef.current = updated;
      return updated;
    });
    if (stormProfileRef.current === "chicago-peak") {
      const chicagoRain = computeChicagoRainMmH(next.simulationTime);
      setParameters((curr) => (curr.rainIntensityMmH === chicagoRain ? curr : { ...curr, rainIntensityMmH: chicagoRain, runoffMultiplier: chicagoRain >= 100 ? 5.6 : 3.8 }));
    }
    const baseline = baselineRef.current;
    if (comparisonRunningRef.current && baseline && next.simulationTime >= comparisonTargetRef.current) {
      comparisonRunningRef.current = false;
      setComparisonRunning(false);
      setComparison({ baseline: baseline.metrics, intervention: metrics, parameters: baseline.parameters, timeScale: baseline.timeScale });
      setRunningState(false);
      runningRef.current = false;
    }
  }, [scene]);

  const fallbackToCpu = useCallback((message: string, silent = false) => {
    if (!mountedRef.current) return;
    const previous = solverRef.current;
    cpuSolver.loadState(previous.state);
    solverRef.current = cpuSolver;
    gpuRef.current?.dispose();
    gpuRef.current = null;
    setBackend("cpu");
    setWebgpuAvailable(false);
    setBackendNotice(silent ? null : `已平滑切换至 CPU 求解器：${message}`);
    setSwitching(false);
    switchingRef.current = false;
    setTelemetry(calculateTelemetry(scene, cpuSolver.state));
  }, [cpuSolver, scene]);

  const selectBackend = useCallback(async (target: ComputeBackend, autoProbe = false) => {
    const request = ++switchVersionRef.current;
    switchingRef.current = true;
    setSwitching(true);
    try {
      let targetSolver: SweSolver = cpuSolver;
      if (target === "webgpu") {
        if (!navigator.gpu) throw new Error("当前浏览器不支持 WebGPU");
        if (!gpuRef.current) {
          const created = await WebGpuSweSolver.create(scene, (msg) => fallbackToCpu(msg, false));
          if (!mountedRef.current) {
            created.dispose();
            return;
          }
          gpuRef.current = created;
        }
        targetSolver = gpuRef.current;
      }
      if (inFlightRef.current) await inFlightRef.current.catch(() => undefined);
      if (request !== switchVersionRef.current || !mountedRef.current) return;
      const currentSolver = solverRef.current;
      if (target === "cpu" && currentSolver.backend === "webgpu") await currentSolver.syncFullState?.();
      if (request !== switchVersionRef.current || !mountedRef.current) return;
      if (currentSolver.backend !== target) {
        targetSolver.loadState(currentSolver.state);
        solverRef.current = targetSolver;
        setBackend(target);
        setStepMs(targetSolver.lastStepMs);
      }
      setBackendNotice(null);
      setWebgpuAvailable(Boolean(gpuRef.current));
    } catch (error) {
      if (request === switchVersionRef.current && mountedRef.current) {
        cpuSolver.loadState(solverRef.current.state);
        solverRef.current = cpuSolver;
        setBackend("cpu");
        setWebgpuAvailable(false);
        // 首次自动探测时不弹出刺眼黄色报错框，保持界面优雅专业
        if (!autoProbe) {
          setBackendNotice(`当前设备未启用 WebGPU 适配器（${error instanceof Error ? error.message : "不可用"}），已由 CPU TypedArray 高精度引擎接管`);
        }
      }
    } finally {
      if (request === switchVersionRef.current && mountedRef.current) {
        switchingRef.current = false;
        setSwitching(false);
      }
    }
  }, [cpuSolver, fallbackToCpu, scene]);

  const updateParameters = useCallback((patch: Partial<SimulationParameters>) => {
    if (patch.rainIntensityMmH !== undefined && stormProfileRef.current === "chicago-peak") {
      stormProfileRef.current = "constant";
      setStormProfileState("constant");
    }
    setParameters((current) => ({ ...current, ...patch }));
  }, []);

  const setStormProfile = useCallback((profile: StormProfile) => {
    stormProfileRef.current = profile;
    setStormProfileState(profile);
    if (profile === "chicago-peak") {
      const initRain = computeChicagoRainMmH(solverRef.current.state.time);
      setParameters((current) => ({ ...current, rainIntensityMmH: initRain, runoffMultiplier: 5.2 }));
    }
  }, []);

  const setRunning = useCallback((value: boolean) => {
    runningRef.current = value;
    setRunningState(value);
  }, []);

  const setTimeScale = useCallback((value: number) => {
    timeScaleRef.current = value;
    setTimeScaleState(value);
  }, []);

  const resetRuntime = useCallback(() => {
    const targetSolver = solverRef.current;
    const targetEvacuation = evacuationRef.current;
    targetSolver.reset();
    targetEvacuation.reset();
    const next = calculateTelemetry(scene, targetSolver.state);
    const nextEvacuation = { ...targetEvacuation.telemetry };
    const metrics = trackMetrics(null, next, nextEvacuation);
    runMetricsRef.current = metrics;
    setTelemetry(next);
    setEvacuationTelemetry(nextEvacuation);
    setCurrentMetrics(metrics);
    setStepMs(0);
    setHistory([createSample(next, nextEvacuation)]);
  }, [scene]);

  const reset = useCallback(() => {
    setRunning(false);
    comparisonRunningRef.current = false;
    setComparisonRunning(false);
    if (inFlightRef.current) void inFlightRef.current.finally(resetRuntime);
    else resetRuntime();
  }, [resetRuntime, setRunning]);

  const triggerExtremeStorm = useCallback(() => {
    stormProfileRef.current = "constant";
    setStormProfileState("constant");
    updateParameters({ rainIntensityMmH: 120, runoffMultiplier: 5.5 });
    setTimeScale(12);
    setRunning(true);
  }, [setRunning, setTimeScale, updateParameters]);

  const commitEngineering = useCallback(() => {
    solverRef.current.syncTerrainAndDrains();
    evacuationRef.current.syncEnvironment();
    setEngineering({
      ...engineeringStore.state,
      walls: [...engineeringStore.state.walls],
      pumps: [...engineeringStore.state.pumps],
      temporaryShelters: [...engineeringStore.state.temporaryShelters],
    });
  }, [engineeringStore]);

  const addWall = useCallback((points: Point2[]) => {
    addSandbagWall(scene, engineeringStore, points);
    commitEngineering();
  }, [commitEngineering, engineeringStore, scene]);

  const addPump = useCallback((point: Point2) => {
    addMobilePump(scene, engineeringStore, point);
    commitEngineering();
  }, [commitEngineering, engineeringStore, scene]);

  const addShelter = useCallback((point: Point2) => {
    addTemporaryShelter(scene, engineeringStore, point);
    commitEngineering();
  }, [commitEngineering, engineeringStore, scene]);

  const clearEngineeringAction = useCallback(() => {
    clearEngineering(scene, engineeringStore);
    commitEngineering();
  }, [commitEngineering, engineeringStore, scene]);

  const applyRecommendedAction = useCallback(() => {
    applyRecommendedPlan(scene, engineeringStore);
    commitEngineering();
  }, [commitEngineering, engineeringStore, scene]);

  const applyPlanAction = useCallback((plan: EngineeringPlanBlueprint) => {
    applyCustomEngineeringPlan(scene, engineeringStore, plan);
    commitEngineering();
  }, [commitEngineering, engineeringStore, scene]);

  const lockBaseline = useCallback(() => {
    const metrics = { ...runMetricsRef.current };
    const snapHistory = [...historyRef.current];
    baselineRef.current = {
      metrics,
      parameters: { ...parametersRef.current },
      timeScale: timeScaleRef.current,
      stormProfile: stormProfileRef.current,
      history: snapHistory,
    };
    setBaselineMetrics(metrics);
    setBaselineHistory(snapHistory);
    setComparison(null);
  }, []);

  const resetBaseline = useCallback(() => {
    clearEngineering(scene, engineeringStore);
    commitEngineering();
    baselineRef.current = null;
    setBaselineMetrics(null);
    setBaselineHistory(null);
    setComparison(null);
    reset();
  }, [commitEngineering, engineeringStore, reset, scene]);

  const replayIntervention = useCallback(() => {
    const baseline = baselineRef.current;
    if (!baseline) {
      setBackendNotice("请先锁定无干预基准，再进行同参数复演对比");
      return;
    }
    setRunning(false);
    comparisonTargetRef.current = Math.max(180, baseline.metrics.simulationTime);
    setComparison(null);
    stormProfileRef.current = baseline.stormProfile;
    setStormProfileState(baseline.stormProfile);
    parametersRef.current = { ...baseline.parameters };
    timeScaleRef.current = baseline.timeScale;
    setParameters({ ...baseline.parameters });
    setTimeScale(baseline.timeScale);
    const restart = () => {
      comparisonRunningRef.current = true;
      setComparisonRunning(true);
      resetRuntime();
      setRunning(true);
    };
    if (inFlightRef.current) inFlightRef.current.then(restart, restart);
    else restart();
  }, [resetRuntime, setRunning, setTimeScale]);

  const dismissComparison = useCallback(() => {
    comparisonRunningRef.current = false;
    setComparisonRunning(false);
    setComparison(null);
  }, []);

  const switchScenario = useCallback((id: ScenarioId) => {
    if (id === scene.id) return;
    switchVersionRef.current += 1;
    comparisonRunningRef.current = false;
    baselineRef.current = null;
    setComparisonRunning(false);
    setComparison(null);
    setBaselineMetrics(null);
    setBaselineHistory(null);
    setScene(createScenario(id));
    setBackend("cpu");
    setBackendNotice(null);
    stormProfileRef.current = "constant";
    setStormProfileState("constant");
    setParameters({ ...DEFAULT_SIMULATION_PARAMETERS });
    setTimeScale(4);
    setRunning(true);
    setStepMs(0);
  }, [scene.id, setRunning, setTimeScale]);

  useEffect(() => {
    const next = calculateTelemetry(scene, cpuSolver.state);
    const nextEvacuation = { ...evacuation.telemetry };
    const metrics = trackMetrics(null, next, nextEvacuation);
    runMetricsRef.current = metrics;
    setTelemetry(next);
    setEvacuationTelemetry(nextEvacuation);
    setCurrentMetrics(metrics);
    setEngineering({ ...engineeringStore.state });
    setHistory([createSample(next, nextEvacuation)]);
  }, [cpuSolver, engineeringStore, evacuation, scene]);

  useEffect(() => () => evacuation.dispose(), [evacuation]);

  useEffect(() => {
    mountedRef.current = true;
    if (typeof navigator !== "undefined" && navigator.gpu) void selectBackend("webgpu", true);
    return () => {
      mountedRef.current = false;
      switchVersionRef.current += 1;
      gpuRef.current?.dispose();
      gpuRef.current = null;
      cpuSolver.dispose();
    };
  }, [cpuSolver, selectBackend]);

  useEffect(() => {
    let animationFrame = 0;
    let previousTime = performance.now();
    let previousSample = 0;
    let cancelled = false;
    const frame = (now: number) => {
      const realDelta = Math.min(0.05, Math.max(0, (now - previousTime) / 1000));
      previousTime = now;
      if (runningRef.current && !switchingRef.current && !inFlightRef.current) {
        const activeSolver = solverRef.current;
        const activeEvacuation = evacuationRef.current;
        const dt = Math.min(1.2, realDelta * timeScaleRef.current);
        const operation = activeSolver.step(dt, parametersRef.current);
        inFlightRef.current = operation;
        void operation.then(() => {
          if (cancelled) return;
          activeEvacuation.step(dt, activeSolver.state, parametersRef.current);
          if (now - previousSample < 180) return;
          previousSample = now;
          sampleTelemetry();
        }).catch((error: unknown) => {
          if (cancelled) return;
          const message = error instanceof Error ? error.message : "计算设备异常";
          if (activeSolver.backend === "webgpu") fallbackToCpu(message);
          else {
            setRunning(false);
            setBackendNotice(`仿真已暂停：${message}`);
          }
        }).finally(() => {
          if (inFlightRef.current === operation) inFlightRef.current = null;
        });
      }
      animationFrame = requestAnimationFrame(frame);
    };
    animationFrame = requestAnimationFrame(frame);
    return () => {
      cancelled = true;
      cancelAnimationFrame(animationFrame);
    };
  }, [fallbackToCpu, sampleTelemetry, setRunning]);

  const reportFps = useCallback((value: number) => setFps(value), []);

  return {
    scene,
    scenarioId: scene.id,
    switchScenario,
    getState,
    getEvacuationState,
    parameters,
    updateParameters,
    stormProfile,
    setStormProfile,
    running,
    setRunning,
    reset,
    triggerExtremeStorm,
    timeScale,
    setTimeScale,
    telemetry,
    evacuationTelemetry,
    engineering,
    addWall,
    addPump,
    addShelter,
    clearEngineering: clearEngineeringAction,
    applyRecommended: applyRecommendedAction,
    applyPlan: applyPlanAction,
    currentMetrics,
    baselineMetrics,
    baselineHistory,
    comparison,
    comparisonRunning,
    lockBaseline,
    resetBaseline,
    replayIntervention,
    dismissComparison,
    history,
    backend,
    selectBackend: (target: ComputeBackend) => selectBackend(target, false),
    webgpuAvailable,
    switching,
    backendNotice,
    fps,
    stepMs,
    reportFps,
  };
}
