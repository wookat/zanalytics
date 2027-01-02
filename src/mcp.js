// zanalytics v9.0 — 15-Tool Streamable HTTP MCP Server + 3 Analyst Playbook Prompts
import { CFG, ALL_SITES, CHECKS, MAJOR_CATS, SITE_BY_ID } from "./generated.js";
import { loadTraffic, loadProjectAnalytics } from "./edge.js";
import { queryProjectTelemetry, queryTelemetryOverview } from "./telemetry.js";
import { readCachedReport, runAllChecks, lookupAllowedPing } from "./probes.js";
import { compareCohorts, evaluateCohort, inspectPersonTimeline, listCohorts, listPersons } from "./cohorts.js";
import {
  detectAnomalies, executeSafeAnalyticsSql, queryEventsExplorer,
  queryRetentionAndLifecycle, queryUserPaths, runFunnelAnalysis,
} from "./analytics.js";

export const MCP_TOOLS = [
  { name: "get_global_status", description: "Get latest health probe status summary, P50/P95 latency, failed probes, and mainline counts.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "get_traffic_overview", description: "Get Cloudflare Edge traffic summary, bot breakdown, top 10 countries, and top 15 sites.", inputSchema: { type: "object", properties: { win: { type: "string", enum: ["today", "d7", "d30"] } } } },
  { name: "get_project_analytics", description: "Get single-project deep-dive analytics (Edge GraphQL + D1 First-Party telemetry) by project_id.", inputSchema: { type: "object", required: ["project_id"], properties: { project_id: { type: "string" }, win: { type: "string", enum: ["today", "d7", "d30"] }, include_telemetry: { type: "boolean" } } } },
  { name: "get_telemetry_overview", description: "Get global First-Party D1 telemetry overview across all instrumented projects.", inputSchema: { type: "object", properties: { win: { type: "string", enum: ["today", "d7", "d30"] } } } },
  { name: "list_mainlines", description: "List configured mainlines with registered project counts and probe counts.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "ping_registered_url", description: "Run an on-demand live HTTP probe against an allowlisted endpoint (requires ops permission).", inputSchema: { type: "object", required: ["url"], properties: { url: { type: "string" }, method: { type: "string", enum: ["GET", "POST"] } } } },
  { name: "query_events", description: "Explore top events, break down structured props_json keys, and inspect filtered live event stream.", inputSchema: { type: "object", properties: { project_id: { type: "string" }, win: { type: "string", enum: ["today", "d7", "d30", "d90"] }, event: { type: "string" }, prop: { type: "string" }, cohort_id: { type: "string" }, limit: { type: "integer" } } } },
  { name: "run_funnel", description: "Run ordered multi-step conversion funnel (2-8 steps) with optional segment breakdown and median step duration.", inputSchema: { type: "object", required: ["project_id", "steps"], properties: { project_id: { type: "string" }, win: { type: "string", enum: ["today", "d7", "d30", "d90"] }, window_sec: { type: "integer" }, breakdown: { type: "string", enum: ["", "device", "platform", "country", "utm_source", "referrer_host"] }, cohort_id: { type: "string" }, steps: { type: "array", items: { type: "object", properties: { label: { type: "string" }, event: { type: "string" }, pathPrefix: { type: "string" } }, required: ["event"] } } } } },
  { name: "get_retention_and_lifecycle", description: "Get D0/D1/D2/D3/D7/D14/D30 (or weekly W0-W7) cohort retention matrix, New/Retained/Resurrected/Dormant lifecycle, and DAU/WAU/MAU stickiness.", inputSchema: { type: "object", properties: { project_id: { type: "string" }, unit: { type: "string", enum: ["day", "week"] }, cohort_id: { type: "string" } } } },
  { name: "get_user_paths", description: "Get top forward or backward page & event transition flows starting from or ending at an anchor path/event.", inputSchema: { type: "object", required: ["project_id"], properties: { project_id: { type: "string" }, win: { type: "string", enum: ["today", "d7", "d30"] }, direction: { type: "string", enum: ["forward", "backward"] }, anchor: { type: "string" }, max_steps: { type: "integer" } } } },
  { name: "query_cohorts", description: "List saved & built-in audience cohorts, or evaluate a specific cohort_id / ad-hoc rule set to inspect audience size and profile breakdown.", inputSchema: { type: "object", properties: { project_id: { type: "string" }, cohort_id: { type: "string" }, rules: { type: "object" } } } },
  { name: "compare_cohorts", description: "Compare two audience cohorts head-to-head on size, engagement, active days, devices, and top conversion events.", inputSchema: { type: "object", required: ["cohort_a", "cohort_b"], properties: { cohort_a: { type: "string" }, cohort_b: { type: "string" }, project_id: { type: "string" }, win: { type: "string", enum: ["today", "d7", "d30"] } } } },
  { name: "inspect_person", description: "Search persons directory or inspect one person's cross-project profile, traits, daily activity, and ordered event timeline.", inputSchema: { type: "object", properties: { person_id: { type: "string" }, project_id: { type: "string" }, kind: { type: "string", enum: ["all", "identified", "anon", "hash"] }, q: { type: "string" }, cohort_id: { type: "string" }, limit: { type: "integer" } } } },
  { name: "detect_anomalies", description: "Compare current period vs previous equal period (DoD/WoW/MoM) and flag significant metric or per-project spikes and drops.", inputSchema: { type: "object", properties: { project_id: { type: "string" }, win: { type: "string", enum: ["today", "d7", "d30"] } } } },
  { name: "query_analytics_sql", description: "Execute a strictly read-only SELECT query against telemetry_* tables (max 200 rows; requires ops permission).", inputSchema: { type: "object", required: ["sql"], properties: { sql: { type: "string" } } } },
];

export const MCP_PROMPTS = [
  {
    name: "weekly_growth_diagnosis",
    description: "Run a complete weekly growth, retention, anomaly & traffic diagnosis across all active products.",
    arguments: [{ name: "win", description: "Window: today, d7, or d30 (default d7)", required: false }],
  },
  {
    name: "funnel_dropoff_audit",
    description: "Diagnose conversion drop-offs and top exit paths for a specific project_id.",
    arguments: [{ name: "project_id", description: "Target project ID (e.g. main-site)", required: true }],
  },
  {
    name: "cohort_retention_compare",
    description: "Compare retention and engagement between two audience cohorts (e.g. identified-users vs mobile-visitors).",
    arguments: [
      { name: "cohort_a", description: "First cohort ID", required: false },
      { name: "cohort_b", description: "Second cohort ID", required: false },
      { name: "project_id", description: "Optional project scope (* for all)", required: false },
    ],
  },
];

export async function executeMcpTool(tool, args, env, auth, fetchImpl = fetch) {
  const win = ["today", "d7", "d30", "d90"].includes(args?.win) ? args.win : "d7";
  const shortWin = ["today", "d7", "d30"].includes(args?.win) ? args.win : "d7";

  if (tool === "get_telemetry_overview") return { data: await queryTelemetryOverview(env, shortWin) };
  if (tool === "list_mainlines") {
    return { data: { version: CFG.version, mainlines: MAJOR_CATS.map((m) => ({ ...m, items: ALL_SITES.filter((x) => x.major === m.id).length, probes: CHECKS.filter((c) => c.group === m.id).length })), totalItems: ALL_SITES.length, totalProbes: CHECKS.length } };
  }
  if (tool === "get_global_status") {
    const rep = (await readCachedReport(env)).report || await runAllChecks(fetchImpl);
    return { data: { version: rep.version || CFG.version, checkedAt: rep.checkedAt, ok: rep.ok, passed: rep.passed, total: rep.total, p50Ms: rep.p50Ms, p95Ms: rep.p95Ms, failed: rep.failed || [] } };
  }
  if (tool === "get_traffic_overview") {
    const tf = await loadTraffic(env, false, fetchImpl, false);
    if (!tf) return { data: { error: "traffic_unavailable" }, isError: true };
    const w = tf.windows?.[shortWin];
    const topHosts = Object.entries(w?.hosts || {}).map(([host, r]) => ({ host, humanVisits: r.hv || 0, totalReqs: r.tr || 0 })).sort((a, b) => b.humanVisits - a.humanVisits).slice(0, 15);
    return { data: { win: shortWin, fetchedAt: tf.fetchedAt, zonesCovered: tf.zonesCovered, summary: w?.summary, geoHuman: (w?.geoHuman || []).slice(0, 10), topHosts } };
  }
  if (tool === "get_project_analytics") {
    const pid = String(args.project_id || "").trim(), item = SITE_BY_ID[pid];
    if (!item) return { data: { error: "project_not_found", project_id: pid }, isError: true };
    const [edge, telemetry] = await Promise.all([
      loadProjectAnalytics(env, item, shortWin, false, fetchImpl, false),
      args.include_telemetry !== false ? queryProjectTelemetry(env, pid, shortWin) : Promise.resolve(null),
    ]);
    return { data: { project: { id: item.id, name: item.name, major: item.major, url: item.url, worker: item.worker }, edge, telemetry } };
  }
  if (tool === "ping_registered_url") {
    if (!auth?.canOps) return { data: { error: "ops_permission_required" }, isError: true };
    const reg = lookupAllowedPing(args.url);
    if (!reg) return { data: { error: "url_not_registered" }, isError: true };
    if (String(args.method || "GET").toUpperCase() !== reg.method) return { data: { error: "method_not_allowed", allowedMethod: reg.method }, isError: true };
    const t0 = Date.now();
    try {
      const r = await fetchImpl(reg.url, { method: reg.method, headers: { "user-agent": "ZalizeAnalyticsMcp/9.0" }, signal: AbortSignal.timeout(10000) });
      try { await r.body?.cancel(); } catch {}
      return { data: { ok: r.status >= 200 && r.status < 400, status: r.status, ms: Date.now() - t0, url: reg.url } };
    } catch (e) { return { data: { ok: false, status: 0, ms: Date.now() - t0, error: String(e).slice(0, 80) }, isError: true }; }
  }
  if (tool === "query_events") {
    const res = await queryEventsExplorer(env, { projectId: args.project_id || "*", win, event: args.event || "", prop: args.prop || "", cohortId: args.cohort_id || "", limit: args.limit || 25 }, auth);
    return { data: res, isError: res.ok === false };
  }
  if (tool === "run_funnel") {
    const res = await runFunnelAnalysis(env, { projectId: args.project_id, win, windowSec: args.window_sec, breakdown: args.breakdown || "", cohortId: args.cohort_id || "", steps: args.steps }, auth);
    return { data: res, isError: res.ok === false };
  }
  if (tool === "get_retention_and_lifecycle") {
    const res = await queryRetentionAndLifecycle(env, { projectId: args.project_id || "*", unit: args.unit || "day", cohortId: args.cohort_id || "" });
    return { data: res, isError: res.ok === false };
  }
  if (tool === "get_user_paths") {
    const res = await queryUserPaths(env, { projectId: args.project_id, win: shortWin, direction: args.direction || "forward", anchor: args.anchor || "/", maxSteps: args.max_steps || 4 });
    return { data: res, isError: res.ok === false };
  }
  if (tool === "query_cohorts") {
    const pid = args.project_id || "*";
    if (args.rules) {
      const res = await evaluateCohort(env, { id: "adhoc", name: "Ad-hoc", projectId: pid, rules: args.rules }, { projectId: pid }, auth);
      return { data: res, isError: res.ok === false };
    }
    if (args.cohort_id) {
      const res = await evaluateCohort(env, args.cohort_id, { projectId: pid }, auth);
      return { data: res, isError: res.ok === false };
    }
    return { data: await listCohorts(env, pid) };
  }
  if (tool === "compare_cohorts") {
    const res = await compareCohorts(env, { cohortA: args.cohort_a, cohortB: args.cohort_b, projectId: args.project_id || "*", win: shortWin }, auth);
    return { data: res, isError: res.ok === false };
  }
  if (tool === "inspect_person") {
    const res = args.person_id
      ? await inspectPersonTimeline(env, args.person_id, { limit: args.limit || 50 }, auth)
      : await listPersons(env, { projectId: args.project_id || "*", kind: args.kind || "all", q: args.q || "", cohortId: args.cohort_id || "", limit: args.limit || 25 }, auth);
    return { data: res, isError: res.ok === false };
  }
  if (tool === "detect_anomalies") {
    return { data: await detectAnomalies(env, { projectId: args.project_id || "*", win: shortWin }) };
  }
  if (tool === "query_analytics_sql") {
    const res = await executeSafeAnalyticsSql(env, args.sql || "", auth);
    return { data: res, isError: res.ok === false };
  }
  return null;
}

function buildPromptMessage(name, args = {}) {
  const pid = String(args.project_id || CFG.defaultProjectId || "main-site").trim();
  const win = String(args.win || "d7").trim();
  if (name === "weekly_growth_diagnosis") {
    return `Run a weekly product intelligence diagnosis (window=${win}): call detect_anomalies, get_telemetry_overview, and get_retention_and_lifecycle. Highlight top growth winners, statistically meaningful spikes/drops, D1/D7 retention & DAU/MAU stickiness, and 3 concrete product actions backed by exact numbers.`;
  }
  if (name === "funnel_dropoff_audit") {
    return `Audit conversion drop-offs for project_id="${pid}": call query_events to discover the top paths/events, then call get_user_paths (forward from "/") and run_funnel broken down by device and utm_source. Identify the biggest drop-off step and actionable UX fixes.`;
  }
  if (name === "cohort_retention_compare") {
    const a = String(args.cohort_a || "identified-users"), b = String(args.cohort_b || "mobile-visitors"), scope = String(args.project_id || "*");
    return `Compare audience cohorts "${a}" vs "${b}" (project_id="${scope}"): call compare_cohorts and get_retention_and_lifecycle for both cohorts. Summarize differences in engagement, active days, top conversion events, and retention.`;
  }
  return null;
}

export async function handleStatusMcp(request, env, auth, fetchImpl = fetch) {
  const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" };
  if (request.method !== "POST") return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "POST required" } }, { status: 405, headers });
  let msg;
  try { msg = await request.json(); } catch { return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400, headers }); }

  const id = msg?.id ?? null, method = String(msg?.method || "");
  const ok = (result) => Response.json({ jsonrpc: "2.0", id, result }, { headers });
  const err = (code, message) => Response.json({ jsonrpc: "2.0", id, error: { code, message } }, { headers });
  if (method === "initialize") return ok({ protocolVersion: "2024-11-05", capabilities: { tools: {}, prompts: {} }, serverInfo: { name: CFG.mcpServerName, version: CFG.version } });
  if (method === "notifications/initialized" || method === "ping") return ok({});
  if (method === "tools/list") return ok({ tools: MCP_TOOLS });
  if (method === "prompts/list") return ok({ prompts: MCP_PROMPTS });
  if (method === "prompts/get") {
    const pName = String(msg?.params?.name || "");
    const text = buildPromptMessage(pName, msg?.params?.arguments || {});
    if (!text) return err(-32602, `Unknown prompt: ${pName}`);
    return ok({ description: MCP_PROMPTS.find((p) => p.name === pName)?.description || pName, messages: [{ role: "user", content: { type: "text", text } }] });
  }
  if (method !== "tools/call") return err(-32601, `Unknown method: ${method}`);

  const tool = String(msg?.params?.name || "");
  const args = (msg?.params?.arguments && typeof msg.params.arguments === "object") ? msg.params.arguments : {};
  const result = await executeMcpTool(tool, args, env, auth, fetchImpl);
  if (!result) return err(-32601, `Unknown tool: ${tool}`);
  return ok({ content: [{ type: "text", text: JSON.stringify(result.data, null, 2) }], isError: Boolean(result.isError) });
}
