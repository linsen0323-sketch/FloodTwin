import { SWE_COMPUTE_SHADER } from "./webgpuKernels";
import type {
  RealtimeTelemetry,
  SceneDefinition,
  SimulationParameters,
  SimulationState,
  SweSolver,
} from "./types";

const MAX_BASE_STEP = 0.05;
const GPU_UNIFORM_STEPS = 128;

function finitePositive(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export function createInitialSimulationState(scene: SceneDefinition): SimulationState {
  const count = scene.grid.width * scene.grid.height;
  return {
    terrain: scene.terrain,
    water: new Float32Array(scene.initialWater),
    fluxL: new Float32Array(count),
    fluxR: new Float32Array(count),
    fluxT: new Float32Array(count),
    fluxB: new Float32Array(count),
    velX: new Float32Array(count),
    velY: new Float32Array(count),
    buildingMask: scene.buildingMask,
    time: 0,
    stepCount: 0,
  };
}

function copySimulationState(target: SimulationState, source: SimulationState): void {
  target.water.set(source.water);
  target.fluxL.set(source.fluxL);
  target.fluxR.set(source.fluxR);
  target.fluxT.set(source.fluxT);
  target.fluxB.set(source.fluxB);
  target.velX.set(source.velX);
  target.velY.set(source.velY);
  target.time = source.time;
  target.stepCount = source.stepCount;
}

function stableStepSize(state: SimulationState, scene: SceneDefinition, parameters: SimulationParameters): number {
  let maxDepth = 0;
  let maxSpeed = 0;
  for (let index = 0; index < state.water.length; index += 1) {
    if (scene.buildingMask[index]) continue;
    maxDepth = Math.max(maxDepth, state.water[index]);
    maxSpeed = Math.max(maxSpeed, Math.abs(state.velX[index]), Math.abs(state.velY[index]));
  }
  const signalSpeed = Math.sqrt(parameters.gravity * maxDepth) + maxSpeed + 0.001;
  return Math.max(0.0001, Math.min(MAX_BASE_STEP, parameters.cflFactor * scene.grid.cellSize / signalSpeed));
}

export class CpuSweSolver implements SweSolver {
  readonly backend = "cpu" as const;
  readonly state: SimulationState;
  private readonly scene: SceneDefinition;
  private elapsedMs = 0;

  constructor(scene: SceneDefinition) {
    this.scene = scene;
    this.state = createInitialSimulationState(scene);
  }

  get lastStepMs(): number {
    return this.elapsedMs;
  }

  async step(dt: number, parameters: SimulationParameters): Promise<void> {
    if (dt <= 0) return;
    const started = performance.now();
    const stableDt = stableStepSize(this.state, this.scene, parameters);
    const substeps = Math.max(1, Math.ceil(dt / stableDt));
    const substep = dt / substeps;
    for (let iteration = 0; iteration < substeps; iteration += 1) {
      this.substep(substep, parameters);
    }
    this.state.time += dt;
    this.state.stepCount += substeps;
    this.elapsedMs = performance.now() - started;
  }

  async benchmarkCompute(substeps: number, dt: number, parameters: SimulationParameters): Promise<number> {
    for (let iteration = 0; iteration < 2; iteration += 1) this.substep(dt, parameters);
    const started = performance.now();
    for (let iteration = 0; iteration < substeps; iteration += 1) this.substep(dt, parameters);
    return performance.now() - started;
  }

  reset(): void {
    this.loadState(createInitialSimulationState(this.scene));
  }

  loadState(source: SimulationState): void {
    copySimulationState(this.state, source);
  }

  syncTerrainAndDrains(): void {
    this.state.terrain = this.scene.terrain;
    this.state.buildingMask = this.scene.buildingMask;
  }

  dispose(): void {}

  private substep(dt: number, parameters: SimulationParameters): void {
    const { width, height, cellSize } = this.scene.grid;
    const { water, fluxL, fluxR, fluxT, fluxB, velX, velY, terrain } = this.state;
    const cellArea = cellSize * cellSize;
    const pipeArea = cellArea * 0.5;
    const rainRate = parameters.rainIntensityMmH / 1000 / 3600;
    const lossRate = (parameters.evaporationMmH + parameters.infiltrationMmH) / 1000 / 3600;

    for (let index = 0; index < water.length; index += 1) {
      if (this.scene.buildingMask[index]) {
        water[index] = 0;
        continue;
      }
      const catchmentRunoff = (parameters.runoffMultiplier - 1) * this.scene.catchmentMask[index];
      const boundaryInflow = parameters.runoffMultiplier * this.scene.inflowWeights[index];
      const rainfall = rainRate * (1 + catchmentRunoff + boundaryInflow);
      const drainage = this.scene.drainRates[index] * parameters.drainageEfficiency * dt / cellArea;
      water[index] = Math.min(20, finitePositive(water[index] + (rainfall - lossRate) * dt - drainage));
    }

    const { gravity, fluxDamping, manningN } = parameters;
    const gravityPipeStep = dt * gravity * pipeArea / cellSize;
    const manningBase = manningN > 0 ? dt * gravity * manningN * manningN / cellSize : 0;

    for (let row = 0; row < height; row += 1) {
      for (let column = 0; column < width; column += 1) {
        const index = row * width + column;
        if (this.scene.buildingMask[index]) {
          fluxL[index] = 0;
          fluxR[index] = 0;
          fluxT[index] = 0;
          fluxB[index] = 0;
          continue;
        }
        const surface = terrain[index] + water[index];
        let manningFactor = 0;
        if (manningBase > 0) {
          const h = Math.max(water[index], 0.01);
          manningFactor = manningBase / (h * Math.cbrt(h) * h);
        }
        fluxL[index] = column === 0 || this.scene.buildingMask[index - 1]
          ? 0
          : this.updatedFlux(fluxL[index], surface - terrain[index - 1] - water[index - 1], fluxDamping, gravityPipeStep, manningFactor);
        fluxR[index] = column === width - 1 || this.scene.buildingMask[index + 1]
          ? 0
          : this.updatedFlux(fluxR[index], surface - terrain[index + 1] - water[index + 1], fluxDamping, gravityPipeStep, manningFactor);
        fluxT[index] = row === 0 || this.scene.buildingMask[index - width]
          ? 0
          : this.updatedFlux(fluxT[index], surface - terrain[index - width] - water[index - width], fluxDamping, gravityPipeStep, manningFactor);
        fluxB[index] = row === height - 1 || this.scene.buildingMask[index + width]
          ? 0
          : this.updatedFlux(fluxB[index], surface - terrain[index + width] - water[index + width], fluxDamping, gravityPipeStep, manningFactor);
      }
    }

    for (let index = 0; index < water.length; index += 1) {
      const outgoing = fluxL[index] + fluxR[index] + fluxT[index] + fluxB[index];
      const scale = outgoing > 1e-8 ? Math.min(1, water[index] * cellArea / (dt * outgoing)) : 1;
      fluxL[index] *= scale;
      fluxR[index] *= scale;
      fluxT[index] *= scale;
      fluxB[index] *= scale;
    }

    for (let row = 0; row < height; row += 1) {
      for (let column = 0; column < width; column += 1) {
        const index = row * width + column;
        if (this.scene.buildingMask[index]) {
          water[index] = 0;
          velX[index] = 0;
          velY[index] = 0;
          continue;
        }
        const outflow = fluxL[index] + fluxR[index] + fluxT[index] + fluxB[index];
        const inflow =
          (column > 0 ? fluxR[index - 1] : 0) +
          (column < width - 1 ? fluxL[index + 1] : 0) +
          (row > 0 ? fluxB[index - width] : 0) +
          (row < height - 1 ? fluxT[index + width] : 0);
        water[index] = Math.min(20, finitePositive(water[index] + dt * (inflow - outflow) / cellArea));
        const depth = Math.max(water[index], 0.06) * cellSize;
        const leftFace = fluxL[index] - (column > 0 ? fluxR[index - 1] : 0);
        const rightFace = fluxR[index] - (column < width - 1 ? fluxL[index + 1] : 0);
        const topFace = fluxT[index] - (row > 0 ? fluxB[index - width] : 0);
        const bottomFace = fluxB[index] - (row < height - 1 ? fluxT[index + width] : 0);
        velX[index] = Math.max(-50, Math.min(50, finiteSigned((rightFace - leftFace) * 0.5 / depth)));
        velY[index] = Math.max(-50, Math.min(50, finiteSigned((bottomFace - topFace) * 0.5 / depth)));
      }
    }
  }

  private updatedFlux(
    current: number,
    surfaceDelta: number,
    fluxDamping: number,
    gravityPipeStep: number,
    manningFactor: number,
  ): number {
    let next = finitePositive(current * fluxDamping + gravityPipeStep * surfaceDelta);
    if (manningFactor > 0 && next > 0) {
      next /= 1 + manningFactor * next;
    }
    return Math.min(100000, finitePositive(next));
  }
}

function finiteSigned(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

export class WebGpuSweSolver implements SweSolver {
  readonly backend = "webgpu" as const;
  readonly state: SimulationState;
  private readonly scene: SceneDefinition;
  private readonly device: GPUDevice;
  private readonly onDeviceLost?: (message: string) => void;
  private readonly buffers: GPUBuffer[] = [];
  private readonly waterBuffer: GPUBuffer;
  private readonly terrainBuffer: GPUBuffer;
  private readonly buildingMaskBuffer: GPUBuffer;
  private readonly drainRatesBuffer: GPUBuffer;
  private readonly fluxBuffer: GPUBuffer;
  private readonly velocityBuffer: GPUBuffer;
  private readonly uniformBuffer: GPUBuffer;
  private readonly waterReadback: GPUBuffer;
  private readonly fluxReadback: GPUBuffer;
  private readonly velocityReadback: GPUBuffer;
  private readonly bindGroup: GPUBindGroup;
  private readonly pipelines: GPUComputePipeline[];
  private readonly uniformStride: number;
  private elapsedMs = 0;
  private disposed = false;
  private operationQueue: Promise<unknown> = Promise.resolve();

  private constructor(
    scene: SceneDefinition,
    device: GPUDevice,
    onDeviceLost?: (message: string) => void,
  ) {
    this.scene = scene;
    this.device = device;
    this.onDeviceLost = onDeviceLost;
    this.state = createInitialSimulationState(scene);
    const count = scene.grid.width * scene.grid.height;
    const byteLength = count * Float32Array.BYTES_PER_ELEMENT;
    const storageUsage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
    this.waterBuffer = this.createBuffer("water", this.state.water, storageUsage);
    this.terrainBuffer = this.createBuffer("terrain", scene.terrain, storageUsage);
    this.buildingMaskBuffer = this.createBuffer("building-mask", Float32Array.from(scene.buildingMask), storageUsage);
    this.drainRatesBuffer = this.createBuffer("drain-rates", scene.drainRates, storageUsage);
    this.fluxBuffer = this.createBuffer("flux", new Float32Array(count * 4), storageUsage);
    this.velocityBuffer = this.createBuffer("velocity", new Float32Array(count * 2), storageUsage);
    this.createBuffer("flux-scale", new Float32Array(count), storageUsage);
    const runoff = new Float32Array(count * 2);
    runoff.set(Float32Array.from(scene.catchmentMask), 0);
    runoff.set(scene.inflowWeights, count);
    this.createBuffer("runoff-and-inflow", runoff, storageUsage);
    this.uniformStride = Math.max(256, device.limits.minUniformBufferOffsetAlignment);
    this.uniformBuffer = device.createBuffer({
      label: "simulation-parameters",
      size: this.uniformStride * GPU_UNIFORM_STEPS,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.buffers.push(this.uniformBuffer);
    this.waterReadback = this.createReadback("water-readback", byteLength);
    this.fluxReadback = this.createReadback("flux-readback", byteLength * 4);
    this.velocityReadback = this.createReadback("velocity-readback", byteLength * 2);

    const layout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: 64 } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } },
        { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
        { binding: 6, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
        { binding: 7, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
        { binding: 8, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } },
      ],
    });
    this.bindGroup = device.createBindGroup({
      layout,
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuffer, offset: 0, size: 64 } },
        { binding: 1, resource: { buffer: this.waterBuffer } },
        { binding: 2, resource: { buffer: this.buffers[1] } },
        { binding: 3, resource: { buffer: this.buffers[2] } },
        { binding: 4, resource: { buffer: this.buffers[3] } },
        { binding: 5, resource: { buffer: this.fluxBuffer } },
        { binding: 6, resource: { buffer: this.velocityBuffer } },
        { binding: 7, resource: { buffer: this.buffers[6] } },
        { binding: 8, resource: { buffer: this.buffers[7] } },
      ],
    });
    const shader = device.createShaderModule({ label: "virtual-pipe-swe", code: SWE_COMPUTE_SHADER });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    this.pipelines = ["applySources", "updateFluxes", "computeScale", "updateWaterAndVelocity", "finalizeFluxes"].map(
      (entryPoint) => device.createComputePipeline({ layout: pipelineLayout, compute: { module: shader, entryPoint } }),
    );
    void device.lost.then((info) => {
      if (!this.disposed) this.onDeviceLost?.(info.message);
    });
  }

  static async create(scene: SceneDefinition, onDeviceLost?: (message: string) => void): Promise<WebGpuSweSolver> {
    if (!navigator.gpu) throw new Error("当前浏览器未提供 WebGPU");
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
    if (!adapter) throw new Error("未检测到可用的 WebGPU 适配器");
    const device = await adapter.requestDevice({ label: "FloodTwin WebGPU Device" });
    device.pushErrorScope("validation");
    const solver = new WebGpuSweSolver(scene, device, onDeviceLost);
    const validationError = await device.popErrorScope();
    if (validationError) {
      solver.dispose();
      throw new Error(validationError.message);
    }
    solver.loadState(createInitialSimulationState(scene));
    return solver;
  }

  get lastStepMs(): number {
    return this.elapsedMs;
  }

  step(dt: number, parameters: SimulationParameters): Promise<void> {
    const operation = this.operationQueue.then(() => this.performStep(dt, parameters));
    this.operationQueue = operation.catch(() => undefined);
    return operation;
  }

  benchmarkCompute(substeps: number, dt: number, parameters: SimulationParameters): Promise<number> {
    const operation = this.operationQueue.then(async () => {
      if (this.disposed) return 0;
      this.encodeChunk(dt, Math.min(2, substeps), parameters, false);
      await this.device.queue.onSubmittedWorkDone();
      const started = performance.now();
      let completed = 0;
      while (completed < substeps) {
        const chunkSize = Math.min(GPU_UNIFORM_STEPS, substeps - completed);
        completed += chunkSize;
        this.encodeChunk(dt, chunkSize, parameters, false);
      }
      await this.device.queue.onSubmittedWorkDone();
      return performance.now() - started;
    });
    this.operationQueue = operation.catch(() => undefined);
    return operation;
  }

  syncFullState(): Promise<void> {
    const operation = this.operationQueue.then(() => this.performFullSync());
    this.operationQueue = operation.catch(() => undefined);
    return operation;
  }

  reset(): void {
    this.loadState(createInitialSimulationState(this.scene));
  }

  loadState(source: SimulationState): void {
    copySimulationState(this.state, source);
    const count = this.state.water.length;
    const flux = new Float32Array(count * 4);
    flux.set(source.fluxL, 0);
    flux.set(source.fluxR, count);
    flux.set(source.fluxT, count * 2);
    flux.set(source.fluxB, count * 3);
    const velocity = new Float32Array(count * 2);
    velocity.set(source.velX, 0);
    velocity.set(source.velY, count);
    this.device.queue.writeBuffer(this.waterBuffer, 0, new Float32Array(source.water));
    this.device.queue.writeBuffer(this.fluxBuffer, 0, flux);
    this.device.queue.writeBuffer(this.velocityBuffer, 0, velocity);
  }

  syncTerrainAndDrains(): void {
    this.state.terrain = this.scene.terrain;
    this.state.buildingMask = this.scene.buildingMask;
    this.device.queue.writeBuffer(this.terrainBuffer, 0, new Float32Array(this.scene.terrain));
    this.device.queue.writeBuffer(this.buildingMaskBuffer, 0, Float32Array.from(this.scene.buildingMask));
    this.device.queue.writeBuffer(this.drainRatesBuffer, 0, new Float32Array(this.scene.drainRates));
  }

  dispose(): void {
    this.disposed = true;
    for (const buffer of this.buffers) buffer.destroy();
    this.waterReadback.destroy();
    this.fluxReadback.destroy();
    this.velocityReadback.destroy();
    this.device.destroy();
  }

  private async performStep(dt: number, parameters: SimulationParameters): Promise<void> {
    if (dt <= 0 || this.disposed) return;
    const started = performance.now();
    const stableDt = stableStepSize(this.state, this.scene, parameters);
    const substeps = Math.max(1, Math.ceil(dt / stableDt));
    const substep = dt / substeps;
    let completed = 0;
    while (completed < substeps) {
      const chunkSize = Math.min(GPU_UNIFORM_STEPS, substeps - completed);
      completed += chunkSize;
      this.encodeChunk(substep, chunkSize, parameters, completed === substeps);
    }
    await this.readbackState();
    this.state.time += dt;
    this.state.stepCount += substeps;
    this.elapsedMs = performance.now() - started;
  }

  private async performFullSync(): Promise<void> {
    if (this.disposed) return;
    const byteLength = this.state.water.length * Float32Array.BYTES_PER_ELEMENT * 4;
    const encoder = this.device.createCommandEncoder();
    encoder.copyBufferToBuffer(this.fluxBuffer, 0, this.fluxReadback, 0, byteLength);
    this.device.queue.submit([encoder.finish()]);
    await this.fluxReadback.mapAsync(GPUMapMode.READ);
    const count = this.state.water.length;
    const flux = new Float32Array(this.fluxReadback.getMappedRange());
    this.state.fluxL.set(flux.subarray(0, count));
    this.state.fluxR.set(flux.subarray(count, count * 2));
    this.state.fluxT.set(flux.subarray(count * 2, count * 3));
    this.state.fluxB.set(flux.subarray(count * 3, count * 4));
    this.fluxReadback.unmap();
  }

  private encodeChunk(dt: number, steps: number, parameters: SimulationParameters, copyResult: boolean): void {
    const encoder = this.device.createCommandEncoder();
    const workgroups = Math.ceil(this.state.water.length / 64);
    for (let iteration = 0; iteration < steps; iteration += 1) {
      const offset = iteration * this.uniformStride;
      this.writeParameters(offset, dt, parameters);
      const pass = encoder.beginComputePass();
      pass.setBindGroup(0, this.bindGroup, [offset]);
      for (const pipeline of this.pipelines) {
        pass.setPipeline(pipeline);
        pass.dispatchWorkgroups(workgroups);
      }
      pass.end();
    }
    if (copyResult) {
      const byteLength = this.state.water.length * Float32Array.BYTES_PER_ELEMENT;
      encoder.copyBufferToBuffer(this.waterBuffer, 0, this.waterReadback, 0, byteLength);
      encoder.copyBufferToBuffer(this.velocityBuffer, 0, this.velocityReadback, 0, byteLength * 2);
    }
    this.device.queue.submit([encoder.finish()]);
  }

  private writeParameters(offset: number, dt: number, parameters: SimulationParameters): void {
    const data = new ArrayBuffer(64);
    const floats = new Float32Array(data);
    const integers = new Uint32Array(data);
    const { width, height, cellSize } = this.scene.grid;
    floats[0] = dt;
    floats[1] = parameters.rainIntensityMmH / 1000 / 3600;
    floats[2] = parameters.evaporationMmH / 1000 / 3600;
    floats[3] = parameters.infiltrationMmH / 1000 / 3600;
    floats[4] = parameters.drainageEfficiency;
    floats[5] = parameters.gravity;
    floats[6] = cellSize;
    floats[7] = cellSize * cellSize;
    floats[8] = cellSize * cellSize * 0.5;
    floats[9] = parameters.fluxDamping;
    integers[10] = width;
    integers[11] = height;
    integers[12] = width * height;
    floats[13] = parameters.runoffMultiplier;
    floats[14] = parameters.manningN;
    this.device.queue.writeBuffer(this.uniformBuffer, offset, data);
  }

  private async readbackState(): Promise<void> {
    await Promise.all([
      this.waterReadback.mapAsync(GPUMapMode.READ),
      this.velocityReadback.mapAsync(GPUMapMode.READ),
    ]);
    const count = this.state.water.length;
    this.state.water.set(new Float32Array(this.waterReadback.getMappedRange()));
    const velocity = new Float32Array(this.velocityReadback.getMappedRange());
    this.state.velX.set(velocity.subarray(0, count));
    this.state.velY.set(velocity.subarray(count, count * 2));
    for (let index = 0; index < count; index += 1) {
      this.state.water[index] = Math.min(20, finitePositive(this.state.water[index]));
      this.state.velX[index] = finiteSigned(this.state.velX[index]);
      this.state.velY[index] = finiteSigned(this.state.velY[index]);
    }
    this.waterReadback.unmap();
    this.velocityReadback.unmap();
  }

  private createBuffer(label: string, data: Float32Array, usage: GPUBufferUsageFlags): GPUBuffer {
    const upload = new Float32Array(data);
    const buffer = this.device.createBuffer({ label, size: upload.byteLength, usage });
    this.device.queue.writeBuffer(buffer, 0, upload);
    this.buffers.push(buffer);
    return buffer;
  }

  private createReadback(label: string, size: number): GPUBuffer {
    return this.device.createBuffer({ label, size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  }
}

export function calculateTelemetry(scene: SceneDefinition, state: SimulationState): RealtimeTelemetry {
  const cellArea = scene.grid.cellSize * scene.grid.cellSize;
  let maxDepth = 0;
  let maxVelocity = 0;
  let maxHazardRating = 0;
  let totalVolume = 0;
  let nursingDepth = 0;
  let nursingCells = 0;
  let openCells = 0;
  let warningCells = 0;
  let dangerCells = 0;
  for (let index = 0; index < state.water.length; index += 1) {
    if (scene.buildingMask[index]) continue;
    const depth = state.water[index];
    const speed = Math.hypot(state.velX[index], state.velY[index]);
    // 人员涉水危险度 HR（依据 Defra/EA FD2321 简化：HR = h*(v+0.5) + DF）
    const df = speed > 2 ? 1 : depth > 0.25 ? 0.5 : 0;
    const hazardRating = depth <= 0.01 ? 0 : depth * (speed + 0.5) + df;
    openCells += 1;
    totalVolume += depth * cellArea;
    maxDepth = Math.max(maxDepth, depth);
    maxVelocity = Math.max(maxVelocity, speed);
    maxHazardRating = Math.max(maxHazardRating, hazardRating);
    if (hazardRating > 0.75) warningCells += 1;
    if (hazardRating > 1.25) dangerCells += 1;
    if (scene.nursingHomeMask[index]) {
      nursingDepth += depth;
      nursingCells += 1;
    }
  }
  return {
    maxDepth,
    nursingHomeDepth: nursingCells ? nursingDepth / nursingCells : 0,
    dangerCoverage: openCells ? dangerCells / openCells * 100 : 0,
    warningCoverage: openCells ? warningCells / openCells * 100 : 0,
    maxHazardRating,
    totalVolume,
    averageDepth: openCells ? totalVolume / cellArea / openCells : 0,
    maxVelocity,
    simulationTime: state.time,
    stepCount: state.stepCount,
  };
}
