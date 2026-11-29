import "./check-node.mjs";
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(here, "..");
const distDir = resolve(rootDir, "node_modules/onnxruntime-web/dist");
const outDir = resolve(rootDir, "public/ort");

if (!existsSync(distDir)) {
  console.warn("[sync-ort-wasm] onnxruntime-web/dist not found, skipping WASM sync.");
  process.exit(0);
}

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

const WASM_PATTERN = /^ort-wasm(-simd)?(-threaded)?\.(wasm|mjs)$/;
const files = readdirSync(distDir).filter((name) => WASM_PATTERN.test(name));

for (const name of files) {
  copyFileSync(resolve(distDir, name), resolve(outDir, name));
}

console.log(`[sync-ort-wasm] Synced ${files.length} ORT WASM runtime assets to public/ort/`);
