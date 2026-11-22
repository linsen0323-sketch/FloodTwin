import { motion } from "motion/react";
import { CheckCircle2, Loader2, X } from "lucide-react";
import type { ComparisonResult, RunMetrics } from "../engine/types";

interface ComparisonCardProps {
  comparison: ComparisonResult | null;
  baseline: RunMetrics;
  current: RunMetrics;
  running: boolean;
  onClose: () => void;
  vulnerableLabel: string;
}

function improvement(before: number, after: number): string {
  if (before <= 0) return after <= 0 ? "保持 0" : "新增风险";
  const reduction = (before - after) / before * 100;
  return reduction >= 0 ? `↓${reduction.toFixed(0)}%` : `↑${Math.abs(reduction).toFixed(0)}%`;
}

function changeClass(change: string): string {
  if (change.startsWith("↓") || change.startsWith("+") || change === "保持 0") return "good";
  return "bad";
}

export default function ComparisonCard({ comparison, baseline, current, running, onClose, vulnerableLabel }: ComparisonCardProps) {
  const intervention = comparison?.intervention ?? current;
  const rows = [
    { label: "峰值受困", before: `${baseline.peakTrapped} 人`, after: `${intervention.peakTrapped} 人`, change: improvement(baseline.peakTrapped, intervention.peakTrapped) },
    { label: `受困${vulnerableLabel}`, before: `${baseline.peakTrappedElderly} 人`, after: `${intervention.peakTrappedElderly} 人`, change: improvement(baseline.peakTrappedElderly, intervention.peakTrappedElderly) },
    { label: "重点水深", before: `${baseline.focusPeakDepth.toFixed(2)} m`, after: `${intervention.focusPeakDepth.toFixed(2)} m`, change: improvement(baseline.focusPeakDepth, intervention.focusPeakDepth) },
    { label: "危险区(HR>1.25)", before: `${baseline.maxDangerCoverage.toFixed(1)}%`, after: `${intervention.maxDangerCoverage.toFixed(1)}%`, change: improvement(baseline.maxDangerCoverage, intervention.maxDangerCoverage) },
  ];
  const completionGain = intervention.evacuationCompletion - baseline.evacuationCompletion;
  const completionChange = `${completionGain >= 0 ? "+" : ""}${completionGain.toFixed(1)} pp`;
  return (
    <motion.section
      className="comparison-card liquid-glass"
      aria-label="干预前后减灾成效对比"
      initial={{ opacity: 0, y: 14, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 10, scale: 0.98 }}
      transition={{ type: "spring", stiffness: 380, damping: 32 }}
    >
      <div className="comparison-heading">
        <span>{running ? <Loader2 size={16} className="benchmark-spinner" /> : <CheckCircle2 size={16} />}复演对比</span>
        <button type="button" onClick={onClose} aria-label="关闭对比卡"><X size={15} /></button>
      </div>
      <div className="comparison-subtitle">{running ? `复演中 · T+${Math.max(180, baseline.simulationTime).toFixed(0)}s` : "同参数对照完成"}</div>
      <div className="comparison-table">
        <div className="comparison-row comparison-labels"><span>指标</span><span>基准组</span><span>布防组</span><span>变化</span></div>
        {rows.map((row) => (
          <div className="comparison-row" key={row.label}><span>{row.label}</span><span>{row.before}</span><strong>{row.after}</strong><em className={changeClass(row.change)}>{row.change}</em></div>
        ))}
        <div className="comparison-row"><span>疏散完成</span><span>{baseline.evacuationCompletion.toFixed(1)}%</span><strong>{intervention.evacuationCompletion.toFixed(1)}%</strong><em className={changeClass(completionChange)}>{completionChange}</em></div>
      </div>
    </motion.section>
  );
}
