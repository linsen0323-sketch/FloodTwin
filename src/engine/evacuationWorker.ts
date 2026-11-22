import { computeEvacuationFlowField } from "./evacuationField";
import type { EvacuationFlowField, SceneDefinition, Shelter } from "./types";

interface FieldRequest {
  type: "init" | "compute" | "environment";
  scene?: SceneDefinition;
  water?: Float32Array;
  version?: number;
  terrain?: Float32Array;
  buildingMask?: Uint8Array;
  shelters?: Shelter[];
}

interface FieldResponse {
  version: number;
  computeMs: number;
  field: EvacuationFlowField;
}

interface WorkerScope {
  onmessage: (event: MessageEvent<FieldRequest>) => void;
  postMessage(message: FieldResponse, transfer: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;
let scene: SceneDefinition | null = null;

scope.onmessage = (event) => {
  if (event.data.type === "init" && event.data.scene) {
    scene = event.data.scene;
    return;
  }
  if (event.data.type === "environment" && scene && event.data.terrain && event.data.buildingMask && event.data.shelters) {
    scene.terrain.set(event.data.terrain);
    scene.buildingMask.set(event.data.buildingMask);
    scene.shelters = event.data.shelters;
    return;
  }
  if (event.data.type !== "compute" || !scene || !event.data.water || event.data.version === undefined) return;
  const started = performance.now();
  const field = computeEvacuationFlowField(scene, event.data.water);
  const computeMs = performance.now() - started;
  scope.postMessage({ version: event.data.version, computeMs, field }, [
    field.residentCost.buffer,
    field.vulnerableCost.buffer,
    field.residentDirX.buffer,
    field.residentDirY.buffer,
    field.vulnerableDirX.buffer,
    field.vulnerableDirY.buffer,
  ]);
};
