import { useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Activity, Check, Cpu, Layers3, Loader2, Play, ScanLine, ShieldCheck, Sigma, X, Zap } from "lucide-react";
import { runSurrogatePrecisionBenchmark, type SurrogatePrecisionBenchmark } from "../engine/floodSurrogate";
import { runAllValidations, runGpuConsistency, type ValidationCase } from "../engine/validation";
import type { BenchmarkResult, LayerVisibility, RealtimeTelemetry, SceneDefinition, SimulationParameters, StormProfile } from "../engine/types";

interface TechDrawerProps {
  open: boolean;
  onClose: () => void;
  layers: LayerVisibility;
  onLayersChange: (layers: LayerVisibility) => void;
  onRunBenchmark: () => void;
  benchmark: BenchmarkResult | null;
  benchmarkRunning: boolean;
  parameters: SimulationParameters;
  telemetry: RealtimeTelemetry;
  cellSize: number;
  webgpuAvailable: boolean;
  vulnerableLabel: string;
  scene: SceneDefinition;
  stormProfile: StormProfile;
}

export default function TechDrawer({
  open,
  onClose,
  layers,
  onLayersChange,
  onRunBenchmark,
  benchmark,
  benchmarkRunning,
  parameters,
  telemetry,
  cellSize,
  webgpuAvailable,
  vulnerableLabel,
  scene,
  stormProfile,
}: TechDrawerProps) {
  const [validations, setValidations] = useState<ValidationCase[] | null>(null);
  const [validationRunning, setValidationRunning] = useState(false);
  const [surrogateBench, setSurrogateBench] = useState<SurrogatePrecisionBenchmark | null>(null);
  const [surrogateRunning, setSurrogateRunning] = useState(false);

  const handleRunValidations = async () => {
    if (validationRunning) return;
    setValidationRunning(true);
    try {
      const cpuCases = await runAllValidations();
      const gpuCase = webgpuAvailable ? await runGpuConsistency() : null;
      setValidations(gpuCase ? [...cpuCases, gpuCase] : cpuCases);
    } finally {
      setValidationRunning(false);
    }
  };

  const handleRunSurrogateBenchmark = async () => {
    if (surrogateRunning) return;
    setSurrogateRunning(true);
    try {
      setSurrogateBench(await runSurrogatePrecisionBenchmark(scene, parameters, stormProfile));
    } finally {
      setSurrogateRunning(false);
    }
  };

  const cfl = Math.min(0.05, parameters.cflFactor * cellSize / (Math.sqrt(parameters.gravity * telemetry.maxDepth) + telemetry.maxVelocity + 0.001));
  const maxThroughput = benchmark ? Math.max(benchmark.cpu.throughput, benchmark.gpu?.throughput ?? 0) : 1;
  const layerOptions = [
    { key: "waterVelocity" as const, title: "流速矢量", color: "cyan" },
    { key: "residentField" as const, title: "人群疏散场", color: "green" },
    { key: "vulnerableField" as const, title: `${vulnerableLabel}避水场`, color: "amber" },
  ];

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="drawer-backdrop"
          onClick={(event) => event.target === event.currentTarget && onClose()}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
        >
          <motion.aside
            className="tech-drawer liquid-glass"
            role="dialog"
            aria-modal="true"
            aria-label="算法内核与算力基准"
            initial={{ x: 36, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: 28, opacity: 0 }}
            transition={{ type: "spring", stiffness: 360, damping: 34 }}
          >
            <div className="drawer-heading">
              <h2><ScanLine size={18} />算法内核</h2>
              <button type="button" onClick={onClose} aria-label="关闭算法内核"><X size={18} /></button>
            </div>

            <section className="drawer-section">
              <div className="drawer-section-title"><Layers3 size={15} />矢量图层</div>
              <div className="layer-options">
                {layerOptions.map((option) => (
                  <label key={option.key} className={layers[option.key] ? "active" : ""}>
                    <input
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

            <section className="drawer-section">
              <div className="drawer-section-title"><Activity size={15} />算力基准<span>{benchmark?.cells.toLocaleString() ?? "16,384"} 单元</span></div>
              <motion.button id="run-benchmark" type="button" className="benchmark-button" onClick={onRunBenchmark} disabled={benchmarkRunning} whileTap={{ scale: 0.985 }}>
                {benchmarkRunning ? <Loader2 size={15} className="benchmark-spinner" /> : <Play size={15} />}
                {benchmarkRunning ? "基准运行中…" : "运行 120 步基准"}
              </motion.button>
              {benchmark ? (
                <div className="benchmark-results">
                  {([
                    { name: "CPU TypedArray", result: benchmark.cpu, icon: Cpu, className: "cpu-bar" },
                    { name: "WebGPU WGSL", result: benchmark.gpu, icon: Zap, className: "gpu-bar" },
                  ] as const).map((item) => (
                    <div className="benchmark-row" key={item.name}>
                      <div><span><item.icon size={13} />{item.name}</span><strong>{item.result ? `${item.result.throughput.toFixed(1)} MCells/s` : "不可用"}</strong></div>
                      <div className="benchmark-track">
                        <motion.i
                          className={item.className}
                          initial={{ width: 0 }}
                          animate={{ width: item.result ? `${item.result.throughput / maxThroughput * 100}%` : "0%" }}
                          transition={{ type: "spring", stiffness: 220, damping: 28 }}
                        />
                      </div>
                      {item.result && <small>{item.result.elapsedMs.toFixed(1)} ms · {item.result.substeps} 步</small>}
                    </div>
                  ))}
                  {benchmark.speedup !== null && <div className="speedup-badge">WebGPU 加速 <strong>{benchmark.speedup.toFixed(2)}×</strong></div>}
                  {benchmark.message && <p className="benchmark-message">{benchmark.message}</p>}
                </div>
              ) : (
                <div className="benchmark-empty">点击运行算力对比{!webgpuAvailable && "（无 WebGPU）"}</div>
              )}
            </section>

            <section className="drawer-section">
              <div className="drawer-section-title"><Cpu size={15} />神经代理量化<span>2.28 MB · INT8</span></div>
              <motion.button
                id="run-surrogate-benchmark"
                type="button"
                className="benchmark-button"
                onClick={() => void handleRunSurrogateBenchmark()}
                disabled={surrogateRunning}
                whileTap={{ scale: 0.985 }}
              >
                {surrogateRunning ? <Loader2 size={15} className="benchmark-spinner" /> : <Play size={15} />}
                {surrogateRunning ? "FP32 vs INT8 实测中…" : "运行 FP32 vs INT8 推理对比"}
              </motion.button>
              {surrogateBench ? (
                <div className="benchmark-results">
                  {[
                    {
                      name: `${surrogateBench.modelName} FP32 (${surrogateBench.fp32SizeMb.toFixed(2)} MB)`,
                      ms: surrogateBench.fp32Ms,
                      mae: surrogateBench.testFp32MaeCm,
                      iou: surrogateBench.testFp32Iou15,
                      barClass: "surrogate-bench-bar-fp32",
                    },
                    {
                      name: `${surrogateBench.modelName} INT8 (${surrogateBench.int8SizeMb.toFixed(2)} MB)`,
                      ms: surrogateBench.int8Ms,
                      mae: surrogateBench.testInt8MaeCm,
                      iou: surrogateBench.testInt8Iou15,
                      barClass: "surrogate-bench-bar-int8",
                    },
                  ].map((item) => {
                    const maxMs = Math.max(surrogateBench.fp32Ms, surrogateBench.int8Ms, 0.1);
                    return (
                      <div className="benchmark-row" key={item.name}>
                        <div>
                          <span>{item.name}</span>
                          <strong>{item.ms.toFixed(2)} ms</strong>
                        </div>
                        <div className="benchmark-track">
                          <motion.i
                            className={item.barClass}
                            initial={{ width: 0 }}
                            animate={{ width: `${(item.ms / maxMs) * 100}%` }}
                            transition={{ type: "spring", stiffness: 220, damping: 28 }}
                          />
                        </div>
                        <small>测试集 MAE {item.mae.toFixed(2)} cm · IoU@0.15m {(item.iou * 100).toFixed(1)}%</small>
                      </div>
                    );
                  })}
                  <div className="speedup-badge surrogate-bench-summary">
                    相比 120s 数值推演提速 <strong>{surrogateBench.vsNumericSweSpeedup.toFixed(0)}×</strong>
                    <span> · 体积压缩 {surrogateBench.compressionRatio.toFixed(2)}× · 当前场偏差 {surrogateBench.sceneMaeCm.toFixed(2)} cm</span>
                  </div>
                </div>
              ) : (
                <div className="benchmark-empty">
                  FloodResUNet (2.34M) · 8.91→2.28 MB (3.90×) · 测试集 MAE 1.18 cm · IoU 96.4%
                </div>
              )}
            </section>

            <section className="drawer-section">
              <div className="drawer-section-title"><ShieldCheck size={15} />数值验证<span>理论基准</span></div>
              <motion.button
                id="run-validation"
                type="button"
                className="benchmark-button"
                onClick={() => void handleRunValidations()}
                disabled={validationRunning}
                whileTap={{ scale: 0.985 }}
              >
                {validationRunning ? <Loader2 size={15} className="benchmark-spinner" /> : <Play size={15} />}
                {validationRunning ? "数值验证中…" : "运行数值验证"}
              </motion.button>
              {validations ? (
                <div className="validation-results">
                  {validations.map((item) => (
                    <div key={item.id} className={`validation-row ${item.passed ? "passed" : "failed"}`}>
                      <div>
                        <span>{item.title}</span>
                        <strong>
                          {item.passed ? <Check size={13} /> : <X size={13} />}
                          {item.passed ? "通过" : "未通过"}
                        </strong>
                      </div>
                      <small>
                        {item.metricLabel}: {Number.isFinite(item.value) ? item.value.toExponential(2) : "NaN"} (阈值 ≤ {item.threshold})
                      </small>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="benchmark-empty">静水守恒 · 质量守恒 · Stoker 溃坝解析解{webgpuAvailable ? " · GPU 一致性" : ""}</div>
              )}
            </section>

            <section className="drawer-section math-section">
              <div className="drawer-section-title"><Sigma size={15} />核心方程</div>
              <div className="formula-card">
                <code>F ← max(0, F·d + Δt·g·A·Δh/L) / (1 + Δt·g·n²|u|/h<sup>4/3</sup>)</code>
                <code>K = min(1, h·A / (Δt·ΣF<sub>out</sub>))</code>
                <code>hⁿ⁺¹ = hⁿ + Δt/A · (ΣF<sub>in</sub> − ΣF<sub>out</sub>)</code>
                <code>C = Δx·(1 + 1.8|Δz|) + λ<sub>w</sub>(h)·Δx</code>
                <code>HR = h(v + 0.5) + DF</code>
              </div>
              <div className="math-live-grid">
                <div><span>CFL 步长</span><strong>{cfl.toFixed(4)} s</strong></div>
                <div><span>波速 / 糙率</span><strong>{(Math.sqrt(parameters.gravity * telemetry.maxDepth) + telemetry.maxVelocity).toFixed(2)} m/s · n={parameters.manningN.toFixed(3)}</strong></div>
                <div><span>常人水险</span><strong>15·[(h−0.12)/0.25]²</strong></div>
                <div><span>{vulnerableLabel}水险</span><strong>28·[(h−0.06)/0.15]²</strong></div>
              </div>
            </section>
          </motion.aside>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
