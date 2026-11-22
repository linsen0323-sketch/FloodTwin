import type { SimulationParameters, StormProfile } from "./types";

/**
 * 芝加哥设计暴雨过程：240s 周期，峰现系数 r=0.38（91.2s 达 148 mm/h 暴雨主峰）
 */
export function computeChicagoRainMmH(simTime: number): number {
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

/**
 * 根据降雨过程曲线计算仿真时刻 simTime 对应的水文参数
 */
export function stormParametersAt(
  profile: StormProfile,
  base: SimulationParameters,
  simTime: number,
): SimulationParameters {
  if (profile === "constant") return base;
  const rainIntensityMmH = computeChicagoRainMmH(simTime);
  const runoffMultiplier = rainIntensityMmH >= 100 ? 5.6 : 3.8;
  return { ...base, rainIntensityMmH, runoffMultiplier };
}
