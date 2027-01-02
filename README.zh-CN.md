# Zalize Analytics (`zanalytics`)

> **单个零依赖 Cloudflare Worker 搞定全栈产品数据分析平台：多步转化漏斗 + 用户流转路径 + 365 天队列留存热力图 + 动态人群分群与 A/B 对比 + 双轨身份识别与跨端用户画像 + 防广告拦截第一方 D1 埋点 + 多 Zone 边缘去噪 + 语义探针 + 15 工具 AI Agent MCP 服务端 + 零幻觉 AI 数据分析师。**

[English README](./README.md) · [配置模板 (`config.example.json`)](./config.example.json) · [Wrangler 模板](./wrangler.example.jsonc) · [参与贡献](./CONTRIBUTING.md) · [MIT 协议](./LICENSE)

---

## v9.0 核心升级：从流量面板进化为成熟产品分析与 AI 分析平台

- **四层 D1 分析存储内核 + 三层边缘缓存**：
  - **L1 Isolate SWR 内存缓存**（含并发请求合并 In-Flight Coalescing，热路径亚毫秒级返回，Warm SSR 0 次 KV 读取）
  - **L2 Cloudflare Cache API 边缘缓存** + 静态资源弱 `ETag` / `304 Not Modified`
  - **L3 D1 预聚合 Rollups + 365 天 `telemetry_user_daily` 用户日活表**，写入时原子双写，5 万行数据下漏斗 / 留存 / 人群全部保持毫秒级响应
  - **L4 双轨身份识别与跨端归因**：默认第一方 `localStorage` 长周期匿名 ID + `zalizeIdentify(userId, traits)` 历史回溯 stitched 归并（支持 `identityNamespace` 隔离、共享设备自动防串号、可选服务端 HMAC 签名防伪造）；同时支持 `data-mode="strict"` 零存储合规模式
- **完整产品行为与人群分析（10 栏目 3-4-3 控制台）**：
  - **事件与属性探索 + 实时事件流**：支持按 `props_json` 任意键（`json_extract`）下钻拆解，点击任意用户直达全链路时间轴抽屉
  - **多步转化漏斗 & 用户路径**：支持 2–8 步自定义漏斗、步骤中位转化耗时、按设备/渠道/国家分维度对比、漏斗持久化 CRUD，以及前后向用户流转路径分析
  - **留存矩阵、生命周期与动态人群**：365 天 D0–D30 / W0–W7 队列留存热力图、DAU/WAU/MAU 黏性、四象限生命周期（新增/持续活跃/回流/休眠）、参数化动态人群规则引擎 + 4 大内置人群 + A vs B 横向对比 + 用户画像目录
- **原生 15 工具 MCP + 零幻觉 AI 数据分析师 (`/ai`)**：
  - **Streamable HTTP `POST /mcp`** 扩展至 **15 个只读与运维工具 + 3 套分析提示词 (`prompts/list`)**，支持 Claude / Cursor / Antigravity 直接查漏斗、算留存、对人群、跑安全只读 SQL
  - **内置 AI 数据分析师**：支持任意 OpenAI 兼容接口（`AI_API_BASE` / `AI_API_KEY` / `AI_MODEL`），最多 4 轮真实工具调用循环 + 可折叠证据链溯源；每周一 UTC 定时生成并归档产品数据周报（未配置大模型时也能稳定输出确定性数据周报）

### 实测性能基准（50,000 行真实 SQLite 数据，`npm run bench` 可复现）

| 指标 | v7.2 基线（全表扫描） | v9.0（四层 D1 + 三层边缘缓存） | 提升幅度 / 说明 |
| --- | ---: | ---: | ---: |
| **全站 30 天 D1 概览查询（冷查）** | 147.30 ms（7 条 SQL） | **4.33 ms**（5 条 SQL） | **34.0×** |
| **全站 30 天 D1 概览查询（L1 SWR 热命中）** | 147.30 ms | **0.0008 ms** | **187,643×** |
| **单项目 30 天 D1 深度查询（冷查）** | 30.33 ms（10 条 SQL） | **1.78 ms**（5 条 SQL） | **17.0×** |
| **单项目 30 天 D1 深度查询（L1 SWR 热命中）** | 30.33 ms | **0.0017 ms** | **18,097×** |
| **v9 队列留存与生命周期（30 天冷查 / 热命中）** | — | **3.36 ms** / **0.0011 ms** | **365 天预聚合** |
| **v9 三步转化漏斗（5 万行全量冷查）** | — | **11.37 ms** | **单趟 O(N) 计算** |
| **v9 单项目动态人群评估（5 万行）** | — | **2.29 ms** | **参数化安全 SQL** |
| **匿名访客哈希（2,000 次）** | 62.66 ms | **5.32 ms**（缓存 Key + LRU） | **11.8×** |
| **埋点吞吐量** | ~4,500 ops/s | **6,804 事件/秒** | **+50%** |
| **控制台热 SSR 读取 KV 次数** | 3 次/请求 | **0 次/请求**（`0.367 ms`，59.6 KB） | **-100% KV 读取** |
| **手写源代码行数（含全套产品分析与 AI）** | 11,024 行 | **6,325 行** | **-42.6%** |

> *诚实工程说明*：真实公网浏览器端到端耗时仍包含网络 RTT（通常 15–60 ms）；v9.0 将服务端计算与 D1 查询压缩至毫秒级，可在每个响应头 `Server-Timing` 中实时观察。

---

## 5 分钟自部署指南（仅需 Node 22+）

### 1. 复制配置模板

```bash
git clone https://github.com/wookat/zanalytics.git
cd zanalytics

cp config.example.json config.json
cp wrangler.example.jsonc wrangler.jsonc
```

编辑 `config.json`，填入你的品牌名、自有域名、Cloudflare Zone ID、业务分组（`mainlines`）、站点清单（`sites`）与探针（`checks`）。

### 2. 创建 KV 与 D1 数据库

```bash
npx wrangler kv namespace create STATE
npx wrangler d1 create analytics-telemetry
```

将返回的 `id` / `database_id` 写入 `wrangler.jsonc`，执行全部 3 份 D1 迁移（`0001_telemetry.sql`、`0002_rollups.sql`、`0003_product_analytics.sql`）：

```bash
npx wrangler d1 migrations apply analytics-telemetry --remote
```

### 3. 配置密钥

```bash
# 必填（至少 16 位随机字符）：用于 /login 登录控制台与 MCP Bearer 鉴权
npx wrangler secret put ADMIN_TOKEN

# 可选：Cloudflare API Token（Zone -> Analytics:Read 权限），用于拉取多 Zone 边缘流量
npx wrangler secret put CF_ANALYTICS_TOKEN

# 可选：内置 AI 数据分析师密钥（需在 wrangler.jsonc vars 中配置 AI_API_BASE 与 AI_MODEL）
npx wrangler secret put AI_API_KEY

# 可选告警与周报推送通道：RESEND_API_KEY / NTFY_URL / ALERT_WEBHOOK_URL（自动识别飞书与企业微信）
```

### 4. 构建与部署

```bash
node scripts/build.mjs --config config.json --out worker.js
node --check worker.js
npx wrangler deploy
```

打开 `https://analytics.example.com/login`（或你的 `*.workers.dev/login`），输入 `ADMIN_TOKEN` 即可进入控制台。

---

## 业务站点接入

### Web / SPA 一行脚本（4.4 KB，防 AdBlocker）

```html
<!-- 默认双轨模式（第一方 localStorage 匿名 ID + 跨会话留存与事件属性自动采集） -->
<script defer src="https://example.com/z/v1.js" data-project="main-site"></script>

<!-- 严格零存储模式（禁用 localStorage，仅按月轮换匿名哈希） -->
<script defer src="https://example.com/z/v1.js" data-project="main-site" data-mode="strict"></script>
```

自定义转化事件、实名身份绑定与退出登录重置：

```js
// 上报带结构化属性的转化事件（可在事件分析中按 props 拆解）
window.zalizeTrack?.('export_pdf', { template: 'minimal', pages: 2 });

// 登录后绑定业务用户 ID，自动回溯归并匿名访问历史
window.zalizeIdentify?.('user_12345', { plan: 'pro', role: 'student' });

// 退出登录时轮换匿名 ID（共享设备防串号）
window.zalizeReset?.();
```

> 若站点配置了严格 `Content-Security-Policy`，请在 `script-src` 与 `connect-src` 中放行你的 `ingestOrigin`（如 `https://example.com`）。

### AI Agent MCP 接入（15 个工具 + 3 套分析模板）

将 Claude Desktop / Cursor / Antigravity 连接到 `POST https://analytics.example.com/mcp`（携带 `Authorization: Bearer <YOUR_ADMIN_TOKEN>`），即可调用：
- **全局与边缘**：`get_global_status`、`get_traffic_overview`、`get_telemetry_overview`、`get_project_analytics`、`list_mainlines`、`ping_registered_url`
- **行为与转化**：`query_events`、`run_funnel`、`get_user_paths`、`detect_anomalies`
- **留存与人群**：`get_retention_and_lifecycle`、`query_cohorts`、`compare_cohorts`、`inspect_person`
- **安全只读 SQL（管理员专属）**：`query_analytics_sql`
- **3 套内置分析 Prompt（`prompts/list`）**：`weekly_growth_diagnosis`、`funnel_dropoff_audit`、`cohort_retention_compare`

### 本地验证与压测

```bash
npm run test:oss   # 使用 config.example.json 构建并校验独立开源模式（零私域残留、15 工具 MCP、真实 SQLite v9 行为分析）
npm run bench      # 运行 50,000 行 SQLite 预聚合、漏斗、留存、人群与三层缓存性能基准测试
```

## 开源协议

[MIT License](./LICENSE)
