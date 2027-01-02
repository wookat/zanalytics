// zanalytics v10.0 — Unified Behavioral, Funnel, Retention, Cohort, Person & Safe-SQL Engine (Full L1 SWR)
import { CFG, SITE_BY_ID } from "./generated.js";
import { detectV9Schema, getTelemetryDbState } from "./telemetry.js";

const PII_KEYS = new Set(["email", "mail", "phone", "mobile", "tel", "name", "fullname", "real_name", "address", "ip", "id_card"]);
const SAFE_KEY_RE = /^[a-zA-Z0-9_]{1,40}$/, SAFE_ID_RE = /^[a-zA-Z0-9_-]{2,48}$/, VALID_CMPS = new Set(["==", "!=", ">", ">=", "<", "<=", "contains"]);
const ALLOWED_SQL_TABLES = new Set(["telemetry_events", "telemetry_persons", "telemetry_aliases", "telemetry_user_daily", "telemetry_rollup_hourly", "telemetry_rollup_dims", "telemetry_cohorts", "telemetry_funnels", "telemetry_insights"]);
const FORBIDDEN_SQL_RE = /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|ATTACH|DETACH|PRAGMA|VACUUM|REINDEX|BEGIN|COMMIT|ROLLBACK|TRIGGER|SAVEPOINT|LOAD_EXTENSION)\b/i;

export const BUILTIN_COHORTS = [
  { id: "identified-users", name: "已登录实名用户", description: "已通过 identify 绑定业务账号 ID 的用户人群", projectId: "*", builtin: true, rules: { op: "AND", conditions: [{ field: "is_identified", cmp: "==", value: 1 }] } },
  { id: "returning-power", name: "高活跃回访人群", description: "累计活跃天数 ≥ 2 天的核心回访人群", projectId: "*", builtin: true, rules: { op: "AND", conditions: [{ field: "active_days", cmp: ">=", value: 2 }] } },
  { id: "cross-product", name: "跨产品深度用户", description: "访问过 ≥ 2 个站点的跨产品生态人群", projectId: "*", builtin: true, rules: { op: "AND", conditions: [{ field: "projects_count", cmp: ">=", value: 2 }] } },
  { id: "mobile-visitors", name: "移动端人群", description: "主力终端为手机或平板的访客群体", projectId: "*", builtin: true, rules: { op: "OR", conditions: [{ field: "device", cmp: "==", value: "mobile" }, { field: "device", cmp: "==", value: "tablet" }] } },
];

const winDays = (w) => w === "today" ? 1 : (w === "d30" ? 30 : (w === "d90" ? 90 : 7));
const jParse = (s, fb) => { try { return s ? JSON.parse(s) : fb; } catch { return fb; } };
export const maskExternalId = (raw, canOps = false) => { const s = String(raw || ""); return (!s || canOps) ? s : `u:****${s.slice(-4)}`; };
export function redactTraits(raw, canOps = false) {
  const obj = typeof raw === "string" ? jParse(raw, {}) : raw;
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
  if (canOps) return obj;
  return Object.fromEntries(Object.entries(obj).filter(([k]) => !PII_KEYS.has(k.toLowerCase())));
}
export function redactPersonRow(r, canOps = false) {
  if (!r) return null;
  const pid = String(r.person_id || ""), projs = jParse(r.projects_json, []);
  return {
    personId: pid, externalUserId: maskExternalId(r.external_user_id, canOps), isIdentified: Number(r.is_identified) === 1,
    kind: pid.startsWith("u:") ? "identified" : (pid.startsWith("a:") ? "anon" : "hash"),
    firstSeenTs: +r.first_seen_ts || 0, lastSeenTs: +r.last_seen_ts || 0, firstProject: String(r.first_project || ""), lastProject: String(r.last_project || ""),
    firstReferrer: String(r.first_referrer || ""), firstUtmSource: String(r.first_utm_source || ""), firstUtmMedium: String(r.first_utm_medium || ""), firstUtmCampaign: String(r.first_utm_campaign || ""),
    country: String(r.country || ""), device: String(r.device || "desktop"), platform: String(r.platform || "web"),
    projects: Array.isArray(projs) ? projs : [], traits: redactTraits(r.traits_json, canOps),
    totalEvents: +r.total_events || 0, totalPageviews: +r.total_pageviews || 0, totalSessions: +r.total_sessions || 0, activeDays: +r.active_days || 1,
  };
}
const mapEvRow = (r, canOps) => ({
  id: r.id, projectId: r.project_id, projectName: SITE_BY_ID[r.project_id]?.name || r.project_id, event: r.event, path: r.path,
  referrer: r.referrer_host || "", utmSource: r.utm_source || "", sessionId: r.session_id, platform: r.platform, country: r.country,
  device: r.device, durationMs: +r.duration_ms || 0, props: jParse(r.props_json, {}), ts: +r.ts || 0,
  ...(r.person_id !== undefined ? { personId: r.person_id, externalUserId: maskExternalId(r.external_user_id, canOps) } : {}),
});

async function swrRun(db, key, opts, loader, freshMs = 15_000, staleMs = 120_000) {
  if (opts?.bypassCache) return loader();
  const { value, entry, tier } = await getTelemetryDbState(db).swr.wrap(key, freshMs, staleMs, loader, opts?.ctx);
  if (opts?.meta) { opts.meta.tier = tier; opts.meta.entry = entry; }
  return value;
}
const requireV9 = async (env) => Boolean(env?.TELEMETRY_DB && await detectV9Schema(env.TELEMETRY_DB));
const v9Missing = { ok: false, status: 503, error: "v9_migration_required" };
async function delEntity(env, table, id, errCode, bustPrefix) {
  if (!(await requireV9(env))) return v9Missing;
  const cid = String(id || "").trim(); if (!SAFE_ID_RE.test(cid)) return { ok: false, status: 400, error: errCode };
  const res = await env.TELEMETRY_DB.prepare(`DELETE FROM ${table} WHERE id = ?`).bind(cid).run();
  getTelemetryDbState(env.TELEMETRY_DB).swr.invalidate(bustPrefix);
  return { ok: true, deleted: (res?.meta?.changes || 0) > 0 };
}

const PROJ_CTE = "WITH proj_stats AS (SELECT person_id, COUNT(*) AS p_active_days, SUM(pageviews) AS p_pageviews, SUM(pageviews+custom_events) AS p_events, SUM(sessions) AS p_sessions, MAX(last_ts) AS p_last_seen_ts FROM telemetry_user_daily WHERE project_id = ? GROUP BY person_id) ";
export function compileCohortSql(rules, projectId = "*") {
  const pid = String(projectId || "*").trim() || "*", isScoped = pid !== "*", op = String(rules?.op || "AND").toUpperCase() === "OR" ? "OR" : "AND";
  const cteParams = isScoped ? [pid] : [], whereParams = [], clauses = [], nowSec = Math.floor(Date.now() / 1000);
  const cteSql = isScoped ? PROJ_CTE : "", fromSql = isScoped ? "FROM proj_stats ps JOIN telemetry_persons p ON p.person_id = ps.person_id" : "FROM telemetry_persons p";
  const numMap = { is_identified: "p.is_identified", active_days: isScoped ? "ps.p_active_days" : "p.active_days", total_events: isScoped ? "ps.p_events" : "p.total_events", total_pageviews: isScoped ? "ps.p_pageviews" : "p.total_pageviews", total_sessions: isScoped ? "ps.p_sessions" : "p.total_sessions", projects_count: "COALESCE(json_array_length(p.projects_json), 0)", days_since_last_seen: isScoped ? `((${nowSec} - ps.p_last_seen_ts) / 86400.0)` : `((${nowSec} - p.last_seen_ts) / 86400.0)` };
  const strMap = { country: "p.country", device: "p.device", platform: "p.platform", first_referrer: "p.first_referrer", first_utm_source: "p.first_utm_source", first_project: "p.first_project", last_project: "p.last_project" };
  for (const c of (Array.isArray(rules?.conditions) ? rules.conditions.slice(0, 12) : [])) {
    if (!c || typeof c !== "object") continue;
    const field = String(c.field || "").trim(), cmp = String(c.cmp || "==").trim();
    if (field === "did_event" || field === "not_did_event") {
      const evName = String(c.event || "").trim().slice(0, 48); if (!evName) continue;
      const sinceTs = nowSec - Math.min(90, Math.max(1, Number(c.window_days ?? c.windowDays ?? 30) || 30)) * 86400, minC = Math.max(1, Math.min(1000, Number(c.min_count ?? c.minCount ?? 1) || 1));
      clauses.push(`${field === "not_did_event" ? "NOT " : ""}EXISTS (SELECT 1 FROM telemetry_events e WHERE e.person_id = p.person_id${isScoped ? " AND e.project_id = ?" : ""} AND e.event = ? AND e.ts >= ? GROUP BY e.person_id HAVING COUNT(*) >= ?)`);
      if (isScoped) whereParams.push(pid); whereParams.push(evName, sinceTs, minC); continue;
    }
    if (!VALID_CMPS.has(cmp)) continue;
    const sqlOp = cmp === "==" ? "=" : cmp;
    if (numMap[field]) { const num = Number(c.value); if (Number.isFinite(num) && cmp !== "contains") { clauses.push(`${numMap[field]} ${sqlOp} ?`); whereParams.push(num); } }
    else if (strMap[field]) { const val = String(c.value ?? "").trim().slice(0, 120).toLowerCase(); clauses.push(cmp === "contains" ? `LOWER(${strMap[field]}) LIKE ?` : `LOWER(${strMap[field]}) ${sqlOp} ?`); whereParams.push(cmp === "contains" ? `%${val}%` : val); }
    else if (field.startsWith("trait.")) {
      const tk = field.slice(6); if (!SAFE_KEY_RE.test(tk)) continue;
      const expr = `json_extract(p.traits_json, '$.${tk}')`, isNum = cmp !== "contains" && typeof c.value === "number" && Number.isFinite(c.value);
      clauses.push(isNum ? `CAST(${expr} AS REAL) ${sqlOp} ?` : `LOWER(CAST(${expr} AS TEXT)) ${cmp === "contains" ? "LIKE" : sqlOp} ?`);
      whereParams.push(isNum ? c.value : (cmp === "contains" ? `%${String(c.value ?? "").toLowerCase().slice(0, 120)}%` : String(c.value ?? "").toLowerCase().slice(0, 120)));
    }
  }
  return { cteSql, cteParams, fromSql, whereSql: clauses.length ? `WHERE ${clauses.join(` ${op} `)}` : "", whereParams, params: [...cteParams, ...whereParams], isScoped };
}

export async function listCohorts(env, projectId = "*", opts = {}) {
  if (!(await requireV9(env))) return { ok: true, available: false, reason: "v9_migration_required", cohorts: [] };
  const pid = String(projectId || "*").trim() || "*";
  return swrRun(env.TELEMETRY_DB, `coh:list:${pid}`, opts, async () => {
    const saved = ((await env.TELEMETRY_DB.prepare("SELECT * FROM telemetry_cohorts ORDER BY updated_at DESC").bind().all())?.results || []).map((r) => ({ id: r.id, name: r.name, description: r.description || "", projectId: r.project_id || "*", builtin: false, rules: jParse(r.rules_json, { op: "AND", conditions: [] }), createdAt: +r.created_at || 0, updatedAt: +r.updated_at || 0 }));
    const all = [...saved, ...BUILTIN_COHORTS.filter((b) => !saved.some((s) => s.id === b.id))];
    return { ok: true, available: true, cohorts: pid !== "*" ? all.filter((c) => c.projectId === "*" || c.projectId === pid) : all };
  });
}
async function resolveCohortById(env, cohortId, overridePid = "") { const id = String(cohortId || "").trim(); if (!id) return null; const hit = (await listCohorts(env, "*")).cohorts.find((c) => c.id === id); return hit ? (overridePid && overridePid !== "*" && hit.projectId === "*" ? { ...hit, projectId: overridePid } : hit) : null; }
async function resolveCohortFilter(env, cohortId, projectId, aliasCol) {
  if (!cohortId) return { ok: true, cteSql: "", cteParams: [], clause: "", whereParams: [] };
  const coh = await resolveCohortById(env, cohortId, projectId); if (!coh) return { ok: false, status: 404, error: "cohort_not_found" };
  const comp = compileCohortSql(coh.rules, projectId !== "*" ? projectId : coh.projectId);
  return { ok: true, comp, cteSql: comp.cteSql, cteParams: comp.cteParams, clause: ` AND ${aliasCol} IN (SELECT p.person_id ${comp.fromSql} ${comp.whereSql})`, whereParams: comp.whereParams };
}
export async function saveCohort(env, body) {
  if (!(await requireV9(env))) return v9Missing;
  const id = String(body?.id || "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "-").slice(0, 48), name = String(body?.name || "").trim().slice(0, 80), description = String(body?.description || "").trim().slice(0, 240), projectId = String(body?.projectId || body?.project_id || "*").trim() || "*", rules = body?.rules;
  if (!SAFE_ID_RE.test(id) || !name || !Array.isArray(rules?.conditions) || !rules.conditions.length) return { ok: false, status: 400, error: "invalid_cohort_payload" };
  if (projectId !== "*" && !SITE_BY_ID[projectId]) return { ok: false, status: 400, error: "invalid_project_id" };
  const nowSec = Math.floor(Date.now() / 1000);
  await env.TELEMETRY_DB.prepare("INSERT INTO telemetry_cohorts (id, name, description, project_id, rules_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, description=excluded.description, project_id=excluded.project_id, rules_json=excluded.rules_json, updated_at=excluded.updated_at").bind(id, name, description, projectId, JSON.stringify(rules), nowSec, nowSec).run();
  getTelemetryDbState(env.TELEMETRY_DB).swr.invalidate();
  return { ok: true, id, name, projectId, rules };
}
export const deleteCohort = (env, id) => delEntity(env, "telemetry_cohorts", id, "invalid_cohort_id", "");

export async function evaluateCohort(env, cohortOrId, opts = {}, auth = null) {
  if (!(await requireV9(env))) return { ok: true, available: false, count: 0, samplePersons: [] };
  const db = env.TELEMETRY_DB, canOps = Boolean(auth?.canOps), o = typeof opts === "string" ? { projectId: opts } : (opts || {});
  const cohort = typeof cohortOrId === "string" ? await resolveCohortById(env, cohortOrId, o.projectId || "") : cohortOrId;
  if (!cohort) return { ok: false, status: 404, error: "cohort_not_found" };
  const scopePid = o.projectId && o.projectId !== "*" ? o.projectId : (cohort.projectId || "*"), limit = Math.min(50, Math.max(1, Number(o.limit) || 20));
  return swrRun(db, `coh:eval:${cohort.id || "adhoc"}:${scopePid}:${limit}:${canOps ? 1 : 0}:${typeof cohortOrId === "string" ? "" : JSON.stringify(cohort.rules)}`, o, async () => {
    const comp = compileCohortSql(cohort.rules, scopePid);
    const qDim = (col, lim) => db.prepare(`${comp.cteSql}SELECT ${col} AS k, COUNT(*) AS c ${comp.fromSql} ${comp.whereSql} GROUP BY ${col} ORDER BY c DESC LIMIT ${lim}`).bind(...comp.params).all();
    const [cntR, devR, geoR, refR, sampleR] = await Promise.all([
      db.prepare(`${comp.cteSql}SELECT COUNT(*) AS cnt, AVG(${comp.isScoped ? "ps.p_active_days" : "p.active_days"}) AS avg_days, AVG(${comp.isScoped ? "ps.p_events" : "p.total_events"}) AS avg_events, SUM(p.is_identified) AS id_cnt ${comp.fromSql} ${comp.whereSql}`).bind(...comp.params).first(),
      qDim("p.device", 6), qDim("p.country", 8), qDim("p.first_referrer", 8),
      db.prepare(`${comp.cteSql}SELECT p.* ${comp.fromSql} ${comp.whereSql} ORDER BY p.last_seen_ts DESC LIMIT ?`).bind(...comp.params, limit).all(),
    ]);
    const count = +cntR?.cnt || 0;
    return {
      ok: true, available: true, cohort: { id: cohort.id || "adhoc", name: cohort.name || "Ad-hoc", projectId: scopePid, rules: cohort.rules },
      count, identifiedCount: +cntR?.id_cnt || 0, identifiedPct: count > 0 ? Number((((+cntR?.id_cnt || 0) / count) * 100).toFixed(1)) : 0,
      avgActiveDays: Number((+cntR?.avg_days || 0).toFixed(2)), avgEvents: Number((+cntR?.avg_events || 0).toFixed(1)),
      devices: (devR?.results || []).map((r) => ({ key: r.k || "desktop", count: +r.c || 0 })),
      countries: (geoR?.results || []).filter((r) => r.k).map((r) => ({ code: r.k, count: +r.c || 0 })),
      referrers: (refR?.results || []).map((r) => ({ host: r.k || "(direct)", count: +r.c || 0 })),
      samplePersons: (sampleR?.results || []).map((r) => redactPersonRow(r, canOps)),
    };
  });
}

export async function compareCohorts(env, { cohortA, cohortB, projectId = "*", win = "d7" }, auth = null, opts = {}) {
  if (!env?.TELEMETRY_DB) return { ok: false, status: 503, error: "telemetry_db_not_bound" };
  return swrRun(env.TELEMETRY_DB, `coh:cmp:${cohortA}:${cohortB}:${projectId}:${win}:${auth?.canOps ? 1 : 0}`, opts, async () => {
    const [a, b] = await Promise.all([evaluateCohort(env, cohortA, { projectId, limit: 10 }, auth), evaluateCohort(env, cohortB, { projectId, limit: 10 }, auth)]);
    if (!a.ok) return a; if (!b.ok) return b;
    const sinceTs = Math.floor(Date.now() / 1000) - winDays(win) * 86400;
    const topEv = async (c) => { const comp = compileCohortSql(c.rules, c.projectId); return ((await env.TELEMETRY_DB.prepare(`${comp.cteSql}SELECT e.event, COUNT(*) AS cnt, COUNT(DISTINCT e.person_id) AS uv FROM telemetry_events e WHERE e.ts >= ? ${projectId !== "*" ? "AND e.project_id = ?" : ""} AND e.event NOT IN ('pageview','leave','$identify') AND e.person_id IN (SELECT p.person_id ${comp.fromSql} ${comp.whereSql}) GROUP BY e.event ORDER BY cnt DESC LIMIT 8`).bind(...comp.cteParams, sinceTs, ...(projectId !== "*" ? [projectId] : []), ...comp.whereParams).all())?.results || []).map((r) => ({ name: r.event, count: +r.cnt || 0, uv: +r.uv || 0 })); };
    const [evA, evB] = await Promise.all([topEv(a.cohort), topEv(b.cohort)]);
    return { ok: true, win, projectId, cohortA: { ...a, topEvents: evA }, cohortB: { ...b, topEvents: evB }, diff: { sizeDiff: a.count - b.count, avgActiveDaysDiff: Number((a.avgActiveDays - b.avgActiveDays).toFixed(2)), avgEventsDiff: Number((a.avgEvents - b.avgEvents).toFixed(1)) } };
  });
}

export async function listPersons(env, opts = {}, auth = null) {
  if (!(await requireV9(env))) return { ok: true, available: false, total: 0, persons: [] };
  const db = env.TELEMETRY_DB, canOps = Boolean(auth?.canOps), projectId = String(opts.projectId || "*").trim() || "*", kind = String(opts.kind || "all").trim(), q = String(opts.q || "").trim().toLowerCase().slice(0, 80), cohortId = String(opts.cohortId || "").trim(), limit = Math.min(100, Math.max(1, Number(opts.limit) || 30)), offset = Math.max(0, Number(opts.offset) || 0);
  return swrRun(db, `per:list:${projectId}:${kind}:${q}:${cohortId}:${limit}:${offset}:${canOps ? 1 : 0}`, opts, async () => {
    let cteSql = "", fromSql = "FROM telemetry_persons p", where = [], params = [];
    if (cohortId) { const cf = await resolveCohortFilter(env, cohortId, projectId, "p.person_id"); if (!cf.ok) return cf; cteSql = cf.comp.cteSql; fromSql = cf.comp.fromSql; if (cf.comp.whereSql) where.push(`(${cf.comp.whereSql.slice(6)})`); params.push(...cf.comp.params); }
    else if (projectId !== "*") { cteSql = PROJ_CTE; params.push(projectId); fromSql = "FROM proj_stats ps JOIN telemetry_persons p ON p.person_id = ps.person_id"; }
    if (kind === "identified") where.push("p.is_identified = 1"); else if (kind === "anon") where.push("p.person_id LIKE 'a:%'"); else if (kind === "hash") where.push("p.person_id LIKE 'h:%'");
    if (q) { const pat = `%${q}%`, cols = canOps ? ["p.person_id", "p.external_user_id", "p.traits_json", "p.first_referrer", "p.country"] : ["p.person_id", "p.first_referrer", "p.country"]; where.push(`(${cols.map((c) => `LOWER(${c}) LIKE ?`).join(" OR ")})`); params.push(...cols.map(() => pat)); }
    const ws = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const [cntR, listR] = await Promise.all([db.prepare(`${cteSql}SELECT COUNT(*) AS c ${fromSql} ${ws}`).bind(...params).first(), db.prepare(`${cteSql}SELECT p.* ${fromSql} ${ws} ORDER BY p.last_seen_ts DESC LIMIT ? OFFSET ?`).bind(...params, limit, offset).all()]);
    return { ok: true, available: true, total: +cntR?.c || 0, limit, offset, persons: (listR?.results || []).map((r) => redactPersonRow(r, canOps)) };
  });
}

export async function inspectPersonTimeline(env, personId, opts = {}, auth = null) {
  if (!(await requireV9(env))) return v9Missing;
  const db = env.TELEMETRY_DB, canOps = Boolean(auth?.canOps), pid = String(personId || "").trim().slice(0, 96); if (!pid) return { ok: false, status: 400, error: "invalid_person_id" };
  const limit = Math.min(200, Math.max(1, Number(opts.limit) || 80));
  return swrRun(db, `per:tl:${pid}:${limit}:${canOps ? 1 : 0}`, opts, async () => {
    const personRow = await db.prepare("SELECT * FROM telemetry_persons WHERE person_id = ? LIMIT 1").bind(pid).first(); if (!personRow) return { ok: false, status: 404, error: "person_not_found" };
    const [evR, dR, alR] = await Promise.all([
      db.prepare("SELECT id, project_id, event, path, referrer_host, utm_source, session_id, platform, country, device, duration_ms, props_json, ts FROM telemetry_events WHERE person_id = ? ORDER BY ts DESC LIMIT ?").bind(pid, limit).all(),
      db.prepare("SELECT project_id, day, pageviews, custom_events, sessions, duration_ms_sum FROM telemetry_user_daily WHERE person_id = ? ORDER BY day DESC LIMIT 60").bind(pid).all(),
      db.prepare("SELECT alias_id, linked_ts FROM telemetry_aliases WHERE person_id = ? ORDER BY linked_ts DESC LIMIT 20").bind(pid).all(),
    ]);
    return { ok: true, person: redactPersonRow(personRow, canOps), aliases: (alR?.results || []).map((a) => ({ aliasId: a.alias_id, linkedTs: +a.linked_ts || 0 })), dailyActivity: (dR?.results || []).map((d) => ({ projectId: d.project_id, projectName: SITE_BY_ID[d.project_id]?.name || d.project_id, day: d.day, pageviews: +d.pageviews || 0, customEvents: +d.custom_events || 0, sessions: +d.sessions || 0, durationSec: Math.round((+d.duration_ms_sum || 0) / 1000) })), timeline: (evR?.results || []).map((e) => mapEvRow(e, canOps)) };
  });
}

export async function queryEventsExplorer(env, opts = {}, auth = null) {
  if (!env?.TELEMETRY_DB) return { ok: true, available: false, events: [], propKeys: [], propBreakdown: [], stream: [] };
  const db = env.TELEMETRY_DB, canOps = Boolean(auth?.canOps), projectId = String(opts.projectId || "*").trim() || "*";
  const win = ["today", "d7", "d30", "d90"].includes(opts.win) ? opts.win : "d7", evF = String(opts.event || "").trim().slice(0, 48);
  const propKey = String(opts.prop || opts.propKey || "").trim(), limit = Math.min(100, Math.max(1, Number(opts.limit) || 40));
  if (propKey && !SAFE_KEY_RE.test(propKey)) return { ok: false, status: 400, error: "invalid_prop_key" };
  return swrRun(db, `ev:${projectId}:${win}:${evF}:${propKey}:${opts.cohortId || ""}:${limit}:${canOps ? 1 : 0}`, opts, async () => {
    const hasV9 = await detectV9Schema(db), sinceTs = Math.floor(Date.now() / 1000) - winDays(win) * 86400, idCol = hasV9 ? "e.person_id" : "e.visitor_hash";
    const cf = hasV9 ? await resolveCohortFilter(env, opts.cohortId, projectId, "e.person_id") : { ok: true, cteSql: "", cteParams: [], clause: "", whereParams: [] };
    if (!cf.ok) return cf;
    const bw = `e.ts >= ?${projectId !== "*" ? " AND e.project_id = ?" : ""}${cf.clause}`, bp = [sinceTs, ...(projectId !== "*" ? [projectId] : []), ...cf.whereParams];
    const sw = evF ? `${bw} AND e.event = ?` : bw, sp = evF ? [...bp, evF] : bp;
    const cols = `e.id, e.project_id, e.event, e.path, e.referrer_host, e.utm_source, ${idCol} AS person_id, e.session_id, e.platform, e.country, e.device, e.duration_ms, e.props_json, e.ts, ${hasV9 ? "p.external_user_id" : "'' AS external_user_id"}`;
    const [evR, stR, pbR] = await Promise.all([
      db.prepare(`${cf.cteSql}SELECT e.event, COUNT(*) AS cnt, COUNT(DISTINCT ${idCol}) AS uv, MAX(e.ts) AS last_ts FROM telemetry_events e WHERE ${bw} AND e.event != '$identify' GROUP BY e.event ORDER BY cnt DESC LIMIT 30`).bind(...cf.cteParams, ...bp).all(),
      db.prepare(`${cf.cteSql}SELECT ${cols} FROM telemetry_events e ${hasV9 ? "LEFT JOIN telemetry_persons p ON p.person_id = e.person_id" : ""} WHERE ${sw} ORDER BY e.ts DESC LIMIT ?`).bind(...cf.cteParams, ...sp, limit).all(),
      propKey ? db.prepare(`${cf.cteSql}SELECT COALESCE(CAST(json_extract(e.props_json, '$.${propKey}') AS TEXT), '(empty)') AS val, COUNT(*) AS cnt, COUNT(DISTINCT ${idCol}) AS uv FROM telemetry_events e WHERE ${sw} AND e.props_json != '' GROUP BY val ORDER BY cnt DESC LIMIT 20`).bind(...cf.cteParams, ...sp).all() : Promise.resolve(null),
    ]);
    const keySet = new Set();
    const stream = (stR?.results || []).map((r) => { const row = mapEvRow(r, canOps); for (const k of Object.keys(row.props)) if (SAFE_KEY_RE.test(k)) keySet.add(k); return row; });
    return { ok: true, available: true, version: CFG.version, projectId, win, event: evF, propKey, events: (evR?.results || []).map((r) => ({ name: r.event, count: +r.cnt || 0, uv: +r.uv || 0, lastTs: +r.last_ts || 0 })), propKeys: [...keySet].sort(), propBreakdown: (pbR?.results || []).map((r) => ({ value: String(r.val ?? "(empty)"), count: +r.cnt || 0, uv: +r.uv || 0 })), stream };
  });
}

// Fast integer epoch-day retention & lifecycle engine
const dayEpCache = new Map();
const isoToEp = (iso) => { let v = dayEpCache.get(iso); if (v === undefined) { v = Math.floor(Date.parse(iso + "T00:00:00Z") / 86400000); if (dayEpCache.size > 512) dayEpCache.clear(); dayEpCache.set(iso, v); } return v; };
const epToIso = (ep) => new Date(ep * 86400000).toISOString().slice(0, 10);

export async function queryRetentionAndLifecycle(env, optsOrPid = {}, unitArg = "", cohortArg = "", extraOpts = {}) {
  const opts = typeof optsOrPid === "string" ? { projectId: optsOrPid, unit: unitArg, cohortId: cohortArg, ...extraOpts } : (optsOrPid || {});
  if (!env?.TELEMETRY_DB || !(await detectV9Schema(env.TELEMETRY_DB))) return { ok: true, available: false, reason: "v9_migration_required", matrix: [], lifecycle: [], stickiness: {} };
  const db = env.TELEMETRY_DB, projectId = String(opts.projectId || "*").trim() || "*", unit = opts.unit === "week" ? "week" : "day", cohortId = String(opts.cohortId || "").trim();
  return swrRun(db, `ret:${projectId}:${unit}:${cohortId}`, opts, async () => {
    const todayEp = Math.floor(Date.now() / 86400000), sinceDay = epToIso(todayEp - (unit === "week" ? 63 : 35));
    const cf = await resolveCohortFilter(env, cohortId, projectId, "d.person_id"); if (!cf.ok) return cf;
    const pC = projectId !== "*" ? "d.project_id = ?" : "1=1", pP = projectId !== "*" ? [projectId] : [], fastPersons = projectId === "*" && !cohortId;
    const [actR, firstR] = await Promise.all([
      db.prepare(`${cf.cteSql}SELECT ${projectId === "*" ? "DISTINCT " : ""}d.day, d.person_id FROM telemetry_user_daily d WHERE ${pC} AND d.day >= ?${cf.clause}`).bind(...cf.cteParams, ...pP, sinceDay, ...cf.whereParams).all(),
      fastPersons
        ? db.prepare("SELECT person_id, CAST(first_seen_ts / 86400 AS INTEGER) AS first_ep FROM telemetry_persons").bind().all()
        : db.prepare(`${cf.cteSql}SELECT d.person_id, MIN(d.day) AS first_day FROM telemetry_user_daily d WHERE ${pC}${cf.clause} GROUP BY d.person_id`).bind(...cf.cteParams, ...pP, ...cf.whereParams).all(),
    ]);
    const firstEp = new Map(), byEp = new Map(), epsByP = new Map();
    if (fastPersons) for (const r of (firstR?.results || [])) firstEp.set(r.person_id, +r.first_ep);
    else for (const r of (firstR?.results || [])) firstEp.set(r.person_id, isoToEp(r.first_day));
    for (const r of (actR?.results || [])) {
      const ep = isoToEp(r.day);
      let s = byEp.get(ep); if (!s) { s = new Set(); byEp.set(ep, s); } s.add(r.person_id);
      if (unit === "week") { let a = epsByP.get(r.person_id); if (!a) { a = []; epsByP.set(r.person_id, a); } a.push(ep); }
    }
    const wauSet = new Set(), mauSet = new Set();
    for (const [ep, set] of byEp) { if (ep >= todayEp - 29) for (const p of set) mauSet.add(p); if (ep >= todayEp - 6) for (const p of set) wauSet.add(p); }
    const dau = byEp.get(todayEp)?.size || 0, wau = wauSet.size, mau = mauSet.size;
    const offsets = unit === "week" ? [0, 1, 2, 3, 4, 5, 6, 7] : [0, 1, 2, 3, 7, 14, 30], cohortsMap = new Map();
    for (const [pid, fEp] of firstEp) {
      if (fEp < todayEp - (unit === "week" ? 56 : 14)) continue;
      const ck = unit === "week" ? fEp - ((fEp + 3) % 7) : fEp;
      let a = cohortsMap.get(ck); if (!a) { a = []; cohortsMap.set(ck, a); } a.push(pid);
    }
    const matrix = [...cohortsMap.entries()].sort((a, b) => b[0] - a[0]).slice(0, unit === "week" ? 8 : 15).map(([baseEp, mem]) => {
      const size = mem.length, retained = [], pct = [];
      for (const off of offsets) {
        const tEp = unit === "week" ? baseEp + off * 7 : baseEp + off;
        if (tEp > todayEp) { retained.push(null); pct.push(null); continue; }
        let hit = 0;
        if (unit === "day") { const ds = byEp.get(tEp); if (ds) for (let k = 0; k < size; k++) if (ds.has(mem[k])) hit++; }
        else { for (let k = 0; k < size; k++) { const arr = epsByP.get(mem[k]); if (arr?.some((x) => x >= tEp && x <= tEp + 6)) hit++; } }
        retained.push(hit); pct.push(size > 0 ? Number(((hit / size) * 100).toFixed(1)) : 0);
      }
      return { cohort: epToIso(baseEp), size, retained, pct };
    });
    // O(U) sliding-window 7-day lifecycle (exact equivalent of prev7 union, ~10x fewer Set ops)
    const lifecycle = [], prev7Cnt = new Map();
    for (let ep = todayEp - 20; ep <= todayEp - 14; ep++) { const ps = byEp.get(ep); if (ps) for (const p of ps) prev7Cnt.set(p, (prev7Cnt.get(p) || 0) + 1); }
    for (let i = 13; i >= 0; i--) {
      const ep = todayEp - i, cur = byEp.get(ep);
      let newUsers = 0, retained = 0, resurrected = 0;
      if (cur) for (const p of cur) { if (firstEp.get(p) === ep) newUsers++; else if (prev7Cnt.has(p)) retained++; else resurrected++; }
      lifecycle.push({ day: epToIso(ep), newUsers, retained, resurrected, dormant: Math.max(0, prev7Cnt.size - retained) });
      const drop = byEp.get(ep - 7); if (drop) for (const p of drop) { const c = prev7Cnt.get(p); if (c <= 1) prev7Cnt.delete(p); else prev7Cnt.set(p, c - 1); }
      if (cur) for (const p of cur) prev7Cnt.set(p, (prev7Cnt.get(p) || 0) + 1);
    }
    return { ok: true, available: true, version: CFG.version, projectId, unit, offsets, stickiness: { dau, wau, mau, dauMauPct: mau > 0 ? Number(((dau / mau) * 100).toFixed(1)) : 0, wauMauPct: mau > 0 ? Number(((wau / mau) * 100).toFixed(1)) : 0 }, matrix, lifecycle };
  });
}

export async function runFunnelAnalysis(env, spec = {}, auth = null, opts = {}) {
  if (!env?.TELEMETRY_DB) return { ok: false, status: 503, error: "telemetry_db_not_bound" };
  const db = env.TELEMETRY_DB, projectId = String(spec.projectId || spec.project_id || "").trim();
  if (!projectId || !SITE_BY_ID[projectId]) return { ok: false, status: 400, error: "invalid_project_id" };
  const rawSteps = Array.isArray(spec.steps) ? spec.steps.slice(0, 8) : [];
  if (rawSteps.length < 2) return { ok: false, status: 400, error: "funnel_requires_at_least_2_steps" };
  const steps = rawSteps.map((s, idx) => ({ label: String(s?.label || s?.event || `Step ${idx + 1}`).trim().slice(0, 60), event: String(s?.event || "pageview").trim().slice(0, 48), pathPrefix: String(s?.pathPrefix || s?.path_prefix || "").trim().slice(0, 120) }));
  const win = ["today", "d7", "d30", "d90"].includes(spec.win) ? spec.win : "d7", windowSec = Math.max(60, Math.min(90 * 86400, Number(spec.windowSec ?? spec.window_sec ?? 604800) || 604800));
  const breakdown = ["device", "platform", "country", "utm_source", "referrer_host"].includes(spec.breakdown) ? spec.breakdown : "";
  return swrRun(db, `fun:${projectId}:${win}:${windowSec}:${breakdown}:${spec.cohortId || ""}:${steps.map((s) => `${s.event}@${s.pathPrefix}`).join("|")}`, opts, async () => {
    const hasV9 = await detectV9Schema(db), sinceTs = Math.floor(Date.now() / 1000) - winDays(win) * 86400, idCol = hasV9 ? "e.person_id" : "e.visitor_hash";
    const evNames = [...new Set(steps.map((s) => s.event))];
    const cf = hasV9 ? await resolveCohortFilter(env, spec.cohortId, projectId, "e.person_id") : { ok: true, cteSql: "", cteParams: [], clause: "", whereParams: [] };
    if (!cf.ok) return cf;
    const rows = (await db.prepare(`${cf.cteSql}SELECT ${idCol} AS pid, e.event, e.path, e.ts${breakdown ? `, e.${breakdown} AS bd` : ", '' AS bd"} FROM telemetry_events e WHERE e.project_id = ? AND e.ts >= ? AND e.event IN (${evNames.map(() => "?").join(",")})${cf.clause} ORDER BY ${idCol} ASC, e.ts ASC, e.id ASC LIMIT 100000`).bind(...cf.cteParams, projectId, sinceTs, ...evNames, ...cf.whereParams).all())?.results || [];
    const nSteps = steps.length, stepCounts = new Int32Array(nSteps), stepDurs = Array.from({ length: nSteps }, () => []), bdMap = new Map();
    const matchers = steps.map((st) => st.pathPrefix === "/" ? (e) => e.event === st.event && e.path === "/" : (st.pathPrefix ? (e) => e.event === st.event && String(e.path || "").startsWith(st.pathPrefix) : (e) => e.event === st.event));
    for (let i = 0; i < rows.length; ) {
      const pid = rows[i].pid; let j = i; while (j < rows.length && rows[j].pid === pid) j++;
      let matched = -1, tStart = 0, prevTs = 0, seg = "";
      for (let k = i; k < j; k++) {
        const r = rows[k];
        if (matched === -1) { if (matchers[0](r)) { matched = 0; tStart = +r.ts; prevTs = +r.ts; seg = String(r.bd || "(none)"); } }
        else if (matched + 1 < nSteps) { const nx = matched + 1; if ((+r.ts - tStart) <= windowSec && matchers[nx](r)) { matched = nx; stepDurs[nx].push(Math.max(0, +r.ts - prevTs)); prevTs = +r.ts; if (matched === nSteps - 1) break; } }
      }
      if (matched >= 0) {
        let bdArr = null; if (breakdown) { bdArr = bdMap.get(seg); if (!bdArr) { bdArr = new Array(nSteps).fill(0); bdMap.set(seg, bdArr); } }
        for (let s = 0; s <= matched; s++) { stepCounts[s]++; if (bdArr) bdArr[s]++; }
      }
      i = j;
    }
    const med = (a) => { if (!a.length) return 0; a.sort((x, y) => x - y); const m = a.length >> 1; return a.length & 1 ? a[m] : Math.round((a[m - 1] + a[m]) / 2); };
    const firstCnt = stepCounts[0] || 0;
    return {
      ok: true, projectId, win, windowSec, breakdownDim: breakdown, sampled: rows.length >= 100000,
      overallConvPct: firstCnt > 0 ? Number(((stepCounts[nSteps - 1] / firstCnt) * 100).toFixed(1)) : 0,
      steps: steps.map((st, idx) => { const u = stepCounts[idx], pu = idx === 0 ? u : stepCounts[idx - 1]; return { index: idx, ...st, users: u, stepConvPct: pu > 0 ? Number(((u / pu) * 100).toFixed(1)) : 0, overallConvPct: firstCnt > 0 ? Number(((u / firstCnt) * 100).toFixed(1)) : 0, dropoff: idx === 0 ? 0 : Math.max(0, pu - u), medianSec: idx === 0 ? 0 : med(stepDurs[idx]) }; }),
      breakdown: breakdown ? [...bdMap.entries()].sort((a, b) => b[1][0] - a[1][0]).slice(0, 10).map(([segment, arr]) => ({ segment, steps: arr, overallConvPct: arr[0] > 0 ? Number(((arr[arr.length - 1] / arr[0]) * 100).toFixed(1)) : 0 })) : [],
    };
  });
}

export async function listFunnels(env, projectId = "", opts = {}) {
  if (!(await requireV9(env))) return { ok: true, available: false, funnels: [] };
  const pid = String(projectId || ""), sc = pid && pid !== "*";
  return swrRun(env.TELEMETRY_DB, `fun:list:${pid}`, opts, async () => ({ ok: true, available: true, funnels: ((await (sc ? env.TELEMETRY_DB.prepare("SELECT * FROM telemetry_funnels WHERE project_id = ? ORDER BY updated_at DESC").bind(pid) : env.TELEMETRY_DB.prepare("SELECT * FROM telemetry_funnels ORDER BY updated_at DESC").bind()).all())?.results || []).map((r) => ({ id: r.id, name: r.name, projectId: r.project_id, windowSec: +r.window_sec || 604800, steps: jParse(r.steps_json, []), updatedAt: +r.updated_at || 0 })) }));
}
export async function saveFunnel(env, body) {
  if (!(await requireV9(env))) return v9Missing;
  const id = String(body?.id || "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "-").slice(0, 48), name = String(body?.name || "").trim().slice(0, 80), projectId = String(body?.projectId || body?.project_id || "").trim(), steps = Array.isArray(body?.steps) ? body.steps.slice(0, 8) : [], windowSec = Math.max(60, Math.min(90 * 86400, Number(body?.windowSec ?? body?.window_sec ?? 604800) || 604800));
  if (!SAFE_ID_RE.test(id) || !name || !SITE_BY_ID[projectId] || steps.length < 2) return { ok: false, status: 400, error: "invalid_funnel_payload" };
  const nowSec = Math.floor(Date.now() / 1000);
  await env.TELEMETRY_DB.prepare("INSERT INTO telemetry_funnels (id, name, project_id, steps_json, window_sec, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, project_id=excluded.project_id, steps_json=excluded.steps_json, window_sec=excluded.window_sec, updated_at=excluded.updated_at").bind(id, name, projectId, JSON.stringify(steps), windowSec, nowSec, nowSec).run();
  getTelemetryDbState(env.TELEMETRY_DB).swr.invalidate("fun:"); return { ok: true, id, name, projectId, steps, windowSec };
}
export const deleteFunnel = (env, id) => delEntity(env, "telemetry_funnels", id, "invalid_funnel_id", "fun:");

export async function queryUserPaths(env, opts = {}) {
  if (!env?.TELEMETRY_DB) return { ok: true, available: false, edges: [], nodes: [] };
  const db = env.TELEMETRY_DB, projectId = String(opts.projectId || "").trim(); if (!projectId || !SITE_BY_ID[projectId]) return { ok: false, status: 400, error: "invalid_project_id" };
  const win = ["today", "d7", "d30"].includes(opts.win) ? opts.win : "d7", direction = opts.direction === "backward" ? "backward" : "forward", anchor = String(opts.anchor || "/").trim().slice(0, 120), maxSteps = Math.max(2, Math.min(5, Number(opts.maxSteps) || 4));
  return swrRun(db, `path:${projectId}:${win}:${direction}:${anchor}:${maxSteps}`, opts, async () => {
    const idCol = (await detectV9Schema(db)) ? "person_id" : "visitor_hash", sinceTs = Math.floor(Date.now() / 1000) - winDays(win) * 86400;
    const rows = (await db.prepare(`SELECT session_id, ${idCol} AS pid, event, path, ts FROM telemetry_events WHERE project_id = ? AND ts >= ? AND event NOT IN ('leave', '$identify') ORDER BY session_id ASC, ts ASC, id ASC LIMIT 60000`).bind(projectId, sinceTs).all())?.results || [];
    const edgeU = new Map(), stepT = new Map(), addS = (m, k, v) => { let s = m.get(k); if (!s) { s = new Set(); m.set(k, s); } s.add(v); };
    for (let i = 0; i < rows.length; ) {
      const sid = rows[i].session_id, pid = rows[i].pid, seq = [];
      while (i < rows.length && rows[i].session_id === sid) { const n = rows[i].event === "pageview" ? rows[i].path : `[ev] ${rows[i].event}`; if (!seq.length || seq[seq.length - 1] !== n) seq.push(n); i++; }
      const idx = direction === "forward" ? seq.indexOf(anchor) : seq.lastIndexOf(anchor); if (idx < 0) continue;
      const sl = direction === "forward" ? seq.slice(idx, idx + maxSteps) : seq.slice(Math.max(0, idx - maxSteps + 1), idx + 1);
      for (let s = 0; s < sl.length - 1; s++) { addS(edgeU, `${s + 1}\0${sl[s]}\0${sl[s + 1]}`, pid); addS(stepT, s + 1, pid); }
    }
    return { ok: true, available: true, projectId, win, direction, anchor, maxSteps, edges: [...edgeU.entries()].map(([k, set]) => { const [st, from, to] = k.split("\0"); return { step: +st, from, to, users: set.size, pct: Number(((set.size / (stepT.get(+st)?.size || 1)) * 100).toFixed(1)) }; }).sort((a, b) => a.step - b.step || b.users - a.users).slice(0, 30) };
  });
}

export async function detectAnomalies(env, opts = {}) {
  if (!env?.TELEMETRY_DB) return { ok: true, available: false, anomalies: [] };
  const db = env.TELEMETRY_DB, projectId = String(opts.projectId || "*").trim() || "*", win = ["today", "d7", "d30"].includes(opts.win) ? opts.win : "d7";
  return swrRun(db, `anom:${projectId}:${win}`, opts, async () => {
    const hasV9 = await detectV9Schema(db), days = winDays(win), pF = projectId !== "*" ? "AND project_id = ?" : "", pA = projectId !== "*" ? [projectId] : [];
    let sumRows, projRows;
    if (hasV9 && win !== "today") {
      // Fast 2-query pre-aggregated telemetry_user_daily path (avoids 4 raw scans of telemetry_events)
      const todayEp = Math.floor(Date.now() / 86400000), curDay = epToIso(todayEp - (days - 1)), prevDay = epToIso(todayEp - (days * 2 - 1));
      const [sR, pR] = await Promise.all([
        db.prepare(`SELECT CASE WHEN day >= ? THEN 1 ELSE 0 END AS is_cur, COUNT(DISTINCT person_id) AS uv, SUM(sessions) AS sessions, SUM(pageviews) AS pageviews, SUM(custom_events) AS custom_events, CASE WHEN SUM(sessions)>0 THEN SUM(duration_ms_sum)/SUM(sessions) ELSE 0 END AS avg_dur_ms FROM telemetry_user_daily WHERE day >= ? ${pF} GROUP BY is_cur`).bind(curDay, prevDay, ...pA).all(),
        db.prepare(`SELECT CASE WHEN day >= ? THEN 1 ELSE 0 END AS is_cur, project_id, COUNT(DISTINCT person_id) AS uv FROM telemetry_user_daily WHERE day >= ? ${pF} GROUP BY is_cur, project_id`).bind(curDay, prevDay, ...pA).all(),
      ]);
      sumRows = sR?.results || []; projRows = pR?.results || [];
    } else {
      const idCol = hasV9 ? "person_id" : "visitor_hash", span = days * 86400, nowSec = Math.floor(Date.now() / 1000), curS = nowSec - span, prevS = curS - span;
      const [sR, pR] = await Promise.all([
        db.prepare(`SELECT CASE WHEN ts >= ? THEN 1 ELSE 0 END AS is_cur, COUNT(DISTINCT ${idCol}) AS uv, COUNT(DISTINCT session_id) AS sessions, SUM(CASE WHEN event='pageview' THEN 1 ELSE 0 END) AS pageviews, SUM(CASE WHEN event NOT IN ('pageview','leave','$identify') THEN 1 ELSE 0 END) AS custom_events, AVG(CASE WHEN event='leave' AND duration_ms>0 THEN duration_ms END) AS avg_dur_ms FROM telemetry_events WHERE ts >= ? AND ts < ? ${pF} GROUP BY is_cur`).bind(curS, prevS, nowSec, ...pA).all(),
        db.prepare(`SELECT CASE WHEN ts >= ? THEN 1 ELSE 0 END AS is_cur, project_id, COUNT(DISTINCT ${idCol}) AS uv FROM telemetry_events WHERE ts >= ? AND ts < ? ${pF} GROUP BY is_cur, project_id`).bind(curS, prevS, nowSec, ...pA).all(),
      ]);
      sumRows = sR?.results || []; projRows = pR?.results || [];
    }
    const toO = (r) => ({ uv: +r?.uv || 0, sessions: +r?.sessions || 0, pageviews: +r?.pageviews || 0, customEvents: +r?.custom_events || 0, avgDurationSec: r?.avg_dur_ms ? Math.round(+r.avg_dur_ms / 1000) : 0 });
    const current = toO(sumRows.find((r) => +r.is_cur === 1)), previous = toO(sumRows.find((r) => +r.is_cur === 0));
    const pct = (c, p) => p > 0 ? Number((((c - p) / p) * 100).toFixed(1)) : (c > 0 ? 100 : 0), anomalies = [];
    const pushA = (scope, metric, label, c, p, extra = {}) => { const d = pct(c, p); if (Math.max(c, p) >= 10 && Math.abs(d) >= 25) anomalies.push({ scope, metric, label, current: c, previous: p, deltaPct: d, severity: Math.abs(d) >= 50 ? "high" : "medium", direction: d > 0 ? "spike" : "drop", ...extra }); };
    [["uv", "独立用户 UV"], ["pageviews", "页面浏览 PV"], ["customEvents", "转化事件"], ["avgDurationSec", "平均停留"]].forEach(([m, l]) => pushA(projectId, m, l, current[m], previous[m]));
    const cM = new Map(), pM = new Map();
    for (const r of projRows) (+r.is_cur === 1 ? cM : pM).set(r.project_id, +r.uv || 0);
    for (const pid of new Set([...cM.keys(), ...pM.keys()])) { const nm = SITE_BY_ID[pid]?.name || pid; pushA(pid, "project_uv", `${nm} UV`, cM.get(pid) || 0, pM.get(pid) || 0, { projectName: nm }); }
    anomalies.sort((a, b) => Math.abs(b.deltaPct) - Math.abs(a.deltaPct));
    return { ok: true, available: true, projectId, win, current, previous, deltas: { uvPct: pct(current.uv, previous.uv), pageviewsPct: pct(current.pageviews, previous.pageviews), customEventsPct: pct(current.customEvents, previous.customEvents), avgDurationPct: pct(current.avgDurationSec, previous.avgDurationSec) }, anomalies: anomalies.slice(0, 15) };
  });
}

export async function executeSafeAnalyticsSql(env, rawSql, auth = null, opts = {}) {
  if (!auth?.canOps) return { ok: false, status: 403, error: "ops_permission_required" };
  if (!env?.TELEMETRY_DB) return { ok: false, status: 503, error: "telemetry_db_not_bound" };
  const stripped = String(rawSql || "").replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "").trim();
  if (!stripped || stripped.length > 2000) return { ok: false, status: 400, error: "invalid_sql_length" };
  if (stripped.includes(";")) return { ok: false, status: 400, error: "multi_statement_not_allowed" };
  if (!/^(SELECT|WITH)\b/i.test(stripped) || FORBIDDEN_SQL_RE.test(stripped)) return { ok: false, status: 400, error: "read_only_select_required" };
  const ctes = new Set([...stripped.matchAll(/\b([a-zA-Z_][a-zA-Z0-9_]*)\s+AS\s*\(/gi)].map((m) => m[1].toLowerCase()));
  const refs = [...stripped.matchAll(/\b(?:FROM|JOIN)\s+([a-zA-Z_][a-zA-Z0-9_]*)/gi)].map((m) => m[1].toLowerCase());
  if (!refs.length) return { ok: false, status: 400, error: "missing_table_reference" };
  for (const t of refs) if (!ALLOWED_SQL_TABLES.has(t) && !ctes.has(t)) return { ok: false, status: 400, error: `table_not_allowed:${t}` };
  const safeSql = /\bLIMIT\s+\d+/i.test(stripped) ? `SELECT * FROM (${stripped}) LIMIT 200` : `${stripped} LIMIT 200`;
  return swrRun(env.TELEMETRY_DB, `sql:${safeSql}`, opts, async () => { try { const t0 = performance.now(), rows = ((await env.TELEMETRY_DB.prepare(safeSql).bind().all())?.results || []).slice(0, 200); return { ok: true, rowCount: rows.length, ms: Number((performance.now() - t0).toFixed(2)), rows }; } catch (e) { return { ok: false, status: 400, error: String(e?.message || e).slice(0, 160) }; } }, 10_000, 60_000);
}
