// zanalytics v9.0 — Behavioral Analytics Engine (Events/Props, Funnels, Retention/Lifecycle, Paths, Anomalies & Safe SQL)
import { CFG, SITE_BY_ID } from "./generated.js";
import { edgeCacheRead, edgeCacheWrite } from "./cache.js";
import { detectV9Schema, getTelemetryDbState } from "./telemetry.js";
import { compileCohortSql, maskExternalId, resolveCohortById } from "./cohorts.js";

const SAFE_PROP_RE = /^[a-zA-Z0-9_]{1,40}$/;
const SAFE_FUNNEL_ID_RE = /^[a-zA-Z0-9_-]{2,48}$/;
const ALLOWED_SQL_TABLES = new Set([
  "telemetry_events", "telemetry_persons", "telemetry_aliases", "telemetry_user_daily",
  "telemetry_rollup_hourly", "telemetry_rollup_dims", "telemetry_cohorts", "telemetry_funnels", "telemetry_insights",
]);
const FORBIDDEN_SQL_RE = /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|ATTACH|DETACH|PRAGMA|VACUUM|REINDEX|BEGIN|COMMIT|ROLLBACK|TRIGGER|SAVEPOINT|LOAD_EXTENSION)\b/i;

function winDays(win) { return win === "today" ? 1 : (win === "d30" ? 30 : (win === "d90" ? 90 : 7)); }

export async function queryEventsExplorer(env, opts = {}, auth = null) {
  if (!env?.TELEMETRY_DB) return { ok: true, available: false, events: [], propKeys: [], propBreakdown: [], stream: [] };
  const db = env.TELEMETRY_DB, hasV9 = await detectV9Schema(db), canOps = Boolean(auth?.canOps);
  const projectId = String(opts.projectId || "*").trim() || "*";
  const win = ["today", "d7", "d30", "d90"].includes(opts.win) ? opts.win : "d7";
  const eventFilter = String(opts.event || "").trim().slice(0, 48);
  const propKey = String(opts.prop || opts.propKey || "").trim();
  const limit = Math.min(100, Math.max(1, Number(opts.limit) || 40));

  if (propKey && !SAFE_PROP_RE.test(propKey)) {
    return { ok: false, status: 400, error: "invalid_prop_key" };
  }

  const sinceTs = Math.floor(Date.now() / 1000) - winDays(win) * 86400;
  const idCol = hasV9 ? "e.person_id" : "e.visitor_hash";
  const where = ["e.ts >= ?"];
  const params = [sinceTs];
  if (projectId !== "*") { where.push("e.project_id = ?"); params.push(projectId); }

  let cohortCte = "";
  const cohortParams = [];
  if (hasV9 && opts.cohortId) {
    const coh = await resolveCohortById(env, opts.cohortId, projectId);
    if (!coh) return { ok: false, status: 404, error: "cohort_not_found" };
    const comp = compileCohortSql(coh.rules, projectId !== "*" ? projectId : coh.projectId);
    cohortCte = comp.cteSql;
    cohortParams.push(...comp.cteParams);
    where.push(`e.person_id IN (SELECT p.person_id ${comp.fromSql} ${comp.whereSql})`);
    params.push(...comp.whereParams);
  }

  const baseWhere = where.join(" AND ");
  const evListR = await db.prepare(
    `${cohortCte}SELECT e.event, COUNT(*) AS cnt, COUNT(DISTINCT ${idCol}) AS uv, MAX(e.ts) AS last_ts
     FROM telemetry_events e WHERE ${baseWhere} AND e.event != '$identify'
     GROUP BY e.event ORDER BY cnt DESC LIMIT 30`
  ).bind(...cohortParams, ...params).all();

  const streamWhere = eventFilter ? `${baseWhere} AND e.event = ?` : baseWhere;
  const streamParams = eventFilter ? [...params, eventFilter] : [...params];

  const streamCols = hasV9
    ? "e.id, e.project_id, e.event, e.path, e.referrer_host, e.utm_source, e.person_id, e.session_id, e.platform, e.country, e.device, e.duration_ms, e.props_json, e.ts, p.external_user_id"
    : "e.id, e.project_id, e.event, e.path, e.referrer_host, e.utm_source, e.visitor_hash AS person_id, e.session_id, e.platform, e.country, e.device, e.duration_ms, e.props_json, e.ts, '' AS external_user_id";
  const streamJoin = hasV9 ? "LEFT JOIN telemetry_persons p ON p.person_id = e.person_id" : "";
  const streamR = await db.prepare(
    `${cohortCte}SELECT ${streamCols} FROM telemetry_events e ${streamJoin} WHERE ${streamWhere} ORDER BY e.ts DESC LIMIT ?`
  ).bind(...cohortParams, ...streamParams, limit).all();

  // Discover available props_json keys from recent matching events
  const keySet = new Set();
  const stream = (streamR?.results || []).map((r) => {
    let props = {};
    try { if (r.props_json) props = JSON.parse(r.props_json); } catch {}
    for (const k of Object.keys(props)) if (SAFE_PROP_RE.test(k)) keySet.add(k);
    return {
      id: r.id, projectId: r.project_id, projectName: SITE_BY_ID[r.project_id]?.name || r.project_id,
      event: r.event, path: r.path, referrer: r.referrer_host || "", utmSource: r.utm_source || "",
      personId: r.person_id, externalUserId: maskExternalId(r.external_user_id, canOps),
      sessionId: r.session_id, platform: r.platform, country: r.country, device: r.device,
      durationMs: +r.duration_ms || 0, props, ts: +r.ts || 0,
    };
  });

  let propBreakdown = [];
  const activeProp = propKey || "";
  if (activeProp) {
    const pbR = await db.prepare(
      `${cohortCte}SELECT COALESCE(CAST(json_extract(e.props_json, '$.${activeProp}') AS TEXT), '(empty)') AS val,
        COUNT(*) AS cnt, COUNT(DISTINCT ${idCol}) AS uv
       FROM telemetry_events e WHERE ${streamWhere} AND e.props_json != ''
       GROUP BY val ORDER BY cnt DESC LIMIT 20`
    ).bind(...cohortParams, ...streamParams).all();
    propBreakdown = (pbR?.results || []).map((r) => ({ value: String(r.val ?? "(empty)"), count: +r.cnt || 0, uv: +r.uv || 0 }));
  }

  return {
    ok: true, available: true, version: CFG.version, projectId, win, event: eventFilter, propKey: activeProp,
    events: (evListR?.results || []).map((r) => ({ name: r.event, count: +r.cnt || 0, uv: +r.uv || 0, lastTs: +r.last_ts || 0 })),
    propKeys: [...keySet].sort(),
    propBreakdown,
    stream,
  };
}

export async function queryRetentionAndLifecycle(env, opts = {}) {
  if (!env?.TELEMETRY_DB) return { ok: true, available: false, matrix: [], lifecycle: [], stickiness: {} };
  const db = env.TELEMETRY_DB;
  if (!(await detectV9Schema(db))) return { ok: true, available: false, reason: "v9_migration_required", matrix: [], lifecycle: [], stickiness: {} };
  const dbSt = getTelemetryDbState(db);
  const projectId = String(opts.projectId || "*").trim() || "*";
  const unit = opts.unit === "week" ? "week" : "day";
  const cohortId = String(opts.cohortId || "").trim();
  const cacheKey = `ret:${projectId}:${unit}:${cohortId}`;

  const compute = async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const todayIso = new Date(nowSec * 1000).toISOString().slice(0, 10);
    const dAgo = (n) => new Date((nowSec - n * 86400) * 1000).toISOString().slice(0, 10);
    const lookbackDays = unit === "week" ? 63 : 35;
    const sinceDay = dAgo(lookbackDays);

    let cohortCte = "", cohortFilter = "", cteP = [], whereP = [];
    if (cohortId) {
      const coh = await resolveCohortById(env, cohortId, projectId);
      if (!coh) return { ok: false, status: 404, error: "cohort_not_found" };
      const comp = compileCohortSql(coh.rules, projectId !== "*" ? projectId : coh.projectId);
      cohortCte = comp.cteSql;
      cteP.push(...comp.cteParams);
      whereP.push(...comp.whereParams);
      cohortFilter = ` AND d.person_id IN (SELECT p.person_id ${comp.fromSql} ${comp.whereSql})`;
    }
    const pClause = projectId !== "*" ? "d.project_id = ?" : "1=1";
    const pParams = projectId !== "*" ? [projectId] : [];

    // Fetch all (day, person_id) pairs in lookback + each person's earliest ever day in scope
    const [actR, firstR] = await Promise.all([
      db.prepare(`${cohortCte}SELECT DISTINCT d.day, d.person_id FROM telemetry_user_daily d WHERE ${pClause} AND d.day >= ?${cohortFilter} ORDER BY d.day ASC`)
        .bind(...cteP, ...pParams, sinceDay, ...whereP).all(),
      db.prepare(`${cohortCte}SELECT d.person_id, MIN(d.day) AS first_day FROM telemetry_user_daily d WHERE ${pClause}${cohortFilter} GROUP BY d.person_id`)
        .bind(...cteP, ...pParams, ...whereP).all(),
    ]);

    const firstDayByPerson = new Map();
    for (const r of (firstR?.results || [])) firstDayByPerson.set(r.person_id, r.first_day);

    const byDay = new Map(); // day -> Set(person_id)
    const daysByPerson = new Map(); // person_id -> Set(day)
    for (const r of (actR?.results || [])) {
      if (!byDay.has(r.day)) byDay.set(r.day, new Set());
      byDay.get(r.day).add(r.person_id);
      if (!daysByPerson.has(r.person_id)) daysByPerson.set(r.person_id, new Set());
      daysByPerson.get(r.person_id).add(r.day);
    }

    // Stickiness: DAU (today), WAU (last 7d), MAU (last 30d)
    const wauSet = new Set(), mauSet = new Set();
    const d7Cut = dAgo(6), d30Cut = dAgo(29);
    for (const [day, set] of byDay.entries()) {
      if (day >= d30Cut) set.forEach((p) => mauSet.add(p));
      if (day >= d7Cut) set.forEach((p) => wauSet.add(p));
    }
    const dau = byDay.get(todayIso)?.size || 0;
    const wau = wauSet.size, mau = mauSet.size;
    const stickiness = {
      dau, wau, mau,
      dauMauPct: mau > 0 ? Number(((dau / mau) * 100).toFixed(1)) : 0,
      wauMauPct: mau > 0 ? Number(((wau / mau) * 100).toFixed(1)) : 0,
    };

    // Cohort Retention Matrix
    const toEpochDay = (iso) => Math.floor(Date.parse(iso + "T00:00:00Z") / 86400000);
    const todayEp = toEpochDay(todayIso);
    const offsets = unit === "week" ? [0, 1, 2, 3, 4, 5, 6, 7] : [0, 1, 2, 3, 7, 14, 30];
    const cohortsMap = new Map(); // cohortKey -> Set(person_id)
    const cohortCut = unit === "week" ? dAgo(56) : dAgo(14);
    const weekBucket = (iso) => {
      const ep = toEpochDay(iso), monEp = ep - ((ep + 3) % 7);
      return new Date(monEp * 86400000).toISOString().slice(0, 10);
    };

    for (const [pid, fDay] of firstDayByPerson.entries()) {
      if (fDay < cohortCut) continue;
      const ck = unit === "week" ? weekBucket(fDay) : fDay;
      if (!cohortsMap.has(ck)) cohortsMap.set(ck, new Set());
      cohortsMap.get(ck).add(pid);
    }

    const matrix = [...cohortsMap.entries()].sort((a, b) => b[0].localeCompare(a[0])).slice(0, unit === "week" ? 8 : 15).map(([ck, members]) => {
      const baseEp = toEpochDay(ck), size = members.size;
      const retained = [], pct = [];
      for (const off of offsets) {
        const targetEp = unit === "week" ? baseEp + off * 7 : baseEp + off;
        if (targetEp > todayEp) { retained.push(null); pct.push(null); continue; }
        let hit = 0;
        if (unit === "day") {
          const tIso = new Date(targetEp * 86400000).toISOString().slice(0, 10);
          const dSet = byDay.get(tIso);
          if (dSet) for (const m of members) if (dSet.has(m)) hit++;
        } else {
          const tStart = new Date(targetEp * 86400000).toISOString().slice(0, 10);
          const tEnd = new Date((targetEp + 6) * 86400000).toISOString().slice(0, 10);
          for (const m of members) {
            const ds = daysByPerson.get(m);
            if (!ds) continue;
            for (const d of ds) { if (d >= tStart && d <= tEnd) { hit++; break; } }
          }
        }
        retained.push(hit);
        pct.push(size > 0 ? Number(((hit / size) * 100).toFixed(1)) : 0);
      }
      return { cohort: ck, size, retained, pct };
    });

    // Lifecycle (last 14 days): new, retained (active in prior 7d), resurrected (older first_day, inactive in prior 7d), dormant (active in prior 7d, inactive today)
    const lifecycle = [];
    for (let i = 13; i >= 0; i--) {
      const day = dAgo(i);
      const curSet = byDay.get(day) || new Set();
      const prev7 = new Set();
      for (let j = 1; j <= 7; j++) (byDay.get(dAgo(i + j)) || new Set()).forEach((p) => prev7.add(p));
      let newUsers = 0, retained = 0, resurrected = 0, dormant = 0;
      for (const p of curSet) {
        if (firstDayByPerson.get(p) === day) newUsers++;
        else if (prev7.has(p)) retained++;
        else resurrected++;
      }
      for (const p of prev7) if (!curSet.has(p)) dormant++;
      lifecycle.push({ day, newUsers, retained, resurrected, dormant });
    }

    return { ok: true, available: true, version: CFG.version, projectId, unit, offsets, stickiness, matrix, lifecycle };
  };

  if (opts.bypassCache) return compute();
  const { value } = await dbSt.swr.wrap(cacheKey, 15_000, 120_000, compute, opts.ctx);
  return value;
}

export async function runFunnelAnalysis(env, spec = {}, auth = null) {
  if (!env?.TELEMETRY_DB) return { ok: false, status: 503, error: "telemetry_db_not_bound" };
  const db = env.TELEMETRY_DB, hasV9 = await detectV9Schema(db);
  const projectId = String(spec.projectId || spec.project_id || "").trim();
  if (!projectId || !SITE_BY_ID[projectId]) return { ok: false, status: 400, error: "invalid_project_id" };
  const rawSteps = Array.isArray(spec.steps) ? spec.steps.slice(0, 8) : [];
  if (rawSteps.length < 2) return { ok: false, status: 400, error: "funnel_requires_at_least_2_steps" };
  const steps = rawSteps.map((s, idx) => ({
    label: String(s?.label || s?.event || `Step ${idx + 1}`).trim().slice(0, 60),
    event: String(s?.event || "pageview").trim().slice(0, 48),
    pathPrefix: String(s?.pathPrefix || s?.path_prefix || "").trim().slice(0, 120),
  }));
  const win = ["today", "d7", "d30", "d90"].includes(spec.win) ? spec.win : "d7";
  const windowSec = Math.max(60, Math.min(90 * 86400, Number(spec.windowSec ?? spec.window_sec ?? 604800) || 604800));
  const breakdown = ["device", "platform", "country", "utm_source", "referrer_host"].includes(spec.breakdown) ? spec.breakdown : "";
  const sinceTs = Math.floor(Date.now() / 1000) - winDays(win) * 86400;
  const idCol = hasV9 ? "e.person_id" : "e.visitor_hash";
  const evNames = [...new Set(steps.map((s) => s.event))];
  const placeholders = evNames.map(() => "?").join(",");

  let cteSql = "", cohortClause = "", cteP = [], whereP = [];
  if (hasV9 && spec.cohortId) {
    const coh = await resolveCohortById(env, spec.cohortId, projectId);
    if (!coh) return { ok: false, status: 404, error: "cohort_not_found" };
    const comp = compileCohortSql(coh.rules, projectId);
    cteSql = comp.cteSql; cteP.push(...comp.cteParams); whereP.push(...comp.whereParams);
    cohortClause = ` AND e.person_id IN (SELECT p.person_id ${comp.fromSql} ${comp.whereSql})`;
  }
  const bdCol = breakdown ? `, e.${breakdown} AS bd` : ", '' AS bd";
  const rows = (await db.prepare(
    `${cteSql}SELECT ${idCol} AS pid, e.event, e.path, e.ts${bdCol}
     FROM telemetry_events e
     WHERE e.project_id = ? AND e.ts >= ? AND e.event IN (${placeholders})${cohortClause}
     ORDER BY ${idCol} ASC, e.ts ASC, e.id ASC LIMIT 100000`
  ).bind(...cteP, projectId, sinceTs, ...evNames, ...whereP).all())?.results || [];

  const sampled = rows.length >= 100000;
  const stepCounts = new Array(steps.length).fill(0);
  const stepDurs = Array.from({ length: steps.length }, () => []);
  const bdMap = new Map(); // seg -> array of counts per step

  const matchStep = (ev, st) => ev.event === st.event && (!st.pathPrefix || (st.pathPrefix === "/" ? ev.path === "/" : String(ev.path || "").startsWith(st.pathPrefix)));

  // Single O(N) pass grouped by sorted pid
  let i = 0;
  while (i < rows.length) {
    const pid = rows[i].pid;
    let j = i;
    while (j < rows.length && rows[j].pid === pid) j++;
    // Match ordered steps for this person within windowSec of step 0
    let matchedStep = -1, tStart = 0, prevTs = 0, seg = "";
    const reachedTs = new Array(steps.length).fill(0);
    for (let k = i; k < j; k++) {
      const r = rows[k];
      if (matchedStep === -1) {
        if (matchStep(r, steps[0])) {
          matchedStep = 0; tStart = +r.ts; prevTs = +r.ts; reachedTs[0] = +r.ts;
          seg = String(r.bd || "(none)");
        }
      } else if (matchedStep + 1 < steps.length) {
        const nextIdx = matchedStep + 1;
        if ((+r.ts - tStart) <= windowSec && matchStep(r, steps[nextIdx])) {
          matchedStep = nextIdx; reachedTs[nextIdx] = +r.ts;
          stepDurs[nextIdx].push(Math.max(0, +r.ts - prevTs));
          prevTs = +r.ts;
        }
      }
    }
    if (matchedStep >= 0) {
      let bdArr = null;
      if (breakdown) {
        bdArr = bdMap.get(seg) || new Array(steps.length).fill(0);
        bdMap.set(seg, bdArr);
      }
      for (let s = 0; s <= matchedStep; s++) {
        stepCounts[s]++;
        if (bdArr) bdArr[s]++;
      }
    }
    i = j;
  }

  const median = (arr) => {
    if (!arr.length) return 0;
    arr.sort((a, b) => a - b);
    const m = Math.floor(arr.length / 2);
    return arr.length % 2 ? arr[m] : Math.round((arr[m - 1] + arr[m]) / 2);
  };
  const firstCnt = stepCounts[0] || 0;
  const outSteps = steps.map((st, idx) => {
    const users = stepCounts[idx], prevUsers = idx === 0 ? users : stepCounts[idx - 1];
    return {
      index: idx, label: st.label, event: st.event, pathPrefix: st.pathPrefix,
      users,
      stepConvPct: prevUsers > 0 ? Number(((users / prevUsers) * 100).toFixed(1)) : 0,
      overallConvPct: firstCnt > 0 ? Number(((users / firstCnt) * 100).toFixed(1)) : 0,
      dropoff: idx === 0 ? 0 : Math.max(0, prevUsers - users),
      medianSec: idx === 0 ? 0 : median(stepDurs[idx]),
    };
  });

  const breakdownOut = breakdown
    ? [...bdMap.entries()].sort((a, b) => b[1][0] - a[1][0]).slice(0, 10).map(([segment, arr]) => ({
      segment, steps: arr, overallConvPct: arr[0] > 0 ? Number(((arr[arr.length - 1] / arr[0]) * 100).toFixed(1)) : 0,
    }))
    : [];

  return {
    ok: true, projectId, win, windowSec, breakdownDim: breakdown, sampled,
    overallConvPct: firstCnt > 0 ? Number(((stepCounts[steps.length - 1] / firstCnt) * 100).toFixed(1)) : 0,
    steps: outSteps,
    breakdown: breakdownOut,
  };
}

export async function listFunnels(env, projectId = "") {
  if (!env?.TELEMETRY_DB || !(await detectV9Schema(env.TELEMETRY_DB))) return { ok: true, available: false, funnels: [] };
  const sql = projectId && projectId !== "*" ? "SELECT * FROM telemetry_funnels WHERE project_id = ? ORDER BY updated_at DESC" : "SELECT * FROM telemetry_funnels ORDER BY updated_at DESC";
  const rows = (await (projectId && projectId !== "*" ? env.TELEMETRY_DB.prepare(sql).bind(projectId) : env.TELEMETRY_DB.prepare(sql).bind()).all())?.results || [];
  return {
    ok: true, available: true,
    funnels: rows.map((r) => ({
      id: r.id, name: r.name, projectId: r.project_id, windowSec: +r.window_sec || 604800,
      steps: (() => { try { return JSON.parse(r.steps_json); } catch { return []; } })(),
      updatedAt: +r.updated_at || 0,
    })),
  };
}

export async function saveFunnel(env, body) {
  if (!env?.TELEMETRY_DB || !(await detectV9Schema(env.TELEMETRY_DB))) return { ok: false, status: 503, error: "v9_migration_required" };
  const id = String(body?.id || "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "-").slice(0, 48);
  const name = String(body?.name || "").trim().slice(0, 80);
  const projectId = String(body?.projectId || body?.project_id || "").trim();
  const steps = Array.isArray(body?.steps) ? body.steps.slice(0, 8) : [];
  const windowSec = Math.max(60, Math.min(90 * 86400, Number(body?.windowSec ?? body?.window_sec ?? 604800) || 604800));
  if (!SAFE_FUNNEL_ID_RE.test(id) || !name || !SITE_BY_ID[projectId] || steps.length < 2) return { ok: false, status: 400, error: "invalid_funnel_payload" };
  const nowSec = Math.floor(Date.now() / 1000);
  await env.TELEMETRY_DB.prepare(
    `INSERT INTO telemetry_funnels (id, name, project_id, steps_json, window_sec, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name=excluded.name, project_id=excluded.project_id, steps_json=excluded.steps_json, window_sec=excluded.window_sec, updated_at=excluded.updated_at`
  ).bind(id, name, projectId, JSON.stringify(steps), windowSec, nowSec, nowSec).run();
  return { ok: true, id, name, projectId, steps, windowSec };
}

export async function deleteFunnel(env, id) {
  if (!env?.TELEMETRY_DB || !(await detectV9Schema(env.TELEMETRY_DB))) return { ok: false, status: 503, error: "v9_migration_required" };
  const fid = String(id || "").trim();
  if (!SAFE_FUNNEL_ID_RE.test(fid)) return { ok: false, status: 400, error: "invalid_funnel_id" };
  const res = await env.TELEMETRY_DB.prepare("DELETE FROM telemetry_funnels WHERE id = ?").bind(fid).run();
  return { ok: true, deleted: (res?.meta?.changes || 0) > 0 };
}

export async function queryUserPaths(env, opts = {}) {
  if (!env?.TELEMETRY_DB) return { ok: true, available: false, edges: [], nodes: [] };
  const db = env.TELEMETRY_DB, hasV9 = await detectV9Schema(db);
  const projectId = String(opts.projectId || "").trim();
  if (!projectId || !SITE_BY_ID[projectId]) return { ok: false, status: 400, error: "invalid_project_id" };
  const win = ["today", "d7", "d30"].includes(opts.win) ? opts.win : "d7";
  const direction = opts.direction === "backward" ? "backward" : "forward";
  const anchor = String(opts.anchor || "/").trim().slice(0, 120);
  const maxSteps = Math.max(2, Math.min(5, Number(opts.maxSteps) || 4));
  const sinceTs = Math.floor(Date.now() / 1000) - winDays(win) * 86400;
  const idCol = hasV9 ? "person_id" : "visitor_hash";

  const rows = (await db.prepare(
    `SELECT session_id, ${idCol} AS pid, event, path, ts FROM telemetry_events
     WHERE project_id = ? AND ts >= ? AND event NOT IN ('leave', '$identify')
     ORDER BY session_id ASC, ts ASC, id ASC LIMIT 60000`
  ).bind(projectId, sinceTs).all())?.results || [];

  const edgeUsers = new Map(); // "step|from|to" -> Set(pid)
  const stepTotals = new Map(); // step -> Set(pid)
  let i = 0;
  while (i < rows.length) {
    const sid = rows[i].session_id;
    const seq = [];
    let pid = rows[i].pid;
    while (i < rows.length && rows[i].session_id === sid) {
      const node = rows[i].event === "pageview" ? rows[i].path : `[ev] ${rows[i].event}`;
      if (!seq.length || seq[seq.length - 1] !== node) seq.push(node);
      i++;
    }
    const idx = direction === "forward" ? seq.indexOf(anchor) : seq.lastIndexOf(anchor);
    if (idx < 0) continue;
    const slice = direction === "forward"
      ? seq.slice(idx, idx + maxSteps)
      : seq.slice(Math.max(0, idx - maxSteps + 1), idx + 1);
    for (let s = 0; s < slice.length - 1; s++) {
      const key = `${s + 1}\0${slice[s]}\0${slice[s + 1]}`;
      if (!edgeUsers.has(key)) edgeUsers.set(key, new Set());
      edgeUsers.get(key).add(pid);
      if (!stepTotals.has(s + 1)) stepTotals.set(s + 1, new Set());
      stepTotals.get(s + 1).add(pid);
    }
  }

  const edges = [...edgeUsers.entries()].map(([k, set]) => {
    const [stepStr, from, to] = k.split("\0");
    const step = +stepStr, tot = stepTotals.get(step)?.size || 1;
    return { step, from, to, users: set.size, pct: Number(((set.size / tot) * 100).toFixed(1)) };
  }).sort((a, b) => a.step - b.step || b.users - a.users).slice(0, 30);

  return { ok: true, available: true, projectId, win, direction, anchor, maxSteps, edges };
}

export async function detectAnomalies(env, opts = {}) {
  if (!env?.TELEMETRY_DB) return { ok: true, available: false, anomalies: [] };
  const db = env.TELEMETRY_DB, hasV9 = await detectV9Schema(db);
  const projectId = String(opts.projectId || "*").trim() || "*";
  const win = ["today", "d7", "d30"].includes(opts.win) ? opts.win : "d7";
  const spanSec = winDays(win) * 86400;
  const nowSec = Math.floor(Date.now() / 1000);
  const curStart = nowSec - spanSec, prevStart = curStart - spanSec;
  const idCol = hasV9 ? "person_id" : "visitor_hash";
  const pFilter = projectId !== "*" ? "AND project_id = ?" : "";
  const pArg = projectId !== "*" ? [projectId] : [];

  const qSum = (a, b) => db.prepare(
    `SELECT COUNT(DISTINCT ${idCol}) AS uv, COUNT(DISTINCT session_id) AS sessions,
       SUM(CASE WHEN event='pageview' THEN 1 ELSE 0 END) AS pageviews,
       SUM(CASE WHEN event NOT IN ('pageview','leave','$identify') THEN 1 ELSE 0 END) AS custom_events,
       AVG(CASE WHEN event='leave' AND duration_ms>0 THEN duration_ms END) AS avg_dur_ms
     FROM telemetry_events WHERE ts >= ? AND ts < ? ${pFilter}`
  ).bind(a, b, ...pArg).first();

  const qByProj = (a, b) => db.prepare(
    `SELECT project_id, COUNT(DISTINCT ${idCol}) AS uv, SUM(CASE WHEN event='pageview' THEN 1 ELSE 0 END) AS pv
     FROM telemetry_events WHERE ts >= ? AND ts < ? ${pFilter} GROUP BY project_id`
  ).bind(a, b, ...pArg).all();

  const [curS, prevS, curP, prevP] = await Promise.all([
    qSum(curStart, nowSec), qSum(prevStart, curStart), qByProj(curStart, nowSec), qByProj(prevStart, curStart),
  ]);

  const toObj = (r) => ({
    uv: +r?.uv || 0, sessions: +r?.sessions || 0, pageviews: +r?.pageviews || 0,
    customEvents: +r?.custom_events || 0, avgDurationSec: r?.avg_dur_ms ? Math.round(+r.avg_dur_ms / 1000) : 0,
  });
  const current = toObj(curS), previous = toObj(prevS);
  const deltaPct = (c, p) => p > 0 ? Number((((c - p) / p) * 100).toFixed(1)) : (c > 0 ? 100 : 0);

  const anomalies = [];
  for (const [metric, label] of [["uv", "独立用户 UV"], ["pageviews", "页面浏览 PV"], ["customEvents", "转化事件"], ["avgDurationSec", "平均停留"]]) {
    const c = current[metric], p = previous[metric], d = deltaPct(c, p);
    if (Math.max(c, p) >= 10 && Math.abs(d) >= 25) {
      anomalies.push({ scope: projectId, metric, label, current: c, previous: p, deltaPct: d, severity: Math.abs(d) >= 50 ? "high" : "medium", direction: d > 0 ? "spike" : "drop" });
    }
  }
  const prevMap = new Map((prevP?.results || []).map((r) => [r.project_id, { uv: +r.uv || 0, pv: +r.pv || 0 }]));
  const allPids = new Set([...(curP?.results || []).map((r) => r.project_id), ...prevMap.keys()]);
  const curMap = new Map((curP?.results || []).map((r) => [r.project_id, { uv: +r.uv || 0, pv: +r.pv || 0 }]));
  for (const pid of allPids) {
    const c = curMap.get(pid)?.uv || 0, p = prevMap.get(pid)?.uv || 0, d = deltaPct(c, p);
    if (Math.max(c, p) >= 10 && Math.abs(d) >= 25) {
      anomalies.push({ scope: pid, projectName: SITE_BY_ID[pid]?.name || pid, metric: "project_uv", label: `${SITE_BY_ID[pid]?.name || pid} UV`, current: c, previous: p, deltaPct: d, severity: Math.abs(d) >= 50 ? "high" : "medium", direction: d > 0 ? "spike" : "drop" });
    }
  }
  anomalies.sort((a, b) => Math.abs(b.deltaPct) - Math.abs(a.deltaPct));

  return {
    ok: true, available: true, projectId, win, current, previous,
    deltas: {
      uvPct: deltaPct(current.uv, previous.uv),
      pageviewsPct: deltaPct(current.pageviews, previous.pageviews),
      customEventsPct: deltaPct(current.customEvents, previous.customEvents),
      avgDurationPct: deltaPct(current.avgDurationSec, previous.avgDurationSec),
    },
    anomalies: anomalies.slice(0, 15),
  };
}

export async function executeSafeAnalyticsSql(env, rawSql, auth = null) {
  if (!auth?.canOps) return { ok: false, status: 403, error: "ops_permission_required" };
  if (!env?.TELEMETRY_DB) return { ok: false, status: 503, error: "telemetry_db_not_bound" };
  const stripped = String(rawSql || "").replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "").trim();
  if (!stripped || stripped.length > 2000) return { ok: false, status: 400, error: "invalid_sql_length" };
  if (stripped.includes(";")) return { ok: false, status: 400, error: "multi_statement_not_allowed" };
  if (!/^(SELECT|WITH)\b/i.test(stripped) || FORBIDDEN_SQL_RE.test(stripped)) {
    return { ok: false, status: 400, error: "read_only_select_required" };
  }
  // Extract referenced FROM/JOIN tables (ignoring CTE names declared in WITH)
  const cteNames = new Set([...stripped.matchAll(/\b([a-zA-Z_][a-zA-Z0-9_]*)\s+AS\s*\(/gi)].map((m) => m[1].toLowerCase()));
  const tableRefs = [...stripped.matchAll(/\b(?:FROM|JOIN)\s+([a-zA-Z_][a-zA-Z0-9_]*)/gi)].map((m) => m[1].toLowerCase());
  if (!tableRefs.length) return { ok: false, status: 400, error: "missing_table_reference" };
  for (const t of tableRefs) {
    if (!ALLOWED_SQL_TABLES.has(t) && !cteNames.has(t)) {
      return { ok: false, status: 400, error: `table_not_allowed:${t}` };
    }
  }
  const safeSql = /\bLIMIT\s+\d+/i.test(stripped) ? `SELECT * FROM (${stripped}) LIMIT 200` : `${stripped} LIMIT 200`;
  try {
    const t0 = performance.now();
    const res = await env.TELEMETRY_DB.prepare(safeSql).bind().all();
    const rows = (res?.results || []).slice(0, 200);
    return { ok: true, rowCount: rows.length, ms: Number((performance.now() - t0).toFixed(2)), rows };
  } catch (e) {
    return { ok: false, status: 400, error: String(e?.message || e).slice(0, 160) };
  }
}
