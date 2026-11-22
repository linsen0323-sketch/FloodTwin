import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  DEFAULT_OPTIMIZATION_HORIZON_SEC,
  buildCandidatePlans,
  evaluatePlan,
  rankCandidates,
} from "../../src/engine/planOptimizer";
import { SCENARIO_PRESETS } from "../../src/engine/scenarios";
import { DEFAULT_SIMULATION_PARAMETERS, type ScenarioId } from "../../src/engine/types";
import { runAllValidations } from "../../src/engine/validation";

async function main() {
  console.log("=== FloodTwin 数值验证（Node Headless CPU）===");
  const validations = await runAllValidations();
  for (const item of validations) {
    const mark = item.passed ? "PASS" : "FAIL";
    console.log(
      `[${mark}] ${item.title} | ${item.metricLabel}=${item.value.toExponential(3)} <= ${item.threshold} | ${item.elapsedMs.toFixed(0)} ms | ${item.detail}`,
    );
    if (!item.passed) process.exitCode = 1;
  }

  const baseParams = {
    ...DEFAULT_SIMULATION_PARAMETERS,
    rainIntensityMmH: 120,
    runoffMultiplier: 5.5,
  };
  const horizonSec = DEFAULT_OPTIMIZATION_HORIZON_SEC;

  console.log(
    `\n=== 三场景帕累托寻优仿真评估（horizon=${horizonSec}s, rain=${baseParams.rainIntensityMmH} mm/h, runoff=${baseParams.runoffMultiplier}, damping=${baseParams.fluxDamping}, manningN=${baseParams.manningN}）===`,
  );

  const scenariosSummary: Array<{
    scenarioId: ScenarioId;
    scenarioName: string;
    baseline: Awaited<ReturnType<typeof evaluatePlan>>;
    candidates: Array<{
      id: string;
      title: string;
      paretoRank: number;
      paretoScore: number;
      lifeRisk: number;
      peakTrapped: number;
      peakTrappedVulnerable: number;
      focusPeakDepth: number;
      focusVolumeCutPct: number;
      maxDangerCoverage: number;
      deployMinutes: number;
      computeMs: number;
    }>;
    top3: Array<{
      id: string;
      badge: string;
      title: string;
      paretoScore: number;
      paretoRank: number;
      lifeRisk: number;
      focusPeakDepth: number;
      deployMinutes: number;
      focusVolumeCutPct: number;
      expectedTrappedDrop: string;
      expectedDepthDrop: string;
    }>;
  }> = [];

  for (const preset of SCENARIO_PRESETS) {
    console.log(`\n--- 场景：${preset.name} (${preset.id}) ---`);
    const baseline = await evaluatePlan(preset.id, null, baseParams, "constant", horizonSec, true);
    if (!baseline.probe) throw new Error(`Missing probe for ${preset.id}`);
    console.log(
      `[基准] lifeRisk=${baseline.lifeRisk} (trapped=${baseline.peakTrapped}, vuln=${baseline.peakTrappedVulnerable}) | focusPeak=${baseline.focusPeakDepth.toFixed(3)} m | danger=${baseline.maxDangerCoverage.toFixed(2)}% | ${baseline.computeMs.toFixed(0)} ms`,
    );

    const candidates = buildCandidatePlans(preset.id, baseline.probe);
    const evaluated = [];
    for (const candidate of candidates) {
      const evaluation = await evaluatePlan(preset.id, candidate.plan, baseParams, "constant", horizonSec, false);
      evaluated.push({ candidate, evaluation });
    }

    const ranked = rankCandidates(baseline, evaluated);
    for (const item of ranked.all) {
      const e = item.evaluation;
      console.log(
        `  [R${item.paretoRank}] ${item.title} (${item.badge}) | score=${item.paretoScore.toFixed(1)} | lifeRisk=${e.lifeRisk} (${e.peakTrapped}/${e.peakTrappedVulnerable}) | focusPeak=${e.focusPeakDepth.toFixed(3)} m | cut=${item.focusVolumeCutPct}% | deploy=${e.deployMinutes.toFixed(1)} min | ${e.computeMs.toFixed(0)} ms`,
      );
    }
    console.log("  Top 3:");
    for (const item of ranked.top) {
      console.log(
        `    * [${item.badge}] ${item.title}: score=${item.paretoScore.toFixed(1)}, ${item.expectedTrappedDrop}, ${item.expectedDepthDrop}, cut=${item.focusVolumeCutPct}%, deploy=${item.deployMinutes.toFixed(1)}m`,
      );
    }

    scenariosSummary.push({
      scenarioId: preset.id,
      scenarioName: preset.name,
      baseline,
      candidates: ranked.all.map((item) => ({
        id: item.id,
        title: item.title,
        paretoRank: item.paretoRank,
        paretoScore: item.paretoScore,
        lifeRisk: item.evaluation.lifeRisk,
        peakTrapped: item.evaluation.peakTrapped,
        peakTrappedVulnerable: item.evaluation.peakTrappedVulnerable,
        focusPeakDepth: item.evaluation.focusPeakDepth,
        focusVolumeCutPct: item.focusVolumeCutPct,
        maxDangerCoverage: item.evaluation.maxDangerCoverage,
        deployMinutes: item.deployMinutes,
        computeMs: item.evaluation.computeMs,
      })),
      top3: ranked.top.map((item) => ({
        id: item.id,
        badge: item.badge,
        title: item.title,
        paretoScore: item.paretoScore,
        paretoRank: item.paretoRank,
        lifeRisk: item.evaluation.lifeRisk,
        focusPeakDepth: item.evaluation.focusPeakDepth,
        deployMinutes: item.deployMinutes,
        focusVolumeCutPct: item.focusVolumeCutPct,
        expectedTrappedDrop: item.expectedTrappedDrop,
        expectedDepthDrop: item.expectedDepthDrop,
      })),
    });
  }

  const outputPath = resolve("docs/validation-results.json");
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(
    outputPath,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        parameters: baseParams,
        horizonSec,
        validations,
        scenarios: scenariosSummary,
      },
      null,
      2,
    ),
    "utf8",
  );
  console.log(`\n已写入汇总文件: ${outputPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
