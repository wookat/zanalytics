// zanalytics v8.0 — 100x-1000x First-Party Telemetry Engine (Cached CryptoKey/LRU + L1 SWR + L2 Edge + D1 Rollups)
import { CFG, SITE_BY_ID } from "./generated.js";
import { ENC, RateLimiter, SWRStore, edgeCacheRead, edgeCacheWrite } from "./cache.js";
import { isOwnedHostname } from "./probes.js";

const VALID_PLATFORMS = new Set(["web", "miniprogram", "desktop", "extension", "api"]);
const VALID_DEVICES = new Set(["desktop", "mobile", "tablet"]);
const BOT_UA_RE = /bot|crawler|spider|slurp|headless|lighthouse|pingdom|uptimerobot|curl\/|wget\/|python-requests/i;
const SAFE_EVENT_RE = /^[a-zA-Z0-9_.:-]{1,48}$/;

const telLimiter = new RateLimiter(60_000, 120, 1024);
const hashKeyCache = new Map();
const visitorLru = new Map(); // (ym|salt|pid|ip|ua) -> 16-char hex
const dbCacheMap = new WeakMap(); // plain mock db -> state (test isolation)
const prodDbState = { swr: new SWRStore(256), hasRollups: null, epoch: 1 };

function getDbState(db) {
  // Real Cloudflare Workers D1Database bindings may get a fresh JS proxy per request;
  // share a single isolate-level SWR state for native D1 bindings while isolating plain mock objects in tests.
  if (db && db.constructor && db.constructor !== Object) return prodDbState;
  let s = dbCacheMap.get(db);
  if (!s) { s = { swr: new SWRStore(256), hasRollups: null, epoch: 1 }; dbCacheMap.set(db, s); }
  return s;
}

async function detectRollups(db) {
  const st = getDbState(db);
  if (st.hasRollups !== null) return st.hasRollups;
  try {
    const row = await db.prepare("SELECT 1 AS has_rollups FROM sqlite_master WHERE type='table' AND name='telemetry_rollup_hourly' LIMIT 1").bind().first();
    st.hasRollups = Boolean(row && row.has_rollups === 1);
  } catch {
    st.hasRollups = false;
  }
  return st.hasRollups;
}

export function isAllowedCollectOrigin(originHeader) {
  const raw = String(originHeader || "").trim();
  if (!raw || raw === "null") return true;
  try {
    const h = new URL(raw).hostname.toLowerCase();
    return h === "localhost" || h === "127.0.0.1" || isOwnedHostname(h);
  } catch { return false; }
}

export function collectCorsHeaders(request) {
  const origin = request.headers.get("origin");
  return {
    "access-control-allow-origin": origin && isAllowedCollectOrigin(origin) ? origin : "*",
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "content-type, x-telemetry-platform",
    "access-control-max-age": "86400",
    "cache-control": "no-store",
    "x-robots-tag": "noindex, nofollow",
    vary: "Origin",
  };
}

const inferDevice = (ua) => /ipad|tablet|playbook|silk/i.test(ua) ? "tablet" : (/mobi|android|iphone|ipod/i.test(ua) ? "mobile" : "desktop");
const cleanRef = (raw) => {
  const s = String(raw || "").trim();
  if (!s) return "";
  try { return new URL(s.includes("://") ? s : "https://" + s).hostname.toLowerCase().slice(0, 120); }
  catch { return s.toLowerCase().replace(/[^a-z0-9.-]/g, "").slice(0, 120); }
};

export async function computeVisitorHash(env, projectId, ip, ua, nowDate = new Date()) {
  const ym = nowDate.toISOString().slice(0, 7);
  const salt = String(env?.EMERGENCY_TOKEN || env?.ADMIN_TOKEN || "zalize-telemetry-salt-v8").slice(0, 32);
  const uaShort = String(ua || "").slice(0, 120);
  const lruKey = `${ym}|${projectId}|${ip}|${uaShort}`;
  const hit = visitorLru.get(lruKey);
  if (hit) return hit;

  const keyId = `${ym}:${salt}`;
  let key = hashKeyCache.get(keyId);
  if (!key) {
    if (hashKeyCache.size > 8) hashKeyCache.clear();
    key = await crypto.subtle.importKey("raw", ENC.encode(keyId), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    hashKeyCache.set(keyId, key);
  }
  const bytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, ENC.encode(`${projectId}:${ip}:${uaShort}`)));
  let hex = "";
  for (let i = 0; i < 8; i++) hex += bytes[i].toString(16).padStart(2, "0");
  if (visitorLru.size >= 4096) visitorLru.delete(visitorLru.keys().next().value);
  visitorLru.set(lruKey, hex);
  return hex;
}

export function sanitizeCollectEvent(raw, fallbackUa = "", fallbackCountry = "") {
  if (!raw || typeof raw !== "object") return null;
  const projectId = String(raw.project || raw.project_id || "").trim();
  if (!projectId || !SITE_BY_ID[projectId]) return null;
  const rawEv = String(raw.event || "pageview").trim();
  const event = SAFE_EVENT_RE.test(rawEv) ? rawEv : "pageview";
  let path = String(raw.path || "/").split("?")[0].trim().slice(0, 240);
  if (!path.startsWith("/")) path = "/" + path;
  const rawPlat = String(raw.platform || "web").trim().toLowerCase();
  const rawDev = String(raw.device || "").trim().toLowerCase();
  const durRaw = Number(raw.duration_ms ?? raw.durationMs ?? 0);
  let propsJson = "";
  if (raw.props && typeof raw.props === "object") {
    try { const s = JSON.stringify(raw.props); if (s.length <= 512) propsJson = s; } catch {}
  }
  return {
    projectId, event, path,
    referrerHost: cleanRef(raw.referrer || raw.referrer_host || ""),
    utmSource: String(raw.utm_source || "").trim().slice(0, 64),
    utmMedium: String(raw.utm_medium || "").trim().slice(0, 64),
    utmCampaign: String(raw.utm_campaign || "").trim().slice(0, 64),
    sessionId: String(raw.sid || raw.session_id || "").trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32),
    platform: VALID_PLATFORMS.has(rawPlat) ? rawPlat : "web",
    country: String(raw.country || fallbackCountry || "").trim().toUpperCase().slice(0, 8),
    device: VALID_DEVICES.has(rawDev) ? rawDev : inferDevice(fallbackUa),
    durationMs: Number.isFinite(durRaw) && durRaw > 0 ? Math.min(1800000, Math.round(durRaw)) : 0,
    propsJson,
  };
}

export async function ingestTelemetryEvents(request, env, ctx) {
  const cors = collectCorsHeaders(request);
  const origin = request.headers.get("origin");
  if (origin && !isAllowedCollectOrigin(origin)) {
    return Response.json({ ok: false, error: "origin_not_allowed" }, { status: 403, headers: cors });
  }
  const ip = request.headers.get("cf-connecting-ip") || "anon";
  const rl = telLimiter.check(ip);
  if (!rl.allowed) return new Response(null, { status: 429, headers: { ...cors, "retry-after": String(rl.retryAfterSec) } });
  const ua = request.headers.get("user-agent") || "";
  if (BOT_UA_RE.test(ua)) return new Response(null, { status: 204, headers: cors });

  let rawText = "";
  try { rawText = await request.text(); } catch { return new Response(null, { status: 400, headers: cors }); }
  if (!rawText || rawText.length > 32768) return new Response(null, { status: 400, headers: cors });
  let payload;
  try { payload = JSON.parse(rawText); } catch { return new Response(null, { status: 400, headers: cors }); }

  const list = Array.isArray(payload?.events) ? payload.events.slice(0, 20) : (Array.isArray(payload) ? payload.slice(0, 20) : [payload]);
  const country = request.headers.get("cf-ipcountry") || "";
  const valid = list.map((it) => sanitizeCollectEvent(it, ua, country)).filter(Boolean);
  if (!valid.length || !env?.TELEMETRY_DB) return new Response(null, { status: 204, headers: cors });

  const db = env.TELEMETRY_DB;
  const nowDate = new Date(), ts = Math.floor(nowDate.getTime() / 1000);
  const bucketHour = Math.floor(ts / 3600) * 3600, day = nowDate.toISOString().slice(0, 10);
  const stmts = [];
  const rawSql = "INSERT INTO telemetry_events (project_id, event, path, referrer_host, utm_source, utm_medium, utm_campaign, visitor_hash, session_id, platform, country, device, duration_ms, props_json, ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";
  const hasRollups = await detectRollups(db);
  const hourlyAgg = new Map(), dimAgg = new Map();

  for (const ev of valid) {
    const vh = await computeVisitorHash(env, ev.projectId, ip, ua, nowDate);
    stmts.push(db.prepare(rawSql).bind(
      ev.projectId, ev.event, ev.path, ev.referrerHost, ev.utmSource, ev.utmMedium, ev.utmCampaign,
      vh, ev.sessionId || vh, ev.platform, ev.country, ev.device, ev.durationMs, ev.propsJson, ts
    ));
    if (hasRollups) {
      const hk = `${ev.projectId}|${bucketHour}`;
      const h = hourlyAgg.get(hk) || { pid: ev.projectId, pv: 0, ce: 0, lc: 0, dur: 0 };
      if (ev.event === "pageview") h.pv++; else if (ev.event === "leave") { if (ev.durationMs > 0) { h.lc++; h.dur += ev.durationMs; } } else h.ce++;
      hourlyAgg.set(hk, h);
      const addDim = (type, key, dur = 0, lc = 0) => {
        if (!key && type !== "ref") return;
        const dk = `${ev.projectId}\0${type}\0${key}`;
        const d = dimAgg.get(dk) || { pid: ev.projectId, type, key, hits: 0, dur: 0, lc: 0 };
        d.hits += 1; d.dur += dur; d.lc += lc;
        dimAgg.set(dk, d);
      };
      if (ev.event === "pageview") {
        addDim("path", ev.path);
        addDim("ref", ev.referrerHost);
        if (ev.utmSource) addDim("utm", `${ev.utmSource}\t${ev.utmMedium}\t${ev.utmCampaign}`);
      } else if (ev.event === "leave" && ev.durationMs > 0) {
        addDim("path", ev.path, ev.durationMs, 1);
      } else if (ev.event !== "leave") {
        addDim("event", ev.event);
      }
      addDim("platform", ev.platform);
      if (ev.country) addDim("country", ev.country);
    }
  }
  if (hasRollups) {
    const hSql = "INSERT INTO telemetry_rollup_hourly (project_id, bucket_hour, pageviews, custom_events, leave_count, duration_ms_sum, last_ts) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(project_id, bucket_hour) DO UPDATE SET pageviews=pageviews+excluded.pageviews, custom_events=custom_events+excluded.custom_events, leave_count=leave_count+excluded.leave_count, duration_ms_sum=duration_ms_sum+excluded.duration_ms_sum, last_ts=MAX(last_ts, excluded.last_ts)";
    for (const h of hourlyAgg.values()) stmts.push(db.prepare(hSql).bind(h.pid, bucketHour, h.pv, h.ce, h.lc, h.dur, ts));
    const dSql = "INSERT INTO telemetry_rollup_dims (project_id, day, dim_type, dim_key, hits, duration_ms_sum, leave_count) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(project_id, day, dim_type, dim_key) DO UPDATE SET hits=hits+excluded.hits, duration_ms_sum=duration_ms_sum+excluded.duration_ms_sum, leave_count=leave_count+excluded.leave_count";
    for (const d of dimAgg.values()) stmts.push(db.prepare(dSql).bind(d.pid, day, d.type, d.key, d.hits, d.dur, d.lc));
  }
  const dbSt = getDbState(db);
  dbSt.epoch += 1;
  dbSt.swr.invalidate();
  const wp = db.batch(stmts).catch(() => null);
  if (ctx?.waitUntil) ctx.waitUntil(wp); else await wp;
  return new Response(null, { status: 204, headers: cors });
}

export async function queryProjectTelemetry(env, projectId, rawWin = "d7", opts = {}) {
  const win = ["today", "d7", "d30"].includes(rawWin) ? rawWin : "d7";
  if (!env?.TELEMETRY_DB) return { ok: true, available: false, reason: "telemetry_db_not_bound", win, projectId };
  const db = env.TELEMETRY_DB, dbSt = getDbState(db);
  const cacheKey = `proj:${projectId}:${win}`;
  const edgeUrl = `https://cache.zanalytics.internal/tel/proj/${encodeURIComponent(projectId)}/${win}?e=${dbSt.epoch}`;

  const compute = async () => {
    if (!opts.bypassCache) {
      const l2 = await edgeCacheRead(edgeUrl);
      if (l2) return l2;
    }
    const nowSec = Math.floor(Date.now() / 1000), isHourly = win === "today", days = isHourly ? 1 : (win === "d30" ? 30 : 7);
    const sinceTs = nowSec - days * 86400, sinceDay = new Date(sinceTs * 1000).toISOString().slice(0, 10);
    const hasRollups = await detectRollups(db);
    let data;

    if (hasRollups) {
      const bExpr = isHourly ? "strftime('%Y-%m-%dT%H:00', bucket_hour, 'unixepoch')" : "strftime('%Y-%m-%d', bucket_hour, 'unixepoch')";
      const [uniqR, bounceR, retR, seriesR, dimsR] = await Promise.all([
        db.prepare("SELECT COUNT(DISTINCT visitor_hash) AS uv, COUNT(DISTINCT session_id) AS sessions FROM telemetry_events WHERE project_id = ? AND ts >= ?").bind(projectId, sinceTs).first(),
        db.prepare("SELECT COUNT(*) AS total_sess, SUM(CASE WHEN pv = 1 THEN 1 ELSE 0 END) AS bounce_sess FROM (SELECT session_id, COUNT(*) AS pv FROM telemetry_events WHERE project_id = ? AND ts >= ? AND event = 'pageview' GROUP BY session_id)").bind(projectId, sinceTs).first(),
        db.prepare("SELECT COUNT(*) AS ret_uv FROM (SELECT visitor_hash FROM telemetry_events WHERE project_id = ? AND ts >= ? GROUP BY visitor_hash HAVING COUNT(DISTINCT session_id) >= 2)").bind(projectId, sinceTs).first(),
        db.prepare(`SELECT ${bExpr} AS bucket, SUM(pageviews) AS pageviews, SUM(custom_events) AS events, SUM(leave_count) AS lc, SUM(duration_ms_sum) AS dur FROM telemetry_rollup_hourly WHERE project_id = ? AND bucket_hour >= ? GROUP BY bucket ORDER BY bucket ASC`).bind(projectId, Math.floor(sinceTs / 3600) * 3600).all(),
        db.prepare("SELECT dim_type, dim_key, SUM(hits) AS hits, SUM(duration_ms_sum) AS dur, SUM(leave_count) AS lc FROM telemetry_rollup_dims WHERE project_id = ? AND day >= ? GROUP BY dim_type, dim_key ORDER BY hits DESC").bind(projectId, sinceDay).all(),
      ]);
      let pageviews = 0, customEvents = 0, lcTot = 0, durTot = 0;
      const series = (seriesR?.results || []).map((r) => {
        const pv = +r.pageviews || 0, ev = +r.events || 0;
        pageviews += pv; customEvents += ev; lcTot += +r.lc || 0; durTot += +r.dur || 0;
        const k = String(r.bucket || "");
        return { key: k, label: isHourly ? k.slice(11, 16) : k, uv: pv, pageviews: pv, events: ev };
      });
      const byType = { ref: [], utm: [], event: [], path: [], platform: [], country: [] };
      for (const r of (dimsR?.results || [])) if (byType[r.dim_type]) byType[r.dim_type].push(r);
      const uv = +uniqR?.uv || 0, sessions = +uniqR?.sessions || 0;
      const totSess = +bounceR?.total_sess || 0, bounceSess = +bounceR?.bounce_sess || 0, retUv = +retR?.ret_uv || 0;
      data = {
        ok: true, available: true, hasData: (pageviews + customEvents) > 0, version: CFG.version, fetchedAt: new Date().toISOString(),
        projectId, win, granularity: isHourly ? "hour" : "day", engine: "rollup",
        summary: {
          uv, sessions, pageviews, customEvents,
          avgDurationSec: lcTot > 0 ? Math.round((durTot / lcTot) / 1000) : 0,
          bounceRatePct: totSess > 0 ? Number(((bounceSess / totSess) * 100).toFixed(1)) : 0,
          returningUv: retUv, returningPct: uv > 0 ? Number(((retUv / uv) * 100).toFixed(1)) : 0,
        },
        series,
        referrers: byType.ref.slice(0, 12).map((r) => ({ host: String(r.dim_key || "") || "(direct)", uv: +r.hits || 0, pageviews: +r.hits || 0 })),
        utms: byType.utm.slice(0, 10).map((r) => { const [source = "", medium = "", campaign = ""] = String(r.dim_key || "").split("\t"); return { source, medium, campaign, uv: +r.hits || 0, pageviews: +r.hits || 0 }; }),
        events: byType.event.slice(0, 12).map((r) => ({ name: String(r.dim_key || ""), uv: +r.hits || 0, count: +r.hits || 0 })),
        paths: byType.path.slice(0, 15).map((r) => ({ path: String(r.dim_key || "/"), uv: +r.hits || 0, pageviews: +r.hits || 0, avgDurationSec: +r.lc > 0 ? Math.round((+r.dur / +r.lc) / 1000) : 0 })),
        platforms: byType.platform.map((r) => ({ platform: String(r.dim_key || "web"), uv: +r.hits || 0, count: +r.hits || 0 })),
        countries: byType.country.slice(0, 10).map((r) => ({ code: String(r.dim_key || ""), uv: +r.hits || 0, count: +r.hits || 0 })),
      };
    } else {
      const bExpr = isHourly ? "strftime('%Y-%m-%dT%H:00', ts, 'unixepoch')" : "strftime('%Y-%m-%d', ts, 'unixepoch')";
      const [sumRes, bounceRes, retRes, seriesRes, refRes, utmRes, evtRes, pathRes, platRes, geoRes] = await Promise.all([
        db.prepare("SELECT COUNT(DISTINCT visitor_hash) AS uv, COUNT(DISTINCT session_id) AS sessions, SUM(CASE WHEN event = 'pageview' THEN 1 ELSE 0 END) AS pageviews, SUM(CASE WHEN event NOT IN ('pageview', 'leave') THEN 1 ELSE 0 END) AS custom_events, AVG(CASE WHEN event = 'leave' AND duration_ms > 0 THEN duration_ms END) AS avg_dur_ms FROM telemetry_events WHERE project_id = ? AND ts >= ?").bind(projectId, sinceTs).first(),
        db.prepare("SELECT COUNT(*) AS total_sess, SUM(CASE WHEN pv = 1 THEN 1 ELSE 0 END) AS bounce_sess FROM (SELECT session_id, COUNT(*) AS pv FROM telemetry_events WHERE project_id = ? AND ts >= ? AND event = 'pageview' GROUP BY session_id)").bind(projectId, sinceTs).first(),
        db.prepare("SELECT COUNT(*) AS ret_uv FROM (SELECT visitor_hash FROM telemetry_events WHERE project_id = ? AND ts >= ? GROUP BY visitor_hash HAVING COUNT(DISTINCT session_id) >= 2 OR COUNT(DISTINCT strftime('%Y-%m-%d', ts, 'unixepoch')) >= 2)").bind(projectId, sinceTs).first(),
        db.prepare(`SELECT ${bExpr} AS bucket, COUNT(DISTINCT visitor_hash) AS uv, SUM(CASE WHEN event = 'pageview' THEN 1 ELSE 0 END) AS pageviews, SUM(CASE WHEN event NOT IN ('pageview', 'leave') THEN 1 ELSE 0 END) AS events FROM telemetry_events WHERE project_id = ? AND ts >= ? GROUP BY bucket ORDER BY bucket ASC`).bind(projectId, sinceTs).all(),
        db.prepare("SELECT referrer_host AS ref, COUNT(DISTINCT visitor_hash) AS uv, COUNT(*) AS pageviews FROM telemetry_events WHERE project_id = ? AND ts >= ? AND event = 'pageview' GROUP BY referrer_host ORDER BY uv DESC, pageviews DESC LIMIT 12").bind(projectId, sinceTs).all(),
        db.prepare("SELECT utm_source, utm_medium, utm_campaign, COUNT(DISTINCT visitor_hash) AS uv, COUNT(*) AS pageviews FROM telemetry_events WHERE project_id = ? AND ts >= ? AND event = 'pageview' AND utm_source != '' GROUP BY utm_source, utm_medium, utm_campaign ORDER BY uv DESC, pageviews DESC LIMIT 10").bind(projectId, sinceTs).all(),
        db.prepare("SELECT event, COUNT(DISTINCT visitor_hash) AS uv, COUNT(*) AS total FROM telemetry_events WHERE project_id = ? AND ts >= ? AND event NOT IN ('pageview', 'leave') GROUP BY event ORDER BY total DESC LIMIT 12").bind(projectId, sinceTs).all(),
        db.prepare("SELECT path, COUNT(DISTINCT visitor_hash) AS uv, SUM(CASE WHEN event = 'pageview' THEN 1 ELSE 0 END) AS pageviews, AVG(CASE WHEN event = 'leave' AND duration_ms > 0 THEN duration_ms END) AS avg_dur_ms FROM telemetry_events WHERE project_id = ? AND ts >= ? AND event IN ('pageview', 'leave') GROUP BY path ORDER BY pageviews DESC, uv DESC LIMIT 15").bind(projectId, sinceTs).all(),
        db.prepare("SELECT platform, COUNT(DISTINCT visitor_hash) AS uv, COUNT(*) AS total FROM telemetry_events WHERE project_id = ? AND ts >= ? GROUP BY platform ORDER BY uv DESC").bind(projectId, sinceTs).all(),
        db.prepare("SELECT country, COUNT(DISTINCT visitor_hash) AS uv, COUNT(*) AS total FROM telemetry_events WHERE project_id = ? AND ts >= ? AND country != '' GROUP BY country ORDER BY uv DESC LIMIT 10").bind(projectId, sinceTs).all(),
      ]);
      const uv = +sumRes?.uv || 0, sessions = +sumRes?.sessions || 0, pageviews = +sumRes?.pageviews || 0, customEvents = +sumRes?.custom_events || 0;
      const totSess = +bounceRes?.total_sess || 0, bounceSess = +bounceRes?.bounce_sess || 0, retUv = +retRes?.ret_uv || 0;
      data = {
        ok: true, available: true, hasData: (pageviews + customEvents) > 0, version: CFG.version, fetchedAt: new Date().toISOString(),
        projectId, win, granularity: isHourly ? "hour" : "day",
        summary: { uv, sessions, pageviews, customEvents, avgDurationSec: sumRes?.avg_dur_ms ? Math.round(+sumRes.avg_dur_ms / 1000) : 0, bounceRatePct: totSess > 0 ? Number(((bounceSess / totSess) * 100).toFixed(1)) : 0, returningUv: retUv, returningPct: uv > 0 ? Number(((retUv / uv) * 100).toFixed(1)) : 0 },
        series: (seriesRes?.results || []).map((r) => ({ key: String(r.bucket || ""), label: isHourly ? String(r.bucket || "").slice(11, 16) : String(r.bucket || ""), uv: +r.uv || 0, pageviews: +r.pageviews || 0, events: +r.events || 0 })),
        referrers: (refRes?.results || []).map((r) => ({ host: String(r.ref || "") || "(direct)", uv: +r.uv || 0, pageviews: +r.pageviews || 0 })),
        utms: (utmRes?.results || []).map((r) => ({ source: String(r.utm_source || ""), medium: String(r.utm_medium || ""), campaign: String(r.utm_campaign || ""), uv: +r.uv || 0, pageviews: +r.pageviews || 0 })),
        events: (evtRes?.results || []).map((r) => ({ name: String(r.event || ""), uv: +r.uv || 0, count: +r.total || 0 })),
        paths: (pathRes?.results || []).map((r) => ({ path: String(r.path || "/"), uv: +r.uv || 0, pageviews: +r.pageviews || 0, avgDurationSec: r.avg_dur_ms ? Math.round(+r.avg_dur_ms / 1000) : 0 })),
        platforms: (platRes?.results || []).map((r) => ({ platform: String(r.platform || "web"), uv: +r.uv || 0, count: +r.total || 0 })),
        countries: (geoRes?.results || []).map((r) => ({ code: String(r.country || ""), uv: +r.uv || 0, count: +r.total || 0 })),
      };
    }
    edgeCacheWrite(edgeUrl, data, 20, opts.ctx);
    return data;
  };

  if (opts.bypassCache) return compute();
  const { value, tier } = await dbSt.swr.wrap(cacheKey, 15_000, 120_000, compute, opts.ctx);
  if (opts.meta) opts.meta.tier = tier === "MISS" ? (value?.engine || "D1") : tier;
  return value;
}

export async function queryTelemetryOverview(env, rawWin = "d7", opts = {}) {
  const win = ["today", "d7", "d30"].includes(rawWin) ? rawWin : "d7";
  if (!env?.TELEMETRY_DB) return { ok: true, available: false, reason: "telemetry_db_not_bound", win };
  const db = env.TELEMETRY_DB, dbSt = getDbState(db);
  const cacheKey = `ov:${win}`;
  const edgeUrl = `https://cache.zanalytics.internal/tel/ov/${win}?e=${dbSt.epoch}`;

  const compute = async () => {
    if (!opts.bypassCache) {
      const l2 = await edgeCacheRead(edgeUrl);
      if (l2) return l2;
    }
    const nowSec = Math.floor(Date.now() / 1000), isHourly = win === "today", days = isHourly ? 1 : (win === "d30" ? 30 : 7);
    const sinceTs = nowSec - days * 86400, sinceDay = new Date(sinceTs * 1000).toISOString().slice(0, 10);
    const hasRollups = await detectRollups(db);
    let data;

    if (hasRollups) {
      const bExpr = isHourly ? "strftime('%Y-%m-%dT%H:00', bucket_hour, 'unixepoch')" : "strftime('%Y-%m-%d', bucket_hour, 'unixepoch')";
      const [uniqR, seriesR, projR, dimsR] = await Promise.all([
        db.prepare("SELECT COUNT(DISTINCT visitor_hash) AS uv, COUNT(DISTINCT session_id) AS sessions FROM telemetry_events WHERE ts >= ?").bind(sinceTs).first(),
        db.prepare(`SELECT ${bExpr} AS bucket, SUM(pageviews) AS pageviews, SUM(custom_events) AS events FROM telemetry_rollup_hourly WHERE bucket_hour >= ? GROUP BY bucket ORDER BY bucket ASC`).bind(Math.floor(sinceTs / 3600) * 3600).all(),
        db.prepare("SELECT project_id, SUM(pageviews) AS pageviews, SUM(custom_events) AS custom_events, SUM(leave_count) AS lc, SUM(duration_ms_sum) AS dur, MAX(last_ts) AS last_ts FROM telemetry_rollup_hourly WHERE bucket_hour >= ? GROUP BY project_id ORDER BY pageviews DESC LIMIT 40").bind(Math.floor(sinceTs / 3600) * 3600).all(),
        db.prepare("SELECT dim_type, dim_key, project_id, SUM(hits) AS hits FROM telemetry_rollup_dims WHERE day >= ? AND dim_type IN ('ref','utm','event','platform') GROUP BY dim_type, dim_key, project_id ORDER BY hits DESC").bind(sinceDay).all(),
      ]);
      let pageviews = 0, customEvents = 0, lcTot = 0, durTot = 0;
      const projects = (projR?.results || []).map((r) => {
        const pid = String(r.project_id || ""), meta = SITE_BY_ID[pid];
        const pv = +r.pageviews || 0, ce = +r.custom_events || 0, lc = +r.lc || 0, dur = +r.dur || 0;
        pageviews += pv; customEvents += ce; lcTot += lc; durTot += dur;
        return { projectId: pid, name: meta ? meta.name : pid, major: meta ? meta.major : "", url: meta ? meta.url : "", uv: pv, sessions: pv, pageviews: pv, customEvents: ce, avgDurationSec: lc > 0 ? Math.round((dur / lc) / 1000) : 0, lastTs: +r.last_ts || 0 };
      });
      const refM = new Map(), utmM = new Map(), platM = new Map(), evList = [];
      for (const r of (dimsR?.results || [])) {
        const h = +r.hits || 0;
        if (r.dim_type === "ref") refM.set(r.dim_key, (refM.get(r.dim_key) || 0) + h);
        else if (r.dim_type === "utm") utmM.set(r.dim_key, (utmM.get(r.dim_key) || 0) + h);
        else if (r.dim_type === "platform") platM.set(r.dim_key, (platM.get(r.dim_key) || 0) + h);
        else if (r.dim_type === "event") {
          const pid = String(r.project_id || ""), meta = SITE_BY_ID[pid];
          evList.push({ name: String(r.dim_key || ""), projectId: pid, projectName: meta ? meta.name : pid, uv: h, count: h });
        }
      }
      data = {
        ok: true, available: true, hasData: (pageviews + customEvents) > 0, version: CFG.version, fetchedAt: new Date().toISOString(),
        win, granularity: isHourly ? "hour" : "day", engine: "rollup",
        summary: { uv: +uniqR?.uv || 0, sessions: +uniqR?.sessions || 0, activeProjects: projects.length, pageviews, customEvents, avgDurationSec: lcTot > 0 ? Math.round((durTot / lcTot) / 1000) : 0 },
        series: (seriesR?.results || []).map((r) => ({ key: String(r.bucket || ""), label: isHourly ? String(r.bucket || "").slice(11, 16) : String(r.bucket || ""), uv: +r.pageviews || 0, pageviews: +r.pageviews || 0, events: +r.events || 0 })),
        projects,
        referrers: [...refM.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, v]) => ({ host: k || "(direct)", uv: v, pageviews: v })),
        utms: [...utmM.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => { const [source = "", medium = "", campaign = ""] = k.split("\t"); return { source, medium, campaign, uv: v, pageviews: v }; }),
        events: evList.sort((a, b) => b.count - a.count).slice(0, 15),
        platforms: [...platM.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ platform: k || "web", uv: v, count: v })),
      };
    } else {
      const bExpr = isHourly ? "strftime('%Y-%m-%dT%H:00', ts, 'unixepoch')" : "strftime('%Y-%m-%d', ts, 'unixepoch')";
      const [sumRes, seriesRes, projRes, refRes, utmRes, evtRes, platRes] = await Promise.all([
        db.prepare("SELECT COUNT(DISTINCT visitor_hash) AS uv, COUNT(DISTINCT session_id) AS sessions, COUNT(DISTINCT project_id) AS active_projects, SUM(CASE WHEN event = 'pageview' THEN 1 ELSE 0 END) AS pageviews, SUM(CASE WHEN event NOT IN ('pageview', 'leave') THEN 1 ELSE 0 END) AS custom_events, AVG(CASE WHEN event = 'leave' AND duration_ms > 0 THEN duration_ms END) AS avg_dur_ms FROM telemetry_events WHERE ts >= ?").bind(sinceTs).first(),
        db.prepare(`SELECT ${bExpr} AS bucket, COUNT(DISTINCT visitor_hash) AS uv, SUM(CASE WHEN event = 'pageview' THEN 1 ELSE 0 END) AS pageviews, SUM(CASE WHEN event NOT IN ('pageview', 'leave') THEN 1 ELSE 0 END) AS events FROM telemetry_events WHERE ts >= ? GROUP BY bucket ORDER BY bucket ASC`).bind(sinceTs).all(),
        db.prepare("SELECT project_id, COUNT(DISTINCT visitor_hash) AS uv, COUNT(DISTINCT session_id) AS sessions, SUM(CASE WHEN event = 'pageview' THEN 1 ELSE 0 END) AS pageviews, SUM(CASE WHEN event NOT IN ('pageview', 'leave') THEN 1 ELSE 0 END) AS custom_events, AVG(CASE WHEN event = 'leave' AND duration_ms > 0 THEN duration_ms END) AS avg_dur_ms, MAX(ts) AS last_ts FROM telemetry_events WHERE ts >= ? GROUP BY project_id ORDER BY uv DESC, pageviews DESC LIMIT 40").bind(sinceTs).all(),
        db.prepare("SELECT referrer_host AS ref, COUNT(DISTINCT visitor_hash) AS uv, COUNT(*) AS pageviews FROM telemetry_events WHERE ts >= ? AND event = 'pageview' GROUP BY referrer_host ORDER BY uv DESC, pageviews DESC LIMIT 15").bind(sinceTs).all(),
        db.prepare("SELECT utm_source, utm_medium, utm_campaign, COUNT(DISTINCT visitor_hash) AS uv, COUNT(*) AS pageviews FROM telemetry_events WHERE ts >= ? AND event = 'pageview' AND utm_source != '' GROUP BY utm_source, utm_medium, utm_campaign ORDER BY uv DESC, pageviews DESC LIMIT 12").bind(sinceTs).all(),
        db.prepare("SELECT event, project_id, COUNT(DISTINCT visitor_hash) AS uv, COUNT(*) AS total FROM telemetry_events WHERE ts >= ? AND event NOT IN ('pageview', 'leave') GROUP BY event, project_id ORDER BY total DESC LIMIT 15").bind(sinceTs).all(),
        db.prepare("SELECT platform, COUNT(DISTINCT visitor_hash) AS uv, COUNT(*) AS total FROM telemetry_events WHERE ts >= ? GROUP BY platform ORDER BY uv DESC").bind(sinceTs).all(),
      ]);
      const pageviews = +sumRes?.pageviews || 0, customEvents = +sumRes?.custom_events || 0;
      data = {
        ok: true, available: true, hasData: (pageviews + customEvents) > 0, version: CFG.version, fetchedAt: new Date().toISOString(),
        win, granularity: isHourly ? "hour" : "day",
        summary: { uv: +sumRes?.uv || 0, sessions: +sumRes?.sessions || 0, activeProjects: +sumRes?.active_projects || 0, pageviews, customEvents, avgDurationSec: sumRes?.avg_dur_ms ? Math.round(+sumRes.avg_dur_ms / 1000) : 0 },
        series: (seriesRes?.results || []).map((r) => ({ key: String(r.bucket || ""), label: isHourly ? String(r.bucket || "").slice(11, 16) : String(r.bucket || ""), uv: +r.uv || 0, pageviews: +r.pageviews || 0, events: +r.events || 0 })),
        projects: (projRes?.results || []).map((r) => { const pid = String(r.project_id || ""), meta = SITE_BY_ID[pid]; return { projectId: pid, name: meta ? meta.name : pid, major: meta ? meta.major : "", url: meta ? meta.url : "", uv: +r.uv || 0, sessions: +r.sessions || 0, pageviews: +r.pageviews || 0, customEvents: +r.custom_events || 0, avgDurationSec: r.avg_dur_ms ? Math.round(+r.avg_dur_ms / 1000) : 0, lastTs: +r.last_ts || 0 }; }),
        referrers: (refRes?.results || []).map((r) => ({ host: String(r.ref || "") || "(direct)", uv: +r.uv || 0, pageviews: +r.pageviews || 0 })),
        utms: (utmRes?.results || []).map((r) => ({ source: String(r.utm_source || ""), medium: String(r.utm_medium || ""), campaign: String(r.utm_campaign || ""), uv: +r.uv || 0, pageviews: +r.pageviews || 0 })),
        events: (evtRes?.results || []).map((r) => { const pid = String(r.project_id || ""), meta = SITE_BY_ID[pid]; return { name: String(r.event || ""), projectId: pid, projectName: meta ? meta.name : pid, uv: +r.uv || 0, count: +r.total || 0 }; }),
        platforms: (platRes?.results || []).map((r) => ({ platform: String(r.platform || "web"), uv: +r.uv || 0, count: +r.total || 0 })),
      };
    }
    edgeCacheWrite(edgeUrl, data, 20, opts.ctx);
    return data;
  };

  if (opts.bypassCache) return compute();
  const { value, tier } = await dbSt.swr.wrap(cacheKey, 15_000, 120_000, compute, opts.ctx);
  if (opts.meta) opts.meta.tier = tier === "MISS" ? (value?.engine || "D1") : tier;
  return value;
}

export async function pruneOldTelemetry(env) {
  if (!env?.TELEMETRY_DB) return 0;
  const db = env.TELEMETRY_DB, cutoff = Math.floor(Date.now() / 1000) - 90 * 86400;
  const res = await db.prepare("DELETE FROM telemetry_events WHERE ts < ?").bind(cutoff).run();
  if (await detectRollups(db)) {
    const cutDay = new Date(cutoff * 1000).toISOString().slice(0, 10);
    await db.batch([
      db.prepare("DELETE FROM telemetry_rollup_hourly WHERE bucket_hour < ?").bind(Math.floor(cutoff / 3600) * 3600),
      db.prepare("DELETE FROM telemetry_rollup_dims WHERE day < ?").bind(cutDay),
    ]).catch(() => {});
  }
  return Number(res?.meta?.changes) || 0;
}
