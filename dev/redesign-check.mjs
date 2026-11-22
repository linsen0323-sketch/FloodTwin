import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORT = 9227;
const APP_URL = "http://127.0.0.1:5173/";
const failures = [];
const consoleErrors = [];

function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  → ${detail}` : ""}`);
  if (!ok) failures.push(name);
}

const candidates = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  join(process.env.LOCALAPPDATA ?? "", "Google\\Chrome\\Application\\chrome.exe"),
];
const chromePath = candidates.find((p) => p && existsSync(p));
if (!chromePath) {
  console.error("Chrome 未找到");
  process.exit(1);
}

const profile = mkdtempSync(join(tmpdir(), "floodtwin-redesign-"));
const chrome = spawn(chromePath, [
  "--headless=new",
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${profile}`,
  "--no-first-run",
  "--enable-unsafe-webgpu",
  "--use-angle=swiftshader",
  "--window-size=1440,900",
  "about:blank",
], { stdio: "ignore" });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let ws;
let id = 0;
const pending = new Map();

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const messageId = ++id;
    pending.set(messageId, { resolve, reject });
    ws.send(JSON.stringify({ id: messageId, method, params }));
  });
}

async function evaluate(expression) {
  const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(`页面求值失败: ${JSON.stringify(result.exceptionDetails)}`);
  return result.result.value;
}

async function waitFor(expression, timeoutMs, interval = 300) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      if (await evaluate(expression)) return true;
    } catch {
      // 页面重建期间继续轮询
    }
    await sleep(interval);
  }
  return false;
}

const click = (selector) => evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`);

async function setViewport(width, height) {
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  await sleep(350);
}

async function layoutAudit(width, height) {
  await setViewport(width, height);
  return evaluate(`(() => {
    const box = (selector) => {
      const el = document.querySelector(selector);
      return el ? el.getBoundingClientRect() : null;
    };
    const cross = (a, b) => a && b && !(a.right <= b.left + 1 || b.right <= a.left + 1 || a.bottom <= b.top + 1 || b.bottom <= a.top + 1);
    const topbar = box(".topbar");
    const left = box(".control-panel");
    const right = box(".telemetry-panel");
    const dock = box(".tool-dock");
    const controlScroll = document.querySelector(".control-panel");
    const scrollable = controlScroll.scrollHeight > controlScroll.clientHeight + 1;
    return {
      topbarHeight: Math.round(topbar ? topbar.height : 0),
      leftWidth: Math.round(left ? left.width : 0),
      rightWidth: Math.round(right ? right.width : 0),
      leftOverlapsDock: cross(left, dock),
      rightOverlapsDock: cross(right, dock),
      leftScrollable: scrollable,
      leftBounds: left ? [Math.round(left.top), Math.round(left.bottom)] : null,
      dockBounds: dock ? [Math.round(dock.top), Math.round(dock.bottom)] : null,
    };
  })()`);
}

try {
  let target;
  for (let attempt = 0; attempt < 40 && !target; attempt += 1) {
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
      target = list.find((t) => t.type === "page");
    } catch { /* retry */ }
    if (!target) await sleep(250);
  }
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
      return;
    }
    if (message.method === "Runtime.exceptionThrown") {
      consoleErrors.push(`exception: ${message.params.exceptionDetails.text}`);
    }
    if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") {
      consoleErrors.push(`console: ${message.params.args.map((a) => a.value ?? a.description ?? "").join(" ")}`);
    }
    if (message.method === "Log.entryAdded" && message.params.entry.level === "error") {
      consoleErrors.push(`log: ${message.params.entry.text}`);
    }
  };
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Log.enable");
  await send("Page.navigate", { url: APP_URL });
  await waitFor(`document.readyState === "complete" && !!document.querySelector(".control-panel")`, 20000);
  await sleep(2800);

  const palette = await evaluate(`(() => {
    const style = (selector) => getComputedStyle(document.querySelector(selector));
    const rgb = (value) => (value.match(/\\d+/g) ?? []).slice(0, 3).map(Number);
    return {
      body: rgb(style("body").backgroundColor),
      topbar: rgb(style(".topbar").backgroundColor),
      panel: rgb(style(".hud-panel").backgroundColor),
      dock: rgb(style(".tool-dock").backgroundColor),
      topbarBlur: style(".topbar").backdropFilter,
      bodyNums: style("body").fontVariantNumeric,
    };
  })()`);
  check("页面为暖石膏灰白背景 #EAE7E0", palette.body.join(",") === "234,231,224", `rgb(${palette.body.join(",")})`);
  check("面板为纸白 #FAF9F6", palette.panel.join(",") === "250,249,246", `rgb(${palette.panel.join(",")})`);
  check("顶栏无毛玻璃", palette.topbarBlur === "none", palette.topbarBlur);
  check("全局数据启用等宽数字", palette.bodyNums.includes("tabular-nums"), palette.bodyNums);

  const forbidden = await evaluate(`(() => {
    const text = document.body.innerText;
    return ["SIMULATION CONTROL", "LIVE TELEMETRY", "DEFENSE TOOLS", "FLOODTWIN v1.0", "HACK4GOOD", "PHASE 03"].filter((word) => text.includes(word));
  })()`);
  check("无 AI 味装饰英文标签", forbidden.length === 0, forbidden.join(" | "));

  check("首屏不弹出任何指引浮窗", await evaluate(`!document.querySelector(".guide-overlay")`));
  check("点击 ? 才出现 5 步指引", (await click("#open-guide")) && await waitFor(`document.querySelectorAll(".guide-steps li").length === 5`, 2000));
  check("指引可关闭", (await click(".guide-close")) && await waitFor(`!document.querySelector(".guide-overlay")`, 2000));

  const brightness = await evaluate(`(() => {
    const canvas = document.querySelector(".scene-canvas canvas");
    if (!canvas) return null;
    const probe = document.createElement("canvas");
    probe.width = 48; probe.height = 27;
    const context = probe.getContext("2d");
    context.drawImage(canvas, 0, 0, probe.width, probe.height);
    const data = context.getImageData(0, 0, probe.width, probe.height).data;
    let sum = 0; let count = 0;
    for (let i = 0; i < data.length; i += 4) {
      sum += (data[i] + data[i + 1] + data[i + 2]) / 3;
      count += 1;
    }
    return Math.round(sum / count);
  })()`);
  check("3D 画布为明亮日间工作室", typeof brightness === "number" && brightness > 150, `平均亮度 ${brightness}/255`);

  const at1440 = await layoutAudit(1440, 900);
  check("1440×900 顶栏 52px", at1440.topbarHeight === 52, `实际 ${at1440.topbarHeight}px`);
  check("1440×900 左卡 268px · 右卡 244px", at1440.leftWidth === 268 && at1440.rightWidth === 244, `${at1440.leftWidth} / ${at1440.rightWidth}`);
  check("1440×900 侧卡与工具坞无重叠", !at1440.leftOverlapsDock && !at1440.rightOverlapsDock);
  check("1440×900 左卡无水tab滚动条", !at1440.leftScrollable);

  const at1280 = await layoutAudit(1280, 720);
  check("1280×720 侧卡与工具坞无重叠", !at1280.leftOverlapsDock && !at1280.rightOverlapsDock, `left=${JSON.stringify(at1280.leftBounds)} dock=${JSON.stringify(at1280.dockBounds)}`);
  check("1280×720 左卡无不必要滚动", !at1280.leftScrollable);
  const tabScroll = await evaluate(`(async () => {
    const measure = (id) => {
      const panel = document.querySelector(".control-panel");
      return id + ":over=" + (panel.scrollHeight - panel.clientHeight);
    };
    for (const id of ["tab-defense", "tab-engine"]) {
      document.querySelector("#" + id).click();
      await new Promise((resolve) => setTimeout(resolve, 80));
      const panel = document.querySelector(".control-panel");
      if (panel.scrollHeight > panel.clientHeight + 1) return measure(id);
    }
    document.querySelector("#tab-water").click();
    return "ok";
  })()`);
  check("布防/引擎标签页无滚动条", tabScroll === "ok", tabScroll);

  check("暴雨按钮文案更新", (await evaluate(`document.querySelector("#extreme-storm strong")?.textContent`)) === "模拟特大暴雨");
  {
    const waterTabReady = (await click("#tab-water")) && await waitFor(`!!document.querySelector("#rain-intensity")`, 4000);
    const clicked = await click("#extreme-storm");
    const rainApplied = await waitFor(`document.querySelector("#rain-intensity")?.value === "120"`, 8000);
    const probe = await evaluate(`(() => ({ rain: document.querySelector("#rain-intensity")?.value, running: document.querySelector("#toggle-simulation")?.classList.contains("is-running"), center: document.querySelector(".topbar-center")?.textContent ?? "n/a" }))()`);
    check("点击暴雨 → 参数生效", waterTabReady && clicked && rainApplied, `tabReady=${waterTabReady} · clicked=${clicked} · rain=${probe.rain} · running=${probe.running} · ${probe.center}`);
  }

  check("布防标签锁基准可用", (await click("#tab-defense")) && await waitFor(`!!document.querySelector("#lock-baseline")`, 2000));
  await click("#lock-baseline");
  await waitFor(`!!document.querySelector("#lock-baseline .step-number") && document.querySelector("#lock-baseline small").textContent.includes("已锁定")`, 3000);
  const abText = await evaluate(`document.querySelector("#lock-baseline small")?.textContent ?? ""`);
  check("锁基准步骤反馈生效", abText.includes("已锁定"), abText);

  check("推荐布防生成工程", (await click("#apply-recommended")) && await waitFor(`Number.parseFloat(document.querySelector(".defense-summary strong")?.textContent ?? "0") > 0`, 3000));
  const wallText = await evaluate(`document.querySelector(".defense-summary strong")?.textContent ?? ""`);
  check("布防统计显示沙袋长度", Number.parseFloat(wallText) > 0, wallText);

  check("引擎标签含后端/帧率/图层", (await click("#tab-engine")) && await waitFor(`!!document.querySelector("#cpu-backend") && !!document.querySelector("#layer-waterVelocity")`, 2000));
  check("图层开关可用", (await click("#layer-residentField")) && await waitFor(`document.querySelector("#layer-residentField").checked === true`, 2000));
  await click("#layer-residentField");

  check("算法内核打开抽屉", (await click("#open-tech-drawer")) && await waitFor(`!!document.querySelector(".tech-drawer")`, 2000));
  check("跑分按钮为 120 步", (await evaluate(`document.querySelector("#run-benchmark")?.textContent ?? ""`)).includes("120 步"));
  check("运行 120 步基准", (await click("#run-benchmark")) && await waitFor(`!!document.querySelector(".benchmark-results")`, 90000, 500));
  const bench = await evaluate(`(() => {
    const rows = [...document.querySelectorAll(".benchmark-row")];
    return {
      strongs: rows.map((row) => row.querySelector("strong")?.textContent ?? ""),
      smalls: rows.map((row) => row.querySelector("small")?.textContent ?? ""),
    };
  })()`);
  check("基准回填 CPU 120 物理子步", bench.smalls.filter((text) => text).some((text) => text.includes("120 个物理子步")), bench.smalls.join(" | "));
  check("基准展示吞吐", bench.strongs.some((text) => text.includes("MCells/s")), bench.strongs.join(" | "));
  await click(".drawer-heading button");
  await waitFor(`!document.querySelector(".tech-drawer")`, 2000);

  check("同参数复演可启动", (await click("#tab-defense")) && await waitFor(`!!document.querySelector("#replay-intervention")`, 3000) && (await click("#replay-intervention")) && await waitFor(`document.querySelector("#replay-intervention").disabled === true`, 6000));
  check("复演完成弹出减灾对比卡", await waitFor(`!!document.querySelector(".comparison-card") && !document.querySelector("#replay-intervention").disabled`, 120000, 500));
  const comparisonText = await evaluate(`document.querySelector(".comparison-heading span")?.textContent ?? ""`);
  check("对比卡标题为减灾成效", comparisonText.includes("减灾成效对比"), comparisonText);

  check("收起面板开关生效", (await click("#toggle-hud-panels")) && await waitFor(`document.querySelector(".hud-layer").classList.contains("collapsed")`, 2000));
  check("恢复面板", (await click("#toggle-hud-panels")) && await waitFor(`!document.querySelector(".hud-layer").classList.contains("collapsed")`, 2000));

  check("导出报告无异常", (await click("#export-report")) && await waitFor(`true`, 1200));
  await sleep(400);

  await setViewport(390, 844);
  const mobile = await evaluate(`(() => {
    const topbar = document.querySelector(".topbar").getBoundingClientRect();
    const controls = document.querySelector(".control-panel").getBoundingClientRect();
    const telemetry = document.querySelector(".telemetry-panel").getBoundingClientRect();
    const dock = document.querySelector(".tool-dock").getBoundingClientRect();
    const overlap = (a, b) => !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
    return {
      topbarInFlow: getComputedStyle(document.querySelector(".topbar")).position === "relative",
      panelsStacked: controls.top >= telemetry.bottom - 1 || telemetry.top >= controls.bottom - 1,
      controlsFullWidth: Math.round(controls.width) > 300,
      dockVisible: dock.width > 0,
      dockOverlapsPanels: overlap(dock, controls),
      topbarHeight: Math.round(topbar.height),
    };
  })()`);
  check("移动端顶栏入流且面板堆叠", mobile.topbarInFlow && mobile.panelsStacked, JSON.stringify(mobile));
  check("移动端面板全宽无遮挡", mobile.controlsFullWidth && !mobile.dockOverlapsPanels, `dock=${Math.round(mobile.dock ? mobile.dock : 0)}`);

  check("全程无未捕获异常", consoleErrors.length === 0, consoleErrors.slice(0, 3).join(" | "));
  if (consoleErrors.length) {
    console.log(`console errors (${consoleErrors.length}):`);
    consoleErrors.slice(0, 8).forEach((error) => console.log(`   - ${error}`));
  }

  console.log(failures.length ? `\n共 ${failures.length} 项失败: ${failures.join("; ")}` : "\n视觉重构浏览器回归全部通过");
  process.exitCode = failures.length ? 1 : 0;
} catch (error) {
  console.error("回归脚本异常:", error);
  process.exitCode = 1;
} finally {
  try { ws?.close(); } catch { /* ignore */ }
  chrome.kill();
  await sleep(400);
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }
}