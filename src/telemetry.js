// zanalytics v9.0 — First-Party Product Telemetry & Dual-Track Identity Engine
import { CFG, SITE_BY_ID } from "./generated.js";
import { ENC, RateLimiter, SWRStore, edgeCacheRead, edgeCacheWrite } from "./cache.js";
import { constantTimeEqual, sha256Bytes } from "./auth.js";
import { isOwnedHostname } from "./probes.js";

const VALID_PLATFORMS = new Set(["web", "miniprogram", "desktop", "extension", "api"]);
const VALID_DEVICES = new Set(["desktop", "mobile", "tablet"]);
const BOT_UA_RE = /bot|crawler|spider|slurp|headless|lighthouse|pingdom|uptimerobot|curl\/|wget\/|python-requests/i;
const SAFE_EVENT_RE = /^[$a-zA-Z0-9_.:-]{1,48}$/;
const SAFE_AID_RE = /^[a-zA-Z0-9_-]{4,48}$/;

const telLimiter = new RateLimiter(60_000, 120, 1024);
const hashKeyCache = new Map();
const visitorLru = new Map(); // (ym|salt|pid|ip|ua) -> 16-char hex
const aliasLru = new Map();   // aliasId -> canonical person_id
const dbCacheMap = new WeakMap();
const prodDbState = { swr: new SWRStore(256), hasRollups: null, hasV9: null, epoch: 1 };

export function getTelemetryDbState(db) {
  if (db && db.constructor && db.constructor !== Object) return prodDbState;
  let s = dbCacheMap.get(db);
  if (!s) { s = { swr: new SWRStore(256), hasRollups: null, hasV9: null, epoch: 1 }; dbCacheMap.set(db, s); }
  return s;
}

export async function detectRollups(db) {
  const st = getTelemetryDbState(db);
  if (st.hasRollups !== null) return st.hasRollups;
  try {
    const row = await db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='telemetry_rollup_hourly' LIMIT 1").bind().first();
    st.hasRollups = Boolean(row && row.ok === 1);
  } catch { st.hasRollups = false; }
  return st.hasRollups;
}

export async function detectV9Schema(db) {
  const st = getTelemetryDbState(db);
  if (st.hasV9 !== null) return st.hasV9;
  try {
    const row = await db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='telemetry_persons' LIMIT 1").bind().first();
    st.hasV9 = Boolean(row && row.ok === 1);
  } catch { st.hasV9 = false; }
  return st.hasV9;
}

export function resolveIdentityNamespace(projectId) {
  const site = SITE_BY_ID[projectId];
  const raw = String(site?.identityNamespace || "").trim();
  if (!raw || raw === "global") return "global";
  if (raw === "isolated") return projectId;
  return raw.slice(0, 48);
}

export async function computeIdentifiedPersonId(ns, userId) {
  const bytes = await sha256Bytes(`${ns || "global"}:${String(userId || "").trim()}`);
  let hex = "";
  for (let i = 0; i < 8; i++) hex += bytes[i].toString(16).padStart(2, "0");
  return `u:${hex}`;
}

export async function verifyIdentifySignature(env, ns, userId, sig) {
  if (String(env?.REQUIRE_SIGNED_IDENTIFY || "") !== "1") return true;
  const secret = String(env?.IDENTIFY_SIGNING_SECRET || "").trim();
  if (!secret || !sig) return false;
  const key = await crypto.subtle.importKey("raw", ENC.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const bytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, ENC.encode(`${ns || "global"}:${String(userId || "").trim()}`)));
  let expected = "";
  for (let i = 0; i < bytes.length; i++) expected += bytes[i].toString(16).padStart(2, "0");
  return constantTimeEqual(String(sig).trim().toLowerCase(), expected);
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

function sanitizeTraits(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (count >= 20) break;
    const ck = String(k || "").trim().replace(/[^a-zA-Z0-9_.-]/g, "").slice(0, 40);
    if (!ck) continue;
    if (typeof v === "string") out[ck] = v.slice(0, 160);
    else if (typeof v === "number" && Number.isFinite(v)) out[ck] = v;
    else if (typeof v === "boolean") out[ck] = v;
    else continue;
    count++;
  }
  const s = JSON.stringify(out);
  return count > 0 && s.length <= 2048 ? out : null;
}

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
  const rawAid = String(raw.aid || raw.anon_id || "").trim();
  const aid = SAFE_AID_RE.test(rawAid) ? rawAid : "";
  const userId = String(raw.user_id || raw.userId || "").trim().slice(0, 128);
  const userSig = String(raw.user_sig || raw.userSig || "").trim().slice(0, 128);
  const traits = sanitizeTraits(raw.traits);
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
    aid, userId, userSig, traits,
    platform: VALID_PLATFORMS.has(rawPlat) ? rawPlat : "web",
    country: String(raw.country || fallbackCountry || "").trim().toUpperCase().slice(0, 8),
    device: VALID_DEVICES.has(rawDev) ? rawDev : inferDevice(fallbackUa),
    durationMs: Number.isFinite(durRaw) && durRaw > 0 ? Math.min(1800000, Math.round(durRaw)) : 0,
    propsJson,
  };
}

async function lookupAlias(db, aliasId) {
  if (aliasLru.has(aliasId)) return aliasLru.get(aliasId);
  try {
    const row = await db.prepare("SELECT person_id FROM telemetry_aliases WHERE alias_id = ? LIMIT 1").bind(aliasId).first();
    if (row?.person_id) {
      if (aliasLru.size >= 4096) aliasLru.delete(aliasLru.keys().next().value);
      aliasLru.set(aliasId, row.person_id);
      return row.person_id;
    }
  } catch {}
  return "";
}

function mergeJsonArray(existingStr, addVal) {
  let arr = [];
  try { const p = JSON.parse(existingStr || "[]"); if (Array.isArray(p)) arr = p; } catch {}
  if (addVal && !arr.includes(addVal)) arr.push(addVal);
  return JSON.stringify(arr.slice(0, 40));
}

function mergeTraitsJson(existingStr, patchObj) {
  let base = {};
  try { const p = JSON.parse(existingStr || "{}"); if (p && typeof p === "object" && !Array.isArray(p)) base = p; } catch {}
  if (patchObj && typeof patchObj === "object") Object.assign(base, patchObj);
  const s = JSON.stringify(base);
  return s.length <= 2048 ? s : existingStr || "{}";
}

async function stitchAnonymousHistory(db, aliasId, canonicalPid) {
  try {
    const [anonP, canonP] = await Promise.all([
      db.prepare("SELECT * FROM telemetry_persons WHERE person_id = ? LIMIT 1").bind(aliasId).first(),
      db.prepare("SELECT * FROM telemetry_persons WHERE person_id = ? LIMIT 1").bind(canonicalPid).first(),
    ]);
    const stmts = [
      db.prepare("UPDATE telemetry_events SET person_id = ? WHERE person_id = ?").bind(canonicalPid, aliasId),
    ];
    // Merge user_daily rows safely (upsert summed metrics, then remove superseded alias rows)
    const dailyRows = (await db.prepare("SELECT * FROM telemetry_user_daily WHERE person_id = ?").bind(aliasId).all())?.results || [];
    for (const r of dailyRows) {
      stmts.push(db.prepare(
        `INSERT INTO telemetry_user_daily (project_id, day, person_id, pageviews, custom_events, sessions, duration_ms_sum, first_ts, last_ts)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id, day, person_id) DO UPDATE SET
           pageviews=pageviews+excluded.pageviews, custom_events=custom_events+excluded.custom_events,
           sessions=sessions+excluded.sessions, duration_ms_sum=duration_ms_sum+excluded.duration_ms_sum,
           first_ts=MIN(first_ts, excluded.first_ts), last_ts=MAX(last_ts, excluded.last_ts)`
      ).bind(r.project_id, r.day, canonicalPid, +r.pageviews || 0, +r.custom_events || 0, +r.sessions || 0, +r.duration_ms_sum || 0, +r.first_ts || 0, +r.last_ts || 0));
    }
    stmts.push(db.prepare("DELETE FROM telemetry_user_daily WHERE person_id = ?").bind(aliasId));
    if (anonP && canonP) {
      let projSet = new Set();
      try { JSON.parse(canonP.projects_json || "[]").forEach((x) => projSet.add(x)); } catch {}
      try { JSON.parse(anonP.projects_json || "[]").forEach((x) => projSet.add(x)); } catch {}
      const mergedTraits = mergeTraitsJson(anonP.traits_json, (() => { try { return JSON.parse(canonP.traits_json || "{}"); } catch { return {}; } })());
      stmts.push(db.prepare(
        `UPDATE telemetry_persons SET
          first_seen_ts = MIN(first_seen_ts, ?),
          last_seen_ts = MAX(last_seen_ts, ?),
          first_project = CASE WHEN ? < first_seen_ts AND ? != '' THEN ? ELSE first_project END,
          first_referrer = CASE WHEN first_referrer = '' THEN ? ELSE first_referrer END,
          first_utm_source = CASE WHEN first_utm_source = '' THEN ? ELSE first_utm_source END,
          first_utm_medium = CASE WHEN first_utm_medium = '' THEN ? ELSE first_utm_medium END,
          first_utm_campaign = CASE WHEN first_utm_campaign = '' THEN ? ELSE first_utm_campaign END,
          projects_json = ?,
          traits_json = ?,
          total_events = total_events + ?,
          total_pageviews = total_pageviews + ?,
          total_sessions = total_sessions + ?
         WHERE person_id = ?`
      ).bind(
        +anonP.first_seen_ts, +anonP.last_seen_ts,
        +anonP.first_seen_ts, anonP.first_project || "", anonP.first_project || "",
        anonP.first_referrer || "", anonP.first_utm_source || "", anonP.first_utm_medium || "", anonP.first_utm_campaign || "",
        JSON.stringify([...projSet].slice(0, 40)), mergedTraits,
        +anonP.total_events || 0, +anonP.total_pageviews || 0, +anonP.total_sessions || 0,
        canonicalPid
      ));
      stmts.push(db.prepare("DELETE FROM telemetry_persons WHERE person_id = ?").bind(aliasId));
    }
    await db.batch(stmts);
    // Refresh accurate active_days count after merge
    await db.prepare(
      "UPDATE telemetry_persons SET active_days = MAX(1, (SELECT COUNT(DISTINCT day) FROM telemetry_user_daily WHERE person_id = ?)) WHERE person_id = ?"
    ).bind(canonicalPid, canonicalPid).run();
  } catch {}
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

  // Validate optional signed $identify before writing any event in the batch
  for (const ev of valid) {
    if (ev.userId || ev.event === "$identify") {
      const ns = resolveIdentityNamespace(ev.projectId);
      if (!(await verifyIdentifySignature(env, ns, ev.userId, ev.userSig))) {
        return Response.json({ ok: false, error: "invalid_identify_signature" }, { status: 403, headers: cors });
      }
    }
  }

  const db = env.TELEMETRY_DB;
  const nowDate = new Date(), ts = Math.floor(nowDate.getTime() / 1000);
  const bucketHour = Math.floor(ts / 3600) * 3600, day = nowDate.toISOString().slice(0, 10);
  const [hasRollups, hasV9] = await Promise.all([detectRollups(db), detectV9Schema(db)]);

  const stmts = [];
  const rawSql = hasV9
    ? "INSERT INTO telemetry_events (project_id, event, path, referrer_host, utm_source, utm_medium, utm_campaign, visitor_hash, session_id, platform, country, device, duration_ms, props_json, ts, person_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    : "INSERT INTO telemetry_events (project_id, event, path, referrer_host, utm_source, utm_medium, utm_campaign, visitor_hash, session_id, platform, country, device, duration_ms, props_json, ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";

  const hourlyAgg = new Map(), dimAgg = new Map(), dailyAgg = new Map(), personAgg = new Map();
  const stitchCandidates = []; // { aliasId, canonicalPid }

  for (const ev of valid) {
    const vh = await computeVisitorHash(env, ev.projectId, ip, ua, nowDate);
    const ns = resolveIdentityNamespace(ev.projectId);
    const aliasId = ev.aid ? (ns === "global" ? `a:${ev.aid}` : `a:${ns}:${ev.aid}`) : "";
    let personId = `h:${vh}`;
    if (hasV9) {
      if (ev.userId) {
        personId = await computeIdentifiedPersonId(ns, ev.userId);
        if (aliasId) stitchCandidates.push({ aliasId, canonicalPid: personId });
      } else if (aliasId) {
        personId = (await lookupAlias(db, aliasId)) || aliasId;
      }
    }

    const rawArgs = [
      ev.projectId, ev.event, ev.path, ev.referrerHost, ev.utmSource, ev.utmMedium, ev.utmCampaign,
      vh, ev.sessionId || vh, ev.platform, ev.country, ev.device, ev.durationMs, ev.propsJson, ts,
    ];
    if (hasV9) rawArgs.push(personId);
    stmts.push(db.prepare(rawSql).bind(...rawArgs));

    if (hasRollups) {
      const hk = `${ev.projectId}|${bucketHour}`;
      const h = hourlyAgg.get(hk) || { pid: ev.projectId, pv: 0, ce: 0, lc: 0, dur: 0 };
      if (ev.event === "pageview") h.pv++;
      else if (ev.event === "leave") { if (ev.durationMs > 0) { h.lc++; h.dur += ev.durationMs; } }
      else if (ev.event !== "$identify") h.ce++;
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
      } else if (ev.event !== "leave" && ev.event !== "$identify") {
        addDim("event", ev.event);
      }
      addDim("platform", ev.platform);
      if (ev.country) addDim("country", ev.country);
    }

    if (hasV9) {
      const uk = `${ev.projectId}|${day}|${personId}`;
      const ud = dailyAgg.get(uk) || { pid: ev.projectId, personId, pv: 0, ce: 0, sess: new Set(), dur: 0 };
      if (ev.event === "pageview") ud.pv++;
      else if (ev.event === "leave") ud.dur += ev.durationMs;
      else if (ev.event !== "$identify") ud.ce++;
      ud.sess.add(ev.sessionId || vh);
      dailyAgg.set(uk, ud);

      const pRec = personAgg.get(personId) || {
        personId, externalUserId: "", isIdentified: 0, project: ev.projectId, projects: new Set(),
        ref: "", utmS: "", utmM: "", utmC: "", country: "", device: ev.device, platform: ev.platform,
        traits: null, evCount: 0, pvCount: 0, sess: new Set(),
      };
      if (ev.userId) { pRec.externalUserId = ev.userId; pRec.isIdentified = 1; }
      pRec.project = ev.projectId;
      pRec.projects.add(ev.projectId);
      if (!pRec.ref && ev.referrerHost) pRec.ref = ev.referrerHost;
      if (!pRec.utmS && ev.utmSource) { pRec.utmS = ev.utmSource; pRec.utmM = ev.utmMedium; pRec.utmC = ev.utmCampaign; }
      if (ev.country) pRec.country = ev.country;
      if (ev.traits) pRec.traits = { ...(pRec.traits || {}), ...ev.traits };
      pRec.evCount += 1;
      if (ev.event === "pageview") pRec.pvCount += 1;
      pRec.sess.add(ev.sessionId || vh);
      personAgg.set(personId, pRec);
    }
  }

  if (hasRollups) {
    const hSql = "INSERT INTO telemetry_rollup_hourly (project_id, bucket_hour, pageviews, custom_events, leave_count, duration_ms_sum, last_ts) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(project_id, bucket_hour) DO UPDATE SET pageviews=pageviews+excluded.pageviews, custom_events=custom_events+excluded.custom_events, leave_count=leave_count+excluded.leave_count, duration_ms_sum=duration_ms_sum+excluded.duration_ms_sum, last_ts=MAX(last_ts, excluded.last_ts)";
    for (const h of hourlyAgg.values()) stmts.push(db.prepare(hSql).bind(h.pid, bucketHour, h.pv, h.ce, h.lc, h.dur, ts));
    const dSql = "INSERT INTO telemetry_rollup_dims (project_id, day, dim_type, dim_key, hits, duration_ms_sum, leave_count) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(project_id, day, dim_type, dim_key) DO UPDATE SET hits=hits+excluded.hits, duration_ms_sum=duration_ms_sum+excluded.duration_ms_sum, leave_count=leave_count+excluded.leave_count";
    for (const d of dimAgg.values()) stmts.push(db.prepare(dSql).bind(d.pid, day, d.type, d.key, d.hits, d.dur, d.lc));
  }

  if (hasV9) {
    const udSql = `INSERT INTO telemetry_user_daily (project_id, day, person_id, pageviews, custom_events, sessions, duration_ms_sum, first_ts, last_ts)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(project_id, day, person_id) DO UPDATE SET
        pageviews=pageviews+excluded.pageviews, custom_events=custom_events+excluded.custom_events,
        sessions=sessions+excluded.sessions, duration_ms_sum=duration_ms_sum+excluded.duration_ms_sum,
        last_ts=MAX(last_ts, excluded.last_ts)`;
    for (const u of dailyAgg.values()) {
      stmts.push(db.prepare(udSql).bind(u.pid, day, u.personId, u.pv, u.ce, u.sess.size, u.dur, ts, ts));
    }

    // Read existing projects_json / traits_json for persons in this small batch so merges stay accurate
    for (const pr of personAgg.values()) {
      let existing = null;
      try { existing = await db.prepare("SELECT projects_json, traits_json, last_seen_ts FROM telemetry_persons WHERE person_id = ? LIMIT 1").bind(pr.personId).first(); } catch {}
      let projJson = existing?.projects_json || "[]";
      for (const pj of pr.projects) projJson = mergeJsonArray(projJson, pj);
      const traitsJson = mergeTraitsJson(existing?.traits_json || "{}", pr.traits);
      const prevDay = existing?.last_seen_ts ? new Date(+existing.last_seen_ts * 1000).toISOString().slice(0, 10) : "";
      const dayInc = prevDay && prevDay !== day ? 1 : 0;
      stmts.push(db.prepare(
        `INSERT INTO telemetry_persons
          (person_id, external_user_id, is_identified, first_seen_ts, last_seen_ts, first_project, last_project,
           first_referrer, first_utm_source, first_utm_medium, first_utm_campaign, country, device, platform,
           projects_json, traits_json, total_events, total_pageviews, total_sessions, active_days)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
         ON CONFLICT(person_id) DO UPDATE SET
           external_user_id = CASE WHEN excluded.external_user_id != '' THEN excluded.external_user_id ELSE external_user_id END,
           is_identified = MAX(is_identified, excluded.is_identified),
           last_seen_ts = MAX(last_seen_ts, excluded.last_seen_ts),
           last_project = excluded.last_project,
           first_referrer = CASE WHEN first_referrer = '' THEN excluded.first_referrer ELSE first_referrer END,
           first_utm_source = CASE WHEN first_utm_source = '' THEN excluded.first_utm_source ELSE first_utm_source END,
           first_utm_medium = CASE WHEN first_utm_medium = '' THEN excluded.first_utm_medium ELSE first_utm_medium END,
           first_utm_campaign = CASE WHEN first_utm_campaign = '' THEN excluded.first_utm_campaign ELSE first_utm_campaign END,
           country = CASE WHEN excluded.country != '' THEN excluded.country ELSE country END,
           device = excluded.device,
           platform = excluded.platform,
           projects_json = excluded.projects_json,
           traits_json = excluded.traits_json,
           total_events = total_events + excluded.total_events,
           total_pageviews = total_pageviews + excluded.total_pageviews,
           total_sessions = total_sessions + excluded.total_sessions,
           active_days = active_days + ?`
      ).bind(
        pr.personId, pr.externalUserId, pr.isIdentified, ts, ts, pr.project, pr.project,
        pr.ref, pr.utmS, pr.utmM, pr.utmC, pr.country, pr.device, pr.platform,
        projJson, traitsJson, pr.evCount, pr.pvCount, pr.sess.size, dayInc
      ));
    }
  }

  const dbSt = getTelemetryDbState(db);
  dbSt.epoch += 1;
  dbSt.swr.invalidate();

  const finishWork = async () => {
    await db.batch(stmts).catch(() => null);
    if (hasV9 && stitchCandidates.length) {
      const seen = new Set();
      for (const { aliasId, canonicalPid } of stitchCandidates) {
        if (seen.has(aliasId)) continue;
        seen.add(aliasId);
        // First-claim wins! DO NOTHING prevents shared-device hijack of an already-linked alias
        const res = await db.prepare("INSERT OR IGNORE INTO telemetry_aliases (alias_id, person_id, linked_ts) VALUES (?, ?, ?)").bind(aliasId, canonicalPid, ts).run().catch(() => null);
        if ((res?.meta?.changes || 0) > 0) {
          aliasLru.set(aliasId, canonicalPid);
          await stitchAnonymousHistory(db, aliasId, canonicalPid);
        } else {
          // Ensure cache reflects the real existing owner
          const real = await db.prepare("SELECT person_id FROM telemetry_aliases WHERE alias_id = ? LIMIT 1").bind(aliasId).first().catch(() => null);
          if (real?.person_id) aliasLru.set(aliasId, real.person_id);
        }
      }
      dbSt.epoch += 1;
      dbSt.swr.invalidate();
    }
  };
  const wp = finishWork();
  if (ctx?.waitUntil) ctx.waitUntil(wp); else await wp;
  return new Response(null, { status: 204, headers: cors });
}

export async function queryProjectTelemetry(env, projectId, rawWin = "d7", opts = {}) {
  const win = ["today", "d7", "d30"].includes(rawWin) ? rawWin : "d7";
  if (!env?.TELEMETRY_DB) return { ok: true, available: false, reason: "telemetry_db_not_bound", win, projectId };
  const db = env.TELEMETRY_DB, dbSt = getTelemetryDbState(db);
  const cacheKey = `proj:${projectId}:${win}`;
  const edgeUrl = `https://cache.zanalytics.internal/tel/proj/${encodeURIComponent(projectId)}/${win}?e=${dbSt.epoch}`;

  const compute = async () => {
    if (!opts.bypassCache) {
      const l2 = await edgeCacheRead(edgeUrl);
      if (l2) return l2;
    }
    const nowSec = Math.floor(Date.now() / 1000), isHourly = win === "today", days = isHourly ? 1 : (win === "d30" ? 30 : 7);
    const sinceTs = nowSec - days * 86400, sinceDay = new Date(sinceTs * 1000).toISOString().slice(0, 10);
    const [hasRollups, hasV9] = await Promise.all([detectRollups(db), detectV9Schema(db)]);
    const idCol = hasV9 ? "person_id" : "visitor_hash";
    let data;

    if (hasRollups) {
      const bExpr = isHourly ? "strftime('%Y-%m-%dT%H:00', bucket_hour, 'unixepoch')" : "strftime('%Y-%m-%d', bucket_hour, 'unixepoch')";
      const [uniqR, bounceR, retR, seriesR, dimsR] = await Promise.all([
        hasV9 && !isHourly
          ? db.prepare("SELECT COUNT(DISTINCT person_id) AS uv, SUM(sessions) AS sessions FROM telemetry_user_daily WHERE project_id = ? AND day >= ?").bind(projectId, sinceDay).first()
          : db.prepare(`SELECT COUNT(DISTINCT ${idCol}) AS uv, COUNT(DISTINCT session_id) AS sessions FROM telemetry_events WHERE project_id = ? AND ts >= ?`).bind(projectId, sinceTs).first(),
        db.prepare("SELECT COUNT(*) AS total_sess, SUM(CASE WHEN pv = 1 THEN 1 ELSE 0 END) AS bounce_sess FROM (SELECT session_id, COUNT(*) AS pv FROM telemetry_events WHERE project_id = ? AND ts >= ? AND event = 'pageview' GROUP BY session_id)").bind(projectId, sinceTs).first(),
        hasV9 && !isHourly
          ? db.prepare("SELECT COUNT(*) AS ret_uv FROM (SELECT person_id FROM telemetry_user_daily WHERE project_id = ? AND day >= ? GROUP BY person_id HAVING COUNT(*) >= 2 OR SUM(sessions) >= 2)").bind(projectId, sinceDay).first()
          : db.prepare(`SELECT COUNT(*) AS ret_uv FROM (SELECT ${idCol} FROM telemetry_events WHERE project_id = ? AND ts >= ? GROUP BY ${idCol} HAVING COUNT(DISTINCT session_id) >= 2)`).bind(projectId, sinceTs).first(),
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
        db.prepare(`SELECT COUNT(DISTINCT ${idCol}) AS uv, COUNT(DISTINCT session_id) AS sessions, SUM(CASE WHEN event = 'pageview' THEN 1 ELSE 0 END) AS pageviews, SUM(CASE WHEN event NOT IN ('pageview', 'leave', '$identify') THEN 1 ELSE 0 END) AS custom_events, AVG(CASE WHEN event = 'leave' AND duration_ms > 0 THEN duration_ms END) AS avg_dur_ms FROM telemetry_events WHERE project_id = ? AND ts >= ?`).bind(projectId, sinceTs).first(),
        db.prepare("SELECT COUNT(*) AS total_sess, SUM(CASE WHEN pv = 1 THEN 1 ELSE 0 END) AS bounce_sess FROM (SELECT session_id, COUNT(*) AS pv FROM telemetry_events WHERE project_id = ? AND ts >= ? AND event = 'pageview' GROUP BY session_id)").bind(projectId, sinceTs).first(),
        db.prepare(`SELECT COUNT(*) AS ret_uv FROM (SELECT ${idCol} FROM telemetry_events WHERE project_id = ? AND ts >= ? GROUP BY ${idCol} HAVING COUNT(DISTINCT session_id) >= 2 OR COUNT(DISTINCT strftime('%Y-%m-%d', ts, 'unixepoch')) >= 2)`).bind(projectId, sinceTs).first(),
        db.prepare(`SELECT ${bExpr} AS bucket, COUNT(DISTINCT ${idCol}) AS uv, SUM(CASE WHEN event = 'pageview' THEN 1 ELSE 0 END) AS pageviews, SUM(CASE WHEN event NOT IN ('pageview', 'leave', '$identify') THEN 1 ELSE 0 END) AS events FROM telemetry_events WHERE project_id = ? AND ts >= ? GROUP BY bucket ORDER BY bucket ASC`).bind(projectId, sinceTs).all(),
        db.prepare(`SELECT referrer_host AS ref, COUNT(DISTINCT ${idCol}) AS uv, COUNT(*) AS pageviews FROM telemetry_events WHERE project_id = ? AND ts >= ? AND event = 'pageview' GROUP BY referrer_host ORDER BY uv DESC, pageviews DESC LIMIT 12`).bind(projectId, sinceTs).all(),
        db.prepare(`SELECT utm_source, utm_medium, utm_campaign, COUNT(DISTINCT ${idCol}) AS uv, COUNT(*) AS pageviews FROM telemetry_events WHERE project_id = ? AND ts >= ? AND event = 'pageview' AND utm_source != '' GROUP BY utm_source, utm_medium, utm_campaign ORDER BY uv DESC, pageviews DESC LIMIT 10`).bind(projectId, sinceTs).all(),
        db.prepare(`SELECT event, COUNT(DISTINCT ${idCol}) AS uv, COUNT(*) AS total FROM telemetry_events WHERE project_id = ? AND ts >= ? AND event NOT IN ('pageview', 'leave', '$identify') GROUP BY event ORDER BY total DESC LIMIT 12`).bind(projectId, sinceTs).all(),
        db.prepare(`SELECT path, COUNT(DISTINCT ${idCol}) AS uv, SUM(CASE WHEN event = 'pageview' THEN 1 ELSE 0 END) AS pageviews, AVG(CASE WHEN event = 'leave' AND duration_ms > 0 THEN duration_ms END) AS avg_dur_ms FROM telemetry_events WHERE project_id = ? AND ts >= ? AND event IN ('pageview', 'leave') GROUP BY path ORDER BY pageviews DESC, uv DESC LIMIT 15`).bind(projectId, sinceTs).all(),
        db.prepare(`SELECT platform, COUNT(DISTINCT ${idCol}) AS uv, COUNT(*) AS total FROM telemetry_events WHERE project_id = ? AND ts >= ? GROUP BY platform ORDER BY uv DESC`).bind(projectId, sinceTs).all(),
        db.prepare(`SELECT country, COUNT(DISTINCT ${idCol}) AS uv, COUNT(*) AS total FROM telemetry_events WHERE project_id = ? AND ts >= ? AND country != '' GROUP BY country ORDER BY uv DESC LIMIT 10`).bind(projectId, sinceTs).all(),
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
  const db = env.TELEMETRY_DB, dbSt = getTelemetryDbState(db);
  const cacheKey = `ov:${win}`;
  const edgeUrl = `https://cache.zanalytics.internal/tel/ov/${win}?e=${dbSt.epoch}`;

  const compute = async () => {
    if (!opts.bypassCache) {
      const l2 = await edgeCacheRead(edgeUrl);
      if (l2) return l2;
    }
    const nowSec = Math.floor(Date.now() / 1000), isHourly = win === "today", days = isHourly ? 1 : (win === "d30" ? 30 : 7);
    const sinceTs = nowSec - days * 86400, sinceDay = new Date(sinceTs * 1000).toISOString().slice(0, 10);
    const [hasRollups, hasV9] = await Promise.all([detectRollups(db), detectV9Schema(db)]);
    const idCol = hasV9 ? "person_id" : "visitor_hash";
    let data;

    if (hasRollups) {
      const bExpr = isHourly ? "strftime('%Y-%m-%dT%H:00', bucket_hour, 'unixepoch')" : "strftime('%Y-%m-%d', bucket_hour, 'unixepoch')";
      const [uniqR, seriesR, projR, dimsR] = await Promise.all([
        hasV9 && !isHourly
          ? db.prepare("SELECT COUNT(DISTINCT person_id) AS uv, SUM(sessions) AS sessions FROM telemetry_user_daily WHERE day >= ?").bind(sinceDay).first()
          : db.prepare(`SELECT COUNT(DISTINCT ${idCol}) AS uv, COUNT(DISTINCT session_id) AS sessions FROM telemetry_events WHERE ts >= ?`).bind(sinceTs).first(),
        db.prepare(`SELECT ${bExpr} AS bucket, SUM(pageviews) AS pageviews, SUM(custom_events) AS events FROM telemetry_rollup_hourly WHERE bucket_hour >= ? GROUP BY bucket ORDER BY bucket ASC`).bind(Math.floor(sinceTs / 3600) * 3600).all(),
        db.prepare("SELECT project_id, SUM(pageviews) AS pageviews, SUM(custom_events) AS custom_events, SUM(leave_count) AS lc, SUM(duration_ms_sum) AS dur, MAX(last_ts) AS last_ts FROM telemetry_rollup_hourly WHERE bucket_hour >= ? GROUP BY project_id ORDER BY pageviews DESC LIMIT 40").bind(Math.floor(sinceTs / 3600) * 3600).all(),
        db.prepare("SELECT dim_type, dim_key, project_id, SUM(hits) AS hits FROM telemetry_rollup_dims WHERE day >= ? AND dim_type IN ('ref','utm','event','platform') GROUP BY dim_type, dim_key, project_id ORDER BY hits DESC").bind(sinceDay).all(),
      ]);
      const projUvMap = new Map();
      if (hasV9 && !isHourly) {
        const pu = await db.prepare("SELECT project_id, COUNT(DISTINCT person_id) AS uv, SUM(sessions) AS sessions FROM telemetry_user_daily WHERE day >= ? GROUP BY project_id").bind(sinceDay).all().catch(() => null);
        for (const r of (pu?.results || [])) projUvMap.set(r.project_id, { uv: +r.uv || 0, sessions: +r.sessions || 0 });
      }
      let pageviews = 0, customEvents = 0, lcTot = 0, durTot = 0;
      const projects = (projR?.results || []).map((r) => {
        const pid = String(r.project_id || ""), meta = SITE_BY_ID[pid], uInfo = projUvMap.get(pid);
        const pv = +r.pageviews || 0, ce = +r.custom_events || 0, lc = +r.lc || 0, dur = +r.dur || 0;
        pageviews += pv; customEvents += ce; lcTot += lc; durTot += dur;
        return { projectId: pid, name: meta ? meta.name : pid, major: meta ? meta.major : "", url: meta ? meta.url : "", uv: uInfo ? uInfo.uv : pv, sessions: uInfo ? uInfo.sessions : pv, pageviews: pv, customEvents: ce, avgDurationSec: lc > 0 ? Math.round((dur / lc) / 1000) : 0, lastTs: +r.last_ts || 0 };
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
        db.prepare(`SELECT COUNT(DISTINCT ${idCol}) AS uv, COUNT(DISTINCT session_id) AS sessions, COUNT(DISTINCT project_id) AS active_projects, SUM(CASE WHEN event = 'pageview' THEN 1 ELSE 0 END) AS pageviews, SUM(CASE WHEN event NOT IN ('pageview', 'leave', '$identify') THEN 1 ELSE 0 END) AS custom_events, AVG(CASE WHEN event = 'leave' AND duration_ms > 0 THEN duration_ms END) AS avg_dur_ms FROM telemetry_events WHERE ts >= ?`).bind(sinceTs).first(),
        db.prepare(`SELECT ${bExpr} AS bucket, COUNT(DISTINCT ${idCol}) AS uv, SUM(CASE WHEN event = 'pageview' THEN 1 ELSE 0 END) AS pageviews, SUM(CASE WHEN event NOT IN ('pageview', 'leave', '$identify') THEN 1 ELSE 0 END) AS events FROM telemetry_events WHERE ts >= ? GROUP BY bucket ORDER BY bucket ASC`).bind(sinceTs).all(),
        db.prepare(`SELECT project_id, COUNT(DISTINCT ${idCol}) AS uv, COUNT(DISTINCT session_id) AS sessions, SUM(CASE WHEN event = 'pageview' THEN 1 ELSE 0 END) AS pageviews, SUM(CASE WHEN event NOT IN ('pageview', 'leave', '$identify') THEN 1 ELSE 0 END) AS custom_events, AVG(CASE WHEN event = 'leave' AND duration_ms > 0 THEN duration_ms END) AS avg_dur_ms, MAX(ts) AS last_ts FROM telemetry_events WHERE ts >= ? GROUP BY project_id ORDER BY uv DESC, pageviews DESC LIMIT 40`).bind(sinceTs).all(),
        db.prepare(`SELECT referrer_host AS ref, COUNT(DISTINCT ${idCol}) AS uv, COUNT(*) AS pageviews FROM telemetry_events WHERE ts >= ? AND event = 'pageview' GROUP BY referrer_host ORDER BY uv DESC, pageviews DESC LIMIT 15`).bind(sinceTs).all(),
        db.prepare(`SELECT utm_source, utm_medium, utm_campaign, COUNT(DISTINCT ${idCol}) AS uv, COUNT(*) AS pageviews FROM telemetry_events WHERE ts >= ? AND event = 'pageview' AND utm_source != '' GROUP BY utm_source, utm_medium, utm_campaign ORDER BY uv DESC, pageviews DESC LIMIT 12`).bind(sinceTs).all(),
        db.prepare(`SELECT event, project_id, COUNT(DISTINCT ${idCol}) AS uv, COUNT(*) AS total FROM telemetry_events WHERE ts >= ? AND event NOT IN ('pageview', 'leave', '$identify') GROUP BY event, project_id ORDER BY total DESC LIMIT 15`).bind(sinceTs).all(),
        db.prepare(`SELECT platform, COUNT(DISTINCT ${idCol}) AS uv, COUNT(*) AS total FROM telemetry_events WHERE ts >= ? GROUP BY platform ORDER BY uv DESC`).bind(sinceTs).all(),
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
  const db = env.TELEMETRY_DB, nowSec = Math.floor(Date.now() / 1000);
  const cut90 = nowSec - 90 * 86400, cut180 = nowSec - 180 * 86400, cut365 = nowSec - 365 * 86400;
  const res = await db.prepare("DELETE FROM telemetry_events WHERE ts < ?").bind(cut90).run();
  if (await detectRollups(db)) {
    const cut180Day = new Date(cut180 * 1000).toISOString().slice(0, 10);
    await db.batch([
      db.prepare("DELETE FROM telemetry_rollup_hourly WHERE bucket_hour < ?").bind(Math.floor(cut180 / 3600) * 3600),
      db.prepare("DELETE FROM telemetry_rollup_dims WHERE day < ?").bind(cut180Day),
    ]).catch(() => {});
  }
  if (await detectV9Schema(db)) {
    const cut365Day = new Date(cut365 * 1000).toISOString().slice(0, 10);
    await db.batch([
      db.prepare("DELETE FROM telemetry_user_daily WHERE day < ?").bind(cut365Day),
      db.prepare("DELETE FROM telemetry_persons WHERE last_seen_ts < ?").bind(cut365),
      db.prepare("DELETE FROM telemetry_aliases WHERE linked_ts < ? AND person_id NOT IN (SELECT person_id FROM telemetry_persons)").bind(cut365),
    ]).catch(() => {});
  }
  return Number(res?.meta?.changes) || 0;
}
