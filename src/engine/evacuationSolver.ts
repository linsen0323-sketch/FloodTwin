import { computeEvacuationFlowField, createEmptyFlowField } from "./evacuationField";
import type {
  EvacuationTelemetry,
  EvacuationState,
  SceneDefinition,
  SimulationParameters,
  SimulationState,
  SpawnZone,
} from "./types";

export const AGENT_RESIDENT = 0;
export const AGENT_VULNERABLE = 1;
export const AGENT_EVACUATING = 0;
export const AGENT_SAFE = 1;
export const AGENT_TRAPPED = 2;

const SPATIAL_CELL_SIZE = 2;

export interface EvacuationSolverOptions {
  useWorker?: boolean;
  fieldIntervalSec?: number;
  realtimeThrottleMs?: number;
}

export class EvacuationSolver {
  readonly state: EvacuationState;
  private readonly scene: SceneDefinition;
  private readonly useWorker: boolean;
  private readonly fieldIntervalSec: number;
  private readonly realtimeThrottleMs: number;
  private readonly spatialSize: number;
  private readonly spatialHeads: Int32Array;
  private readonly spatialNext: Int32Array;
  private readonly preparationTimes: Float32Array;
  private randomState = 0x9e3779b9;
  private activated = false;
  private activationTime = 0;
  private lastFieldTime = -Infinity;
  private lastFieldReal = -Infinity;
  private waterSignature = 0;
  private boundaryForceX = 0;
  private boundaryForceZ = 0;
  private telemetryValue: EvacuationTelemetry;
  private worker: Worker | null = null;
  private fieldPending = false;
  private fieldRequestVersion = 0;
  private latestWater: Float32Array;

  constructor(scene: SceneDefinition, count = 360, options: EvacuationSolverOptions = {}) {
    this.scene = scene;
    this.useWorker = options.useWorker ?? true;
    this.fieldIntervalSec = options.fieldIntervalSec ?? 0.4;
    this.realtimeThrottleMs = options.realtimeThrottleMs ?? 60;
    const cells = scene.grid.width * scene.grid.height;
    this.spatialSize = Math.ceil(scene.grid.worldSize / SPATIAL_CELL_SIZE);
    this.spatialHeads = new Int32Array(this.spatialSize * this.spatialSize);
    this.spatialNext = new Int32Array(count);
    this.preparationTimes = new Float32Array(count);
    this.state = {
      count,
      x: new Float32Array(count),
      z: new Float32Array(count),
      vx: new Float32Array(count),
      vz: new Float32Array(count),
      kind: new Uint8Array(count),
      status: new Uint8Array(count),
      time: 0,
      fieldVersion: 0,
      flowField: createEmptyFlowField(cells),
    };
    this.telemetryValue = {
      total: count,
      safe: 0,
      evacuating: count,
      trapped: 0,
      trappedElderly: 0,
      peakTrapped: 0,
      peakTrappedElderly: 0,
      completion: 0,
      fieldUpdates: 0,
      lastFieldMs: 0,
    };
    this.latestWater = scene.initialWater;
    if (this.useWorker) this.initializeWorker();
    this.reset();
  }

  get telemetry(): EvacuationTelemetry {
    return this.telemetryValue;
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    this.fieldPending = false;
  }

  syncEnvironment(): void {
    this.lastFieldTime = -Infinity;
    if (this.worker) {
      const terrain = new Float32Array(this.scene.terrain);
      const buildingMask = new Uint8Array(this.scene.buildingMask);
      this.worker.postMessage({ type: "environment", terrain, buildingMask, shelters: this.scene.shelters }, [terrain.buffer, buildingMask.buffer]);
    }
    this.relocateBlockedAgents();
    this.requestFieldRebuild(this.latestWater);
  }

  private relocateBlockedAgents(): void {
    for (let agent = 0; agent < this.state.count; agent += 1) {
      if (this.state.status[agent] === AGENT_SAFE) continue;
      if (this.isPassable(this.state.x[agent], this.state.z[agent])) continue;
      const open = this.findOpenPosition(this.state.x[agent], this.state.z[agent]);
      this.state.x[agent] = open.x;
      this.state.z[agent] = open.z;
      this.state.vx[agent] = 0;
      this.state.vz[agent] = 0;
    }
  }

  reset(): void {
    this.randomState = 0x9e3779b9 ^ this.scene.id.length * 0x85ebca6b;
    this.activated = false;
    this.activationTime = 0;
    this.lastFieldTime = -Infinity;
    this.lastFieldReal = -Infinity;
    this.state.time = 0;
    this.state.fieldVersion = 0;
    this.telemetryValue = { ...this.telemetryValue, peakTrapped: 0, peakTrappedElderly: 0, fieldUpdates: 0, lastFieldMs: 0 };
    this.state.status.fill(AGENT_EVACUATING);
    this.state.vx.fill(0);
    this.state.vz.fill(0);
    const vulnerableCount = Math.round(this.state.count * 0.28);
    for (let agent = 0; agent < this.state.count; agent += 1) {
      const kind = agent < vulnerableCount ? AGENT_VULNERABLE : AGENT_RESIDENT;
      this.state.kind[agent] = kind;
      this.preparationTimes[agent] = kind === AGENT_VULNERABLE ? 22 + (agent * 37 % 160) / 10 : 0;
      this.spawnAgent(agent, kind);
    }
    this.rebuildFields(this.scene.initialWater);
    if (this.worker) this.requestFieldRebuild(this.scene.initialWater);
    this.lastFieldTime = 0;
    this.waterSignature = this.computeWaterSignature(this.scene.initialWater);
    this.updateTelemetry();
  }

  step(dt: number, simulation: SimulationState, parameters: SimulationParameters): EvacuationTelemetry {
    this.state.time = simulation.time;
    if (!this.activated && (parameters.rainIntensityMmH >= 65 || this.detectLocalThreat(simulation.water))) {
      this.activated = true;
      this.activationTime = simulation.time;
    }
    const now = performance.now();
    const timeDue = simulation.time - this.lastFieldTime >= this.fieldIntervalSec;
    const signature = this.realtimeThrottleMs > 0 ? this.computeWaterSignature(simulation.water) : 0;
    const waterChanged = this.realtimeThrottleMs > 0 && Math.abs(signature - this.waterSignature) > 0.65;
    const realReady = this.realtimeThrottleMs === 0 || now - this.lastFieldReal >= this.realtimeThrottleMs;
    if ((timeDue || waterChanged) && !this.fieldPending && realReady) {
      this.requestFieldRebuild(simulation.water);
      this.lastFieldTime = simulation.time;
      this.lastFieldReal = now;
      this.waterSignature = signature;
    }
    if (this.activated && dt > 0) {
      const substeps = Math.max(1, Math.ceil(dt / 0.08));
      const substep = dt / substeps;
      for (let iteration = 0; iteration < substeps; iteration += 1) {
        this.moveAgents(substep, simulation.water);
      }
    }
    this.updateTelemetry();
    return this.telemetryValue;
  }

  private initializeWorker(): void {
    if (!this.useWorker || typeof Worker === "undefined") return;
    try {
      this.worker = new Worker(new URL("./evacuationWorker.ts", import.meta.url), { type: "module" });
      this.worker.onmessage = (event: MessageEvent<{ version: number; computeMs: number; field: EvacuationState["flowField"] }>) => {
        if (event.data.version !== this.fieldRequestVersion) return;
        this.fieldPending = false;
        this.state.flowField = event.data.field;
        this.state.fieldVersion += 1;
        this.telemetryValue = {
          ...this.telemetryValue,
          fieldUpdates: this.state.fieldVersion,
          lastFieldMs: event.data.computeMs,
        };
      };
      this.worker.onerror = (event) => {
        event.preventDefault();
        this.worker?.terminate();
        this.worker = null;
        this.fieldPending = false;
        this.rebuildFields(this.latestWater);
      };
      this.worker.postMessage({
        type: "init",
        scene: {
          grid: this.scene.grid,
          terrain: new Float32Array(this.scene.terrain),
          buildingMask: new Uint8Array(this.scene.buildingMask),
          shelters: this.scene.shelters,
        },
      });
    } catch {
      this.worker = null;
    }
  }

  private requestFieldRebuild(water: Float32Array): void {
    this.latestWater = water;
    if (!this.worker) {
      this.rebuildFields(water);
      return;
    }
    const version = ++this.fieldRequestVersion;
    this.fieldPending = true;
    const snapshot = new Float32Array(water);
    this.worker.postMessage({ type: "compute", water: snapshot, version }, [snapshot.buffer]);
  }

  private rebuildFields(water: Float32Array): void {
    const started = performance.now();
    this.state.flowField = computeEvacuationFlowField(this.scene, water);
    this.state.fieldVersion += 1;
    this.telemetryValue = {
      ...this.telemetryValue,
      fieldUpdates: this.state.fieldVersion,
      lastFieldMs: performance.now() - started,
    };
  }

  private moveAgents(dt: number, water: Float32Array): void {
    this.buildSpatialIndex();
    for (let agent = 0; agent < this.state.count; agent += 1) {
      if (this.state.status[agent] === AGENT_SAFE) continue;
      const vulnerable = this.state.kind[agent] === AGENT_VULNERABLE;
      const depth = this.sampleWater(water, this.state.x[agent], this.state.z[agent]);
      if (this.state.status[agent] === AGENT_TRAPPED) {
        if (depth < (vulnerable ? 0.16 : 0.35)) this.state.status[agent] = AGENT_EVACUATING;
        else {
          this.state.vx[agent] = 0;
          this.state.vz[agent] = 0;
          continue;
        }
      }
      if (this.isAtShelter(agent)) {
        this.state.status[agent] = AGENT_SAFE;
        this.state.vx[agent] = 0;
        this.state.vz[agent] = 0;
        continue;
      }
      if (depth > (vulnerable ? 0.25 : 0.55)) {
        this.state.status[agent] = AGENT_TRAPPED;
        this.state.vx[agent] = 0;
        this.state.vz[agent] = 0;
        continue;
      }
      if (vulnerable && this.state.time - this.activationTime < this.preparationTimes[agent]) {
        this.state.vx[agent] = 0;
        this.state.vz[agent] = 0;
        continue;
      }
      const fieldX = vulnerable ? this.state.flowField.vulnerableDirX : this.state.flowField.residentDirX;
      const fieldY = vulnerable ? this.state.flowField.vulnerableDirY : this.state.flowField.residentDirY;
      const direction = this.sampleDirection(fieldX, fieldY, this.state.x[agent], this.state.z[agent]);
      const baseSpeed = vulnerable ? 0.65 : 1.4;
      const slowdown = vulnerable
        ? Math.max(0.08, 1 / (1 + Math.max(0, depth - 0.03) * 6)) * (depth > 0.15 ? 0.48 : 1)
        : Math.max(0.12, 1 / (1 + Math.max(0, depth - 0.05) * 2.8)) * (depth > 0.25 ? 0.58 : 1);
      const desiredX = direction.x * baseSpeed * slowdown;
      const desiredZ = direction.y * baseSpeed * slowdown;
      let repulsionX = 0;
      let repulsionZ = 0;
      const spatialColumn = this.spatialCoordinate(this.state.x[agent]);
      const spatialRow = this.spatialCoordinate(this.state.z[agent]);
      for (let dz = -1; dz <= 1; dz += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const column = spatialColumn + dx;
          const row = spatialRow + dz;
          if (column < 0 || column >= this.spatialSize || row < 0 || row >= this.spatialSize) continue;
          let neighbor = this.spatialHeads[row * this.spatialSize + column];
          while (neighbor >= 0) {
            if (neighbor !== agent && this.state.status[neighbor] !== AGENT_SAFE) {
              const offsetX = this.state.x[agent] - this.state.x[neighbor];
              const offsetZ = this.state.z[agent] - this.state.z[neighbor];
              const distance = Math.hypot(offsetX, offsetZ);
              if (distance < 0.82) {
                const safeDistance = Math.max(0.04, distance);
                const strength = (0.82 - safeDistance) * (vulnerable ? 5.4 : 4.2);
                repulsionX += offsetX / safeDistance * strength;
                repulsionZ += offsetZ / safeDistance * strength;
              }
            }
            neighbor = this.spatialNext[neighbor];
          }
        }
      }
      this.computeBuildingForce(agent);
      const response = Math.min(1, dt * 5);
      let velocityX = this.state.vx[agent] + (desiredX - this.state.vx[agent]) * response + (repulsionX + this.boundaryForceX) * dt;
      let velocityZ = this.state.vz[agent] + (desiredZ - this.state.vz[agent]) * response + (repulsionZ + this.boundaryForceZ) * dt;
      const speed = Math.hypot(velocityX, velocityZ);
      const maxSpeed = baseSpeed * 1.35;
      if (speed > maxSpeed) {
        velocityX = velocityX / speed * maxSpeed;
        velocityZ = velocityZ / speed * maxSpeed;
      }
      const currentX = this.state.x[agent];
      const currentZ = this.state.z[agent];
      const nextX = currentX + velocityX * dt;
      const nextZ = currentZ + velocityZ * dt;
      if (this.isPassable(nextX, nextZ)) {
        this.state.x[agent] = nextX;
        this.state.z[agent] = nextZ;
      } else if (this.isPassable(nextX, currentZ)) {
        this.state.x[agent] = nextX;
        velocityZ = 0;
      } else if (this.isPassable(currentX, nextZ)) {
        this.state.z[agent] = nextZ;
        velocityX = 0;
      } else {
        velocityX = 0;
        velocityZ = 0;
      }
      this.state.vx[agent] = velocityX;
      this.state.vz[agent] = velocityZ;
      if (this.isAtShelter(agent)) {
        this.state.status[agent] = AGENT_SAFE;
        this.state.vx[agent] = 0;
        this.state.vz[agent] = 0;
      }
    }
  }

  private buildSpatialIndex(): void {
    this.spatialHeads.fill(-1);
    for (let agent = 0; agent < this.state.count; agent += 1) {
      if (this.state.status[agent] === AGENT_SAFE) continue;
      const column = this.spatialCoordinate(this.state.x[agent]);
      const row = this.spatialCoordinate(this.state.z[agent]);
      const cell = row * this.spatialSize + column;
      this.spatialNext[agent] = this.spatialHeads[cell];
      this.spatialHeads[cell] = agent;
    }
  }

  private computeBuildingForce(agent: number): void {
    const { width, height, cellSize } = this.scene.grid;
    const centerColumn = this.worldToGrid(this.state.x[agent], width);
    const centerRow = this.worldToGrid(this.state.z[agent], height);
    this.boundaryForceX = 0;
    this.boundaryForceZ = 0;
    for (let dz = -1; dz <= 1; dz += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        const column = centerColumn + dx;
        const row = centerRow + dz;
        if (column < 0 || column >= width || row < 0 || row >= height) continue;
        if (!this.scene.buildingMask[row * width + column]) continue;
        const centerX = (column - (width - 1) / 2) * cellSize;
        const centerZ = (row - (height - 1) / 2) * cellSize;
        const nearestX = Math.max(centerX - cellSize / 2, Math.min(centerX + cellSize / 2, this.state.x[agent]));
        const nearestZ = Math.max(centerZ - cellSize / 2, Math.min(centerZ + cellSize / 2, this.state.z[agent]));
        let offsetX = this.state.x[agent] - nearestX;
        let offsetZ = this.state.z[agent] - nearestZ;
        let distance = Math.hypot(offsetX, offsetZ);
        if (distance < 0.02) {
          offsetX = this.state.x[agent] - centerX || 0.01;
          offsetZ = this.state.z[agent] - centerZ;
          distance = Math.hypot(offsetX, offsetZ);
        }
        if (distance < 0.65) {
          const strength = (0.65 - distance) * 9;
          this.boundaryForceX += offsetX / Math.max(0.02, distance) * strength;
          this.boundaryForceZ += offsetZ / Math.max(0.02, distance) * strength;
        }
      }
    }
  }

  private spawnAgent(agent: number, kind: number): void {
    const group = kind === AGENT_VULNERABLE ? "vulnerable" : "resident";
    const zones = this.scene.spawnZones.filter((zone) => zone.group === group || zone.group === "mixed");
    const totalWeight = zones.reduce((sum, zone) => sum + zone.weight, 0);
    let selection = this.random() * totalWeight;
    let zone: SpawnZone = zones[0];
    for (const candidate of zones) {
      selection -= candidate.weight;
      if (selection <= 0) {
        zone = candidate;
        break;
      }
    }
    for (let attempt = 0; attempt < 24; attempt += 1) {
      const angle = this.random() * Math.PI * 2;
      const radius = Math.sqrt(this.random()) * zone.radius;
      const x = zone.x + Math.cos(angle) * radius;
      const z = zone.z + Math.sin(angle) * radius;
      if (this.isPassable(x, z) && this.sampleWater(this.scene.initialWater, x, z) < (kind === AGENT_VULNERABLE ? 0.22 : 0.45)) {
        this.state.x[agent] = x;
        this.state.z[agent] = z;
        return;
      }
    }
    const fallback = this.findOpenPosition(zone.x, zone.z);
    this.state.x[agent] = fallback.x;
    this.state.z[agent] = fallback.z;
  }

  private findOpenPosition(x: number, z: number): { x: number; z: number } {
    for (let radius = 0; radius < 20; radius += 1) {
      for (let angle = 0; angle < 16; angle += 1) {
        const candidateX = x + Math.cos(angle / 16 * Math.PI * 2) * radius;
        const candidateZ = z + Math.sin(angle / 16 * Math.PI * 2) * radius;
        if (this.isPassable(candidateX, candidateZ)) return { x: candidateX, z: candidateZ };
      }
    }
    return { x: 0, z: 0 };
  }

  private detectLocalThreat(water: Float32Array): boolean {
    for (let agent = 0; agent < this.state.count; agent += 1) {
      const threshold = this.state.kind[agent] === AGENT_VULNERABLE ? 0.16 : 0.32;
      if (this.sampleWater(water, this.state.x[agent], this.state.z[agent]) > threshold) return true;
    }
    return false;
  }

  private updateTelemetry(): void {
    let safe = 0;
    let trapped = 0;
    let trappedElderly = 0;
    for (let agent = 0; agent < this.state.count; agent += 1) {
      if (this.state.status[agent] === AGENT_SAFE) safe += 1;
      else if (this.state.status[agent] === AGENT_TRAPPED) {
        trapped += 1;
        if (this.state.kind[agent] === AGENT_VULNERABLE) trappedElderly += 1;
      }
    }
    this.telemetryValue = {
      total: this.state.count,
      safe,
      trapped,
      trappedElderly,
      peakTrapped: Math.max(this.telemetryValue.peakTrapped, trapped),
      peakTrappedElderly: Math.max(this.telemetryValue.peakTrappedElderly, trappedElderly),
      evacuating: this.state.count - safe - trapped,
      completion: safe / this.state.count * 100,
      fieldUpdates: this.state.fieldVersion,
      lastFieldMs: this.telemetryValue.lastFieldMs,
    };
  }

  private computeWaterSignature(water: Float32Array): number {
    let signature = 0;
    let maximum = 0;
    for (let index = 0; index < water.length; index += 16) {
      signature += water[index];
      maximum = Math.max(maximum, water[index]);
    }
    return signature + maximum * 24;
  }

  private sampleDirection(fieldX: Float32Array, fieldY: Float32Array, x: number, z: number): { x: number; y: number } {
    const { width, height, cellSize } = this.scene.grid;
    const gridX = Math.max(0, Math.min(width - 1.001, x / cellSize + (width - 1) / 2));
    const gridY = Math.max(0, Math.min(height - 1.001, z / cellSize + (height - 1) / 2));
    const column = Math.floor(gridX);
    const row = Math.floor(gridY);
    const fx = gridX - column;
    const fy = gridY - row;
    const topLeft = row * width + column;
    const topRight = topLeft + 1;
    const bottomLeft = topLeft + width;
    const bottomRight = bottomLeft + 1;
    const directionX = (fieldX[topLeft] * (1 - fx) + fieldX[topRight] * fx) * (1 - fy) + (fieldX[bottomLeft] * (1 - fx) + fieldX[bottomRight] * fx) * fy;
    const directionY = (fieldY[topLeft] * (1 - fx) + fieldY[topRight] * fx) * (1 - fy) + (fieldY[bottomLeft] * (1 - fx) + fieldY[bottomRight] * fx) * fy;
    const length = Math.hypot(directionX, directionY);
    return length > 1e-5 ? { x: directionX / length, y: directionY / length } : { x: 0, y: 0 };
  }

  private sampleWater(water: Float32Array, x: number, z: number): number {
    return water[this.gridIndex(x, z)];
  }

  private isPassable(x: number, z: number): boolean {
    const half = this.scene.grid.worldSize / 2 - 0.6;
    if (x < -half || x > half || z < -half || z > half) return false;
    return !this.scene.buildingMask[this.gridIndex(x, z)];
  }

  private isAtShelter(agent: number): boolean {
    return this.scene.shelters.some((shelter) => Math.hypot(this.state.x[agent] - shelter.x, this.state.z[agent] - shelter.z) <= shelter.radius * 0.72);
  }

  private gridIndex(x: number, z: number): number {
    const column = this.worldToGrid(x, this.scene.grid.width);
    const row = this.worldToGrid(z, this.scene.grid.height);
    return row * this.scene.grid.width + column;
  }

  private worldToGrid(value: number, size: number): number {
    return Math.max(0, Math.min(size - 1, Math.round(value / this.scene.grid.cellSize + (size - 1) / 2)));
  }

  private spatialCoordinate(value: number): number {
    return Math.max(0, Math.min(this.spatialSize - 1, Math.floor((value + this.scene.grid.worldSize / 2) / SPATIAL_CELL_SIZE)));
  }

  private random(): number {
    let value = this.randomState | 0;
    value ^= value << 13;
    value ^= value >>> 17;
    value ^= value << 5;
    this.randomState = value >>> 0;
    return this.randomState / 4294967296;
  }
}
