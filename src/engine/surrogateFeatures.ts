import { stormParametersAt } from "./storm";
import type { SceneDefinition, SimulationParameters, StormProfile } from "./types";

export const SURROGATE_INPUT_CHANNELS = 8;
export const SURROGATE_OUTPUT_CHANNELS = 2;
export const SURROGATE_GRID_SIZE = 128;
export const SURROGATE_HORIZON_SEC = 120;
export const SURROGATE_MACRO_DT = 0.5;

export const SURROGATE_CHANNEL_NAMES = [
  "terrain_rel",
  "slope_x",
  "slope_z",
  "obstacle_mask",
  "initial_water_x4",
  "inflow_0_60_sqrt",
  "inflow_60_120_sqrt",
  "effective_drain_x10",
] as const;

export const SURROGATE_TARGET_NAMES = [
  "peak_depth_m",
  "peak_flux_m2s",
] as const;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function integrateStormWindow(
  stormProfile: StormProfile,
  baseParams: SimulationParameters,
  startStep: number,
  endStep: number,
): { baseRain: number; catchmentExtra: number; inflowScale: number } {
  let baseRain = 0;
  let catchmentExtra = 0;
  let inflowScale = 0;
  const dt = SURROGATE_MACRO_DT;

  for (let stepIdx = startStep; stepIdx < endStep; stepIdx += 1) {
    const p = stormParametersAt(stormProfile, baseParams, stepIdx * dt);
    const rainRate = p.rainIntensityMmH / 3_600_000;
    const lossRate = (p.evaporationMmH + p.infiltrationMmH) / 3_600_000;
    if (rainRate > 0) {
      baseRain += Math.max(0, rainRate - lossRate) * dt;
      catchmentExtra += rainRate * (p.runoffMultiplier - 1) * dt;
      inflowScale += rainRate * p.runoffMultiplier * dt;
    }
  }

  return { baseRain, catchmentExtra, inflowScale };
}

/**
 * Extracts planar NCHW `[8, 128, 128]` tensor for both offline dataset generation
 * and browser onnxruntime-web surrogate inference (single source of truth).
 */
export function buildSurrogateInputTensor(
  scene: SceneDefinition,
  baseParams: SimulationParameters,
  stormProfile: StormProfile,
  out?: Float32Array,
): Float32Array {
  const { width, height, cellSize } = scene.grid;
  const count = width * height;
  const needed = SURROGATE_INPUT_CHANNELS * count;
  const tensor = out && out.length === needed ? out : new Float32Array(needed);

  let terrainSum = 0;
  for (let i = 0; i < count; i += 1) {
    terrainSum += scene.terrain[i];
  }
  const terrainMean = terrainSum / count;

  const totalSteps = Math.round(SURROGATE_HORIZON_SEC / SURROGATE_MACRO_DT);
  const midStep = Math.floor(totalSteps / 2);
  const early = integrateStormWindow(stormProfile, baseParams, 0, midStep);
  const late = integrateStormWindow(stormProfile, baseParams, midStep, totalSteps);

  const ch0Offset = 0;
  const ch1Offset = count;
  const ch2Offset = count * 2;
  const ch3Offset = count * 3;
  const ch4Offset = count * 4;
  const ch5Offset = count * 5;
  const ch6Offset = count * 6;
  const ch7Offset = count * 7;

  for (let row = 0; row < height; row += 1) {
    const rT = Math.max(0, row - 1);
    const rB = Math.min(height - 1, row + 1);
    const spanZ = (rB - rT) * cellSize;

    for (let col = 0; col < width; col += 1) {
      const idx = row * width + col;
      const cL = Math.max(0, col - 1);
      const cR = Math.min(width - 1, col + 1);
      const spanX = (cR - cL) * cellSize;

      tensor[ch0Offset + idx] = (scene.terrain[idx] - terrainMean) * 0.5;
      tensor[ch1Offset + idx] = clamp(
        (scene.terrain[row * width + cR] - scene.terrain[row * width + cL]) / spanX,
        -2,
        2,
      );
      tensor[ch2Offset + idx] = clamp(
        (scene.terrain[rB * width + col] - scene.terrain[rT * width + col]) / spanZ,
        -2,
        2,
      );

      const isObstacle = scene.buildingMask[idx] ? 1 : 0;
      tensor[ch3Offset + idx] = isObstacle;

      if (isObstacle) {
        tensor[ch4Offset + idx] = 0;
        tensor[ch5Offset + idx] = 0;
        tensor[ch6Offset + idx] = 0;
        tensor[ch7Offset + idx] = 0;
      } else {
        tensor[ch4Offset + idx] = clamp(scene.initialWater[idx] * 4.0, 0, 4.0);
        const catchW = scene.catchmentMask[idx];
        const inflowW = scene.inflowWeights[idx];
        const earlyVol = early.baseRain + early.catchmentExtra * catchW + early.inflowScale * inflowW;
        const lateVol = late.baseRain + late.catchmentExtra * catchW + late.inflowScale * inflowW;
        tensor[ch5Offset + idx] = Math.min(4.0, 4.0 * Math.sqrt(Math.max(0, earlyVol)));
        tensor[ch6Offset + idx] = Math.min(4.0, 4.0 * Math.sqrt(Math.max(0, lateVol)));
        tensor[ch7Offset + idx] = Math.min(4.0, scene.drainRates[idx] * baseParams.drainageEfficiency * 10.0);
      }
    }
  }

  return tensor;
}
