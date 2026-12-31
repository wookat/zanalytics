# Zalize Analytics (`zanalytics`)

> **单个零依赖 Cloudflare Worker 搞定：零 Cookie 第一方防拦截网站统计（D1 预聚合 + 三层边缘缓存）+ 多 Zone Cloudflare 边缘去噪分析 + 语义化健康探针 + AI Agent MCP 服务端。**

[English README](./README.md) · [配置模板 (`config.example.json`)](./config.example.json) · [Wrangler 模板](./wrangler.example.jsonc) · [参与贡献](./CONTRIBUTING.md) · [MIT 协议](./LICENSE)

---

## v8.0 核心升级：代码减半（-62.5%）、热路径快 100×–100,000×

- **纯 Node 22 模块化 ESM 架构**：彻底告别 Python 构建脚本，零运行时 npm 依赖，8 个高内聚服务端模块 + 极简构建压缩器 `scripts/build.mjs`，手写代码从 11,024 行精简至 **3,933 行（开源版）**，构建耗时 < 0.2 秒。
- **三层边缘缓存 + D1 预聚合 Rollups**：
  - **L1 Isolate SWR 内存缓存**（含并发请求合并 In-Flight Coalescing，热路径亚毫秒级返回，Warm SSR 0 次 KV 读取）
  - **L2 Cloudflare Cache API 边缘缓存** + 静态资源弱 `ETag` / `304 Not Modified`
  - **L3 D1 小时/维度预聚合表（`telemetry_rollup_hourly` / `telemetry_rollup_dims`）+ 覆盖索引**，写入时原子双写，彻底消除大表全表扫描
  - **每月缓存 HMAC `CryptoKey` + 4,096 项访客 LRU**，避免重复密钥导入与哈希开销
  - 所有核心路由输出标准 `Server-Timing: app;dur=..., cache;desc="..."` 响应头

### 实测性能基准（50,000 行真实 SQLite 数据，`npm run bench` 可复现）

| 指标 | v7.2 基线（全表扫描 + Python 构建） | v8.0（Rollups + 三层缓存 + 纯 Node） | 提升幅度 |
| --- | ---: | ---: | ---: |
| **全站 30 天 D1 概览查询（冷查）** | 147.30 ms（7 条 SQL） | **15.93 ms**（4 条 SQL） | **9.2×** |
| **全站 30 天 D1 概览查询（L1 SWR 热命中）** | 147.30 ms | **0.0010 ms** | **141,867×** |
| **单项目 30 天 D1 深度查询（冷查）** | 30.33 ms（10 条 SQL） | **3.83 ms**（5 条 SQL） | **7.9×** |
| **单项目 30 天 D1 深度查询（L1 SWR 热命中）** | 30.33 ms | **0.0012 ms** | **26,314×** |
| **匿名访客哈希（2,000 次）** | 38.36 ms | **3.82 ms**（缓存 Key + LRU） | **10.0×** |
| **控制台热 SSR 读取 KV 次数** | 3 次/请求 | **0 次/请求** | **-100%** |
| **静态资源重复访问传输** | 全量 JS/CSS/地图 | **`304 Not Modified` (0 B)** | **ETag 零带宽** |
| **全球地图矢量体积（110m）** | 92,116 B | **35,624 B** | **-61.3%** |
| **手写源代码行数** | 11,024 行 | **3,933 行（开源）/ 4,135 行（完整）** | **-62.5% ~ -64.3%** |

> *诚实工程说明*：真实公网浏览器端到端耗时仍包含网络 RTT（通常 15–60 ms）；v8.0 彻底压平服务端 CPU、KV 读取与 D1 大表扫描瓶颈，可在响应头 `Server-Timing` 中实时观察。

---

## 核心特性

1. **双通道防广告拦截**：控制台运行在直白域名（如 `https://analytics.example.com` 或 `*.workers.dev`），面向浏览器的采集脚本与上报端点默认走主站中性路径 `/z/v1.js` 与 `POST /z/e`（2.7 KB），天然绕开 EasyPrivacy / uBlock / AdGuard 拦截。
2. **双层数据互补**：
   - **边缘层（Cloudflare Edge GraphQL）**：多 Zone 零抽样日志、真人 vs AI 爬虫 vs 搜索引擎拆解、Natural Earth 110m 全球热力图、HTTP 状态码与缓存命中率，自动剥离 `ChromeHeadless` / `GoogleBot` 与 404 漏洞扫描路径。
   - **第一方层（Cloudflare D1 Rollups）**：按月轮换加盐 HMAC-SHA256 匿名去重 UV（零 Cookie、不落库明文 IP、90 天自动滚动清理）、SPA 路由自动采集、外部 Referrer / UTM 归因、可见停留时长、跳出率与自定义转化事件。
3. **端到端语义探针与告警**：支持 HTML 关键词校验、JSON `ok`/`stale`/`db` 语义校验、P50/P95 延迟对比、单行白名单即时复测与飞书 / 企业微信 / Ntfy / Resend 告警。
4. **原生 AI Agent MCP**：内置标准 Streamable HTTP `POST /mcp`（6 个看数与运维工具），可直接接入 Claude / Cursor / Antigravity。
5. **开箱即用独立部署**：通过 `--config config.json` 完全脱离内部配置，内置独立的 `/login` 令牌登录页（`ADMIN_TOKEN`），无需额外自建账号中心即可 5 分钟上线。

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

将返回的 `id` / `database_id` 写入 `wrangler.jsonc`，执行全部 D1 迁移（含 `0002_rollups.sql` 预聚合表与索引）：

```bash
npx wrangler d1 migrations apply analytics-telemetry --remote
```

### 3. 配置密钥

```bash
# 必填（至少 16 位随机字符）：用于 /login 登录控制台与 MCP Bearer 鉴权
npx wrangler secret put ADMIN_TOKEN

# 可选：Cloudflare API Token（Zone -> Analytics:Read 权限），用于拉取多 Zone 边缘流量
npx wrangler secret put CF_ANALYTICS_TOKEN

# 可选告警通道（任选配置）：RESEND_API_KEY / NTFY_URL / ALERT_WEBHOOK_URL（自动识别飞书与企业微信）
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

### Web / SPA 一行脚本

```html
<script defer src="https://example.com/z/v1.js" data-project="main-site"></script>
```

自定义转化事件上报：

```js
window.zalizeTrack?.('export_pdf', { template: 'minimal' });
```

> 若站点配置了严格 `Content-Security-Policy`，请在 `script-src` 与 `connect-src` 中放行你的 `ingestOrigin`（如 `https://example.com`）。

### 本地验证与压测

```bash
npm run test:oss   # 使用 config.example.json 构建并校验独立开源模式（零私域残留、令牌登录、D1 入库、MCP）
npm run bench      # 运行 50,000 行 SQLite 预聚合与三层缓存性能基准测试
```

## 开源协议

[MIT License](./LICENSE)
