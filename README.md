# Zalize Analytics (`zanalytics`)

> **One zero-dependency Cloudflare Worker for zero-cookie first-party web analytics (D1 pre-aggregated rollups + 3-tier edge cache), de-noised multi-zone Cloudflare Edge logs, semantic HTTP/JSON uptime probes, and an AI Agent MCP server — for \$0/month on Cloudflare's free/hobby tier.**

[中文文档 (README.zh-CN.md)](./README.zh-CN.md) · [Configuration Example](./config.example.json) · [Wrangler Template](./wrangler.example.jsonc) · [Contributing](./CONTRIBUTING.md) · [MIT License](./LICENSE)

---

## Why Zalize Analytics v8.0?

Running a multi-product indie studio or SaaS fleet usually forces you to juggle 3–4 separate paid tools: a web analytics SaaS (blocked by 30%+ of developer browsers), an uptime monitor, Cloudflare Analytics tabs across every domain, and ad-hoc scripts for AI assistants.

**Zalize Analytics v8.0** is a **~3,900-line pure-Node ESM codebase** with **zero runtime dependencies** that compiles into a **single Cloudflare Worker** backed by **Cloudflare D1 + KV**:

| Capability | Plausible / Umami | Uptime Kuma | Zalize Analytics (`zanalytics` v8.0) |
| --- | --- | --- | --- |
| **Runtime** | VPS + Postgres/ClickHouse | VPS + SQLite | **Single Cloudflare Worker + D1 + KV** |
| **Anti-AdBlock First-Party Beacon** | Manual Nginx proxy | No | **Built-in neutral path (`/z/v1.js` + `POST /z/e`, 2.7 KB)** |
| **Cloudflare Edge Bot De-Noising** | No | No | **Multi-Zone Edge GraphQL (strips Headless, bots, 404 scanners)** |
| **3-Tier Caching & D1 Rollups** | Manual Redis | No | **L1 Isolate SWR + L2 Cache API + D1 Hourly/Dim Rollups + `ETag`/`304`** |
| **Semantic Uptime & JSON Probes** | No | HTTP/Ping | **HTML needle, JSON `ok`/`stale`/`db`, P50/P95, 30d history, alerts** |
| **AI Agent MCP Server** | No | No | **Native Streamable HTTP `POST /mcp` (6 read & ops tools)** |
| **Auth Model** | Username/Password | Password | **Standalone `ADMIN_TOKEN` login OR external SSO/RBAC binding** |
| **Privacy** | Cookie-free | N/A | **Zero cookies, monthly-rotated HMAC-SHA256 hash, 90d auto-pruned D1** |

---

## Performance & Codebase Benchmarks (v7.2 → v8.0)

Reproducible via `npm run bench` (50,000 real SQLite rows across 30 days & 8 projects on Node 22 `node:sqlite`):

| Metric | v7.2 (Raw Scans + Python Builder) | v8.0 (Rollups + 3-Tier Cache + Pure Node) | Delta / Speedup |
| --- | ---: | ---: | ---: |
| **Overview D1 Query (`d30`, 50k rows, cold)** | 147.30 ms (7 queries) | **15.93 ms** (4 queries) | **9.2× faster** |
| **Overview D1 Query (`d30`, L1 SWR hot)** | 147.30 ms | **0.0010 ms** | **141,867× faster** |
| **Per-Project D1 Query (`d30`, 50k rows, cold)** | 30.33 ms (10 queries) | **3.83 ms** (5 queries) | **7.9× faster** |
| **Per-Project D1 Query (`d30`, L1 SWR hot)** | 30.33 ms | **0.0012 ms** | **26,314× faster** |
| **Visitor Hashing (2,000 calls)** | 38.36 ms (uncached digest) | **3.82 ms** (cached `CryptoKey` + 4096 LRU) | **10.0× faster** |
| **Dashboard Warm SSR KV Reads** | 3 KV gets/req | **0 KV gets/req** | **-100% KV reads** |
| **Repeat Static Asset Transfer** | Full JS/CSS/Map | **`304 Not Modified` (0 B)** | **Weak `ETag` + immutable** |
| **World Map Vector Payload (`110m`)** | 92,116 B | **35,624 B** | **-61.3%** |
| **Hand-Written Source Code** | 11,024 lines | **3,933 lines** (OSS) / **4,135 lines** (Studio) | **-62.5% to -64.3%** |
| **Compiled OSS Worker Bundle** | 655,729 B | **382,602 B** | **-41.7%** |

> *Honest note on end-to-end latency*: Real-world browser RTT still includes network propagation to your nearest Cloudflare PoP (~15–60 ms). v8.0 eliminates server-side compute and D1 full-table scan overhead (visible in every response's `Server-Timing: app;dur=..., cache;desc="..."` header).

---

## Modular Architecture

```text
zanalytics/
├── src/
│   ├── cache.js       # L1 Isolate SWR + in-flight coalescing, L2 Cache API, Weak ETag/304, RateLimiter
│   ├── auth.js        # Standalone ADMIN_TOKEN /login & SSO/RBAC gate, cached HMAC cookies
│   ├── probes.js      # 16-concurrency semantic probes, allowlisted /api/ping, webhook/email alerts
│   ├── edge.js        # Consolidated multi-zone Cloudflare GraphQL + L1 SWR cache
│   ├── telemetry.js   # Cached CryptoKey+LRU hashing, dual-write D1 rollups, 3-tier query engine
│   ├── mcp.js         # Streamable HTTP JSON-RPC 2.0 MCP server (6 tools)
│   ├── shell.js       # Declarative SSR 7-section app shell (< 55 KB)
│   └── index.js       # Worker fetch + scheduled entrypoint with Server-Timing
├── ui/
│   ├── app.js         # Zero-framework interactive console (charts, choropleth map, drawer, Cmd+K)
│   ├── styles.css     # 3-layer design token system (dark/light + 6 responsive breakpoints)
│   └── t.js           # 2.7 KB zero-cookie anti-AdBlock browser beacon (/z/v1.js)
├── migrations/
│   ├── 0001_telemetry.sql  # Raw event log + base indexes
│   └── 0002_rollups.sql    # Hourly & dimension rollup tables, covering indexes & idempotent backfill
├── scripts/build.mjs  # Pure-Node zero-dependency ESM bundler, CSS/JS minifier & SVG generator
├── data/world_map.json # Compressed Natural Earth 110m vector paths (35.6 KB)
├── oss.test.mjs       # Standalone OSS zero-leakage & end-to-end integration tests
└── bench.mjs          # Reproducible 50,000-row SQLite benchmark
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

Edit `config.json` with your own brand, domains, Cloudflare Zone IDs, product groups (`mainlines`), sites, and health checks.

### 2. Provision Cloudflare KV & D1

```bash
# Create KV namespace for probe snapshots, 30d history & GraphQL cache
npx wrangler kv namespace create STATE

# Create D1 database for first-party zero-cookie telemetry
npx wrangler d1 create analytics-telemetry
```

Paste the returned `id` / `database_id` into `wrangler.jsonc`, then apply both D1 migrations (`0001_telemetry.sql` and `0002_rollups.sql`):

```bash
npx wrangler d1 migrations apply analytics-telemetry --remote
```

### 3. Set Secrets

```bash
# Required when REQUIRE_ACCESS="1" (16+ random chars, used for /login and Bearer MCP auth)
npx wrangler secret put ADMIN_TOKEN

# Optional: Cloudflare API Token with Zone -> Analytics:Read for Edge GraphQL dashboards
npx wrangler secret put CF_ANALYTICS_TOKEN

# Optional alert channels (configure any combination):
# npx wrangler secret put RESEND_API_KEY
# npx wrangler secret put NTFY_URL
# npx wrangler secret put ALERT_WEBHOOK_URL   # Supports Feishu, WeCom, Slack/generic JSON
```

### 4. Build, Verify & Deploy

```bash
# Build worker.js from your config.json (pure Node, < 0.2s)
node scripts/build.mjs --config config.json --out worker.js
node --check worker.js

# Deploy to Cloudflare Workers
npx wrangler deploy
```

Visit `https://analytics.example.com/login` (or your `*.workers.dev/login` URL) and sign in with your `ADMIN_TOKEN`.

---

## Instrumenting Your Apps

### 1. Web / SPA (One Line, 2.7 KB)

```html
<script defer src="https://example.com/z/v1.js" data-project="main-site"></script>
```

Track custom conversion events anywhere in your frontend:

```js
window.zalizeTrack?.('export_pdf', { template: 'minimal' });
```

> **Strict CSP Note**: If your site sends a `Content-Security-Policy` header, add `https://example.com` (your `ingestOrigin`) to both `script-src` and `connect-src`.

### 2. Direct REST / Mini-Program / Desktop / Server-Side

`POST https://example.com/z/e` accepts a single event or up to 20 batched events (`Content-Type: text/plain;charset=UTF-8` or `application/json`):

```bash
curl -X POST https://example.com/z/e \
  -H "Content-Type: text/plain;charset=UTF-8" \
  -d '{"project":"main-site","event":"signup","path":"/pricing","utm_source":"github"}'
```

### 3. AI Agent MCP Integration (Streamable HTTP)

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

Included MCP tools:
- `get_global_status` — Latest probe pass/fail summary, P50/P95 latency, failed checks
- `get_traffic_overview` — Multi-zone Cloudflare Edge traffic breakdown, top countries & top sites
- `get_telemetry_overview` — Cross-project D1 UV, PV, referrers, UTMs & conversion events
- `get_project_analytics` — Unified Edge GraphQL + D1 telemetry deep dive for any `project_id`
- `list_mainlines` — Configured product groups with site and probe counts
- `ping_registered_url` — Live on-demand HTTP probe strictly restricted to registered allowlist URLs

---

## Security & Privacy Model

- **Zero PII Storage**: No cookies, no `localStorage` tracking IDs, and no raw IP addresses stored in D1. Visitor hashes are computed via monthly-rotated HMAC-SHA256 (`YYYY-MM : secret`) and raw rows + rollups are automatically pruned after 90 days by cron.
- **Strict Origin & Project Allowlist**: `POST /z/e` rejects unregistered `project` IDs and untrusted browser `Origin` headers (`403`), with per-IP sliding-window rate limiting.
- **Zero-SSRF Ping Allowlist**: `/api/ping` and `ping_registered_url` only allow exact registered HTTPS URLs and HTTP methods from `config.json`.
- **Constant-Time Token Auth**: `ADMIN_TOKEN` / `EMERGENCY_TOKEN` comparisons use SHA-256 constant-time equality with HMAC-signed `HttpOnly; Secure; SameSite=Lax` session cookies and brute-force rate limiting.

---

## Testing & Benchmarking

```bash
npm run test:oss   # Builds from config.example.json and verifies zero leakage, token auth, D1 ingest & MCP
npm run bench      # Runs the 50,000-row SQLite rollup + L1 cache + hashing + SSR benchmark
```

## License

[MIT](./LICENSE) © 2026 Zalize Studio
