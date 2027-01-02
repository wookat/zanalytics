// zanalytics v10.0 — Bounded-Concurrency Semantic Probes, History Ring, Allowlisted Ping & Alerts
import { CFG, ALL_SITES, CHECKS, CHECK_GROUP_BY_ID } from "./generated.js";
import { RateLimiter, SWRStore } from "./cache.js";

export const KV_REPORT_KEY = "probe:v31:last_report", KV_FAILED_KEY = "probe:v31:last_failed", KV_HISTORY_KEY = "probe:v31:history30", KV_RUN_LOCK_KEY = "probe:v41:run_lock", RUN_COOLDOWN_MS = 60_000;
const EPOCH_MS = Date.UTC(2026, 2, 19), pingLimiter = new RateLimiter(60_000, 60, 512), kvStoreByState = new WeakMap();
const getKvCache = (s) => { let c = kvStoreByState.get(s); if (!c) { c = new SWRStore(32); kvStoreByState.set(s, c); } return c; };
const CHECK_BY_ID = Object.fromEntries(CHECKS.map((c) => [c.id, c]));

export const utcToday = () => new Date().toISOString().slice(0, 10);
export const expectedDayIndex = () => Math.max(1, Math.floor((Date.now() - EPOCH_MS) / 86400000) + 1);
export const isOwnedHostname = (h) => CFG.ownedDomains.some((d) => h === d || h.endsWith("." + d));
export const normalizeReportGroups = (r) => !r || !Array.isArray(r.results) ? r : { ...r, results: r.results.map((x) => { const c = CHECK_BY_ID[x.id]; return { ...x, group: c ? c.group : (CHECK_GROUP_BY_ID[x.group] ? x.group : (CFG.defaultGroupId || "infra_core")), label: c?.label || x.label, tier: c?.tier || x.tier }; }), failed: (r.failed || []).map((x) => { const c = CHECK_BY_ID[x.id]; return { ...x, group: c ? c.group : (CHECK_GROUP_BY_ID[x.group] ? x.group : (CFG.defaultGroupId || "infra_core")), label: c?.label || x.label, tier: c?.tier || x.tier }; }) };
export function calcPercentiles(results) {
  const ms = (results || []).map((r) => +r.ms || 0).sort((a, b) => a - b);
  return ms.length ? { p50: ms[Math.floor((ms.length - 1) * 0.5)] || 0, p95: ms[Math.floor((ms.length - 1) * 0.95)] || 0, max: ms[ms.length - 1] || 0 } : { p50: 0, p95: 0, max: 0 };
}

async function runOne(chk, today, minDay, fetchImpl = fetch) {
  const t0 = Date.now(), base = { id: chk.id, group: chk.group, label: chk.label, url: chk.url, tier: chk.tier };
  try {
    const init = chk.kind === "epoch-guess"
      ? { method: "POST", headers: { "user-agent": `ZalizeAnalytics/${CFG.version}`, "content-type": "application/json" }, body: JSON.stringify({ day: minDay, photo: 0, year: 1965, lat: 40, lon: -74 }), signal: AbortSignal.timeout(12000) }
      : { redirect: chk.kind === "edge-alive" ? "manual" : "follow", headers: { "user-agent": `ZalizeAnalytics/${CFG.version}` }, signal: AbortSignal.timeout(12000) };
    const res = await fetchImpl(chk.url, init), ms = Date.now() - t0, b = { ...base, status: res.status, ms };
    if (chk.kind === "edge-alive") { try { await res.body?.cancel(); } catch {} const ok = res.status >= 200 && res.status < 500; return { ...b, ok, detail: ok ? (chk.note || `HTTP ${res.status}`) : `HTTP ${res.status}`, error: ok ? undefined : `HTTP ${res.status}` }; }
    if (!res.ok) { try { await res.body?.cancel(); } catch {} return { ...b, ok: false, error: `HTTP ${res.status}` }; }
    if (["text-ok", "html", "html-needle", "text-needle", "xml"].includes(chk.kind)) {
      const t = await res.text();
      if (chk.kind === "text-ok") return { ...b, ok: t.trim().length > 0, detail: t.trim().slice(0, 20) || "ok" };
      if (chk.kind === "html") return { ...b, ok: t.length > 100, bytes: t.length };
      if (chk.kind === "xml") return { ...b, ok: t.includes("<loc>"), bytes: t.length };
      const hit = t.includes(chk.needle); return { ...b, ok: hit, bytes: t.length, error: hit ? undefined : `missing "${chk.needle}"` };
    }
    const d = await res.json();
    if (chk.kind === "json-date") { const ok = d.date === today; return { ...b, ok, date: d.date, error: ok ? undefined : `stale date ${d.date} != ${today}` }; }
    if (chk.kind === "json-day") { const ok = Number(d.day) >= minDay - 1 && d.ok !== false && (Boolean(d.title) || d.ok === true); return { ...b, ok, day: d.day, detail: `Day #${d.day}`, error: ok ? undefined : `stale day ${d.day}` }; }
    if (chk.kind === "json-epoch") { const ds = Array.isArray(d.days) ? d.days : [], stripped = ds.filter((x) => Array.isArray(x.photos) && x.photos[0] && !("year" in x.photos[0])).length; return { ...b, ok: ds.length >= 60 && stripped >= 1, days: ds.length, detail: `${ds.length}d window` }; }
    if (chk.kind === "epoch-guess") { const ok = Boolean(d.score && typeof d.score.total === "number"); return { ...b, ok, detail: ok ? `score ${d.score.total}` : "bad payload" }; }
    if (chk.kind === "collector-status") { const ageMs = d.lastSeenMs != null ? Date.now() - Number(d.lastSeenMs) : (d.ageMs ?? 0), ok = d.ok !== false && ageMs < 900_000; return { ...b, ok, ageSec: Math.round(ageMs / 1000), backupFresh: d.backupFresh, detail: `seen ${Math.round(ageMs / 1000)}s ago${d.backupFresh === false ? " · backup stale" : ""}` }; }
    if (chk.kind === "json-ok") {
      const st = String(d?.status ?? "").toLowerCase(), ok = Boolean(d && typeof d === "object" && d.ok !== false && d.available !== false && d.stale !== true && d.db !== false && d.database !== "error" && !["error", "down", "unhealthy"].includes(st));
      const parts = [
        (d?.db === "ok" || d?.db === true || d?.database === "connected") ? "db:ok" : ((d?.db === false || d?.database === "error") ? "db:err" : ""),
        typeof d?.version === "string" && d.version ? `v${d.version.replace(/^v/i, "").slice(0, 12)}` : (typeof d?.rev === "string" && d.rev ? `rev:${d.rev.slice(0, 8)}` : (d?.schema_version != null ? `schema:${d.schema_version}` : "")),
        d?.eventsCount != null ? `${d.eventsCount} events` : (d?.dataset?.total != null ? `${d.dataset.total} items` : (d?.users != null ? `${d.users} users` : (d?.ops_status?.run_key ? String(d.ops_status.run_key) : (d?.model_loaded === true ? "GPU ready" : (d?.hasActiveOutage === false ? "0 outage" : (d?.hasActiveOutage === true ? "outage!" : "")))))),
        !ok && d?.reason ? String(d.reason).slice(0, 24) : "",
      ].filter(Boolean);
      return { ...b, ok, detail: parts.length ? parts.join(" · ") : (typeof d?.status === "string" && d.status ? d.status : (ok ? "ok" : "unhealthy")), error: ok ? undefined : (d?.reason ? `unhealthy: ${d.reason}` : (d?.stale === true ? "data stale" : (d?.available === false ? "unavailable" : "ok=false"))) };
    }
    return { ...b, ok: true };
  } catch (e) { return { ...base, ok: false, status: 0, ms: Date.now() - t0, error: String(e).slice(0, 140) }; }
}

export async function runAllChecks(fetchImpl = fetch) {
  const today = utcToday(), minDay = expectedDayIndex(), results = new Array(CHECKS.length); let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(16, CHECKS.length || 1) }, async () => { while (cursor < CHECKS.length) { const i = cursor++; results[i] = await runOne(CHECKS[i], today, minDay, fetchImpl); } }));
  const failed = results.filter((r) => !r.ok), { p50: p50Ms, p95: p95Ms, max: maxMs } = calcPercentiles(results);
  const avgMs = Math.round(results.reduce((s, r) => s + (r.ms || 0), 0) / (results.length || 1));
  return { version: CFG.version, checkedAt: new Date().toISOString(), utcDate: today, dayIndex: minDay, total: results.length, passed: results.length - failed.length, failedCount: failed.length, avgMs, p50Ms, p95Ms, maxMs, ok: !failed.length, failed, results };
}

export async function readCachedReport(env, ctx = null) {
  if (!env?.STATE) return { report: null, tier: "NO-KV" };
  const { value, tier } = await getKvCache(env.STATE).wrap("report", 15_000, 60_000, async () => { try { const r = await env.STATE.get(KV_REPORT_KEY); return r ? normalizeReportGroups(JSON.parse(r)) : null; } catch { return null; } }, ctx);
  return { report: value, tier };
}
export const invalidateReportCache = (env) => { if (env?.STATE) getKvCache(env.STATE).invalidate(); };
export async function recordHistory(env, report) {
  if (!env?.STATE) return [];
  let hist = []; try { const raw = await env.STATE.get(KV_HISTORY_KEY); if (raw) hist = JSON.parse(raw) || []; } catch {}
  const entry = { date: report.utcDate, passed: report.passed, total: report.total, avgMs: report.avgMs || 0, ok: report.ok, checkedAt: report.checkedAt }, idx = hist.findIndex((h) => h.date === entry.date);
  if (idx >= 0) hist[idx] = entry; else hist.push(entry); hist = hist.slice(-30);
  try { await env.STATE.put(KV_HISTORY_KEY, JSON.stringify(hist), { expirationTtl: 86400 * 60 }); } catch {}
  getKvCache(env.STATE).set("history", hist, 30_000, 120_000); return hist;
}
export async function loadHistory(env, report, ctx = null) {
  let hist = [];
  if (env?.STATE) {
    const { value } = await getKvCache(env.STATE).wrap("history", 30_000, 120_000, async () => { try { const r = await env.STATE.get(KV_HISTORY_KEY); return r ? JSON.parse(r) || [] : []; } catch { return []; } }, ctx);
    hist = Array.isArray(value) ? [...value] : [];
  }
  if (!hist.some((h) => h.date === report.utcDate)) hist.push({ date: report.utcDate, passed: report.passed, total: report.total, avgMs: report.avgMs || 0, ok: report.ok, checkedAt: report.checkedAt });
  return hist.slice(-30);
}

const normExactUrl = (u) => { try { const x = new URL(String(u || "").trim()), h = x.hostname.toLowerCase(); return x.protocol === "https:" && isOwnedHostname(h) ? `${x.protocol}//${h}${x.pathname}${x.search}` : null; } catch { return null; } };
const ALLOWED_PING_TARGETS = (() => {
  const m = new Map(), add = (url, method = "GET", mode = "") => { const k = normExactUrl(url); if (!k) return; const prev = m.get(k); if (!prev) m.set(k, { method: method === "POST" ? "POST" : "GET", mode: mode === "alive" ? "alive" : "" }); else if (mode === "alive" && !prev.mode) prev.mode = "alive"; };
  for (const it of ALL_SITES) { add(it.url, it.pingMethod, it.pingMode); for (const ep of (it.endpoints || [])) add(ep.url, ep.pingMethod, ep.pingMode); }
  for (const c of CHECKS) add(c.url, c.kind === "epoch-guess" ? "POST" : "GET", c.kind === "edge-alive" ? "alive" : "");
  return m;
})();
export const lookupAllowedPing = (rawUrl) => { const k = normExactUrl(rawUrl), e = k ? ALLOWED_PING_TARGETS.get(k) : null; return e ? { url: k, method: e.method, mode: e.mode } : null; };
export const isAllowedPingUrl = (rawUrl, method = "GET") => { const e = lookupAllowedPing(rawUrl); return Boolean(e && e.method === String(method || "GET").toUpperCase()); };
export const checkPingRateLimit = (clientKey, nowMs = Date.now()) => pingLimiter.check(clientKey, nowMs);
export const buildWebhookPayload = (url, summary, report) => { const u = String(url || "").toLowerCase(); return (u.includes("feishu") || u.includes("larksuite")) ? { msg_type: "text", content: { text: summary } } : u.includes("qyapi.weixin.qq.com") ? { msgtype: "text", text: { content: summary } } : { text: summary, content: summary, report }; };

export async function dispatchAlerts(env, report, newlyFailed, recovered, fetchImpl = fetch) {
  const isCustom = Boolean(report?.customTitle && report?.customBody);
  if (!isCustom && !newlyFailed.length && !recovered.length) return { sent: [] };
  const summary = isCustom ? String(report.customBody) : [`[${CFG.brandName} ${CFG.version}] ${report.passed}/${report.total} OK (${report.utcDate})`, newlyFailed.length ? `NEW FAIL: ${report.failed.filter((f) => newlyFailed.includes(f.id)).map((f) => `${f.id}(${f.error || f.status})`).join(", ")}` : "", recovered.length ? `RECOVERED: ${recovered.join(", ")}` : "", `Dashboard: ${CFG.canonicalOrigin}/probes`].filter(Boolean).join("\n");
  const subject = isCustom ? String(report.customTitle) : (newlyFailed.length ? `[ALERT] ${CFG.brandShort} ${newlyFailed.length} service(s) down (${report.utcDate})` : `[RECOVERED] ${CFG.brandShort} all ${report.total} services healthy (${report.utcDate})`);
  const sent = [], from = env?.ALERT_FROM || CFG.alertFrom, send = async (name, fn) => { try { if ((await fn())?.ok) sent.push(name); } catch {} };
  if (env?.ZMAIL_API_KEY && env?.ALERT_EMAIL) await send("zmail", () => (env.ZMAIL?.fetch ? (u, i) => env.ZMAIL.fetch(u, i) : fetchImpl)(env.ZMAIL_ENDPOINT || CFG.zmailUrl || "https://zmail.internal/emails", { method: "POST", headers: { authorization: `Bearer ${env.ZMAIL_API_KEY}`, "content-type": "application/json", "idempotency-key": (isCustom ? `zanalytics-briefing-${report.utcDate}` : `sentinel-${report.utcDate}-f-${newlyFailed.join(".") || "0"}-r-${recovered.join(".") || "0"}`).slice(0, 120) }, body: JSON.stringify({ from, to: String(env.ALERT_EMAIL).split(",").map((s) => s.trim()).filter(Boolean), subject, text: summary, metadata: { lane: "high", source: "dg-daily-probe" } }) }));
  if (env?.NTFY_URL) await send("ntfy", () => fetchImpl(env.NTFY_URL, { method: "POST", headers: { Title: subject, Priority: newlyFailed.length ? "high" : "default", Tags: newlyFailed.length ? "rotating_light" : "white_check_mark", ...(env.NTFY_TOKEN ? { Authorization: `Bearer ${env.NTFY_TOKEN}` } : {}) }, body: summary }));
  if (env?.ALERT_WEBHOOK_URL) await send("webhook", () => fetchImpl(env.ALERT_WEBHOOK_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(buildWebhookPayload(env.ALERT_WEBHOOK_URL, summary, report)) }));
  if (env?.RESEND_API_KEY && env?.ALERT_EMAIL && !sent.includes("zmail")) await send("resend", () => fetchImpl("https://api.resend.com/emails", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${env.RESEND_API_KEY}` }, body: JSON.stringify({ from, to: [env.ALERT_EMAIL], subject, text: summary }) }));
  return { sent, subject, summary };
}
