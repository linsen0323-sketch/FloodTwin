import { useEffect, useRef } from "react";
import { useMotionValueEvent, useSpring } from "motion/react";

interface SpringNumberProps {
  value: number;
  decimals?: number;
  className?: string;
}

function formatCleanFixed(val: number, decimals: number): string {
  if (!Number.isFinite(val)) return (0).toFixed(decimals);
  const threshold = 0.5 * Math.pow(10, -decimals);
  const normalized = Math.abs(val) < threshold ? 0 : val;
  const formatted = normalized.toFixed(decimals);
  return formatted === "-0" || formatted === "-0.0" || formatted === "-0.00" ? (0).toFixed(decimals) : formatted;
}

export default function SpringNumber({ value, decimals = 0, className }: SpringNumberProps) {
  const ref = useRef<HTMLSpanElement>(null);
  const spring = useSpring(value, { stiffness: 240, damping: 28, mass: 0.6 });

  useEffect(() => {
    spring.set(value);
  }, [spring, value]);

  useMotionValueEvent(spring, "change", (latest) => {
    if (!ref.current) return;
    ref.current.textContent = formatCleanFixed(latest, decimals);
  });

  return (
    <span ref={ref} className={className}>
      {formatCleanFixed(value, decimals)}
    </span>
  );
}
