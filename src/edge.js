// zanalytics v8.0 — Consolidated Multi-Zone Cloudflare GraphQL Edge Analytics + L1 SWR
import { CFG } from "./generated.js";
import { SWRStore } from "./cache.js";

export const KV_TRAFFIC_KEY = "probe:v71:traffic";
export const KV_TRAFFIC_LOCK_KEY = "probe:v71:traffic_lock";
export const TRAFFIC_STALE_MS = 20 * 60 * 1000;
export const PROJECT_CACHE_TTL_SEC = 10 * 60;
export const PROJECT_REFRESH_COOLDOWN_MS = 60_000;
export const TRAFFIC_REFRESH_COOLDOWN_MS = 180_000;

const BOT_BROWSERS = '["Unknown", "", "ChromeHeadless", "HeadlessChrome", "Curl", "GoogleBot", "BingBot", "YandexBot", "Bytespider", "Baiduspider", "AhrefsBot", "SemrushBot", "GPTBot", "ClaudeBot", "PetalBot"]';
const SCANNER_PATH_RE = /(?:^\/\/|wp-login|wp-admin|wp-includes|xmlrpc\.php|\.env(?:\.|rc|$)|\.git(?:\/|$)|\/@id\/|__vite-browser-external|phpmyadmin|cgi-bin|boaform|eval-stdin)/i;
const BOT_BROWSER_RE = /(?:headless|bot\b|crawler|spider|curl|wget|python|go-http|node-fetch|axios|okhttp|scrapy|lighthouse)/i;

const edgeMemByState = new WeakMap();
const getEdgeCache = (state) => { let c = edgeMemByState.get(state); if (!c) { c = new SWRStore(64); edgeMemByState.set(state, c); } return c; };

const canonicalTrafficHost = (raw) => { const h = String(raw || "unknown").toLowerCase().replace(/:\d+$/, "").trim(); return CFG.hostCanonicalMap[h] || h; };
const normalizeFirstPath = (p) => { const seg = String(p || "/").split("?")[0].trim().split("/").filter(Boolean)[0]; return seg ? "/" + seg.toLowerCase() + "/" : "/"; };

async function cfGraphQL(token, query, variables, fetchImpl = fetch) {
  const res = await fetchImpl("https://api.cloudflare.com/client/v4/graphql", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`CF GraphQL HTTP ${res.status}`);
  const data = await res.json();
  if (data.errors?.length) throw new Error(data.errors[0].message || "GraphQL error");
  return data.data;
}

const g = (alias, limit, extraFilter, order, sumFields, dim) =>
  `${alias}: httpRequestsAdaptiveGroups(limit: ${limit}, filter: { datetime_geq: $since, datetime_leq: $until, requestSource: "eyeball"${extraFilter} }, orderBy: [${order}]) { count sum { ${sumFields} } dimensions { ${dim} } }`;
const HUMAN_F = `, verifiedBotCategory: "", userAgentBrowser_notin: ${BOT_BROWSERS}`;

const TRAFFIC_EXTRA_GQL = `query($zones:[String!]!,$since:Time!,$until:Time!){viewer{zones(filter:{zoneTag_in:$zones}){
  ${g("humanHosts", 120, HUMAN_F, "sum_visits_DESC", "visits edgeResponseBytes", "clientRequestHTTPHost")}
  ${g("allHosts", 120, "", "count_DESC", "visits edgeResponseBytes", "clientRequestHTTPHost")}
  ${g("humanGeo", 30, HUMAN_F, "sum_visits_DESC", "visits", "clientCountryName")}
  ${g("allGeo", 30, "", "count_DESC", "visits", "clientCountryName")}
  ${g("botCats", 25, "", "count_DESC", "visits", "verifiedBotCategory")}
}}}`;

const TRAFFIC_WINDOW_GQL = `query($zones:[String!]!,$since:Time!,$until:Time!){viewer{zones(filter:{zoneTag_in:$zones}){
  ${g("humanHosts", 120, HUMAN_F, "sum_visits_DESC", "visits edgeResponseBytes", "clientRequestHTTPHost")}
  ${g("allHosts", 120, "", "count_DESC", "visits edgeResponseBytes", "clientRequestHTTPHost")}
  ${g("humanGeo", 30, HUMAN_F, "sum_visits_DESC", "visits", "clientCountryName")}
  ${g("allGeo", 30, "", "count_DESC", "visits", "clientCountryName")}
  ${g("botCats", 25, "", "count_DESC", "visits", "verifiedBotCategory")}
  ${g("dailyHumanPaths", 500, `, clientRequestHTTPHost: "${CFG.dailyTrafficHost}"${HUMAN_F}, edgeResponseStatus: 200`, "sum_visits_DESC", "visits", "clientRequestPath")}
  ${g("dailyAllPaths", 500, `, clientRequestHTTPHost: "${CFG.dailyTrafficHost}", edgeResponseStatus: 200`, "count_DESC", "visits", "clientRequestPath")}
  ${g("rootHumanPaths", 200, `, clientRequestHTTPHost: "${CFG.ingestHost}"${HUMAN_F}, edgeResponseStatus: 200`, "sum_visits_DESC", "visits", "clientRequestPath")}
}}}`;

const TRAFFIC_TREND_GQL = `query($zones:[String!]!,$d1:Date!,$d2:Date!){viewer{zones(filter:{zoneTag_in:$zones}){
  daily: httpRequests1dGroups(limit: 35, filter: { date_geq: $d1, date_leq: $d2 }, orderBy: [date_ASC]) {
    dimensions { date } uniq { uniques } sum { pageViews requests bytes }
  }
}}}`;

function summarizeWindowZones(zonesInput) {
  const zones = Array.isArray(zonesInput) ? zonesInput : (zonesInput ? [zonesInput] : []);
  const hosts = {}, dailyPaths = {}, rootPaths = {}, geoH = {}, geoA = {};
  let humanVisits = 0, humanReqs = 0, humanBytes = 0, totalVisits = 0, totalReqs = 0, totalBytes = 0;
  let aiBotVisits = 0, aiBotReqs = 0, searchBotVisits = 0, searchBotReqs = 0, vBotV = 0, vBotR = 0;

  for (const z of zones) {
    if (!z) continue;
    for (const r of (z.humanHosts || [])) {
      const h = canonicalTrafficHost(r.dimensions?.clientRequestHTTPHost), v = +r.sum?.visits || 0, c = +r.count || 0, b = +r.sum?.edgeResponseBytes || 0;
      humanVisits += v; humanReqs += c; humanBytes += b;
      const e = hosts[h] || (hosts[h] = { hv: 0, hr: 0, tv: 0, tr: 0, bytes: 0 });
      e.hv += v; e.hr += c;
    }
    for (const r of (z.allHosts || [])) {
      const h = canonicalTrafficHost(r.dimensions?.clientRequestHTTPHost), v = +r.sum?.visits || 0, c = +r.count || 0, b = +r.sum?.edgeResponseBytes || 0;
      totalVisits += v; totalReqs += c; totalBytes += b;
      const e = hosts[h] || (hosts[h] = { hv: 0, hr: 0, tv: 0, tr: 0, bytes: 0 });
      e.tv += v; e.tr += c; e.bytes += b;
    }
    for (const r of (z.botCats || [])) {
      const cat = String(r.dimensions?.verifiedBotCategory || ""); if (!cat) continue;
      const v = +r.sum?.visits || 0, c = +r.count || 0;
      vBotV += v; vBotR += c;
      if (cat.startsWith("AI ")) { aiBotVisits += v; aiBotReqs += c; } else { searchBotVisits += v; searchBotReqs += c; }
    }
    for (const r of (z.dailyHumanPaths || [])) { const pk = normalizeFirstPath(r.dimensions?.clientRequestPath), e = dailyPaths[pk] || (dailyPaths[pk] = { hv: 0, hr: 0, tv: 0, tr: 0 }); e.hv += +r.sum?.visits || 0; e.hr += +r.count || 0; }
    for (const r of (z.dailyAllPaths || [])) { const pk = normalizeFirstPath(r.dimensions?.clientRequestPath), e = dailyPaths[pk] || (dailyPaths[pk] = { hv: 0, hr: 0, tv: 0, tr: 0 }); e.tv += +r.sum?.visits || 0; e.tr += +r.count || 0; }
    for (const r of (z.rootHumanPaths || [])) { const pk = normalizeFirstPath(r.dimensions?.clientRequestPath), e = rootPaths[pk] || (rootPaths[pk] = { hv: 0, hr: 0, tv: 0, tr: 0 }); const v = +r.sum?.visits || 0, c = +r.count || 0; e.hv += v; e.hr += c; e.tv += v; e.tr += c; }
    for (const r of (z.humanGeo || [])) { const code = String(r.dimensions?.clientCountryName || "XX"), e = geoH[code] || (geoH[code] = { code, visits: 0, reqs: 0 }); e.visits += +r.sum?.visits || 0; e.reqs += +r.count || 0; }
    for (const r of (z.allGeo || [])) { const code = String(r.dimensions?.clientCountryName || "XX"), e = geoA[code] || (geoA[code] = { code, visits: 0, reqs: 0 }); e.visits += +r.sum?.visits || 0; e.reqs += +r.count || 0; }
  }
  return {
    summary: {
      humanVisits, humanReqs, humanBytes, totalVisits, totalReqs, totalBytes,
      humanSharePct: totalVisits > 0 ? Number(((humanVisits / totalVisits) * 100).toFixed(1)) : 0,
      aiBotVisits, aiBotReqs, searchBotVisits, searchBotReqs,
      otherVisits: Math.max(0, totalVisits - humanVisits - vBotV),
      otherReqs: Math.max(0, totalReqs - humanReqs - vBotR),
    },
    geoHuman: Object.values(geoH).filter((x) => x.visits > 0).sort((a, b) => b.visits - a.visits).slice(0, 15),
    geoAll: Object.values(geoA).filter((x) => x.reqs > 0).sort((a, b) => b.reqs - a.reqs).slice(0, 15),
    hosts, dailyPaths, rootPaths,
  };
}

export function enforceMonotonicWindows(w) {
  if (!w?.today || !w?.d7 || !w?.d30) return w;
  const clampMap = (src, dst, keys) => {
    if (!src || !dst) return;
    for (const [k, rec] of Object.entries(src)) {
      if (!dst[k]) { dst[k] = { ...rec }; continue; }
      for (const f of keys) if ((+rec?.[f] || 0) > (+dst[k]?.[f] || 0)) dst[k][f] = +rec[f] || 0;
    }
  };
  const clampSum = (src, dst) => {
    for (const f of ["humanVisits", "humanReqs", "humanBytes", "totalVisits", "totalReqs", "totalBytes"]) {
      if ((+src?.[f] || 0) > (+dst?.[f] || 0)) dst[f] = +src[f] || 0;
    }
    dst.humanSharePct = dst.totalVisits > 0 ? Number(((dst.humanVisits / dst.totalVisits) * 100).toFixed(1)) : 0;
  };
  for (const [a, b] of [[w.today, w.d7], [w.d7, w.d30]]) {
    clampMap(a.hosts, b.hosts, ["hv", "hr", "tv", "tr", "bytes"]);
    clampMap(a.dailyPaths, b.dailyPaths, ["hv", "hr", "tv", "tr"]);
    clampMap(a.rootPaths, b.rootPaths, ["hv", "hr", "tv", "tr"]);
    clampSum(a.summary, b.summary);
  }
  return w;
}

export function slimTrafficForHtml(traffic) {
  if (!traffic?.windows) return null;
  const slim = (w) => w ? { summary: w.summary, geoHuman: w.geoHuman, geoAll: w.geoAll } : null;
  return { version: traffic.version || CFG.version, fetchedAt: traffic.fetchedAt, zonesCovered: traffic.zonesCovered || 1, partial: true, dailyTrend: traffic.dailyTrend || [], windows: { today: slim(traffic.windows.today), d7: slim(traffic.windows.d7), d30: slim(traffic.windows.d30) } };
}

export async function fetchTrafficAnalytics(env, fetchImpl = fetch) {
  const token = env?.CF_ANALYTICS_TOKEN;
  if (!token) return null;
  const now = new Date(), until = now.toISOString();
  const isoAgo = (d) => new Date(now.getTime() - d * 86400000).toISOString();
  const dateAgo = (d) => isoAgo(d).slice(0, 10);
  const fetchExtra = (since) => CFG.extraZoneIds.length
    ? cfGraphQL(token, TRAFFIC_EXTRA_GQL, { zones: CFG.extraZoneIds, since, until }, fetchImpl).then((d) => d?.viewer?.zones || []).catch(() => [])
    : Promise.resolve([]);
  const fetchTrend = () => cfGraphQL(token, TRAFFIC_TREND_GQL, { zones: CFG.allZoneIds, d1: dateAgo(29), d2: until.slice(0, 10) }, fetchImpl)
    .catch(() => cfGraphQL(token, TRAFFIC_TREND_GQL, { zones: [CFG.zoneId], d1: dateAgo(29), d2: until.slice(0, 10) }, fetchImpl));
  const [d1, d7, d30, e1, e7, e30, trend] = await Promise.all([
    cfGraphQL(token, TRAFFIC_WINDOW_GQL, { zones: [CFG.zoneId], since: isoAgo(1), until }, fetchImpl),
    cfGraphQL(token, TRAFFIC_WINDOW_GQL, { zones: [CFG.zoneId], since: isoAgo(7), until }, fetchImpl),
    cfGraphQL(token, TRAFFIC_WINDOW_GQL, { zones: [CFG.zoneId], since: isoAgo(30), until }, fetchImpl),
    fetchExtra(isoAgo(1)), fetchExtra(isoAgo(7)), fetchExtra(isoAgo(30)), fetchTrend(),
  ]);
  const z1 = [...(d1?.viewer?.zones || []), ...e1], z7 = [...(d7?.viewer?.zones || []), ...e7], z30 = [...(d30?.viewer?.zones || []), ...e30], tz = trend?.viewer?.zones || [];
  const byDate = {};
  for (const z of tz) for (const r of (z?.daily || [])) {
    const dt = r.dimensions?.date; if (!dt) continue;
    const e = byDate[dt] || (byDate[dt] = { date: dt, uniques: 0, pageViews: 0, requests: 0, bytes: 0 });
    e.uniques += +r.uniq?.uniques || 0; e.pageViews += +r.sum?.pageViews || 0; e.requests += +r.sum?.requests || 0; e.bytes += +r.sum?.bytes || 0;
  }
  return {
    version: CFG.version, fetchedAt: until,
    zonesCovered: Math.max(z1.length, z7.length, z30.length, tz.length, 1),
    windows: enforceMonotonicWindows({ today: summarizeWindowZones(z1), d7: summarizeWindowZones(z7), d30: summarizeWindowZones(z30) }),
    dailyTrend: Object.values(byDate).sort((a, b) => a.date.localeCompare(b.date)),
  };
}

export async function loadTraffic(env, forceRefresh = false, fetchImpl = fetch, respectCooldown = false, ctx = null) {
  let cached = null;
  if (env?.STATE) {
    if (!forceRefresh) {
      const hit = getEdgeCache(env.STATE).get("traffic");
      if (hit && Date.now() <= hit.freshAt) return hit.value;
    }
    try { const raw = await env.STATE.get(KV_TRAFFIC_KEY); if (raw) { cached = JSON.parse(raw); getEdgeCache(env.STATE).set("traffic", cached, 30_000, 120_000); } } catch {}
  }
  const ageMs = cached?.fetchedAt ? (Date.now() - Date.parse(cached.fetchedAt)) : Infinity;
  if (forceRefresh && respectCooldown && cached) {
    let lockUntil = 0;
    try { lockUntil = Number(await env?.STATE?.get(KV_TRAFFIC_LOCK_KEY)) || 0; } catch {}
    const rem = Math.max(TRAFFIC_REFRESH_COOLDOWN_MS - ageMs, lockUntil - Date.now());
    if (rem > 0) return { ...cached, _cooldownSec: Math.ceil(rem / 1000) };
  }
  if (!forceRefresh && cached && ageMs < TRAFFIC_STALE_MS) return cached;
  if (!env?.CF_ANALYTICS_TOKEN) {
    if (env?.STATE) getEdgeCache(env.STATE).set("traffic", cached, 5_000, 15_000);
    return cached;
  }
  if (forceRefresh && respectCooldown && env?.STATE) await env.STATE.put(KV_TRAFFIC_LOCK_KEY, String(Date.now() + TRAFFIC_REFRESH_COOLDOWN_MS), { expirationTtl: 180 }).catch(() => {});
  try {
    const fresh = await fetchTrafficAnalytics(env, fetchImpl);
    if (fresh && env?.STATE) {
      getEdgeCache(env.STATE).set("traffic", fresh, 30_000, 120_000);
      const p = env.STATE.put(KV_TRAFFIC_KEY, JSON.stringify(fresh), { expirationTtl: 86400 }).catch(() => {});
      if (ctx?.waitUntil) ctx.waitUntil(p); else await p;
    }
    return fresh || cached;
  } catch { return cached; }
}

export function resolveProjectScope(item) {
  if (!item) return null;
  const host = String(item.host || "").toLowerCase().trim();
  let zoneDomain = "", zoneId = "";
  for (const [dom, zid] of Object.entries(CFG.domainToZoneId)) {
    if (host === dom || host.endsWith("." + dom)) { zoneDomain = dom; zoneId = zid; break; }
  }
  const hosts = new Set([host]);
  for (const [alias, canon] of Object.entries(CFG.hostCanonicalMap)) if (canon === host) hosts.add(alias);
  let pathPrefix = "", pathLike = "";
  if (host === CFG.dailyTrafficHost && item.id !== "daily-portal-hub" && item.id !== "nw-dg-core-api") {
    try { const seg = new URL(item.url).pathname.split("/").filter(Boolean)[0]; if (seg) { pathPrefix = "/" + seg.toLowerCase() + "/"; pathLike = pathPrefix + "%"; } } catch {}
  }
  return { id: item.id, name: item.name, major: item.major, url: item.url, host, hosts: [...hosts], zoneDomain, zoneId, pathPrefix, pathLike, supported: Boolean(zoneId) };
}

export async function fetchProjectAnalytics(env, item, rawWin = "d7", fetchImpl = fetch) {
  const scope = resolveProjectScope(item);
  const win = ["today", "d7", "d30"].includes(rawWin) ? rawWin : "d7";
  const now = new Date(), until = now.toISOString();
  if (!scope?.supported) return { ok: true, supported: false, reason: "non_cloudflare_zone", version: CFG.version, fetchedAt: until, win, scope };
  const token = env?.CF_ANALYTICS_TOKEN;
  if (!token) return null;

  const isHourly = win === "today", days = isHourly ? 1 : (win === "d30" ? 30 : 7);
  const since = new Date(now.getTime() - days * 86400000).toISOString();
  const hasPL = Boolean(scope.pathLike), pf = hasPL ? ", clientRequestPath_like: $pathLike" : "";
  const dim = isHourly ? "datetimeHour" : "date", ord = `${dim}_ASC`, lim = isHourly ? 30 : 35;
  const sig = `query($zone:String!,$since:Time!,$until:Time!,$hosts:[String!]!${hasPL ? ",$pathLike:String!" : ""})`;
  const baseF = `, clientRequestHTTPHost_in: $hosts${pf}`;
  const coreQ = `${sig}{viewer{zones(filter:{zoneTag:$zone}){
    ${g("seriesHuman", lim, baseF + HUMAN_F, ord, "visits edgeResponseBytes", dim)}
    ${g("seriesAll", lim, baseF, ord, "visits edgeResponseBytes", dim)}
    ${g("statuses", 25, baseF, "count_DESC", "visits", "edgeResponseStatus")}
    ${g("paths", 25, baseF + HUMAN_F + ", edgeResponseStatus: 200", "sum_visits_DESC", "visits", "clientRequestPath")}
    ${g("geo", 12, baseF + HUMAN_F, "sum_visits_DESC", "visits", "clientCountryName")}
    ${g("bots", 15, baseF, "count_DESC", "visits", "verifiedBotCategory")}
  }}}`;
  const extraQ = `${sig}{viewer{zones(filter:{zoneTag:$zone}){
    ${g("devices", 6, baseF + HUMAN_F, "sum_visits_DESC", "visits", "clientDeviceType")}
    ${g("browsers", 10, baseF + HUMAN_F, "sum_visits_DESC", "visits", "userAgentBrowser")}
    ${g("cache", 8, baseF, "count_DESC", "edgeResponseBytes", "cacheStatus")}
  }}}`;
  const vars = { zone: scope.zoneId, since, until, hosts: scope.hosts, ...(hasPL ? { pathLike: scope.pathLike } : {}) };
  const [cData, eData] = await Promise.all([cfGraphQL(token, coreQ, vars, fetchImpl), cfGraphQL(token, extraQ, vars, fetchImpl).catch(() => null)]);
  const zc = cData?.viewer?.zones?.[0] || {}, ze = eData?.viewer?.zones?.[0] || {};

  const bm = {};
  let humanVisits = 0, humanReqs = 0, humanBytes = 0, totalVisits = 0, totalReqs = 0, totalBytes = 0;
  for (const r of (zc.seriesHuman || [])) { const k = String(r.dimensions?.[dim] || ""); if (!k) continue; const v = +r.sum?.visits || 0, c = +r.count || 0, b = +r.sum?.edgeResponseBytes || 0; humanVisits += v; humanReqs += c; humanBytes += b; const e = bm[k] || (bm[k] = { key: k, humanVisits: 0, humanReqs: 0, totalVisits: 0, totalReqs: 0, bytes: 0 }); e.humanVisits += v; e.humanReqs += c; }
  for (const r of (zc.seriesAll || [])) { const k = String(r.dimensions?.[dim] || ""); if (!k) continue; const v = +r.sum?.visits || 0, c = +r.count || 0, b = +r.sum?.edgeResponseBytes || 0; totalVisits += v; totalReqs += c; totalBytes += b; const e = bm[k] || (bm[k] = { key: k, humanVisits: 0, humanReqs: 0, totalVisits: 0, totalReqs: 0, bytes: 0 }); e.totalVisits += v; e.totalReqs += c; e.bytes += b; }
  const series = Object.values(bm).sort((a, b) => a.key.localeCompare(b.key)).map((pt) => ({ ...pt, label: isHourly ? pt.key.slice(11, 16) : pt.key }));

  let aiBotVisits = 0, aiBotReqs = 0, searchBotVisits = 0, searchBotReqs = 0, vBotV = 0, vBotR = 0;
  for (const r of (zc.bots || [])) { const cat = String(r.dimensions?.verifiedBotCategory || ""); if (!cat) continue; const v = +r.sum?.visits || 0, c = +r.count || 0; vBotV += v; vBotR += c; if (cat.startsWith("AI ")) { aiBotVisits += v; aiBotReqs += c; } else { searchBotVisits += v; searchBotReqs += c; } }

  let s2xx = 0, s3xx = 0, s4xx = 0, s5xx = 0;
  const codes = [];
  for (const r of (zc.statuses || [])) {
    const code = +r.dimensions?.edgeResponseStatus || 0, c = +r.count || 0, v = +r.sum?.visits || 0;
    if (code >= 200 && code < 300) s2xx += c; else if (code >= 300 && code < 400) s3xx += c; else if (code >= 400 && code < 500) s4xx += c; else if (code >= 500) s5xx += c;
    if (code > 0) codes.push({ code, reqs: c, visits: v });
  }
  const stTot = s2xx + s3xx + s4xx + s5xx;
  let cacheHitReqs = 0, cacheTot = 0;
  const cache = (ze.cache || []).map((r) => { const st = String(r.dimensions?.cacheStatus || "unknown"), c = +r.count || 0; cacheTot += c; if (["hit", "revalidated", "stale"].includes(st)) cacheHitReqs += c; return { status: st, reqs: c, bytes: +r.sum?.edgeResponseBytes || 0 }; });

  return {
    ok: true, supported: true, version: CFG.version, fetchedAt: until, win, granularity: isHourly ? "hour" : "day", scope,
    summary: {
      humanVisits, humanReqs, humanBytes, totalVisits, totalReqs, totalBytes,
      humanSharePct: totalVisits > 0 ? Number(((humanVisits / totalVisits) * 100).toFixed(1)) : 0,
      aiBotVisits, aiBotReqs, searchBotVisits, searchBotReqs,
      otherVisits: Math.max(0, totalVisits - humanVisits - vBotV), otherReqs: Math.max(0, totalReqs - humanReqs - vBotR),
      err4xxReqs: s4xx, err5xxReqs: s5xx, errorRatePct: stTot > 0 ? Number((((s4xx + s5xx) / stTot) * 100).toFixed(2)) : 0,
      cacheHitReqs, cacheHitPct: cacheTot > 0 ? Number(((cacheHitReqs / cacheTot) * 100).toFixed(1)) : 0,
    },
    series, statuses: { groups: { s2xx, s3xx, s4xx, s5xx }, codes: codes.slice(0, 10) },
    paths: (zc.paths || []).map((r) => ({ path: String(r.dimensions?.clientRequestPath || "/"), visits: +r.sum?.visits || 0, reqs: +r.count || 0 })).filter((p) => p.visits > 0 && !SCANNER_PATH_RE.test(p.path)).slice(0, 15),
    geo: (zc.geo || []).map((r) => ({ code: String(r.dimensions?.clientCountryName || "XX"), visits: +r.sum?.visits || 0, reqs: +r.count || 0 })).filter((x) => x.visits > 0).slice(0, 10),
    devices: (ze.devices || []).map((r) => ({ type: String(r.dimensions?.clientDeviceType || "unknown"), visits: +r.sum?.visits || 0, reqs: +r.count || 0 })).filter((d) => d.visits > 0),
    browsers: (ze.browsers || []).map((r) => ({ name: String(r.dimensions?.userAgentBrowser || "Unknown"), visits: +r.sum?.visits || 0, reqs: +r.count || 0 })).filter((b) => b.visits > 0 && !BOT_BROWSER_RE.test(b.name)).slice(0, 8),
    cache,
  };
}

export async function loadProjectAnalytics(env, item, win = "d7", forceRefresh = false, fetchImpl = fetch, respectCooldown = false) {
  const cw = ["today", "d7", "d30"].includes(win) ? win : "d7";
  const scope = resolveProjectScope(item);
  if (!scope?.supported) return fetchProjectAnalytics(env, item, cw, fetchImpl);
  const kvKey = `probe:v71:proj:${item.id}:${cw}`, lockKey = `probe:v71:projlock:${item.id}:${cw}`;
  let cached = null;
  if (env?.STATE) { try { const raw = await env.STATE.get(kvKey); if (raw) cached = JSON.parse(raw); } catch {} }
  const ageMs = cached?.fetchedAt ? (Date.now() - Date.parse(cached.fetchedAt)) : Infinity;
  if (forceRefresh && respectCooldown && cached) {
    let lockUntil = 0;
    try { lockUntil = Number(await env?.STATE?.get(lockKey)) || 0; } catch {}
    const rem = Math.max(PROJECT_REFRESH_COOLDOWN_MS - ageMs, lockUntil - Date.now());
    if (rem > 0) return { ...cached, _cooldownSec: Math.ceil(rem / 1000) };
  }
  if (!forceRefresh && cached && ageMs < PROJECT_CACHE_TTL_SEC * 1000) return cached;
  if (!env?.CF_ANALYTICS_TOKEN) return cached;
  if (forceRefresh && respectCooldown && env?.STATE) await env.STATE.put(lockKey, String(Date.now() + PROJECT_REFRESH_COOLDOWN_MS), { expirationTtl: 90 }).catch(() => {});
  try {
    const fresh = await fetchProjectAnalytics(env, item, cw, fetchImpl);
    if (fresh && env?.STATE) await env.STATE.put(kvKey, JSON.stringify(fresh), { expirationTtl: PROJECT_CACHE_TTL_SEC }).catch(() => {});
    return fresh || cached;
  } catch { return cached; }
}
