// zanalytics v8.0 — Agent Streamable HTTP MCP Server (/mcp & /status/mcp)
import { CFG, ALL_SITES, CHECKS, MAJOR_CATS, SITE_BY_ID } from "./generated.js";
import { loadTraffic, loadProjectAnalytics } from "./edge.js";
import { queryProjectTelemetry, queryTelemetryOverview } from "./telemetry.js";
import { readCachedReport, runAllChecks, lookupAllowedPing } from "./probes.js";

const MCP_TOOLS = [
  { name: "get_global_status", description: "Get latest health probe status summary, P50/P95 latency, failed probes, and mainline counts.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "get_traffic_overview", description: "Get Cloudflare Edge traffic summary, bot breakdown, top 10 countries, and top 15 sites.", inputSchema: { type: "object", properties: { win: { type: "string", enum: ["today", "d7", "d30"] } } } },
  { name: "get_project_analytics", description: "Get single-project deep-dive analytics (Edge GraphQL + D1 First-Party telemetry) by project_id.", inputSchema: { type: "object", required: ["project_id"], properties: { project_id: { type: "string" }, win: { type: "string", enum: ["today", "d7", "d30"] }, include_telemetry: { type: "boolean" } } } },
  { name: "get_telemetry_overview", description: "Get global First-Party D1 telemetry overview across all instrumented projects.", inputSchema: { type: "object", properties: { win: { type: "string", enum: ["today", "d7", "d30"] } } } },
  { name: "list_mainlines", description: "List configured mainlines with registered project counts and probe counts.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "ping_registered_url", description: "Run an on-demand live HTTP probe against an allowlisted endpoint (requires ops permission).", inputSchema: { type: "object", required: ["url"], properties: { url: { type: "string" }, method: { type: "string", enum: ["GET", "POST"] } } } },
];

export async function handleStatusMcp(request, env, auth, fetchImpl = fetch) {
  const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" };
  if (request.method !== "POST") return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "POST required" } }, { status: 405, headers });
  let msg;
  try { msg = await request.json(); } catch { return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400, headers }); }

  const id = msg?.id ?? null, method = String(msg?.method || "");
  const ok = (result) => Response.json({ jsonrpc: "2.0", id, result }, { headers });
  const err = (code, message) => Response.json({ jsonrpc: "2.0", id, error: { code, message } }, { headers });
  if (method === "initialize") return ok({ protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: CFG.mcpServerName, version: CFG.version } });
  if (method === "notifications/initialized" || method === "ping") return ok({});
  if (method === "tools/list") return ok({ tools: MCP_TOOLS });
  if (method !== "tools/call") return err(-32601, `Unknown method: ${method}`);

  const tool = String(msg?.params?.name || "");
  const args = (msg?.params?.arguments && typeof msg.params.arguments === "object") ? msg.params.arguments : {};
  const wrap = (obj, isError = false) => ok({ content: [{ type: "text", text: JSON.stringify(obj, null, 2) }], isError });
  const win = ["today", "d7", "d30"].includes(args.win) ? args.win : "d7";

  if (tool === "get_telemetry_overview") return wrap(await queryTelemetryOverview(env, win));
  if (tool === "list_mainlines") {
    return wrap({ version: CFG.version, mainlines: MAJOR_CATS.map((m) => ({ ...m, items: ALL_SITES.filter((x) => x.major === m.id).length, probes: CHECKS.filter((c) => c.group === m.id).length })), totalItems: ALL_SITES.length, totalProbes: CHECKS.length });
  }
  if (tool === "get_global_status") {
    const rep = (await readCachedReport(env)).report || await runAllChecks(fetchImpl);
    return wrap({ version: rep.version || CFG.version, checkedAt: rep.checkedAt, ok: rep.ok, passed: rep.passed, total: rep.total, p50Ms: rep.p50Ms, p95Ms: rep.p95Ms, failed: rep.failed || [] });
  }
  if (tool === "get_traffic_overview") {
    const tf = await loadTraffic(env, false, fetchImpl, false);
    if (!tf) return wrap({ error: "traffic_unavailable" }, true);
    const w = tf.windows?.[win];
    const topHosts = Object.entries(w?.hosts || {}).map(([host, r]) => ({ host, humanVisits: r.hv || 0, totalReqs: r.tr || 0 })).sort((a, b) => b.humanVisits - a.humanVisits).slice(0, 15);
    return wrap({ win, fetchedAt: tf.fetchedAt, zonesCovered: tf.zonesCovered, summary: w?.summary, geoHuman: (w?.geoHuman || []).slice(0, 10), topHosts });
  }
  if (tool === "get_project_analytics") {
    const pid = String(args.project_id || "").trim(), item = SITE_BY_ID[pid];
    if (!item) return wrap({ error: "project_not_found", project_id: pid }, true);
    const [edge, telemetry] = await Promise.all([
      loadProjectAnalytics(env, item, win, false, fetchImpl, false),
      args.include_telemetry !== false ? queryProjectTelemetry(env, pid, win) : Promise.resolve(null),
    ]);
    return wrap({ project: { id: item.id, name: item.name, major: item.major, url: item.url, worker: item.worker }, edge, telemetry });
  }
  if (tool === "ping_registered_url") {
    if (!auth?.canOps) return wrap({ error: "ops_permission_required" }, true);
    const reg = lookupAllowedPing(args.url);
    if (!reg) return wrap({ error: "url_not_registered" }, true);
    if (String(args.method || "GET").toUpperCase() !== reg.method) return wrap({ error: "method_not_allowed", allowedMethod: reg.method }, true);
    const t0 = Date.now();
    try {
      const r = await fetchImpl(reg.url, { method: reg.method, headers: { "user-agent": "ZalizeAnalyticsMcp/8.0" }, signal: AbortSignal.timeout(10000) });
      try { await r.body?.cancel(); } catch {}
      return wrap({ ok: r.status >= 200 && r.status < 400, status: r.status, ms: Date.now() - t0, url: reg.url });
    } catch (e) { return wrap({ ok: false, status: 0, ms: Date.now() - t0, error: String(e).slice(0, 80) }, true); }
  }
  return err(-32601, `Unknown tool: ${tool}`);
}
