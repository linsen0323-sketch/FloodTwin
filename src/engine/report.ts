import { getEngineeringSummary } from "./engineeringTools";
import { getVulnerableLabel } from "./scenarios";
import type {
  AiRiskHotspot,
  AiStrategyOption,
  ComparisonResult,
  EngineeringState,
  EvacuationTelemetry,
  RealtimeTelemetry,
  RunMetrics,
  SceneDefinition,
  SimulationParameters,
  SimulationState,
} from "./types";

interface ReportInput {
  scene: SceneDefinition;
  simState?: SimulationState;
  parameters: SimulationParameters;
  telemetry: RealtimeTelemetry;
  evacuation: EvacuationTelemetry;
  engineering: EngineeringState;
  currentMetrics: RunMetrics;
  comparison: ComparisonResult | null;
  strategies: AiStrategyOption[] | null;
  hotspots?: AiRiskHotspot[];
  screenshot: string;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[character]!);
}

function reduction(before: number, after: number): string {
  if (before <= 0) return after <= 0 ? "保持 0" : "新增风险";
  const value = ((before - after) / before) * 100;
  return value >= 0 ? `下降 ${value.toFixed(1)}%` : `上升 ${Math.abs(value).toFixed(1)}%`;
}

export function downloadFloodReport(input: ReportInput): void {
  const { scene, parameters, telemetry, evacuation, engineering, currentMetrics, comparison, strategies, hotspots = [], screenshot } = input;
  const engineeringSummary = getEngineeringSummary(engineering);
  const aiStrategies = strategies ?? [];
  const topAi = aiStrategies[0];
  const vulnerableLabel = getVulnerableLabel(scene.id);
  const CN = ["一", "二", "三", "四", "五", "六", "七", "八"];
  let sec = 0;
  const nextSec = () => CN[sec++] ?? String(sec);

  const recommendations = [
    topAi
      ? `【洪盾 AI 帕累托寻优首推】${topAi.title}（综合评分 ${topAi.paretoScore.toFixed(1)}，受困 ${topAi.expectedTrappedDrop}、重点控深 ${topAi.expectedDepthDrop}）：${topAi.rationale}`
      : "尚未运行物理寻优，请在 AI 指挥官面板启动多目标仿真寻优。",
    telemetry.nursingHomeDepth > 0.6 ? "重点防护区域已达到危险水深，建议立即启动人员转移、无人机空中照明信标与现场封控。" : "持续监测重点防护区域水深，保持预警联动与双人群代价势场撤离通道畅通。",
    evacuation.trappedElderly > 0 ? `当前仍有 ${evacuation.trappedElderly} 名${vulnerableLabel}受困，应优先调配担架、轮椅与近距离救援力量。` : `${vulnerableLabel}暂无受困，建议保留应急准备时间并维持动态避水路径。`,
    engineeringSummary.pumps === 0 ? "建议在重点区域与最低洼排口增配移动泵站，提高峰值期间的强排冗余。" : `已部署 ${engineeringSummary.pumps} 座移动泵站（单站 0.11 m³/s），建议按峰值来水复核供电与持续运行时长。`,
  ];
  const comparisonRows = comparison ? [
    ["峰值受困总数", `${comparison.baseline.peakTrapped} 人`, `${comparison.intervention.peakTrapped} 人`, reduction(comparison.baseline.peakTrapped, comparison.intervention.peakTrapped)],
    [`峰值受困${vulnerableLabel}`, `${comparison.baseline.peakTrappedElderly} 人`, `${comparison.intervention.peakTrappedElderly} 人`, reduction(comparison.baseline.peakTrappedElderly, comparison.intervention.peakTrappedElderly)],
    ["重点区峰值水深", `${comparison.baseline.focusPeakDepth.toFixed(2)} m`, `${comparison.intervention.focusPeakDepth.toFixed(2)} m`, reduction(comparison.baseline.focusPeakDepth, comparison.intervention.focusPeakDepth)],
    ["最大危险区占比 (HR>1.25)", `${comparison.baseline.maxDangerCoverage.toFixed(1)}%`, `${comparison.intervention.maxDangerCoverage.toFixed(1)}%`, reduction(comparison.baseline.maxDangerCoverage, comparison.intervention.maxDangerCoverage)],
    ["疏散完成率", `${comparison.baseline.evacuationCompletion.toFixed(1)}%`, `${comparison.intervention.evacuationCompletion.toFixed(1)}%`, `${(comparison.intervention.evacuationCompletion - comparison.baseline.evacuationCompletion).toFixed(1)} pp`],
  ] : [];
  const paretoSectionHtml = aiStrategies.length
    ? `<table><thead><tr><th>候选策略</th><th>帕累托等级</th><th>受困风险</th><th>峰值水深</th><th>蓄水削减</th><th>部署时长</th><th>资源</th></tr></thead><tbody>${aiStrategies.map((s) => {
      const cutStr = s.focusVolumeCutPct >= 0 ? `↓${s.focusVolumeCutPct}%` : `↑${Math.abs(s.focusVolumeCutPct)}%`;
      return `<tr><td><strong>${escapeHtml(s.title)}</strong></td><td>Rank ${s.paretoRank + 1} (${escapeHtml(s.badge)})</td><td>${s.evaluation.lifeRisk} (${escapeHtml(s.expectedTrappedDrop)})</td><td>${s.evaluation.focusPeakDepth.toFixed(2)} m (${escapeHtml(s.expectedDepthDrop)})</td><td class="${s.focusVolumeCutPct >= 0 ? "good" : "warning"}">${cutStr}</td><td>≈${Math.round(s.deployMinutes)} min</td><td>${escapeHtml(s.resourceSummary)}</td></tr>`;
    }).join("")}</tbody></table>`
    : "<p>尚未运行物理寻优。</p>";
  const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>洪盾 FloodTwin｜AI 防汛防灾推演评估报告</title>
<style>
*{box-sizing:border-box}body{margin:0;background:linear-gradient(160deg,#E6F0FA 0%,#F4F8FC 58%,#E4EEF8 100%);color:#0B1220;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Display","Noto Sans SC","PingFang SC","Microsoft YaHei",system-ui,sans-serif;font-variant-numeric:tabular-nums;line-height:1.65}.report{max-width:1080px;margin:28px auto;border:1px solid rgba(255,255,255,.85);border-radius:24px;background:rgba(255,255,255,.90);box-shadow:inset 0 1px 0 rgba(255,255,255,.95),0 18px 42px -14px rgba(15,30,52,.16);overflow:hidden}.hero{padding:30px 40px;border-top:4px solid #0A66E6;border-bottom:1px solid rgba(15,30,52,.09);background:linear-gradient(180deg,rgba(255,255,255,.96),rgba(242,247,254,.72))}.hero h1{margin:0 0 7px;color:#0B1220;font-size:28px;letter-spacing:-.02em}.hero p{margin:0;color:#4A596E;font-size:14px}.content{padding:26px 40px 36px}h2{margin:28px 0 12px;padding-bottom:8px;border-bottom:1px solid rgba(15,30,52,.10);color:#0B1220;font-size:18px;letter-spacing:-.01em}h2:first-child{margin-top:0}table{width:100%;border-collapse:collapse;font-size:14px}th,td{padding:10px 12px;border-bottom:1px solid rgba(15,30,52,.09);text-align:left}th{background:#F2F6FC;color:#0A66E6;font-weight:600}.metric-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}.metric{padding:16px;border:1px solid rgba(15,30,52,.08);border-radius:16px;background:#F2F6FC}.metric span{display:block;color:#4A596E;font-size:12px}.metric strong{display:block;margin-top:6px;color:#0A66E6;font-size:24px;font-weight:700}.screenshot{width:100%;border:1px solid rgba(15,30,52,.10);border-radius:16px;background:#E6F0FA}.empty-shot{padding:70px;text-align:center;border:1px solid rgba(15,30,52,.09);border-radius:16px;background:#F2F6FC;color:#4A596E}.good{color:#14805A;font-weight:700}.warning{color:#D92D20}.notes{margin:0;padding:16px 20px 16px 36px;border:1px solid rgba(15,30,52,.08);border-radius:16px;background:#F2F6FC}.notes li{margin:8px 0}.footer{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-top:28px;padding-top:16px;border-top:1px solid rgba(15,30,52,.10);color:#4A596E;font-size:12px}.print-button{padding:9px 20px;border:1px solid rgba(255,255,255,.45);border-radius:999px;background:linear-gradient(180deg,#1E80FF,#0A60E0);box-shadow:0 4px 12px -2px rgba(10,102,230,.36);color:#fff;cursor:pointer;font:inherit;font-weight:600;white-space:nowrap}@media(max-width:720px){.report{margin:12px;border-radius:20px}.metric-grid{grid-template-columns:repeat(2,1fr)}.content,.hero{padding:22px}table{font-size:12px}.footer{align-items:flex-start;flex-direction:column}}@media print{body{background:#fff}.report{margin:0;max-width:none;border:0;border-radius:0;box-shadow:none}.print-button{display:none}}
</style></head><body><main class="report"><header class="hero"><h1>洪盾 FloodTwin · AI 防汛推演与应急决策评估报告</h1><p>${escapeHtml(scene.name)} · 生成时间 ${escapeHtml(new Date().toLocaleString("zh-CN"))}</p></header><div class="content">
<section><h2>${nextSec()}、场景与实时态势</h2><p>${escapeHtml(scene.description)}</p><div class="metric-grid"><div class="metric"><span>最大积水深度</span><strong>${telemetry.maxDepth.toFixed(2)} m</strong></div><div class="metric"><span>重点区域水深</span><strong>${telemetry.nursingHomeDepth.toFixed(2)} m</strong></div><div class="metric"><span>当前 / 峰值受困</span><strong>${evacuation.trapped} / ${evacuation.peakTrapped} 人</strong></div><div class="metric"><span>疏散完成率</span><strong>${evacuation.completion.toFixed(1)}%</strong></div></div></section>
<section><h2>${nextSec()}、降雨与虚拟管道法二维浅水模型参数</h2><table><tbody><tr><th>降雨强度</th><td>${parameters.rainIntensityMmH} mm/h</td><th>外围汇水倍率</th><td>×${parameters.runoffMultiplier.toFixed(1)}</td></tr><tr><th>排水井畅通度</th><td>${(parameters.drainageEfficiency * 100).toFixed(0)}%</td><th>Manning 糙率 / 蒸发下渗</th><td>n=${parameters.manningN.toFixed(3)} · ${parameters.evaporationMmH}/${parameters.infiltrationMmH} mm/h</td></tr><tr><th>仿真网格</th><td>${scene.grid.width} × ${scene.grid.height}（16,384 单元）</td><th>推演时长</th><td>${telemetry.simulationTime.toFixed(1)} s</td></tr></tbody></table></section>
<section><h2>${nextSec()}、AI 帕累托多目标寻优方案比选</h2>${paretoSectionHtml}</section>
${hotspots.length ? `<section><h2>${nextSec()}、AI 空间病灶诊断核清单</h2><table><thead><tr><th>病灶类型</th><th>实时水动力指标</th><th>三维世界坐标</th><th>风险定级</th></tr></thead><tbody>${hotspots.map((h) => `<tr><td><strong>${escapeHtml(h.title)}</strong></td><td>${escapeHtml(h.metric)}</td><td>(${h.x.toFixed(0)} m, ${h.z.toFixed(0)} m)</td><td class="${h.severity === "critical" ? "warning" : "good"}">${h.severity === "critical" ? "高危极值核" : "重点监测核"}</td></tr>`).join("")}</tbody></table></section>` : ""}
<section><h2>${nextSec()}、当前防汛工程布防清单</h2><table><thead><tr><th>工程类型</th><th>数量 / 规模</th><th>关键物理参数</th></tr></thead><tbody><tr><td>防洪沙袋墙</td><td>${engineering.walls.length} 段 · ${engineeringSummary.wallLength.toFixed(1)} m</td><td>等效阻水墙高 1.25m · ${engineeringSummary.wallCells} 个阻水网格</td></tr><tr><td>移动泵站</td><td>${engineering.pumps.length} 座</td><td>单站最大排水率 0.11 m³/s</td></tr><tr><td>临时高地避难所</td><td>${engineering.temporaryShelters.length} 处</td><td>安全半径 7.5m · 已并入双人群代价势场目标源</td></tr></tbody></table></section>
<section><h2>${nextSec()}、干预前后 A/B 减灾实测对比</h2>${comparison ? `<table><thead><tr><th>指标</th><th>基准组（无布防）</th><th>布防组</th><th>变化</th></tr></thead><tbody>${comparisonRows.map((row) => `<tr><td>${row[0]}</td><td>${row[1]}</td><td><strong>${row[2]}</strong></td><td class="good">${row[3]}</td></tr>`).join("")}</tbody></table>` : `<p>尚未完成同参数复演。本轮记录：峰值受困 ${currentMetrics.peakTrapped} 人，峰值受困${vulnerableLabel} ${currentMetrics.peakTrappedElderly} 人，重点区峰值水深 ${currentMetrics.focusPeakDepth.toFixed(2)}m。</p>`}</section>
<section><h2>${nextSec()}、3D 数字孪生沙盘现场快照</h2>${screenshot ? `<img class="screenshot" src="${screenshot}" alt="FloodTwin 3D 防汛推演现场">` : `<div class="empty-shot">当前环境未提供 WebGL 截图</div>`}</section>
<section><h2>${nextSec()}、AI 应急指挥与防汛改进建议</h2><ol class="notes">${recommendations.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ol></section>
<footer class="footer"><span>洪盾 FloodTwin · WebGPU/CPU 虚拟管道法二维浅水模型（含 Manning 摩阻） × 物理感知 AI 应急指挥智能体</span><button class="print-button" onclick="window.print()">打印 / 导出 PDF</button></footer>
</div></main></body></html>`;
  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `FloodTwin_${scene.id}_AI防汛评估报告.html`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
