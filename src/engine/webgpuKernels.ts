export const SWE_COMPUTE_SHADER = /* wgsl */ `
struct SimParams {
  dt: f32,
  rainRate: f32,
  evaporationRate: f32,
  infiltrationRate: f32,
  drainageEfficiency: f32,
  gravity: f32,
  cellSize: f32,
  cellArea: f32,
  pipeArea: f32,
  damping: f32,
  width: u32,
  height: u32,
  cellCount: u32,
  runoffMultiplier: f32,
  manningN: f32,
  pad2: u32,
};

@group(0) @binding(0) var<uniform> params: SimParams;
@group(0) @binding(1) var<storage, read_write> water: array<f32>;
@group(0) @binding(2) var<storage, read> terrain: array<f32>;
@group(0) @binding(3) var<storage, read> buildings: array<f32>;
@group(0) @binding(4) var<storage, read> drains: array<f32>;
@group(0) @binding(5) var<storage, read_write> flux: array<f32>;
@group(0) @binding(6) var<storage, read_write> velocity: array<f32>;
@group(0) @binding(7) var<storage, read_write> fluxScale: array<f32>;
@group(0) @binding(8) var<storage, read> runoff: array<f32>;

fn safePositive(value: f32) -> f32 {
  if (value != value || abs(value) > 1000000.0) {
    return 0.0;
  }
  return max(0.0, value);
}

fn cellIndex(x: u32, y: u32) -> u32 {
  return y * params.width + x;
}

@compute @workgroup_size(64)
fn applySources(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x;
  if (i >= params.cellCount) { return; }
  if (buildings[i] > 0.5) {
    water[i] = 0.0;
    return;
  }
  let catchmentRunoff = (params.runoffMultiplier - 1.0) * runoff[i];
  let boundaryInflow = params.runoffMultiplier * runoff[params.cellCount + i];
  let rainfall = params.rainRate * (1.0 + catchmentRunoff + boundaryInflow);
  let source = (rainfall - params.evaporationRate - params.infiltrationRate) * params.dt;
  let drainage = drains[i] * params.drainageEfficiency * params.dt / params.cellArea;
  water[i] = clamp(safePositive(water[i] + source - drainage), 0.0, 20.0);
}

fn updatedFlux(current: f32, surfaceDelta: f32, depth: f32) -> f32 {
  var next = safePositive(current * params.damping + params.dt * params.gravity * params.pipeArea * surfaceDelta / params.cellSize);
  if (params.manningN > 0.0 && next > 0.0) {
    let h = max(depth, 0.01);
    let u = next / (h * params.cellSize);
    next = next / (1.0 + params.dt * params.gravity * params.manningN * params.manningN * u / pow(h, 4.0 / 3.0));
  }
  return clamp(safePositive(next), 0.0, 100000.0);
}

@compute @workgroup_size(64)
fn updateFluxes(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x;
  if (i >= params.cellCount) { return; }
  let x = i % params.width;
  let y = i / params.width;
  let n = params.cellCount;
  if (buildings[i] > 0.5) {
    flux[i] = 0.0;
    flux[n + i] = 0.0;
    flux[2u * n + i] = 0.0;
    flux[3u * n + i] = 0.0;
    return;
  }
  let surface = terrain[i] + water[i];
  let depth = water[i];
  if (x == 0u || buildings[i - 1u] > 0.5) {
    flux[i] = 0.0;
  } else {
    flux[i] = updatedFlux(flux[i], surface - terrain[i - 1u] - water[i - 1u], depth);
  }
  if (x == params.width - 1u || buildings[i + 1u] > 0.5) {
    flux[n + i] = 0.0;
  } else {
    flux[n + i] = updatedFlux(flux[n + i], surface - terrain[i + 1u] - water[i + 1u], depth);
  }
  if (y == 0u || buildings[i - params.width] > 0.5) {
    flux[2u * n + i] = 0.0;
  } else {
    flux[2u * n + i] = updatedFlux(flux[2u * n + i], surface - terrain[i - params.width] - water[i - params.width], depth);
  }
  if (y == params.height - 1u || buildings[i + params.width] > 0.5) {
    flux[3u * n + i] = 0.0;
  } else {
    flux[3u * n + i] = updatedFlux(flux[3u * n + i], surface - terrain[i + params.width] - water[i + params.width], depth);
  }
}

fn outgoingSum(i: u32) -> f32 {
  let n = params.cellCount;
  return flux[i] + flux[n + i] + flux[2u * n + i] + flux[3u * n + i];
}

@compute @workgroup_size(64)
fn computeScale(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x;
  if (i >= params.cellCount) { return; }
  let outgoing = outgoingSum(i);
  if (outgoing <= 0.00000001 || buildings[i] > 0.5) {
    fluxScale[i] = 1.0;
  } else {
    fluxScale[i] = min(1.0, water[i] * params.cellArea / (params.dt * outgoing));
  }
}

fn scaledFlux(slot: u32, i: u32) -> f32 {
  return flux[slot * params.cellCount + i] * fluxScale[i];
}

@compute @workgroup_size(64)
fn updateWaterAndVelocity(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x;
  if (i >= params.cellCount) { return; }
  let x = i % params.width;
  let y = i / params.width;
  if (buildings[i] > 0.5) {
    water[i] = 0.0;
    velocity[i] = 0.0;
    velocity[params.cellCount + i] = 0.0;
    return;
  }
  let outflow = scaledFlux(0u, i) + scaledFlux(1u, i) + scaledFlux(2u, i) + scaledFlux(3u, i);
  var inflow = 0.0;
  if (x > 0u) { inflow += scaledFlux(1u, i - 1u); }
  if (x < params.width - 1u) { inflow += scaledFlux(0u, i + 1u); }
  if (y > 0u) { inflow += scaledFlux(3u, i - params.width); }
  if (y < params.height - 1u) { inflow += scaledFlux(2u, i + params.width); }
  water[i] = clamp(safePositive(water[i] + params.dt * (inflow - outflow) / params.cellArea), 0.0, 20.0);
  let depth = max(water[i], 0.06) * params.cellSize;
  var leftFace = scaledFlux(0u, i);
  var rightFace = scaledFlux(1u, i);
  var topFace = scaledFlux(2u, i);
  var bottomFace = scaledFlux(3u, i);
  if (x > 0u) { leftFace -= scaledFlux(1u, i - 1u); }
  if (x < params.width - 1u) { rightFace -= scaledFlux(0u, i + 1u); }
  if (y > 0u) { topFace -= scaledFlux(3u, i - params.width); }
  if (y < params.height - 1u) { bottomFace -= scaledFlux(2u, i + params.width); }
  velocity[i] = clamp((rightFace - leftFace) * 0.5 / depth, -50.0, 50.0);
  velocity[params.cellCount + i] = clamp((bottomFace - topFace) * 0.5 / depth, -50.0, 50.0);
}

@compute @workgroup_size(64)
fn finalizeFluxes(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x;
  if (i >= params.cellCount) { return; }
  let n = params.cellCount;
  flux[i] *= fluxScale[i];
  flux[n + i] *= fluxScale[i];
  flux[2u * n + i] *= fluxScale[i];
  flux[3u * n + i] *= fluxScale[i];
}
`;
