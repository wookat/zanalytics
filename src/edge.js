// zanalytics v10.0 — Consolidated Multi-Zone Cloudflare GraphQL Edge Analytics + Full L1 SWR
import { CFG } from "./generated.js";
import { SWRStore } from "./cache.js";

export const KV_TRAFFIC_KEY = "probe:v71:traffic", KV_TRAFFIC_LOCK_KEY = "probe:v71:traffic_lock";
export const TRAFFIC_STALE_MS = 20 * 60 * 1000, PROJECT_CACHE_TTL_SEC = 10 * 60, PROJECT_REFRESH_COOLDOWN_MS = 60_000, TRAFFIC_REFRESH_COOLDOWN_MS = 180_000;
const BOT_BROWSERS = '["Unknown", "", "ChromeHeadless", "HeadlessChrome", "Curl", "GoogleBot", "BingBot", "YandexBot", "Bytespider", "Baiduspider", "AhrefsBot", "SemrushBot", "GPTBot", "ClaudeBot", "PetalBot"]';
const SCANNER_PATH_RE = /(?:^\/\/|wp-login|wp-admin|wp-includes|xmlrpc\.php|\.env(?:\.|rc|$)|\.git(?:\/|$)|\/@id\/|__vite-browser-external|phpmyadmin|cgi-bin|boaform|eval-stdin)/i;
const BOT_BROWSER_RE = /(?:headless|bot\b|crawler|spider|curl|wget|python|go-http|node-fetch|axios|okhttp|scrapy|lighthouse)/i;

const edgeMemByState = new WeakMap();
const getEdgeCache = (s) => { let c = edgeMemByState.get(s); if (!c) { c = new SWRStore(128); edgeMemByState.set(s, c); } return c; };
const canonHost = (raw) => { const h = String(raw || "unknown").toLowerCase().replace(/:\d+$/, "").trim(); return CFG.hostCanonicalMap[h] || h; };
const firstPath = (p) => { const seg = String(p || "/").split("?")[0].trim().split("/").filter(Boolean)[0]; return seg ? "/" + seg.toLowerCase() + "/" : "/"; };

async function cfGraphQL(token, query, variables, fetchImpl = fetch) {
  const res = await fetchImpl("https://api.cloudflare.com/client/v4/graphql", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`CF GraphQL HTTP ${res.status}`);
  const data = await res.json();
  if (data.errors?.length) throw new Error(data.errors[0].message || "GraphQL error");
  return data.data;
}

const g = (a, lim, f, ord, sf, dim) => `${a}: httpRequestsAdaptiveGroups(limit: ${lim}, filter: { datetime_geq: $since, datetime_leq: $until, requestSource: "eyeball"${f} }, orderBy: [${ord}]) { count sum { ${sf} } dimensions { ${dim} } }`;
const HUMAN_F = `, verifiedBotCategory: "", userAgentBrowser_notin: ${BOT_BROWSERS}`;
const BASE_FIELDS = `${g("humanHosts", 120, HUMAN_F, "sum_visits_DESC", "visits edgeResponseBytes", "clientRequestHTTPHost")} ${g("allHosts", 120, "", "count_DESC", "visits edgeResponseBytes", "clientRequestHTTPHost")} ${g("humanGeo", 30, HUMAN_F, "sum_visits_DESC", "visits", "clientCountryName")} ${g("allGeo", 30, "", "count_DESC", "visits", "clientCountryName")} ${g("botCats", 25, "", "count_DESC", "visits", "verifiedBotCategory")}`;
const TRAFFIC_EXTRA_GQL = `query($zones:[String!]!,$since:Time!,$until:Time!){viewer{zones(filter:{zoneTag_in:$zones}){${BASE_FIELDS}}}}`;
const TRAFFIC_WINDOW_GQL = `query($zones:[String!]!,$since:Time!,$until:Time!){viewer{zones(filter:{zoneTag_in:$zones}){${BASE_FIELDS} ${g("dailyHumanPaths", 500, `, clientRequestHTTPHost: "${CFG.dailyTrafficHost}"${HUMAN_F}, edgeResponseStatus: 200`, "sum_visits_DESC", "visits", "clientRequestPath")} ${g("dailyAllPaths", 500, `, clientRequestHTTPHost: "${CFG.dailyTrafficHost}", edgeResponseStatus: 200`, "count_DESC", "visits", "clientRequestPath")} ${g("rootHumanPaths", 200, `, clientRequestHTTPHost: "${CFG.ingestHost}"${HUMAN_F}, edgeResponseStatus: 200`, "sum_visits_DESC", "visits", "clientRequestPath")}}}}`;
const TRAFFIC_TREND_GQL = `query($zones:[String!]!,$d1:Date!,$d2:Date!){viewer{zones(filter:{zoneTag_in:$zones}){daily: httpRequests1dGroups(limit: 35, filter: { date_geq: $d1, date_leq: $d2 }, orderBy: [date_ASC]) { dimensions { date } uniq { uniques } sum { pageViews requests bytes } }}}}`;

function mkEdgeSummary(hV, hR, hB, tV, tR, tB, botRows, extra = {}) {
  let aiV = 0, aiR = 0, sV = 0, sR = 0, vV = 0, vR = 0;
  for (const r of (botRows || [])) { const cat = String(r.dimensions?.verifiedBotCategory || ""); if (!cat) continue; const v = +r.sum?.visits || 0, c = +r.count || 0; vV += v; vR += c; if (cat.startsWith("AI ")) { aiV += v; aiR += c; } else { sV += v; sR += c; } }
  return { humanVisits: hV, humanReqs: hR, humanBytes: hB, totalVisits: tV, totalReqs: tR, totalBytes: tB, humanSharePct: tV > 0 ? Number(((hV / tV) * 100).toFixed(1)) : 0, aiBotVisits: aiV, aiBotReqs: aiR, searchBotVisits: sV, searchBotReqs: sR, otherVisits: Math.max(0, tV - hV - vV), otherReqs: Math.max(0, tR - hR - vR), ...extra };
}

function summarizeWindowZones(zonesInput) {
  const zones = Array.isArray(zonesInput) ? zonesInput : (zonesInput ? [zonesInput] : []);
  const hosts = {}, dailyPaths = {}, rootPaths = {}, geoH = {}, geoA = {}, bots = [];
  let hV = 0, hR = 0, hB = 0, tV = 0, tR = 0, tB = 0;
  const addP = (m, raw, v, c, isH, both) => { const k = firstPath(raw), e = m[k] || (m[k] = { hv: 0, hr: 0, tv: 0, tr: 0 }); if (isH || both) { e.hv += v; e.hr += c; } if (!isH || both) { e.tv += v; e.tr += c; } };
  const addG = (m, raw, v, c) => { const code = String(raw || "XX"), e = m[code] || (m[code] = { code, visits: 0, reqs: 0 }); e.visits += v; e.reqs += c; };
  for (const z of zones) {
    if (!z) continue;
    for (const r of (z.humanHosts || [])) { const h = canonHost(r.dimensions?.clientRequestHTTPHost), v = +r.sum?.visits || 0, c = +r.count || 0, b = +r.sum?.edgeResponseBytes || 0; hV += v; hR += c; hB += b; const e = hosts[h] || (hosts[h] = { hv: 0, hr: 0, tv: 0, tr: 0, bytes: 0 }); e.hv += v; e.hr += c; }
    for (const r of (z.allHosts || [])) { const h = canonHost(r.dimensions?.clientRequestHTTPHost), v = +r.sum?.visits || 0, c = +r.count || 0, b = +r.sum?.edgeResponseBytes || 0; tV += v; tR += c; tB += b; const e = hosts[h] || (hosts[h] = { hv: 0, hr: 0, tv: 0, tr: 0, bytes: 0 }); e.tv += v; e.tr += c; e.bytes += b; }
    if (z.botCats) bots.push(...z.botCats);
    for (const r of (z.dailyHumanPaths || [])) addP(dailyPaths, r.dimensions?.clientRequestPath, +r.sum?.visits || 0, +r.count || 0, true, false);
    for (const r of (z.dailyAllPaths || [])) addP(dailyPaths, r.dimensions?.clientRequestPath, +r.sum?.visits || 0, +r.count || 0, false, false);
    for (const r of (z.rootHumanPaths || [])) addP(rootPaths, r.dimensions?.clientRequestPath, +r.sum?.visits || 0, +r.count || 0, true, true);
    for (const r of (z.humanGeo || [])) addG(geoH, r.dimensions?.clientCountryName, +r.sum?.visits || 0, +r.count || 0);
    for (const r of (z.allGeo || [])) addG(geoA, r.dimensions?.clientCountryName, +r.sum?.visits || 0, +r.count || 0);
  }
  return { summary: mkEdgeSummary(hV, hR, hB, tV, tR, tB, bots), geoHuman: Object.values(geoH).filter((x) => x.visits > 0).sort((a, b) => b.visits - a.visits).slice(0, 15), geoAll: Object.values(geoA).filter((x) => x.reqs > 0).sort((a, b) => b.reqs - a.reqs).slice(0, 15), hosts, dailyPaths, rootPaths };
}

export function enforceMonotonicWindows(w) {
  if (!w?.today || !w?.d7 || !w?.d30) return w;
  const clampM = (s, d, ks) => { if (!s || !d) return; for (const [k, r] of Object.entries(s)) { if (!d[k]) { d[k] = { ...r }; continue; } for (const f of ks) if ((+r?.[f] || 0) > (+d[k]?.[f] || 0)) d[k][f] = +r[f] || 0; } };
  for (const [a, b] of [[w.today, w.d7], [w.d7, w.d30]]) {
    clampM(a.hosts, b.hosts, ["hv", "hr", "tv", "tr", "bytes"]); clampM(a.dailyPaths, b.dailyPaths, ["hv", "hr", "tv", "tr"]); clampM(a.rootPaths, b.rootPaths, ["hv", "hr", "tv", "tr"]);
    for (const f of ["humanVisits", "humanReqs", "humanBytes", "totalVisits", "totalReqs", "totalBytes"]) if ((+a.summary?.[f] || 0) > (+b.summary?.[f] || 0)) b.summary[f] = +a.summary[f] || 0;
    b.summary.humanSharePct = b.summary.totalVisits > 0 ? Number(((b.summary.humanVisits / b.summary.totalVisits) * 100).toFixed(1)) : 0;
  }
  return w;
}
export const slimTrafficForHtml = (tf) => !tf?.windows ? null : { version: tf.version || CFG.version, fetchedAt: tf.fetchedAt, zonesCovered: tf.zonesCovered || 1, partial: true, dailyTrend: tf.dailyTrend || [], windows: Object.fromEntries(["today", "d7", "d30"].map((k) => [k, tf.windows[k] ? { summary: tf.windows[k].summary, geoHuman: tf.windows[k].geoHuman, geoAll: tf.windows[k].geoAll } : null])) };

export async function fetchTrafficAnalytics(env, fetchImpl = fetch) {
  const token = env?.CF_ANALYTICS_TOKEN; if (!token) return null;
  const now = new Date(), until = now.toISOString(), isoAgo = (d) => new Date(now.getTime() - d * 86400000).toISOString();
  const extra = (since) => CFG.extraZoneIds.length ? cfGraphQL(token, TRAFFIC_EXTRA_GQL, { zones: CFG.extraZoneIds, since, until }, fetchImpl).then((d) => d?.viewer?.zones || []).catch(() => []) : Promise.resolve([]);
  const [wins, exs, trend] = await Promise.all([
    Promise.all([1, 7, 30].map((d) => cfGraphQL(token, TRAFFIC_WINDOW_GQL, { zones: [CFG.zoneId], since: isoAgo(d), until }, fetchImpl))),
    Promise.all([1, 7, 30].map((d) => extra(isoAgo(d)))),
    cfGraphQL(token, TRAFFIC_TREND_GQL, { zones: CFG.allZoneIds, d1: isoAgo(29).slice(0, 10), d2: until.slice(0, 10) }, fetchImpl).catch(() => cfGraphQL(token, TRAFFIC_TREND_GQL, { zones: [CFG.zoneId], d1: isoAgo(29).slice(0, 10), d2: until.slice(0, 10) }, fetchImpl)),
  ]);
  const zs = [0, 1, 2].map((i) => [...(wins[i]?.viewer?.zones || []), ...exs[i]]), tz = trend?.viewer?.zones || [], byD = {};
  for (const z of tz) for (const r of (z?.daily || [])) { const dt = r.dimensions?.date; if (!dt) continue; const e = byD[dt] || (byD[dt] = { date: dt, uniques: 0, pageViews: 0, requests: 0, bytes: 0 }); e.uniques += +r.uniq?.uniques || 0; e.pageViews += +r.sum?.pageViews || 0; e.requests += +r.sum?.requests || 0; e.bytes += +r.sum?.bytes || 0; }
  return { version: CFG.version, fetchedAt: until, zonesCovered: Math.max(...zs.map((x) => x.length), tz.length, 1), windows: enforceMonotonicWindows({ today: summarizeWindowZones(zs[0]), d7: summarizeWindowZones(zs[1]), d30: summarizeWindowZones(zs[2]) }), dailyTrend: Object.values(byD).sort((a, b) => a.date.localeCompare(b.date)) };
}

async function loadKvSwr(env, memKey, kvKey, lockKey, ttlMs, cdMs, force, respectCd, fetcher, ctx) {
  const mem = env?.STATE ? getEdgeCache(env.STATE) : null; let cached = null;
  if (mem && !force) { const hit = mem.get(memKey); if (hit && Date.now() <= hit.freshAt) return hit.value; }
  if (env?.STATE) { try { const raw = await env.STATE.get(kvKey); if (raw) { cached = JSON.parse(raw); mem.set(memKey, cached, 30_000, 120_000); } } catch {} }
  const ageMs = cached?.fetchedAt ? (Date.now() - Date.parse(cached.fetchedAt)) : Infinity;
  if (force && respectCd && cached) { let lock = 0; try { lock = Number(await env?.STATE?.get(lockKey)) || 0; } catch {} const rem = Math.max(cdMs - ageMs, lock - Date.now()); if (rem > 0) return { ...cached, _cooldownSec: Math.ceil(rem / 1000) }; }
  if (!force && cached && ageMs < ttlMs) return cached;
  if (!env?.CF_ANALYTICS_TOKEN) { if (mem) mem.set(memKey, cached, 5_000, 15_000); return cached; }
  if (force && respectCd && env?.STATE) await env.STATE.put(lockKey, String(Date.now() + cdMs), { expirationTtl: Math.ceil(cdMs / 1000) }).catch(() => {});
  try {
    const fresh = await fetcher();
    if (fresh && env?.STATE) { mem.set(memKey, fresh, 30_000, 120_000); const p = env.STATE.put(kvKey, JSON.stringify(fresh), { expirationTtl: Math.max(600, Math.ceil(ttlMs / 1000)) }).catch(() => {}); if (ctx?.waitUntil) ctx.waitUntil(p); else await p; }
    return fresh || cached;
  } catch { return cached; }
}
export const loadTraffic = (env, force = false, fetchImpl = fetch, respectCd = false, ctx = null) => loadKvSwr(env, "traffic", KV_TRAFFIC_KEY, KV_TRAFFIC_LOCK_KEY, TRAFFIC_STALE_MS, TRAFFIC_REFRESH_COOLDOWN_MS, force, respectCd, () => fetchTrafficAnalytics(env, fetchImpl), ctx);

export function resolveProjectScope(item) {
  if (!item) return null;
  const host = String(item.host || "").toLowerCase().trim(), hosts = new Set([host]);
  let zoneDomain = "", zoneId = "", pathPrefix = "", pathLike = "";
  for (const [dom, zid] of Object.entries(CFG.domainToZoneId)) if (host === dom || host.endsWith("." + dom)) { zoneDomain = dom; zoneId = zid; break; }
  for (const [alias, canon] of Object.entries(CFG.hostCanonicalMap)) if (canon === host) hosts.add(alias);
  if (host === CFG.dailyTrafficHost && item.id !== "daily-portal-hub" && item.id !== "nw-dg-core-api") { try { const seg = new URL(item.url).pathname.split("/").filter(Boolean)[0]; if (seg) { pathPrefix = "/" + seg.toLowerCase() + "/"; pathLike = pathPrefix + "%"; } } catch {} }
  return { id: item.id, name: item.name, major: item.major, url: item.url, host, hosts: [...hosts], zoneDomain, zoneId, pathPrefix, pathLike, supported: Boolean(zoneId) };
}

export async function fetchProjectAnalytics(env, item, rawWin = "d7", fetchImpl = fetch) {
  const scope = resolveProjectScope(item), win = ["today", "d7", "d30"].includes(rawWin) ? rawWin : "d7", now = new Date(), until = now.toISOString();
  if (!scope?.supported) return { ok: true, supported: false, reason: "non_cloudflare_zone", version: CFG.version, fetchedAt: until, win, scope };
  const token = env?.CF_ANALYTICS_TOKEN; if (!token) return null;
  const isH = win === "today", since = new Date(now.getTime() - (isH ? 1 : (win === "d30" ? 30 : 7)) * 86400000).toISOString(), hasPL = Boolean(scope.pathLike), dim = isH ? "datetimeHour" : "date", ord = `${dim}_ASC`, lim = isH ? 30 : 35;
  const sig = `query($zone:String!,$since:Time!,$until:Time!,$hosts:[String!]!${hasPL ? ",$pathLike:String!" : ""})`, bf = `, clientRequestHTTPHost_in: $hosts${hasPL ? ", clientRequestPath_like: $pathLike" : ""}`;
  const coreQ = `${sig}{viewer{zones(filter:{zoneTag:$zone}){${g("seriesHuman", lim, bf + HUMAN_F, ord, "visits edgeResponseBytes", dim)} ${g("seriesAll", lim, bf, ord, "visits edgeResponseBytes", dim)} ${g("statuses", 25, bf, "count_DESC", "visits", "edgeResponseStatus")} ${g("paths", 25, bf + HUMAN_F + ", edgeResponseStatus: 200", "sum_visits_DESC", "visits", "clientRequestPath")} ${g("geo", 12, bf + HUMAN_F, "sum_visits_DESC", "visits", "clientCountryName")} ${g("bots", 15, bf, "count_DESC", "visits", "verifiedBotCategory")}}}}`;
  const extraQ = `${sig}{viewer{zones(filter:{zoneTag:$zone}){${g("devices", 6, bf + HUMAN_F, "sum_visits_DESC", "visits", "clientDeviceType")} ${g("browsers", 10, bf + HUMAN_F, "sum_visits_DESC", "visits", "userAgentBrowser")} ${g("cache", 8, bf, "count_DESC", "edgeResponseBytes", "cacheStatus")}}}}`;
  const vars = { zone: scope.zoneId, since, until, hosts: scope.hosts, ...(hasPL ? { pathLike: scope.pathLike } : {}) };
  const [cD, eD] = await Promise.all([cfGraphQL(token, coreQ, vars, fetchImpl), cfGraphQL(token, extraQ, vars, fetchImpl).catch(() => null)]);
  const zc = cD?.viewer?.zones?.[0] || {}, ze = eD?.viewer?.zones?.[0] || {}, bm = {}, codes = [];
  let hV = 0, hR = 0, hB = 0, tV = 0, tR = 0, tB = 0, s2 = 0, s3 = 0, s4 = 0, s5 = 0, cHit = 0, cTot = 0;
  for (const r of (zc.seriesHuman || [])) { const k = String(r.dimensions?.[dim] || ""); if (!k) continue; const v = +r.sum?.visits || 0, c = +r.count || 0, b = +r.sum?.edgeResponseBytes || 0; hV += v; hR += c; hB += b; const e = bm[k] || (bm[k] = { key: k, humanVisits: 0, humanReqs: 0, totalVisits: 0, totalReqs: 0, bytes: 0 }); e.humanVisits += v; e.humanReqs += c; }
  for (const r of (zc.seriesAll || [])) { const k = String(r.dimensions?.[dim] || ""); if (!k) continue; const v = +r.sum?.visits || 0, c = +r.count || 0, b = +r.sum?.edgeResponseBytes || 0; tV += v; tR += c; tB += b; const e = bm[k] || (bm[k] = { key: k, humanVisits: 0, humanReqs: 0, totalVisits: 0, totalReqs: 0, bytes: 0 }); e.totalVisits += v; e.totalReqs += c; e.bytes += b; }
  for (const r of (zc.statuses || [])) { const code = +r.dimensions?.edgeResponseStatus || 0, c = +r.count || 0; if (code >= 500) s5 += c; else if (code >= 400) s4 += c; else if (code >= 300) s3 += c; else if (code >= 200) s2 += c; if (code > 0) codes.push({ code, reqs: c, visits: +r.sum?.visits || 0 }); }
  const cache = (ze.cache || []).map((r) => { const st = String(r.dimensions?.cacheStatus || "unknown"), c = +r.count || 0; cTot += c; if (["hit", "revalidated", "stale"].includes(st)) cHit += c; return { status: st, reqs: c, bytes: +r.sum?.edgeResponseBytes || 0 }; }), stTot = s2 + s3 + s4 + s5;
  return {
    ok: true, supported: true, version: CFG.version, fetchedAt: until, win, granularity: isH ? "hour" : "day", scope,
    summary: mkEdgeSummary(hV, hR, hB, tV, tR, tB, zc.bots, { err4xxReqs: s4, err5xxReqs: s5, errorRatePct: stTot > 0 ? Number((((s4 + s5) / stTot) * 100).toFixed(2)) : 0, cacheHitReqs: cHit, cacheHitPct: cTot > 0 ? Number(((cHit / cTot) * 100).toFixed(1)) : 0 }),
    series: Object.values(bm).sort((a, b) => a.key.localeCompare(b.key)).map((pt) => ({ ...pt, label: isH ? pt.key.slice(11, 16) : pt.key })),
    statuses: { groups: { s2xx: s2, s3xx: s3, s4xx: s4, s5xx: s5 }, codes: codes.slice(0, 10) },
    paths: (zc.paths || []).map((r) => ({ path: String(r.dimensions?.clientRequestPath || "/"), visits: +r.sum?.visits || 0, reqs: +r.count || 0 })).filter((p) => p.visits > 0 && !SCANNER_PATH_RE.test(p.path)).slice(0, 15),
    geo: (zc.geo || []).map((r) => ({ code: String(r.dimensions?.clientCountryName || "XX"), visits: +r.sum?.visits || 0, reqs: +r.count || 0 })).filter((x) => x.visits > 0).slice(0, 10),
    devices: (ze.devices || []).map((r) => ({ type: String(r.dimensions?.clientDeviceType || "unknown"), visits: +r.sum?.visits || 0, reqs: +r.count || 0 })).filter((d) => d.visits > 0),
    browsers: (ze.browsers || []).map((r) => ({ name: String(r.dimensions?.userAgentBrowser || "Unknown"), visits: +r.sum?.visits || 0, reqs: +r.count || 0 })).filter((b) => b.visits > 0 && !BOT_BROWSER_RE.test(b.name)).slice(0, 8),
    cache,
  };
}
export function loadProjectAnalytics(env, item, win = "d7", force = false, fetchImpl = fetch, respectCd = false, ctx = null) {
  const cw = ["today", "d7", "d30"].includes(win) ? win : "d7";
  return !resolveProjectScope(item)?.supported ? fetchProjectAnalytics(env, item, cw, fetchImpl) : loadKvSwr(env, `proj:${item.id}:${cw}`, `probe:v71:proj:${item.id}:${cw}`, `probe:v71:projlock:${item.id}:${cw}`, PROJECT_CACHE_TTL_SEC * 1000, PROJECT_REFRESH_COOLDOWN_MS, force, respectCd, () => fetchProjectAnalytics(env, item, cw, fetchImpl), ctx);
}
