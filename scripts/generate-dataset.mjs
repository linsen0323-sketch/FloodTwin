import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { rolldown } from "rolldown";

const cacheDir = resolve("node_modules/.cache/floodtwin");
const outFile = resolve(cacheDir, "generate-dataset.mjs");
mkdirSync(cacheDir, { recursive: true });

const bundle = await rolldown({
  input: "scripts/surrogate/generateDataset.ts",
  platform: "node",
});
await bundle.write({ file: outFile, format: "esm" });
await bundle.close();

await import(pathToFileURL(outFile).href);
