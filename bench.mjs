// zanalytics v9.0 — Reproducible Performance & Product Analytics Benchmark (50,000 real SQLite rows)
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
// Populate rollup & v9 product analytics tables using the exact production migrations (0002 + 0003 backfill)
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

// Warm schema detection once
await workerMod.queryTelemetryOverview(env, "d30", { bypassCache: true });

// 1A. Cold rollup queryProjectTelemetry (d30, 50k rows, bypassCache=true)
queryCount = 0;
let t0 = performance.now();
for (let i = 0; i < 10; i++) {
  const res = await workerMod.queryProjectTelemetry(env, primaryProj, "d30", { bypassCache: true });
  if (!res.ok || !res.hasData || res.engine !== "rollup") throw new Error("expected rollup result");
}
const projColdMs = (performance.now() - t0) / 10;
const projColdQ = queryCount / 10;

// 1B. Hot L1 SWR cache hit queryProjectTelemetry (1,000 requests!)
await workerMod.queryProjectTelemetry(env, primaryProj, "d30"); // prime L1
queryCount = 0;
t0 = performance.now();
for (let i = 0; i < 1000; i++) {
  const res = await workerMod.queryProjectTelemetry(env, primaryProj, "d30");
  if (!res.ok) throw new Error("hot fail");
}
const projHotMs = (performance.now() - t0) / 1000;

// 2A. Cold rollup queryTelemetryOverview (d30, 50k rows, bypassCache=true)
queryCount = 0;
t0 = performance.now();
for (let i = 0; i < 10; i++) {
  const res = await workerMod.queryTelemetryOverview(env, "d30", { bypassCache: true });
  if (!res.ok || !res.hasData || res.engine !== "rollup") throw new Error("expected overview rollup");
}
const ovColdMs = (performance.now() - t0) / 10;
const ovColdQ = queryCount / 10;

// 2B. Hot L1 SWR cache hit queryTelemetryOverview (1,000 requests!)
await workerMod.queryTelemetryOverview(env, "d30"); // prime L1
queryCount = 0;
t0 = performance.now();
for (let i = 0; i < 1000; i++) {
  const res = await workerMod.queryTelemetryOverview(env, "d30");
  if (!res.ok) throw new Error("hot ov fail");
}
const ovHotMs = (performance.now() - t0) / 1000;

// 3A. Visitor hash micro-benchmark: v7.2 uncached subtle.digest vs v8.0 cached CryptoKey + 4096 LRU (2,000 calls, 50 active visitors)
const enc = new TextEncoder();
const nowDate = new Date();
const ym = nowDate.toISOString().slice(0, 7);
t0 = performance.now();
for (let i = 0; i < 2000; i++) {
  const buf = await crypto.subtle.digest("SHA-256", enc.encode(`${ym}:bench_secret:${primaryProj}:203.0.113.${i % 50}:Mozilla/5.0 Chrome/134`));
  Array.from(new Uint8Array(buf).slice(0, 8)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
const hashUncachedMs = performance.now() - t0;

const ingestEnv = { TELEMETRY_DB: { prepare: () => ({ bind: (...a) => ({ _a: a, first: async () => null }) }), batch: async () => [] }, EMERGENCY_TOKEN: "bench_secret_0123456789abcdef" };
t0 = performance.now();
for (let i = 0; i < 2000; i++) {
  await workerMod.computeVisitorHash(ingestEnv, primaryProj, "203.0.113." + (i % 50), "Mozilla/5.0 Chrome/134", nowDate);
}
const hashCachedMs = performance.now() - t0;

// 3B. End-to-end ingest 200 beacon events (cached CryptoKey + visitor LRU)
t0 = performance.now();
for (let i = 0; i < 200; i++) {
  const req = new Request(`${primaryOrigin}/z/e`, {
    method: "POST",
    headers: { origin: primaryOrigin, "user-agent": "Mozilla/5.0 Chrome/134", "cf-connecting-ip": "203.0.113." + (i % 20), "cf-ipcountry": "SG", "content-type": "text/plain" },
    body: JSON.stringify({ project: primaryProj, event: "pageview", path: "/" }),
  });
  const r = await workerMod.ingestTelemetryEvents(req, ingestEnv, { waitUntil: () => {} });
  if (r.status !== 204) throw new Error("ingest failed " + r.status);
}
const ingestTotalMs = performance.now() - t0;
const ingestOpsSec = Math.round(200 / (ingestTotalMs / 1000));

// 4. Dashboard SSR HTML render (warm L1 KV cache) + ETag 304 check
const kvMap = new Map([["probe:v31:last_report", JSON.stringify({ version: "8.0", checkedAt: new Date().toISOString(), utcDate: "2026-12-31", dayIndex: 1, total: 1, passed: 1, failedCount: 0, avgMs: 40, p50Ms: 40, p95Ms: 40, maxMs: 40, ok: true, failed: [], results: [{ id: "root", group: "infra_core", label: "Root", url: `${primaryOrigin}/`, tier: "root", ok: true, status: 200, ms: 40 }] })]]);
let kvGets = 0;
const ssrEnv = { REQUIRE_ACCESS: "0", STATE: { get: async (k) => { kvGets++; return kvMap.get(k) ?? null; }, put: async (k, v) => kvMap.set(k, v) }, TELEMETRY_DB: d1Adapter };
await workerMod.default.fetch(new Request(`${dashOrigin}/`), ssrEnv); // prime L1 KV cache
kvGets = 0;
t0 = performance.now();
let htmlBytes = 0;
for (let i = 0; i < 100; i++) {
  const r = await workerMod.default.fetch(new Request(`${dashOrigin}/`), ssrEnv);
  htmlBytes = Buffer.byteLength(await r.text(), "utf8");
}
const ssrMs = (performance.now() - t0) / 100;

const rAsset1 = await workerMod.default.fetch(new Request(`${dashOrigin}/assets/app.js?v=90`), ssrEnv);
const etag = rAsset1.headers.get("etag");
const rAsset304 = await workerMod.default.fetch(new Request(`${dashOrigin}/assets/app.js?v=90`, { headers: { "if-none-match": etag } }), ssrEnv);

// 5. v9.0 Product Analytics benchmarks on 50,000 rows: Retention (cold & L1 hot), 3-Step Funnel, and Cohort Evaluation
t0 = performance.now();
for (let i = 0; i < 5; i++) {
  const r = await workerMod.queryRetentionAndLifecycle(env, primaryProj, "day", "", { bypassCache: true });
  if (!r.ok || !r.available) throw new Error("retention bench failed");
}
const retColdMs = (performance.now() - t0) / 5;

await workerMod.queryRetentionAndLifecycle(env, primaryProj, "day", "");
t0 = performance.now();
for (let i = 0; i < 1000; i++) {
  const r = await workerMod.queryRetentionAndLifecycle(env, primaryProj, "day", "");
  if (!r.ok) throw new Error("retention hot fail");
}
const retHotMs = (performance.now() - t0) / 1000;

t0 = performance.now();
for (let i = 0; i < 5; i++) {
  const f = await workerMod.runFunnelAnalysis(env, {
    projectId: primaryProj, win: "d30",
    steps: [{ label: "Home", event: "pageview", pathPrefix: "/" }, { label: "CTA", event: "cta_click" }, { label: "Leave", event: "leave" }],
  });
  if (!f.ok) throw new Error("funnel bench failed");
}
const funnelMs = (performance.now() - t0) / 5;

t0 = performance.now();
for (let i = 0; i < 5; i++) {
  const c = await workerMod.evaluateCohort(env, "returning-power", primaryProj);
  if (!c.ok) throw new Error("cohort bench failed: " + JSON.stringify(c));
}
const cohortMs = (performance.now() - t0) / 5;

const baseline = { projMs: 30.33, ovMs: 147.3, ingestOps: 4526, ssrMs: 0.45, ssrBytes: 67339, ssrKv: 3 };
const out = {
  version: "9.0",
  rowsInSqlite: N,
  queryProjectTelemetry_d30_coldRollup_ms: Number(projColdMs.toFixed(2)),
  queryProjectTelemetry_d30_coldQueries: projColdQ,
  queryProjectTelemetry_d30_hotL1_ms: Number(projHotMs.toFixed(4)),
  queryProjectTelemetry_hotSpeedup: Math.round(baseline.projMs / Math.max(0.0001, projHotMs)) + "x",
  queryTelemetryOverview_d30_coldRollup_ms: Number(ovColdMs.toFixed(2)),
  queryTelemetryOverview_d30_coldQueries: ovColdQ,
  queryTelemetryOverview_d30_coldSpeedup: (baseline.ovMs / Math.max(0.01, ovColdMs)).toFixed(1) + "x",
  queryTelemetryOverview_d30_hotL1_ms: Number(ovHotMs.toFixed(4)),
  queryTelemetryOverview_hotSpeedup: Math.round(baseline.ovMs / Math.max(0.0001, ovHotMs)) + "x",
  v9_retention_d30_cold_ms: Number(retColdMs.toFixed(2)),
  v9_retention_d30_hotL1_ms: Number(retHotMs.toFixed(4)),
  v9_funnel_3step_d30_ms: Number(funnelMs.toFixed(2)),
  v9_cohort_eval_ms: Number(cohortMs.toFixed(2)),
  visitorHash_2000_uncached_ms: Number(hashUncachedMs.toFixed(2)),
  visitorHash_2000_cachedLRU_ms: Number(hashCachedMs.toFixed(2)),
  visitorHash_speedup: Math.round(hashUncachedMs / Math.max(0.01, hashCachedMs)) + "x",
  ingest_200_events_ms: Number(ingestTotalMs.toFixed(2)),
  ingest_ops_per_sec: ingestOpsSec,
  ssr_html_render_ms: Number(ssrMs.toFixed(3)),
  ssr_html_bytes: htmlBytes,
  ssr_kv_gets_per_req_warm: kvGets / 100,
  asset_etag_304_status: rAsset304.status,
};
console.log(JSON.stringify(out, null, 2));
