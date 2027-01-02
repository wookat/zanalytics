// zanalytics v8.0 — Cloudflare Worker Entrypoint (3-Tier Cache, ETag/304 & Server-Timing)
import { CFG, ALL_SITES, SITE_BY_ID, STYLES_CSS, APP_JS, BEACON_JS, WORLD_MAP_JSON } from "./generated.js";
import { staticAssetResponse, timingHeader } from "./cache.js";
import {
  authenticateRequest, buildZaccountLoginUrl, constantTimeEqual, getAdminSecret, getZaccountBaseUrl,
  handleTokenAuthRoute, isAccessAuthorized, isStandaloneTokenMode, mintEmergencyCookieValue,
  renderAuthGateHtml, verifyEmergencyCookie,
} from "./auth.js";
import {
  buildWebhookPayload, checkPingRateLimit, dispatchAlerts, expectedDayIndex, invalidateReportCache,
  isAllowedPingUrl, KV_FAILED_KEY, KV_REPORT_KEY, KV_RUN_LOCK_KEY, loadHistory, lookupAllowedPing,
  readCachedReport, recordHistory, RUN_COOLDOWN_MS, runAllChecks,
} from "./probes.js";
import {
  enforceMonotonicWindows, fetchProjectAnalytics, fetchTrafficAnalytics, loadProjectAnalytics,
  loadTraffic, resolveProjectScope, slimTrafficForHtml,
} from "./edge.js";
import {
  collectCorsHeaders, computeIdentifiedPersonId, computeVisitorHash, detectV9Schema, ingestTelemetryEvents,
  isAllowedCollectOrigin, pruneOldTelemetry, queryProjectTelemetry, queryTelemetryOverview,
  resolveIdentityNamespace, sanitizeCollectEvent, verifyIdentifySignature,
} from "./telemetry.js";
import {
  BUILTIN_COHORTS, compareCohorts, compileCohortSql, deleteCohort, evaluateCohort,
  inspectPersonTimeline, listCohorts, listPersons, redactPersonRow, redactTraits, saveCohort,
} from "./cohorts.js";
import {
  deleteFunnel, detectAnomalies, executeSafeAnalyticsSql, listFunnels, queryEventsExplorer,
  queryRetentionAndLifecycle, queryUserPaths, runFunnelAnalysis, saveFunnel,
} from "./analytics.js";
import { handleStatusMcp } from "./mcp.js";
import { generateWeeklyBriefing, listInsights, runAiAnalysis } from "./ai_analyst.js";
import { renderStatusHtml } from "./shell.js";

const CONSOLE_SECTIONS = {
  "/": "overview", "/probes": "probes", "/catalog": "catalog",
  "/traffic": "traffic", "/telemetry": "telemetry", "/funnels": "funnels", "/cohorts": "cohorts", "/ai": "ai",
  "/architecture": "architecture", "/integrate": "integrate",
};
const CATALOG_JSON = JSON.stringify(ALL_SITES);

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
    const t0 = performance.now();
    const url = new URL(request.url);
    const host = url.hostname.toLowerCase();
    const p = url.pathname;
    const isAnalyticsHost = host === CFG.canonicalHost || host === "localhost" || host === "127.0.0.1" || host.endsWith(".workers.dev");
    const baseHeaders = { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" };
    const zaccountUrl = getZaccountBaseUrl(env);
    const tokenMode = isStandaloneTokenMode(env);

    // 1. Public Anti-AdBlock Beacon & Collector (Zero Auth, ETag + Immutable)
    if (p === "/z/v1.js" || p === "/sdk/v1.js" || p === "/sdk/t.js" || p === "/status/sdk/t.js") {
      return staticAssetResponse(request, BEACON_JS, "application/javascript; charset=utf-8", "public, max-age=3600", {
        "access-control-allow-origin": "*", "server-timing": timingHeader(t0, "STATIC"),
      });
    }
    if (p === "/z/e" || p === "/collect" || p === "/status/collect") {
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: collectCorsHeaders(request) });
      if (request.method !== "POST") return Response.json({ ok: false, error: "method_not_allowed" }, { status: 405, headers: collectCorsHeaders(request) });
      return ingestTelemetryEvents(request, env, ctx);
    }

    // 2. Same-origin Webfont Proxy
    if (isAnalyticsHost && p.startsWith("/static/fonts/")) {
      const fname = p.slice("/static/fonts/".length);
      if (/^[A-Za-z0-9._-]+\.(woff2|woff)$/.test(fname)) {
        const up = await fetch(`${CFG.ingestOrigin}${p}${url.search}`, { cf: { cacheEverything: true, cacheTtl: 86400 } });
        if (up.ok) return new Response(up.body, { status: 200, headers: { "content-type": fname.endsWith(".woff2") ? "font/woff2" : "font/woff", "cache-control": "public, max-age=31536000, immutable", "access-control-allow-origin": "*" } });
        return new Response("Not Found", { status: 404 });
      }
    }

    // 3. Legacy Host & HTML Redirects -> CANONICAL_ORIGIN
    if (!isAnalyticsHost) {
      if (host !== CFG.ingestHost && (p.startsWith("/status") || p.startsWith("/ops/status"))) {
        const stripped = p.replace(/^\/ops\/status/, "").replace(/^\/status/, "") || "/";
        const mapped = stripped === "/" ? "/" : (CONSOLE_SECTIONS[stripped] ? stripped : `/status${stripped}`);
        return Response.redirect(`${CFG.canonicalOrigin}${mapped}${url.search}`, 301);
      }
      if (p.startsWith("/ops/status")) {
        const stripped = p.replace(/^\/ops\/status/, "") || "/";
        return Response.redirect(`${CFG.canonicalOrigin}${CONSOLE_SECTIONS[stripped] ? stripped : "/"}${url.search}`, 301);
      }
      const legSec = p === "/status" || p === "/status/" ? "/" : (p.startsWith("/status/") ? p.slice("/status".length) : "");
      if (legSec && CONSOLE_SECTIONS[legSec] && !url.searchParams.get("run") && !url.searchParams.get("emergency_token")) {
        return Response.redirect(`${CFG.canonicalOrigin}${legSec}${url.search}`, 302);
      }
    } else if (p === "/status" || p === "/status/") {
      return Response.redirect(`${CFG.canonicalOrigin}/${url.search}`, 301);
    }

    const cleanP = p.length > 1 && p.endsWith("/") ? p.slice(0, -1) : p;
    const normP = cleanP === "/status" ? "/" : (cleanP.startsWith("/status/") ? cleanP.slice("/status".length) : cleanP);

    // 4. Token Login / Break-Glass Routes
    const authRes = await handleTokenAuthRoute(request, env, normP, url, isAnalyticsHost, baseHeaders);
    if (authRes) return authRes;

    // 5. Global Server-Side Auth Gate
    const sectionKey = CONSOLE_SECTIONS[normP] || "";
    const auth = await authenticateRequest(request, env);
    if (!auth.ok) {
      const isHtmlNav = Boolean(sectionKey) && !url.searchParams.get("run");
      const cleanQ = new URLSearchParams(url.search); cleanQ.delete("emergency_token");
      const qs = cleanQ.toString(), returnTo = `${CFG.canonicalOrigin}${normP}${qs ? "?" + qs : ""}`;
      const loginUrl = auth.tokenMode ? "/login" : buildZaccountLoginUrl(env, returnTo, true);
      if (auth.reason === "unauthenticated") {
        return isHtmlNav ? new Response(null, { status: 302, headers: { ...baseHeaders, location: loginUrl } }) : Response.json({ ok: false, error: "login_required", loginUrl }, { status: 401, headers: baseHeaders });
      }
      if (auth.reason === "forbidden") {
        return isHtmlNav
          ? new Response(renderAuthGateHtml({ statusCode: 403, title: `无权访问 ${CFG.brandName}`, subtitle: "此控制台仅限被授予 zstatus:read / zstatus:ops 权限或管理员角色的账号访问。", detail: `当前登录账号：${auth.email || "unknown"} · 角色：${auth.role || "user"}`, switchUrl: buildZaccountLoginUrl(env, returnTo, false), showEmergencyForm: false }), { status: 403, headers: { ...baseHeaders, "content-type": "text/html; charset=utf-8" } })
          : Response.json({ ok: false, error: "forbidden", email: auth.email || "", role: auth.role || "" }, { status: 403, headers: baseHeaders });
      }
      const emgAction = tokenMode ? "/login" : (isAnalyticsHost ? "/emergency" : "/status/emergency");
      return isHtmlNav
        ? new Response(renderAuthGateHtml({ statusCode: 503, title: "账号中心暂时不可达", subtitle: "无法连接账号中心校验会话。可使用下方应急逃生口令直接进入控制台。", detail: auth.detail || "auth_unavailable", loginUrl, showEmergencyForm: getAdminSecret(env).length >= 16, emergencyAction: emgAction }), { status: 503, headers: { ...baseHeaders, "content-type": "text/html; charset=utf-8" } })
        : Response.json({ ok: false, error: "auth_unavailable", detail: auth.detail || "" }, { status: 503, headers: baseHeaders });
    }

    // 6. Authenticated Static Assets (Minified + ETag/304 + Long Cache)
    if (normP === "/assets/styles.css") return staticAssetResponse(request, STYLES_CSS, "text/css; charset=utf-8", "private, max-age=86400", { "server-timing": timingHeader(t0, "STATIC") });
    if (normP === "/assets/app.js") return staticAssetResponse(request, APP_JS, "application/javascript; charset=utf-8", "private, max-age=86400", { "server-timing": timingHeader(t0, "STATIC") });
    if (normP === "/assets/catalog.json") return staticAssetResponse(request, CATALOG_JSON, "application/json; charset=utf-8", "private, max-age=3600", { "server-timing": timingHeader(t0, "STATIC") });
    if (normP === "/assets/world-map.json") return staticAssetResponse(request, WORLD_MAP_JSON, "application/json; charset=utf-8", "private, max-age=86400", { "server-timing": timingHeader(t0, "STATIC") });

    // 7. Ops, Edge, Telemetry & MCP APIs
    if (normP === "/ping" || normP === "/api/ping") {
      if (!auth.canOps) return Response.json({ ok: false, status: 403, error: "ops_permission_required" }, { status: 403, headers: baseHeaders });
      const rl = checkPingRateLimit(request.headers.get("cf-connecting-ip") || "anon");
      if (!rl.allowed) return Response.json({ ok: false, status: 429, error: "rate_limited", retryAfterSec: rl.retryAfterSec }, { status: 429, headers: { ...baseHeaders, "retry-after": String(rl.retryAfterSec) } });
      const reg = lookupAllowedPing(url.searchParams.get("url") || "");
      if (!reg) return Response.json({ ok: false, status: 400, error: "url_not_registered" }, { status: 400, headers: baseHeaders });
      const reqMethod = (url.searchParams.get("method") || "GET").toUpperCase();
      if (reqMethod !== reg.method) return Response.json({ ok: false, status: 405, error: "method_not_allowed", allowedMethod: reg.method }, { status: 405, headers: { ...baseHeaders, allow: reg.method } });
      const aliveMode = reg.mode === "alive" || url.searchParams.get("mode") === "alive";
      const pt0 = Date.now();
      try {
        const body = reg.method === "POST" && reg.url.includes("/api/epochlens/guess") ? JSON.stringify({ day: expectedDayIndex(), photo: 0, year: 1965, lat: 40, lon: -74 }) : "{}";
        const r = await fetch(reg.url, reg.method === "POST"
          ? { method: "POST", headers: { "user-agent": "ZalizeAnalyticsPing/8.0", "content-type": "application/json" }, body, signal: AbortSignal.timeout(10000) }
          : { method: "GET", redirect: aliveMode ? "manual" : "follow", headers: { "user-agent": "ZalizeAnalyticsPing/8.0" }, signal: AbortSignal.timeout(10000) });
        const ok = aliveMode ? (r.status >= 200 && r.status < 500) : ((r.status >= 200 && r.status < 400) || (reg.method === "POST" && r.status === 400));
        try { await r.body?.cancel(); } catch {}
        return Response.json({ ok, status: r.status, ms: Date.now() - pt0, edge: r.headers.get("x-dg-nav-edge") || "" }, { headers: { ...baseHeaders, "server-timing": timingHeader(t0) } });
      } catch (e) { return Response.json({ ok: false, status: 0, ms: Date.now() - pt0, error: String(e).slice(0, 80) }, { headers: baseHeaders }); }
    }

    if (normP === "/traffic.json" || normP === "/api/traffic.json") {
      const force = url.searchParams.get("refresh") === "1";
      if (force && !auth.canOps) return Response.json({ ok: false, error: "ops_permission_required" }, { status: 403, headers: baseHeaders });
      const traffic = await loadTraffic(env, force, fetch, force, ctx);
      if (!traffic) return Response.json({ ok: false, error: "traffic_unavailable" }, { status: 503, headers: baseHeaders });
      const hdrs = force ? (traffic._cooldownSec ? { ...baseHeaders, "x-sentinel-cached": "cooldown", "retry-after": String(traffic._cooldownSec) } : baseHeaders) : { "cache-control": "private, max-age=60", "x-robots-tag": "noindex, nofollow" };
      return Response.json(traffic, { headers: { ...hdrs, "server-timing": timingHeader(t0) } });
    }

    if (normP === "/project.json" || normP === "/api/project.json") {
      const item = SITE_BY_ID[String(url.searchParams.get("id") || "").trim()];
      if (!item) return Response.json({ ok: false, error: "project_not_found" }, { status: 404, headers: baseHeaders });
      const force = url.searchParams.get("refresh") === "1";
      if (force && !auth.canOps) return Response.json({ ok: false, error: "ops_permission_required" }, { status: 403, headers: baseHeaders });
      const data = await loadProjectAnalytics(env, item, url.searchParams.get("win") || "d7", force, fetch, force);
      if (!data) return Response.json({ ok: false, error: "project_analytics_unavailable" }, { status: 503, headers: baseHeaders });
      const hdrs = force ? (data._cooldownSec ? { ...baseHeaders, "x-sentinel-cached": "cooldown", "retry-after": String(data._cooldownSec) } : baseHeaders) : { "cache-control": "private, max-age=60", "x-robots-tag": "noindex, nofollow" };
      return Response.json(data, { headers: { ...hdrs, "server-timing": timingHeader(t0) } });
    }

    if (normP === "/telemetry.json" || normP === "/api/telemetry.json") {
      const pid = String(url.searchParams.get("id") || "").trim();
      if (!pid || !SITE_BY_ID[pid]) return Response.json({ ok: false, error: "project_not_found" }, { status: 404, headers: baseHeaders });
      const meta = { tier: "" };
      const data = await queryProjectTelemetry(env, pid, url.searchParams.get("win") || "d7", { ctx, meta });
      return Response.json(data, { headers: { "cache-control": "private, max-age=30", "x-robots-tag": "noindex, nofollow", "server-timing": timingHeader(t0, meta.tier || data.engine || "D1") } });
    }

    if (normP === "/telemetry-overview.json" || normP === "/api/telemetry-overview.json") {
      const meta = { tier: "" };
      const data = await queryTelemetryOverview(env, url.searchParams.get("win") || "d7", { ctx, meta });
      return Response.json(data, { headers: { "cache-control": "private, max-age=30", "x-robots-tag": "noindex, nofollow", "server-timing": timingHeader(t0, meta.tier || data.engine || "D1") } });
    }

    // 7B. v9.0 Product Analytics REST APIs (Events, Funnels, Paths, Retention, Cohorts, Persons, Anomalies)
    const apiJson = (res, cache = "no-store") => Response.json(res, {
      status: res?.status || (res?.ok === false ? 400 : 200),
      headers: { "cache-control": cache, "x-robots-tag": "noindex, nofollow", "server-timing": timingHeader(t0, "v9") },
    });
    if (normP === "/api/events.json") {
      return apiJson(await queryEventsExplorer(env, {
        projectId: url.searchParams.get("id") || "*", win: url.searchParams.get("win") || "d7",
        event: url.searchParams.get("event") || "", prop: url.searchParams.get("prop") || "",
        cohortId: url.searchParams.get("cohort") || "", limit: url.searchParams.get("limit") || 40,
      }, auth));
    }
    if (normP === "/api/retention.json") {
      return apiJson(await queryRetentionAndLifecycle(env, {
        projectId: url.searchParams.get("id") || "*", unit: url.searchParams.get("unit") || "day",
        cohortId: url.searchParams.get("cohort") || "", ctx,
      }), "private, max-age=30");
    }
    if (normP === "/api/paths.json") {
      return apiJson(await queryUserPaths(env, {
        projectId: url.searchParams.get("id") || CFG.defaultProjectId, win: url.searchParams.get("win") || "d7",
        direction: url.searchParams.get("direction") || "forward", anchor: url.searchParams.get("anchor") || "/",
        maxSteps: url.searchParams.get("steps") || 4,
      }));
    }
    if (normP === "/api/anomalies.json") {
      return apiJson(await detectAnomalies(env, { projectId: url.searchParams.get("id") || "*", win: url.searchParams.get("win") || "d7" }));
    }
    if (normP === "/api/funnels/run" && request.method === "POST") {
      let body = {}; try { body = await request.json(); } catch {}
      return apiJson(await runFunnelAnalysis(env, body, auth));
    }
    if (normP === "/api/funnels.json" || normP === "/api/funnels") {
      if (request.method === "GET") return apiJson(await listFunnels(env, url.searchParams.get("id") || ""));
      if (!auth.canOps) return apiJson({ ok: false, status: 403, error: "ops_permission_required" });
      if (request.method === "POST" || request.method === "PUT") {
        let body = {}; try { body = await request.json(); } catch {}
        return apiJson(await saveFunnel(env, body));
      }
      if (request.method === "DELETE") return apiJson(await deleteFunnel(env, url.searchParams.get("id") || ""));
    }
    if (normP.startsWith("/api/funnels/") && request.method === "DELETE") {
      if (!auth.canOps) return apiJson({ ok: false, status: 403, error: "ops_permission_required" });
      return apiJson(await deleteFunnel(env, decodeURIComponent(normP.slice("/api/funnels/".length))));
    }
    if (normP === "/api/cohorts/compare" && request.method === "POST") {
      let body = {}; try { body = await request.json(); } catch {}
      return apiJson(await compareCohorts(env, body, auth));
    }
    if (normP === "/api/cohorts.json" || normP === "/api/cohorts") {
      if (request.method === "GET") {
        const evalId = url.searchParams.get("evaluate") || "";
        const pid = url.searchParams.get("id") || "*";
        const base = await listCohorts(env, pid);
        if (evalId) base.evaluation = await evaluateCohort(env, evalId, { projectId: pid }, auth);
        return apiJson(base);
      }
      if (!auth.canOps) return apiJson({ ok: false, status: 403, error: "ops_permission_required" });
      if (request.method === "POST" || request.method === "PUT") {
        let body = {}; try { body = await request.json(); } catch {}
        return apiJson(await saveCohort(env, body));
      }
      if (request.method === "DELETE") return apiJson(await deleteCohort(env, url.searchParams.get("id") || ""));
    }
    if (normP.startsWith("/api/cohorts/") && request.method === "DELETE") {
      if (!auth.canOps) return apiJson({ ok: false, status: 403, error: "ops_permission_required" });
      return apiJson(await deleteCohort(env, decodeURIComponent(normP.slice("/api/cohorts/".length))));
    }
    if (normP === "/api/persons.json" || normP === "/api/persons") {
      return apiJson(await listPersons(env, {
        projectId: url.searchParams.get("id") || "*", kind: url.searchParams.get("kind") || "all",
        q: url.searchParams.get("q") || "", cohortId: url.searchParams.get("cohort") || "",
        limit: url.searchParams.get("limit") || 30, offset: url.searchParams.get("offset") || 0,
      }, auth));
    }
    if (normP.startsWith("/api/persons/")) {
      const personId = decodeURIComponent(normP.slice("/api/persons/".length));
      return apiJson(await inspectPersonTimeline(env, personId, { limit: url.searchParams.get("limit") || 80 }, auth));
    }
    if (normP === "/api/sql" && request.method === "POST") {
      let body = {}; try { body = await request.json(); } catch {}
      return apiJson(await executeSafeAnalyticsSql(env, body?.sql || "", auth));
    }
    if (normP === "/api/ai/analyze" && request.method === "POST") {
      let body = {}; try { body = await request.json(); } catch {}
      return apiJson(await runAiAnalysis(env, body, auth, fetch));
    }
    if (normP === "/api/ai/briefing" && request.method === "POST") {
      if (!auth.canOps) return apiJson({ ok: false, status: 403, error: "ops_permission_required" });
      let body = {}; try { body = await request.json(); } catch {}
      return apiJson(await generateWeeklyBriefing(env, body, fetch));
    }
    if (normP === "/api/insights.json") {
      return apiJson(await listInsights(env, url.searchParams.get("limit") || 20));
    }

    if (normP === "/mcp") return handleStatusMcp(request, env, auth, fetch);
    if (normP.startsWith("/api/") && normP !== "/api/status.json") {
      return apiJson({ ok: false, status: 404, error: "not_found" });
    }

    const forceRun = normP === "/run" || url.searchParams.get("run") === "1";
    if (forceRun && !auth.canOps) return Response.json({ ok: false, error: "ops_permission_required" }, { status: 403, headers: baseHeaders });

    let { report, tier } = await readCachedReport(env, ctx);
    let cooldownSec = 0;
    if (forceRun) {
      const ageMs = report?.checkedAt ? (Date.now() - Date.parse(report.checkedAt)) : Infinity;
      let lockUntil = 0;
      try { lockUntil = Number(await env?.STATE?.get(KV_RUN_LOCK_KEY)) || 0; } catch {}
      const rem = report ? Math.max(RUN_COOLDOWN_MS - ageMs, lockUntil - Date.now()) : 0;
      if (report && rem > 0) { cooldownSec = Math.ceil(rem / 1000); report = { ...report, _cooldownSec: cooldownSec }; }
      else {
        if (env?.STATE) await env.STATE.put(KV_RUN_LOCK_KEY, String(Date.now() + RUN_COOLDOWN_MS), { expirationTtl: 60 }).catch(() => {});
        invalidateReportCache(env);
        report = null;
      }
    }

    if (!report) {
      report = await runAllChecks();
      if (env?.STATE) {
        await env.STATE.put(KV_REPORT_KEY, JSON.stringify(report), { expirationTtl: 86400 * 7 }).catch(() => {});
        await recordHistory(env, report);
      }
    }

    if (sectionKey) {
      const [history, traffic] = await Promise.all([loadHistory(env, report, ctx), loadTraffic(env, false, fetch, false, ctx)]);
      const apiBase = isAnalyticsHost ? "" : "/status";
      return new Response(renderStatusHtml(report, history, traffic, auth, zaccountUrl, sectionKey, apiBase, tokenMode ? "token" : "sso"), {
        status: 200,
        headers: { ...baseHeaders, "content-type": "text/html; charset=utf-8", "server-timing": timingHeader(t0, tier) },
      });
    }
    const respHeaders = cooldownSec > 0 ? { ...baseHeaders, "x-sentinel-cached": "cooldown", "retry-after": String(cooldownSec) } : baseHeaders;
    return Response.json(report, { status: report.ok ? 200 : 503, headers: { ...respHeaders, "server-timing": timingHeader(t0, tier) } });
  },

  async scheduled(controller, env) {
    const [report] = await Promise.all([runAllChecks(), loadTraffic(env, true).catch(() => null), pruneOldTelemetry(env).catch(() => 0)]);
    const failedIds = report.failed.map((f) => f.id).sort();
    let prevFailed = [];
    if (env?.STATE) {
      try { const raw = await env.STATE.get(KV_FAILED_KEY); if (raw) prevFailed = JSON.parse(raw); } catch {}
      await env.STATE.put(KV_REPORT_KEY, JSON.stringify(report), { expirationTtl: 86400 * 7 });
      await env.STATE.put(KV_FAILED_KEY, JSON.stringify(failedIds), { expirationTtl: 86400 * 7 });
      await recordHistory(env, report);
    }
    await dispatchAlerts(env, report, failedIds.filter((id) => !prevFailed.includes(id)), prevFailed.filter((id) => !failedIds.includes(id)));
    // On Mondays at the 00:25 UTC run, generate and archive the weekly product intelligence briefing
    const now = new Date();
    if (now.getUTCDay() === 1 && now.getUTCHours() === 0) {
      await generateWeeklyBriefing(env, { dispatch: String(env?.WEEKLY_BRIEFING_DISPATCH || "") === "1" }).catch(() => null);
    }
  },
};
