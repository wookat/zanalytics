// zanalytics v10.0 — Unified 15-Tool Streamable HTTP MCP Server, 3 Prompts, AI Data Analyst & Weekly Briefing
import { CFG, ALL_SITES, CHECKS, MAJOR_CATS, SITE_BY_ID } from "./generated.js";
import { RateLimiter } from "./cache.js";
import { loadTraffic, loadProjectAnalytics } from "./edge.js";
import { detectV9Schema, getTelemetryDbState, queryProjectTelemetry, queryTelemetryOverview } from "./telemetry.js";
import { dispatchAlerts, lookupAllowedPing, readCachedReport, runAllChecks } from "./probes.js";
import { compareCohorts, detectAnomalies, evaluateCohort, executeSafeAnalyticsSql, inspectPersonTimeline, listCohorts, listPersons, queryEventsExplorer, queryRetentionAndLifecycle, queryUserPaths, runFunnelAnalysis } from "./analytics.js";

const aiLimiter = new RateLimiter(60_000, 15, 256);
const S = (type = "string", extra = {}) => ({ type, ...extra }), W3 = S("string", { enum: ["today", "d7", "d30"] }), W4 = S("string", { enum: ["today", "d7", "d30", "d90"] });
const obj = (properties = {}, required = []) => ({ type: "object", properties, ...(required.length ? { required } : {}), ...(!Object.keys(properties).length ? { additionalProperties: false } : {}) });

export const MCP_TOOLS = [
  ["get_global_status", "Get latest health probe status summary, P50/P95 latency, failed probes, and mainline counts.", obj()],
  ["get_traffic_overview", "Get Cloudflare Edge traffic summary, bot breakdown, top 10 countries, and top 15 sites.", obj({ win: W3 })],
  ["get_project_analytics", "Get single-project deep-dive analytics (Edge GraphQL + D1 First-Party telemetry) by project_id.", obj({ project_id: S(), win: W3, include_telemetry: S("boolean") }, ["project_id"])],
  ["get_telemetry_overview", "Get global First-Party D1 telemetry overview across all instrumented projects.", obj({ win: W3 })],
  ["list_mainlines", "List configured mainlines with registered project counts and probe counts.", obj()],
  ["ping_registered_url", "Run an on-demand live HTTP probe against an allowlisted endpoint (requires ops permission).", obj({ url: S(), method: S("string", { enum: ["GET", "POST"] }) }, ["url"])],
  ["query_events", "Explore top events, break down structured props_json keys, and inspect filtered live event stream.", obj({ project_id: S(), win: W4, event: S(), prop: S(), cohort_id: S(), limit: S("integer") })],
  ["run_funnel", "Run ordered multi-step conversion funnel (2-8 steps) with optional segment breakdown and median step duration.", obj({ project_id: S(), win: W4, window_sec: S("integer"), breakdown: S("string", { enum: ["", "device", "platform", "country", "utm_source", "referrer_host"] }), cohort_id: S(), steps: { type: "array", items: obj({ label: S(), event: S(), pathPrefix: S() }, ["event"]) } }, ["project_id", "steps"])],
  ["get_retention_and_lifecycle", "Get D0-D30 (or W0-W7) cohort retention matrix, lifecycle, and DAU/WAU/MAU stickiness.", obj({ project_id: S(), unit: S("string", { enum: ["day", "week"] }), cohort_id: S() })],
  ["get_user_paths", "Get top forward or backward page & event transition flows starting from or ending at an anchor.", obj({ project_id: S(), win: W3, direction: S("string", { enum: ["forward", "backward"] }), anchor: S(), max_steps: S("integer") }, ["project_id"])],
  ["query_cohorts", "List saved & built-in cohorts, or evaluate a cohort_id / ad-hoc rule set.", obj({ project_id: S(), cohort_id: S(), rules: S("object") })],
  ["compare_cohorts", "Compare two audience cohorts head-to-head on size, engagement, active days, devices, and top events.", obj({ cohort_a: S(), cohort_b: S(), project_id: S(), win: W3 }, ["cohort_a", "cohort_b"])],
  ["inspect_person", "Search persons directory or inspect one person's cross-project profile, traits, and event timeline.", obj({ person_id: S(), project_id: S(), kind: S("string", { enum: ["all", "identified", "anon", "hash"] }), q: S(), cohort_id: S(), limit: S("integer") })],
  ["detect_anomalies", "Compare current period vs previous equal period and flag significant spikes and drops.", obj({ project_id: S(), win: W3 })],
  ["query_analytics_sql", "Execute a strictly read-only SELECT query against telemetry_* tables (max 200 rows; ops only).", obj({ sql: S() }, ["sql"])],
].map(([name, description, inputSchema]) => ({ name, description, inputSchema }));

export const MCP_PROMPTS = [
  { name: "weekly_growth_diagnosis", description: "Run a complete weekly growth, retention, anomaly & traffic diagnosis across all active products.", arguments: [{ name: "win", description: "Window: today, d7, or d30", required: false }] },
  { name: "funnel_dropoff_audit", description: "Diagnose conversion drop-offs and top exit paths for a specific project_id.", arguments: [{ name: "project_id", description: "Target project ID (e.g. main-site)", required: true }] },
  { name: "cohort_retention_compare", description: "Compare retention and engagement between two audience cohorts.", arguments: [{ name: "cohort_a", description: "First cohort ID", required: false }, { name: "cohort_b", description: "Second cohort ID", required: false }, { name: "project_id", description: "Project scope (* for all)", required: false }] },
];

export async function executeMcpTool(tool, a = {}, env, auth, fetchImpl = fetch, ctx = null) {
  const win = ["today", "d7", "d30", "d90"].includes(a?.win) ? a.win : "d7", sw = ["today", "d7", "d30"].includes(a?.win) ? a.win : "d7";
  const w = (data, isError = data?.ok === false) => ({ data, isError });
  const handlers = {
    get_telemetry_overview: async () => w(await queryTelemetryOverview(env, sw, { ctx }), false),
    list_mainlines: async () => w({ version: CFG.version, mainlines: MAJOR_CATS.map((m) => ({ ...m, items: ALL_SITES.filter((x) => x.major === m.id).length, probes: CHECKS.filter((c) => c.group === m.id).length })), totalItems: ALL_SITES.length, totalProbes: CHECKS.length }, false),
    get_global_status: async () => { const r = (await readCachedReport(env, ctx)).report || await runAllChecks(fetchImpl); return w({ version: r.version || CFG.version, checkedAt: r.checkedAt, ok: r.ok, passed: r.passed, total: r.total, p50Ms: r.p50Ms, p95Ms: r.p95Ms, failed: r.failed || [] }, false); },
    get_traffic_overview: async () => { const tf = await loadTraffic(env, false, fetchImpl, false, ctx); if (!tf) return w({ error: "traffic_unavailable" }, true); const wd = tf.windows?.[sw]; return w({ win: sw, fetchedAt: tf.fetchedAt, zonesCovered: tf.zonesCovered, summary: wd?.summary, geoHuman: (wd?.geoHuman || []).slice(0, 10), topHosts: Object.entries(wd?.hosts || {}).map(([host, r]) => ({ host, humanVisits: r.hv || 0, totalReqs: r.tr || 0 })).sort((x, y) => y.humanVisits - x.humanVisits).slice(0, 15) }, false); },
    get_project_analytics: async () => { const pid = String(a.project_id || "").trim(), item = SITE_BY_ID[pid]; if (!item) return w({ error: "project_not_found", project_id: pid }, true); const [edge, telemetry] = await Promise.all([loadProjectAnalytics(env, item, sw, false, fetchImpl, false, ctx), a.include_telemetry !== false ? queryProjectTelemetry(env, pid, sw, { ctx }) : null]); return w({ project: { id: item.id, name: item.name, major: item.major, url: item.url, worker: item.worker }, edge, telemetry }, false); },
    ping_registered_url: async () => {
      if (!auth?.canOps) return w({ error: "ops_permission_required" }, true);
      const reg = lookupAllowedPing(a.url); if (!reg) return w({ error: "url_not_registered" }, true);
      if (String(a.method || "GET").toUpperCase() !== reg.method) return w({ error: "method_not_allowed", allowedMethod: reg.method }, true);
      const t0 = Date.now();
      try { const r = await fetchImpl(reg.url, { method: reg.method, headers: { "user-agent": `ZalizeAnalyticsMcp/${CFG.version}` }, signal: AbortSignal.timeout(10000) }); try { await r.body?.cancel(); } catch {} return w({ ok: r.status >= 200 && r.status < 400, status: r.status, ms: Date.now() - t0, url: reg.url }, false); }
      catch (e) { return w({ ok: false, status: 0, ms: Date.now() - t0, error: String(e).slice(0, 80) }, true); }
    },
    query_events: async () => w(await queryEventsExplorer(env, { projectId: a.project_id || "*", win, event: a.event || "", prop: a.prop || "", cohortId: a.cohort_id || "", limit: a.limit || 25, ctx }, auth)),
    run_funnel: async () => w(await runFunnelAnalysis(env, { projectId: a.project_id, win, windowSec: a.window_sec, breakdown: a.breakdown || "", cohortId: a.cohort_id || "", steps: a.steps }, auth, { ctx })),
    get_retention_and_lifecycle: async () => w(await queryRetentionAndLifecycle(env, { projectId: a.project_id || "*", unit: a.unit || "day", cohortId: a.cohort_id || "", ctx })),
    get_user_paths: async () => w(await queryUserPaths(env, { projectId: a.project_id, win: sw, direction: a.direction || "forward", anchor: a.anchor || "/", maxSteps: a.max_steps || 4, ctx })),
    query_cohorts: async () => { const pid = a.project_id || "*"; return a.rules ? w(await evaluateCohort(env, { id: "adhoc", name: "Ad-hoc", projectId: pid, rules: a.rules }, { projectId: pid, ctx }, auth)) : (a.cohort_id ? w(await evaluateCohort(env, a.cohort_id, { projectId: pid, ctx }, auth)) : w(await listCohorts(env, pid, { ctx }), false)); },
    compare_cohorts: async () => w(await compareCohorts(env, { cohortA: a.cohort_a, cohortB: a.cohort_b, projectId: a.project_id || "*", win: sw }, auth, { ctx })),
    inspect_person: async () => w(a.person_id ? await inspectPersonTimeline(env, a.person_id, { limit: a.limit || 50, ctx }, auth) : await listPersons(env, { projectId: a.project_id || "*", kind: a.kind || "all", q: a.q || "", cohortId: a.cohort_id || "", limit: a.limit || 25, ctx }, auth)),
    detect_anomalies: async () => w(await detectAnomalies(env, { projectId: a.project_id || "*", win: sw, ctx }), false),
    query_analytics_sql: async () => w(await executeSafeAnalyticsSql(env, a.sql || "", auth, { ctx })),
  };
  return handlers[tool] ? handlers[tool]() : null;
}

export async function handleStatusMcp(request, env, auth, fetchImpl = fetch, ctx = null) {
  const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" };
  if (request.method !== "POST") return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "POST required" } }, { status: 405, headers });
  let msg; try { msg = await request.json(); } catch { return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400, headers }); }
  const id = msg?.id ?? null, method = String(msg?.method || ""), ok = (result) => Response.json({ jsonrpc: "2.0", id, result }, { headers }), err = (code, message) => Response.json({ jsonrpc: "2.0", id, error: { code, message } }, { headers });
  if (method === "initialize") return ok({ protocolVersion: "2024-11-05", capabilities: { tools: {}, prompts: {} }, serverInfo: { name: CFG.mcpServerName, version: CFG.version } });
  if (method === "notifications/initialized" || method === "ping") return ok({});
  if (method === "tools/list") return ok({ tools: MCP_TOOLS });
  if (method === "prompts/list") return ok({ prompts: MCP_PROMPTS });
  if (method === "prompts/get") {
    const pName = String(msg?.params?.name || ""), a = msg?.params?.arguments || {}, pid = String(a.project_id || CFG.defaultProjectId || "main-site").trim();
    const texts = {
      weekly_growth_diagnosis: `Run a weekly product intelligence diagnosis (window=${a.win || "d7"}): call detect_anomalies, get_telemetry_overview, and get_retention_and_lifecycle. Highlight growth winners, spikes/drops, D1/D7 retention & DAU/MAU stickiness, and 3 concrete actions.`,
      funnel_dropoff_audit: `Audit conversion drop-offs for project_id="${pid}": call query_events, get_user_paths (forward from "/"), and run_funnel broken down by device and utm_source. Identify the biggest drop-off step and UX fixes.`,
      cohort_retention_compare: `Compare cohorts "${a.cohort_a || "identified-users"}" vs "${a.cohort_b || "mobile-visitors"}" (project_id="${a.project_id || "*"}"): call compare_cohorts and get_retention_and_lifecycle for both cohorts.`,
    };
    return texts[pName] ? ok({ description: MCP_PROMPTS.find((p) => p.name === pName)?.description || pName, messages: [{ role: "user", content: { type: "text", text: texts[pName] } }] }) : err(-32602, `Unknown prompt: ${pName}`);
  }
  if (method !== "tools/call") return err(-32601, `Unknown method: ${method}`);
  const res = await executeMcpTool(String(msg?.params?.name || ""), (msg?.params?.arguments && typeof msg.params.arguments === "object") ? msg.params.arguments : {}, env, auth, fetchImpl, ctx);
  return res ? ok({ content: [{ type: "text", text: JSON.stringify(res.data, null, 2) }], isError: Boolean(res.isError) }) : err(-32601, `Unknown tool: ${msg?.params?.name}`);
}

const AI_SYS = `You are a senior Product Data Analyst embedded inside ${CFG.brandName} (zanalytics v${CFG.version}). Rules: 1. NEVER fabricate metrics; ALWAYS call tools first. 2. Cite exact windows & sample sizes (flag <20 as low confidence). 3. Reply in concise Chinese Markdown with ### 核心结论 / ### 数据证据 / ### 归因与可执行建议.`;
const previewTool = (d) => !d || typeof d !== "object" ? "empty" : d.error ? `error:${d.error}` : d.summary?.uv != null ? `uv=${d.summary.uv},pv=${d.summary.pageviews ?? "-"}` : d.stickiness ? `DAU=${d.stickiness.dau},MAU=${d.stickiness.mau}` : Array.isArray(d.steps) ? `conv=${d.overallConvPct}%` : Array.isArray(d.anomalies) ? `anomalies=${d.anomalies.length}` : d.count != null ? `cohort=${d.count}` : d.rowCount != null ? `rows=${d.rowCount}` : JSON.stringify(d).slice(0, 80);

async function persistInsight(env, { kind, projectId = "*", title, summaryMd, evidence = {} }) {
  if (!env?.TELEMETRY_DB || !(await detectV9Schema(env.TELEMETRY_DB))) return 0;
  try {
    const r = await env.TELEMETRY_DB.prepare("INSERT INTO telemetry_insights (kind, project_id, title, summary_md, evidence_json, created_at) VALUES (?, ?, ?, ?, ?, ?)").bind(kind, projectId, String(title || "AI 分析记录").slice(0, 140), String(summaryMd || "").slice(0, 16000), JSON.stringify(evidence).slice(0, 8000), Math.floor(Date.now() / 1000)).run();
    getTelemetryDbState(env.TELEMETRY_DB).swr.invalidate("ins:"); return Number(r?.meta?.last_row_id) || 0;
  } catch { return 0; }
}
export async function listInsights(env, limit = 20, opts = {}) {
  if (!env?.TELEMETRY_DB || !(await detectV9Schema(env.TELEMETRY_DB))) return { ok: true, available: false, insights: [] };
  const cap = Math.min(50, Math.max(1, Number(limit) || 20));
  const run = async () => ({ ok: true, available: true, insights: ((await env.TELEMETRY_DB.prepare("SELECT * FROM telemetry_insights ORDER BY created_at DESC LIMIT ?").bind(cap).all())?.results || []).map((r) => ({ id: r.id, kind: r.kind, projectId: r.project_id || "*", title: r.title, summaryMd: r.summary_md, evidence: (() => { try { return JSON.parse(r.evidence_json || "{}"); } catch { return {}; } })(), createdAt: +r.created_at || 0 })) });
  if (opts?.bypassCache) return run();
  const { value, entry, tier } = await getTelemetryDbState(env.TELEMETRY_DB).swr.wrap(`ins:${cap}`, 15_000, 120_000, run, opts?.ctx);
  if (opts?.meta) { opts.meta.tier = tier; opts.meta.entry = entry; }
  return value;
}

export async function runAiAnalysis(env, body = {}, auth = null, fetchImpl = fetch, ctx = null) {
  const rl = aiLimiter.check(auth?.email || auth?.mode || "anon"); if (!rl.allowed) return { ok: false, status: 429, error: "rate_limited", retryAfterSec: rl.retryAfterSec };
  const question = String(body?.question || "").trim().slice(0, 1200); if (!question) return { ok: false, status: 400, error: "question_required" };
  const projectId = String(body?.projectId || body?.project_id || "*").trim() || "*", win = ["today", "d7", "d30"].includes(body?.win) ? body.win : "d7", wantSave = Boolean(body?.save);
  if (wantSave && !auth?.canOps) return { ok: false, status: 403, error: "ops_permission_required" };
  const apiBase = String(env?.AI_API_BASE || "").trim().replace(/\/+$/, ""), apiKey = String(env?.AI_API_KEY || "").trim(), model = String(env?.AI_MODEL || "deepseek-chat").trim(), hasWorkersAi = Boolean(env?.AI && typeof env.AI.run === "function");
  if ((!apiBase || !apiKey) && !hasWorkersAi) return { ok: true, configured: false, model: "", toolTrace: [], answerMd: `### 尚未配置内置 AI 模型网关\n\n未设置 \`AI_API_BASE\` 与 \`AI_API_KEY\`。可直接将 Antigravity / Claude / Cursor 连接至 \`POST ${CFG.canonicalOrigin}/mcp\` 使用全部 15 个分析工具，或在 Wrangler 配置 \`AI_API_BASE\` / \`AI_MODEL\` 并写入 \`AI_API_KEY\` 密钥。` };
  const deny = new Set(["ping_registered_url", ...(auth?.canOps ? [] : ["query_analytics_sql"])]);
  const tools = MCP_TOOLS.filter((t) => !deny.has(t.name)).map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } }));
  const prior = Array.isArray(body?.messages) ? body.messages.slice(-6).filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string").map((m) => ({ role: m.role, content: m.content.slice(0, 2000) })) : [];
  const messages = [{ role: "system", content: `${AI_SYS}\nScope: project_id=${projectId}, win=${win}, utc=${new Date().toISOString()}` }, ...prior, { role: "user", content: question }];
  const toolTrace = [], deadline = Date.now() + 24000; let usedCalls = 0, finalText = "", usedModel = model;

  for (let round = 0; round < 4 && Date.now() <= deadline; round++) {
    let msg = null;
    if (apiBase && apiKey) {
      try {
        const resp = await fetchImpl(`${apiBase}/chat/completions`, { method: "POST", headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" }, body: JSON.stringify({ model, messages, tools, tool_choice: round < 3 ? "auto" : "none", temperature: 0.2 }), signal: AbortSignal.timeout(Math.max(4000, deadline - Date.now())) });
        if (!resp.ok) return { ok: false, status: 502, error: `llm_http_${resp.status}`, toolTrace };
        const j = await resp.json(); usedModel = j?.model || model; msg = j?.choices?.[0]?.message || null;
      } catch (e) { return { ok: false, status: 502, error: String(e?.message || e).slice(0, 120), toolTrace }; }
    } else if (hasWorkersAi) {
      const [ov, anom] = await Promise.all([queryTelemetryOverview(env, win), detectAnomalies(env, { projectId, win })]);
      toolTrace.push({ tool: "get_telemetry_overview", args: { win }, ms: 1, preview: previewTool(ov) }, { tool: "detect_anomalies", args: { project_id: projectId, win }, ms: 1, preview: previewTool(anom) });
      usedModel = String(env?.AI_WORKERS_MODEL || "@cf/meta/llama-3.1-8b-instruct");
      finalText = String((await env.AI.run(usedModel, { messages: [...messages, { role: "system", content: `Evidence:\n${JSON.stringify({ ov: ov.summary, anom }).slice(0, 6000)}` }] }))?.response || "").trim(); break;
    }
    if (!msg) break;
    const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
    if (!calls.length) { finalText = String(msg.content || "").trim(); break; }
    messages.push({ role: "assistant", content: msg.content || null, tool_calls: calls });
    for (const tc of calls) {
      if (usedCalls >= 8) break; usedCalls++;
      const tName = String(tc?.function?.name || ""); let tArgs = {}; try { tArgs = JSON.parse(tc?.function?.arguments || "{}"); } catch {}
      const t0 = performance.now(), res = await executeMcpTool(tName, tArgs, env, auth, fetchImpl, ctx), payload = res ? res.data : { error: `unknown_tool:${tName}` };
      toolTrace.push({ tool: tName, args: tArgs, ms: Number((performance.now() - t0).toFixed(1)), preview: previewTool(payload) });
      messages.push({ role: "tool", tool_call_id: tc.id || `tc_${usedCalls}`, content: JSON.stringify(payload).slice(0, 6000) });
    }
  }
  if (!finalText) finalText = "已完成数据拉取，但模型未返回正文结论，请查看下方工具调用证据链或重试。";
  const savedId = wantSave ? await persistInsight(env, { kind: "adhoc_qa", projectId, title: question.slice(0, 80), summaryMd: finalText, evidence: { win, model: usedModel, toolTrace } }) : 0;
  return { ok: true, configured: true, model: usedModel, answerMd: finalText, toolTrace, savedId };
}

export async function generateWeeklyBriefing(env, opts = {}, fetchImpl = fetch) {
  const projectId = String(opts.projectId || "*").trim() || "*", win = ["today", "d7", "d30"].includes(opts.win) ? opts.win : "d7";
  const [ov, anom, ret, repWrap] = await Promise.all([queryTelemetryOverview(env, win), detectAnomalies(env, { projectId, win }), queryRetentionAndLifecycle(env, { projectId, unit: "day" }), readCachedReport(env)]);
  const rep = repWrap?.report, dateStr = new Date().toISOString().slice(0, 10), title = `${CFG.brandName} 产品数据周报 (${dateStr})`, st = ret.stickiness || { dau: 0, wau: 0, mau: 0, dauMauPct: 0 };
  const topLines = (ov.projects || []).slice(0, 6).map((p, i) => `${i + 1}. **${p.name}** (\`${p.projectId}\`)：UV ${p.uv} · PV ${p.pageviews} · 事件 ${p.customEvents} · 平均停留 ${p.avgDurationSec}s`);
  const anomLines = (anom.anomalies || []).slice(0, 5).map((a) => `- [${a.direction === "spike" ? "上升" : "下降"} ${a.deltaPct}%] ${a.label}：本期 ${a.current} vs 上期 ${a.previous}`);
  let summaryMd = [`### ${title}`, `- **整体流量（近 7 天）**：去重用户 **${ov.summary?.uv || 0}**（环比 ${anom.deltas?.uvPct >= 0 ? "+" : ""}${anom.deltas?.uvPct || 0}%）· PV **${ov.summary?.pageviews || 0}** · 转化事件 **${ov.summary?.customEvents || 0}** · 活跃项目 **${ov.summary?.activeProjects || 0}**`, `- **黏性与留存**：DAU **${st.dau}** / WAU **${st.wau}** / MAU **${st.mau}**（DAU/MAU **${st.dauMauPct}%**）`, rep ? `- **系统健康探针**：通过 **${rep.passed}/${rep.total}**（P50 ${rep.p50Ms}ms / P95 ${rep.p95Ms}ms）` : "", "", "#### 活跃项目 Top 排行", ...(topLines.length ? topLines : ["- 当前窗口暂无项目埋点上报"]), "", "#### 周期异动监测（≥25% 波动）", ...(anomLines.length ? anomLines : ["- 本周期未检测到显著异常波动"])].filter((x) => x != null).join("\n");
  const apiBase = String(env?.AI_API_BASE || "").trim().replace(/\/+$/, ""), apiKey = String(env?.AI_API_KEY || "").trim();
  if (apiBase && apiKey && opts.useLlm !== false) {
    try { const resp = await fetchImpl(`${apiBase}/chat/completions`, { method: "POST", headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" }, body: JSON.stringify({ model: String(env?.AI_MODEL || "deepseek-chat"), temperature: 0.2, messages: [{ role: "system", content: "基于真实周报草稿提炼 3 条具体可执行的下周增长建议，保持简洁中文 Markdown，不要编造数据。" }, { role: "user", content: summaryMd }] }), signal: AbortSignal.timeout(12000) }); if (resp.ok) { const extra = String((await resp.json())?.choices?.[0]?.message?.content || "").trim(); if (extra) summaryMd += `\n\n#### AI 增长建议\n${extra}`; } } catch {}
  }
  const evidence = { win, uv: ov.summary?.uv || 0, pv: ov.summary?.pageviews || 0, stickiness: st, anomalyCount: (anom.anomalies || []).length };
  const id = await persistInsight(env, { kind: "weekly_briefing", projectId, title, summaryMd, evidence });
  let dispatched = [];
  if (opts.dispatch && (env?.ZMAIL_API_KEY || env?.RESEND_API_KEY || env?.ALERT_WEBHOOK_URL)) dispatched = (await dispatchAlerts(env, { passed: rep?.passed ?? 0, total: rep?.total ?? 0, utcDate: dateStr, failed: [], customTitle: title, customBody: summaryMd }, [], []))?.sent || [];
  return { ok: true, id, title, summaryMd, evidence, dispatched };
}
