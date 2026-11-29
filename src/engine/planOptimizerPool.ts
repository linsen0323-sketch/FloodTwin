import { evaluatePlan } from "./planOptimizer";
import type {
  PlanOptimizerWorkerRequest,
  PlanOptimizerWorkerResponse,
} from "./planOptimizerWorker";
import type {
  EngineeringPlanBlueprint,
  PlanEvaluation,
  ScenarioId,
  SimulationParameters,
  StormProfile,
} from "./types";

export interface PlanEvalJob {
  scenarioId: ScenarioId;
  plan: EngineeringPlanBlueprint | null;
  parameters: SimulationParameters;
  profile: StormProfile;
  horizonSec: number;
  wantProbe: boolean;
}

export class OptimizationCancelledError extends Error {
  constructor() {
    super("Optimization cancelled");
    this.name = "OptimizationCancelledError";
  }
}

interface QueuedTask {
  id: number;
  job: PlanEvalJob;
  resolve: (value: PlanEvaluation) => void;
  reject: (reason?: unknown) => void;
}

interface WorkerSlot {
  worker: Worker;
  busyTask: QueuedTask | null;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function yieldFrame(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

export class PlanOptimizerPool {
  private slots: WorkerSlot[] = [];
  private queue: QueuedTask[] = [];
  private nextId = 1;
  private workerBroken = false;
  private sequentialChain: Promise<void> = Promise.resolve();
  private epoch = 0;

  private ensureWorkers(): WorkerSlot[] {
    if (this.workerBroken || typeof Worker === "undefined") return [];
    if (this.slots.length > 0) return this.slots;
    const concurrency = typeof navigator !== "undefined" && typeof navigator.hardwareConcurrency === "number"
      ? clamp(navigator.hardwareConcurrency - 1, 1, 4)
      : 2;
    try {
      for (let i = 0; i < concurrency; i += 1) {
        const worker = new Worker(new URL("./planOptimizerWorker.ts", import.meta.url), {
          type: "module",
        });
        const slot: WorkerSlot = { worker, busyTask: null };
        worker.onmessage = (event: MessageEvent<PlanOptimizerWorkerResponse>) => {
          const task = slot.busyTask;
          slot.busyTask = null;
          if (task && task.id === event.data.id) {
            if (event.data.error) task.reject(new Error(event.data.error));
            else if (event.data.result) task.resolve(event.data.result);
            else task.reject(new Error("Empty worker response"));
          }
          this.dispatch();
        };
        worker.onerror = (event) => {
          event.preventDefault();
          const activeTasks: QueuedTask[] = [];
          for (const candidateSlot of this.slots) {
            if (candidateSlot.busyTask) {
              activeTasks.push(candidateSlot.busyTask);
              candidateSlot.busyTask = null;
            }
          }
          this.teardownWorkers();
          this.workerBroken = true;
          for (const activeTask of activeTasks) {
            void this.runSequentialFallback(activeTask.job, this.epoch).then(activeTask.resolve, activeTask.reject);
          }
          const drained = this.queue.splice(0, this.queue.length);
          for (const queued of drained) {
            void this.runSequentialFallback(queued.job, this.epoch).then(queued.resolve, queued.reject);
          }
        };
        this.slots.push(slot);
      }
    } catch {
      this.teardownWorkers();
      this.workerBroken = true;
    }
    return this.slots;
  }

  private teardownWorkers(): void {
    for (const slot of this.slots) {
      slot.worker.terminate();
      if (slot.busyTask) {
        slot.busyTask.reject(new OptimizationCancelledError());
        slot.busyTask = null;
      }
    }
    this.slots = [];
  }

  private dispatch(): void {
    if (!this.queue.length) return;
    for (const slot of this.slots) {
      if (slot.busyTask) continue;
      const task = this.queue.shift();
      if (!task) break;
      slot.busyTask = task;
      const payload: PlanOptimizerWorkerRequest = { id: task.id, ...task.job };
      slot.worker.postMessage(payload);
    }
  }

  private runSequentialFallback(job: PlanEvalJob, runEpoch: number): Promise<PlanEvaluation> {
    const task = this.sequentialChain.then(async () => {
      if (runEpoch !== this.epoch) throw new OptimizationCancelledError();
      const result = await evaluatePlan(
        job.scenarioId,
        job.plan,
        job.parameters,
        job.profile,
        job.horizonSec,
        job.wantProbe,
      );
      await yieldFrame();
      return result;
    });
    this.sequentialChain = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  evaluate(job: PlanEvalJob): Promise<PlanEvaluation> {
    const workers = this.ensureWorkers();
    if (workers.length === 0) {
      return this.runSequentialFallback(job, this.epoch);
    }
    return new Promise<PlanEvaluation>((resolve, reject) => {
      this.queue.push({ id: this.nextId++, job, resolve, reject });
      this.dispatch();
    });
  }

  cancelAll(): void {
    this.epoch += 1;
    const queued = this.queue.splice(0, this.queue.length);
    for (const task of queued) {
      task.reject(new OptimizationCancelledError());
    }
    this.teardownWorkers();
  }

  dispose(): void {
    this.cancelAll();
  }
}

export const sharedOptimizerPool = new PlanOptimizerPool();
