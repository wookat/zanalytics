// zanalytics v8.0 — Bounded-Concurrency Health Probes, History Ring, Strict Ping & Alerts
import { CFG, ALL_SITES, CHECKS, CHECK_GROUP_BY_ID } from "./generated.js";
import { RateLimiter, SWRStore } from "./cache.js";

export const KV_REPORT_KEY = "probe:v31:last_report";
export const KV_FAILED_KEY = "probe:v31:last_failed";
export const KV_HISTORY_KEY = "probe:v31:history30";
export const KV_RUN_LOCK_KEY = "probe:v41:run_lock";
export const RUN_COOLDOWN_MS = 60_000;
const EPOCH_MS = Date.UTC(2026, 2, 19);

const pingLimiter = new RateLimiter(60_000, 60, 512);
const kvStoreByState = new WeakMap();
function getKvCache(state) {
  let c = kvStoreByState.get(state);
  if (!c) { c = new SWRStore(32); kvStoreByState.set(state, c); }
  return c;
}

export const utcToday = () => new Date().toISOString().slice(0, 10);
export const expectedDayIndex = () => Math.max(1, Math.floor((Date.now() - EPOCH_MS) / 86400000) + 1);
export const isOwnedHostname = (h) => CFG.ownedDomains.some((d) => h === d || h.endsWith("." + d));

export function normalizeReportGroups(report) {
  if (!report || !Array.isArray(report.results)) return report;
  const checkById = Object.fromEntries(CHECKS.map((c) => [c.id, c]));
  const fix = (r) => {
    const c = checkById[r.id];
    const group = c ? c.group : (CHECK_GROUP_BY_ID[r.group] ? r.group : (CFG.defaultGroupId || "infra_core"));
    return { ...r, group, label: c?.label || r.label, tier: c?.tier || r.tier };
  };
  return { ...report, results: report.results.map(fix), failed: (report.failed || []).map(fix) };
}

export function calcPercentiles(results) {
  const ms = (results || []).map((r) => Number(r.ms) || 0).sort((a, b) => a - b);
  if (!ms.length) return { p50: 0, p95: 0, max: 0 };
  return { p50: ms[Math.floor((ms.length - 1) * 0.5)] || 0, p95: ms[Math.floor((ms.length - 1) * 0.95)] || 0, max: ms[ms.length - 1] || 0 };
}

async function runOne(chk, today, minDay, fetchImpl = fetch) {
  const t0 = Date.now();
  try {
    const init = chk.kind === "epoch-guess"
      ? { method: "POST", headers: { "user-agent": "ZalizeAnalytics/8.0", "content-type": "application/json" }, body: JSON.stringify({ day: minDay, photo: 0, year: 1965, lat: 40, lon: -74 }), signal: AbortSignal.timeout(12000) }
      : { redirect: chk.kind === "edge-alive" ? "manual" : "follow", headers: { "user-agent": "ZalizeAnalytics/8.0" }, signal: AbortSignal.timeout(12000) };
    const res = await fetchImpl(chk.url, init);
    const ms = Date.now() - t0;
    const base = { id: chk.id, group: chk.group, label: chk.label, url: chk.url, tier: chk.tier, status: res.status, ms };
    if (chk.kind === "edge-alive") {
      try { await res.body?.cancel(); } catch {}
      const ok = res.status >= 200 && res.status < 500;
      return { ...base, ok, detail: ok ? (chk.note || `HTTP ${res.status}`) : `HTTP ${res.status}`, error: ok ? undefined : `HTTP ${res.status}` };
    }
    if (!res.ok) { try { await res.body?.cancel(); } catch {} return { ...base, ok: false, error: `HTTP ${res.status}` }; }
    if (chk.kind === "text-ok") { const t = await res.text(); return { ...base, ok: t.trim().length > 0, detail: t.trim().slice(0, 20) || "ok" }; }
    if (chk.kind === "html") { const t = await res.text(); return { ...base, ok: t.length > 100, bytes: t.length }; }
    if (chk.kind === "html-needle" || chk.kind === "text-needle") { const t = await res.text(); const hit = t.includes(chk.needle); return { ...base, ok: hit, bytes: t.length, error: hit ? undefined : `missing "${chk.needle}"` }; }
    if (chk.kind === "xml") { const t = await res.text(); return { ...base, ok: t.includes("<loc>"), bytes: t.length }; }
    const data = await res.json();
    if (chk.kind === "json-date") { const ok = data.date === today; return { ...base, ok, date: data.date, error: ok ? undefined : `stale date ${data.date} != ${today}` }; }
    if (chk.kind === "json-day") { const ok = Number(data.day) >= minDay - 1 && data.ok !== false && (Boolean(data.title) || data.ok === true); return { ...base, ok, day: data.day, detail: `Day #${data.day}`, error: ok ? undefined : `stale day ${data.day}` }; }
    if (chk.kind === "json-epoch") { const ds = Array.isArray(data.days) ? data.days : []; const stripped = ds.filter((d) => Array.isArray(d.photos) && d.photos[0] && !("year" in d.photos[0])).length; return { ...base, ok: ds.length >= 60 && stripped >= 1, days: ds.length, detail: `${ds.length}d window` }; }
    if (chk.kind === "epoch-guess") { const ok = Boolean(data.score && typeof data.score.total === "number"); return { ...base, ok, detail: ok ? `score ${data.score.total}` : "bad payload" }; }
    if (chk.kind === "collector-status") {
      const ageMs = data.lastSeenMs != null ? Date.now() - Number(data.lastSeenMs) : (data.ageMs ?? 0);
      const ok = data.ok !== false && ageMs < 900_000;
      return { ...base, ok, ageSec: Math.round(ageMs / 1000), backupFresh: data.backupFresh, detail: `seen ${Math.round(ageMs / 1000)}s ago${data.backupFresh === false ? " · backup stale" : ""}` };
    }
    if (chk.kind === "json-ok") {
      const st = String(data?.status ?? "").toLowerCase();
      const ok = Boolean(data && typeof data === "object" && data.ok !== false && data.available !== false && data.stale !== true && data.db !== false && data.database !== "error" && !["error", "down", "unhealthy"].includes(st));
      const parts = [];
      if (data?.db === "ok" || data?.db === true || data?.database === "connected") parts.push("db:ok");
      else if (data?.db === false || data?.database === "error") parts.push("db:err");
      if (typeof data?.version === "string" && data.version) parts.push(`v${data.version.replace(/^v/i, "").slice(0, 12)}`);
      else if (typeof data?.rev === "string" && data.rev) parts.push(`rev:${data.rev.slice(0, 8)}`);
      else if (data?.schema_version != null) parts.push(`schema:${data.schema_version}`);
      if (data?.eventsCount != null) parts.push(`${data.eventsCount} events`);
      else if (data?.dataset?.total != null) parts.push(`${data.dataset.total} items`);
      else if (data?.users != null) parts.push(`${data.users} users`);
      else if (data?.ops_status?.run_key) parts.push(String(data.ops_status.run_key));
      else if (data?.model_loaded === true) parts.push("GPU ready");
      else if (data?.hasActiveOutage === false) parts.push("0 outage");
      else if (data?.hasActiveOutage === true) parts.push("outage!");
      if (!ok && data?.reason) parts.push(String(data.reason).slice(0, 24));
      return {
        ...base, ok,
        detail: parts.length ? parts.join(" · ") : (typeof data?.status === "string" && data.status ? data.status : (ok ? "ok" : "unhealthy")),
        error: ok ? undefined : (data?.reason ? `unhealthy: ${data.reason}` : (data?.stale === true ? "data stale" : (data?.available === false ? "unavailable" : "ok=false"))),
      };
    }
    return { ...base, ok: true };
  } catch (e) {
    return { id: chk.id, group: chk.group, label: chk.label, url: chk.url, tier: chk.tier, ok: false, status: 0, ms: Date.now() - t0, error: String(e).slice(0, 140) };
  }
}

export async function runAllChecks(fetchImpl = fetch) {
  const today = utcToday(), minDay = expectedDayIndex();
  const results = new Array(CHECKS.length);
  let cursor = 0;
  const worker = async () => { while (cursor < CHECKS.length) { const i = cursor++; results[i] = await runOne(CHECKS[i], today, minDay, fetchImpl); } };
  await Promise.all(Array.from({ length: Math.min(16, CHECKS.length || 1) }, worker));
  const failed = results.filter((r) => !r.ok);
  const avgMs = Math.round(results.reduce((s, r) => s + (r.ms || 0), 0) / (results.length || 1));
  const { p50: p50Ms, p95: p95Ms, max: maxMs } = calcPercentiles(results);
  return { version: CFG.version, checkedAt: new Date().toISOString(), utcDate: today, dayIndex: minDay, total: results.length, passed: results.length - failed.length, failedCount: failed.length, avgMs, p50Ms, p95Ms, maxMs, ok: failed.length === 0, failed, results };
}

export async function readCachedReport(env, ctx = null) {
  if (!env?.STATE) return { report: null, tier: "NO-KV" };
  const { value, tier } = await getKvCache(env.STATE).wrap("report", 15_000, 60_000, async () => {
    try { const raw = await env.STATE.get(KV_REPORT_KEY); return raw ? normalizeReportGroups(JSON.parse(raw)) : null; } catch { return null; }
  }, ctx);
  return { report: value, tier };
}

export function invalidateReportCache(env) { if (env?.STATE) getKvCache(env.STATE).invalidate(); }

export async function recordHistory(env, report) {
  if (!env?.STATE) return [];
  let hist = [];
  try { const raw = await env.STATE.get(KV_HISTORY_KEY); if (raw) hist = JSON.parse(raw) || []; } catch {}
  const entry = { date: report.utcDate, passed: report.passed, total: report.total, avgMs: report.avgMs || 0, ok: report.ok, checkedAt: report.checkedAt };
  const idx = hist.findIndex((h) => h.date === entry.date);
  if (idx >= 0) hist[idx] = entry; else hist.push(entry);
  hist = hist.slice(-30);
  try { await env.STATE.put(KV_HISTORY_KEY, JSON.stringify(hist), { expirationTtl: 86400 * 60 }); } catch {}
  getKvCache(env.STATE).set("history", hist, 30_000, 120_000);
  return hist;
}

export async function loadHistory(env, report, ctx = null) {
  let hist = [];
  if (env?.STATE) {
    const { value } = await getKvCache(env.STATE).wrap("history", 30_000, 120_000, async () => {
      try { const raw = await env.STATE.get(KV_HISTORY_KEY); return raw ? JSON.parse(raw) || [] : []; } catch { return []; }
    }, ctx);
    hist = Array.isArray(value) ? [...value] : [];
  }
  if (!hist.some((h) => h.date === report.utcDate)) {
    hist.push({ date: report.utcDate, passed: report.passed, total: report.total, avgMs: report.avgMs || 0, ok: report.ok, checkedAt: report.checkedAt });
  }
  return hist.slice(-30);
}

function normalizeExactUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || "").trim());
    if (u.protocol !== "https:") return null;
    const h = u.hostname.toLowerCase();
    return isOwnedHostname(h) ? `${u.protocol}//${h}${u.pathname}${u.search}` : null;
  } catch { return null; }
}

const ALLOWED_PING_TARGETS = (() => {
  const map = new Map();
  const add = (url, method = "GET", mode = "") => {
    const key = normalizeExactUrl(url);
    if (!key) return;
    const m = method === "POST" ? "POST" : "GET";
    const prev = map.get(key);
    if (!prev) map.set(key, { method: m, mode: mode === "alive" ? "alive" : "" });
    else if (mode === "alive" && !prev.mode) prev.mode = "alive";
  };
  for (const it of ALL_SITES) {
    add(it.url, it.pingMethod || "GET", it.pingMode || "");
    for (const ep of (it.endpoints || [])) add(ep.url, ep.pingMethod || "GET", ep.pingMode || "");
  }
  for (const c of CHECKS) add(c.url, c.kind === "epoch-guess" ? "POST" : "GET", c.kind === "edge-alive" ? "alive" : "");
  return map;
})();

export function lookupAllowedPing(rawUrl) {
  const key = normalizeExactUrl(rawUrl);
  const entry = key ? ALLOWED_PING_TARGETS.get(key) : null;
  return entry ? { url: key, method: entry.method, mode: entry.mode } : null;
}

export function isAllowedPingUrl(rawUrl, method = "GET") {
  const entry = lookupAllowedPing(rawUrl);
  return Boolean(entry && entry.method === String(method || "GET").toUpperCase());
}

export const checkPingRateLimit = (clientKey, nowMs = Date.now()) => pingLimiter.check(clientKey, nowMs);

export function buildWebhookPayload(url, summary, report) {
  const u = String(url || "").toLowerCase();
  if (u.includes("feishu") || u.includes("larksuite")) return { msg_type: "text", content: { text: summary } };
  if (u.includes("qyapi.weixin.qq.com")) return { msgtype: "text", text: { content: summary } };
  return { text: summary, content: summary, report };
}

export async function dispatchAlerts(env, report, newlyFailed, recovered, fetchImpl = fetch) {
  const isCustom = Boolean(report?.customTitle && report?.customBody);
  if (!isCustom && !newlyFailed.length && !recovered.length) return { sent: [] };
  const lines = [`[${CFG.brandName} ${CFG.version}] ${report.passed}/${report.total} OK (${report.utcDate})`];
  if (newlyFailed.length) lines.push(`NEW FAIL: ${report.failed.filter((f) => newlyFailed.includes(f.id)).map((f) => `${f.id}(${f.error || f.status})`).join(", ")}`);
  if (recovered.length) lines.push(`RECOVERED: ${recovered.join(", ")}`);
  lines.push(`Dashboard: ${CFG.canonicalOrigin}/probes`);
  const summary = isCustom ? String(report.customBody) : lines.join("\n");
  const subject = isCustom ? String(report.customTitle) : (newlyFailed.length ? `[ALERT] ${CFG.brandShort} ${newlyFailed.length} service(s) down (${report.utcDate})` : `[RECOVERED] ${CFG.brandShort} all ${report.total} services healthy (${report.utcDate})`);
  const sent = [];

  if (env?.ZMAIL_API_KEY && env?.ALERT_EMAIL) {
    const zf = env.ZMAIL?.fetch ? (u, i) => env.ZMAIL.fetch(u, i) : fetchImpl;
    const idem = isCustom
      ? `zanalytics-briefing-${report.utcDate}`.slice(0, 120)
      : `sentinel-${report.utcDate}-f-${newlyFailed.join(".") || "0"}-r-${recovered.join(".") || "0"}`.slice(0, 120);
    try {
      const r = await zf(env.ZMAIL_ENDPOINT || CFG.zmailUrl || "https://zmail.internal/emails", {
        method: "POST",
        headers: { authorization: `Bearer ${env.ZMAIL_API_KEY}`, "content-type": "application/json", "idempotency-key": idem },
        body: JSON.stringify({ from: env.ALERT_FROM || CFG.alertFrom, to: String(env.ALERT_EMAIL).split(",").map((s) => s.trim()).filter(Boolean), subject, text: summary, metadata: { lane: "high", source: "dg-daily-probe" } }),
      });
      if (r?.ok) sent.push("zmail");
    } catch {}
  }
  if (env?.NTFY_URL) {
    const headers = { Title: subject, Priority: newlyFailed.length ? "high" : "default", Tags: newlyFailed.length ? "rotating_light" : "white_check_mark" };
    if (env.NTFY_TOKEN) headers.Authorization = `Bearer ${env.NTFY_TOKEN}`;
    try { if ((await fetchImpl(env.NTFY_URL, { method: "POST", headers, body: summary }))?.ok) sent.push("ntfy"); } catch {}
  }
  if (env?.ALERT_WEBHOOK_URL) {
    try { if ((await fetchImpl(env.ALERT_WEBHOOK_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(buildWebhookPayload(env.ALERT_WEBHOOK_URL, summary, report)) }))?.ok) sent.push("webhook"); } catch {}
  }
  if (env?.RESEND_API_KEY && env?.ALERT_EMAIL && !sent.includes("zmail")) {
    try {
      const r = await fetchImpl("https://api.resend.com/emails", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${env.RESEND_API_KEY}` },
        body: JSON.stringify({ from: env.ALERT_FROM || CFG.alertFrom, to: [env.ALERT_EMAIL], subject, text: summary }),
      });
      if (r?.ok) sent.push("resend");
    } catch {}
  }
  return { sent, subject, summary };
}
