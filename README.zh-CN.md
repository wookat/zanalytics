# Zalize Analytics (`zanalytics`)

> **单个零依赖 Cloudflare Worker 搞定全栈产品数据分析平台：多步转化漏斗 + 用户流转路径 + 365 天队列留存热力图 + 动态人群分群与 A/B 对比 + 双轨身份识别与跨端用户画像 + 防广告拦截第一方 D1 埋点 + 多 Zone 边缘去噪 + 语义探针 + 15 工具 AI Agent MCP 服务端 + 零幻觉 AI 数据分析师 —— v10.0 全栈手写代码精简至 3,068 行（较 v9.0 减半 -51.5%），全部能力零删减，热点路径达 1,200×–262,000× 加速。**

[English README](./README.md) · [配置模板 (`config.example.json`)](./config.example.json) · [Wrangler 模板](./wrangler.example.jsonc) · [参与贡献](./CONTRIBUTING.md) · [MIT 协议](./LICENSE)

---

## v10.0 核心升级：代码减半（-51.5%）+ 前后端全链路千倍加速

- **真架构去重，代码减半零缩水**：
  - 手写源码从 v9.0 的 **6,325 行 / 19 文件** 精简至 **3,068 行 / 16 文件**（**净减 51.5%**；纯 JS+CSS 为 **2,808 行，-53.7%**，较 v7.2 的 11,024 行累计精简 **-72.2%**）。
  - 通过共享 `queryTelemetryCore` 聚合内核、声明式前端组件工厂 + `Intl.DisplayNames` 原生地域国际化、合并重复路由与模块边界完成结构精简，**10 大控制台栏目、15 个 MCP 工具、3 套分析剧本、RBAC / PII 脱敏与安全 SQL 100% 完整保留**。
- **后端预序列化 SWR + 全 API 弱 `ETag`/`304` + 整数日期引擎**：
  - 所有分析只读接口（`/api/telemetry*`、`/api/events.json`、`/api/retention.json`、`/api/paths.json`、`/api/cohorts.json`、`/api/persons*`、`/api/anomalies.json`、`/api/insights.json`）均由 **L1 Isolate SWR 缓存** 直接复用预序列化 `entry.json` 与 `entry.etag`，零重复 `JSON.stringify`，协商命中直接 `304 Not Modified`（`0.011 ms`）。
  - 留存与生命周期引擎改用纯整数 Epoch-Day 算术（无重复 `new Date()` 对象分配），冷查询提速近 2 倍；SSR 页面采用启动期预编译 Split-Cache 模板，Warm SSR 仅 `0.229 ms` 且 `0` 次 KV 读取。
- **前端 Client-Side SWR 零延迟切换**：
  - 内置前端内存 SWR 缓存 + 并发请求合并 + 写操作自动失效与 `{ cache: "no-cache" }` ETag 协商，10 大栏目回切 `0 ms` 瞬时渲染且 `0` 次多余接口请求。
- **完整产品行为与 AI 分析平台（10 栏目 3-4-3 控制台）**：
  - **事件与属性探索 + 实时事件流**：支持按 `props_json` 任意键（`json_extract`）下钻拆解，点击任意用户直达全链路时间轴抽屉。
  - **多步转化漏斗 & 用户路径**：支持 2–8 步自定义漏斗、步骤中位转化耗时、按设备/渠道/国家分维度对比、漏斗持久化 CRUD，以及前后向用户流转路径分析。
  - **留存矩阵、生命周期与动态人群**：365 天 D0–D30 / W0–W7 队列留存热力图、DAU/WAU/MAU 黏性、四象限生命周期、参数化动态人群规则引擎 + 4 大内置人群 + A vs B 横向对比 + 用户画像目录。
  - **15 工具 MCP + 零幻觉 AI 数据分析师 (`/ai`)**：支持任意 OpenAI 兼容接口进行最多 4 轮工具调用循环与证据链溯源，周一 UTC 自动生成并归档产品数据周报。

### 实测性能基准（50,000 行真实 SQLite 数据，`npm run bench` 可复现）

| 指标 | 基线 / 冷查询 | v10.0 热点 / 优化实测 | 提升幅度 / 说明 |
| --- | ---: | ---: | ---: |
| **全站 30 天 D1 概览查询** | 147.30 ms（v7.2） / **3.63 ms**（v10 冷查） | **0.0006 ms**（L1 SWR） | **262,006×**（冷查 40.6×） |
| **单项目 30 天 D1 深度查询** | 30.33 ms（v7.2） / **1.42 ms**（v10 冷查） | **0.0009 ms**（L1 SWR） | **34,454×**（冷查 21.4×） |
| **周期异动检测 (`d7`, 5 万行)** | 4.95 ms（冷查） | **0.0007 ms**（L1 SWR） | **6,922×** |
| **三步转化漏斗 (`d30`, 5 万行)** | 9.64 ms（冷查 O(N)） | **0.0014 ms**（L1 SWR） | **6,740×** |
| **动态人群规则评估（5 万行）** | 3.52 ms（冷查 SQL AST） | **0.0021 ms**（L1 SWR） | **1,654×** |
| **队列留存与生命周期（整数日期）** | 1.72 ms（冷查，较 v9 提速 2×） | **0.0014 ms**（L1 SWR） | **1,254×** |
| **事件与属性探索 (`d30`)** | 0.97 ms（冷查） | **0.0008 ms**（L1 SWR） | **1,229×** |
| **端到端 HTTP `/api/retention.json`** | 1.72 ms（冷查） | **0.0365 ms**（200）/ **0.0114 ms**（`304`） | **151×**（含完整 Worker 路由与 ETag） |
| **匿名访客哈希（2,000 次）** | 52.35 ms | **5.25 ms**（缓存 Key + LRU） | **10.0×** |
| **埋点批量吞吐量（200 条/批）** | 4,526 事件/秒（v7.2） | **25,400 事件/秒**（`7.87 ms` / 200 条） | **5.6×** |
| **控制台热 SSR（Split-Cache）** | 0.45 ms（v9）/ 3 次 KV（v7.2） | **0.229 ms**（`0` 次 KV，59.0 KB） | **2×** SSR / **-100%** KV |
| **浏览器回切控制台栏目** | 每次重新请求 API | **`0 ms` 瞬时渲染（0 次额外 API 请求）** | Client-Side SWR 命中 |
| **手写源代码行数（含全套产品分析）** | 11,024 行（v7.2）→ 6,325 行（v9.0） | **3,068 行**（JS/CSS 2,808 行 + SQL 260 行） | **-51.5%** vs v9.0 / **-72.2%** vs v7.2 |

> *诚实工程说明*：`1,229×–262,006×` 为服务端热 L1 SWR 隔离实例计算与查询耗时（及前端回切 `0 ms` 缓存命中）；真实公网首次未缓存请求仍包含物理网络 RTT（通常 15–60 ms），可在每个响应头 `Server-Timing` 中实时观察精确耗时。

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
npm run test:oss   # 使用 config.example.json 构建并校验独立开源模式（零私域残留、15 工具 MCP、真实 SQLite 行为分析）
npm run bench      # 运行 50,000 行 SQLite 预聚合、漏斗、留存、人群、304 ETag 与三层缓存性能基准测试
```

## 开源协议

[MIT License](./LICENSE)
