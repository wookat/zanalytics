import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const OUT_FILE = path.join(ROOT, "dist-oss", "worker.js");
const CFG_FILE = path.join(ROOT, "config.example.json");

// 1. Build generic open-source worker bundle from config.example.json (pure Node, zero Python!)
execFileSync("node", [path.join(ROOT, "scripts", "build.mjs"), "--config", CFG_FILE, "--out", OUT_FILE], {
  stdio: "inherit",
});
execFileSync("node", ["--check", OUT_FILE], { stdio: "inherit" });

// 2. Assert generated custom OSS bundle ONLY embeds configured domains from config.example.json (zero leakage)
const raw = readFileSync(OUT_FILE, "utf8");
const cfgMatch = raw.match(/const CFG = (\{[\s\S]*?\});/);
assert.ok(cfgMatch, "Generated bundle must declare CFG");
const builtCfg = JSON.parse(cfgMatch[1]);
assert.ok(builtCfg.ownedDomains.length > 0 && builtCfg.ownedDomains.every((d) => d === "example.com" || d.endsWith(".example.com")));
assert.equal(builtCfg.canonicalOrigin, "https://analytics.example.com");
assert.equal(builtCfg.ingestOrigin, "https://example.com");
assert.equal(builtCfg.isCustomConfig, true);
assert.equal(raw.includes("https://example.com/z/e"), true, "Beacon must be rewritten to configured ingestOrigin");
assert.equal(raw.includes("zalize.com"), false, "Custom OSS build must NOT contain default studio origin");

// 3. Dynamically import custom bundle and test standalone token-auth, /z/* ingest, D1 overview & MCP
const mod = await import(pathToFileURL(OUT_FILE).href + `?t=${Date.now()}`);
const worker = mod.default;

const ADMIN_SECRET = "acme_admin_token_0123456789abcdef";
const inserted = [];
const today = new Date().toISOString().slice(0, 10);
const kv = new Map([
  [
    "probe:v31:last_report",
    JSON.stringify({
      version: "7.2",
      checkedAt: new Date().toISOString(),
      utcDate: today,
      dayIndex: 1,
      total: 5,
      passed: 5,
      failedCount: 0,
      avgMs: 65,
      p50Ms: 55,
      p95Ms: 110,
      maxMs: 120,
      ok: true,
      failed: [],
      results: [
        { id: "chk-main-site", group: "web_apps", label: "Example Landing Site", url: "https://example.com/", tier: "root", ok: true, status: 200, ms: 48 },
        { id: "chk-web-app", group: "web_apps", label: "Example Web App", url: "https://app.example.com/", tier: "subdomain", ok: true, status: 200, ms: 62 },
        { id: "chk-app-health", group: "web_apps", label: "Web App Health API", url: "https://app.example.com/api/health", tier: "l2", ok: true, status: 200, ms: 55 },
        { id: "chk-docs", group: "web_apps", label: "Example Docs", url: "https://docs.example.com/", tier: "subdomain", ok: true, status: 200, ms: 42 },
        { id: "chk-core-api", group: "apis", label: "Core API Gateway", url: "https://api.example.com/health", tier: "subdomain", ok: true, status: 200, ms: 110 },
      ],
    }),
  ],
]);

const fakeDb = {
  prepare: (sql) => ({
    bind: (...args) => ({
      _args: args,
      first: async () => ({ uv: 3, sessions: 4, active_projects: 1, pageviews: 9, custom_events: 2, avg_dur_ms: 25000, total_sess: 4, bounce_sess: 1, ret_uv: 1 }),
      all: async () => {
        if (sql.includes("GROUP BY project_id")) return { results: [{ project_id: "main-site", uv: 3, sessions: 4, pageviews: 9, custom_events: 2, avg_dur_ms: 25000, last_ts: Math.floor(Date.now() / 1000) }] };
        return { results: [] };
      },
      run: async () => ({ meta: { changes: 0 } }),
    }),
  }),
  batch: async (stmts) => {
    for (const s of stmts) inserted.push(s._args);
    return [];
  },
};

const env = {
  REQUIRE_ACCESS: "1",
  AUTH_MODE: "token",
  ADMIN_TOKEN: ADMIN_SECRET,
  STATE: { get: async (k) => kv.get(k) ?? null, put: async (k, v) => kv.set(k, v) },
  TELEMETRY_DB: fakeDb,
};

// Unauthenticated browser visit -> 302 /login (standalone token mode)
const rAnon = await worker.fetch(new Request("https://analytics.example.com/"), env);
assert.equal(rAnon.status, 302);
assert.equal(rAnon.headers.get("location"), "/login");

// GET /login renders clean Acme login form
const rLoginPage = await worker.fetch(new Request("https://analytics.example.com/login"), env);
assert.equal(rLoginPage.status, 200);
const loginHtml = await rLoginPage.text();
assert.match(loginHtml, /Acme Analytics/);
assert.match(loginHtml, /action="\/login"/);
assert.doesNotMatch(loginHtml, /zalize\.com/);

// POST /login with ADMIN_TOKEN mints HttpOnly cookie and unlocks dashboard (including *.workers.dev!)
const rLoginPost = await worker.fetch(
  new Request("https://my-analytics.demo.workers.dev/login", {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": "1.1.1.1" },
    body: JSON.stringify({ token: ADMIN_SECRET }),
  }),
  env,
);
assert.equal(rLoginPost.status, 200);
const cookiePair = (rLoginPost.headers.get("set-cookie") || "").split(";")[0];
assert.match(cookiePair, /^zl_sentinel_emg=/);

const rDash = await worker.fetch(new Request("https://my-analytics.demo.workers.dev/", { headers: { cookie: cookiePair } }), env);
assert.equal(rDash.status, 200);
const dashHtml = await rDash.text();
assert.match(dashHtml, /Acme Analytics/);
assert.match(dashHtml, /Web Apps &amp; Docs|Web Apps/);
assert.match(dashHtml, /"defaultProjectId":"main-site"/);

// Public /z/v1.js defaults to https://example.com/z/e and /z/e accepts example.com while rejecting evil.com
const rBeacon = await worker.fetch(new Request("https://example.com/z/v1.js"), env);
assert.equal(rBeacon.status, 200);
const beaconTxt = await rBeacon.text();
assert.ok(beaconTxt.includes("https://example.com/z/e"), "Beacon fallback must point to custom ingestOrigin");

const rBadOrig = await worker.fetch(
  new Request("https://example.com/z/e", {
    method: "POST",
    headers: { origin: "https://evil.invalid", "content-type": "text/plain" },
    body: JSON.stringify({ project: "main-site", event: "pageview" }),
  }),
  env,
);
assert.equal(rBadOrig.status, 403);

const rGoodIngest = await worker.fetch(
  new Request("https://example.com/z/e", {
    method: "POST",
    headers: { origin: "https://example.com", "user-agent": "Mozilla/5.0 Chrome/131", "cf-connecting-ip": "8.8.4.4", "cf-ipcountry": "US" },
    body: JSON.stringify({ project: "main-site", event: "signup", path: "/pricing", utm_source: "hn" }),
  }),
  env,
);
assert.equal(rGoodIngest.status, 204);
assert.equal(inserted.length, 1);
assert.equal(inserted[0][0], "main-site");

// MCP works with Bearer ADMIN_TOKEN and returns custom serverInfo name
const rMcp = await worker.fetch(
  new Request("https://analytics.example.com/mcp", {
    method: "POST",
    headers: { authorization: `Bearer ${ADMIN_SECRET}`, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
  }),
  env,
);
assert.equal(rMcp.status, 200);
assert.equal((await rMcp.json()).result.serverInfo.name, "acme-analytics-mcp");

console.log("[PASS] zanalytics OSS standalone config build & tests passed (zero private leakage)!");
