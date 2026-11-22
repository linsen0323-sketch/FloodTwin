import type {
  EngineeringPlanBlueprint,
  EngineeringState,
  MobilePump,
  Point2,
  SceneDefinition,
  ScenarioId,
  Shelter,
} from "./types";

export interface EngineeringStore {
  baseline: {
    terrain: Float32Array;
    buildingMask: Uint8Array;
    drainRates: Float32Array;
    shelters: Shelter[];
    drains: SceneDefinition["drains"];
  };
  state: EngineeringState;
}

export const RECOMMENDED_PLANS: Record<ScenarioId, EngineeringPlanBlueprint> = {
  "old-town-care-home": {
    walls: [
      [{ x: -18, z: -31 }, { x: 18, z: -31 }],
      [{ x: -18, z: -31 }, { x: -18, z: -5 }],
      [{ x: 18, z: -31 }, { x: 18, z: -5 }],
    ],
    pumps: [{ x: 0, z: -14 }, { x: 0, z: 35 }],
    shelters: [{ x: 27, z: -12 }],
  },
  "underpass-metro": {
    walls: [
      [{ x: -23, z: 2 }, { x: -23, z: 14 }],
      [{ x: 23, z: 2 }, { x: 23, z: 14 }],
      [{ x: 15, z: -7 }, { x: 25, z: -7 }],
    ],
    pumps: [{ x: 0, z: 8 }, { x: 20, z: -1 }],
    shelters: [{ x: 20, z: -19 }],
  },
  "mountain-campus": {
    walls: [
      [{ x: -9, z: -19 }, { x: 10, z: -19 }],
      [{ x: -8, z: 17 }, { x: 10, z: 17 }],
    ],
    pumps: [{ x: 0, z: 8 }, { x: 0, z: 49 }],
    shelters: [{ x: 20, z: -14 }],
  },
};

export function createEngineeringStore(scene: SceneDefinition): EngineeringStore {
  return {
    baseline: {
      terrain: new Float32Array(scene.terrain),
      buildingMask: new Uint8Array(scene.buildingMask),
      drainRates: new Float32Array(scene.drainRates),
      shelters: [...scene.shelters],
      drains: [...scene.drains],
    },
    state: { walls: [], pumps: [], temporaryShelters: [], revision: 0 },
  };
}

function worldToGrid(value: number, size: number): number {
  return Math.max(0, Math.min(size - 1, Math.round(value + (size - 1) / 2)));
}

function rasterizeWall(scene: SceneDefinition, store: EngineeringStore, points: Point2[]): number[] {
  const cells = new Set<number>();
  const { width, height } = scene.grid;
  for (let segment = 0; segment < Math.max(1, points.length - 1); segment += 1) {
    const start = points[Math.min(segment, points.length - 1)];
    const end = points[Math.min(segment + 1, points.length - 1)];
    const length = Math.hypot(end.x - start.x, end.z - start.z);
    const steps = Math.max(1, Math.ceil(length / 0.45));
    for (let step = 0; step <= steps; step += 1) {
      const ratio = step / steps;
      const x = start.x + (end.x - start.x) * ratio;
      const z = start.z + (end.z - start.z) * ratio;
      const column = worldToGrid(x, width);
      const row = worldToGrid(z, height);
      const index = row * width + column;
      if (store.baseline.buildingMask[index] || cells.has(index)) continue;
      cells.add(index);
      if (!scene.buildingMask[index]) {
        scene.terrain[index] += 1.25;
        scene.buildingMask[index] = 1;
      }
    }
  }
  return [...cells];
}

export function addSandbagWall(scene: SceneDefinition, store: EngineeringStore, points: Point2[]): EngineeringState {
  if (!points.length) return store.state;
  const cells = rasterizeWall(scene, store, points);
  if (!cells.length) return store.state;
  const length = points.slice(1).reduce((sum, point, index) => {
    const previous = points[index];
    return sum + Math.hypot(point.x - previous.x, point.z - previous.z);
  }, 0);
  store.state.walls.push({ id: `W-${Date.now()}-${store.state.walls.length + 1}`, points, length, cells });
  store.state.revision += 1;
  return store.state;
}

export function addMobilePump(scene: SceneDefinition, store: EngineeringStore, point: Point2): EngineeringState {
  const gridX = worldToGrid(point.x, scene.grid.width);
  const gridY = worldToGrid(point.z, scene.grid.height);
  const index = gridY * scene.grid.width + gridX;
  if (scene.buildingMask[index]) return store.state;
  const id = `P-${Date.now()}-${store.state.pumps.length + 1}`;
  const x = (gridX - (scene.grid.width - 1) / 2) * scene.grid.cellSize;
  const z = (gridY - (scene.grid.height - 1) / 2) * scene.grid.cellSize;
  const pump: MobilePump = { id, x, z, gridX, gridY, maxDrainRate: 0.11 };
  scene.drainRates[index] = Math.max(scene.drainRates[index], pump.maxDrainRate);
  scene.drains.push({ id, label: "应急移动泵站", x, z, gridX, gridY, maxDrainRate: pump.maxDrainRate });
  store.state.pumps.push(pump);
  store.state.revision += 1;
  return store.state;
}

export function addTemporaryShelter(scene: SceneDefinition, store: EngineeringStore, point: Point2): EngineeringState {
  const column = worldToGrid(point.x, scene.grid.width);
  const row = worldToGrid(point.z, scene.grid.height);
  const index = row * scene.grid.width + column;
  if (scene.buildingMask[index]) return store.state;
  const x = (column - (scene.grid.width - 1) / 2) * scene.grid.cellSize;
  const z = (row - (scene.grid.height - 1) / 2) * scene.grid.cellSize;
  const shelter: Shelter = {
    id: `T-${Date.now()}-${store.state.temporaryShelters.length + 1}`,
    name: `临时高地避难所 ${store.state.temporaryShelters.length + 1}`,
    x,
    z,
    radius: 7.5,
    elevation: scene.terrain[index],
  };
  scene.shelters.push(shelter);
  store.state.temporaryShelters.push(shelter);
  store.state.revision += 1;
  return store.state;
}

export function clearEngineering(scene: SceneDefinition, store: EngineeringStore): EngineeringState {
  scene.terrain.set(store.baseline.terrain);
  scene.buildingMask.set(store.baseline.buildingMask);
  scene.drainRates.set(store.baseline.drainRates);
  scene.shelters = [...store.baseline.shelters];
  scene.drains = [...store.baseline.drains];
  store.state.walls = [];
  store.state.pumps = [];
  store.state.temporaryShelters = [];
  store.state.revision += 1;
  return store.state;
}

export function applyCustomEngineeringPlan(
  scene: SceneDefinition,
  store: EngineeringStore,
  plan: EngineeringPlanBlueprint,
): EngineeringState {
  clearEngineering(scene, store);
  for (const wall of plan.walls) addSandbagWall(scene, store, wall);
  for (const pump of plan.pumps) addMobilePump(scene, store, pump);
  for (const shelter of plan.shelters) addTemporaryShelter(scene, store, shelter);
  return store.state;
}

export function applyRecommendedPlan(scene: SceneDefinition, store: EngineeringStore): EngineeringState {
  return applyCustomEngineeringPlan(scene, store, RECOMMENDED_PLANS[scene.id]);
}

export function getEngineeringSummary(state: EngineeringState) {
  return {
    wallLength: state.walls.reduce((sum, wall) => sum + wall.length, 0),
    wallCells: state.walls.reduce((sum, wall) => sum + wall.cells.length, 0),
    pumps: state.pumps.length,
    temporaryShelters: state.temporaryShelters.length,
  };
}
