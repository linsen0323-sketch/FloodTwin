export type ComputeBackend = "webgpu" | "cpu";
export type ScenarioId = "old-town-care-home" | "underpass-metro" | "mountain-campus";
export type SpawnGroup = "resident" | "vulnerable" | "mixed";
export type EngineeringTool = "orbit" | "wall" | "pump" | "shelter";
export type VisualStyleMode = "maquette" | "swiss-clay" | "hydro-heatmap";
export type StormProfile = "constant" | "chicago-peak";

export interface AiRiskHotspot {
  id: string;
  kind: "breach" | "basin" | "elderly";
  title: string;
  metric: string;
  severity: "critical" | "warning";
  x: number;
  z: number;
  value: number;
}

export interface CrossSectionSample {
  x: number;
  terrain: number;
  waterSurface: number;
  depth: number;
  isWall: boolean;
}

export interface GridConfig {
  width: number;
  height: number;
  cellSize: number;
  worldSize: number;
}

export interface SimulationParameters {
  rainIntensityMmH: number;
  runoffMultiplier: number;
  drainageEfficiency: number;
  evaporationMmH: number;
  infiltrationMmH: number;
  gravity: number;
  fluxDamping: number;
  manningN: number;
  cflFactor: number;
}

export type BuildingKind = "residential" | "nursing-home" | "shelter" | "metro" | "education";

export interface Building {
  id: string;
  name: string;
  kind: BuildingKind;
  x: number;
  z: number;
  width: number;
  depth: number;
  height: number;
}

export interface DrainageNode {
  id: string;
  label: string;
  x: number;
  z: number;
  gridX: number;
  gridY: number;
  maxDrainRate: number;
}

export interface Shelter {
  id: string;
  name: string;
  x: number;
  z: number;
  radius: number;
  elevation: number;
}

export interface NursingHomeRegion {
  name: string;
  x: number;
  z: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface SceneLabel {
  id: string;
  title: string;
  subtitle: string;
  x: number;
  z: number;
  yOffset: number;
  accent: string;
  scale?: number;
}

export interface SpawnZone {
  x: number;
  z: number;
  radius: number;
  weight: number;
  group: SpawnGroup;
}

export interface SceneDefinition {
  id: ScenarioId;
  name: string;
  description: string;
  grid: GridConfig;
  terrain: Float32Array;
  initialWater: Float32Array;
  buildingMask: Uint8Array;
  buildingHeights: Float32Array;
  roadMask: Uint8Array;
  waterMask: Uint8Array;
  catchmentMask: Uint8Array;
  inflowWeights: Float32Array;
  nursingHomeMask: Uint8Array;
  drainRates: Float32Array;
  buildings: Building[];
  drains: DrainageNode[];
  shelters: Shelter[];
  nursingHome: NursingHomeRegion;
  labels: SceneLabel[];
  spawnZones: SpawnZone[];
}

export interface SimulationState {
  terrain: Float32Array;
  water: Float32Array;
  fluxL: Float32Array;
  fluxR: Float32Array;
  fluxT: Float32Array;
  fluxB: Float32Array;
  velX: Float32Array;
  velY: Float32Array;
  buildingMask: Uint8Array;
  time: number;
  stepCount: number;
}

export interface EvacuationFlowField {
  residentCost: Float32Array;
  vulnerableCost: Float32Array;
  residentDirX: Float32Array;
  residentDirY: Float32Array;
  vulnerableDirX: Float32Array;
  vulnerableDirY: Float32Array;
}

export interface EvacuationState {
  count: number;
  x: Float32Array;
  z: Float32Array;
  vx: Float32Array;
  vz: Float32Array;
  kind: Uint8Array;
  status: Uint8Array;
  time: number;
  fieldVersion: number;
  flowField: EvacuationFlowField;
}

export interface EvacuationTelemetry {
  total: number;
  safe: number;
  evacuating: number;
  trapped: number;
  trappedElderly: number;
  peakTrapped: number;
  peakTrappedElderly: number;
  completion: number;
  fieldUpdates: number;
  lastFieldMs: number;
}

export interface Point2 {
  x: number;
  z: number;
}

export interface SandbagWall {
  id: string;
  points: Point2[];
  length: number;
  cells: number[];
}

export interface MobilePump {
  id: string;
  x: number;
  z: number;
  gridX: number;
  gridY: number;
  maxDrainRate: number;
}

export interface EngineeringPlanBlueprint {
  walls: Point2[][];
  pumps: Point2[];
  shelters: Point2[];
}

export interface PlanProbe {
  focusPeak: Point2;
  basinPeak: Point2;
  breach: Point2;
  breachFlow: Point2;
}

export interface PlanEvaluation {
  horizonSec: number;
  peakTrapped: number;
  peakTrappedVulnerable: number;
  lifeRisk: number;
  focusPeakDepth: number;
  focusVolumeIntegral: number;
  maxDangerCoverage: number;
  finalCompletion: number;
  deployMinutes: number;
  wallLength: number;
  pumps: number;
  shelters: number;
  computeMs: number;
  probe?: PlanProbe;
}

export interface EngineeringState {
  walls: SandbagWall[];
  pumps: MobilePump[];
  temporaryShelters: Shelter[];
  revision: number;
}

export interface LayerVisibility {
  waterVelocity: boolean;
  residentField: boolean;
  vulnerableField: boolean;
}

export interface RunMetrics {
  peakTrapped: number;
  peakTrappedElderly: number;
  focusPeakDepth: number;
  maxDangerCoverage: number;
  evacuationCompletion: number;
  simulationTime: number;
}

export interface ComparisonResult {
  baseline: RunMetrics;
  intervention: RunMetrics;
  parameters: SimulationParameters;
  timeScale: number;
}

export interface BenchmarkBackendResult {
  elapsedMs: number;
  throughput: number;
  substeps: number;
}

export interface BenchmarkResult {
  steps: number;
  cells: number;
  cpu: BenchmarkBackendResult;
  gpu: BenchmarkBackendResult | null;
  speedup: number | null;
  message?: string;
}

export interface RealtimeTelemetry {
  maxDepth: number;
  nursingHomeDepth: number;
  dangerCoverage: number;
  warningCoverage: number;
  maxHazardRating: number;
  totalVolume: number;
  averageDepth: number;
  maxVelocity: number;
  simulationTime: number;
  stepCount: number;
}

export interface TelemetrySample {
  time: number;
  maxDepth: number;
  nursingHomeDepth: number;
  safeCount: number;
  trappedCount: number;
  trappedElderlyCount: number;
}

export interface SolverPerformance {
  fps: number;
  stepMs: number;
}

export interface AiStrategyOption {
  id: string;
  badge: string;
  title: string;
  subtitle: string;
  paretoScore: number;
  paretoRank: number;
  safetyScore: number;
  depthControlScore: number;
  agilityScore: number;
  deployMinutes: number;
  focusVolumeCutPct: number;
  expectedTrappedDrop: string;
  expectedDepthDrop: string;
  resourceSummary: string;
  rationale: string;
  plan: EngineeringPlanBlueprint;
  evaluation: PlanEvaluation;
  baseline: PlanEvaluation;
}

export interface AiToolStep {
  tool: string;
  detail: string;
  durationMs?: number;
  status?: "running" | "done";
}

export interface AiCommanderMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: string;
  toolSteps?: AiToolStep[];
  appliedStrategyTitle?: string;
  sourceMode?: "cloud-llm" | "physics-agent";
  streaming?: boolean;
}

export interface SweSolver {
  readonly backend: ComputeBackend;
  readonly state: SimulationState;
  readonly lastStepMs: number;
  step(dt: number, parameters: SimulationParameters): Promise<void>;
  benchmarkCompute(substeps: number, dt: number, parameters: SimulationParameters): Promise<number>;
  syncFullState?(): Promise<void>;
  syncTerrainAndDrains(): void;
  reset(): void;
  loadState(source: SimulationState): void;
  dispose(): void;
}

export const DEFAULT_GRID_CONFIG: GridConfig = {
  width: 128,
  height: 128,
  cellSize: 1,
  worldSize: 128,
};

export const DEFAULT_SIMULATION_PARAMETERS: SimulationParameters = {
  rainIntensityMmH: 38,
  runoffMultiplier: 3.2,
  drainageEfficiency: 0.45,
  evaporationMmH: 0.35,
  infiltrationMmH: 2.4,
  gravity: 9.81,
  fluxDamping: 1.0,
  manningN: 0.025,
  cflFactor: 0.32,
};
