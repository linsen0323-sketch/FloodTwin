import { evaluatePlan } from "./planOptimizer";
import type {
  EngineeringPlanBlueprint,
  PlanEvaluation,
  ScenarioId,
  SimulationParameters,
  StormProfile,
} from "./types";

export interface PlanOptimizerWorkerRequest {
  id: number;
  scenarioId: ScenarioId;
  plan: EngineeringPlanBlueprint | null;
  parameters: SimulationParameters;
  profile: StormProfile;
  horizonSec: number;
  wantProbe: boolean;
}

export interface PlanOptimizerWorkerResponse {
  id: number;
  result?: PlanEvaluation;
  error?: string;
}

interface WorkerScope {
  onmessage: (event: MessageEvent<PlanOptimizerWorkerRequest>) => void;
  postMessage(message: PlanOptimizerWorkerResponse): void;
}

const scope = self as unknown as WorkerScope;

scope.onmessage = async (event) => {
  const { id, scenarioId, plan, parameters, profile, horizonSec, wantProbe } = event.data;
  try {
    const result = await evaluatePlan(scenarioId, plan, parameters, profile, horizonSec, wantProbe);
    scope.postMessage({ id, result });
  } catch (error) {
    scope.postMessage({
      id,
      error: error instanceof Error ? error.message : "仿真寻优工作线程执行失败",
    });
  }
};
