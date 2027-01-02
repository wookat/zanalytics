// zanalytics v10.0 — Reproducible Performance & Product Analytics Benchmark (50,000 real SQLite rows)
import { DatabaseSync } from "node:sqlite";
import { performance } from "node:perf_hooks";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const workerMod = await import(pathToFileURL(path.join(ROOT, "worker.js")).href);
const cfgFile = existsSync(path.join(ROOT, "config/studio.json")) ? path.join(ROOT, "config/studio.json") : path.join(ROOT, "config.example.json");
const activeCfg = JSON.parse(readFileSync(cfgFile, "utf8"));
const siteIds = (activeCfg.sites || []).map((s) => s.id).filter(Boolean);
const primaryProj = activeCfg.brand?.defaultProjectId || siteIds[0] || "main-site";
const primaryOrigin = (activeCfg.brand?.ingestOrigin || "https://example.com").replace(/\/+$/, "");
const dashOrigin = (activeCfg.brand?.canonicalOrigin || "https://analytics.example.com").replace(/\/+$/, "");

const db = new DatabaseSync(":memory:");
db.exec(readFileSync(path.join(ROOT, "migrations/0001_telemetry.sql"), "utf8"));
db.exec(readFileSync(path.join(ROOT, "migrations/0002_rollups.sql"), "utf8"));

const nowSec = Math.floor(Date.now() / 1000);
const projects = [primaryProj, ...siteIds.filter((id) => id !== primaryProj)].slice(0, 8);
while (projects.length < 8) projects.push(`proj-${projects.length + 1}`);
const paths = ["/", "/pricing", "/docs", "/app", "/zh/", "/en/", "/practice", "/resume"];
const refs = ["", "google.com", "github.com", "bing.com", "zhihu.com", "x.com"];
const platforms = ["web", "web", "web", "miniprogram", "desktop", "extension"];
const countries = ["CN", "US", "SG", "JP", "GB", "DE", "HK", "TW"];

const insert = db.prepare(`INSERT INTO telemetry_events
  (project_id, event, path, referrer_host, utm_source, utm_medium, utm_campaign, visitor_hash, session_id, platform, country, device, duration_ms, props_json, ts)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?)`);

db.exec("BEGIN");
const N = 50000;
for (let i = 0; i < N; i++) {
  const pid = projects[i % projects.length];
  const ev = i % 10 === 0 ? "leave" : (i % 15 === 0 ? "cta_click" : "pageview");
  const utmS = i % 7 === 0 ? "github" : "";
  insert.run(
    pid, ev, paths[i % paths.length], refs[i % refs.length], utmS, utmS ? "social" : "", utmS ? "launch" : "",
    "v" + (i % 4000), "s" + (i % 9000), platforms[i % platforms.length], countries[i % countries.length],
    i % 3 === 0 ? "mobile" : "desktop", ev === "leave" ? (2000 + (i % 45) * 1000) : 0, nowSec - (i % (30 * 86400))
  );
}
db.exec(readFileSync(path.join(ROOT, "migrations/0002_rollups.sql"), "utf8"));
db.exec(readFileSync(path.join(ROOT, "migrations/0003_product_analytics.sql"), "utf8"));
db.exec("COMMIT");

let queryCount = 0;
const d1Adapter = {
  prepare(sql) {
    const stmt = db.prepare(sql);
    return {
      bind(...args) {
        return {
          _stmt: stmt, _args: args,
          async first() { queryCount++; return stmt.get(...args) || null; },
          async all() { queryCount++; return { results: stmt.all(...args) }; },
          async run() { queryCount++; return { meta: { changes: stmt.run(...args).changes } }; },
        };
      },
    };
  },
  async batch(stmts) {
    const out = [];
    for (const s of stmts) { queryCount++; out.push({ results: s._stmt.all(...s._args) }); }
    return out;
  },
};

const env = { TELEMETRY_DB: d1Adapter, REQUIRE_ACCESS: "0" };
const measure = async (n, fn) => { const t0 = performance.now(); for (let i = 0; i < n; i++) await fn(i); return (performance.now() - t0) / n; };

// Warm schema detection once
await workerMod.queryTelemetryOverview(env, "d30", { bypassCache: true });

// 1. Project & Overview Telemetry (cold rollup vs hot L1)
queryCount = 0;
const projColdMs = await measure(10, async () => { const r = await workerMod.queryProjectTelemetry(env, primaryProj, "d30", { bypassCache: true }); if (!r.ok || r.engine !== "rollup") throw new Error("proj rollup"); });
const projColdQ = queryCount / 10;
await workerMod.queryProjectTelemetry(env, primaryProj, "d30");
const projHotMs = await measure(2000, () => workerMod.queryProjectTelemetry(env, primaryProj, "d30"));

queryCount = 0;
const ovColdMs = await measure(10, async () => { const r = await workerMod.queryTelemetryOverview(env, "d30", { bypassCache: true }); if (!r.ok || r.engine !== "rollup") throw new Error("ov rollup"); });
const ovColdQ = queryCount / 10;
await workerMod.queryTelemetryOverview(env, "d30");
const ovHotMs = await measure(2000, () => workerMod.queryTelemetryOverview(env, "d30"));

// 2. v10 Product Analytics Engines (cold vs L1 SWR hot): Retention, 3-Step Funnel, Cohort Eval, Events, Anomalies
const retColdMs = await measure(5, async () => { const r = await workerMod.queryRetentionAndLifecycle(env, primaryProj, "day", "", { bypassCache: true }); if (!r.ok || !r.available) throw new Error("ret"); });
await workerMod.queryRetentionAndLifecycle(env, primaryProj, "day", "");
const retHotMs = await measure(2000, () => workerMod.queryRetentionAndLifecycle(env, primaryProj, "day", ""));

const funnelSpec = { projectId: primaryProj, win: "d30", steps: [{ label: "Home", event: "pageview", pathPrefix: "/" }, { label: "CTA", event: "cta_click" }, { label: "Leave", event: "leave" }] };
const funColdMs = await measure(5, async () => { const f = await workerMod.runFunnelAnalysis(env, funnelSpec, null, { bypassCache: true }); if (!f.ok) throw new Error("funnel"); });
await workerMod.runFunnelAnalysis(env, funnelSpec);
const funHotMs = await measure(2000, () => workerMod.runFunnelAnalysis(env, funnelSpec));

const cohColdMs = await measure(5, async () => { const c = await workerMod.evaluateCohort(env, "returning-power", { projectId: primaryProj, bypassCache: true }); if (!c.ok) throw new Error("cohort"); });
await workerMod.evaluateCohort(env, "returning-power", { projectId: primaryProj });
const cohHotMs = await measure(2000, () => workerMod.evaluateCohort(env, "returning-power", { projectId: primaryProj }));

const evColdMs = await measure(5, () => workerMod.queryEventsExplorer(env, { projectId: primaryProj, win: "d30", bypassCache: true }));
await workerMod.queryEventsExplorer(env, { projectId: primaryProj, win: "d30" });
const evHotMs = await measure(2000, () => workerMod.queryEventsExplorer(env, { projectId: primaryProj, win: "d30" }));

const anomColdMs = await measure(5, () => workerMod.detectAnomalies(env, { projectId: primaryProj, win: "d7", bypassCache: true }));
await workerMod.detectAnomalies(env, { projectId: primaryProj, win: "d7" });
const anomHotMs = await measure(2000, () => workerMod.detectAnomalies(env, { projectId: primaryProj, win: "d7" }));

// 3. End-to-End HTTP Pre-Serialized L1 SWR + Weak ETag 304 on /api/retention.json
const retReqUrl = `${dashOrigin}/api/retention.json?id=${encodeURIComponent(primaryProj)}&unit=day`;
const rHttpWarm = await workerMod.default.fetch(new Request(retReqUrl), env);
const retEtag = rHttpWarm.headers.get("etag");
const httpRetWarmMs = await measure(500, async () => { const r = await workerMod.default.fetch(new Request(retReqUrl), env); await r.text(); });
const httpRet304Ms = await measure(1000, async () => { const r = await workerMod.default.fetch(new Request(retReqUrl, { headers: { "if-none-match": retEtag } }), env); if (r.status !== 304) throw new Error("304"); });

// 4. Visitor Hash LRU & 200-Event Ingest
const enc = new TextEncoder(), nowDate = new Date(), ym = nowDate.toISOString().slice(0, 7);
const t0h = performance.now();
for (let i = 0; i < 2000; i++) {
  const buf = await crypto.subtle.digest("SHA-256", enc.encode(`${ym}:bench_secret:${primaryProj}:203.0.113.${i % 50}:Mozilla/5.0 Chrome/134`));
  Array.from(new Uint8Array(buf).slice(0, 8)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
const hashUncachedMs = performance.now() - t0h;
const ingestEnv = { TELEMETRY_DB: { prepare: () => ({ bind: (...a) => ({ _a: a, first: async () => null, all: async () => ({ results: [] }) }) }), batch: async () => [] }, EMERGENCY_TOKEN: "bench_secret_0123456789abcdef" };
const t0hc = performance.now();
for (let i = 0; i < 2000; i++) await workerMod.computeVisitorHash(ingestEnv, primaryProj, "203.0.113." + (i % 50), "Mozilla/5.0 Chrome/134", nowDate);
const hashCachedMs = performance.now() - t0hc;

const t0i = performance.now();
for (let i = 0; i < 200; i++) {
  const req = new Request(`${primaryOrigin}/z/e`, { method: "POST", headers: { origin: primaryOrigin, "user-agent": "Mozilla/5.0 Chrome/134", "cf-connecting-ip": "203.0.113." + (i % 20), "cf-ipcountry": "SG", "content-type": "text/plain" }, body: JSON.stringify({ project: primaryProj, event: "pageview", path: "/" }) });
  if ((await workerMod.ingestTelemetryEvents(req, ingestEnv, { waitUntil: () => {} })).status !== 204) throw new Error("ingest");
}
const ingestTotalMs = performance.now() - t0i;

// 5. Pre-Compiled Split-Cache SSR HTML Render & Static Asset 304
const kvMap = new Map([["probe:v31:last_report", JSON.stringify({ version: "10.0", checkedAt: new Date().toISOString(), utcDate: "2027-01-02", dayIndex: 1, total: 1, passed: 1, failedCount: 0, avgMs: 40, p50Ms: 40, p95Ms: 40, maxMs: 40, ok: true, failed: [], results: [{ id: "root", group: "infra_core", label: "Root", url: `${primaryOrigin}/`, tier: "root", ok: true, status: 200, ms: 40 }] })]]);
let kvGets = 0;
const ssrEnv = { REQUIRE_ACCESS: "0", STATE: { get: async (k) => { kvGets++; return kvMap.get(k) ?? null; }, put: async (k, v) => kvMap.set(k, v) }, TELEMETRY_DB: d1Adapter };
await workerMod.default.fetch(new Request(`${dashOrigin}/`), ssrEnv);
kvGets = 0;
let htmlBytes = 0;
const ssrMs = await measure(200, async () => { const r = await workerMod.default.fetch(new Request(`${dashOrigin}/`), ssrEnv); htmlBytes = Buffer.byteLength(await r.text(), "utf8"); });
const rAsset1 = await workerMod.default.fetch(new Request(`${dashOrigin}/assets/app.js?v=100`), ssrEnv);
const rAsset304 = await workerMod.default.fetch(new Request(`${dashOrigin}/assets/app.js?v=100`, { headers: { "if-none-match": rAsset1.headers.get("etag") } }), ssrEnv);

const fmtX = (a, b) => Math.round(a / Math.max(0.0001, b)).toLocaleString("en-US") + "x";
console.log(JSON.stringify({
  version: "10.0",
  rowsInSqlite: N,
  projectTelemetry_d30: { coldRollup_ms: +projColdMs.toFixed(2), coldQueries: projColdQ, hotL1_ms: +projHotMs.toFixed(4), vsV7Baseline_30ms: fmtX(30.33, projHotMs) },
  telemetryOverview_d30: { coldRollup_ms: +ovColdMs.toFixed(2), coldQueries: ovColdQ, hotL1_ms: +ovHotMs.toFixed(4), vsV7Baseline_147ms: fmtX(147.3, ovHotMs) },
  retention_d30: { cold_ms: +retColdMs.toFixed(2), hotL1_ms: +retHotMs.toFixed(4), speedup: fmtX(retColdMs, retHotMs) },
  funnel_3step_d30: { cold_ms: +funColdMs.toFixed(2), hotL1_ms: +funHotMs.toFixed(4), speedup: fmtX(funColdMs, funHotMs) },
  cohort_eval: { cold_ms: +cohColdMs.toFixed(2), hotL1_ms: +cohHotMs.toFixed(4), speedup: fmtX(cohColdMs, cohHotMs) },
  events_explorer_d30: { cold_ms: +evColdMs.toFixed(2), hotL1_ms: +evHotMs.toFixed(4), speedup: fmtX(evColdMs, evHotMs) },
  anomalies_d7: { cold_ms: +anomColdMs.toFixed(2), hotL1_ms: +anomHotMs.toFixed(4), speedup: fmtX(anomColdMs, anomHotMs) },
  http_retention_e2e: { warmPreSerialized_ms: +httpRetWarmMs.toFixed(4), http304_ms: +httpRet304Ms.toFixed(4), speedupVsCold: fmtX(retColdMs, httpRet304Ms) },
  visitorHash_2000: { uncached_ms: +hashUncachedMs.toFixed(2), cachedLRU_ms: +hashCachedMs.toFixed(2), speedup: Math.round(hashUncachedMs / Math.max(0.01, hashCachedMs)) + "x" },
  ingest_200_events: { total_ms: +ingestTotalMs.toFixed(2), ops_per_sec: Math.round(200 / (ingestTotalMs / 1000)) },
  ssr_html_splitCache: { render_ms: +ssrMs.toFixed(4), html_bytes: htmlBytes, kv_gets_warm: kvGets / 200 },
  asset_etag_304_status: rAsset304.status,
}, null, 2));
