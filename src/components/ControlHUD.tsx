import { useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertTriangle,
  Bot,
  CloudLightning,
  CloudRain,
  Cpu,
  Gauge,
  Layers3,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Settings2,
  Sparkles,
  Trash2,
  Waves,
  Zap,
} from "lucide-react";
import { getEngineeringSummary } from "../engine/engineeringTools";
import type { SurrogateInterventionPreview } from "../engine/floodSurrogate";
import type {
  ComputeBackend,
  EngineeringState,
  EngineeringTool,
  LayerVisibility,
  RunMetrics,
  SimulationParameters,
  StormProfile,
} from "../engine/types";

interface ControlHUDProps {
  parameters: SimulationParameters;
  onParametersChange: (patch: Partial<SimulationParameters>) => void;
  stormProfile: StormProfile;
  onStormProfileChange: (profile: StormProfile) => void;
  running: boolean;
  onRunningChange: (running: boolean) => void;
  onReset: () => void;
  onExtremeStorm: () => void;
  timeScale: number;
  onTimeScaleChange: (scale: number) => void;
  activeTool: EngineeringTool;
  onToolChange: (tool: EngineeringTool) => void;
  engineering: EngineeringState;
  onApplyRecommended: () => void;
  onOpenAiOptimizer: () => void;
  onClearEngineering: () => void;
  baselineMetrics: RunMetrics | null;
  comparisonRunning: boolean;
  onLockBaseline: () => void;
  onResetBaseline: () => void;
  onReplayIntervention: () => void;
  backend: ComputeBackend;
  onBackendChange: (backend: ComputeBackend) => void;
  webgpuAvailable: boolean;
  switching: boolean;
  backendNotice: string | null;
  drainCount: number;
  layers: LayerVisibility;
  onLayersChange: (layers: LayerVisibility) => void;
  fps: number;
  stepMs: number;
  vulnerableLabel: string;
  optimizing?: boolean;
  optimizerProgress?: { done: number; total: number };
  surrogatePreview?: SurrogateInterventionPreview | null;
}

type ControlTab = "water" | "defense" | "engine";
const timeScales = [1, 4, 12, 30, 60];
const springPill = { type: "spring", stiffness: 460, damping: 35 } as const;

export default function ControlHUD({
  parameters,
  onParametersChange,
  stormProfile,
  onStormProfileChange,
  running,
  onRunningChange,
  onReset,
  onExtremeStorm,
  timeScale,
  onTimeScaleChange,
  engineering,
  onApplyRecommended,
  onOpenAiOptimizer,
  onClearEngineering,
  baselineMetrics,
  comparisonRunning,
  onLockBaseline,
  onResetBaseline,
  onReplayIntervention,
  backend,
  onBackendChange,
  webgpuAvailable,
  switching,
  backendNotice,
  drainCount,
  layers,
  onLayersChange,
  fps,
  stepMs,
  vulnerableLabel,
  optimizing = false,
  optimizerProgress,
  surrogatePreview = null,
}: ControlHUDProps) {
  const [activeTab, setActiveTab] = useState<ControlTab>("water");
  const drainagePercent = Math.round(parameters.drainageEfficiency * 100);
  const drainageStatus = drainagePercent < 35 ? "严重堵塞" : drainagePercent < 70 ? "半堵塞" : "排水畅通";
  const engineeringSummary = getEngineeringSummary(engineering);
  const stormActive = parameters.rainIntensityMmH >= 100;
  const layerOptions = [
    { key: "waterVelocity" as const, title: "流速矢量", color: "cyan" },
    { key: "residentField" as const, title: "人群疏散场", color: "green" },
    { key: "vulnerableField" as const, title: `${vulnerableLabel}避水场`, color: "amber" },
  ];

  const handlePointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    event.currentTarget.style.setProperty("--mx", `${event.clientX - rect.left}px`);
    event.currentTarget.style.setProperty("--my", `${event.clientY - rect.top}px`);
  };

  return (
    <motion.aside
      className="hud-panel control-panel liquid-glass vellum-sheen"
      aria-label="仿真控制台"
      onPointerMove={handlePointerMove}
      initial={{ opacity: 0, x: -16 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ duration: 0.44, ease: [0.22, 1, 0.36, 1] }}
    >
      <div className="panel-heading">
        <h2>推演控制</h2>
        <Settings2 size={16} aria-hidden="true" />
      </div>

      <div className="transport-controls">
        <motion.button
          id="toggle-simulation"
          type="button"
          className={`primary-control ${running ? "is-running" : ""}`}
          onClick={() => onRunningChange(!running)}
          whileTap={{ scale: 0.98 }}
        >
          {running ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}
          {running ? "暂停推演" : "开始推演"}
        </motion.button>
        <motion.button
          id="reset-simulation"
          type="button"
          className="icon-control"
          onClick={onReset}
          aria-label="重置仿真"
          title="重置仿真"
          whileTap={{ scale: 0.94 }}
        >
          <RotateCcw size={16} />
        </motion.button>
      </div>

      <motion.button
        id="extreme-storm"
        type="button"
        className={`storm-button ${stormActive ? "is-storm" : ""}`}
        onClick={onExtremeStorm}
        whileTap={{ scale: 0.985 }}
      >
        <CloudLightning size={18} />
        <span><strong>模拟特大暴雨</strong><small>120 mm/h · 12×</small></span>
        {stormActive && <i className="storm-beacon" aria-hidden="true" />}
      </motion.button>

      <div className="control-tabs" role="tablist" aria-label="控制分类">
        {([
          { id: "water", label: "水文" },
          { id: "defense", label: "布防" },
          { id: "engine", label: "引擎" },
        ] as const).map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              id={`tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={active}
              className={active ? "active" : ""}
              onClick={() => setActiveTab(tab.id)}
            >
              {active && <motion.span layoutId="control-tab-pill" className="segment-pill" transition={springPill} />}
              <span className="segment-label">{tab.label}</span>
            </button>
          );
        })}
      </div>

      <div className="control-tab-body">
        <AnimatePresence mode="wait" initial={false}>
          {activeTab === "water" && (
            <motion.div
              key="water"
              className="tab-stack"
              role="tabpanel"
              aria-label="水文参数"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.16 }}
            >
              <section className="control-section">
                <div className="control-label">
                  <span><CloudRain size={15} />降雨强度</span>
                  <output>{parameters.rainIntensityMmH}<small> mm/h</small></output>
                </div>
                <div className="storm-profile-toggle" role="group" aria-label="降雨过程曲线">
                  <button
                    type="button"
                    className={stormProfile === "constant" ? "active" : ""}
                    onClick={() => onStormProfileChange("constant")}
                  >
                    恒定雨强
                  </button>
                  <button
                    type="button"
                    id="storm-chicago"
                    className={stormProfile === "chicago-peak" ? "active" : ""}
                    onClick={() => onStormProfileChange("chicago-peak")}
                  >
                    芝加哥雨峰
                  </button>
                </div>
                <input
                  id="rain-intensity"
                  className="hud-range rain-range"
                  type="range"
                  min="0"
                  max="150"
                  step="1"
                  value={parameters.rainIntensityMmH}
                  onChange={(event) => onParametersChange({ rainIntensityMmH: Number(event.target.value) })}
                  style={{ "--range-progress": `${(parameters.rainIntensityMmH / 150) * 100}%` } as CSSProperties}
                  aria-label="降雨强度，单位毫米每小时"
                />
                <div className="range-marks"><span>0</span><span>75</span><span>150</span></div>
              </section>

              <section className="control-section">
                <div className="control-label">
                  <span><Waves size={15} />排水井畅通度</span>
                  <output>{drainagePercent}<small> %</small></output>
                </div>
                <input
                  id="drainage-efficiency"
                  className="hud-range drainage-range"
                  type="range"
                  min="0"
                  max="100"
                  step="1"
                  value={drainagePercent}
                  onChange={(event) => onParametersChange({ drainageEfficiency: Number(event.target.value) / 100 })}
                  style={{ "--range-progress": `${drainagePercent}%` } as CSSProperties}
                  aria-label="排水井畅通度百分比"
                />
                <div className="drainage-status">
                  <span className={`status-dot ${drainagePercent >= 70 ? "safe" : "warning"}`} />
                  {drainageStatus}
                  <span>{drainCount} 井</span>
                </div>
              </section>

              <section className="control-section">
                <div className="control-label compact"><span><Gauge size={15} />时间倍速</span></div>
                <div className="segment-control speed-control" aria-label="时间倍速">
                  {timeScales.map((scale) => {
                    const active = timeScale === scale;
                    return (
                      <button
                        key={scale}
                        type="button"
                        className={active ? "active" : ""}
                        onClick={() => onTimeScaleChange(scale)}
                        aria-pressed={active}
                      >
                        {active && <motion.span layoutId="speed-pill" className="segment-pill" transition={springPill} />}
                        <span className="segment-label">{scale}×</span>
                      </button>
                    );
                  })}
                </div>
              </section>

              <div className="engine-status-pill">
                <span className="status-dot safe" />
                <span>{backend === "webgpu" ? "WebGPU" : "CPU"}</span>
                <strong>{fps} FPS</strong>
              </div>
            </motion.div>
          )}

          {activeTab === "defense" && (
            <motion.div
              key="defense"
              className="tab-stack"
              role="tabpanel"
              aria-label="工程布防与复演"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.16 }}
            >
              <section className="defense-summary" aria-label="当前布防统计">
                <div><span>沙袋墙</span><strong>{engineeringSummary.wallLength.toFixed(1)}<small> m</small></strong></div>
                <div><span>泵站</span><strong>{engineeringSummary.pumps}<small> 座</small></strong></div>
                <div><span>避难所</span><strong>{engineeringSummary.temporaryShelters}<small> 处</small></strong></div>
              </section>
              {surrogatePreview && (
                <div className="surrogate-preview-card" role="status">
                  <div className="surrogate-preview-head">
                    <span><Zap size={12} />INT8 神经瞬时预演</span>
                    <em>{surrogatePreview.elapsedMs.toFixed(1)} ms</em>
                  </div>
                  <div className="surrogate-preview-metrics">
                    <span>
                      重点峰值{" "}
                      <strong>
                        {surrogatePreview.baselineFocusPeakM.toFixed(2)}→{surrogatePreview.engineeredFocusPeakM.toFixed(2)}m
                      </strong>{" "}
                      ({surrogatePreview.focusDepthDropCm >= 0 ? "↓" : "↑"}
                      {Math.abs(surrogatePreview.focusDepthDropCm).toFixed(1)}cm)
                    </span>
                    <span>
                      蓄水{" "}
                      <strong>
                        {surrogatePreview.focusVolumeCutPct >= 0 ? "↓" : "↑"}
                        {Math.abs(surrogatePreview.focusVolumeCutPct).toFixed(0)}%
                      </strong>
                    </span>
                  </div>
                </div>
              )}
              <div className="engineering-actions">
                <motion.button id="apply-recommended" type="button" onClick={onApplyRecommended} disabled={optimizing} whileTap={{ scale: 0.98 }}>
                  {optimizing ? <Loader2 size={14} className="benchmark-spinner" /> : <Sparkles size={14} />}
                  {optimizing ? `寻优中 ${optimizerProgress?.done ?? 0}/${optimizerProgress?.total ?? 8}` : "一键布防"}
                </motion.button>
                <motion.button id="clear-engineering" type="button" onClick={onClearEngineering} whileTap={{ scale: 0.96 }}>
                  <Trash2 size={14} />清空
                </motion.button>
              </div>
              <button
                id="open-ai-pareto"
                type="button"
                className="ai-inline-trigger"
                onClick={onOpenAiOptimizer}
              >
                <Bot size={14} />AI 方案对比 →
              </button>

              <section className="ab-flow" aria-label="干预前后对照步骤">
                <motion.button id="lock-baseline" type="button" className="ab-step-button" onClick={onLockBaseline} whileTap={{ scale: 0.99 }}>
                  <span className="step-number">1</span>
                  <span><strong>锁定基准</strong><small>{baselineMetrics ? `T+${baselineMetrics.simulationTime.toFixed(0)}s · 受困 ${baselineMetrics.peakTrapped}` : "记录无布防状态"}</small></span>
                </motion.button>
                <motion.button id="replay-intervention" type="button" className="ab-step-button" onClick={onReplayIntervention} disabled={!baselineMetrics || comparisonRunning} whileTap={{ scale: 0.99 }}>
                  <span className="step-number">2</span>
                  <span><strong>{comparisonRunning ? "复演中…" : "同参数复演"}</strong></span>
                </motion.button>
                <button id="reset-baseline" type="button" className="text-button" onClick={onResetBaseline}>重置基准与布防</button>
              </section>
            </motion.div>
          )}

          {activeTab === "engine" && (
            <motion.div
              key="engine"
              className="tab-stack"
              role="tabpanel"
              aria-label="计算引擎与图层"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.16 }}
            >
              <section className="control-section backend-section">
                <div className="control-label compact"><span><Cpu size={15} />计算后端</span>{switching && <small className="switching-label">切换中</small>}</div>
                <div className="segment-control backend-control" aria-label="计算后端切换">
                  <button id="cpu-backend" type="button" className={backend === "cpu" ? "active" : ""} onClick={() => onBackendChange("cpu")} disabled={switching} aria-pressed={backend === "cpu"}>
                    {backend === "cpu" && <motion.span layoutId="backend-pill" className="segment-pill" transition={springPill} />}
                    <span className="segment-label"><Cpu size={14} />CPU</span>
                  </button>
                  <button
                    id="webgpu-backend"
                    type="button"
                    className={backend === "webgpu" ? "active" : ""}
                    onClick={() => onBackendChange("webgpu")}
                    disabled={switching || !webgpuAvailable}
                    aria-pressed={backend === "webgpu"}
                    title={webgpuAvailable ? "切换至 WebGPU Compute" : "当前环境不支持 WebGPU"}
                  >
                    {backend === "webgpu" && <motion.span layoutId="backend-pill" className="segment-pill" transition={springPill} />}
                    <span className="segment-label"><Zap size={14} />WebGPU</span>
                  </button>
                </div>
              </section>

              <div className="engine-performance">
                <div><span>帧率</span><strong>{fps}<small> FPS</small></strong></div>
                <div><span>步耗</span><strong>{stepMs.toFixed(2)}<small> ms</small></strong></div>
              </div>

              <section className="engine-layers">
                <div className="control-label compact"><span><Layers3 size={15} />矢量图层</span></div>
                <div className="layer-options">
                  {layerOptions.map((option) => (
                    <label key={option.key} className={layers[option.key] ? "active" : ""}>
                      <input
                        id={`layer-${option.key}`}
                        type="checkbox"
                        checked={layers[option.key]}
                        onChange={() => onLayersChange({ ...layers, [option.key]: !layers[option.key] })}
                      />
                      <i className={option.color} />
                      <span>{option.title}</span>
                    </label>
                  ))}
                </div>
              </section>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {backendNotice && (
        <div className="backend-notice" role="status">
          <AlertTriangle size={14} />
          <span>{backendNotice}</span>
        </div>
      )}
    </motion.aside>
  );
}
