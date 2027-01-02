# Zalize Analytics (`zanalytics`)

> **One zero-dependency Cloudflare Worker for full-stack Product & Behavioral Analytics (Funnels, User Paths, D1–D30 Cohort Retention, Dynamic Audience Segments, Dual-Track Identity Stitching), Anti-AdBlock First-Party D1 Rollups, De-Noised Cloudflare Edge Logs, Semantic Uptime Probes, a 15-Tool MCP Server, and a Grounded AI Data Analyst — in 3,108 hand-written lines for \$0/month on Cloudflare's free/hobby tier.**

[中文文档 (README.zh-CN.md)](./README.zh-CN.md) · [Configuration Example](./config.example.json) · [Wrangler Template](./wrangler.example.jsonc) · [Contributing](./CONTRIBUTING.md) · [MIT License](./LICENSE)

---

## Why Zalize Analytics v10.0?

Running a multi-product indie studio or SaaS fleet usually forces you to stitch together PostHog/Mixpanel (heavy ClickHouse/Kafka clusters), Plausible/Umami (pageviews only, blocked by AdBlockers without manual proxies), Uptime Kuma, Cloudflare tabs, and ad-hoc LLM scripts.

**Zalize Analytics v10.0** delivers the entire stack in **3,108 hand-written lines** (**2,848 lines of pure JS/CSS + 260 lines of SQL migrations**, cut **-50.9%** from v9.0's 6,325 lines and **-71.8%** from v7.2's 11,024 lines with **zero features removed**) and **zero runtime dependencies**, compiling into a **single Cloudflare Worker** backed by **Cloudflare D1 + KV**:

| Capability | Plausible / Umami | PostHog Self-Hosted | Zalize Analytics (`zanalytics` v10.0) |
| --- | --- | --- | --- |
| **Runtime & Footprint** | VPS + Postgres/ClickHouse | Multi-container Docker + ClickHouse + Kafka | **Single Cloudflare Worker + D1 + KV (3,108 lines total)** |
| **Anti-AdBlock First-Party Beacon** | Manual Nginx proxy | Manual reverse proxy | **Built-in neutral path (`/z/v1.js` + `POST /z/e`, 4.4 KB)** |
| **Dual-Track Identity & Stitching** | Session only | Heavy SDK + cookies | **First-party `localStorage` anonymous ID + `zalizeIdentify()` stitching + `data-mode="strict"` zero-storage mode** |
| **Behavioral Analytics** | Pageviews & simple events | Funnels, Paths, Retention, Cohorts | **Events/Props Explorer, 2–8 Step Funnels, Forward/Backward Paths, D0–D30/W0–W7 Retention, Lifecycle, Dynamic Cohorts & A/B Compare, Person Timeline** |
| **Hot-Path & UI Acceleration** | Per-query DB hits | Heavy React SPA | **Pre-serialized L1 SWR JSON + Weak `ETag`/`304` on all APIs + Split-Cache SSR Shell + Client-Side SWR (`0 ms` tab switches)** |
| **Cloudflare Edge De-Noising** | No | No | **Multi-Zone Edge GraphQL (strips Headless, bots, 404 scanners)** |
| **Semantic Uptime & JSON Probes** | No | No | **HTML needle, JSON `ok`/`stale`/`db`, P50/P95, 30d history, alerts** |
| **AI Agent MCP Server** | No | External wrapper | **Native Streamable HTTP `POST /mcp` (15 read & ops tools + 3 prompts)** |
| **Built-in AI Data Analyst** | No | Paid add-on | **Grounded 4-round tool-calling Q&A (`/ai`) + collapsible evidence trace + Monday cron Weekly Briefing** |
| **Safe Read-Only SQL** | No | HogQL | **Admin-only `POST /api/sql` + MCP `query_analytics_sql` (strict `SELECT` whitelist over `telemetry_*`)** |

---

## Performance Benchmarks (50,000 Real SQLite Rows)

Reproducible via `npm run bench` (50,000 real SQLite rows across 30 days & 8 projects on Node 22 `node:sqlite`):

| Metric | Cold / Baseline | v10.0 Hot / Optimized | Speedup / Notes |
| --- | ---: | ---: | ---: |
| **Overview D1 Query (`d30`, 50k rows)** | 147.30 ms (v7.2 raw) / **3.63 ms** (v10 cold rollup) | **0.0006 ms** (L1 SWR) | **262,006×** vs v7.2 (**40.6×** cold) |
| **Per-Project D1 Query (`d30`, 50k rows)** | 30.33 ms (v7.2 raw) / **1.42 ms** (v10 cold rollup) | **0.0009 ms** (L1 SWR) | **34,454×** vs v7.2 (**21.4×** cold) |
| **Anomaly Detection (`d7`, 50k rows)** | 4.95 ms (cold) | **0.0007 ms** (L1 SWR) | **6,922×** hot |
| **3-Step Conversion Funnel (`d30`, 50k rows)** | 9.64 ms (cold O(N) pass) | **0.0014 ms** (L1 SWR) | **6,740×** hot |
| **Dynamic Cohort Evaluation (50k rows)** | 3.52 ms (cold SQL AST) | **0.0021 ms** (L1 SWR) | **1,654×** hot |
| **Retention + Lifecycle (`d30`, integer epoch-day)** | 1.72 ms (cold, 2× faster than v9.0) | **0.0014 ms** (L1 SWR) | **1,254×** hot |
| **Events & Props Explorer (`d30`)** | 0.97 ms (cold) | **0.0008 ms** (L1 SWR) | **1,229×** hot |
| **Full HTTP `/api/retention.json` E2E** | 1.72 ms (cold DB) | **0.0365 ms** (200 pre-JSON) / **0.0114 ms** (`304`) | **151×** full Worker HTTP path |
| **Visitor Hashing (2,000 calls)** | 52.35 ms (uncached) | **5.25 ms** (cached `CryptoKey` + 4096 LRU) | **10.0×** faster |
| **Beacon Ingestion Throughput (200-batch)** | 4,526 events/sec (v7.2) | **25,400 events/sec** (`7.87 ms` / 200 events) | **5.6×** faster |
| **Dashboard Warm SSR Shell (Split-Cache)** | 0.45 ms (v9) / 3 KV gets (v7.2) | **0.229 ms** (0 KV gets, 59.0 KB OSS HTML) | **2×** SSR / **-100%** KV reads |
| **Client-Side Tab Revisit** | Full network round-trip | **`0 ms` instant paint (0 extra `/api/*` calls)** | In-memory SWR + ETag revalidation |
| **Hand-Written Source Code** | 11,024 L (v7.2) → 6,325 L (v9.0) | **3,108 lines** (2,848 JS/CSS + 260 SQL, 16 files) | **-50.9%** vs v9.0 / **-71.8%** vs v7.2 |

> *Honest note on end-to-end latency*: The `1,229×–262,006×` figures measure server-side compute & query execution on warm L1 SWR isolates (and `0 ms` for revisited browser tabs via client-side SWR). Real-world uncached browser requests still include physical network RTT to your nearest Cloudflare PoP (~15–60 ms); every response exposes exact Worker time via `Server-Timing: app;dur=..., cache;desc="..."`.

---

## Modular Architecture (16 Files, 3,108 Lines)

```text
zanalytics/
├── src/
│   ├── cache.js        # (66 L)  L1 SWR + pre-serialized JSON/Weak ETag + 304 + L2 Cache API + RateLimiter
│   ├── auth.js         # (99 L)  Standalone ADMIN_TOKEN /login & SSO/RBAC gate, cached HMAC cookies
│   ├── probes.js       # (110 L) 16-concurrency semantic probes, allowlisted /api/ping, webhook/email alerts
│   ├── edge.js         # (141 L) Consolidated multi-zone Cloudflare GraphQL + L1 SWR cache
│   ├── telemetry.js    # (318 L) Dual-track identity stitching, unified telemetry rollup core, 4-layer D1 write
│   ├── analytics.js    # (379 L) Events/Props, integer-day Retention/Lifecycle, Funnels, Paths, Cohorts, Persons & Safe SQL
│   ├── ai.js           # (170 L) Streamable HTTP 15-tool MCP server + 3 prompts + 4-round AI Analyst + Weekly Briefing
│   ├── shell.js        # (187 L) Pre-compiled split-cache SSR 10-section 3-4-3 app shell (< 85 KB)
│   └── index.js        # (168 L) Declarative Worker fetch + scheduled router with RBAC & Server-Timing
├── ui/
│   ├── app.js          # (662 L) Unified 10-section console + Client-Side SWR cache + Intl.DisplayNames map
│   ├── styles.css      # (392 L) 3-layer design token system (dark/light + responsive mobile 390px)
│   └── t.js            # (32 L)  4.4 KB dual-track anti-AdBlock browser beacon (/z/v1.js)
├── migrations/
│   ├── 0001_telemetry.sql          # (26 L)  Raw event log + base indexes
│   ├── 0002_rollups.sql            # (79 L)  Hourly & dimension rollup tables + backfill
│   └── 0003_product_analytics.sql  # (155 L) Persons, aliases, 365d user_daily, cohorts, funnels, insights + backfill
├── scripts/build.mjs   # (84 L)  Pure-Node zero-dependency ESM bundler, CSS/JS minifier & SVG generator
├── data/world_map.json # Compressed Natural Earth 110m vector paths (35.6 KB)
├── oss.test.mjs        # Standalone OSS zero-leakage, 15-tool MCP & real SQLite integration tests
└── bench.mjs           # Reproducible 50,000-row SQLite cold + hot + E2E 304 benchmark
```

---

## 5-Minute Self-Hosted Quickstart

### Prerequisites

- **Node.js 22+** (zero Python, zero external npm runtime packages!) and a Cloudflare account (`npx wrangler login`).

### 1. Clone & Configure

```bash
git clone https://github.com/wookat/zanalytics.git
cd zanalytics

cp config.example.json config.json
cp wrangler.example.jsonc wrangler.jsonc
```

Edit `config.json` with your own brand, domains, Cloudflare Zone IDs, product groups (`mainlines`), sites (optionally setting `identityNamespace: "isolated"` on non-SSO apps), and health checks.

### 2. Provision Cloudflare KV & D1

```bash
npx wrangler kv namespace create STATE
npx wrangler d1 create analytics-telemetry
```

Paste the returned `id` / `database_id` into `wrangler.jsonc`, then apply all 3 D1 migrations (`0001`, `0002`, `0003`):

```bash
npx wrangler d1 migrations apply analytics-telemetry --remote
```

### 3. Set Secrets

```bash
# Required when REQUIRE_ACCESS="1" (16+ random chars, used for /login and Bearer MCP auth)
npx wrangler secret put ADMIN_TOKEN

# Optional: Cloudflare API Token with Zone -> Analytics:Read for Edge GraphQL dashboards
npx wrangler secret put CF_ANALYTICS_TOKEN

# Optional: Grounded AI Data Analyst (/ai) using any OpenAI-compatible Chat Completions API
# (Set AI_API_BASE & AI_MODEL in wrangler.jsonc vars)
npx wrangler secret put AI_API_KEY

# Optional: Enforce server-signed HMAC user identification (set REQUIRE_SIGNED_IDENTIFY="1")
# npx wrangler secret put IDENTIFY_SIGNING_SECRET

# Optional alert / weekly briefing channels:
# npx wrangler secret put RESEND_API_KEY
# npx wrangler secret put NTFY_URL
# npx wrangler secret put ALERT_WEBHOOK_URL   # Supports Feishu, WeCom, Slack/generic JSON
```

### 4. Build, Verify & Deploy

```bash
node scripts/build.mjs --config config.json --out worker.js
node --check worker.js
npx wrangler deploy
```

Visit `https://analytics.example.com/login` (or your `*.workers.dev/login` URL) and sign in with your `ADMIN_TOKEN`.

---

## Instrumenting Your Apps

### 1. Web / SPA (One Line, 4.4 KB)

```html
<!-- Default dual-track mode (first-party localStorage anon ID + cross-session retention) -->
<script defer src="https://example.com/z/v1.js" data-project="main-site"></script>

<!-- Strict zero-storage mode (no localStorage, monthly HMAC hash only) -->
<script defer src="https://example.com/z/v1.js" data-project="main-site" data-mode="strict"></script>
```

Auto-captured out of the box: SPA route pageviews, visible time-on-page (`leave`), scroll depth milestones (`$scroll_depth`), declarative `[data-track="event_name"]` clicks, outbound links (`$outbound_click`), and passive LCP/CLS Web Vitals (`$web_vital`).

Track custom events, stitch logged-in users, and reset on logout:

```js
// Custom conversion event with structured props_json (queryable via Events Explorer & SQL)
window.zalizeTrack?.('export_pdf', { template: 'minimal', pages: 2 });

// Stitch anonymous browsing history to a logged-in account (non-rotating u:<sha256_16>)
window.zalizeIdentify?.('user_12345', { plan: 'pro', role: 'student' });

// Rotate anonymous ID cleanly on logout (shared-device safety)
window.zalizeReset?.();
```

> **Strict CSP Note**: If your site sends a `Content-Security-Policy` header, add `https://example.com` (your `ingestOrigin`) to both `script-src` and `connect-src`.

### 2. Direct REST / Mini-Program / Desktop / Server-Side

`POST https://example.com/z/e` accepts a single event or up to 20 batched events (`Content-Type: text/plain;charset=UTF-8` or `application/json`):

```bash
curl -X POST https://example.com/z/e \
  -H "Content-Type: text/plain;charset=UTF-8" \
  -d '{"project":"main-site","event":"signup","path":"/pricing","user_id":"u_42","props":{"plan":"pro"}}'
```

### 3. AI Agent MCP Integration (15 Tools + 3 Prompts)

Connect Claude Desktop, Cursor, Antigravity, or any MCP-compatible agent to `POST https://analytics.example.com/mcp`:

```json
{
  "mcpServers": {
    "acme-analytics-mcp": {
      "url": "https://analytics.example.com/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_ADMIN_TOKEN>"
      }
    }
  }
}
```

**15 Built-in MCP Tools**:
- **Fleet & Health**: `get_global_status`, `get_traffic_overview`, `get_telemetry_overview`, `get_project_analytics`, `list_mainlines`, `ping_registered_url`
- **Behavioral & Funnel**: `query_events`, `run_funnel`, `get_user_paths`, `detect_anomalies`
- **Retention, Cohorts & Users**: `get_retention_and_lifecycle`, `query_cohorts`, `compare_cohorts`, `inspect_person`
- **Ad-Hoc Safe SQL (Ops/Admin only)**: `query_analytics_sql`

**3 Built-in MCP Prompts** (`prompts/list`, `prompts/get`): `weekly_growth_diagnosis`, `funnel_dropoff_audit`, `cohort_retention_compare`.

---

## Security & Privacy Model

- **Zero Cookies & Strict Mode**: Zero browser cookies. Default mode uses a first-party random `localStorage` key (`_zl_aid`) decoupled from auth tokens; `data-mode="strict"` disables storage completely and relies solely on monthly-rotated HMAC-SHA256 hashes.
- **Identity & Shared-Device Hardening**: `telemetry_aliases` uses `INSERT OR IGNORE` (first-claim wins), client auto-rotates `_zl_aid` when a different user logs in on the same browser, and optional `REQUIRE_SIGNED_IDENTIFY=1` verifies server-generated HMAC-SHA256 signatures.
- **RBAC & PII Redaction**: Non-ops `viewer` roles receive masked external IDs, redacted PII trait keys (`email`, `phone`, `name`, etc.), and are blocked from `/api/sql` and write mutations (`403`).
- **Automated Retention Pruning**: Cron retains 90 days of raw `telemetry_events`, 180 days of hourly rollups, and 365 days of `telemetry_user_daily` + `telemetry_persons`.
- **Safe Read-Only SQL**: `POST /api/sql` and `query_analytics_sql` enforce single-statement `SELECT`/`WITH` parsing, reject DDL/DML/PRAGMA/comments, whitelist `telemetry_*` tables only, and clamp `LIMIT 200`.

---

## Testing & Benchmarking

```bash
npm run test:oss   # Builds from config.example.json and verifies zero leakage, token auth, 15-tool MCP & real SQLite analytics
npm run bench      # Runs the 50,000-row SQLite cold + hot L1 SWR + E2E HTTP 304 + ingest + SSR benchmark
```

## License

[MIT](./LICENSE) © 2026 Zalize Studio
