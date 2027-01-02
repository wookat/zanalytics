// zanalytics v9.0 — Grounded AI Data Analyst (Multi-Turn Tool Loop) & Weekly Intelligence Briefing
import { CFG } from "./generated.js";
import { RateLimiter } from "./cache.js";
import { detectV9Schema, queryTelemetryOverview } from "./telemetry.js";
import { detectAnomalies, queryRetentionAndLifecycle } from "./analytics.js";
import { dispatchAlerts, readCachedReport } from "./probes.js";
import { executeMcpTool, MCP_TOOLS } from "./mcp.js";

const aiLimiter = new RateLimiter(60_000, 15, 256);

const AI_SYSTEM_PROMPT = `You are a senior Product Data Analyst embedded inside ${CFG.brandName} (zanalytics v${CFG.version}).
Rules:
1. NEVER fabricate, guess, or extrapolate metrics. ALWAYS call the provided analytical tools first to gather real D1 / Edge / Probe evidence.
2. State exact time windows, sample sizes, and definitions (UV vs PV vs Edge visits). If sample size is small (< 20), explicitly note low statistical confidence.
3. Structure answers cleanly in Chinese Markdown (or match user language) with:
   - ### 核心结论
   - ### 数据证据（列清具体数值与对比）
   - ### 归因与可执行建议（2–3 条具体动作）`;

function selectAiTools(canOps) {
  const deny = new Set(["ping_registered_url", ...(canOps ? [] : ["query_analytics_sql"])]);
  return MCP_TOOLS.filter((t) => !deny.has(t.name)).map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description, parameters: t.inputSchema },
  }));
}

function summarizeToolResult(data) {
  if (!data || typeof data !== "object") return "empty";
  if (data.error) return `error: ${data.error}`;
  if (data.summary?.uv != null) return `uv=${data.summary.uv}, pv=${data.summary.pageviews ?? "-"}, ev=${data.summary.customEvents ?? "-"}`;
  if (data.stickiness) return `DAU=${data.stickiness.dau}, WAU=${data.stickiness.wau}, MAU=${data.stickiness.mau}, cohorts=${data.matrix?.length || 0}`;
  if (Array.isArray(data.steps)) return `overall=${data.overallConvPct}%, steps=${data.steps.map((s) => s.users).join("→")}`;
  if (Array.isArray(data.anomalies)) return `uv=${data.current?.uv}, delta=${data.deltas?.uvPct}%, anomalies=${data.anomalies.length}`;
  if (Array.isArray(data.events)) return `events=${data.events.length}, stream=${data.stream?.length || 0}`;
  if (Array.isArray(data.edges)) return `edges=${data.edges.length}`;
  if (data.count != null) return `cohort_size=${data.count}`;
  if (data.rowCount != null) return `rows=${data.rowCount}`;
  return JSON.stringify(data).slice(0, 90);
}

async function persistInsight(env, { kind, projectId = "*", title, summaryMd, evidence = {} }) {
  if (!env?.TELEMETRY_DB || !(await detectV9Schema(env.TELEMETRY_DB))) return 0;
  try {
    const nowSec = Math.floor(Date.now() / 1000);
    const res = await env.TELEMETRY_DB.prepare(
      "INSERT INTO telemetry_insights (kind, project_id, title, summary_md, evidence_json, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    ).bind(kind, projectId, String(title || "AI 分析记录").slice(0, 140), String(summaryMd || "").slice(0, 16000), JSON.stringify(evidence).slice(0, 8000), nowSec).run();
    return Number(res?.meta?.last_row_id) || 0;
  } catch { return 0; }
}

export async function listInsights(env, limit = 20) {
  if (!env?.TELEMETRY_DB || !(await detectV9Schema(env.TELEMETRY_DB))) return { ok: true, available: false, insights: [] };
  const cap = Math.min(50, Math.max(1, Number(limit) || 20));
  const rows = (await env.TELEMETRY_DB.prepare("SELECT * FROM telemetry_insights ORDER BY created_at DESC LIMIT ?").bind(cap).all())?.results || [];
  return {
    ok: true, available: true,
    insights: rows.map((r) => ({
      id: r.id, kind: r.kind, projectId: r.project_id || "*", title: r.title,
      summaryMd: r.summary_md,
      evidence: (() => { try { return JSON.parse(r.evidence_json || "{}"); } catch { return {}; } })(),
      createdAt: +r.created_at || 0,
    })),
  };
}

export async function runAiAnalysis(env, body = {}, auth = null, fetchImpl = fetch) {
  const clientKey = auth?.email || auth?.mode || "anon";
  const rl = aiLimiter.check(clientKey);
  if (!rl.allowed) return { ok: false, status: 429, error: "rate_limited", retryAfterSec: rl.retryAfterSec };

  const question = String(body?.question || "").trim().slice(0, 1200);
  if (!question) return { ok: false, status: 400, error: "question_required" };
  const projectId = String(body?.projectId || body?.project_id || "*").trim() || "*";
  const win = ["today", "d7", "d30"].includes(body?.win) ? body.win : "d7";
  const wantSave = Boolean(body?.save);
  if (wantSave && !auth?.canOps) return { ok: false, status: 403, error: "ops_permission_required" };

  const apiBase = String(env?.AI_API_BASE || "").trim().replace(/\/+$/, "");
  const apiKey = String(env?.AI_API_KEY || "").trim();
  const model = String(env?.AI_MODEL || "deepseek-chat").trim();
  const hasWorkersAi = Boolean(env?.AI && typeof env.AI.run === "function");

  if (!apiBase || !apiKey) {
    if (!hasWorkersAi) {
      return {
        ok: true, configured: false, model: "", toolTrace: [],
        answerMd: `### 尚未配置内置 AI 模型网关\n\n当前部署未设置 \`AI_API_BASE\` 与 \`AI_API_KEY\`（或 Cloudflare Workers AI 绑定）。你有两种方式立即启用 AI 数据分析：\n\n1. **通过 MCP 接入外部 Agent（推荐，零额外密钥）**：前往「SDK 与 MCP 接入」复制 \`POST ${CFG.canonicalOrigin}/mcp\` 配置到 Antigravity / Claude / Cursor，即可直接调用全部 15 个分析工具。\n2. **启用控制台内置 AI 问数**：在 Wrangler 配置变量 \`AI_API_BASE\`（任意 OpenAI 兼容网关）、\`AI_MODEL\`，并执行 \`npx wrangler secret put AI_API_KEY\`。`,
      };
    }
  }

  const tools = selectAiTools(Boolean(auth?.canOps));
  const prior = Array.isArray(body?.messages)
    ? body.messages.slice(-6).filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string").map((m) => ({ role: m.role, content: m.content.slice(0, 2000) }))
    : [];
  const messages = [
    { role: "system", content: `${AI_SYSTEM_PROMPT}\nContext scope: project_id=${projectId}, default_window=${win}, utc_now=${new Date().toISOString()}` },
    ...prior,
    { role: "user", content: question },
  ];

  const toolTrace = [];
  const deadline = Date.now() + 24000;
  let usedCalls = 0, finalText = "", usedModel = model;

  for (let round = 0; round < 4; round++) {
    if (Date.now() > deadline) break;
    let assistantMsg = null;
    if (apiBase && apiKey) {
      try {
        const resp = await fetchImpl(`${apiBase}/chat/completions`, {
          method: "POST",
          headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
          body: JSON.stringify({ model, messages, tools, tool_choice: round < 3 ? "auto" : "none", temperature: 0.2 }),
          signal: AbortSignal.timeout(Math.max(4000, deadline - Date.now())),
        });
        if (!resp.ok) return { ok: false, status: 502, error: `llm_http_${resp.status}`, toolTrace };
        const json = await resp.json();
        usedModel = json?.model || model;
        assistantMsg = json?.choices?.[0]?.message || null;
      } catch (e) {
        return { ok: false, status: 502, error: String(e?.message || e).slice(0, 120), toolTrace };
      }
    } else if (hasWorkersAi) {
      // Lightweight fallback using Workers AI with pre-fetched overview + anomalies context
      const [ov, anom] = await Promise.all([queryTelemetryOverview(env, win), detectAnomalies(env, { projectId, win })]);
      toolTrace.push({ tool: "get_telemetry_overview", args: { win }, ms: 1, preview: summarizeToolResult(ov) });
      toolTrace.push({ tool: "detect_anomalies", args: { project_id: projectId, win }, ms: 1, preview: summarizeToolResult(anom) });
      const wModel = String(env?.AI_WORKERS_MODEL || "@cf/meta/llama-3.1-8b-instruct");
      const out = await env.AI.run(wModel, { messages: [...messages, { role: "system", content: `Evidence JSON:\n${JSON.stringify({ ov: ov.summary, projects: (ov.projects || []).slice(0, 8), anom }).slice(0, 6000)}` }] });
      finalText = String(out?.response || "").trim();
      usedModel = wModel;
      break;
    }

    if (!assistantMsg) break;
    const calls = Array.isArray(assistantMsg.tool_calls) ? assistantMsg.tool_calls : [];
    if (!calls.length) {
      finalText = String(assistantMsg.content || "").trim();
      break;
    }
    messages.push({ role: "assistant", content: assistantMsg.content || null, tool_calls: calls });
    for (const tc of calls) {
      if (usedCalls >= 8) break;
      usedCalls++;
      const tName = String(tc?.function?.name || "");
      let tArgs = {};
      try { tArgs = JSON.parse(tc?.function?.arguments || "{}"); } catch {}
      const t0 = performance.now();
      const res = await executeMcpTool(tName, tArgs, env, auth, fetchImpl);
      const ms = Number((performance.now() - t0).toFixed(1));
      const payload = res ? res.data : { error: `unknown_tool:${tName}` };
      toolTrace.push({ tool: tName, args: tArgs, ms, preview: summarizeToolResult(payload) });
      messages.push({ role: "tool", tool_call_id: tc.id || `tc_${usedCalls}`, content: JSON.stringify(payload).slice(0, 6000) });
    }
  }

  if (!finalText) finalText = "已完成数据拉取，但模型未返回正文结论，请查看下方工具调用证据链或重试。";
  let savedId = 0;
  if (wantSave) {
    savedId = await persistInsight(env, { kind: "adhoc_qa", projectId, title: question.slice(0, 80), summaryMd: finalText, evidence: { win, model: usedModel, toolTrace } });
  }
  return { ok: true, configured: true, model: usedModel, answerMd: finalText, toolTrace, savedId };
}

export async function generateWeeklyBriefing(env, opts = {}, fetchImpl = fetch) {
  const projectId = String(opts.projectId || "*").trim() || "*";
  const win = ["today", "d7", "d30"].includes(opts.win) ? opts.win : "d7";
  const [ov, anom, ret, repWrap] = await Promise.all([
    queryTelemetryOverview(env, win),
    detectAnomalies(env, { projectId, win }),
    queryRetentionAndLifecycle(env, { projectId, unit: "day" }),
    readCachedReport(env),
  ]);
  const rep = repWrap?.report;
  const dateStr = new Date().toISOString().slice(0, 10);
  const title = `${CFG.brandName} 产品数据周报 (${dateStr})`;
  const topProjLines = (ov.projects || []).slice(0, 6).map((p, i) => `${i + 1}. **${p.name}** (\`${p.projectId}\`)：UV ${p.uv} · PV ${p.pageviews} · 事件 ${p.customEvents} · 平均停留 ${p.avgDurationSec}s`);
  const anomLines = (anom.anomalies || []).slice(0, 5).map((a) => `- [${a.direction === "spike" ? "上升" : "下降"} ${a.deltaPct}%] ${a.label}：本期 ${a.current} vs 上期 ${a.previous}`);
  const st = ret.stickiness || { dau: 0, wau: 0, mau: 0, dauMauPct: 0 };

  let summaryMd = [
    `### ${title}`,
    `- **整体流量（近 7 天）**：去重用户 **${ov.summary?.uv || 0}**（环比 ${anom.deltas?.uvPct >= 0 ? "+" : ""}${anom.deltas?.uvPct || 0}%）· PV **${ov.summary?.pageviews || 0}** · 转化事件 **${ov.summary?.customEvents || 0}** · 活跃项目 **${ov.summary?.activeProjects || 0}**`,
    `- **黏性与留存**：DAU **${st.dau}** / WAU **${st.wau}** / MAU **${st.mau}**（DAU/MAU **${st.dauMauPct}%**）`,
    rep ? `- **系统健康探针**：通过 **${rep.passed}/${rep.total}**（P50 ${rep.p50Ms}ms / P95 ${rep.p95Ms}ms）` : "",
    "",
    "#### 活跃项目 Top 排行",
    ...(topProjLines.length ? topProjLines : ["- 当前窗口暂无项目埋点上报"]),
    "",
    "#### 周期异动监测（≥25% 波动）",
    ...(anomLines.length ? anomLines : ["- 本周期未检测到显著异常波动"]),
  ].filter((x) => x !== null && x !== undefined).join("\n");

  // Optionally enrich with LLM synthesis if configured
  const apiBase = String(env?.AI_API_BASE || "").trim().replace(/\/+$/, "");
  const apiKey = String(env?.AI_API_KEY || "").trim();
  if (apiBase && apiKey && opts.useLlm !== false) {
    try {
      const resp = await fetchImpl(`${apiBase}/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: String(env?.AI_MODEL || "deepseek-chat"),
          temperature: 0.2,
          messages: [
            { role: "system", content: "你是产品增长与数据分析总监。基于给定真实周报草稿，提炼 3 条具体、可执行的下周优化建议，保持简洁中文 Markdown，不要编造数据。" },
            { role: "user", content: summaryMd },
          ],
        }),
        signal: AbortSignal.timeout(12000),
      });
      if (resp.ok) {
        const j = await resp.json();
        const extra = String(j?.choices?.[0]?.message?.content || "").trim();
        if (extra) summaryMd += `\n\n#### AI 增长建议\n${extra}`;
      }
    } catch {}
  }

  const evidence = { win, uv: ov.summary?.uv || 0, pv: ov.summary?.pageviews || 0, stickiness: st, anomalyCount: (anom.anomalies || []).length };
  const id = await persistInsight(env, { kind: "weekly_briefing", projectId, title, summaryMd, evidence });

  let dispatched = [];
  if (opts.dispatch && (env?.ZMAIL_API_KEY || env?.RESEND_API_KEY || env?.ALERT_WEBHOOK_URL)) {
    const out = await dispatchAlerts(env, { passed: rep?.passed ?? 0, total: rep?.total ?? 0, utcDate: dateStr, failed: [], customTitle: title, customBody: summaryMd }, [], []);
    dispatched = out?.sent || [];
  }
  return { ok: true, id, title, summaryMd, evidence, dispatched };
}
