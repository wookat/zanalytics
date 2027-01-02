// zanalytics v9.0 — Audience Cohorts, Declarative Rule Compiler, Person Profiles & PII Redaction
import { SITE_BY_ID } from "./generated.js";
import { detectV9Schema, getTelemetryDbState } from "./telemetry.js";

const PII_TRAIT_KEYS = new Set(["email", "mail", "phone", "mobile", "tel", "name", "fullname", "real_name", "address", "ip", "id_card"]);
const SAFE_KEY_RE = /^[a-zA-Z0-9_]{1,40}$/;
const SAFE_ID_RE = /^[a-zA-Z0-9_-]{2,48}$/;
const VALID_CMPS = new Set(["==", "!=", ">", ">=", "<", "<=", "contains"]);

export const BUILTIN_COHORTS = [
  {
    id: "identified-users", name: "已登录实名用户", description: "已通过 identify 绑定业务账号 ID 的用户人群",
    projectId: "*", builtin: true,
    rules: { op: "AND", conditions: [{ field: "is_identified", cmp: "==", value: 1 }] },
  },
  {
    id: "returning-power", name: "高活跃回访人群", description: "累计活跃天数 ≥ 2 天的核心回访人群",
    projectId: "*", builtin: true,
    rules: { op: "AND", conditions: [{ field: "active_days", cmp: ">=", value: 2 }] },
  },
  {
    id: "cross-product", name: "跨产品深度用户", description: "访问过 ≥ 2 个站点的跨产品生态人群",
    projectId: "*", builtin: true,
    rules: { op: "AND", conditions: [{ field: "projects_count", cmp: ">=", value: 2 }] },
  },
  {
    id: "mobile-visitors", name: "移动端人群", description: "主力终端为手机或平板的访客群体",
    projectId: "*", builtin: true,
    rules: { op: "OR", conditions: [{ field: "device", cmp: "==", value: "mobile" }, { field: "device", cmp: "==", value: "tablet" }] },
  },
];

export function maskExternalId(raw, canOps = false) {
  const s = String(raw || "");
  if (!s || canOps) return s;
  return `u:****${s.slice(-4)}`;
}

export function redactTraits(raw, canOps = false) {
  let obj = raw;
  if (typeof raw === "string") { try { obj = JSON.parse(raw || "{}"); } catch { obj = {}; } }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
  if (canOps) return obj;
  const clean = {};
  for (const [k, v] of Object.entries(obj)) {
    if (!PII_TRAIT_KEYS.has(k.toLowerCase())) clean[k] = v;
  }
  return clean;
}

export function redactPersonRow(r, canOps = false) {
  if (!r) return null;
  let projects = [];
  try { const p = JSON.parse(r.projects_json || "[]"); if (Array.isArray(p)) projects = p; } catch {}
  return {
    personId: String(r.person_id || ""),
    externalUserId: maskExternalId(r.external_user_id, canOps),
    isIdentified: Number(r.is_identified) === 1,
    kind: String(r.person_id || "").startsWith("u:") ? "identified" : (String(r.person_id || "").startsWith("a:") ? "anon" : "hash"),
    firstSeenTs: +r.first_seen_ts || 0,
    lastSeenTs: +r.last_seen_ts || 0,
    firstProject: String(r.first_project || ""),
    lastProject: String(r.last_project || ""),
    firstReferrer: String(r.first_referrer || ""),
    firstUtmSource: String(r.first_utm_source || ""),
    firstUtmMedium: String(r.first_utm_medium || ""),
    firstUtmCampaign: String(r.first_utm_campaign || ""),
    country: String(r.country || ""),
    device: String(r.device || "desktop"),
    platform: String(r.platform || "web"),
    projects,
    traits: redactTraits(r.traits_json, canOps),
    totalEvents: +r.total_events || 0,
    totalPageviews: +r.total_pageviews || 0,
    totalSessions: +r.total_sessions || 0,
    activeDays: +r.active_days || 1,
  };
}

// Compile safe declarative Cohort JSON AST into parameterized SQL WHERE over telemetry_persons (with optional per-project telemetry_user_daily CTE)
export function compileCohortSql(rules, projectId = "*") {
  const pid = String(projectId || "*").trim() || "*";
  const isScoped = pid !== "*";
  const op = String(rules?.op || "AND").toUpperCase() === "OR" ? "OR" : "AND";
  const conds = Array.isArray(rules?.conditions) ? rules.conditions.slice(0, 12) : [];
  const cteParams = [];
  const whereParams = [];
  const clauses = [];
  const nowSec = Math.floor(Date.now() / 1000);

  let cteSql = "";
  let fromSql = "FROM telemetry_persons p";
  if (isScoped) {
    cteSql = `WITH proj_stats AS (
      SELECT person_id,
        COUNT(*) AS p_active_days,
        SUM(pageviews) AS p_pageviews,
        SUM(pageviews + custom_events) AS p_events,
        SUM(sessions) AS p_sessions,
        MAX(last_ts) AS p_last_seen_ts
      FROM telemetry_user_daily WHERE project_id = ? GROUP BY person_id
    ) `;
    cteParams.push(pid);
    fromSql = "FROM proj_stats ps JOIN telemetry_persons p ON p.person_id = ps.person_id";
  }

  const numMap = {
    is_identified: "p.is_identified",
    active_days: isScoped ? "ps.p_active_days" : "p.active_days",
    total_events: isScoped ? "ps.p_events" : "p.total_events",
    total_pageviews: isScoped ? "ps.p_pageviews" : "p.total_pageviews",
    total_sessions: isScoped ? "ps.p_sessions" : "p.total_sessions",
    projects_count: "COALESCE(json_array_length(p.projects_json), 0)",
    days_since_last_seen: isScoped ? `((${nowSec} - ps.p_last_seen_ts) / 86400.0)` : `((${nowSec} - p.last_seen_ts) / 86400.0)`,
  };
  const strMap = {
    country: "p.country", device: "p.device", platform: "p.platform",
    first_referrer: "p.first_referrer", first_utm_source: "p.first_utm_source",
    first_project: "p.first_project", last_project: "p.last_project",
  };

  for (const c of conds) {
    if (!c || typeof c !== "object") continue;
    const field = String(c.field || "").trim();
    const cmp = String(c.cmp || "==").trim();
    if (field === "did_event" || field === "not_did_event") {
      const evName = String(c.event || "").trim().slice(0, 48);
      if (!evName) continue;
      const winDays = Math.min(90, Math.max(1, Number(c.window_days ?? c.windowDays ?? 30) || 30));
      const minCount = Math.max(1, Math.min(1000, Number(c.min_count ?? c.minCount ?? 1) || 1));
      const sinceTs = nowSec - winDays * 86400;
      const neg = field === "not_did_event" ? "NOT " : "";
      if (isScoped) {
        clauses.push(`${neg}EXISTS (SELECT 1 FROM telemetry_events e WHERE e.person_id = p.person_id AND e.project_id = ? AND e.event = ? AND e.ts >= ? GROUP BY e.person_id HAVING COUNT(*) >= ?)`);
        whereParams.push(pid, evName, sinceTs, minCount);
      } else {
        clauses.push(`${neg}EXISTS (SELECT 1 FROM telemetry_events e WHERE e.person_id = p.person_id AND e.event = ? AND e.ts >= ? GROUP BY e.person_id HAVING COUNT(*) >= ?)`);
        whereParams.push(evName, sinceTs, minCount);
      }
      continue;
    }
    if (!VALID_CMPS.has(cmp)) continue;
    const sqlOp = cmp === "==" ? "=" : cmp;

    if (numMap[field]) {
      const num = Number(c.value);
      if (!Number.isFinite(num) || cmp === "contains") continue;
      clauses.push(`${numMap[field]} ${sqlOp} ?`);
      whereParams.push(num);
    } else if (strMap[field]) {
      const val = String(c.value ?? "").trim().slice(0, 120);
      if (cmp === "contains") { clauses.push(`LOWER(${strMap[field]}) LIKE ?`); whereParams.push(`%${val.toLowerCase()}%`); }
      else { clauses.push(`LOWER(${strMap[field]}) ${sqlOp} ?`); whereParams.push(val.toLowerCase()); }
    } else if (field.startsWith("trait.")) {
      const tk = field.slice(6);
      if (!SAFE_KEY_RE.test(tk)) continue;
      const expr = `json_extract(p.traits_json, '$.${tk}')`;
      if (cmp === "contains") { clauses.push(`LOWER(CAST(${expr} AS TEXT)) LIKE ?`); whereParams.push(`%${String(c.value ?? "").toLowerCase().slice(0, 120)}%`); }
      else if (typeof c.value === "number" && Number.isFinite(c.value)) { clauses.push(`CAST(${expr} AS REAL) ${sqlOp} ?`); whereParams.push(c.value); }
      else { clauses.push(`LOWER(CAST(${expr} AS TEXT)) ${sqlOp} ?`); whereParams.push(String(c.value ?? "").toLowerCase().slice(0, 120)); }
    }
  }

  const whereSql = clauses.length ? `WHERE ${clauses.join(` ${op} `)}` : "";
  return { cteSql, cteParams, fromSql, whereSql, whereParams, params: [...cteParams, ...whereParams], isScoped };
}

export async function listCohorts(env, projectId = "*") {
  if (!env?.TELEMETRY_DB) return { ok: true, available: false, cohorts: [] };
  const db = env.TELEMETRY_DB;
  if (!(await detectV9Schema(db))) return { ok: true, available: false, reason: "v9_migration_required", cohorts: [] };
  const rows = (await db.prepare("SELECT * FROM telemetry_cohorts ORDER BY updated_at DESC").bind().all())?.results || [];
  const saved = rows.map((r) => ({
    id: r.id, name: r.name, description: r.description || "", projectId: r.project_id || "*", builtin: false,
    rules: (() => { try { return JSON.parse(r.rules_json); } catch { return { op: "AND", conditions: [] }; } })(),
    createdAt: +r.created_at || 0, updatedAt: +r.updated_at || 0,
  }));
  const all = [...saved, ...BUILTIN_COHORTS.filter((b) => !saved.some((s) => s.id === b.id))];
  const filtered = projectId && projectId !== "*" ? all.filter((c) => c.projectId === "*" || c.projectId === projectId) : all;
  return { ok: true, available: true, cohorts: filtered };
}

export async function resolveCohortById(env, cohortId, overrideProjectId = "") {
  const id = String(cohortId || "").trim();
  if (!id) return null;
  const { cohorts } = await listCohorts(env, "*");
  const hit = cohorts.find((c) => c.id === id);
  if (!hit) return null;
  if (overrideProjectId && overrideProjectId !== "*" && hit.projectId === "*") return { ...hit, projectId: overrideProjectId };
  return hit;
}

export async function saveCohort(env, body) {
  if (!env?.TELEMETRY_DB || !(await detectV9Schema(env.TELEMETRY_DB))) return { ok: false, status: 503, error: "v9_migration_required" };
  const id = String(body?.id || "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "-").slice(0, 48);
  const name = String(body?.name || "").trim().slice(0, 80);
  const description = String(body?.description || "").trim().slice(0, 240);
  const projectId = String(body?.projectId || body?.project_id || "*").trim() || "*";
  const rules = body?.rules;
  if (!SAFE_ID_RE.test(id) || !name || !rules || !Array.isArray(rules.conditions) || !rules.conditions.length) {
    return { ok: false, status: 400, error: "invalid_cohort_payload" };
  }
  if (projectId !== "*" && !SITE_BY_ID[projectId]) return { ok: false, status: 400, error: "invalid_project_id" };
  const nowSec = Math.floor(Date.now() / 1000);
  await env.TELEMETRY_DB.prepare(
    `INSERT INTO telemetry_cohorts (id, name, description, project_id, rules_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name=excluded.name, description=excluded.description, project_id=excluded.project_id, rules_json=excluded.rules_json, updated_at=excluded.updated_at`
  ).bind(id, name, description, projectId, JSON.stringify(rules), nowSec, nowSec).run();
  getTelemetryDbState(env.TELEMETRY_DB).swr.invalidate();
  return { ok: true, id, name, projectId, rules };
}

export async function deleteCohort(env, id) {
  if (!env?.TELEMETRY_DB || !(await detectV9Schema(env.TELEMETRY_DB))) return { ok: false, status: 503, error: "v9_migration_required" };
  const cid = String(id || "").trim();
  if (!SAFE_ID_RE.test(cid)) return { ok: false, status: 400, error: "invalid_cohort_id" };
  const res = await env.TELEMETRY_DB.prepare("DELETE FROM telemetry_cohorts WHERE id = ?").bind(cid).run();
  getTelemetryDbState(env.TELEMETRY_DB).swr.invalidate();
  return { ok: true, deleted: (res?.meta?.changes || 0) > 0 };
}

export async function evaluateCohort(env, cohortOrId, opts = {}, auth = null) {
  if (!env?.TELEMETRY_DB || !(await detectV9Schema(env.TELEMETRY_DB))) return { ok: true, available: false, count: 0, samplePersons: [] };
  const db = env.TELEMETRY_DB, canOps = Boolean(auth?.canOps);
  const cohort = typeof cohortOrId === "string"
    ? await resolveCohortById(env, cohortOrId, opts.projectId || "")
    : cohortOrId;
  if (!cohort) return { ok: false, status: 404, error: "cohort_not_found" };
  const scopePid = opts.projectId && opts.projectId !== "*" ? opts.projectId : (cohort.projectId || "*");
  const compiled = compileCohortSql(cohort.rules, scopePid);
  const limit = Math.min(50, Math.max(1, Number(opts.limit) || 20));

  const [cntR, devR, geoR, refR, sampleR] = await Promise.all([
    db.prepare(`${compiled.cteSql}SELECT COUNT(*) AS cnt, AVG(${compiled.isScoped ? "ps.p_active_days" : "p.active_days"}) AS avg_days, AVG(${compiled.isScoped ? "ps.p_events" : "p.total_events"}) AS avg_events, SUM(p.is_identified) AS id_cnt ${compiled.fromSql} ${compiled.whereSql}`).bind(...compiled.params).first(),
    db.prepare(`${compiled.cteSql}SELECT p.device AS k, COUNT(*) AS c ${compiled.fromSql} ${compiled.whereSql} GROUP BY p.device ORDER BY c DESC LIMIT 6`).bind(...compiled.params).all(),
    db.prepare(`${compiled.cteSql}SELECT p.country AS k, COUNT(*) AS c ${compiled.fromSql} ${compiled.whereSql} GROUP BY p.country ORDER BY c DESC LIMIT 8`).bind(...compiled.params).all(),
    db.prepare(`${compiled.cteSql}SELECT p.first_referrer AS k, COUNT(*) AS c ${compiled.fromSql} ${compiled.whereSql} GROUP BY p.first_referrer ORDER BY c DESC LIMIT 8`).bind(...compiled.params).all(),
    db.prepare(`${compiled.cteSql}SELECT p.* ${compiled.fromSql} ${compiled.whereSql} ORDER BY p.last_seen_ts DESC LIMIT ?`).bind(...compiled.params, limit).all(),
  ]);
  const count = +cntR?.cnt || 0;
  return {
    ok: true, available: true,
    cohort: { id: cohort.id || "adhoc", name: cohort.name || "Ad-hoc", projectId: scopePid, rules: cohort.rules },
    count,
    identifiedCount: +cntR?.id_cnt || 0,
    identifiedPct: count > 0 ? Number((((+cntR?.id_cnt || 0) / count) * 100).toFixed(1)) : 0,
    avgActiveDays: Number((+cntR?.avg_days || 0).toFixed(2)),
    avgEvents: Number((+cntR?.avg_events || 0).toFixed(1)),
    devices: (devR?.results || []).map((r) => ({ key: r.k || "desktop", count: +r.c || 0 })),
    countries: (geoR?.results || []).filter((r) => r.k).map((r) => ({ code: r.k, count: +r.c || 0 })),
    referrers: (refR?.results || []).map((r) => ({ host: r.k || "(direct)", count: +r.c || 0 })),
    samplePersons: (sampleR?.results || []).map((r) => redactPersonRow(r, canOps)),
  };
}

export async function compareCohorts(env, { cohortA, cohortB, projectId = "*", win = "d7" }, auth = null) {
  const [a, b] = await Promise.all([
    evaluateCohort(env, cohortA, { projectId, limit: 10 }, auth),
    evaluateCohort(env, cohortB, { projectId, limit: 10 }, auth),
  ]);
  if (!a.ok) return a;
  if (!b.ok) return b;
  const db = env.TELEMETRY_DB;
  const days = win === "today" ? 1 : (win === "d30" ? 30 : 7);
  const sinceTs = Math.floor(Date.now() / 1000) - days * 86400;

  async function topEventsForCohort(cohObj) {
    const comp = compileCohortSql(cohObj.rules, cohObj.projectId);
    const pidClause = projectId && projectId !== "*" ? "AND e.project_id = ?" : "";
    const extra = projectId && projectId !== "*" ? [sinceTs, projectId] : [sinceTs];
    const rows = (await db.prepare(
      `${comp.cteSql}SELECT e.event, COUNT(*) AS cnt, COUNT(DISTINCT e.person_id) AS uv
       FROM telemetry_events e
       WHERE e.ts >= ? ${pidClause} AND e.event NOT IN ('pageview','leave','$identify')
         AND e.person_id IN (SELECT p.person_id ${comp.fromSql} ${comp.whereSql})
       GROUP BY e.event ORDER BY cnt DESC LIMIT 8`
    ).bind(...comp.cteParams, ...extra, ...comp.whereParams).all())?.results || [];
    return rows.map((r) => ({ name: r.event, count: +r.cnt || 0, uv: +r.uv || 0 }));
  }
  const [evA, evB] = await Promise.all([topEventsForCohort(a.cohort), topEventsForCohort(b.cohort)]);
  return {
    ok: true, win, projectId,
    cohortA: { ...a, topEvents: evA },
    cohortB: { ...b, topEvents: evB },
    diff: {
      sizeDiff: a.count - b.count,
      avgActiveDaysDiff: Number((a.avgActiveDays - b.avgActiveDays).toFixed(2)),
      avgEventsDiff: Number((a.avgEvents - b.avgEvents).toFixed(1)),
    },
  };
}

export async function listPersons(env, opts = {}, auth = null) {
  if (!env?.TELEMETRY_DB || !(await detectV9Schema(env.TELEMETRY_DB))) return { ok: true, available: false, total: 0, persons: [] };
  const db = env.TELEMETRY_DB, canOps = Boolean(auth?.canOps);
  const projectId = String(opts.projectId || "*").trim() || "*";
  const kind = String(opts.kind || "all").trim(); // all | identified | anon | hash
  const q = String(opts.q || "").trim().toLowerCase().slice(0, 80);
  const cohortId = String(opts.cohortId || "").trim();
  const limit = Math.min(100, Math.max(1, Number(opts.limit) || 30));
  const offset = Math.max(0, Number(opts.offset) || 0);

  let cteSql = "", fromSql = "FROM telemetry_persons p", whereParts = [], params = [];
  if (cohortId) {
    const coh = await resolveCohortById(env, cohortId, projectId);
    if (!coh) return { ok: false, status: 404, error: "cohort_not_found" };
    const comp = compileCohortSql(coh.rules, projectId !== "*" ? projectId : coh.projectId);
    cteSql = comp.cteSql; fromSql = comp.fromSql;
    if (comp.whereSql) whereParts.push(`(${comp.whereSql.slice(6)})`);
    params.push(...comp.params);
  } else if (projectId !== "*") {
    cteSql = `WITH proj_stats AS (SELECT person_id, COUNT(*) AS p_active_days, SUM(pageviews) AS p_pageviews, SUM(pageviews+custom_events) AS p_events, SUM(sessions) AS p_sessions, MAX(last_ts) AS p_last_seen_ts FROM telemetry_user_daily WHERE project_id = ? GROUP BY person_id) `;
    params.push(projectId);
    fromSql = "FROM proj_stats ps JOIN telemetry_persons p ON p.person_id = ps.person_id";
  }

  if (kind === "identified") whereParts.push("p.is_identified = 1");
  else if (kind === "anon") whereParts.push("p.person_id LIKE 'a:%'");
  else if (kind === "hash") whereParts.push("p.person_id LIKE 'h:%'");

  if (q) {
    if (canOps) {
      whereParts.push("(LOWER(p.person_id) LIKE ? OR LOWER(p.external_user_id) LIKE ? OR LOWER(p.traits_json) LIKE ? OR LOWER(p.first_referrer) LIKE ? OR LOWER(p.country) LIKE ?)");
      const pat = `%${q}%`; params.push(pat, pat, pat, pat, pat);
    } else {
      whereParts.push("(LOWER(p.person_id) LIKE ? OR LOWER(p.first_referrer) LIKE ? OR LOWER(p.country) LIKE ?)");
      const pat = `%${q}%`; params.push(pat, pat, pat);
    }
  }
  const whereSql = whereParts.length ? `WHERE ${whereParts.join(" AND ")}` : "";
  const [cntR, listR] = await Promise.all([
    db.prepare(`${cteSql}SELECT COUNT(*) AS c ${fromSql} ${whereSql}`).bind(...params).first(),
    db.prepare(`${cteSql}SELECT p.* ${fromSql} ${whereSql} ORDER BY p.last_seen_ts DESC LIMIT ? OFFSET ?`).bind(...params, limit, offset).all(),
  ]);
  return {
    ok: true, available: true, total: +cntR?.c || 0, limit, offset,
    persons: (listR?.results || []).map((r) => redactPersonRow(r, canOps)),
  };
}

export async function inspectPersonTimeline(env, personId, opts = {}, auth = null) {
  if (!env?.TELEMETRY_DB || !(await detectV9Schema(env.TELEMETRY_DB))) return { ok: false, status: 503, error: "v9_migration_required" };
  const db = env.TELEMETRY_DB, canOps = Boolean(auth?.canOps);
  const pid = String(personId || "").trim().slice(0, 96);
  if (!pid) return { ok: false, status: 400, error: "invalid_person_id" };
  const limit = Math.min(200, Math.max(1, Number(opts.limit) || 80));

  const personRow = await db.prepare("SELECT * FROM telemetry_persons WHERE person_id = ? LIMIT 1").bind(pid).first();
  if (!personRow) return { ok: false, status: 404, error: "person_not_found" };

  const [eventsR, dailyR, aliasesR] = await Promise.all([
    db.prepare("SELECT id, project_id, event, path, referrer_host, utm_source, utm_medium, utm_campaign, session_id, platform, country, device, duration_ms, props_json, ts FROM telemetry_events WHERE person_id = ? ORDER BY ts DESC LIMIT ?").bind(pid, limit).all(),
    db.prepare("SELECT project_id, day, pageviews, custom_events, sessions, duration_ms_sum FROM telemetry_user_daily WHERE person_id = ? ORDER BY day DESC LIMIT 60").bind(pid).all(),
    db.prepare("SELECT alias_id, linked_ts FROM telemetry_aliases WHERE person_id = ? ORDER BY linked_ts DESC LIMIT 20").bind(pid).all(),
  ]);

  return {
    ok: true,
    person: redactPersonRow(personRow, canOps),
    aliases: (aliasesR?.results || []).map((a) => ({ aliasId: a.alias_id, linkedTs: +a.linked_ts || 0 })),
    dailyActivity: (dailyR?.results || []).map((d) => ({
      projectId: d.project_id, projectName: SITE_BY_ID[d.project_id]?.name || d.project_id,
      day: d.day, pageviews: +d.pageviews || 0, customEvents: +d.custom_events || 0,
      sessions: +d.sessions || 0, durationSec: Math.round((+d.duration_ms_sum || 0) / 1000),
    })),
    timeline: (eventsR?.results || []).map((e) => ({
      id: e.id, projectId: e.project_id, projectName: SITE_BY_ID[e.project_id]?.name || e.project_id,
      event: e.event, path: e.path, referrer: e.referrer_host || "", utmSource: e.utm_source || "",
      sessionId: e.session_id, platform: e.platform, country: e.country, device: e.device,
      durationMs: +e.duration_ms || 0,
      props: (() => { try { return e.props_json ? JSON.parse(e.props_json) : {}; } catch { return {}; } })(),
      ts: +e.ts || 0,
    })),
  };
}
