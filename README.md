# Zalize Analytics (`zanalytics`)

> **One zero-dependency Cloudflare Worker for full-stack Product & Behavioral Analytics (Funnels, User Paths, D1–D30 Cohort Retention, Dynamic Audience Segments, Dual-Track Identity Stitching), Anti-AdBlock First-Party D1 Rollups, De-Noised Cloudflare Edge Logs, Semantic Uptime Probes, a 15-Tool MCP Server, and a Grounded AI Data Analyst — for \$0/month on Cloudflare's free/hobby tier.**

[中文文档 (README.zh-CN.md)](./README.zh-CN.md) · [Configuration Example](./config.example.json) · [Wrangler Template](./wrangler.example.jsonc) · [Contributing](./CONTRIBUTING.md) · [MIT License](./LICENSE)

---

## Why Zalize Analytics v9.0?

Running a multi-product indie studio or SaaS fleet usually forces you to stitch together PostHog/Mixpanel (heavy ClickHouse/Kafka clusters), Plausible/Umami (pageviews only, blocked by AdBlockers without manual proxies), Uptime Kuma, Cloudflare tabs, and ad-hoc LLM scripts.

**Zalize Analytics v9.0** is a **6,325-line pure-Node ESM codebase** with **zero runtime dependencies** that compiles into a **single Cloudflare Worker** backed by **Cloudflare D1 + KV**:

| Capability | Plausible / Umami | PostHog Self-Hosted | Zalize Analytics (`zanalytics` v9.0) |
| --- | --- | --- | --- |
| **Runtime** | VPS + Postgres/ClickHouse | Multi-container Docker + ClickHouse + Kafka | **Single Cloudflare Worker + D1 + KV** |
| **Anti-AdBlock First-Party Beacon** | Manual Nginx proxy | Manual reverse proxy | **Built-in neutral path (`/z/v1.js` + `POST /z/e`, 4.4 KB)** |
| **Dual-Track Identity & Stitching** | Session only | Heavy SDK + cookies | **First-party `localStorage` anonymous ID + `zalizeIdentify()` stitching + `data-mode="strict"` zero-storage mode** |
| **Behavioral Analytics** | Pageviews & simple events | Funnels, Paths, Retention, Cohorts | **Events/Props Explorer, 2–8 Step Funnels, Forward/Backward Paths, D0–D30/W0–W7 Retention, Lifecycle, Dynamic Cohorts & A/B Compare, Person Timeline** |
| **Cloudflare Edge De-Noising** | No | No | **Multi-Zone Edge GraphQL (strips Headless, bots, 404 scanners)** |
| **Semantic Uptime & JSON Probes** | No | No | **HTML needle, JSON `ok`/`stale`/`db`, P50/P95, 30d history, alerts** |
| **AI Agent MCP Server** | No | External wrapper | **Native Streamable HTTP `POST /mcp` (15 read & ops tools + 3 prompts)** |
| **Built-in AI Data Analyst** | No | Paid add-on | **Grounded 4-round tool-calling Q&A (`/ai`) + collapsible evidence trace + Monday cron Weekly Briefing** |
| **Safe Read-Only SQL** | No | HogQL | **Admin-only `POST /api/sql` + MCP `query_analytics_sql` (strict `SELECT` whitelist over `telemetry_*`)** |

---

## Performance Benchmarks (50,000 Real SQLite Rows)

Reproducible via `npm run bench` (50,000 real SQLite rows across 30 days & 8 projects on Node 22 `node:sqlite`):

| Metric | v7.2 Baseline (Raw Scans) | v9.0 (4-Layer D1 + 3-Tier Edge Cache) | Delta / Speedup |
| --- | ---: | ---: | ---: |
| **Overview D1 Query (`d30`, 50k rows, cold)** | 147.30 ms (7 queries) | **4.33 ms** (5 queries) | **34.0× faster** |
| **Overview D1 Query (`d30`, L1 SWR hot)** | 147.30 ms | **0.0008 ms** | **187,643× faster** |
| **Per-Project D1 Query (`d30`, 50k rows, cold)** | 30.33 ms (10 queries) | **1.78 ms** (5 queries) | **17.0× faster** |
| **Per-Project D1 Query (`d30`, L1 SWR hot)** | 30.33 ms | **0.0017 ms** | **18,097× faster** |
| **v9 Cohort Retention + Lifecycle (`d30`, cold / hot)** | N/A | **3.36 ms** / **0.0011 ms** | **365-day `user_daily`** |
| **v9 3-Step Conversion Funnel (`d30`, 50k rows)** | N/A | **11.37 ms** | **Single O(N) pass** |
| **v9 Per-Project Dynamic Cohort Evaluation** | N/A | **2.29 ms** | **Parameterized SQL AST** |
| **Visitor Hashing (2,000 calls)** | 62.66 ms (uncached) | **5.32 ms** (cached `CryptoKey` + 4096 LRU) | **11.8× faster** |
| **Beacon Ingestion Throughput** | ~4,500 ops/s | **6,804 events/sec** | **+50%** |
| **Dashboard Warm SSR KV Reads** | 3 KV gets/req | **0 KV gets/req** (`0.367 ms`, 59.6 KB) | **-100% KV reads** |
| **Repeat Static Asset Transfer** | Full JS/CSS/Map | **`304 Not Modified` (0 B)** | **Weak `ETag` + immutable** |
| **Hand-Written Source Code** | 11,024 lines | **6,325 lines** (full product analytics + AI) | **-42.6%** |

> *Honest note on end-to-end latency*: Real-world browser RTT still includes network propagation to your nearest Cloudflare PoP (~15–60 ms). v9.0 keeps server-side D1 and compute overhead in the single-digit millisecond range (visible in every response's `Server-Timing: app;dur=..., cache;desc="..."` header).

---

## Modular Architecture

```text
zanalytics/
├── src/
│   ├── cache.js        # L1 Isolate SWR + in-flight coalescing, L2 Cache API, Weak ETag/304, RateLimiter
│   ├── auth.js         # Standalone ADMIN_TOKEN /login & SSO/RBAC gate, cached HMAC cookies
│   ├── probes.js       # 16-concurrency semantic probes, allowlisted /api/ping, webhook/email alerts
│   ├── edge.js         # Consolidated multi-zone Cloudflare GraphQL + L1 SWR cache
│   ├── telemetry.js    # Dual-track identity stitching, cached CryptoKey+LRU, 4-layer D1 dual-write
│   ├── cohorts.js      # Declarative Cohort Rule AST compiler, 4 presets, A/B compare, Person Timeline & PII redaction
│   ├── analytics.js    # Events/Props Explorer, Retention/Lifecycle, Funnels, Paths, Anomalies & Safe SQL
│   ├── mcp.js          # Streamable HTTP JSON-RPC 2.0 MCP server (15 tools + 3 prompts)
│   ├── ai_analyst.js   # Grounded 4-round tool-calling AI Data Analyst & Monday Weekly Briefing
│   ├── shell.js        # Declarative SSR 10-section 3-4-3 app shell (< 85 KB)
│   └── index.js        # Worker fetch + scheduled entrypoint with RBAC & Server-Timing
├── ui/
│   ├── app.js          # Overview, Probes, Catalog, Edge Traffic + Choropleth Map, Project Drawer, Integrate
│   ├── v9.js           # Events/Props/Live Stream, Funnel Builder & Paths, Retention/Cohorts/Persons, AI Analyst
│   ├── styles.css      # 3-layer design token system (dark/light + responsive breakpoints)
│   └── t.js            # 4.4 KB dual-track anti-AdBlock browser beacon (/z/v1.js)
├── migrations/
│   ├── 0001_telemetry.sql          # Raw event log + base indexes
│   ├── 0002_rollups.sql            # Hourly & dimension rollup tables + backfill
│   └── 0003_product_analytics.sql  # Persons, aliases, 365d user_daily, cohorts, funnels, insights + backfill
├── scripts/build.mjs   # Pure-Node zero-dependency ESM bundler, CSS/JS minifier & SVG generator
├── data/world_map.json # Compressed Natural Earth 110m vector paths (35.6 KB)
├── oss.test.mjs        # Standalone OSS zero-leakage, 15-tool MCP & real SQLite v9 integration tests
└── bench.mjs           # Reproducible 50,000-row SQLite benchmark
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
npm run test:oss   # Builds from config.example.json and verifies zero leakage, token auth, 15-tool MCP & real SQLite v9 analytics
npm run bench      # Runs the 50,000-row SQLite rollup, funnel, retention, cohort, hashing & SSR benchmark
```

## License

[MIT](./LICENSE) © 2026 Zalize Studio
