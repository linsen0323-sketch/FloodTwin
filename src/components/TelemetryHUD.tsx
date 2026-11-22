import { useState, type PointerEvent as ReactPointerEvent } from "react";
import { motion } from "motion/react";
import { Activity, AlertTriangle, ShieldCheck, Users, Waves } from "lucide-react";
import type { EvacuationTelemetry, RealtimeTelemetry, TelemetrySample } from "../engine/types";
import SpringNumber from "./SpringNumber";

interface TelemetryHUDProps {
  telemetry: RealtimeTelemetry;
  evacuation: EvacuationTelemetry;
  history: TelemetrySample[];
  baselineHistory?: TelemetrySample[] | null;
  focusLabel: string;
  vulnerableLabel: string;
}

type TrendMode = "water" | "trapped";
type ChartKey = "maxDepth" | "nursingHomeDepth" | "trappedCount" | "trappedElderlyCount";
const springPill = { type: "spring", stiffness: 460, damping: 35 } as const;

function chartPath(samples: TelemetrySample[], key: ChartKey, yMax: number): string {
  if (!samples.length) return "";
  return samples.map((sample, index) => {
    const x = samples.length === 1 ? 280 : index / (samples.length - 1) * 280;
    const y = 88 - Math.min(1, sample[key] / yMax) * 78;
    return `${index === 0 ? "M" : "L"}${x.toFixed(2)},${y.toFixed(2)}`;
  }).join(" ");
}

function depthStatus(depth: number): { label: string; className: string } {
  if (depth > 0.6) return { label: "危险", className: "danger" };
  if (depth > 0.35) return { label: "警戒", className: "warning" };
  if (depth > 0.15) return { label: "关注", className: "watch" };
  return { label: "安全", className: "safe" };
}

export default function TelemetryHUD({ telemetry, evacuation, history, baselineHistory = null, focusLabel, vulnerableLabel }: TelemetryHUDProps) {
  const [trendMode, setTrendMode] = useState<TrendMode>("water");
  const nursingStatus = depthStatus(telemetry.nursingHomeDepth);
  const mainKey: ChartKey = trendMode === "water" ? "maxDepth" : "trappedCount";
  const secondaryKey: ChartKey = trendMode === "water" ? "nursingHomeDepth" : "trappedElderlyCount";
  const allSamples = baselineHistory ? [...history, ...baselineHistory] : history;
  const yMax = trendMode === "water"
    ? Math.max(0.75, ...allSamples.map((sample) => sample.maxDepth * 1.12))
    : Math.max(5, ...allSamples.map((sample) => sample.trappedCount * 1.15));
  const mainPath = chartPath(history, mainKey, yMax);
  const secondaryPath = chartPath(history, secondaryKey, yMax);
  const baselinePath = baselineHistory && baselineHistory.length > 1 ? chartPath(baselineHistory, secondaryKey, yMax) : "";

  const handlePointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    event.currentTarget.style.setProperty("--mx", `${event.clientX - rect.left}px`);
    event.currentTarget.style.setProperty("--my", `${event.clientY - rect.top}px`);
  };

  return (
    <motion.aside
      className="hud-panel telemetry-panel liquid-glass vellum-sheen"
      aria-label="核心监测面板"
      onPointerMove={handlePointerMove}
      initial={{ opacity: 0, x: 16 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ duration: 0.44, delay: 0.05, ease: [0.22, 1, 0.36, 1] }}
    >
      <div className="panel-heading">
        <h2>核心监测</h2>
        <span className="live-indicator"><i className="status-dot safe" />实时</span>
      </div>

      <div className="metric-grid">
        <div className="metric-card">
          <span className="metric-label"><Waves size={14} />峰值水深</span>
          <div className="metric-value">
            <SpringNumber value={telemetry.maxDepth} decimals={2} />
            <small>m</small>
          </div>
        </div>
        <div className={`metric-card nursing-metric ${nursingStatus.className}`}>
          <span className="metric-label">重点区水深</span>
          <div className="metric-value">
            <SpringNumber value={telemetry.nursingHomeDepth} decimals={2} />
            <small>m</small>
          </div>
          <span className="risk-badge"><span className={`status-dot ${nursingStatus.className}`} />{nursingStatus.label} · {focusLabel}</span>
        </div>
      </div>

      <section className="evacuation-section">
        <div className="evacuation-heading">
          <span><Users size={15} />人群疏散</span>
          <small>{evacuation.total} 人</small>
        </div>
        <div className="evacuation-stats">
          <div className="safe-stat"><span>安全</span><strong><SpringNumber value={evacuation.safe} /></strong></div>
          <div><span>疏散中</span><strong><SpringNumber value={evacuation.evacuating} /></strong></div>
          <div className={evacuation.trapped ? "trapped-stat" : ""}><span>受困</span><strong><SpringNumber value={evacuation.trapped} /></strong></div>
        </div>
        <div className="evacuation-progress-label"><span>完成度</span><strong>{evacuation.completion.toFixed(1)}%</strong></div>
        <div className="evacuation-progress"><i style={{ width: `${evacuation.completion}%` }} /></div>
        <div className={`elderly-alert ${evacuation.trappedElderly ? "active" : ""}`} role="status">
          <ShieldCheck size={14} />
          {evacuation.trappedElderly ? `${evacuation.trappedElderly} 名${vulnerableLabel}受困` : `无${vulnerableLabel}受困`}
        </div>
      </section>

      <section className="trend-section">
        <div className="trend-heading">
          <span><Activity size={14} />趋势</span>
          <div className="trend-mode" aria-label="趋势指标切换">
            {([
              { id: "water", label: "积水" },
              { id: "trapped", label: "受困" },
            ] as const).map((item) => {
              const active = trendMode === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={active ? "active" : ""}
                  onClick={() => setTrendMode(item.id)}
                >
                  {active && <motion.span layoutId="trend-pill" className="segment-pill" transition={springPill} />}
                  <span className="segment-label">{item.label}</span>
                </button>
              );
            })}
          </div>
        </div>
        <div className="trend-legend">
          <span><i className={trendMode === "water" ? "max-line" : "trapped-line"} />{trendMode === "water" ? "峰值" : "受困"}</span>
          <span><i className={trendMode === "water" ? "nursing-line" : "elderly-line"} />{trendMode === "water" ? "重点区" : vulnerableLabel}</span>
          {baselinePath && <span><i className="baseline-line" />基准</span>}
        </div>
        <div className="chart-wrap">
          <svg viewBox="0 0 280 92" preserveAspectRatio="none" role="img" aria-label={trendMode === "water" ? `最大水深 ${telemetry.maxDepth.toFixed(2)} 米，重点区水深 ${telemetry.nursingHomeDepth.toFixed(2)} 米` : `受困 ${evacuation.trapped} 人，其中${vulnerableLabel} ${evacuation.trappedElderly} 人`}>
            <line x1="0" y1="22" x2="280" y2="22" className="chart-grid-line" />
            <line x1="0" y1="55" x2="280" y2="55" className="chart-grid-line" />
            <line x1="0" y1="88" x2="280" y2="88" className="chart-grid-line" />
            {baselinePath && <path d={baselinePath} className="baseline-trend-path" />}
            <path d={mainPath} className={trendMode === "water" ? "max-depth-path" : "trapped-trend-path"} />
            <path d={secondaryPath} className={trendMode === "water" ? "nursing-depth-path" : "elderly-trend-path"} />
          </svg>
          <span className="chart-max-label">{yMax.toFixed(1)} {trendMode === "water" ? "m" : "人"}</span>
        </div>
      </section>

      <div className="telemetry-footnote">
        <span><AlertTriangle size={13} />危险区(HR&gt;1.25) <strong>{telemetry.dangerCoverage.toFixed(1)}%</strong></span>
        <span>积水量 <strong><SpringNumber value={telemetry.totalVolume} /> m³</strong></span>
      </div>
    </motion.aside>
  );
}
