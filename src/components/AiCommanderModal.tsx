import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Activity,
  Bot,
  CheckCircle2,
  Compass,
  Cpu,
  Crosshair,
  Eye,
  Film,
  KeyRound,
  Layers,
  MapPin,
  Play,
  Radar,
  Send,
  ShieldAlert,
  Sparkles,
  Terminal,
  Wand2,
  X,
  Zap,
} from "lucide-react";
import {
  computeParetoStrategies,
  executeAgentCommand,
  requestAiBriefingSupplement,
  type AgentCommandHandlers,
  type CloudLlmConfig,
} from "../engine/aiCommander";
import { getVulnerableLabel } from "../engine/scenarios";
import type { AiCommanderMessage, AiRiskHotspot, AiStrategyOption, AiToolStep } from "../engine/types";

interface AiCommanderModalProps extends AgentCommandHandlers {
  open: boolean;
  onClose: () => void;
}

const QUICK_PROMPTS = [
  {
    icon: Zap,
    label: "特大暴雨 + AI 护老",
    prompt: "触发 142mm/h 百年一遇极端暴雨，启动 AI 帕累托最优方案保护养老院",
  },
  {
    icon: Layers,
    label: "芝加哥雨峰 + 势场",
    prompt: "开启芝加哥暴雨雨峰脉冲，并显示三维水流矢量与弱势老人疏散势场",
  },
  {
    icon: Crosshair,
    label: "病灶扫描 + 断面",
    prompt: "扫描 AI 空间病灶风险点，并开启剖面激光断面仪",
  },
  {
    icon: Film,
    label: "一键演练",
    prompt: "启动全流程自动导播演练大片",
  },
];

function formatSimpleMarkdown(text: string) {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith("**") && part.endsWith("**")) {
      return <strong key={idx}>{part.slice(2, -2)}</strong>;
    }
    return <span key={idx}>{part}</span>;
  });
}

function ParetoFrontierChart({
  strategies,
  hoveredId,
  appliedId,
  onHover,
}: {
  strategies: AiStrategyOption[];
  hoveredId: string | null;
  appliedId: string | null;
  onHover: (item: AiStrategyOption | null) => void;
}) {
  const W = 440;
  const H = 104;
  const padL = 34;
  const padR = 16;
  const padT = 14;
  const padB = 22;

  const points = strategies.map((s) => {
    const xRatio = Math.min(1, Math.max(0.08, s.deployMinutes / 20));
    const yRatio = Math.min(1, Math.max(0.45, s.paretoScore / 100));
    return {
      item: s,
      cx: padL + xRatio * (W - padL - padR),
      cy: H - padB - (yRatio - 0.45) / 0.55 * (H - padT - padB),
    };
  });

  // 按部署时间排序以连出真实帕累托前沿折线
  const sorted = [...points].sort((a, b) => a.cx - b.cx);
  const frontierPath = sorted.map((p, idx) => `${idx === 0 ? "M" : "L"}${p.cx.toFixed(1)},${p.cy.toFixed(1)}`).join(" ");

  return (
    <div className="pareto-chart-card">
      <div className="pareto-chart-head">
        <span><Activity size={12} />帕累托前沿</span>
        <small>悬停预演</small>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="pareto-svg">
        <line x1={padL} y1={padT} x2={padL} y2={H - padB} stroke="rgba(15,30,52,0.18)" strokeWidth="1" />
        <line x1={padL} y1={H - padB} x2={W - padR} y2={H - padB} stroke="rgba(15,30,52,0.18)" strokeWidth="1" />
        <line x1={padL} y1={padT + 14} x2={W - padR} y2={padT + 14} stroke="rgba(15,30,52,0.08)" strokeDasharray="3 3" />
        <line x1={padL} y1={padT + 38} x2={W - padR} y2={padT + 38} stroke="rgba(15,30,52,0.08)" strokeDasharray="3 3" />

        {/* 无干预基准坐标原点 */}
        <circle cx={padL + 6} cy={H - padB - 6} r={3.5} fill="#D92D20" />
        <text x={padL + 12} y={H - padB - 3} fontSize="8.5" fill="#D92D20">基准</text>

        <path d={frontierPath} fill="none" stroke="rgba(10,102,230,0.45)" strokeWidth="1.6" strokeDasharray="4 3" />

        {points.map((p, idx) => {
          const active = hoveredId === p.item.id || appliedId === p.item.id;
          const shortTag = idx === 0 ? "方案 A" : idx === 1 ? "方案 B" : "方案 C";
          return (
            <g
              key={p.item.id}
              onMouseEnter={() => onHover(p.item)}
              onMouseLeave={() => onHover(null)}
              style={{ cursor: "pointer" }}
            >
              {active && <circle cx={p.cx} cy={p.cy} r={10} fill="rgba(10,102,230,0.16)" />}
              <circle
                cx={p.cx}
                cy={p.cy}
                r={active ? 5.5 : 4.5}
                fill={idx === 0 ? "#0A66E6" : idx === 1 ? "#14805A" : "#D97706"}
                stroke="#FFFFFF"
                strokeWidth="1.5"
              />
              <text
                x={p.cx}
                y={p.cy - 8}
                textAnchor="middle"
                fontSize="9"
                fontWeight={active ? "700" : "600"}
                fill="#0B1220"
              >
                {shortTag} ({p.item.paretoScore.toFixed(0)})
              </text>
            </g>
          );
        })}

        <text x={padL - 4} y={padT + 6} textAnchor="end" fontSize="8" fill="#607085">100</text>
        <text x={padL - 4} y={H - padB} textAnchor="end" fontSize="8" fill="#607085">45</text>
        <text x={W - padR} y={H - 6} textAnchor="end" fontSize="8" fill="#607085">20 min →</text>
        <text x={padL} y={H - 6} textAnchor="start" fontSize="8" fill="#607085">0 min</text>
      </svg>
    </div>
  );
}

export default function AiCommanderModal(props: AiCommanderModalProps) {
  const { open, onClose, onPreviewPlan } = props;
  const vulnerableLabel = getVulnerableLabel(props.scene.id);
  const [tab, setTab] = useState<"optimizer" | "copilot" | "hotspots">("optimizer");
  const [input, setInput] = useState("");
  const [appliedId, setAppliedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [showLlmSettings, setShowLlmSettings] = useState(false);
  const [llmProvider, setLlmProvider] = useState<"dashscope" | "openai" | "deepseek" | "custom">("dashscope");
  const [cloudConfig, setCloudConfig] = useState<CloudLlmConfig>({
    apiKey: "",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    model: "qwen-plus",
  });
  const [isStreaming, setIsStreaming] = useState(false);
  const streamTimersRef = useRef<number[]>([]);

  const [messages, setMessages] = useState<AiCommanderMessage[]>(() => [
    {
      id: "welcome",
      role: "assistant",
      timestamp: "实时在线",
      sourceMode: "physics-agent",
      content: "支持自然语言调度暴雨、场景、图层与 AI 布防。",
      toolSteps: [
        { tool: "swe_bridge", detail: "16,384 网格在线", durationMs: 6, status: "done" },
      ],
    },
  ]);

  useEffect(() => () => {
    streamTimersRef.current.forEach((id) => window.clearTimeout(id));
  }, []);

  useEffect(() => {
    if (!open) {
      setHoveredId(null);
      onPreviewPlan(null);
    }
  }, [open, onPreviewPlan]);

  useEffect(() => {
    if (
      props.engineering.walls.length === 0 &&
      props.engineering.pumps.length === 0 &&
      props.engineering.temporaryShelters.length === 0
    ) {
      setAppliedId(null);
    }
  }, [
    props.scene.id,
    props.engineering.walls.length,
    props.engineering.pumps.length,
    props.engineering.temporaryShelters.length,
  ]);

  const strategies = useMemo(
    () => computeParetoStrategies(props.scene, props.simState, props.telemetry, props.evacuation, props.parameters),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [props.scene, props.telemetry.stepCount, props.evacuation.trappedElderly, props.parameters.rainIntensityMmH],
  );

  const handleHoverStrategy = (strategy: AiStrategyOption | null) => {
    setHoveredId(strategy ? strategy.id : null);
    onPreviewPlan(strategy ? strategy.plan : null);
  };

  const handleApplyStrategy = (strategy: AiStrategyOption, alsoReplay = false) => {
    onPreviewPlan(null);
    setHoveredId(null);
    if (alsoReplay && props.telemetry.simulationTime > 3) {
      props.onLockBaseline();
    }
    props.onApplyPlan(strategy.plan);
    setAppliedId(strategy.id);
    if (alsoReplay) {
      props.onReplayIntervention();
      onClose();
    }
  };

  const handleFocusHotspot = (hs: AiRiskHotspot) => {
    props.onSetShowHotspots(true);
    props.onFocusPoint(hs.x, hs.z);
  };

  const runCommand = async (commandText: string) => {
    const trimmed = commandText.trim();
    if (!trimmed || isStreaming) return;
    streamTimersRef.current.forEach((id) => window.clearTimeout(id));
    streamTimersRef.current = [];

    const nowLabel = `T+${Math.floor(props.telemetry.simulationTime)}s`;
    const userMsg: AiCommanderMessage = {
      id: `u-${Date.now()}`,
      role: "user",
      content: trimmed,
      timestamp: nowLabel,
    };
    const response = executeAgentCommand(trimmed, props);
    const allSteps: AiToolStep[] = (response.toolSteps ?? []).map((s) => ({ ...s, status: "done" }));
    const msgId = `a-${Date.now() + 1}`;

    setIsStreaming(true);
    setInput("");

    // 先展示思考中的工具链与流式占位
    const initialAiMsg: AiCommanderMessage = {
      id: msgId,
      role: "assistant",
      content: "",
      timestamp: nowLabel,
      toolSteps: allSteps.slice(0, 1).map((s) => ({ ...s, status: "running" })),
      appliedStrategyTitle: response.appliedStrategyTitle,
      sourceMode: "physics-agent",
      streaming: true,
    };
    setMessages((prev) => [...prev.slice(-5), userMsg, initialAiMsg]);

    // 异步并行查询云函数大模型简报（不阻塞本地物理引擎的即时打字机流式输出）
    void requestAiBriefingSupplement(props, trimmed, strategies[0], cloudConfig).then((cloudResult) => {
      if (!cloudResult) return;
      setMessages((prev) =>
        prev.map((m) => {
          if (m.id !== msgId) return m;
          const nextContent =
            cloudResult.mode === "cloud-llm"
              ? `${m.content}\n\n**云端大模型深度研判（${cloudResult.model ?? "Qwen"}）：** ${cloudResult.briefing}`
              : m.content;
          return {
            ...m,
            content: nextContent,
            sourceMode: cloudResult.mode,
            toolSteps: [
              ...(m.toolSteps ?? []),
              {
                tool: cloudResult.mode === "cloud-llm" ? "qoder_cloud_llm" : "surrogate_gateway",
                detail: cloudResult.mode === "cloud-llm" ? `已同步 ${cloudResult.model ?? "LLM"} 云端推理` : "已通过 /functions/v1/app 物理代理校验",
                durationMs: 26,
                status: "done",
              },
            ],
          };
        }),
      );
    });

    // 分步点亮工具调用链动画
    allSteps.forEach((_, idx) => {
      const tId = window.setTimeout(() => {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === msgId
              ? {
                  ...m,
                  toolSteps: allSteps.slice(0, idx + 1).map((s, sIdx) => ({
                    ...s,
                    status: sIdx === idx && idx < allSteps.length - 1 ? "running" : "done",
                  })),
                }
              : m,
          ),
        );
      }, idx * 140 + 80);
      streamTimersRef.current.push(tId);
    });

    // 流畅打字机逐段立即输出（约 420ms 内完成）
    const fullContent = response.content;
    const totalLen = fullContent.length;
    const chunks = 12;
    const stepDelay = 34;
    for (let c = 1; c <= chunks; c += 1) {
      const tId = window.setTimeout(() => {
        const end = Math.min(totalLen, Math.ceil((c / chunks) * totalLen));
        const done = c === chunks;
        setMessages((prev) =>
          prev.map((m) =>
            m.id === msgId
              ? {
                  ...m,
                  content: fullContent.slice(0, end),
                  ...(done ? { toolSteps: allSteps } : {}),
                  streaming: !done,
                }
              : m,
          ),
        );
        if (done) setIsStreaming(false);
      }, allSteps.length * 140 + c * stepDelay);
      streamTimersRef.current.push(tId);
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void runCommand(input);
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.section
          className={`ai-commander-card liquid-glass ${hoveredId ? "is-previewing" : ""}`}
          role="dialog"
          aria-label="洪盾 AI 应急指挥智能体"
          initial={{ opacity: 0, y: -14, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -10, scale: 0.97 }}
          transition={{ type: "spring", stiffness: 390, damping: 32 }}
        >
          <div className="ai-header">
            <div className="ai-brand">
              <span className="ai-avatar"><Bot size={17} /></span>
              <div>
                <strong>AI 指挥官</strong>
              </div>
            </div>
            <div className="ai-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={tab === "optimizer"}
                className={tab === "optimizer" ? "active" : ""}
                onClick={() => setTab("optimizer")}
              >
                <Wand2 size={13} />寻优方案
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "hotspots"}
                className={tab === "hotspots" ? "active" : ""}
                onClick={() => setTab("hotspots")}
              >
                <Radar size={13} />病灶
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "copilot"}
                className={tab === "copilot" ? "active" : ""}
                onClick={() => setTab("copilot")}
              >
                <Terminal size={13} />对话
              </button>
            </div>
            <button type="button" className="guide-close" onClick={onClose} aria-label="关闭 AI 指挥官">
              <X size={15} />
            </button>
          </div>

          {tab === "optimizer" ? (
            <div className="ai-optimizer-body">
              <div className="ai-telemetry-strip">
                <span><Cpu size={12} />{props.scene.nursingHome.name} <strong>{props.telemetry.nursingHomeDepth.toFixed(2)}m</strong></span>
                <span>{vulnerableLabel}受困 <strong className={props.evacuation.trappedElderly > 0 ? "danger-text" : ""}>{props.evacuation.trappedElderly}</strong></span>
                <span>流速 <strong>{props.telemetry.maxVelocity.toFixed(2)} m/s</strong></span>
              </div>

              <ParetoFrontierChart
                strategies={strategies}
                hoveredId={hoveredId}
                appliedId={appliedId}
                onHover={handleHoverStrategy}
              />

              <div className="ai-strategy-list">
                {strategies.map((item) => {
                  const isApplied = appliedId === item.id;
                  const isHovered = hoveredId === item.id;
                  return (
                    <div
                      key={item.id}
                      className={`ai-strategy-card ${isApplied ? "is-applied" : ""} ${isHovered ? "is-hovered" : ""}`}
                      onMouseEnter={() => handleHoverStrategy(item)}
                      onMouseLeave={() => handleHoverStrategy(null)}
                    >
                      <div className="ai-strategy-top">
                        <span className="ai-badge">{item.badge}</span>
                        <span className="ai-preview-hint"><Eye size={11} />预演</span>
                        <span className="ai-score">评分 <strong>{item.paretoScore.toFixed(1)}</strong></span>
                      </div>
                      <h3>{item.title}</h3>
                      <p className="ai-rationale">{item.rationale}</p>

                      <div className="pareto-bars">
                        <div>
                          <span>生命 {item.safetyScore}</span>
                          <i style={{ width: `${item.safetyScore}%`, background: "#14805A" }} />
                        </div>
                        <div>
                          <span>控深 {item.depthControlScore}</span>
                          <i style={{ width: `${item.depthControlScore}%`, background: "#0A66E6" }} />
                        </div>
                        <div>
                          <span>敏捷 {item.agilityScore}</span>
                          <i style={{ width: `${item.agilityScore}%`, background: "#D97706" }} />
                        </div>
                      </div>

                      <div className="ai-metrics-row">
                        <span>截留 <strong>{item.interceptedFluxPct}%</strong></span>
                        <span>受困 <strong>{item.expectedTrappedDrop}</strong></span>
                        <span>控深 <strong>{item.expectedDepthDrop}</strong></span>
                        <span><em>{item.resourceSummary}</em></span>
                      </div>
                      <div className="ai-card-actions">
                        <button
                          type="button"
                          className="ai-apply-btn"
                          onClick={() => handleApplyStrategy(item, false)}
                        >
                          {isApplied ? <CheckCircle2 size={13} /> : <Sparkles size={13} />}
                          {isApplied ? "已部署" : "部署方案"}
                        </button>
                        {props.telemetry.simulationTime > 3 && (
                          <button
                            type="button"
                            className="ai-replay-btn"
                            onClick={() => handleApplyStrategy(item, true)}
                          >
                            <Play size={12} />部署并复演
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : tab === "hotspots" ? (
            <div className="ai-optimizer-body">
              <div className="ai-telemetry-strip">
                <span><Radar size={12} />空间病灶 ({props.hotspots.length})</span>
                <label className="hotspot-toggle">
                  <input
                    type="checkbox"
                    checked={props.showHotspots}
                    onChange={(e) => props.onSetShowHotspots(e.target.checked)}
                  />
                  <span>3D 浮标</span>
                </label>
              </div>
              <div className="ai-strategy-list">
                {props.hotspots.map((hs) => (
                  <div key={hs.id} className={`ai-strategy-card hotspot-card ${hs.severity}`}>
                    <div className="ai-strategy-top">
                      <span className={`ai-badge ${hs.severity === "critical" ? "danger" : ""}`}>
                        {hs.severity === "critical" ? "高危" : "关注"}
                      </span>
                      <span className="hotspot-coord">({hs.x.toFixed(0)}m, {hs.z.toFixed(0)}m)</span>
                    </div>
                    <h3>{hs.title}</h3>
                    <p className="ai-rationale">{hs.metric}</p>
                    <div className="ai-card-actions">
                      <button type="button" className="ai-apply-btn" onClick={() => handleFocusHotspot(hs)}>
                        <Compass size={13} />定位特写
                      </button>
                      <button
                        type="button"
                        className="ai-replay-btn"
                        onClick={() => handleApplyStrategy(strategies[0], false)}
                      >
                        <MapPin size={12} />部署最优方案
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="ai-copilot-body">
              <div className="ai-quick-chips">
                {QUICK_PROMPTS.map((chip) => {
                  const Icon = chip.icon;
                  return (
                    <button
                      key={chip.label}
                      type="button"
                      className="ai-chip"
                      onClick={() => void runCommand(chip.prompt)}
                    >
                      <Icon size={11} />
                      <span>{chip.label}</span>
                    </button>
                  );
                })}
                <button
                  type="button"
                  className={`ai-chip ${showLlmSettings ? "active" : ""}`}
                  onClick={() => setShowLlmSettings((v) => !v)}
                  title="可选接入 DashScope / 通义千问或 OpenAI 兼容密钥"
                >
                  <KeyRound size={11} />
                  <span>模型配置</span>
                </button>
              </div>

              {showLlmSettings && (
                <div className="llm-config-box">
                  <select
                    aria-label="选择大模型服务商"
                    value={llmProvider}
                    onChange={(e) => {
                      const next = e.target.value as "dashscope" | "openai" | "deepseek" | "custom";
                      setLlmProvider(next);
                      if (next === "dashscope") {
                        setCloudConfig((c) => ({ ...c, baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus" }));
                      } else if (next === "openai") {
                        setCloudConfig((c) => ({ ...c, baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" }));
                      } else if (next === "deepseek") {
                        setCloudConfig((c) => ({ ...c, baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" }));
                      } else {
                        setCloudConfig((c) => ({ ...c, baseUrl: "" }));
                      }
                    }}
                  >
                    <option value="dashscope">通义千问 DashScope</option>
                    <option value="openai">OpenAI 官方</option>
                    <option value="deepseek">DeepSeek 兼容</option>
                    <option value="custom">自定义 HTTPS 地址</option>
                  </select>
                  <input
                    type="password"
                    value={cloudConfig.apiKey ?? ""}
                    onChange={(e) => setCloudConfig((c) => ({ ...c, apiKey: e.target.value }))}
                    placeholder="API Key（可选）"
                  />
                  <input
                    type="text"
                    value={cloudConfig.model ?? "qwen-plus"}
                    onChange={(e) => setCloudConfig((c) => ({ ...c, model: e.target.value }))}
                    placeholder="模型名"
                  />
                  {llmProvider === "custom" && (
                    <input
                      className="llm-baseurl-input"
                      type="url"
                      value={cloudConfig.baseUrl ?? ""}
                      onChange={(e) => setCloudConfig((c) => ({ ...c, baseUrl: e.target.value }))}
                      placeholder="HTTPS 网关地址"
                    />
                  )}
                </div>
              )}

              <div className="ai-chat-scroll">
                {messages.map((msg) => (
                  <div key={msg.id} className={`ai-msg ${msg.role}`}>
                    <div className="ai-msg-meta">
                      <span>
                        {msg.role === "assistant" ? "AI" : "我"}
                        {msg.sourceMode && (
                          <em className={`mode-tag ${msg.sourceMode}`}>
                            {msg.sourceMode === "cloud-llm" ? "云端 LLM" : "本地引擎"}
                          </em>
                        )}
                      </span>
                      <small>{msg.timestamp}</small>
                    </div>
                    {msg.toolSteps && msg.toolSteps.length > 0 && (
                      <div className="ai-tool-trace">
                        {msg.toolSteps.map((step, sIdx) => (
                          <span key={sIdx} className={`ai-tool-pill ${step.status === "running" ? "running" : ""}`}>
                            <i>●</i>
                            <code>{step.tool}</code>
                            <span>{step.detail}</span>
                            <em>{step.status === "running" ? "…" : `${step.durationMs}ms`}</em>
                          </span>
                        ))}
                      </div>
                    )}
                    <div className="ai-msg-text">
                      {msg.content.split("\n\n").map((para, pIdx) => (
                        <p key={pIdx}>
                          {formatSimpleMarkdown(para)}
                          {msg.streaming && pIdx === msg.content.split("\n\n").length - 1 && <span className="stream-cursor" />}
                        </p>
                      ))}
                    </div>
                    {msg.appliedStrategyTitle && (
                      <div className="ai-applied-banner">
                        <ShieldAlert size={13} />已部署：{msg.appliedStrategyTitle}
                      </div>
                    )}
                  </div>
                ))}
              </div>

              <form className="ai-input-bar" onSubmit={handleSubmit}>
                <input
                  id="ai-command-input"
                  type="text"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder="输入指令，如：特大暴雨、开启断面、自动布防…"
                  aria-label="AI 指挥官自然语言指令输入"
                />
                <button type="submit" className="ai-send-btn" disabled={isStreaming} aria-label="发送指令">
                  <Send size={14} />{isStreaming ? "推演中" : "发送"}
                </button>
              </form>
            </div>
          )}
        </motion.section>
      )}
    </AnimatePresence>
  );
}
