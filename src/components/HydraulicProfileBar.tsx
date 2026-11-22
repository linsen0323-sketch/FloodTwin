import { motion } from "motion/react";
import { Layers, X } from "lucide-react";
import type { EngineeringState, SceneDefinition, SimulationState } from "../engine/types";

interface HydraulicProfileBarProps {
  open: boolean;
  scene: SceneDefinition;
  simState: SimulationState;
  engineering: EngineeringState;
  sliceZ: number;
  onSliceZChange: (z: number) => void;
  onClose: () => void;
}

export default function HydraulicProfileBar({
  open,
  scene,
  simState,
  engineering,
  sliceZ,
  onSliceZChange,
  onClose,
}: HydraulicProfileBarProps) {
  if (!open) return null;

  const { width, height, cellSize, worldSize } = scene.grid;
  const targetRow = Math.max(0, Math.min(height - 1, Math.round(sliceZ / cellSize + (height - 1) / 2)));

  const wallCellSet = new Set<number>();
  for (const wall of engineering.walls) {
    for (const cell of wall.cells) wallCellSet.add(cell);
  }

  const samples: Array<{ x: number; terrain: number; waterSurf: number; depth: number; isWall: boolean }> = [];
  let minElev = Infinity;
  let maxElev = -Infinity;
  let focusMinElev = Infinity;

  for (let col = 0; col < width; col += 1) {
    const idx = targetRow * width + col;
    const terrain = scene.terrain[idx];
    const depth = scene.buildingMask[idx] ? 0 : Math.max(0, simState.water[idx]);
    const waterSurf = terrain + depth;
    const isWall = wallCellSet.has(idx);
    const xPos = (col / (width - 1)) * worldSize - worldSize * 0.5;
    if (xPos >= scene.nursingHome.minX && xPos <= scene.nursingHome.maxX) {
      focusMinElev = Math.min(focusMinElev, terrain);
    }
    minElev = Math.min(minElev, terrain);
    maxElev = Math.max(maxElev, waterSurf, terrain + (isWall ? 0.5 : 0));
    samples.push({
      x: xPos,
      terrain,
      waterSurf,
      depth,
      isWall,
    });
  }

  const elevMin = Math.min(-0.6, minElev - 0.3);
  const elevMax = Math.max(elevMin + 2.4, maxElev + 0.5);
  const span = elevMax - elevMin;
  const W = 520;
  const H = 82;

  const toX = (idx: number) => (idx / (samples.length - 1)) * W;
  const toY = (val: number) => H - ((val - elevMin) / span) * (H - 12) - 6;

  const terrainLine = samples.map((s, i) => `${i === 0 ? "M" : "L"}${toX(i).toFixed(1)},${toY(s.terrain).toFixed(1)}`).join(" ");
  const terrainArea = `${terrainLine} L${W},${H} L0,${H} Z`;
  const peakProfileDepth = samples.reduce((m, s) => Math.max(m, s.depth), 0);
  const focusMinIdx = Math.max(0, Math.round((scene.nursingHome.minX / worldSize + 0.5) * (width - 1)));
  const focusMaxIdx = Math.min(width - 1, Math.round((scene.nursingHome.maxX / worldSize + 0.5) * (width - 1)));
  const fx1 = toX(focusMinIdx);
  const fx2 = toX(focusMaxIdx);
  const refBase = Number.isFinite(focusMinElev) ? focusMinElev : minElev;
  const warnY = toY(refBase + 0.35 * 2.2);

  // 为微米级积水在 SVG 断面仪上增加 2.2× 最小可见水柱视觉厚度（读数保留真实米制数值）
  const visualWaterLine = samples
    .map((s, i) => {
      const boost = s.depth > 0.015 ? Math.max(s.waterSurf, s.terrain + s.depth * 2.2) : s.terrain;
      return `${i === 0 ? "M" : "L"}${toX(i).toFixed(1)},${toY(boost).toFixed(1)}`;
    })
    .join(" ");
  const visualWaterPolygon = `${visualWaterLine} ${samples
    .slice()
    .reverse()
    .map((s, revIdx) => {
      const origIdx = samples.length - 1 - revIdx;
      return `L${toX(origIdx).toFixed(1)},${toY(s.terrain).toFixed(1)}`;
    })
    .join(" ")} Z`;

  return (
    <motion.section
      className="hydraulic-profile-card liquid-glass"
      aria-label="三维实时水力纵断面仪"
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 8, transition: { duration: 0.14, ease: "easeOut" } }}
      transition={{ type: "spring", stiffness: 360, damping: 32 }}
    >
        <div className="profile-header">
          <span className="profile-title">
            <Layers size={13} />
            <strong>水力断面</strong>
            <small>z={sliceZ.toFixed(0)}m · 2.2×</small>
          </span>
          <input
            type="range"
            min={-56}
            max={56}
            step={1}
            value={Math.round(sliceZ)}
            onChange={(e) => onSliceZChange(Number(e.target.value))}
            className="profile-slice-slider"
            aria-label="调整激光纵断面南北坐标 Z"
            title="拖动切换激光纵断面南北切片位置"
          />
          <span className="profile-metrics">
            <span>峰值 <strong>{peakProfileDepth.toFixed(2)}m</strong></span>
            <button type="button" onClick={onClose} aria-label="关闭水力断面仪"><X size={13} /></button>
          </span>
        </div>
        <div className="profile-svg-wrap">
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
            <defs>
              <linearGradient id="profileWaterFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="rgba(14, 165, 233, 0.85)" />
                <stop offset="100%" stopColor="rgba(10, 102, 230, 0.48)" />
              </linearGradient>
              <linearGradient id="profileTerrainFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="rgba(130, 118, 102, 0.52)" />
                <stop offset="100%" stopColor="rgba(73, 84, 98, 0.76)" />
              </linearGradient>
            </defs>
            <rect x={fx1} y={0} width={Math.max(4, fx2 - fx1)} height={H} fill="rgba(217, 119, 6, 0.13)" />
            <line x1={fx1} y1={0} x2={fx1} y2={H} stroke="rgba(217, 119, 6, 0.45)" strokeDasharray="3 3" strokeWidth="1" />
            <line x1={fx2} y1={0} x2={fx2} y2={H} stroke="rgba(217, 119, 6, 0.45)" strokeDasharray="3 3" strokeWidth="1" />
            {warnY > 8 && warnY < H - 8 && (
              <>
                <line x1={0} y1={warnY} x2={W} y2={warnY} stroke="rgba(217, 119, 6, 0.52)" strokeDasharray="4 3" strokeWidth="1" />
                <text x={W - 6} y={Math.max(10, warnY - 3)} textAnchor="end" fontSize="8" fill="#B45309">0.35m</text>
              </>
            )}
            <path d={visualWaterPolygon} fill="url(#profileWaterFill)" />
            <path d={visualWaterLine} fill="none" stroke="#0284C7" strokeWidth="2.0" />
            <path d={terrainArea} fill="url(#profileTerrainFill)" />
            <path d={terrainLine} fill="none" stroke="#334155" strokeWidth="1.4" />
            {samples.map((s, idx) =>
              s.isWall ? (
                <rect
                  key={idx}
                  x={toX(idx) - 1.6}
                  y={Math.max(2, toY(s.terrain) - 9)}
                  width={3.2}
                  height={9}
                  rx={1}
                  fill="#E57A16"
                />
              ) : null,
            )}
          </svg>
        </div>
      </motion.section>
  );
}
