import {
  DEFAULT_GRID_CONFIG,
  type Building,
  type DrainageNode,
  type GridConfig,
  type NursingHomeRegion,
  type SceneDefinition,
  type ScenarioId,
  type Shelter,
} from "./types";

export const SCENARIO_PRESETS: readonly { id: ScenarioId; shortName: string; name: string }[] = [
  { id: "old-town-care-home", shortName: "低洼社区", name: "场景 01 · 老旧低洼社区与养老院" },
  { id: "underpass-metro", shortName: "下穿立交", name: "场景 02 · 城市下穿立交与地铁口" },
  { id: "mountain-campus", shortName: "山谷高校", name: "场景 03 · 山谷高校校区与教学楼" },
];

export function getVulnerableLabel(id: ScenarioId): string {
  if (id === "underpass-metro") return "弱势乘客";
  if (id === "mountain-campus") return "弱势师生";
  return "老人";
}

const oldTownBuildings: Building[] = [
  { id: "R-01", name: "春和里 1 栋", kind: "residential", x: -43, z: -37, width: 12, depth: 7, height: 15 },
  { id: "R-02", name: "春和里 2 栋", kind: "residential", x: -20, z: -40, width: 13, depth: 7, height: 18 },
  { id: "R-03", name: "春和里 3 栋", kind: "residential", x: 5, z: -43, width: 12, depth: 7, height: 14 },
  { id: "R-04", name: "春和里 4 栋", kind: "residential", x: 31, z: -43, width: 11, depth: 7, height: 17 },
  { id: "R-05", name: "安宁里 1 栋", kind: "residential", x: -43, z: -13, width: 12, depth: 8, height: 16 },
  { id: "R-06", name: "安宁里 2 栋", kind: "residential", x: -42, z: 10, width: 13, depth: 8, height: 13 },
  { id: "R-07", name: "安宁里 3 栋", kind: "residential", x: -18, z: 13, width: 12, depth: 8, height: 17 },
  { id: "R-08", name: "安宁里 4 栋", kind: "residential", x: 9, z: 12, width: 14, depth: 8, height: 14 },
  { id: "R-09", name: "安宁里 5 栋", kind: "residential", x: 37, z: 10, width: 12, depth: 8, height: 18 },
  { id: "R-10", name: "临江里 1 栋", kind: "residential", x: -43, z: 29, width: 11, depth: 6, height: 12 },
  { id: "R-11", name: "临江里 2 栋", kind: "residential", x: -17, z: 29, width: 12, depth: 6, height: 15 },
  { id: "R-12", name: "临江里 3 栋", kind: "residential", x: 10, z: 29, width: 13, depth: 6, height: 13 },
  { id: "R-13", name: "临江里 4 栋", kind: "residential", x: 38, z: 29, width: 11, depth: 6, height: 16 },
  { id: "N-01", name: "康乐养老院 主楼", kind: "nursing-home", x: -1, z: -25, width: 20, depth: 5, height: 5.5 },
  { id: "N-02", name: "康乐养老院 西翼", kind: "nursing-home", x: -12, z: -14, width: 5, depth: 13, height: 4.5 },
  { id: "N-03", name: "康乐养老院 东翼", kind: "nursing-home", x: 11, z: -14, width: 5, depth: 13, height: 4.5 },
  { id: "S-01", name: "朝阳应急避难所", kind: "shelter", x: 40, z: -29, width: 10, depth: 8, height: 4 },
];

const underpassBuildings: Building[] = [
  { id: "U-01", name: "西北商务楼", kind: "residential", x: -43, z: -35, width: 13, depth: 10, height: 24 },
  { id: "U-02", name: "站前综合楼", kind: "residential", x: -20, z: -36, width: 12, depth: 9, height: 19 },
  { id: "U-03", name: "东北商务楼", kind: "residential", x: 24, z: -36, width: 13, depth: 10, height: 26 },
  { id: "U-04", name: "交通枢纽办公楼", kind: "residential", x: 45, z: -32, width: 11, depth: 10, height: 20 },
  { id: "U-05", name: "西南沿街楼", kind: "residential", x: -43, z: 38, width: 13, depth: 9, height: 17 },
  { id: "U-06", name: "南站商业楼", kind: "residential", x: -17, z: 40, width: 14, depth: 9, height: 21 },
  { id: "U-07", name: "东南商业楼", kind: "residential", x: 17, z: 40, width: 14, depth: 9, height: 18 },
  { id: "U-08", name: "高架综合管理楼", kind: "residential", x: 44, z: 38, width: 11, depth: 9, height: 23 },
  { id: "M-01", name: "地铁 2 号线 B 口", kind: "metro", x: -18, z: -4, width: 4, depth: 3, height: 3.2 },
  { id: "M-02", name: "地铁 2 号线 A 口", kind: "metro", x: 20, z: -3, width: 4, depth: 3, height: 3.2 },
  { id: "S-01", name: "北侧高台广场避难所", kind: "shelter", x: 0, z: -40, width: 13, depth: 8, height: 3.5 },
];

const campusBuildings: Building[] = [
  { id: "C-01", name: "北辰教学楼", kind: "education", x: -26, z: -32, width: 15, depth: 9, height: 13 },
  { id: "C-02", name: "格物教学楼", kind: "education", x: 22, z: -28, width: 16, depth: 9, height: 15 },
  { id: "C-03", name: "明德学院楼", kind: "education", x: -29, z: -5, width: 14, depth: 10, height: 12 },
  { id: "C-04", name: "知行学院楼", kind: "education", x: 29, z: 3, width: 15, depth: 10, height: 14 },
  { id: "C-05", name: "西区学生宿舍", kind: "residential", x: -28, z: 26, width: 16, depth: 9, height: 17 },
  { id: "C-06", name: "东区学生宿舍", kind: "residential", x: 28, z: 31, width: 16, depth: 9, height: 16 },
  { id: "C-07", name: "山南研究生公寓", kind: "residential", x: -45, z: 45, width: 12, depth: 8, height: 14 },
  { id: "C-08", name: "湖畔研究生公寓", kind: "residential", x: 43, z: 45, width: 12, depth: 8, height: 13 },
  { id: "S-01", name: "山坡高地体育馆", kind: "shelter", x: 40, z: -35, width: 16, depth: 11, height: 7 },
];

function worldToGrid(value: number, size: number): number {
  return Math.max(0, Math.min(size - 1, Math.round(value + (size - 1) / 2)));
}

function createGridData(grid: GridConfig) {
  const count = grid.width * grid.height;
  return {
    terrain: new Float32Array(count),
    initialWater: new Float32Array(count),
    buildingMask: new Uint8Array(count),
    buildingHeights: new Float32Array(count),
    roadMask: new Uint8Array(count),
    waterMask: new Uint8Array(count),
    catchmentMask: new Uint8Array(count),
    inflowWeights: new Float32Array(count),
    nursingHomeMask: new Uint8Array(count),
    drainRates: new Float32Array(count),
  };
}

type GridData = ReturnType<typeof createGridData>;

function markRegion(data: GridData, grid: GridConfig, region: NursingHomeRegion): void {
  for (let row = 0; row < grid.height; row += 1) {
    for (let column = 0; column < grid.width; column += 1) {
      const x = (column - (grid.width - 1) / 2) * grid.cellSize;
      const z = (row - (grid.height - 1) / 2) * grid.cellSize;
      if (x >= region.minX && x <= region.maxX && z >= region.minZ && z <= region.maxZ) {
        data.nursingHomeMask[row * grid.width + column] = 1;
      }
    }
  }
}

function applyBuildings(data: GridData, grid: GridConfig, buildings: Building[]): void {
  for (const building of buildings) {
    const minColumn = worldToGrid(building.x - building.width / 2, grid.width);
    const maxColumn = worldToGrid(building.x + building.width / 2, grid.width);
    const minRow = worldToGrid(building.z - building.depth / 2, grid.height);
    const maxRow = worldToGrid(building.z + building.depth / 2, grid.height);
    for (let row = minRow; row <= maxRow; row += 1) {
      for (let column = minColumn; column <= maxColumn; column += 1) {
        const index = row * grid.width + column;
        data.buildingMask[index] = 1;
        data.buildingHeights[index] = building.height;
        data.initialWater[index] = 0;
      }
    }
  }
}

function createDrains(
  data: GridData,
  grid: GridConfig,
  locations: readonly (readonly [number, number, number])[],
  mainLabel: string,
): DrainageNode[] {
  return locations.map(([x, z, maxDrainRate], index) => {
    const gridX = worldToGrid(x, grid.width);
    const gridY = worldToGrid(z, grid.height);
    data.drainRates[gridY * grid.width + gridX] = maxDrainRate;
    return {
      id: `D-${String(index + 1).padStart(2, "0")}`,
      label: index < 6 ? mainLabel : "道路雨水井",
      x: (gridX - (grid.width - 1) / 2) * grid.cellSize,
      z: (gridY - (grid.height - 1) / 2) * grid.cellSize,
      gridX,
      gridY,
      maxDrainRate,
    };
  });
}

function addInflow(data: GridData, grid: GridConfig, locations: readonly (readonly [number, number, number])[]): void {
  for (const [x, z, weight] of locations) {
    const centerColumn = worldToGrid(x, grid.width);
    const centerRow = worldToGrid(z, grid.height);
    for (let offset = -3; offset <= 3; offset += 1) {
      const column = Math.max(0, Math.min(grid.width - 1, centerColumn + (Math.abs(x) > 50 ? 0 : offset)));
      const row = Math.max(0, Math.min(grid.height - 1, centerRow + (Math.abs(x) > 50 ? offset : 0)));
      const index = row * grid.width + column;
      if (!data.buildingMask[index]) data.inflowWeights[index] = Math.max(data.inflowWeights[index], weight / 3);
    }
  }
}

function finalizeScene(data: GridData, grid: GridConfig, shelters: Shelter[]): void {
  for (const shelter of shelters) {
    const center = worldToGrid(shelter.z, grid.height) * grid.width + worldToGrid(shelter.x, grid.width);
    shelter.elevation = data.terrain[center];
  }
  for (let index = 0; index < data.initialWater.length; index += 1) {
    if (data.buildingMask[index]) {
      data.initialWater[index] = 0;
      data.waterMask[index] = 0;
      continue;
    }
    const x = (index % grid.width - (grid.width - 1) / 2) * grid.cellSize;
    const z = (Math.floor(index / grid.width) - (grid.height - 1) / 2) * grid.cellSize;
    if (shelters.some((shelter) => Math.hypot(x - shelter.x, z - shelter.z) < shelter.radius * 0.8)) {
      data.initialWater[index] = 0;
    }
    data.waterMask[index] = data.initialWater[index] > 0.006 ? 1 : 0;
  }
}

export function createOldTownScenario(): SceneDefinition {
  const grid = { ...DEFAULT_GRID_CONFIG };
  const data = createGridData(grid);
  const focus: NursingHomeRegion = { name: "康乐养老院", x: 0, z: -14, minX: -16, maxX: 16, minZ: -29, maxZ: -4 };
  for (let row = 0; row < grid.height; row += 1) {
    for (let column = 0; column < grid.width; column += 1) {
      const index = row * grid.width + column;
      const x = (column - (grid.width - 1) / 2) * grid.cellSize;
      const z = (row - (grid.height - 1) / 2) * grid.cellSize;
      const radius = Math.hypot(x * 0.88, (z + 3) * 0.82);
      const basin = Math.exp(-((x - 1) ** 2 / 260 + (z + 15) ** 2 / 170));
      const refuge = Math.exp(-((x - 39) ** 2 / 150 + (z + 31) ** 2 / 130));
      const ringRoad = Math.abs(x) > 51 || Math.abs(z) > 51;
      const avenue = Math.abs(x + 29) < 2.7 || Math.abs(x - 23) < 2.7;
      const street = Math.abs(z - 3) < 2.5 || Math.abs(z - 21) < 2.2 || Math.abs(z + 33) < 2.3;
      const canal = Math.abs(z - 40) < 2.8;
      const courtyard = x > -9 && x < 8 && z > -22 && z < -7;
      let elevation = 0.48 + radius * 0.034 + 0.00036 * (x * x + z * z);
      elevation += Math.sin(x * 0.11) * Math.cos(z * 0.08) * 0.18;
      elevation -= basin * 0.94;
      elevation += refuge * 1.35;
      if (ringRoad) elevation += 0.52;
      if (avenue || street) elevation += 0.07;
      if (canal) elevation = Math.min(elevation, -0.18 + Math.abs(z - 40) * 0.07);
      data.terrain[index] = Math.max(-0.36, elevation);
      if (ringRoad || avenue || street) data.roadMask[index] = 1;
      if (radius < 43) data.catchmentMask[index] = 1;
      data.initialWater[index] = 0.004;
      if (courtyard) data.initialWater[index] = 0.072 + Math.max(0, 0.025 - Math.hypot(x, z + 14) * 0.002);
      if (canal) data.initialWater[index] = 0.14;
    }
  }
  markRegion(data, grid, focus);
  applyBuildings(data, grid, oldTownBuildings);
  addInflow(data, grid, [
    [-55, -20, 15], [-55, 22, 15], [55, -20, 15], [55, 22, 15],
    [-20, -55, 17], [20, -55, 17], [-30, 54, 11], [25, 54, 11],
  ]);
  const drains = createDrains(data, grid, [
    [-48, 40, 0.032], [-29, 40, 0.032], [-9, 40, 0.032], [12, 40, 0.032], [33, 40, 0.032], [51, 40, 0.032],
    [-29, 3, 0.018], [23, 3, 0.018], [-29, 22, 0.018], [23, 22, 0.018], [-3, -3, 0.018], [20, -19, 0.018],
  ], "南侧主沟雨水井");
  const shelters: Shelter[] = [{ id: "S-01", name: "朝阳应急避难所", x: 39, z: -31, radius: 9, elevation: 0 }];
  finalizeScene(data, grid, shelters);
  return {
    id: "old-town-care-home",
    name: "场景 01 · 老旧低洼社区与养老院",
    description: "周边城市硬质铺装与主干道入口汇水向中央低洼院落集中，养老院老人优先向北东侧高地撤离。",
    grid,
    ...data,
    buildings: oldTownBuildings,
    drains,
    shelters,
    nursingHome: focus,
    labels: [
      { id: "care", title: "康乐养老院", subtitle: "弱势群体聚集 · 优先疏散", x: 0, z: -14, yOffset: 9.5, accent: "#ffb45e" },
      { id: "canal", title: "南侧排水主沟", subtitle: `${drains.length} 处雨水井 · 默认半堵塞`, x: -37, z: 43, yOffset: 2, accent: "#52d6e7", scale: 0.75 },
    ],
    spawnZones: [
      { x: 0, z: -14, radius: 7, weight: 7, group: "vulnerable" },
      { x: -36, z: 13, radius: 9, weight: 2, group: "vulnerable" },
      { x: 23, z: 3, radius: 6, weight: 1, group: "vulnerable" },
      { x: -33, z: -28, radius: 14, weight: 2, group: "mixed" },
      { x: 26, z: 17, radius: 15, weight: 2, group: "mixed" },
      { x: -20, z: 29, radius: 12, weight: 1.5, group: "resident" },
    ],
  };
}

export function createUnderpassScenario(): SceneDefinition {
  const grid = { ...DEFAULT_GRID_CONFIG };
  const data = createGridData(grid);
  const focus: NursingHomeRegion = { name: "地铁口与下穿隧道", x: 0, z: 5, minX: -28, maxX: 28, minZ: -8, maxZ: 17 };
  for (let row = 0; row < grid.height; row += 1) {
    for (let column = 0; column < grid.width; column += 1) {
      const index = row * grid.width + column;
      const x = (column - (grid.width - 1) / 2) * grid.cellSize;
      const z = (row - (grid.height - 1) / 2) * grid.cellSize;
      const trench = Math.exp(-Math.pow((z - 8) / 7, 4)) * (0.78 + 0.22 * Math.exp(-Math.pow(x / 48, 4)));
      const northRamp = 1.65 * Math.exp(-Math.pow((z + 9) / 5, 2)) * (0.65 + 0.35 * Math.abs(x) / 64);
      const southRamp = 1.35 * Math.exp(-Math.pow((z - 25) / 5, 2));
      const metroBasin = 1.15 * Math.exp(-((x - 20) ** 2 / 70 + (z + 2) ** 2 / 30));
      const northPlatform = 2.1 * Math.exp(-(x * x / 320 + (z + 40) ** 2 / 160));
      let elevation = 1.15 + 0.0002 * x * x + 0.00022 * (z + 3) ** 2 + northRamp + southRamp + northPlatform;
      elevation += Math.sin(x * 0.09) * 0.12;
      elevation -= trench * 3.65 + metroBasin;
      data.terrain[index] = Math.max(-3.3, elevation);
      if (trench > 0.16 || Math.abs(z + 9) < 3.8 || Math.abs(z - 25) < 3.8 || Math.abs(x) > 53) data.roadMask[index] = 1;
      if (trench > 0.08 || Math.abs(z - 5) < 28) data.catchmentMask[index] = 1;
      data.initialWater[index] = 0.003;
      if (trench > 0.42) data.initialWater[index] = 0.07 + trench * 0.09;
      if (Math.hypot(x - 20, z + 2) < 5) data.initialWater[index] = 0.045;
    }
  }
  markRegion(data, grid, focus);
  applyBuildings(data, grid, underpassBuildings);
  addInflow(data, grid, [
    [-58, 8, 22], [58, 8, 22], [-52, -9, 14], [52, -9, 14],
    [-52, 25, 13], [52, 25, 13], [0, -56, 12], [-28, 55, 10],
  ]);
  const drains = createDrains(data, grid, [
    [-48, 8, 0.042], [-28, 8, 0.042], [-10, 8, 0.042], [10, 8, 0.042], [28, 8, 0.042], [48, 8, 0.042],
    [-18, -1, 0.024], [20, -1, 0.024], [-30, 25, 0.018], [30, 25, 0.018],
  ], "下穿隧道排水井");
  const shelters: Shelter[] = [{ id: "S-01", name: "北侧高台广场避难所", x: 0, z: -40, radius: 11, elevation: 0 }];
  finalizeScene(data, grid, shelters);
  return {
    id: "underpass-metro",
    name: "场景 02 · 城市下穿立交与地铁口",
    description: "东西向深槽隧道承接两端坡道来水，地铁口与通勤人群面临快速倒灌，撤离目标为北侧高台广场。",
    grid,
    ...data,
    buildings: underpassBuildings,
    drains,
    shelters,
    nursingHome: focus,
    labels: [
      { id: "metro", title: "地铁 2 号线 A 口", subtitle: "通勤高峰 · 重点防倒灌", x: 20, z: -2, yOffset: 6, accent: "#ffb45e", scale: 0.82 },
      { id: "trench", title: "下穿立交深槽", subtitle: "东西向坡道汇水通道", x: -8, z: 9, yOffset: 3.8, accent: "#52d6e7", scale: 0.78 },
    ],
    spawnZones: [
      { x: 20, z: 2, radius: 7, weight: 5, group: "vulnerable" },
      { x: -18, z: 2, radius: 7, weight: 3, group: "vulnerable" },
      { x: -31, z: 8, radius: 12, weight: 2, group: "mixed" },
      { x: 30, z: 8, radius: 12, weight: 2, group: "mixed" },
      { x: 0, z: -17, radius: 11, weight: 1.5, group: "resident" },
    ],
  };
}

function creekCenter(z: number): number {
  return Math.sin(z * 0.055) * 6 + Math.sin(z * 0.02) * 4;
}

export function createCampusScenario(): SceneDefinition {
  const grid = { ...DEFAULT_GRID_CONFIG };
  const data = createGridData(grid);
  const focus: NursingHomeRegion = { name: "河谷教学区", x: 0, z: 5, minX: -18, maxX: 18, minZ: -25, maxZ: 33 };
  for (let row = 0; row < grid.height; row += 1) {
    for (let column = 0; column < grid.width; column += 1) {
      const index = row * grid.width + column;
      const x = (column - (grid.width - 1) / 2) * grid.cellSize;
      const z = (row - (grid.height - 1) / 2) * grid.cellSize;
      const creek = creekCenter(z);
      const valley = Math.exp(-Math.pow((x - creek) / 7, 2));
      const gymHill = 1.45 * Math.exp(-((x - 40) ** 2 / 210 + (z + 35) ** 2 / 180));
      let elevation = 3.9 - z * 0.03 + 0.00045 * x * x + gymHill;
      elevation += Math.sin(x * 0.08) * Math.cos(z * 0.06) * 0.24 - valley * 2.4;
      data.terrain[index] = Math.max(-0.34, elevation);
      if (Math.abs(x + 24) < 2.6 || Math.abs(x - 25) < 2.6 || Math.abs(z - 16) < 2.2 || Math.abs(z + 17) < 2.2) data.roadMask[index] = 1;
      if (valley > 0.1 || Math.abs(x) < 46) data.catchmentMask[index] = 1;
      data.initialWater[index] = 0.003;
      if (valley > 0.42) data.initialWater[index] = 0.08 + valley * 0.12;
    }
  }
  markRegion(data, grid, focus);
  applyBuildings(data, grid, campusBuildings);
  addInflow(data, grid, [
    [creekCenter(-58), -58, 26], [-45, -55, 17], [45, -55, 17],
    [-55, -4, 12], [55, -4, 12], [creekCenter(-32), -32, 14],
  ]);
  const drains = createDrains(data, grid, [
    [creekCenter(53), 53, 0.12], [creekCenter(56) - 3, 56, 0.1], [creekCenter(56) + 3, 56, 0.1],
    [-24, -17, 0.022], [25, -17, 0.022], [-24, 16, 0.022], [25, 16, 0.022],
    [-24, 38, 0.018], [25, 40, 0.018], [creekCenter(20), 20, 0.04],
  ], "泄洪溪谷排口");
  const shelters: Shelter[] = [{ id: "S-01", name: "山坡高地体育馆", x: 40, z: -35, radius: 11, elevation: 0 }];
  finalizeScene(data, grid, shelters);
  return {
    id: "mountain-campus",
    name: "场景 03 · 山谷高校校区与教学楼",
    description: "北高南低的山谷地形驱动山洪贯穿校区溪谷，两侧教学楼与宿舍人群向山坡体育馆高地疏散。",
    grid,
    ...data,
    buildings: campusBuildings,
    drains,
    shelters,
    nursingHome: focus,
    labels: [
      { id: "creek", title: "校园泄洪溪谷", subtitle: "山洪下泄 · 动态风险绕行", x: 0, z: 7, yOffset: 4, accent: "#52d6e7", scale: 0.82 },
      { id: "teaching", title: "河谷教学区", subtitle: "教学楼与宿舍人群聚集", x: -27, z: -5, yOffset: 14, accent: "#ffb45e", scale: 0.78 },
    ],
    spawnZones: [
      { x: -23, z: -5, radius: 10, weight: 3, group: "vulnerable" },
      { x: 25, z: 30, radius: 10, weight: 2, group: "vulnerable" },
      { x: 0, z: 10, radius: 12, weight: 2, group: "mixed" },
      { x: -25, z: -27, radius: 13, weight: 2, group: "mixed" },
      { x: 27, z: 3, radius: 13, weight: 2, group: "resident" },
      { x: -27, z: 28, radius: 12, weight: 1.5, group: "resident" },
    ],
  };
}

export function createScenario(id: ScenarioId): SceneDefinition {
  if (id === "underpass-metro") return createUnderpassScenario();
  if (id === "mountain-campus") return createCampusScenario();
  return createOldTownScenario();
}
