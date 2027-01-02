// zanalytics v10.0 — Declarative Worker Router (Pre-Serialized SWR JSON, Weak ETag/304 & Server-Timing)
import { CFG, ALL_SITES, SITE_BY_ID, STYLES_CSS, APP_JS, BEACON_JS, WORLD_MAP_JSON } from "./generated.js";
import { jsonResponse, staticAssetResponse, timingHeader } from "./cache.js";
import { authenticateRequest, buildZaccountLoginUrl, constantTimeEqual, getAdminSecret, getZaccountBaseUrl, handleTokenAuthRoute, isAccessAuthorized, isStandaloneTokenMode, mintEmergencyCookieValue, renderAuthGateHtml, verifyEmergencyCookie } from "./auth.js";
import { buildWebhookPayload, checkPingRateLimit, dispatchAlerts, expectedDayIndex, invalidateReportCache, isAllowedPingUrl, KV_FAILED_KEY, KV_REPORT_KEY, KV_RUN_LOCK_KEY, loadHistory, lookupAllowedPing, readCachedReport, recordHistory, RUN_COOLDOWN_MS, runAllChecks } from "./probes.js";
import { enforceMonotonicWindows, fetchProjectAnalytics, fetchTrafficAnalytics, loadProjectAnalytics, loadTraffic, resolveProjectScope, slimTrafficForHtml } from "./edge.js";
import { collectCorsHeaders, computeIdentifiedPersonId, computeVisitorHash, detectV9Schema, ingestTelemetryEvents, isAllowedCollectOrigin, pruneOldTelemetry, queryProjectTelemetry, queryTelemetryOverview, resolveIdentityNamespace, sanitizeCollectEvent, verifyIdentifySignature } from "./telemetry.js";
import { BUILTIN_COHORTS, compareCohorts, compileCohortSql, deleteCohort, deleteFunnel, detectAnomalies, evaluateCohort, executeSafeAnalyticsSql, inspectPersonTimeline, listCohorts, listFunnels, listPersons, queryEventsExplorer, queryRetentionAndLifecycle, queryUserPaths, redactPersonRow, redactTraits, runFunnelAnalysis, saveCohort, saveFunnel } from "./analytics.js";
import { generateWeeklyBriefing, handleStatusMcp, listInsights, runAiAnalysis } from "./ai.js";
import { renderStatusHtml } from "./shell.js";

const CONSOLE_SECTIONS = { "/": "overview", "/probes": "probes", "/catalog": "catalog", "/traffic": "traffic", "/telemetry": "telemetry", "/funnels": "funnels", "/cohorts": "cohorts", "/ai": "ai", "/architecture": "architecture", "/integrate": "integrate" };
const ASSETS = {
  "/assets/styles.css": [STYLES_CSS, "text/css; charset=utf-8", "private, max-age=86400"],
  "/assets/app.js": [APP_JS, "application/javascript; charset=utf-8", "private, max-age=86400"],
  "/assets/catalog.json": [JSON.stringify(ALL_SITES), "application/json; charset=utf-8", "private, max-age=3600"],
  "/assets/world-map.json": [WORLD_MAP_JSON, "application/json; charset=utf-8", "private, max-age=86400"],
};
const readBody = async (req) => { try { return await req.json(); } catch { return {}; } };

export {
  authenticateRequest, BUILTIN_COHORTS, buildWebhookPayload, checkPingRateLimit, compareCohorts, compileCohortSql,
  computeIdentifiedPersonId, computeVisitorHash, constantTimeEqual, deleteCohort, deleteFunnel, detectAnomalies,
  detectV9Schema, dispatchAlerts, enforceMonotonicWindows, evaluateCohort, executeSafeAnalyticsSql,
  fetchProjectAnalytics, fetchTrafficAnalytics, generateWeeklyBriefing, handleStatusMcp, ingestTelemetryEvents,
  inspectPersonTimeline, isAccessAuthorized, isAllowedCollectOrigin, isAllowedPingUrl, listCohorts, listFunnels,
  listInsights, listPersons, mintEmergencyCookieValue, queryEventsExplorer, queryProjectTelemetry,
  queryRetentionAndLifecycle, queryTelemetryOverview, queryUserPaths, redactPersonRow, redactTraits,
  resolveIdentityNamespace, resolveProjectScope, runAiAnalysis, runAllChecks, runFunnelAnalysis,
  sanitizeCollectEvent, saveCohort, saveFunnel, slimTrafficForHtml, verifyEmergencyCookie, verifyIdentifySignature,
};

export default {
  async fetch(request, env, ctx) {
    const t0 = performance.now(), url = new URL(request.url), host = url.hostname.toLowerCase(), p = url.pathname, sp = url.searchParams;
    const isAnalyticsHost = host === CFG.canonicalHost || host === "localhost" || host === "127.0.0.1" || host.endsWith(".workers.dev");
    const baseH = { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" }, tokenMode = isStandaloneTokenMode(env);

    // 1. Public Anti-AdBlock Beacon, Ingest & Webfont Proxy
    if (p === "/z/v1.js" || p === "/sdk/v1.js" || p === "/sdk/t.js" || p === "/status/sdk/t.js")
      return staticAssetResponse(request, BEACON_JS, "application/javascript; charset=utf-8", "public, max-age=3600", { "access-control-allow-origin": "*", "server-timing": timingHeader(t0, "STATIC") });
    if (p === "/z/e" || p === "/collect" || p === "/status/collect")
      return request.method === "OPTIONS" ? new Response(null, { status: 204, headers: collectCorsHeaders(request) }) : (request.method === "POST" ? ingestTelemetryEvents(request, env, ctx) : Response.json({ ok: false, error: "method_not_allowed" }, { status: 405, headers: collectCorsHeaders(request) }));
    if (isAnalyticsHost && p.startsWith("/static/fonts/") && /^[A-Za-z0-9._-]+\.(woff2|woff)$/.test(p.slice(14))) {
      const up = await fetch(`${CFG.ingestOrigin}${p}${url.search}`, { cf: { cacheEverything: true, cacheTtl: 86400 } });
      return up.ok ? new Response(up.body, { status: 200, headers: { "content-type": p.endsWith(".woff2") ? "font/woff2" : "font/woff", "cache-control": "public, max-age=31536000, immutable", "access-control-allow-origin": "*" } }) : new Response("Not Found", { status: 404 });
    }

    // 2. Legacy Host & Path Redirects
    if (!isAnalyticsHost) {
      if (host !== CFG.ingestHost && (p.startsWith("/status") || p.startsWith("/ops/status"))) {
        const s = p.replace(/^\/ops\/status/, "").replace(/^\/status/, "") || "/";
        return Response.redirect(`${CFG.canonicalOrigin}${s === "/" ? "/" : (CONSOLE_SECTIONS[s] ? s : `/status${s}`)}${url.search}`, 301);
      }
      if (p.startsWith("/ops/status")) return Response.redirect(`${CFG.canonicalOrigin}${CONSOLE_SECTIONS[p.replace(/^\/ops\/status/, "") || "/"] ? (p.replace(/^\/ops\/status/, "") || "/") : "/"}${url.search}`, 301);
      const leg = p === "/status" || p === "/status/" ? "/" : (p.startsWith("/status/") ? p.slice(7) : "");
      if (leg && CONSOLE_SECTIONS[leg] && !sp.get("run") && !sp.get("emergency_token")) return Response.redirect(`${CFG.canonicalOrigin}${leg}${url.search}`, 302);
    } else if (p === "/status" || p === "/status/") return Response.redirect(`${CFG.canonicalOrigin}/${url.search}`, 301);

    const cleanP = p.length > 1 && p.endsWith("/") ? p.slice(0, -1) : p;
    const normP = cleanP === "/status" ? "/" : (cleanP.startsWith("/status/") ? cleanP.slice(7) : cleanP);

    // 3. Token Auth & Global Auth Gate
    const authRes = await handleTokenAuthRoute(request, env, normP, url, isAnalyticsHost, baseH);
    if (authRes) return authRes;
    const sectionKey = CONSOLE_SECTIONS[normP] || "", auth = await authenticateRequest(request, env);
    if (!auth.ok) {
      const isNav = Boolean(sectionKey) && !sp.get("run"), cq = new URLSearchParams(url.search); cq.delete("emergency_token");
      const ret = `${CFG.canonicalOrigin}${normP}${cq.toString() ? "?" + cq : ""}`, loginUrl = auth.tokenMode ? "/login" : buildZaccountLoginUrl(env, ret, true);
      if (auth.reason === "unauthenticated") return isNav ? new Response(null, { status: 302, headers: { ...baseH, location: loginUrl } }) : Response.json({ ok: false, error: "login_required", loginUrl }, { status: 401, headers: baseH });
      if (auth.reason === "forbidden") return isNav ? new Response(renderAuthGateHtml({ statusCode: 403, title: `无权访问 ${CFG.brandName}`, subtitle: "此控制台仅限被授予 zstatus:read / zstatus:ops 权限或管理员角色的账号访问。", detail: `当前登录账号：${auth.email || "unknown"} · 角色：${auth.role || "user"}`, switchUrl: buildZaccountLoginUrl(env, ret, false) }), { status: 403, headers: { ...baseH, "content-type": "text/html; charset=utf-8" } }) : Response.json({ ok: false, error: "forbidden", email: auth.email || "", role: auth.role || "" }, { status: 403, headers: baseH });
      return isNav ? new Response(renderAuthGateHtml({ statusCode: 503, title: "账号中心暂时不可达", subtitle: "无法连接账号中心校验会话。可使用下方应急逃生口令直接进入控制台。", detail: auth.detail || "auth_unavailable", loginUrl, showEmergencyForm: getAdminSecret(env).length >= 16, emergencyAction: tokenMode ? "/login" : (isAnalyticsHost ? "/emergency" : "/status/emergency") }), { status: 503, headers: { ...baseH, "content-type": "text/html; charset=utf-8" } }) : Response.json({ ok: false, error: "auth_unavailable", detail: auth.detail || "" }, { status: 503, headers: baseH });
    }

    // 4. Static Assets + Declarative Analytics & MCP Dispatch
    if (ASSETS[normP]) { const [body, ct, cc] = ASSETS[normP]; return staticAssetResponse(request, body, ct, cc, { "server-timing": timingHeader(t0, "STATIC") }); }
    const apiJson = (res, cache = "no-store", meta = null, extra = {}) => jsonResponse(request, res, { cache, t0, tier: meta?.tier || "v10", entry: meta?.entry || null, extra });
    const reqOps = () => !auth.canOps ? apiJson({ ok: false, status: 403, error: "ops_permission_required" }) : null;
    const swrApi = async (fn, cache = "private, max-age=15") => { const meta = {}; return apiJson(await fn(meta), cache, meta); };

    if (normP === "/ping" || normP === "/api/ping") {
      if (reqOps()) return reqOps();
      const rl = checkPingRateLimit(request.headers.get("cf-connecting-ip") || "anon");
      if (!rl.allowed) return apiJson({ ok: false, status: 429, error: "rate_limited", retryAfterSec: rl.retryAfterSec }, "no-store", null, { "retry-after": String(rl.retryAfterSec) });
      const reg = lookupAllowedPing(sp.get("url") || ""); if (!reg) return apiJson({ ok: false, status: 400, error: "url_not_registered" });
      if ((sp.get("method") || "GET").toUpperCase() !== reg.method) return apiJson({ ok: false, status: 405, error: "method_not_allowed", allowedMethod: reg.method }, "no-store", null, { allow: reg.method });
      const alive = reg.mode === "alive" || sp.get("mode") === "alive", pt0 = Date.now();
      try {
        const body = reg.method === "POST" && reg.url.includes("/api/epochlens/guess") ? JSON.stringify({ day: expectedDayIndex(), photo: 0, year: 1965, lat: 40, lon: -74 }) : "{}";
        const r = await fetch(reg.url, reg.method === "POST" ? { method: "POST", headers: { "user-agent": `ZalizeAnalyticsPing/${CFG.version}`, "content-type": "application/json" }, body, signal: AbortSignal.timeout(10000) } : { method: "GET", redirect: alive ? "manual" : "follow", headers: { "user-agent": `ZalizeAnalyticsPing/${CFG.version}` }, signal: AbortSignal.timeout(10000) });
        const ok = alive ? (r.status >= 200 && r.status < 500) : ((r.status >= 200 && r.status < 400) || (reg.method === "POST" && r.status === 400));
        try { await r.body?.cancel(); } catch {}
        return apiJson({ ok, status: r.status, ms: Date.now() - pt0, edge: r.headers.get("x-dg-nav-edge") || "" });
      } catch (e) { return apiJson({ ok: false, status: 0, ms: Date.now() - pt0, error: String(e).slice(0, 80) }); }
    }
    if (normP === "/traffic.json" || normP === "/api/traffic.json") {
      const f = sp.get("refresh") === "1"; if (f && reqOps()) return reqOps();
      const tf = await loadTraffic(env, f, fetch, f, ctx);
      return tf ? apiJson(tf, f ? "no-store" : "private, max-age=60", null, tf._cooldownSec ? { "x-sentinel-cached": "cooldown", "retry-after": String(tf._cooldownSec) } : {}) : apiJson({ ok: false, status: 503, error: "traffic_unavailable" });
    }
    if (normP === "/project.json" || normP === "/api/project.json") {
      const item = SITE_BY_ID[String(sp.get("id") || "").trim()]; if (!item) return apiJson({ ok: false, status: 404, error: "project_not_found" });
      const f = sp.get("refresh") === "1"; if (f && reqOps()) return reqOps();
      const d = await loadProjectAnalytics(env, item, sp.get("win") || "d7", f, fetch, f, ctx);
      return d ? apiJson(d, f ? "no-store" : "private, max-age=60", null, d._cooldownSec ? { "x-sentinel-cached": "cooldown", "retry-after": String(d._cooldownSec) } : {}) : apiJson({ ok: false, status: 503, error: "project_analytics_unavailable" });
    }
    if (normP === "/telemetry.json" || normP === "/api/telemetry.json") {
      const pid = String(sp.get("id") || "").trim();
      return !pid || !SITE_BY_ID[pid] ? apiJson({ ok: false, status: 404, error: "project_not_found" }) : swrApi((meta) => queryProjectTelemetry(env, pid, sp.get("win") || "d7", { ctx, meta }), "private, max-age=30");
    }
    const getRoutes = {
      "/telemetry-overview.json": (meta) => queryTelemetryOverview(env, sp.get("win") || "d7", { ctx, meta }),
      "/api/telemetry-overview.json": (meta) => queryTelemetryOverview(env, sp.get("win") || "d7", { ctx, meta }),
      "/api/events.json": (meta) => queryEventsExplorer(env, { projectId: sp.get("id") || "*", win: sp.get("win") || "d7", event: sp.get("event") || "", prop: sp.get("prop") || "", cohortId: sp.get("cohort") || "", limit: sp.get("limit") || 40, ctx, meta }, auth),
      "/api/retention.json": (meta) => queryRetentionAndLifecycle(env, { projectId: sp.get("id") || "*", unit: sp.get("unit") || "day", cohortId: sp.get("cohort") || "", ctx, meta }),
      "/api/paths.json": (meta) => queryUserPaths(env, { projectId: sp.get("id") || CFG.defaultProjectId, win: sp.get("win") || "d7", direction: sp.get("direction") || "forward", anchor: sp.get("anchor") || "/", maxSteps: sp.get("steps") || 4, ctx, meta }),
      "/api/anomalies.json": (meta) => detectAnomalies(env, { projectId: sp.get("id") || "*", win: sp.get("win") || "d7", ctx, meta }),
      "/api/persons.json": (meta) => listPersons(env, { projectId: sp.get("id") || "*", kind: sp.get("kind") || "all", q: sp.get("q") || "", cohortId: sp.get("cohort") || "", limit: sp.get("limit") || 30, offset: sp.get("offset") || 0, ctx, meta }, auth),
      "/api/persons": (meta) => listPersons(env, { projectId: sp.get("id") || "*", kind: sp.get("kind") || "all", q: sp.get("q") || "", cohortId: sp.get("cohort") || "", limit: sp.get("limit") || 30, offset: sp.get("offset") || 0, ctx, meta }, auth),
      "/api/insights.json": (meta) => listInsights(env, sp.get("limit") || 20, { ctx, meta }),
    };
    if (request.method === "GET" && getRoutes[normP]) return swrApi(getRoutes[normP], normP.includes("retention") || normP.includes("paths") || normP.includes("anomalies") || normP.includes("overview") ? "private, max-age=30" : "private, max-age=15");
    if (normP.startsWith("/api/persons/")) return swrApi((meta) => inspectPersonTimeline(env, decodeURIComponent(normP.slice(13)), { limit: sp.get("limit") || 80, ctx, meta }, auth));
    if (normP === "/api/funnels/run" && request.method === "POST") return swrApi(async (meta) => runFunnelAnalysis(env, await readBody(request), auth, { ctx, meta }), "no-store");
    if (normP === "/api/cohorts/compare" && request.method === "POST") return swrApi(async (meta) => compareCohorts(env, await readBody(request), auth, { ctx, meta }), "no-store");
    if (normP === "/api/sql" && request.method === "POST") return swrApi(async (meta) => executeSafeAnalyticsSql(env, (await readBody(request))?.sql || "", auth, { ctx, meta }), "no-store");
    if (normP === "/api/ai/analyze" && request.method === "POST") return apiJson(await runAiAnalysis(env, await readBody(request), auth, fetch, ctx));
    if (normP === "/api/ai/briefing" && request.method === "POST") return reqOps() || apiJson(await generateWeeklyBriefing(env, await readBody(request), fetch));
    if (normP === "/api/funnels.json" || normP === "/api/funnels") return request.method === "GET" ? swrApi((meta) => listFunnels(env, sp.get("id") || "", { ctx, meta })) : (reqOps() || apiJson(request.method === "DELETE" ? await deleteFunnel(env, sp.get("id") || "") : await saveFunnel(env, await readBody(request))));
    if (normP.startsWith("/api/funnels/") && request.method === "DELETE") return reqOps() || apiJson(await deleteFunnel(env, decodeURIComponent(normP.slice(13))));
    if (normP === "/api/cohorts.json" || normP === "/api/cohorts") {
      if (request.method === "GET") { const evalId = sp.get("evaluate") || "", pid = sp.get("id") || "*", base = { ...(await listCohorts(env, pid, { ctx })) }; if (evalId) base.evaluation = await evaluateCohort(env, evalId, { projectId: pid, ctx }, auth); return apiJson(base, "private, max-age=15"); }
      return reqOps() || apiJson(request.method === "DELETE" ? await deleteCohort(env, sp.get("id") || "") : await saveCohort(env, await readBody(request)));
    }
    if (normP.startsWith("/api/cohorts/") && request.method === "DELETE") return reqOps() || apiJson(await deleteCohort(env, decodeURIComponent(normP.slice(13))));
    if (normP === "/mcp") return handleStatusMcp(request, env, auth, fetch, ctx);
    if (normP.startsWith("/api/") && normP !== "/api/status.json") return apiJson({ ok: false, status: 404, error: "not_found" });

    // 5. Status Report & SSR Console HTML
    const forceRun = normP === "/run" || sp.get("run") === "1"; if (forceRun && reqOps()) return reqOps();
    let { report, tier } = await readCachedReport(env, ctx), cooldownSec = 0;
    if (forceRun) {
      const ageMs = report?.checkedAt ? (Date.now() - Date.parse(report.checkedAt)) : Infinity;
      let lockUntil = 0; try { lockUntil = Number(await env?.STATE?.get(KV_RUN_LOCK_KEY)) || 0; } catch {}
      const rem = report ? Math.max(RUN_COOLDOWN_MS - ageMs, lockUntil - Date.now()) : 0;
      if (report && rem > 0) { cooldownSec = Math.ceil(rem / 1000); report = { ...report, _cooldownSec: cooldownSec }; }
      else { if (env?.STATE) await env.STATE.put(KV_RUN_LOCK_KEY, String(Date.now() + RUN_COOLDOWN_MS), { expirationTtl: 60 }).catch(() => {}); invalidateReportCache(env); report = null; }
    }
    if (!report) { report = await runAllChecks(); if (env?.STATE) { await env.STATE.put(KV_REPORT_KEY, JSON.stringify(report), { expirationTtl: 86400 * 7 }).catch(() => {}); await recordHistory(env, report); } }
    if (sectionKey) {
      const [history, traffic] = await Promise.all([loadHistory(env, report, ctx), loadTraffic(env, false, fetch, false, ctx)]);
      return new Response(renderStatusHtml(report, history, traffic, auth, getZaccountBaseUrl(env), sectionKey, isAnalyticsHost ? "" : "/status", tokenMode ? "token" : "sso"), { status: 200, headers: { ...baseH, "content-type": "text/html; charset=utf-8", "server-timing": timingHeader(t0, tier) } });
    }
    return jsonResponse(request, report, { status: report.ok ? 200 : 503, t0, tier, extra: cooldownSec > 0 ? { "x-sentinel-cached": "cooldown", "retry-after": String(cooldownSec) } : {} });
  },

  async scheduled(_controller, env) {
    const [report] = await Promise.all([runAllChecks(), loadTraffic(env, true).catch(() => null), pruneOldTelemetry(env).catch(() => 0)]);
    const failedIds = report.failed.map((f) => f.id).sort(); let prevFailed = [];
    if (env?.STATE) {
      try { const raw = await env.STATE.get(KV_FAILED_KEY); if (raw) prevFailed = JSON.parse(raw); } catch {}
      await Promise.all([env.STATE.put(KV_REPORT_KEY, JSON.stringify(report), { expirationTtl: 86400 * 7 }), env.STATE.put(KV_FAILED_KEY, JSON.stringify(failedIds), { expirationTtl: 86400 * 7 }), recordHistory(env, report)]);
    }
    await dispatchAlerts(env, report, failedIds.filter((id) => !prevFailed.includes(id)), prevFailed.filter((id) => !failedIds.includes(id)));
    const now = new Date();
    if (now.getUTCDay() === 1 && now.getUTCHours() === 0) await generateWeeklyBriefing(env, { dispatch: String(env?.WEEKLY_BRIEFING_DISPATCH || "") === "1" }).catch(() => null);
  },
};
