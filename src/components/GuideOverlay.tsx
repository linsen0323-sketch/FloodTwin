import { AnimatePresence, motion } from "motion/react";
import { Check, X } from "lucide-react";

export type GuideStepId = "storm" | "baseline" | "engineering" | "replay" | "kernel";

export interface GuideStep {
  id: GuideStepId;
  title: string;
}

export const GUIDE_STEPS: GuideStep[] = [
  { id: "storm", title: "启动「模拟特大暴雨」或「一键演练」" },
  { id: "baseline", title: "布防页「锁定基准」记录未干预状态" },
  { id: "engineering", title: "打开「AI 指挥官」或工具坞部署防线" },
  { id: "replay", title: "点击「同参数复演」量化减灾对比" },
  { id: "kernel", title: "切换渲染风格、查看「算法内核」或导出报告" },
];

interface GuideOverlayProps {
  open: boolean;
  completed: Record<string, boolean>;
  onDismiss: () => void;
}

export default function GuideOverlay({ open, completed, onDismiss }: GuideOverlayProps) {
  const doneCount = GUIDE_STEPS.reduce((sum, step) => sum + (completed[step.id] ? 1 : 0), 0);
  return (
    <AnimatePresence>
      {open && (
        <motion.section
          className="guide-overlay liquid-glass"
          aria-label="5 步快速体验指引"
          initial={{ opacity: 0, y: -10, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -8, scale: 0.98 }}
          transition={{ type: "spring", stiffness: 400, damping: 32 }}
        >
          <div className="guide-header">
            <span className="guide-title"><strong>快速指引</strong></span>
            <span className="guide-progress">{doneCount}/{GUIDE_STEPS.length}</span>
            <button type="button" className="guide-close" onClick={onDismiss} aria-label="关闭操作说明"><X size={15} /></button>
          </div>
          <ol className="guide-steps">
            {GUIDE_STEPS.map((step, index) => (
              <li key={step.id} className={completed[step.id] ? "done" : ""}>
                <span className="guide-step-index">{completed[step.id] ? <Check size={12} strokeWidth={2.5} /> : index + 1}</span>
                <span className="guide-step-text"><strong>{step.title}</strong></span>
              </li>
            ))}
          </ol>
        </motion.section>
      )}
    </AnimatePresence>
  );
}
