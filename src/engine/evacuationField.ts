import type { EvacuationFlowField, SceneDefinition } from "./types";

const SQRT2 = Math.sqrt(2);

class MinHeap {
  private indices: number[] = [];
  private costs: number[] = [];
  currentCost = 0;

  clear(): void {
    this.indices.length = 0;
    this.costs.length = 0;
  }

  push(index: number, cost: number): void {
    let position = this.indices.length;
    this.indices.push(index);
    this.costs.push(cost);
    while (position > 0) {
      const parent = (position - 1) >> 1;
      if (this.costs[parent] <= cost) break;
      this.indices[position] = this.indices[parent];
      this.costs[position] = this.costs[parent];
      position = parent;
    }
    this.indices[position] = index;
    this.costs[position] = cost;
  }

  pop(): number {
    if (!this.indices.length) return -1;
    const result = this.indices[0];
    this.currentCost = this.costs[0];
    const lastIndex = this.indices.pop()!;
    const lastCost = this.costs.pop()!;
    if (!this.indices.length) return result;
    let position = 0;
    while (true) {
      const left = position * 2 + 1;
      if (left >= this.indices.length) break;
      const right = left + 1;
      const child = right < this.indices.length && this.costs[right] < this.costs[left] ? right : left;
      if (this.costs[child] >= lastCost) break;
      this.indices[position] = this.indices[child];
      this.costs[position] = this.costs[child];
      position = child;
    }
    this.indices[position] = lastIndex;
    this.costs[position] = lastCost;
    return result;
  }
}

function worldToGrid(value: number, size: number): number {
  return Math.max(0, Math.min(size - 1, Math.round(value + (size - 1) / 2)));
}

function waterRisk(depth: number, vulnerable: boolean): number {
  const onset = vulnerable ? 0.06 : 0.12;
  const scale = vulnerable ? 0.15 : 0.25;
  const excess = Math.max(0, depth - onset) / scale;
  let risk = (vulnerable ? 28 : 15) * excess * excess;
  if (vulnerable && depth > 0.15) risk += (depth - 0.15) * 45;
  if (!vulnerable && depth > 0.25) risk += (depth - 0.25) * 24;
  if (depth > (vulnerable ? 0.25 : 0.55)) risk += vulnerable ? 180 : 110;
  return risk;
}

function computeCostField(
  scene: SceneDefinition,
  water: Float32Array,
  vulnerable: boolean,
  distances: Float32Array,
  heap: MinHeap,
): void {
  const { width, height, cellSize } = scene.grid;
  distances.fill(Infinity);
  heap.clear();
  for (const shelter of scene.shelters) {
    const minColumn = worldToGrid(shelter.x - shelter.radius, width);
    const maxColumn = worldToGrid(shelter.x + shelter.radius, width);
    const minRow = worldToGrid(shelter.z - shelter.radius, height);
    const maxRow = worldToGrid(shelter.z + shelter.radius, height);
    for (let row = minRow; row <= maxRow; row += 1) {
      for (let column = minColumn; column <= maxColumn; column += 1) {
        const index = row * width + column;
        if (scene.buildingMask[index]) continue;
        const x = (column - (width - 1) / 2) * cellSize;
        const z = (row - (height - 1) / 2) * cellSize;
        if (Math.hypot(x - shelter.x, z - shelter.z) <= shelter.radius * 0.8) {
          distances[index] = 0;
          heap.push(index, 0);
        }
      }
    }
  }
  while (true) {
    const current = heap.pop();
    if (current < 0) break;
    const currentCost = heap.currentCost;
    if (currentCost > distances[current]) continue;
    const row = Math.floor(current / width);
    const column = current % width;
    for (let dz = -1; dz <= 1; dz += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        if (!dx && !dz) continue;
        const nextColumn = column + dx;
        const nextRow = row + dz;
        if (nextColumn < 0 || nextColumn >= width || nextRow < 0 || nextRow >= height) continue;
        const next = nextRow * width + nextColumn;
        if (scene.buildingMask[next]) continue;
        if (dx && dz && (scene.buildingMask[row * width + nextColumn] || scene.buildingMask[nextRow * width + column])) continue;
        const stepLength = cellSize * (dx && dz ? SQRT2 : 1);
        const rise = scene.terrain[current] - scene.terrain[next];
        const depth = (water[current] + water[next]) * 0.5;
        const slopeCost = 1 + Math.abs(rise) * 1.8 + Math.max(0, rise) * 1.1;
        const candidate = currentCost + stepLength * slopeCost + waterRisk(depth, vulnerable) * stepLength;
        if (candidate < distances[next]) {
          distances[next] = candidate;
          heap.push(next, candidate);
        }
      }
    }
  }
}

function computeDirections(
  scene: SceneDefinition,
  distances: Float32Array,
  dirX: Float32Array,
  dirY: Float32Array,
  smoothX: Float32Array,
  smoothY: Float32Array,
): void {
  const { width, height, cellSize } = scene.grid;
  dirX.fill(0);
  dirY.fill(0);
  for (let row = 0; row < height; row += 1) {
    for (let column = 0; column < width; column += 1) {
      const index = row * width + column;
      if (scene.buildingMask[index] || !Number.isFinite(distances[index])) continue;
      const left = column > 0 ? distances[index - 1] : distances[index];
      const right = column < width - 1 ? distances[index + 1] : distances[index];
      const top = row > 0 ? distances[index - width] : distances[index];
      const bottom = row < height - 1 ? distances[index + width] : distances[index];
      let gradientX = (Number.isFinite(right) ? right : distances[index]) - (Number.isFinite(left) ? left : distances[index]);
      let gradientY = (Number.isFinite(bottom) ? bottom : distances[index]) - (Number.isFinite(top) ? top : distances[index]);
      gradientX /= 2 * cellSize;
      gradientY /= 2 * cellSize;
      let length = Math.hypot(gradientX, gradientY);
      if (length > 1e-5) {
        dirX[index] = -gradientX / length;
        dirY[index] = -gradientY / length;
        continue;
      }
      let best = distances[index];
      let bestX = 0;
      let bestY = 0;
      for (let dz = -1; dz <= 1; dz += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (!dx && !dz) continue;
          const nextColumn = column + dx;
          const nextRow = row + dz;
          if (nextColumn < 0 || nextColumn >= width || nextRow < 0 || nextRow >= height) continue;
          const next = nextRow * width + nextColumn;
          if (distances[next] < best) {
            best = distances[next];
            bestX = dx;
            bestY = dz;
          }
        }
      }
      length = Math.hypot(bestX, bestY);
      if (length) {
        dirX[index] = bestX / length;
        dirY[index] = bestY / length;
      }
    }
  }
  smoothX.set(dirX);
  smoothY.set(dirY);
  for (let row = 1; row < height - 1; row += 1) {
    for (let column = 1; column < width - 1; column += 1) {
      const index = row * width + column;
      if (scene.buildingMask[index]) continue;
      let sumX = smoothX[index] * 2;
      let sumY = smoothY[index] * 2;
      for (let dz = -1; dz <= 1; dz += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (!dx && !dz) continue;
          const next = index + dz * width + dx;
          sumX += smoothX[next];
          sumY += smoothY[next];
        }
      }
      const length = Math.hypot(sumX, sumY);
      if (length > 1e-5) {
        dirX[index] = sumX / length;
        dirY[index] = sumY / length;
      }
    }
  }
}

export function createEmptyFlowField(cellCount: number): EvacuationFlowField {
  return {
    residentCost: new Float32Array(cellCount),
    vulnerableCost: new Float32Array(cellCount),
    residentDirX: new Float32Array(cellCount),
    residentDirY: new Float32Array(cellCount),
    vulnerableDirX: new Float32Array(cellCount),
    vulnerableDirY: new Float32Array(cellCount),
  };
}

export function computeEvacuationFlowField(scene: SceneDefinition, water: Float32Array): EvacuationFlowField {
  const cells = scene.grid.width * scene.grid.height;
  const field = createEmptyFlowField(cells);
  const heap = new MinHeap();
  computeCostField(scene, water, false, field.residentCost, heap);
  computeCostField(scene, water, true, field.vulnerableCost, heap);
  const smoothX = new Float32Array(cells);
  const smoothY = new Float32Array(cells);
  computeDirections(scene, field.residentCost, field.residentDirX, field.residentDirY, smoothX, smoothY);
  computeDirections(scene, field.vulnerableCost, field.vulnerableDirX, field.vulnerableDirY, smoothX, smoothY);
  return field;
}
