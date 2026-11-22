import { CpuSweSolver, WebGpuSweSolver } from "./sweSolver";
import type { BenchmarkBackendResult, BenchmarkResult, SceneDefinition, SimulationParameters, SweSolver } from "./types";

const BENCHMARK_STEPS = 120;
const BENCHMARK_DT = 0.05;

async function benchmarkSolver(solver: SweSolver, parameters: SimulationParameters, steps: number, cells: number): Promise<BenchmarkBackendResult> {
  const elapsedMs = Math.max(0.001, await solver.benchmarkCompute(steps, BENCHMARK_DT, parameters));
  return {
    elapsedMs,
    substeps: steps,
    throughput: cells * steps / elapsedMs / 1000,
  };
}

export async function runSolverBenchmark(
  scene: SceneDefinition,
  parameters: SimulationParameters,
  steps = BENCHMARK_STEPS,
): Promise<BenchmarkResult> {
  const cells = scene.grid.width * scene.grid.height;
  const cpuSolver = new CpuSweSolver(scene);
  const cpu = await benchmarkSolver(cpuSolver, parameters, steps, cells);
  cpuSolver.dispose();
  let gpu: BenchmarkBackendResult | null = null;
  let message: string | undefined;
  let speedup: number | null = null;
  if (navigator.gpu) {
    let gpuSolver: WebGpuSweSolver | null = null;
    try {
      gpuSolver = await WebGpuSweSolver.create(scene);
      gpu = await benchmarkSolver(gpuSolver, parameters, steps, cells);
      speedup = cpu.elapsedMs / gpu.elapsedMs;
    } catch (error) {
      message = `WebGPU 跑分不可用：${error instanceof Error ? error.message : "初始化失败"}`;
    } finally {
      gpuSolver?.dispose();
    }
  } else {
    message = "当前浏览器不支持 WebGPU，已展示 CPU TypedArray 吞吐结果。";
  }
  return { steps, cells, cpu, gpu, speedup, message };
}
