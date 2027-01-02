// zanalytics v8.0 — Slim Declarative SSR App Shell (~190 lines vs 1,061 lines in v7.2)
import { CFG, ALL_SITES, CHECKS, CHECK_GROUPS, MAJOR_CATS, ARCH_SVG, AGG_ENDPOINTS_COUNT, SURFACE_COUNTS } from "./generated.js";
import { escHtml } from "./auth.js";
import { calcPercentiles, normalizeReportGroups } from "./probes.js";
import { slimTrafficForHtml } from "./edge.js";

const IC = {
  home: '<path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>',
  overview: '<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/>',
  probes: '<polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>',
  catalog: '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>',
  traffic: '<circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>',
  telemetry: '<line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/>',
  funnels: '<polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/>',
  cohorts: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  ai: '<path d="M12 2l2.4 7.2L22 12l-7.6 2.8L12 22l-2.4-7.2L2 12l7.6-2.8z"/>',
  architecture: '<rect x="9" y="3" width="6" height="6" rx="1"/><rect x="3" y="15" width="6" height="6" rx="1"/><rect x="15" y="15" width="6" height="6" rx="1"/><path d="M12 9v3M6 15v-3h12v3"/>',
  integrate: '<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>',
  close: '<path d="M18 6 6 18M6 6l12 12"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
};
const svg = (k, cls = "") => `<svg${cls ? ` class="${cls}"` : ""} viewBox="0 0 24 24" fill="none" stroke="currentColor">${IC[k] || IC.home}</svg>`;
const segBtns = (id, attr, items, activeVal, aria, cls = "") =>
  `<div class="seg-tabs${cls ? " " + cls : ""}" id="${id}" aria-label="${aria}">${items.map(([v, lbl, bid, bcls]) => `<button type="button" class="seg-btn${v === activeVal ? " active" : ""}${bcls ? " " + bcls : ""}" ${attr}="${v}"${bid ? ` id="${bid}"` : ""}>${lbl}</button>`).join("")}</div>`;

const DEFAULT_ARCH_ROWS = (nChecks, zones) => [
  ["Web / Mobile / App Clients", `${CFG.ingestHost}/z/e (First-Party Ingest)`, ["/z/v1.js", "POST /z/e", "D1 Rollups"], "Zero-cookie anti-AdBlock pageview, referrer, UTM & custom event collection"],
  ["Edge Network & DNS Zones", `${zones} Cloudflare Zone(s)`, ["GraphQL Analytics", "L1/L2 Cache"], "Human vs verified bot breakdown, choropleth geo & per-project drilldown"],
  [`${CFG.brandName} ${CFG.version}`, `${nChecks} Health Probes + MCP`, ["POST /mcp", "Token Auth", "Webhook/Email"], "Self-hosted observability console with allowlisted live ping & AI Agent MCP"],
];

const DEFAULT_GOV_CARDS = (totEp) => [
  ["1. Anti-AdBlock First-Party Routing", "sev-arch", "Built-in", `Console runs on ${CFG.canonicalHost} while browser beacons load from neutral ${CFG.ingestHost}/z/v1.js and POST to /z/e.`, "Avoids analytics-domain blocklists without cookies or raw IP storage."],
  ["2. 3-Tier Edge Cache & D1 Rollups", "sev-mid", "v8.0 Engine", "Raw full-table D1 scans slow down linearly as events grow.", "Hourly & dimension rollup tables + covering indexes + L1 Isolate SWR & L2 Edge Cache deliver sub-millisecond hot responses."],
  ["3. Strict Allowlisted Ping & Auth Gate", "sev-arch", "Hardened", "Dashboard, assets, APIs, and MCP require authentication.", `/api/ping strictly locks to ${totEp} registered URLs with method lock & sliding-window rate limits.`],
];

export function renderStatusHtml(report, history, traffic, auth = null, accountUrl = CFG.defaultZaccountUrl, initialSection = "overview", apiBase = "", authMode = CFG.defaultAuthMode) {
  const norm = normalizeReportGroups(report);
  const pct = calcPercentiles(norm.results);
  const rep = { ...norm, p50Ms: norm.p50Ms ?? pct.p50, p95Ms: norm.p95Ms ?? pct.p95, maxMs: norm.maxMs ?? pct.max };
  const assetPrefix = apiBase ? `${apiBase}/assets` : "/assets";
  const statusJsonHref = apiBase ? `${apiBase}.json` : "/api/status.json";
  const emgLogout = authMode === "token" ? "/logout" : (apiBase ? `${apiBase}/emergency/logout` : "/emergency/logout");
  const viewer = auth ? { email: auth.email || "", name: auth.name || "", role: auth.role || "", mode: auth.mode || "open", canOps: auth.canOps !== false, accountUrl } : { email: "", name: "", role: "", mode: "open", canOps: true, accountUrl };
  const safeJson = JSON.stringify({
    assetVer: CFG.assetVer, apiBase, brandName: CFG.brandName, mcpServerName: CFG.mcpServerName, authMode,
    defaultProjectId: CFG.defaultProjectId, canonicalOrigin: CFG.canonicalOrigin, canonicalHost: CFG.canonicalHost,
    ingestOrigin: CFG.ingestOrigin, dailyTrafficHost: CFG.dailyTrafficHost,
    initialSection, report: rep, history, traffic: slimTrafficForHtml(traffic),
    groups: CHECK_GROUPS, majors: MAJOR_CATS, items: null, viewer,
  }).replace(/</g, "\\u003c");

  const navHref = (p) => apiBase ? (p === "/" ? apiBase : `${apiBase}${p}`) : p;
  const actP = (n) => initialSection === n ? " is-active" : "";
  const actN = (n) => initialSection === n ? " is-active" : "";
  const allOk = rep.ok;
  const zones = traffic?.zonesCovered || CFG.allZoneIds.length;
  const totEp = ALL_SITES.length + AGG_ENDPOINTS_COUNT;
  const coreEp = totEp - (SURFACE_COUNTS.asset_seo || 0);
  const subCnt = ALL_SITES.filter((x) => x.tier === "subdomain").length;
  const l1Cnt = ALL_SITES.filter((x) => x.tier === "l1").length;
  const l2Cnt = ALL_SITES.filter((x) => x.tier === "l2").length;
  const fleetSub = CFG.isCustomConfig
    ? MAJOR_CATS.slice(0, 4).map((m) => `${m.shortLabel || m.title} ${ALL_SITES.filter((x) => x.major === m.id).length}`).join(" · ")
    : `明线 ${ALL_SITES.filter((x) => x.kind === "public").length} · 暗线 ${ALL_SITES.filter((x) => x.kind === "commerce" || x.kind === "grab").length} · 卫星 ${ALL_SITES.filter((x) => x.kind === "satellite").length} · 底座 ${ALL_SITES.filter((x) => x.major === "infra_core").length}`;

  const sbUser = viewer.mode === "token"
    ? `<a class="sb-user" href="/logout" title="点击退出登录"><span class="sb-avatar">A</span><span class="sb-user-meta"><span class="sb-user-name">${escHtml(viewer.name || "Admin")}</span><span class="sb-user-role">token · 退出</span></span></a>`
    : viewer.mode === "emergency"
      ? `<a class="sb-user is-emg" href="${emgLogout}" title="点击退出应急会话"><span class="sb-avatar">E</span><span class="sb-user-meta"><span class="sb-user-name">应急逃生会话</span><span class="sb-user-role">点击退出</span></span></a>`
      : viewer.email
        ? `<a class="sb-user" href="${escHtml(accountUrl)}${viewer.role && viewer.role !== "user" ? "/admin" : "/"}" target="_blank" rel="noopener" title="${escHtml(viewer.email)}"><span class="sb-avatar">${escHtml((viewer.name || viewer.email || "Z").slice(0, 1).toUpperCase())}</span><span class="sb-user-meta"><span class="sb-user-name">${escHtml(viewer.name || viewer.email)}</span><span class="sb-user-role">${escHtml(viewer.role || "admin")}</span></span></a>`
        : `<div class="sb-user"><span class="sb-avatar">${escHtml(CFG.brandShort.slice(0, 1).toUpperCase() || "A")}</span><span class="sb-user-meta"><span class="sb-user-name">${escHtml(CFG.brandName)}</span><span class="sb-user-role">local</span></span></div>`;

  const navGroups = [
    ["监控与资产", [["overview", "/", "运行概览", ""], ["probes", "/probes", "健康探针", `<span class="sb-badge ${allOk ? "is-ok" : "is-err"}" id="sb-probes-badge">${allOk ? rep.total : rep.failedCount + " 异常"}</span>`, !allOk], ["catalog", "/catalog", "资产台账", `<span class="sb-badge">${ALL_SITES.length}</span>`]]],
    ["产品分析", [["traffic", "/traffic", "边缘流量与地图", ""], ["telemetry", "/telemetry", "埋点与事件", '<span class="sb-badge is-accent" id="sb-tel-badge">D1</span>'], ["funnels", "/funnels", "漏斗与路径", ""], ["cohorts", "/cohorts", "留存与人群", ""]]],
    ["AI 与底座", [["ai", "/ai", "AI 分析师", '<span class="sb-badge is-accent">MCP</span>'], ["architecture", "/architecture", "架构与治理", ""], ["integrate", "/integrate", "SDK 与 MCP 接入", ""]]],
  ];
  const navHtml = navGroups.map(([gTitle, items]) => `<div class="sb-group"><div class="sb-group-title">${gTitle}</div>${items.map(([k, p, lbl, badge, err]) => `<a class="sb-item${actN(k)}${err ? " has-err" : ""}" href="${navHref(p)}" data-nav="${k}" title="${lbl}">${svg(k)}<span class="sb-item-label">${lbl}</span>${badge}</a>`).join("")}</div>`).join("");
  const extLinks = CFG.sidebarLinks.map((l) => `<a class="sb-ext" href="${escHtml(l.url)}" target="_blank" rel="noopener" title="${escHtml(l.label)}">${svg(l.icon)}<span class="sb-item-label">${escHtml(l.label)}</span><span class="sb-ext-arrow">↗</span></a>`).join("");
  const footLinks = CFG.footerLinks.map((l) => `<a href="${escHtml(l.url)}">${escHtml(l.label)}</a>`).join("");

  const kpis = [
    ["真人浏览器访客（Cloudflare Edge）", "kpi-human-share", "--", "", "kpi-human-val", "--", "kpi-human-sub", "按日 / 7 天 / 30 天多 Zone 聚合"],
    ["全站总访客与边缘带宽", "kpi-total-tag", "--", " is-muted", "kpi-total-val", "--", "kpi-total-sub", "含真人、AI 爬虫、搜索引擎与 API 请求"],
    ["全站探针通过率", "kpi-day-tag", `Day #${rep.dayIndex}`, allOk ? "" : " is-err", "kpi-pass", `${rep.passed} / ${rep.total}`, "", `覆盖 ${CHECK_GROUPS.length} 大主线的端到端 HTTP / JSON 校验`],
    ["边缘响应延迟（P50 / P95）", "", "Workers / Tunnel", " is-muted", "kpi-ms", `${rep.p50Ms} <span class="kpi-val-sm">/ ${rep.p95Ms} ms</span>`, "kpi-ms-sub", `均值 ${rep.avgMs || 0} ms · Workers / Pages / Tunnel`],
    ["全站资产与端点台账", "", `${totEp} 端点`, " is-muted", "", `${ALL_SITES.length}<span class="kpi-val-sm">+ ${AGG_ENDPOINTS_COUNT} 子接口</span>`, "", escHtml(fleetSub)],
    [`${MAJOR_CATS.length} 大主线健康态势`, "kpi-mainlines-tag", "--", "", "kpi-mainlines-val", "--", "kpi-mainlines-sub", CFG.isCustomConfig ? "实时主线探针健康汇总" : "明线 ×2 · 暗线 A/B · 卫星游戏 · 横向底座"],
  ];
  const kpiHtml = kpis.map(([lbl, tid, tval, tcls, vid, vval, sid, ssub]) =>
    `<div class="kpi"><div class="kpi-top"><span class="kpi-label">${lbl}</span><span class="kpi-tag${tcls}"${tid ? ` id="${tid}"` : ""}>${tval}</span></div><div class="kpi-val"${vid ? ` id="${vid}"` : ""}>${vval}</div><div class="kpi-sub"${sid ? ` id="${sid}"` : ""}>${ssub}</div></div>`
  ).join("");

  const quickCards = [
    ["/traffic", "traffic", "边缘流量与全球地图", `${zones} Zones`, "查看真人 / AI 爬虫 / 搜索引擎拆解、Natural Earth 110m 全球热力图与 Top 站点榜。"],
    ["/telemetry", "telemetry", "第一方埋点与转化", "D1 预聚合", "查看全站零 Cookie 去重 UV、外部 Referrer、UTM 归因与自定义转化事件排行。"],
    ["/catalog", "catalog", "主线资产台账", `${ALL_SITES.length} 项目 · ${totEp} 端点`, "按主线、接口形态、路径层级检索全站资产，点击任意项目打开单项目深度分析抽屉。"],
    ["/integrate", "integrate", "SDK 与 MCP 接入", "/z/v1.js · /mcp", "一键生成防广告拦截脚本、多端上报代码与 AI Agent MCP 配置。"],
  ].map(([p, k, t, m, d]) => `<a class="ov-quick-card" href="${navHref(p)}" data-nav="${k}"><div class="ov-qc-top"><span class="ov-qc-title">${t}</span><span class="ov-qc-meta">${m}</span></div><div class="ov-qc-desc">${d}</div></a>`).join("");

  const archRows = (CFG.archRows?.length ? CFG.archRows : DEFAULT_ARCH_ROWS(CHECKS.length, zones))
    .map(([a, b, ps, d]) => `<tr><td>${escHtml(a)}</td><td>${escHtml(b)}</td><td>${ps.map((x) => `<span class="proto-pill">${escHtml(x)}</span>`).join(" ")}</td><td>${escHtml(d)}</td></tr>`).join("");
  const govCards = (CFG.govCards?.length ? CFG.govCards : DEFAULT_GOV_CARDS(totEp))
    .map(([t, sc, sl, r1, r2]) => `<article class="gov-card"><div class="gov-head"><h3 class="gov-title">${escHtml(t)}</h3><span class="sev-tag ${sc}">${escHtml(sl)}</span></div><div class="gov-row"><strong>现状：</strong>${escHtml(r1)}</div><div class="gov-row"><strong>治理：</strong>${escHtml(r2)}</div></article>`).join("");

  return `<!doctype html><html lang="zh-CN" data-theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${escHtml(CFG.pageTitle)}</title><link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='10' fill='%23070708'/%3E%3Cpath fill='%23f6f6f3' d='M12 12h40v12H12zm18 16h16L34 40H18zm-18 16h40v12H12z'/%3E%3C/svg%3E"><script>(function(){try{var t=localStorage.getItem("zalize_status_theme");if(t==="light"||t==="dark")document.documentElement.setAttribute("data-theme",t);if(localStorage.getItem("zalize_sb_collapsed")==="1")document.documentElement.classList.add("is-sb-collapsed");}catch(e){}})();</script><link rel="stylesheet" href="${assetPrefix}/styles.css?v=${CFG.assetVer}"></head><body data-section="${initialSection}"><div class="app-shell" id="app-shell"><div class="sb-backdrop" id="sb-backdrop" aria-hidden="true"></div>
<aside class="sidebar" id="sidebar" aria-label="主导航">
  <div class="sb-head"><a class="sb-brand" href="${navHref("/")}" data-nav="overview"><svg viewBox="0 0 64 64" fill="none" aria-hidden="true"><g transform="translate(8,6) scale(0.6667) translate(-14,-16)"><g transform="translate(3.2,8.2) scale(0.975)"><path fill="currentColor" d="M8 8 H88 V30 H8 Z M45.333 38 H77.333 L50.667 58 H18.667 Z M8 66 H88 V88 H8 Z"/></g></g></svg><span class="sb-brand-text"><span class="sb-brand-name">${escHtml(CFG.brandShort)}</span><span class="sb-brand-sub">${escHtml(CFG.brandSub)}</span></span></a><button type="button" class="sb-icon-btn sb-mobile-close" id="sb-mobile-close" aria-label="关闭侧边栏">${svg("close")}</button></div>
  <div class="sb-search-wrap"><button type="button" class="sb-search-btn" id="sb-search-btn" title="快速搜索项目或切换栏目 (Ctrl+K)">${svg("search")}<span class="sb-search-label">搜索项目或栏目</span><span class="sb-kbd">⌘K</span></button></div>
  <nav class="sb-nav" id="sb-nav" aria-label="控制台栏目">${navHtml}<div class="sb-group sb-pillars"><div class="sb-group-title">${CFG.isCustomConfig ? "外部入口" : "关联底座"}</div>${extLinks}</div></nav>
  <div class="sb-foot">${sbUser}<button type="button" class="sb-icon-btn sb-collapse-btn" id="sb-collapse" title="收起或展开侧边栏"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="9" y1="3" x2="9" y2="21"/></svg></button></div>
</aside>
<div class="main-wrap">
  <header class="topbar"><div class="topbar-inner">
    <div class="topbar-left">
      <button type="button" class="btn sb-menu-btn" id="btn-menu-toggle" aria-label="打开导航菜单"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg></button>
      <div class="topbar-crumb"><span class="crumb-group" id="topbar-crumb-group">监控与资产</span><span class="crumb-sep">/</span><span class="crumb-page" id="topbar-crumb-page">运行概览</span></div>
      <span class="topbar-status${allOk ? "" : " is-err"}" id="topbar-status-pill" title="点击查看健康探针"><span class="status-dot" aria-hidden="true"></span><span>${rep.passed}/${rep.total}</span></span>
    </div>
    <div class="top-actions">
      ${segBtns("cover-win-tabs", "data-win", [["today", "今天"], ["d7", "7 天"], ["d30", "30 天"]], "d7", "Traffic time window", "topbar-win")}
      <a class="btn topbar-json" href="${statusJsonHref}" target="_blank" rel="noopener"><span>JSON</span></a>
      <button type="button" class="btn" id="btn-auto" title="每 60 秒自动拉取"><span id="auto-label">自动刷新</span></button>
      <button type="button" class="btn" id="btn-theme" aria-label="Toggle theme"><span id="theme-label">浅色</span></button>
      <button type="button" class="btn btn-primary" id="btn-refresh"><span>立即重测</span></button>
    </div>
  </div></header>
  <main class="page" id="view-root">
    <div class="view-pane${actP("overview")}" data-view-pane="overview">
      <section class="exec-header ${allOk ? "" : "is-degraded"}" id="exec-header"><div class="exec-top">
        <div class="exec-heading"><div class="status-badge"><span class="status-dot" aria-hidden="true"></span><span id="banner-status-text">${allOk ? "全部服务运行正常 · All systems operational" : `${rep.failedCount} 项服务探针异常 · Degraded`}</span></div><h1 class="exec-title">${escHtml(CFG.brandName)} · 全站运行概览</h1><p class="exec-sub">覆盖 ${zones} 个 Cloudflare Zone 实时边缘流量、D1 第一方预聚合埋点与 ${CHECKS.length} 项健康探针。按 <span class="keycap">⌘K</span> 直达任意项目。</p></div>
        <div class="exec-meta"><div class="exec-clock"><span class="exec-local" id="checked-local"></span><span id="checked-time">${rep.checkedAt.slice(0, 19).replace("T", " ")} UTC</span></div><span class="exec-zones-note">${zones} Zones · ${CFG.ownedDomains.length} 自有域 · ${MAJOR_CATS.length} 大主线 · v${CFG.version}</span></div>
      </div></section>
      <section class="incident-panel" id="incident-panel" aria-label="Degraded probes"></section>
      <section class="kpi-matrix" aria-label="Executive metrics">${kpiHtml}</section>
      <section class="telemetry-grid">
        <div class="panel">
          <div class="panel-head"><span class="panel-title">近 30 天全站流量趋势</span>${segBtns("trend-metric-tabs", "data-tmetric", [["uniques", "独立访客"], ["pageViews", "浏览量"], ["requests", "总请求"]], "uniques", "Trend metric")}</div>
          <div class="trend-chart-box"><svg class="trend-svg" id="trend-svg" role="img" aria-label="近 30 天流量趋势图"></svg><div class="trend-readout" id="trend-tip">悬停柱条查看每日独立访客、浏览量与总请求</div></div>
          <div class="uptime-block"><div class="uptime-head"><span class="panel-meta-muted">30 天每日巡检记录（UTC 00:25 &amp; 06:00）</span><span class="panel-meta" id="uptime-pct">100.00%</span></div><div class="uptime-bars" id="uptime-bars"></div><div class="history-foot"><span>30 天前</span><span>今天 (UTC ${rep.utcDate})</span></div><div class="history-tip" id="history-tip">悬停或点击柱条查看每日巡检明细</div></div>
        </div>
        <div class="panel">
          <div class="panel-head"><span class="panel-title">主线实时延迟对比</span><span class="tel-legend"><span class="tel-legend-item"><span class="dot-sm" style="color:var(--ok)"></span>&lt;300ms</span><span class="tel-legend-item"><span class="dot-sm" style="color:var(--warn)"></span>300–800ms</span><span class="tel-legend-item"><span class="dot-sm" style="color:var(--accent)"></span>&gt;800ms</span><span class="tel-legend-item"><span class="dot-sm" style="color:var(--err)"></span>异常</span></span></div>
          <div class="domain-chart-wrap"><div class="domain-bars" id="domain-bars"></div><div class="domain-scale-foot"><span>点击主线直达探针</span><span></span><div class="domain-scale-ticks" id="domain-scale-ticks"></div><span style="text-align:right">均值</span></div></div>
        </div>
      </section>
      <section class="ov-quick-grid">${quickCards}</section>
    </div>

    <div class="view-pane${actP("probes")}" data-view-pane="probes">
      <div class="sec-head is-view-top" id="health-section">
        <div><h1 class="sec-title">主线实时健康探针</h1><p class="sec-desc">按业务主线分组展示 ${CHECKS.length} 项端到端 HTTP / JSON 语义探针，含延迟刻度与单行重测</p></div>
        <div class="top-actions">${segBtns("probes-filter-tabs", "data-pfilter", [["all", `全部探针 (${rep.total})`, "probes-all-tab"], ["failed", `仅看异常 (${rep.failedCount})`, "probes-fail-tab", rep.failedCount > 0 ? "is-has-err" : ""]], "all", "Probe status filter")}<button type="button" class="btn" id="btn-toggle-all">展开全部</button></div>
      </div>
      <section class="groups-stack" id="service-groups"></section>
    </div>

    <div class="view-pane${actP("catalog")}" data-view-pane="catalog">
      <div class="sec-head is-view-top" id="navigator-section">
        <div><h1 class="sec-title">服务与端点台账</h1><p class="sec-desc">支持「业务主线 × 接口形态 × 路径层级 × 实时流量」四维检索，全量 ${totEp} 条端点</p></div>
        <div class="top-actions"><span class="filter-meta" id="fleet-count">显示 0 项</span><button type="button" class="btn" id="btn-batch-ping">批量 Ping</button></div>
      </div>
      <section class="major-grid" id="major-grid"></section>
      <section class="pinned-bar" id="pinned-bar"></section>
      <section class="nav-shell">
        <div class="nav-toolbar">
          <div class="toolbar-row">
            <div class="search-box" id="search-box">${svg("search", "search-icon")}<input id="search-input" type="search" placeholder="搜索主线、服务、域名、接口或 Worker" autocomplete="off"><span class="kbd">/</span><button type="button" class="search-clear" id="search-clear" aria-label="清除搜索">${svg("close")}</button></div>
            <div class="toolbar-right">
              <button type="button" class="btn mobile-filter-toggle" id="btn-mobile-filters"><span id="mobile-filter-label">筛选</span></button>
              ${segBtns("view-tabs", "data-view", [["table", "列表"], ["cards", "分组导航"], ["endpoints", `核心接口 (${coreEp})`, "tab-endpoints"]], "table", "View mode")}
              <select class="select-ctl" id="sort-select" aria-label="排序方式"><option value="default">默认排序</option><option value="v7-desc">7 天真人访客 ↓</option><option value="v30-desc">30 天真人访客 ↓</option><option value="v1-desc">今日真人访客 ↓</option><option value="req-desc">30 天总请求 ↓</option><option value="ms-asc">延迟低→高</option><option value="ms-desc">延迟高→低</option><option value="name">名称 A-Z</option></select>
            </div>
          </div>
          <div class="filter-drawer" id="filter-drawer">
            <div class="toolbar-row">
              ${segBtns("surface-tabs", "data-surface", [["all", "全部形态"], ["web", `网页 (${SURFACE_COUNTS.web})`], ["api", `API (${SURFACE_COUNTS.api})`], ["compute", `推理 (${SURFACE_COUNTS.compute})`], ["gateway", `网关 (${SURFACE_COUNTS.gateway})`], ["mail_mcp", `邮件/SSO (${SURFACE_COUNTS.mail_mcp})`], ["asset_seo", `脚本/SEO (${SURFACE_COUNTS.asset_seo})`]], "all", "Surface filter")}
              <div class="toolbar-right">${segBtns("tier-tabs", "data-tier", [["all", "全部层级"], ["root", "主域"], ["subdomain", `独立域名 (${subCnt})`], ["l1", `一级路径 (${l1Cnt})`], ["l2", `二级/API (${l2Cnt})`]], "all", "Tier filter")}</div>
            </div>
            <div class="toolbar-row"><div class="cat-chips" id="cat-chips"></div><div class="toolbar-right">${segBtns("status-tabs", "data-status", [["all", "全部状态"], ["probed", "已巡检"], ["failed", "仅异常"], ["pinned", "仅置顶"]], "all", "Status filter")}<button type="button" class="chip aux-toggle" id="btn-toggle-aux" aria-pressed="false">含 SEO/辅助页 (${SURFACE_COUNTS.asset_seo})</button><button type="button" class="reset-link" id="btn-reset">重置筛选</button></div></div>
          </div>
        </div>
        <div class="fleet-head" id="fleet-head"><div>产品 / 服务与聚合接口</div><div>形态与层级</div><div>主入口域名与路径</div><div>真人访客与流量</div><div style="text-align:right">状态与操作</div></div>
        <div class="fleet-body" id="fleet-body"></div>
        <div class="pager-bar" id="pager-bar" style="display:none"></div>
      </section>
    </div>

    <div class="view-pane${actP("traffic")}" data-view-pane="traffic">
      <div class="sec-head is-view-top" id="traffic-section">
        <div><h1 class="sec-title">边缘流量与全球分布</h1><p class="sec-desc">Cloudflare Edge GraphQL 零抽样日志：区分真人浏览器访客、AI 爬虫与搜索引擎，Natural Earth 110m 全球热力图</p></div>
        <div class="top-actions">${segBtns("traffic-win-tabs", "data-win", [["today", "今天 (24h)"], ["d7", "近 7 天"], ["d30", "近 30 天"]], "d7", "Traffic window")}<button type="button" class="btn" id="btn-refresh-traffic">刷新统计</button></div>
      </div>
      <section class="traffic-shell">
        <div class="panel"><div class="panel-head" style="margin-bottom:4px"><span class="panel-title">真实流量 vs AI 爬虫 / 搜索引擎 / 其他脚本拆解</span><span class="panel-meta-muted" id="traffic-updated">加载中...</span></div><div class="mix-bar" id="mix-bar"></div><div class="mix-legend" id="mix-legend"></div><div class="mix-caveat">口径说明：真人浏览器访客取 Cloudflare Edge 中非已认证爬虫且为标准浏览器 UA 的会话访问数，作趋势与量级参考。</div></div>
        <div class="traffic-split">
          <div class="panel">
            <div class="panel-head"><span class="panel-title">全球访客地域分布（Natural Earth 110m 等值图）</span>${segBtns("geo-mode-tabs", "data-geomode", [["human", "真人访客"], ["all", "全量请求"]], "human", "Geo mode")}</div>
            <div class="geo-map-stage" id="geo-map-stage"><svg class="geo-map-svg" id="geo-map-svg" role="img" aria-label="Natural Earth 110m 全球访客等值区域地图"></svg><div class="geo-float-tip" id="geo-float-tip"></div><div class="geo-map-footer"><div class="geo-legend"><span>低</span><span class="geo-swatches" id="geo-swatches"></span><span>高（对数分阶）</span></div><div class="geo-map-tip" id="geo-map-tip">悬停国家或下方排行行双向高亮</div></div></div>
            <div class="geo-list" id="geo-list"></div>
          </div>
          <div class="panel">
            <div class="panel-head"><span class="panel-title">逐站 / 逐页浏览排行（点击直达单项目分析）</span>${segBtns("top-scope-tabs", "data-topscope", [["sites", "独立站点 Top"], ["games", "Daily 游戏 Top"]], "sites", "Top scope")}</div>
            <div style="overflow-x:auto"><table class="top-table"><thead><tr><th>产品 / 页面</th><th class="r">今日</th><th class="r">7 天</th><th class="r">30 天</th><th class="r">请求</th><th class="r">真实%</th></tr></thead><tbody id="top-traffic-body"></tbody></table></div>
          </div>
        </div>
      </section>
    </div>

    <div class="view-pane${actP("telemetry")}" data-view-pane="telemetry">
      <div class="sec-head is-view-top" id="telemetry-section">
        <div><h1 class="sec-title">第一方埋点与事件分析</h1><p class="sec-desc">D1 预聚合 UV、事件属性（props）下钻拆解、实时事件流与外部引流/UTM 归因</p></div>
        <div class="top-actions">${segBtns("tel-sub-tabs", "data-telsub", [["overview", "总览"], ["events", "事件与属性"], ["stream", "实时事件流"]], "overview", "Telemetry view")}${segBtns("tel-ov-win-tabs", "data-telwin", [["today", "今天 (24h)"], ["d7", "近 7 天"], ["d30", "近 30 天"]], "d7", "Telemetry window")}<button type="button" class="btn" id="btn-refresh-tel-ov">刷新 D1</button><a class="btn btn-primary" href="${navHref("/integrate")}" data-nav="integrate">接入新项目</a></div>
      </div>
      <div class="tel-ov-root" id="tel-ov-body"><div class="pd-loading">切换至第一方埋点视图后自动拉取 D1 全站汇总...</div></div>
      <div class="v9-pane-sub" id="tel-events-root" style="display:none"></div>
    </div>

    <div class="view-pane${actP("funnels")}" data-view-pane="funnels">
      <div class="sec-head is-view-top" id="funnels-section">
        <div><h1 class="sec-title">转化漏斗与用户路径</h1><p class="sec-desc">自由编排 2–8 步跨会话漏斗、按设备/渠道拆解转化耗时，并追踪站内前后流转路径</p></div>
        <div class="top-actions">${segBtns("fun-mode-tabs", "data-funmode", [["funnel", "多步漏斗"], ["paths", "用户路径"]], "funnel", "Funnels mode")}<select class="select-ctl" id="fun-proj-select" aria-label="选择分析项目"></select>${segBtns("fun-win-tabs", "data-funwin", [["today", "24h"], ["d7", "7 天"], ["d30", "30 天"], ["d90", "90 天"]], "d7", "Funnel window")}</div>
      </div>
      <div id="funnels-root"><div class="pd-loading">加载漏斗与路径分析引擎...</div></div>
    </div>

    <div class="view-pane${actP("cohorts")}" data-view-pane="cohorts">
      <div class="sec-head is-view-top" id="cohorts-section">
        <div><h1 class="sec-title">留存矩阵、人群分群与用户画像</h1><p class="sec-desc">365 天 D1–D30 队列留存热力图、生命周期四象限、动态人群规则对比与单用户全链路时间轴</p></div>
        <div class="top-actions">${segBtns("coh-sub-tabs", "data-cohsub", [["retention", "留存与生命周期"], ["cohorts", "人群与对比"], ["persons", "用户目录"]], "retention", "Cohorts mode")}<select class="select-ctl" id="coh-proj-select" aria-label="选择项目范围"></select></div>
      </div>
      <div id="cohorts-root"><div class="pd-loading">加载留存与人群分析引擎...</div></div>
    </div>

    <div class="view-pane${actP("ai")}" data-view-pane="ai">
      <div class="sec-head is-view-top" id="ai-section">
        <div><h1 class="sec-title">AI 数据分析师与智能简报</h1><p class="sec-desc">自然语言问数（自动调用 D1 漏斗 / 留存 / 人群 / 异动工具链，每条结论附真实查询证据）与周期诊断周报</p></div>
        <div class="top-actions"><select class="select-ctl" id="ai-proj-select" aria-label="分析范围"></select>${segBtns("ai-win-tabs", "data-aiwin", [["today", "24h"], ["d7", "7 天"], ["d30", "30 天"]], "d7", "AI window")}<button type="button" class="btn btn-primary" id="btn-ai-briefing">生成本周简报</button></div>
      </div>
      <div id="ai-root"><div class="pd-loading">初始化 AI 分析师与简报归档...</div></div>
    </div>

    <div class="view-pane${actP("architecture")}" data-view-pane="architecture">
      <div class="sec-head is-view-top" id="arch-section"><div><h1 class="sec-title">系统架构拓扑与工程治理台账</h1><p class="sec-desc">多层边缘接入、垂直业务主线、横向底座与持久化集群互联结构</p></div></div>
      <section class="panel"><div class="panel-head" style="margin-bottom:12px"><span class="panel-title">${escHtml(CFG.brandName)} 系统架构与调用拓扑</span><span class="panel-meta-muted">悬停节点查看职责 · 点击主线进入台账筛选</span></div><div class="arch-svg-scroll" id="arch-svg-wrap">${ARCH_SVG}</div><div class="arch-tip-bar"><span id="arch-tip-text">悬停拓扑节点查看职责与链路详情</span></div><div style="overflow-x:auto"><table class="arch-table"><thead><tr><th>调用来源</th><th>目标底座</th><th>协议 / 接口</th><th>职责说明</th></tr></thead><tbody>${archRows}</tbody></table></div></section>
      <section class="gov-grid">${govCards}</section>
    </div>

    <div class="view-pane${actP("integrate")}" data-view-pane="integrate">
      <div class="sec-head is-view-top" id="integrate-section"><div><h1 class="sec-title">SDK 与 MCP 接入工作台</h1><p class="sec-desc">一站式生成防广告拦截脚本（/z/v1.js）、多端上报代码与 Streamable HTTP MCP 配置</p></div><div class="top-actions"><select class="select-ctl int-select" id="int-proj-select" aria-label="选择目标项目"></select><button type="button" class="btn btn-primary" id="int-test-btn">发送冒烟测试事件</button></div></div>
      <div class="int-root" id="int-body"></div>
    </div>

    <footer class="footer"><div class="footer-left"><span>${escHtml(CFG.brandName.toLowerCase())} ${CFG.version} (zanalytics) · Edge GraphQL + D1 Rollups + MCP · noindex</span><span class="footer-keys"><span class="keycap">⌘K</span> 快速跳转 <span class="keycap">T</span> 主题 <span class="keycap">Esc</span> 关闭</span></div><div class="footer-links">${footLinks}</div></footer>
  </main>
</div></div>
<div class="cmd-backdrop" id="cmd-backdrop" aria-hidden="true"></div>
<div class="cmd-modal" id="cmd-modal" role="dialog" aria-modal="true" aria-label="快速跳转与项目检索" aria-hidden="true"><div class="cmd-head">${svg("search")}<input id="cmd-input" type="search" placeholder="输入栏目名或任意项目名称 / 域名 / ID..." autocomplete="off"><button type="button" class="btn cmd-close-btn" id="cmd-close">Esc</button></div><div class="cmd-list" id="cmd-list"></div><div class="cmd-foot"><span><span class="keycap">↑</span> <span class="keycap">↓</span> 选择 · <span class="keycap">Enter</span> 打开</span><span>支持 10 个栏目与 ${ALL_SITES.length} 个项目</span></div></div>
<div class="drawer-backdrop" id="person-backdrop" aria-hidden="true"></div>
<aside class="proj-drawer" id="person-drawer" role="dialog" aria-modal="true" aria-labelledby="per-title" aria-hidden="true">
  <header class="pd-head"><div class="pd-head-top"><div class="pd-title-wrap"><div class="pd-badges" id="per-badges"></div><h2 class="pd-title" id="per-title">用户行为时间轴</h2><div class="pd-subtitle" id="per-subtitle"></div></div><div class="pd-head-acts"><button type="button" class="btn pd-close" id="per-close" aria-label="关闭用户画像">${svg("close")}</button></div></div></header>
  <div class="pd-body" id="per-body"></div>
</aside>
<div class="drawer-backdrop" id="proj-backdrop" aria-hidden="true"></div>
<aside class="proj-drawer" id="proj-drawer" role="dialog" aria-modal="true" aria-labelledby="pd-title" aria-hidden="true">
  <header class="pd-head">
    <div class="pd-head-top"><div class="pd-title-wrap"><div class="pd-badges" id="pd-badges"></div><h2 class="pd-title" id="pd-title">单项目数据分析</h2><div class="pd-subtitle" id="pd-subtitle"></div></div><div class="pd-head-acts"><a class="btn" id="pd-visit" href="#" target="_blank" rel="noopener"><span>访问</span></a><button type="button" class="btn" id="pd-copy-link">复制链接</button><button type="button" class="btn pd-close" id="pd-close" aria-label="关闭详情面板">${svg("close")}</button></div></div>
    <div class="pd-head-bar">${segBtns("pd-mode-tabs", "data-pmode", [["edge", "边缘流量 (Edge)"], ["telemetry", "第一方埋点与转化"]], "edge", "Analytics layer")}<div class="pd-head-right">${segBtns("pd-win-tabs", "data-pwin", [["today", "今天 24h"], ["d7", "近 7 天"], ["d30", "近 30 天"]], "d7", "Project window")}<span class="panel-meta-muted" id="pd-updated">--</span><button type="button" class="btn" id="pd-refresh">刷新</button></div></div>
  </header>
  <div class="pd-body" id="pd-body"></div>
</aside>
<script id="sentinel-data" type="application/json">${safeJson}</script>
<script src="${assetPrefix}/app.js?v=${CFG.assetVer}" defer></script></body></html>`;
}
