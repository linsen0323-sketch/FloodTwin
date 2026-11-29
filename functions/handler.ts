declare const process: { env: Record<string, string | undefined> };

/**
 * 洪盾 FloodTwin · Qoder Sites 云函数 AI 应急指挥大模型网关
 *
 * 路由基准：/functions/v1/app
 * - GET  /functions/v1/app/health      -> 服务健康与大模型配置检查
 * - POST /functions/v1/app/ai-briefing -> 接收 128×128 虚拟管道法二维浅水模型、空间病灶与双人群代价势场遥测快照，
 *                                         调用通义千问 (qwen-plus) 或 OpenAI 兼容接口生成精准防汛调度令
 *                                         （无密钥时自动启用内置物理感知代理推理兜底，零配置即用）
 */

interface FunctionRequest {
  method: string;
  path?: string;
  headers?: Record<string, string>;
  query?: Record<string, string>;
  body?: unknown;
}

interface HotspotSummary {
  title: string;
  metric: string;
  severity: string;
  x: number;
  z: number;
}

interface TelemetryPayload {
  scenarioName?: string;
  focusName?: string;
  rainIntensityMmH?: number;
  drainageEfficiency?: number;
  stormProfile?: string;
  maxDepth?: number;
  focusDepth?: number;
  maxVelocity?: number;
  trapped?: number;
  trappedElderly?: number;
  safeCount?: number;
  hotspots?: HotspotSummary[];
  topStrategyTitle?: string;
  topStrategyScore?: number;
  prompt?: string;
  apiKey?: string;
  baseUrl?: string;
  model?: string;
}

function isBlockedHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return true;
  }
  if (host === "::1" || host === "::" || host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd")) {
    return true;
  }
  const v4 = host.replace(/^::ffff:/, "").match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 127 || a === 10 || a === 0 || (a === 169 && b === 254) || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127)) {
      return true;
    }
  }
  return false;
}

function sanitizeBaseUrl(raw?: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || isBlockedHost(parsed.hostname)) {
    return null;
  }
  const normalized = `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, "");
  return normalized.endsWith("/chat/completions") ? normalized : `${normalized}/chat/completions`;
}

function buildPhysicsFallbackBriefing(payload: TelemetryPayload): string {
  const scenario = payload.scenarioName ?? "城市重点防汛片区";
  const focus = payload.focusName ?? "重点防护区";
  const rain = payload.rainIntensityMmH ?? 120;
  const maxDepth = payload.maxDepth ?? 0.45;
  const focusDepth = payload.focusDepth ?? 0.22;
  const maxVelocity = payload.maxVelocity ?? 0.85;
  const trappedElderly = payload.trappedElderly ?? 0;
  const hotspotText = payload.hotspots?.length
    ? payload.hotspots.map((h) => `${h.title}（${h.metric} @ ${h.x.toFixed(0)}m, ${h.z.toFixed(0)}m）`).join("；")
    : `${focus}低洼汇水断面`;

  return [
    `【洪盾物理感知代理研判｜${scenario}】`,
    `1. 风险定级：当前雨强 ${rain} mm/h（${payload.stormProfile === "chicago-peak" ? "芝加哥设计雨峰" : "稳态降雨"}），全域峰值水深 ${maxDepth.toFixed(2)} m、峰值流速 ${maxVelocity.toFixed(2)} m/s，${focus}平均水深 ${focusDepth.toFixed(2)} m（${focusDepth >= 0.35 ? "橙红警戒" : focusDepth >= 0.15 ? "涉水关注" : "安全可控"}）。`,
    `2. 空间病灶锁定：${hotspotText}。${trappedElderly > 0 ? `已定位 ${trappedElderly} 名弱势群体受困，需立即启用无人机照明与近邻担架转运。` : "双人群代价势场（8 邻域 Dijkstra，离散 Eikonal 近似）避水路由运行正常，弱势群体沿 <0.15m 浅水安全走廊撤离。"}`,
    `3. 工程建议：${payload.topStrategyTitle ? `首推「${payload.topStrategyTitle}」（评分 ${Number(payload.topStrategyScore ?? 95).toFixed(1)}），` : ""}优先封堵上游来水咽喉并并联移动强排泵车，随后执行同参数 A/B 复演量化削峰减灾率。`,
  ].join("\n");
}

function readEnv(key: string): string | undefined {
  try {
    const denoEnv = (globalThis as { Deno?: { env?: { get?: (k: string) => string | undefined } } }).Deno?.env;
    const val = denoEnv?.get?.(key);
    if (val !== undefined) return val;
  } catch {
    // 无 --allow-env 权限时回退至 process.env
  }
  return typeof process !== "undefined" && process.env ? process.env[key] : undefined;
}

export async function handle(req: FunctionRequest): Promise<{
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}> {
  const dashscopeKey = readEnv("DASHSCOPE_API_KEY");
  const openaiKey = readEnv("OPENAI_API_KEY");
  const envModel = readEnv("LLM_MODEL");
  const envBaseUrl = readEnv("LLM_BASE_URL");
  const corsHeaders = {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type, authorization",
  };

  if (req.method === "OPTIONS") {
    return { statusCode: 204, headers: corsHeaders, body: "" };
  }

  const subPath = (req.path || "/")
    .replace(/^\/functions\/v1\/app(?=\/|$)/, "")
    .replace(/^\/app-[A-Za-z0-9_-]+(?=\/|$)/, "") || "/";
  if (req.method === "GET" && (subPath === "/" || subPath === "/health")) {
    const hasLlmKey = Boolean(dashscopeKey || openaiKey);
    return {
      statusCode: 200,
      headers: corsHeaders,
      body: JSON.stringify({
        service: "洪盾 FloodTwin · AI 应急指挥云函数",
        status: "online",
        llmMode: hasLlmKey ? "cloud-llm" : "physics-surrogate-fallback",
        timestamp: new Date().toISOString(),
      }),
    };
  }

  if (req.method === "POST" && subPath.includes("ai-briefing")) {
    let payload: TelemetryPayload = {};
    try {
      payload = (typeof req.body === "string" ? JSON.parse(req.body) : req.body || {}) as TelemetryPayload;
    } catch {
      payload = {};
    }

    const clientKey = typeof payload.apiKey === "string" ? payload.apiKey.trim() : "";
    const hasClientKey = Boolean(clientKey);
    const apiKey = clientKey || dashscopeKey || openaiKey || "";
    const model = (typeof payload.model === "string" && payload.model.trim()) || envModel || (openaiKey && !dashscopeKey ? "gpt-4o-mini" : "qwen-plus");
    const lowerModel = model.toLowerCase();
    const inferredClientUrl = lowerModel.startsWith("gpt") || lowerModel.startsWith("o1") || lowerModel.startsWith("o3")
      ? "https://api.openai.com/v1/chat/completions"
      : lowerModel.includes("deepseek")
        ? "https://api.deepseek.com/v1/chat/completions"
        : "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions";
    const apiUrl = hasClientKey
      ? sanitizeBaseUrl(payload.baseUrl) || inferredClientUrl
      : sanitizeBaseUrl(envBaseUrl) ||
        (dashscopeKey
          ? "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions"
          : "https://api.openai.com/v1/chat/completions");

    if (apiKey) {
      try {
        const systemPrompt =
          "你是『洪盾 FloodTwin』城市内涝数字孪生系统的首席防汛应急指挥AI。请结合虚拟管道法二维浅水模型（含 Manning 摩阻）实时水深流速遥测、空间病灶坐标(hotspots)与帕累托寻优方案，在180字以内用严谨的防汛调度口吻给出研判：1) 致灾水动力学机理与险情定级；2) 工程阻断/强排点位逻辑；3) 重点场景弱势群体救援优先级与可量化目标。不要编造未提供的数字。";
        const safeTelemetry = {
          scenarioName: payload.scenarioName,
          focusName: payload.focusName,
          rainIntensityMmH: payload.rainIntensityMmH,
          drainageEfficiency: payload.drainageEfficiency,
          stormProfile: payload.stormProfile,
          maxDepth: payload.maxDepth,
          focusDepth: payload.focusDepth,
          maxVelocity: payload.maxVelocity,
          trapped: payload.trapped,
          trappedElderly: payload.trappedElderly,
          safeCount: payload.safeCount,
          hotspots: payload.hotspots,
          topStrategyTitle: payload.topStrategyTitle,
          topStrategyScore: payload.topStrategyScore,
          prompt: payload.prompt,
        };
        const resp = await fetch(apiUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model,
            temperature: 0.25,
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: JSON.stringify(safeTelemetry) },
            ],
          }),
        });
        if (resp.ok) {
          const data = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
          const text = data.choices?.[0]?.message?.content?.trim();
          if (text) {
            return {
              statusCode: 200,
              headers: corsHeaders,
              body: JSON.stringify({ mode: "cloud-llm", model, briefing: text }),
            };
          }
        }
      } catch {
        // 自动平滑降级至物理感知代理推理
      }
    }

    return {
      statusCode: 200,
      headers: corsHeaders,
      body: JSON.stringify({
        mode: "physics-surrogate",
        briefing: buildPhysicsFallbackBriefing(payload),
      }),
    };
  }

  return {
    statusCode: 404,
    headers: corsHeaders,
    body: JSON.stringify({ error: "Route not found", path: subPath }),
  };
}

export async function handler(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname
    .replace(/^\/functions\/v1\/app(?=\/|$)/, "")
    .replace(/^\/app-[A-Za-z0-9_-]+(?=\/|$)/, "") || "/";
  const body = request.method === "POST" || request.method === "PUT" ? await request.text() : undefined;
  const result = await handle({ method: request.method, path, body });
  return new Response(result.body, { status: result.statusCode, headers: result.headers });
}
