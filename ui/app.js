/* Zalize Analytics v8.0 — Unified Declarative Console (Zero-Dep ES2020) */
(() => {
  const $ = (id) => document.getElementById(id);
  const $$ = (sel, root = document) => root.querySelectorAll(sel);
  const DATA = JSON.parse($("sentinel-data").textContent);
  let CATALOG_LOADING = !Array.isArray(DATA.items);
  if (!Array.isArray(DATA.items)) DATA.items = [];
  const API_BASE = typeof DATA.apiBase === "string" ? DATA.apiBase : "";
  const CANONICAL_ORIGIN = DATA.canonicalOrigin || location.origin;
  const CANONICAL_HOST = DATA.canonicalHost || location.hostname;
  const DAILY_HOST = DATA.dailyTrafficHost || "";
  const INGEST_ORIGIN = DATA.ingestOrigin || location.origin;
  const INGEST_HOST = (() => { try { return new URL(INGEST_ORIGIN).hostname.toLowerCase(); } catch { return ""; } })();
  const BRAND_NAME = DATA.brandName || "Zalize Analytics";
  const MCP_SERVER_NAME = DATA.mcpServerName || "zalize-analytics-mcp";
  const AUTH_MODE = DATA.authMode || "sso";
  let WORLD_MAP = null, WORLD_MAP_LOADING = false;
  const PAGE_STEP = 40;

  const NAV_SECTIONS = {
    overview: { path: "/", group: "监控与资产", title: "运行概览" },
    probes: { path: "/probes", group: "监控与资产", title: "健康探针" },
    catalog: { path: "/catalog", group: "监控与资产", title: "资产台账" },
    traffic: { path: "/traffic", group: "产品分析", title: "边缘流量与地图" },
    telemetry: { path: "/telemetry", group: "产品分析", title: "埋点与事件" },
    funnels: { path: "/funnels", group: "产品分析", title: "漏斗与路径" },
    cohorts: { path: "/cohorts", group: "产品分析", title: "留存与人群" },
    ai: { path: "/ai", group: "AI 与底座", title: "AI 分析师" },
    architecture: { path: "/architecture", group: "AI 与底座", title: "架构与治理" },
    integrate: { path: "/integrate", group: "AI 与底座", title: "SDK 与 MCP 接入" },
  };
  const apiUrl = (p) => !API_BASE ? p : (p.startsWith("/api/status.json") ? API_BASE + p.slice(11) : (p.startsWith("/api/") ? API_BASE + p.slice(4) : API_BASE + p));
  const sectionUrlPath = (sec) => { const m = NAV_SECTIONS[sec] || NAV_SECTIONS.overview; return !API_BASE ? m.path : (m.path === "/" ? API_BASE : API_BASE + m.path); };
  const detectSection = (pathname) => {
    let p = String(pathname || "/");
    if (p.length > 1 && p.endsWith("/")) p = p.slice(0, -1);
    if (API_BASE && p.startsWith(API_BASE)) p = p.slice(API_BASE.length) || "/";
    if (p === "/status") p = "/"; else if (p.startsWith("/status/")) p = p.slice(7) || "/";
    const hit = Object.keys(NAV_SECTIONS).find((k) => NAV_SECTIONS[k].path === p);
    return hit || (DATA.initialSection && NAV_SECTIONS[DATA.initialSection] ? DATA.initialSection : "overview");
  };

  const state = {
    section: detectSection(location.pathname), win: "d7", geoMode: "human", topScope: "sites", trendMetric: "uniques",
    major: "all", surface: "all", tier: "all", cat: "all", status: "all", sort: "default", view: "table", includeAux: false,
    q: "", limit: PAGE_STEP, openAll: false, probeFilter: "all", autoRefresh: false, autoSec: 60,
    project: "", projMode: "edge", projWin: "d7", projMetric: "humanVisits", telMetric: "uv",
    telOvWin: "d7", telOvMetric: "uv", telActiveCount: 0, integrateProj: DATA.defaultProjectId || "main-site",
  };
  const projCache = Object.create(null), telCache = Object.create(null), telOvCache = Object.create(null), pingCache = Object.create(null);
  let checkToItemId = Object.create(null), checkMap = Object.create(null), pinnedIds = [], FLAT_ENDPOINTS = [];
  try { const p = JSON.parse(localStorage.getItem("zalize_status_pins") || "[]"); if (Array.isArray(p)) pinnedIds = p; } catch {}

  const rebuildItemLookup = () => {
    checkToItemId = Object.create(null);
    DATA.items.forEach((it) => {
      if (it.checkId) checkToItemId[it.checkId] = it.id;
      (it.endpoints || []).forEach((ep) => { if (ep.checkId && !checkToItemId[ep.checkId]) checkToItemId[ep.checkId] = it.id; });
    });
  };
  const rebuildCheckMap = () => { checkMap = Object.create(null); (DATA.report.results || []).forEach((r) => { checkMap[r.id] = r; }); };
  rebuildItemLookup(); rebuildCheckMap();

  const majorTitleMap = Object.fromEntries((DATA.majors || []).map((m) => [m.id, m.title]));
  const KIND_CLS = { public: "ml-public", commerce: "ml-commerce", grab: "ml-grab", satellite: "ml-satellite", infra: "ml-infra" };
  const MAINLINE_SHORT = { career: { label: "明线·求职", cls: "ml-public" }, tools_saas: { label: "明线·工具", cls: "ml-public" }, cdk_ops: { label: "暗线A·CDK", cls: "ml-commerce" }, grab_ops: { label: "暗线B·抢购", cls: "ml-grab" }, games: { label: "卫星·游戏", cls: "ml-satellite" }, infra_core: { label: "横向底座", cls: "ml-infra" } };
  const SURFACE_META = { web: { label: "网页应用", short: "网页", cls: "sf-web" }, api: { label: "业务 API", short: "API 接口", cls: "sf-api" }, compute: { label: "渲染 / AI 推理", short: "推理引擎", cls: "sf-compute" }, gateway: { label: "网关 / 中继 / 监控", short: "网关中继", cls: "sf-gateway" }, mail_mcp: { label: "邮件 / SSO / MCP", short: "邮件·SSO", cls: "sf-mail_mcp" }, asset_seo: { label: "静态脚本 / SEO / 沙盒", short: "脚本·SEO", cls: "sf-asset_seo" } };
  const COUNTRY_NAMES = { US: "美国", CN: "中国大陆", HK: "中国香港", TW: "中国台湾", MO: "中国澳门", SG: "新加坡", JP: "日本", KR: "韩国", GB: "英国", DE: "德国", FR: "法国", NL: "荷兰", BR: "巴西", IN: "印度", BD: "孟加拉", CA: "加拿大", AU: "澳大利亚", RU: "俄罗斯", ID: "印度尼西亚", VN: "越南", MY: "马来西亚", BE: "比利时", AR: "阿根廷", SE: "瑞典", IE: "爱尔兰", PL: "波兰", IT: "意大利", ES: "西班牙", MX: "墨西哥", PH: "菲律宾", TH: "泰国", TR: "土耳其", CH: "瑞士", FI: "芬兰", NO: "挪威", UA: "乌克兰", PK: "巴基斯坦", AT: "奥地利", CO: "哥伦比亚", CZ: "捷克", BG: "保加利亚", DK: "丹麦", PT: "葡萄牙", RO: "罗马尼亚", GR: "希腊", IL: "以色列", AE: "阿联酋", SA: "沙特阿拉伯", ZA: "南非", CL: "智利", PE: "秘鲁", NZ: "新西兰", HU: "匈牙利", SK: "斯洛伐克", HR: "克罗地亚", RS: "塞尔维亚", LT: "立陶宛", LV: "拉脱维亚", EE: "爱沙尼亚", BY: "白俄罗斯", KZ: "哈萨克斯坦", NG: "尼日利亚", EG: "埃及", KH: "柬埔寨", MM: "缅甸", NP: "尼泊尔", LK: "斯里兰卡", T1: "Tor 节点", XX: "未知地区" };
  const GAME_SUB_LABELS = { A1: "A1 派对/直播", B1: "B1 休闲街机", C1: "C1 AI 侦探/合成", C2: "C2 文字猜词", C3: "C3 地理历史", C4: "C4 视觉观察", C5: "C5 数独逻辑", C6: "C6 每日街机", C7: "C7 空间连线", C8: "C8 棋牌博弈", C9: "C9 策略/STEM", "G-HUB": "游戏主门户" };
  const GROUP_SHORT_NAMES = { career: "明线 · 升学与求职", tools_saas: "明线 · SaaS 与工具", cdk_ops: "暗线 A · AI CDK 商业", grab_ops: "暗线 B · 抢购集群", games: "卫星 · 游戏矩阵", infra_core: "横向底座 · 设施与 API" };
  const WIN_LABELS = { today: "今天 (24h)", d7: "近 7 天", d30: "近 30 天" };
  const DEVICE_LABELS = { desktop: "桌面端", mobile: "移动端", tablet: "平板", unknown: "其他" };
  const CACHE_LABELS = { hit: "HIT 命中", dynamic: "DYNAMIC 动态", miss: "MISS 未命中", revalidated: "REVALIDATED 协商", expired: "EXPIRED 过期", bypass: "BYPASS 绕过", stale: "STALE 容灾", none: "NONE 无缓存" };
  const PLATFORM_LABELS = { web: "Web 浏览器", miniprogram: "微信小程序", desktop: "桌面端", extension: "浏览器插件", api: "服务端 API" };

  /* ── Shared Formatting & UI Primitives ── */
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const shortUrl = (u) => String(u || "").replace(/^https?:\/\//, "");
  const fmtNum = (n) => { const v = +n || 0; return v >= 1e6 ? (v / 1e6).toFixed(2) + "M" : v >= 1e4 ? (v / 1e3).toFixed(1) + "k" : v.toLocaleString("en-US"); };
  const fmtAxis = (n) => { const v = +n || 0; return !v ? "0" : v >= 1e6 ? (v / 1e6).toFixed(v % 1e6 ? 1 : 0) + "M" : v >= 1e3 ? (v / 1e3).toFixed(v % 1e3 ? 1 : 0) + "k" : String(Math.round(v)); };
  const niceCeil = (v) => { if (v <= 0) return 10; const e = 10 ** Math.floor(Math.log10(v)), f = v / e; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * e; };
  const fmtBytes = (b) => { const v = +b || 0; return v >= 1073741824 ? (v / 1073741824).toFixed(2) + " GB" : v >= 1048576 ? (v / 1048576).toFixed(1) + " MB" : v >= 1024 ? (v / 1024).toFixed(0) + " KB" : v + " B"; };
  const fmtDurSec = (sec) => { const s = Math.max(0, Math.round(+sec || 0)); return s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`; };
  const tierLabel = (t) => t === "root" ? ["主域", "t-root"] : t === "subdomain" ? ["独立域名", "t-sub"] : t === "l1" ? ["一级路径", "t-l1"] : ["二级路径", "t-l2"];
  const surfaceInfo = (sf) => SURFACE_META[sf] || SURFACE_META.web;
  const mainlineBadge = (mid) => {
    if (MAINLINE_SHORT[mid]) return MAINLINE_SHORT[mid];
    const m = (DATA.majors || []).find((x) => x.id === mid);
    return m ? { label: m.shortLabel || m.tag || m.title || mid, cls: KIND_CLS[m.kind] || "ml-public" } : { label: mid, cls: "ml-satellite" };
  };
  const shortCatLabel = (it) => GAME_SUB_LABELS[it.cat] || it.catName || majorTitleMap[it.major] || it.major;
  const isPinned = (id) => pinnedIds.includes(id);
  const togglePin = (id) => {
    const i = pinnedIds.indexOf(id);
    if (i >= 0) pinnedIds.splice(i, 1); else pinnedIds.push(id);
    try { localStorage.setItem("zalize_status_pins", JSON.stringify(pinnedIds)); } catch {}
    renderPinnedBar(); renderFleet();
  };
  const formatLocalTime = (iso) => {
    const d = new Date(iso);
    if (isNaN(d)) return "";
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")} 本地`;
  };
  const copyText = (text, btn) => {
    const prev = btn ? btn.innerHTML : "";
    const flash = () => { if (!btn) return; btn.classList.add("ok"); btn.textContent = "已复制"; setTimeout(() => { btn.classList.remove("ok"); btn.innerHTML = prev; }, 1200); };
    navigator.clipboard?.writeText ? navigator.clipboard.writeText(text).then(flash).catch(flash) : flash();
  };

  // Unified SVG Bar + Polyline Chart Primitive (replaces 4 duplicated chart functions)
  function renderBarLineChart(svgId, tipId, { items, getVal, getLabel, getTip, defaultTipHtml, emptyText, emptyTip, W = 680, H = 164, color = "var(--accent)", ticks = [0, 0.5, 1], crosshair = true }) {
    const svg = $(svgId), tip = $(tipId);
    if (!svg || !tip) return;
    if (!items?.length) {
      svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
      svg.innerHTML = `<text x="${W / 2}" y="${H / 2 + 4}" text-anchor="middle" fill="var(--text-4)" font-size="12" font-family="var(--font-mono)">${esc(emptyText || "暂无趋势数据")}</text>`;
      tip.textContent = emptyTip || "当前窗口暂无记录";
      return;
    }
    const vals = items.map((d) => +getVal(d) || 0);
    const yMax = niceCeil(Math.max(1, ...vals));
    const effTicks = yMax <= 1 ? [0, 1] : ticks;
    const padL = 46, padR = 14, padT = 12, padB = 24, plotW = W - padL - padR, plotH = H - padT - padB;
    const step = plotW / items.length, bw = Math.max(4, Math.min(34, step - 4));
    const parts = [];
    effTicks.forEach((f) => {
      const y = (padT + plotH * (1 - f)).toFixed(1);
      parts.push(`<line class="${f === 0 ? "trend-axis-line" : "trend-grid-line"}" x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}"/>`);
      parts.push(`<text class="trend-axis-txt" x="${padL - 7}" y="${(+y + 3.5).toFixed(1)}" text-anchor="end">${fmtAxis(Math.round(yMax * f))}</text>`);
    });
    const pts = [];
    items.forEach((d, i) => {
      const bh = Math.max(2, (vals[i] / yMax) * plotH), cx = padL + (i + 0.5) * step, x = cx - bw / 2, y = padT + plotH - bh;
      pts.push(`${cx.toFixed(1)},${y.toFixed(1)}`);
      parts.push(`<rect class="trend-bar" style="fill:${color}" data-cx="${cx.toFixed(1)}" data-tip="${esc(getTip(d))}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="1.5"/>`);
    });
    if (pts.length >= 2) parts.push(`<polyline class="trend-line" style="stroke:${color}" points="${pts.join(" ")}"/>`);
    if (crosshair) parts.push(`<line class="trend-crosshair" data-xh="1" x1="-10" y1="${padT}" x2="-10" y2="${padT + plotH}" style="opacity:0"/>`);
    const mid = Math.floor(items.length / 2);
    parts.push(`<text class="trend-axis-txt" x="${padL}" y="${H - 5}">${esc(getLabel(items[0]))}</text>`);
    if (items.length > 2) parts.push(`<text class="trend-axis-txt" x="${(padL + (mid + 0.5) * step).toFixed(1)}" y="${H - 5}" text-anchor="middle">${esc(getLabel(items[mid]))}</text>`);
    parts.push(`<text class="trend-axis-txt" x="${W - padR}" y="${H - 5}" text-anchor="end">${esc(getLabel(items[items.length - 1]))}</text>`);
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.innerHTML = parts.join("");
    tip.innerHTML = defaultTipHtml;
    svg.onmouseover = (e) => {
      const b = e.target.closest(".trend-bar"); if (!b) return;
      $$(".trend-bar.is-active", svg).forEach((x) => x.classList.remove("is-active"));
      b.classList.add("is-active");
      const xh = svg.querySelector("[data-xh]");
      if (xh) { const cx = b.getAttribute("data-cx"); xh.setAttribute("x1", cx); xh.setAttribute("x2", cx); xh.style.opacity = "1"; }
      tip.innerHTML = `<span>${esc(b.getAttribute("data-tip"))}</span>`;
    };
    svg.onmouseleave = () => {
      $$(".trend-bar.is-active", svg).forEach((x) => x.classList.remove("is-active"));
      const xh = svg.querySelector("[data-xh]"); if (xh) xh.style.opacity = "0";
      tip.innerHTML = defaultTipHtml;
    };
  }

  const renderMixCells = (s, compact) => {
    const tot = Math.max(1, s.totalVisits), p = (v) => ((v / tot) * 100).toFixed(1);
    const pH = p(s.humanVisits), pA = p(s.aiBotVisits), pS = p(s.searchBotVisits), pO = Math.max(0, 100 - +pH - +pA - +pS).toFixed(1);
    const bar = `<div class="mix-bar"${compact ? ' style="margin:0 0 12px"' : ""}><div class="mix-seg mix-human" style="width:${pH}%"></div><div class="mix-seg mix-ai" style="width:${pA}%"></div><div class="mix-seg mix-search" style="width:${pS}%"></div><div class="mix-seg mix-other" style="width:${pO}%"></div></div>`;
    const rows = [
      ["真人浏览器" + (compact ? "" : "流量"), "var(--ok)", s.humanVisits, s.humanReqs, pH, "标准浏览器 UA 非认证爬虫"],
      ["AI 爬虫" + (compact ? "" : "与检索"), "var(--accent)", s.aiBotVisits, s.aiBotReqs, pA, "AI Crawler / AI Search"],
      ["搜索引擎" + (compact ? "" : "与预览"), "var(--teal)", s.searchBotVisits, s.searchBotReqs, pS, "Search Bot / Page Preview"],
      [compact ? "脚本/API" : "其他非浏览器流量", "var(--text-4)", s.otherVisits, s.otherReqs, pO, "API / SDK / curl / 探针脚本"],
    ];
    const grid = rows.map(([nm, dot, v, r, pct, desc]) => compact
      ? `<div class="pd-mix-cell"><div class="pd-mix-label"><span><span class="dot-sm" style="display:inline-block;color:${dot};margin-right:4px"></span>${nm}</span><span>${pct}%</span></div><div class="pd-mix-val">${fmtNum(v)}</div><div class="pd-mix-sub">请求 ${fmtNum(r)}</div></div>`
      : `<div class="mix-item"><div class="mix-item-head"><span style="display:inline-flex;align-items:center;gap:6px"><span class="dot-sm" style="color:${dot}"></span>${nm}</span><span style="font-family:var(--font-mono)">${pct}%</span></div><div class="mix-item-val">${fmtNum(v)}</div><div class="mix-item-sub">请求 ${fmtNum(r)} · ${desc}</div></div>`
    ).join("");
    return { bar, grid };
  };

  const renderRefPanel = (data, cls, headCls, titleCls, title) => {
    const refs = data.referrers || [], rMax = Math.max(1, refs[0]?.uv || 1);
    return `<section class="${cls}"><div class="${headCls}"><span class="${titleCls}">${title}</span><span class="panel-meta-muted">UV / PV</span></div><div class="pd-mini-list">${
      refs.map((r) => {
        const lbl = r.host === "(direct)" ? "直接访问 (Direct)" : r.host;
        return `<div class="pd-kv-row"><span class="pd-kv-name" title="${esc(lbl)}">${esc(lbl)}</span><span class="geo-bar"><span class="geo-fill" style="width:${Math.max(6, Math.round((r.uv / rMax) ** 0.55 * 100))}%"></span></span><span class="pd-num">${fmtNum(r.uv)}</span><span class="pd-num-muted">${fmtNum(r.pageviews)}</span></div>`;
      }).join("") || '<div class="panel-meta-muted">暂无外部来源记录</div>'
    }</div>${(data.utms || []).length ? `<div class="pd-pill-wrap">${data.utms.map((u) => `<span class="pd-stat-pill">UTM ${esc(u.source + (u.campaign ? "/" + u.campaign : ""))} <strong>${fmtNum(u.uv)}</strong></span>`).join("")}</div>` : ""}</section>`;
  };

  const renderEvtPanel = (data, cls, headCls, titleCls, title, withProject) => {
    const evts = data.events || [], plats = data.platforms || [];
    return `<section class="${cls}"><div class="${headCls}"><span class="${titleCls}">${title}</span><span class="panel-meta-muted">次数 / 人数</span></div><div class="pd-path-list">${
      evts.map((ev) => `<div class="pd-path-row"${withProject ? ` style="cursor:pointer" data-tel-open="${esc(ev.projectId)}"` : ""}><span class="pd-path-link"${withProject ? "" : ' style="cursor:default"'}>${esc(ev.name)}${withProject ? ` <span style="color:var(--text-4)">· ${esc(ev.projectName)}</span>` : ""}</span><span class="pd-num">${fmtNum(ev.count)} 次</span><span class="pd-num-muted">${fmtNum(ev.uv)} 人</span></div>`).join("")
      || '<div class="panel-meta-muted">暂无自定义转化事件（调用 window.zalizeTrack() 上报）</div>'
    }</div><div class="pd-pill-wrap">${plats.map((pl) => `<span class="pd-stat-pill">${esc(PLATFORM_LABELS[pl.platform] || pl.platform)} <strong>${fmtNum(pl.uv)} UV</strong></span>`).join("") || '<span class="pd-stat-pill">支持 Web · 微信小程序 · 桌面端 · 浏览器插件</span>'}</div></section>`;
  };

  /* ── Natural Earth 110m Choropleth Map ── */
  const chLevel = (v, m) => { if (!v || v <= 0 || !m) return 0; const r = Math.log1p(v) / Math.log1p(m); return r >= .86 ? 5 : r >= .68 ? 4 : r >= .5 ? 3 : r >= .32 ? 2 : 1; };
  function setGeoHighlight(iso, tipText) {
    const svg = $("geo-map-svg"), list = $("geo-list"), tip = $("geo-map-tip");
    if (svg) { $$(".is-hl", svg).forEach((e) => e.classList.remove("is-hl")); if (iso) $$(`[data-iso="${iso}"]`, svg).forEach((e) => e.classList.add("is-hl")); }
    if (list) { $$(".geo-row.is-hl", list).forEach((e) => e.classList.remove("is-hl")); if (iso) list.querySelector(`.geo-row[data-iso="${iso}"]`)?.classList.add("is-hl"); }
    if (tip && tipText) tip.textContent = tipText;
  }

  function renderGeoMap(geoArr, geoTot, mode) {
    const svg = $("geo-map-svg"), tip = $("geo-map-tip"), fTip = $("geo-float-tip"), stage = $("geo-map-stage"), sw = $("geo-swatches");
    if (!svg || !tip) return;
    const isAll = mode === "all", pref = isAll ? "--ch-a-" : "--ch-h-";
    if (sw) sw.innerHTML = '<span class="geo-sw" style="background:var(--map-land)" title="无 Top 记录"></span>' + [1, 2, 3, 4, 5].map((i) => `<span class="geo-sw" style="background:var(${pref}${i})"></span>`).join("");
    if (!WORLD_MAP?.countries) {
      svg.setAttribute("viewBox", "0 0 1000 448");
      svg.innerHTML = '<text x="500" y="224" text-anchor="middle" fill="var(--text-4)" font-size="13" font-family="var(--font-mono)">正在加载 Natural Earth 110m 矢量世界地图...</text>';
      return;
    }
    const byIso = Object.create(null), maxM = geoArr.length ? (isAll ? geoArr[0].reqs : geoArr[0].visits) || 1 : 1;
    geoArr.forEach((g, idx) => { const m = isAll ? g.reqs : g.visits; byIso[g.code] = { metric: m, rank: idx + 1, pct: ((m / geoTot) * 100).toFixed(1) + "%" }; });
    svg.setAttribute("viewBox", `0 ${WORLD_MAP.y0 || 4} ${WORLD_MAP.w || 1000} ${WORLD_MAP.h || 448}`);
    const grat = [150, 260, 370].map((y) => `<line class="geo-graticule" x1="0" y1="${y}" x2="1000" y2="${y}"/>`).concat([250, 500, 750].map((x) => `<line class="geo-graticule" x1="${x}" y1="0" x2="${x}" y2="460"/>`)).join("");
    const paths = WORLD_MAP.countries.map((c) => {
      const rec = byIso[c.c], lvl = rec ? chLevel(rec.metric, maxM) : 0, cn = COUNTRY_NAMES[c.c] || c.n || c.c;
      const msg = rec ? `#${rec.rank} [${c.c}] ${cn} · ${isAll ? "总请求 " : "真人访客 "}${fmtNum(rec.metric)} (${rec.pct})` : `[${c.c}] ${cn} · 未进入当前窗口 Top 15`;
      return `<path class="geo-country${lvl ? " has-data" : ""}" data-iso="${esc(c.c)}" data-tip="${esc(msg)}"${lvl ? ` style="fill:var(${pref}${lvl})"` : ""} d="${c.d}"/>`;
    }).join("");
    const dashes = (WORLD_MAP.dashes || []).map((d) => `<path class="geo-dash" d="${d}"/>`).join("");
    const hubs = ["SG", "HK", "TW", "MO"].map((code) => {
      const rec = byIso[code], pt = WORLD_MAP.hubs?.[code]; if (!rec || !pt) return "";
      const msg = `#${rec.rank} [${code}] ${COUNTRY_NAMES[code] || pt.n || code} · ${isAll ? "总请求 " : "真人访客 "}${fmtNum(rec.metric)} (${rec.pct})`;
      const cls = isAll ? " is-all" : "", r = Math.max(4, Math.min(8, 3.8 + Math.sqrt(rec.metric / maxM) * 4.5));
      return `<circle class="geo-hub-halo${cls}" cx="${pt.x}" cy="${pt.y}" r="${(r + 5.5).toFixed(1)}"/><circle class="geo-hub-dot${cls}" data-iso="${code}" data-tip="${esc(msg)}" cx="${pt.x}" cy="${pt.y}" r="${r.toFixed(1)}"/><circle class="geo-hub-hit" data-iso="${code}" data-tip="${esc(msg)}" cx="${pt.x}" cy="${pt.y}" r="10"/>`;
    }).join("");
    svg.innerHTML = grat + paths + dashes + hubs;
    const defTip = geoArr.length ? `热点第一：[${geoArr[0].code}] ${COUNTRY_NAMES[geoArr[0].code] || geoArr[0].code} · ${fmtNum(isAll ? geoArr[0].reqs : geoArr[0].visits)} (${(((isAll ? geoArr[0].reqs : geoArr[0].visits) / geoTot) * 100).toFixed(1)}%)` : "暂无地域热点数据";
    tip.textContent = defTip;
    svg.onmousemove = (e) => {
      const el = e.target.closest("[data-iso]");
      if (!el) { fTip?.classList.remove("is-visible"); return; }
      const msg = el.getAttribute("data-tip") || "";
      setGeoHighlight(el.getAttribute("data-iso"), msg);
      if (fTip && stage) {
        const rect = stage.getBoundingClientRect(), rx = e.clientX - rect.left, ly = Math.max(36, e.clientY - rect.top - 8);
        fTip.classList.remove("is-flip-left", "is-flip-right");
        let lx = rx;
        if (rx > rect.width - 175) { lx = Math.min(rect.width - 10, rx - 8); fTip.classList.add("is-flip-left"); }
        else if (rx < 175) { lx = Math.max(10, rx + 8); fTip.classList.add("is-flip-right"); }
        fTip.textContent = msg; fTip.style.left = `${lx}px`; fTip.style.top = `${ly}px`; fTip.classList.add("is-visible");
      }
    };
    svg.onmouseleave = () => { fTip?.classList.remove("is-visible"); setGeoHighlight("", defTip); };
  }

  /* ── URL State, Theme & Header Timestamps ── */
  const readUrlState = () => {
    try {
      const sp = new URLSearchParams(location.search);
      if (["today", "d7", "d30"].includes(sp.get("win"))) state.win = sp.get("win");
      if (sp.get("major") && majorTitleMap[sp.get("major")]) state.major = sp.get("major");
      if (SURFACE_META[sp.get("surface")]) state.surface = sp.get("surface");
      if (["all", "root", "subdomain", "l1", "l2"].includes(sp.get("tier"))) state.tier = sp.get("tier");
      if (["all", "probed", "failed", "pinned"].includes(sp.get("status"))) state.status = sp.get("status");
      if (["default", "v7-desc", "v30-desc", "v1-desc", "req-desc", "ms-asc", "ms-desc", "name"].includes(sp.get("sort"))) state.sort = sp.get("sort");
      if (["table", "cards", "endpoints"].includes(sp.get("view"))) state.view = sp.get("view");
      if (sp.get("aux") === "1" || state.surface === "asset_seo") state.includeAux = true;
      if (sp.get("q")) state.q = sp.get("q");
      if (sp.get("project")) state.project = sp.get("project").trim();
      if (["telemetry", "edge"].includes(sp.get("tab"))) state.projMode = sp.get("tab");
    } catch {}
  };
  const buildSectionSearch = (sec) => {
    const sp = new URLSearchParams();
    if (["overview", "catalog", "traffic"].includes(sec) && state.win !== "d7") sp.set("win", state.win);
    if (sec === "catalog") {
      [["major", "all"], ["surface", "all"], ["tier", "all"], ["status", "all"], ["sort", "default"], ["view", "table"]].forEach(([k, d]) => { if (state[k] !== d) sp.set(k, state[k]); });
      if (state.includeAux) sp.set("aux", "1");
      if (state.q.trim()) sp.set("q", state.q.trim());
    }
    if (state.project) { sp.set("project", state.project); if (state.projMode === "telemetry") sp.set("tab", "telemetry"); }
    const qs = sp.toString();
    return qs ? "?" + qs : "";
  };
  const syncUrlState = () => { try { history.replaceState(null, "", location.pathname + buildSectionSearch(state.section)); } catch {} };
  readUrlState();

  const savedTheme = (() => { try { return localStorage.getItem("zalize_status_theme"); } catch { return null; } })();
  if (savedTheme === "light" || savedTheme === "dark") document.documentElement.setAttribute("data-theme", savedTheme);
  const syncThemeLabel = () => { const l = $("theme-label"); if (l) l.textContent = document.documentElement.getAttribute("data-theme") === "dark" ? "浅色" : "深色"; };
  const toggleTheme = () => {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    try { localStorage.setItem("zalize_status_theme", next); } catch {}
    syncThemeLabel();
  };
  syncThemeLabel(); $("btn-theme").onclick = toggleTheme;
  const syncHeaderTimes = () => { $("checked-local").textContent = formatLocalTime(DATA.report.checkedAt); $("checked-time").textContent = String(DATA.report.checkedAt || "").slice(0, 19).replace("T", " ") + " UTC"; };
  syncHeaderTimes();

  /* ── Traffic Lookups ── */
  const getWinData = (w) => DATA.traffic?.windows?.[w || state.win] || null;
  const extractPathKey = (u) => { try { const p = new URL(u).pathname.split("/").filter(Boolean)[0]; return p ? "/" + p.toLowerCase() + "/" : "/"; } catch { return "/"; } };
  const isNonHtml = (it) => it && (it.surface === "api" || it.surface === "compute" || /\/api\/|\.(js|txt|xml)$|\/healthz?$|\/relay\/health$/i.test(it.url || ""));

  function lookupItemTraffic(it, winKey) {
    const wd = getWinData(winKey);
    if (!wd) return null;
    if (!wd.hosts && !wd.dailyPaths && !wd.rootPaths) return { pending: true };
    const host = (it.host || "").toLowerCase();
    if (it.isSubEndpoint && isNonHtml(it)) return { hv: 0, tv: 0, hr: 0, tr: 0, bytes: 0, scope: "api" };
    if (DAILY_HOST && host === DAILY_HOST) {
      if (it.id === "daily-portal-hub") return { scope: "exact", ...(wd.hosts?.[DAILY_HOST] || { hv: 0, tv: 0, hr: 0, tr: 0 }) };
      return { scope: "exact", ...(wd.dailyPaths?.[extractPathKey(it.url)] || { hv: 0, tv: 0, hr: 0, tr: 0 }) };
    }
    if (INGEST_HOST && host === INGEST_HOST && it.tier !== "root") {
      const rp = wd.rootPaths?.[extractPathKey(it.url)];
      if (rp) return { scope: "exact", ...rp };
      if (it.isSubEndpoint) return { hv: 0, tv: 0, hr: 0, tr: 0, scope: "exact" };
    }
    if (it.isSubEndpoint) return { scope: "host", ...(wd.hosts?.[host] || { hv: 0, tv: 0, hr: 0, tr: 0 }) };
    return { scope: "exact", ...(wd.hosts?.[host] || { hv: 0, tv: 0, hr: 0, tr: 0 }) };
  }

  function itemTriTraffic(it) {
    const t1 = lookupItemTraffic(it, "today"), t7 = lookupItemTraffic(it, "d7"), t30 = lookupItemTraffic(it, "d30");
    if (!t1 && !t7 && !t30) return null;
    if (t1?.pending || t7?.pending || t30?.pending) return { pending: true };
    return { scope: t7?.scope || t30?.scope || t1?.scope || "exact", v1: t1?.hv || 0, v7: t7?.hv || 0, v30: t30?.hv || 0, r7: t7?.tr || 0, r30: t30?.tr || 0, tv7: t7?.tv || 0, tv30: t30?.tv || 0 };
  }

  /* ── Executive KPIs, Traffic & Overview Charts ── */
  function renderCoverTrafficKpis() {
    const wd = getWinData(state.win), wl = WIN_LABELS[state.win] || state.win;
    if (!wd?.summary) {
      $("kpi-human-val").textContent = "--"; $("kpi-human-share").textContent = "等待统计";
      $("kpi-human-sub").textContent = "点击流量区“刷新统计”拉取多 Zone 边缘数据";
      $("kpi-total-val").textContent = "--"; $("kpi-total-tag").textContent = wl; $("kpi-total-sub").textContent = "全站边缘请求与带宽";
      return;
    }
    const s = wd.summary, v = (k) => fmtNum(getWinData(k)?.summary?.humanVisits || 0);
    $("kpi-human-val").innerHTML = `${fmtNum(s.humanVisits)}<span class="kpi-val-sm">${wl}</span>`;
    $("kpi-human-share").textContent = `真实占比 ${s.humanSharePct}%`;
    $("kpi-human-sub").textContent = `今日 ${v("today")} · 7天 ${v("d7")} · 30天 ${v("d30")}`;
    $("kpi-total-val").innerHTML = `${fmtNum(s.totalVisits)}<span class="kpi-val-sm">总访客</span>`;
    $("kpi-total-tag").textContent = fmtBytes(s.totalBytes);
    $("kpi-total-sub").textContent = `总请求 ${fmtNum(s.totalReqs)} · 真人请求 ${fmtNum(s.humanReqs)}`;
  }

  function renderMainlineHealthKpi() {
    const res = DATA.report.results || [], deg = [];
    DATA.groups.forEach((g) => { const f = res.filter((r) => r.group === g.id && !r.ok).length; if (f) deg.push(`${mainlineBadge(g.id).label} (${f})`); });
    $("kpi-mainlines-val").innerHTML = `${DATA.groups.length - deg.length} / ${DATA.groups.length}<span class="kpi-val-sm">主线全通</span>`;
    $("kpi-mainlines-tag").textContent = deg.length ? `${deg.length} 条告警` : "全线健康";
    $("kpi-mainlines-tag").className = "kpi-tag" + (deg.length ? " is-err" : "");
    $("kpi-mainlines-sub").textContent = deg.length ? `异常主线：${deg.join(" · ")}` : "主线实时健康汇总";
  }

  function renderTrafficSection() {
    const wd = getWinData(state.win), upd = $("traffic-updated"), mixB = $("mix-bar"), mixL = $("mix-legend"), geoB = $("geo-list"), topB = $("top-traffic-body");
    if (!wd?.summary) {
      upd.textContent = "尚未拉取统计快照"; mixB.innerHTML = ""; geoB.innerHTML = ""; topB.innerHTML = "";
      mixL.innerHTML = '<div style="grid-column:1/-1;padding:16px;color:var(--text-3);font-size:13px">暂无流量数据，请点击右侧“刷新统计”。</div>';
      return;
    }
    const zN = DATA.traffic?.zonesCovered > 1 ? ` · 聚合 ${DATA.traffic.zonesCovered} Zones` : "";
    upd.textContent = `${WIN_LABELS[state.win]}${zN} · 更新于 ${String(DATA.traffic.fetchedAt || "").slice(0, 19).replace("T", " ")} UTC`;
    const m = renderMixCells(wd.summary, false);
    mixB.outerHTML = m.bar.replace('<div class="mix-bar"', '<div class="mix-bar" id="mix-bar"');
    mixL.innerHTML = m.grid;

    const geoArr = state.geoMode === "human" ? (wd.geoHuman || []) : (wd.geoAll || []);
    const geoTot = geoArr.reduce((a, g) => a + (state.geoMode === "human" ? g.visits : g.reqs), 0) || 1;
    const geoMax = geoArr.length ? (state.geoMode === "human" ? geoArr[0].visits : geoArr[0].reqs) || 1 : 1;
    renderGeoMap(geoArr, geoTot, state.geoMode);
    geoB.innerHTML = geoArr.slice(0, 10).map((g, idx) => {
      const met = state.geoMode === "human" ? g.visits : g.reqs, pct = ((met / geoTot) * 100).toFixed(1) + "%", cn = COUNTRY_NAMES[g.code] || g.code;
      const msg = `#${idx + 1} [${g.code}] ${cn} · ${state.geoMode === "all" ? "总请求 " : "真人访客 "}${fmtNum(met)} (${pct})`;
      return `<div class="geo-row" data-iso="${esc(g.code)}" data-tip="${esc(msg)}"><span class="geo-code">${esc(g.code)}</span><span class="geo-name">${esc(cn)}</span><span class="geo-bar"><span class="geo-fill ${state.geoMode === "all" ? "is-all" : ""}" style="width:${Math.max(6, Math.round((met / geoMax) ** 0.55 * 100))}%"></span></span><span class="geo-val">${fmtNum(met)}</span><span class="geo-pct">${pct}</span></div>`;
    }).join("") || '<div style="color:var(--text-4);font-size:12px">暂无地域记录</div>';
    geoB.onmouseover = (e) => { const r = e.target.closest(".geo-row"); if (r) setGeoHighlight(r.getAttribute("data-iso"), r.getAttribute("data-tip")); };
    geoB.onmouseleave = () => setGeoHighlight("", "");

    if (CATALOG_LOADING || (!wd.hosts && !wd.dailyPaths)) {
      topB.innerHTML = '<tr><td colspan="6" style="color:var(--text-4);text-align:center;padding:18px">正在异步加载逐站与逐页明细...</td></tr>';
      return;
    }
    const rows = [], seenH = Object.create(null);
    const pool = state.topScope === "games"
      ? DATA.items.filter((it) => it.major === "games" && DAILY_HOST && it.host === DAILY_HOST && it.id !== "daily-portal-hub")
      : DATA.items.filter((it) => it.tier === "subdomain" || it.tier === "root" || it.id === "daily-portal-hub");
    pool.forEach((it) => {
      const h = (it.host || "").toLowerCase();
      if (state.topScope !== "games") { if (seenH[h]) return; seenH[h] = 1; }
      const tri = itemTriTraffic(it); if (!tri) return;
      const curV = state.win === "today" ? tri.v1 : (state.win === "d30" ? tri.v30 : tri.v7);
      const curR = state.win === "d30" ? tri.r30 : tri.r7, curTV = state.win === "d30" ? tri.tv30 : tri.tv7;
      rows.push({ id: it.id, name: it.name, url: it.url, sub: state.topScope === "games" ? shortUrl(it.url) : h, major: it.major, v1: tri.v1, v7: tri.v7, v30: tri.v30, reqs: curR, share: curTV > 0 ? Math.min(100, Math.round((curV / curTV) * 100)) : (curV > 0 ? 100 : 0), sortKey: curV });
    });
    rows.sort((a, b) => b.sortKey - a.sortKey || b.v30 - a.v30);
    topB.innerHTML = rows.slice(0, 14).map((r) => {
      const ml = mainlineBadge(r.major);
      return `<tr><td><div class="top-host"><div class="top-host-head"><button type="button" class="top-host-btn" data-inspect="${esc(r.id)}"><span class="top-host-name">${esc(r.name)}</span></button><span class="ml-tag ${ml.cls}">${esc(ml.label)}</span><a class="top-host-ext" href="${esc(r.url)}" target="_blank" rel="noopener"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg></a></div><span class="top-host-sub">${esc(r.sub)}</span></div></td><td class="r">${fmtNum(r.v1)}</td><td class="r" style="color:var(--text);font-weight:500">${fmtNum(r.v7)}</td><td class="r">${fmtNum(r.v30)}</td><td class="r">${fmtNum(r.reqs)}</td><td class="r" style="color:var(--ok)">${r.share}%</td></tr>`;
    }).join("") || '<tr><td colspan="6" style="color:var(--text-4);text-align:center;padding:18px">暂无排行数据</td></tr>';
  }

  function renderDailyTrend() {
    const arr = DATA.traffic?.dailyTrend || [], mK = state.trendMetric || "uniques";
    const mLbl = { uniques: "独立访客", pageViews: "浏览量", requests: "总请求" }[mK] || "独立访客";
    const latest = arr[arr.length - 1], avg = arr.length ? Math.round(arr.reduce((s, d) => s + (+d[mK] || 0), 0) / arr.length) : 0;
    renderBarLineChart("trend-svg", "trend-tip", {
      items: arr, W: 620, H: 176, ticks: [0, 0.333, 0.667, 1],
      getVal: (d) => d[mK], getLabel: (d) => d.date,
      getTip: (d) => `${d.date} · 独立访客 ${fmtNum(d.uniques)} · 浏览量 ${fmtNum(d.pageViews)} · 总请求 ${fmtNum(d.requests)}`,
      defaultTipHtml: latest ? `<span>最新 (${esc(latest.date)}) · ${mLbl} <strong>${fmtNum(latest[mK])}</strong> · ${mK === "pageViews" ? "独立访客 " + fmtNum(latest.uniques) : "浏览量 " + fmtNum(latest.pageViews)}</span><span style="color:var(--text-4)">30d 日均 ${fmtNum(avg)} · 全量 Edge</span>` : "暂无 30 天趋势数据",
      emptyText: "暂无 30 天趋势数据", emptyTip: "暂无 30 天趋势数据",
    });
  }

  function renderIncidents() {
    const box = $("incident-panel"), failed = (DATA.report.results || []).filter((r) => !r.ok);
    box.classList.toggle("is-visible", failed.length > 0);
    if (!failed.length) { box.innerHTML = ""; return; }
    box.innerHTML = `<div class="incident-head"><span>当前异常探针明细（${failed.length} 项）</span><span style="font-family:var(--font-mono);font-weight:400">可点击右侧单条即时重测</span></div><div class="incident-list">${
      failed.map((r) => {
        const ml = mainlineBadge(r.group), st = r.status ? `HTTP ${r.status}` : "ERR", re = String(r.error || "failed").trim();
        const errTxt = re && re.toUpperCase() !== st.toUpperCase() ? `${st} · ${re}` : (re || st);
        return `<div class="incident-item"><div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap"><span class="ml-tag ${ml.cls}">${esc(ml.label)}</span><strong>${esc(r.label || r.id)}</strong><a class="mono-url" href="${esc(r.url)}" target="_blank" rel="noopener">${esc(shortUrl(r.url))}</a></div><div class="row-acts"><span class="incident-err">${esc(errTxt)}</span><button type="button" class="mini-btn" data-probe-id="${esc(r.id)}" data-probe-retry="${esc(r.url)}">重测</button></div></div>`;
      }).join("")}</div>`;
  }

  function renderHistory() {
    const wrap = $("uptime-bars"), tip = $("history-tip"), byD = Object.fromEntries((DATA.history || []).map((h) => [h.date, h]));
    const today = new Date(DATA.report.utcDate + "T00:00:00Z");
    let tot = 0, pass = 0, days = 0; const slots = [];
    for (let i = 29; i >= 0; i--) {
      const d = new Date(today.getTime() - i * 86400000).toISOString().slice(0, 10), h = byD[d];
      let cls = "ubar", lbl = `${d} · 尚未建档`;
      if (h) { days++; tot += h.total; pass += h.passed; cls += h.ok ? " ok" : (h.passed >= h.total - 3 ? " warn" : " err"); lbl = `${d} · ${h.passed}/${h.total} 探针通过 · 平均延迟 ${h.avgMs || 0}ms`; }
      slots.push(`<div class="${cls}" data-tip="${esc(lbl)}" title="${esc(lbl)}"></div>`);
    }
    wrap.innerHTML = slots.join("");
    $("uptime-pct").textContent = `${tot ? ((pass / tot) * 100).toFixed(2) : "100.00"}% · 已记录 ${days}/30 天`;
    wrap.onmouseover = wrap.onclick = (e) => { const el = e.target.closest(".ubar"); if (el) tip.textContent = el.getAttribute("data-tip"); };
  }

  function renderDomainBars() {
    const box = $("domain-bars"), scaleBox = $("domain-scale-ticks"), res = DATA.report.results || [];
    const stats = DATA.groups.map((g) => {
      const arr = res.filter((r) => r.group === g.id), fails = arr.filter((r) => !r.ok).length;
      const avg = arr.length ? Math.round(arr.reduce((s, r) => s + (r.ms || 0), 0) / arr.length) : 0;
      return { id: g.id, name: GROUP_SHORT_NAMES[g.id] || g.title, total: arr.length, passed: arr.length - fails, fails, avg };
    });
    const scaleMax = Math.max(1000, Math.ceil(Math.max(800, ...stats.map((x) => x.avg)) / 200) * 200);
    const p3 = ((300 / scaleMax) * 100).toFixed(1), p8 = ((800 / scaleMax) * 100).toFixed(1);
    box.innerHTML = stats.map((s) => {
      const cls = s.fails ? "is-err" : s.avg >= 800 ? "is-slow" : s.avg >= 300 ? "is-mid" : "";
      return `<button type="button" class="dbar-row" data-jump-group="${esc(s.id)}"><span class="dbar-name">${esc(s.name)}</span><span class="dbar-pass ${s.fails ? "err" : ""}">${s.passed}/${s.total}</span><span class="dbar-track"><span class="dbar-guide" style="left:${p3}%"></span><span class="dbar-guide" style="left:${p8}%"></span><span class="dbar-fill ${cls}" style="width:${Math.max(4, Math.min(100, Math.round((s.avg / scaleMax) * 100)))}%"></span></span><span class="dbar-ms">${s.avg} ms</span></button>`;
    }).join("");
    if (scaleBox) scaleBox.innerHTML = `<span>0</span><span>${Math.round(scaleMax / 2)}ms</span><span>${scaleMax}ms</span>`;
  }
  $("domain-bars").onclick = (e) => {
    const b = e.target.closest("[data-jump-group]"); if (!b) return;
    const gid = b.getAttribute("data-jump-group");
    navigateToSection("probes");
    setTimeout(() => { const c = document.querySelector(`.svc-group[data-gid="${gid}"]`); if (!c) return; c.classList.add("is-open", "is-highlight"); c.scrollIntoView({ behavior: "smooth", block: "center" }); setTimeout(() => c.classList.remove("is-highlight"), 1600); }, 40);
  };

  /* ── Probes Accordions ── */
  function renderGroups() {
    const box = $("service-groups"), res = DATA.report.results || [], maxMs = Math.max(600, ...res.map((r) => r.ms || 0));
    const anyFail = res.some((r) => !r.ok), onlyF = state.probeFilter === "failed", totF = res.filter((r) => !r.ok).length;
    $$("#probes-filter-tabs [data-pfilter]").forEach((b) => b.classList.toggle("active", b.getAttribute("data-pfilter") === state.probeFilter));
    if ($("probes-all-tab")) $("probes-all-tab").textContent = `全部探针 (${res.length})`;
    if ($("probes-fail-tab")) { $("probes-fail-tab").textContent = `仅看异常 (${totF})`; $("probes-fail-tab").classList.toggle("is-has-err", totF > 0); }

    const html = DATA.groups.map((g, idx) => {
      const all = res.filter((r) => r.group === g.id), fails = all.filter((r) => !r.ok).length;
      const items = (onlyF ? all.filter((r) => !r.ok) : [...all]).sort((a, b) => Number(a.ok) - Number(b.ok));
      if (onlyF && !items.length) return "";
      const avg = all.length ? Math.round(all.reduce((s, r) => s + (r.ms || 0), 0) / all.length) : 0;
      const open = onlyF || state.openAll || fails > 0 || (!anyFail && idx === 0), ml = mainlineBadge(g.id);
      const rows = items.map((r) => {
        const tl = tierLabel(r.tier), det = r.error || r.detail || r.date || (r.bytes ? (r.bytes / 1024).toFixed(1) + " KB" : "ok");
        const bc = !r.ok ? "is-err" : r.ms >= 800 ? "slow" : r.ms >= 300 ? "mid" : "";
        return `<div class="svc-row"><div class="svc-name"><span class="dot-sm" style="color:${r.ok ? "var(--ok)" : "var(--err)"}"></span><a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.label || r.id)}</a></div><div><span class="tier-badge ${tl[1]}">${tl[0]}</span></div><a class="mono-url" href="${esc(r.url)}" target="_blank" rel="noopener">${esc(shortUrl(r.url))}</a><div class="svc-metrics"><div class="num">${r.status}</div><div class="ms-cell"><span class="ms-bar"><span class="ms-fill ${bc}" style="width:${Math.max(6, Math.min(100, Math.round(((r.ms || 0) / maxMs) * 100)))}%"></span></span><span>${r.ms} ms</span></div><div class="detail-cell ${r.ok ? "" : "is-err"}">${esc(det)}</div></div><div class="svc-acts">${checkToItemId[r.id] ? `<button type="button" class="mini-btn icon-btn" data-inspect="${esc(checkToItemId[r.id])}" title="查看项目数据"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg></button>` : ""}<button type="button" class="mini-btn icon-btn" data-copy="${esc(r.url)}" title="复制 URL"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg></button><button type="button" class="mini-btn icon-btn" data-probe-id="${esc(r.id)}" data-probe-retry="${esc(r.url)}" title="即时重测"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg></button></div></div>`;
      }).join("");
      return `<article class="svc-group ${open ? "is-open" : ""}" data-gid="${g.id}"><button type="button" class="svc-group-head"><div class="svc-group-left"><svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m9 18 6-6-6-6"/></svg><span class="ml-tag ${ml.cls}">${esc(ml.label)}</span><span class="svc-group-name">${esc(g.title)}</span><span class="svc-group-sub">${esc(g.subtitle)}</span></div><div class="svc-group-right"><span class="svc-avg">avg ${avg}ms</span><span class="svc-pill ${fails ? "err" : ""}"><span class="dot-sm"></span>${fails ? fails + " 项异常" : `${all.length}/${all.length} 正常`}</span></div></button><div class="svc-rows">${rows}</div></article>`;
    }).filter(Boolean).join("");
    box.innerHTML = html || `<div class="panel" style="text-align:center;color:var(--ok);padding:28px 18px;font-family:var(--font-mono);font-size:13px">全部 ${res.length} 项探针运行正常，当前无异常项</div>`;
    $$(".svc-group-head", box).forEach((b) => { b.onclick = () => b.parentElement.classList.toggle("is-open"); });
  }
  if ($("probes-filter-tabs")) $("probes-filter-tabs").onclick = (e) => { const b = e.target.closest("[data-pfilter]"); if (b) { state.probeFilter = b.getAttribute("data-pfilter"); renderGroups(); } };
  $("service-groups").onclick = (e) => {
    const ins = e.target.closest("[data-inspect]"); if (ins) return openProjectDrawer(ins.getAttribute("data-inspect"));
    const cp = e.target.closest("[data-copy]"); if (cp) return copyText(cp.getAttribute("data-copy"), cp);
    const rt = e.target.closest("[data-probe-retry]"); if (rt) return retestProbeRow(rt.getAttribute("data-probe-id") || "", rt.getAttribute("data-probe-retry"), rt);
  };
  $("incident-panel").onclick = (e) => { const rt = e.target.closest("[data-probe-retry]"); if (rt) retestProbeRow(rt.getAttribute("data-probe-id") || "", rt.getAttribute("data-probe-retry"), rt); };
  $("btn-toggle-all").onclick = function () { state.openAll = !state.openAll; this.textContent = state.openAll ? "折叠全部" : "展开全部"; $$(".svc-group").forEach((g) => g.classList.toggle("is-open", state.openAll)); };

  /* ── Architecture Diagram Interactions ── */
  if ($("arch-svg-wrap") && $("arch-tip-text")) {
    $("arch-svg-wrap").onmouseover = (e) => { const n = e.target.closest(".arch-node"); if (n?.getAttribute("data-arch-tip")) $("arch-tip-text").textContent = n.getAttribute("data-arch-tip"); };
    $("arch-svg-wrap").onclick = (e) => {
      const n = e.target.closest(".arch-node"); if (!n) return;
      const maj = n.getAttribute("data-arch-major"), nav = n.getAttribute("data-arch-nav"), u = n.getAttribute("data-arch-url");
      if (maj && majorTitleMap[maj]) { state.major = maj; state.cat = "all"; state.limit = 200; navigateToSection("catalog"); syncControlUI(); syncUrlState(); renderMajors(); renderSubChips(); renderFleet(); }
      else if (nav && NAV_SECTIONS[nav]) navigateToSection(nav);
      else if (u) window.open(u, "_blank", "noopener");
    };
  }

  /* ── Catalog, Mainlines & Multi-Axis Fleet Navigator ── */
  const collectProbes = (it) => {
    const seen = Object.create(null), out = [];
    const add = (id) => { if (id && checkMap[id] && !seen[id]) { seen[id] = 1; out.push(checkMap[id]); } };
    add(it.checkId); (it.endpoints || []).forEach((ep) => add(ep.checkId));
    return out;
  };
  const itemLatency = (it) => typeof pingCache[it.url]?.ms === "number" ? pingCache[it.url].ms : (it.checkId && checkMap[it.checkId] ? checkMap[it.checkId].ms || 0 : (collectProbes(it)[0]?.ms ?? null));
  const itemHasFailure = (it) => pingCache[it.url] ? !pingCache[it.url].ok : collectProbes(it).some((r) => !r.ok);
  const itemMatchesSurface = (it, sf) => sf === "all" || it.surface === sf || (it.endpoints || []).some((ep) => ep.surface === sf);
  const itemHealth = (it) => {
    if (pingCache[it.url]) { const p = pingCache[it.url]; return { dot: `<span class="dot-sm" style="color:${p.ok ? "var(--ok)" : "var(--err)"}"></span>`, label: p.ok ? `${p.status} · ${p.ms}ms` : `ERR ${p.status}`, cls: `mini-btn ${p.ok ? "ok" : "err"}` }; }
    const pr = collectProbes(it);
    if (pr.length) { const bad = pr.some((r) => !r.ok), m = (it.checkId && checkMap[it.checkId]) || pr[0]; return { dot: `<span class="dot-sm" style="color:${bad ? "var(--err)" : "var(--ok)"}"></span>`, label: bad ? "ERR" : `${m.ms}ms`, cls: `mini-btn ${bad ? "err" : "ok"}` }; }
    return { dot: '<span class="dot-ring"></span>', label: "Ping", cls: "mini-btn" };
  };
  const starSvg = (p) => `<svg viewBox="0 0 24 24" ${p ? 'fill="currentColor"' : 'fill="none" stroke="currentColor" stroke-width="1.6"'}><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`;

  function renderPinnedBar() {
    const bar = $("pinned-bar"), items = pinnedIds.map((id) => DATA.items.find((x) => x.id === id)).filter(Boolean);
    bar.classList.toggle("is-visible", items.length > 0);
    bar.innerHTML = items.length ? '<span class="pinned-label">常用置顶</span>' + items.map((it) => `<span class="pin-chip">${itemHealth(it).dot}<a href="${esc(it.url)}" target="_blank" rel="noopener">${esc(it.name)}</a><button type="button" class="pin-x" data-unpin="${esc(it.id)}">×</button></span>`).join("") : "";
  }
  $("pinned-bar").onclick = (e) => { const u = e.target.closest("[data-unpin]"); if (u) togglePin(u.getAttribute("data-unpin")); };

  function renderMajors() {
    const res = DATA.report.results || [];
    $("major-grid").innerHTML = DATA.majors.map((m) => {
      const items = DATA.items.filter((it) => it.major === m.id), epTot = items.reduce((s, it) => s + (it.endpoints?.length || 0), 0);
      const gp = res.filter((r) => r.group === m.id), fails = gp.filter((r) => !r.ok).length;
      const seenH = Object.create(null); let mv = 0;
      items.forEach((it) => {
        const h = (it.host || "").toLowerCase();
        if (m.id === "games" && DAILY_HOST && h === DAILY_HOST) { if (it.id === "daily-portal-hub") mv += lookupItemTraffic(it, state.win)?.hv || 0; }
        else if (!seenH[h]) { seenH[h] = 1; mv += lookupItemTraffic(it, state.win)?.hv || 0; }
      });
      const ml = mainlineBadge(m.id), ps = `${gp.length - fails}/${gp.length} 探针`;
      return `<button type="button" class="major-card${state.major === m.id ? " active" : ""}" data-major="${esc(m.id)}"><div class="major-top"><span class="major-name"><span class="dot-sm" style="color:${fails ? "var(--err)" : "var(--ok)"}"></span><span class="major-name-txt">${esc(m.title)}</span></span><span class="ml-tag ${ml.cls}">${esc(m.tag)}</span></div><div class="major-desc">${esc(m.desc)}</div><div class="major-meta"><span>${items.length} 项${epTot ? ` · +${epTot} 接口` : ""} · ${ps}</span>${DATA.traffic && !DATA.traffic.partial ? `<span class="major-visits">${fmtNum(mv)} 真人</span>` : `<span>${ps}</span>`}</div></button>`;
    }).join("");
  }
  $("major-grid").onclick = (e) => {
    const c = e.target.closest("[data-major]"); if (!c) return;
    const mid = c.getAttribute("data-major");
    state.major = state.major === mid ? "all" : mid; state.cat = "all"; state.limit = state.major === "all" ? PAGE_STEP : 200;
    syncControlUI(); syncUrlState(); renderMajors(); renderSubChips(); renderFleet();
  };

  function buildFlatEndpoints() {
    const rows = [];
    DATA.items.forEach((it) => {
      rows.push({ ...it, parentId: it.id, role: "主入口", surface: it.surface || "web", pingMethod: it.pingMethod || "GET", pingMode: it.pingMode || "", isSubEndpoint: false });
      (it.endpoints || []).forEach((ep, i) => {
        let host = it.host; try { host = new URL(ep.url).hostname; } catch {}
        rows.push({ id: `${it.id}::ep${i}`, parentId: it.id, name: `${it.name} · ${ep.role}`, role: ep.role, desc: `归属 ${it.name}（${ep.label}）`, url: ep.url, host, tier: ep.tier || "l2", major: it.major, cat: it.cat, catName: it.catName, surface: ep.surface || "api", worker: it.worker, runtime: it.runtime, checkId: ep.checkId || "", pingMethod: ep.pingMethod || "GET", pingMode: ep.pingMode || "", isSubEndpoint: true });
      });
    });
    return rows;
  }
  FLAT_ENDPOINTS = buildFlatEndpoints();

  function renderSubChips() {
    const isFlat = state.view === "endpoints", src = isFlat ? FLAT_ENDPOINTS : DATA.items;
    const pool = src.filter((it) => (state.major === "all" || it.major === state.major) && (isFlat ? (state.surface !== "all" ? it.surface === state.surface : (state.includeAux || it.surface !== "asset_seo")) : itemMatchesSurface(it, state.surface)));
    const cats = [["all", `${state.major === "all" ? "全部" : "本主线全部"} (${pool.length})`]];
    if (state.major === "all" && state.surface === "all") DATA.majors.forEach((m) => cats.push(["M:" + m.id, `${m.title} (${pool.filter((it) => it.major === m.id).length})`]));
    else {
      const cnt = Object.create(null); pool.forEach((it) => { cnt[it.cat] = (cnt[it.cat] || 0) + 1; });
      Object.keys(cnt).forEach((ck) => { const s = pool.find((x) => x.cat === ck); cats.push([ck, `${GAME_SUB_LABELS[ck] || s?.catName || ck} (${cnt[ck]})`]); });
    }
    $("cat-chips").innerHTML = cats.map(([k, l]) => `<button type="button" class="chip${state.cat === k ? " active" : ""}" data-cat="${esc(k)}">${esc(l)}</button>`).join("");
  }
  $("cat-chips").onclick = (e) => {
    const b = e.target.closest("[data-cat]"); if (!b) return;
    const v = b.getAttribute("data-cat");
    if (v.startsWith("M:")) { state.major = v.slice(2); state.cat = "all"; state.limit = 200; syncControlUI(); syncUrlState(); renderMajors(); renderSubChips(); renderFleet(); return; }
    state.cat = v; $$("#cat-chips .chip").forEach((x) => x.classList.toggle("active", x === b)); renderFleet();
  };

  function syncControlUI() {
    const tog = (sel, attr, val) => $$(sel).forEach((b) => b.classList.toggle("active", b.getAttribute(attr) === val));
    tog("#cover-win-tabs .seg-btn, #traffic-win-tabs .seg-btn", "data-win", state.win);
    tog("#trend-metric-tabs .seg-btn", "data-tmetric", state.trendMetric);
    tog("#geo-mode-tabs .seg-btn", "data-geomode", state.geoMode);
    tog("#top-scope-tabs .seg-btn", "data-topscope", state.topScope);
    tog("#surface-tabs .seg-btn", "data-surface", state.surface);
    tog("#tier-tabs .seg-btn", "data-tier", state.tier);
    tog("#status-tabs .seg-btn", "data-status", state.status);
    tog("#view-tabs .seg-btn", "data-view", state.view);
    const auxOn = state.includeAux || state.surface === "asset_seo";
    if ($("btn-toggle-aux")) { $("btn-toggle-aux").classList.toggle("active", auxOn); $("btn-toggle-aux").setAttribute("aria-pressed", String(auxOn)); }
    if ($("tab-endpoints")) { const cc = FLAT_ENDPOINTS.filter((x) => x.surface !== "asset_seo").length; $("tab-endpoints").textContent = auxOn ? `全部接口 (${FLAT_ENDPOINTS.length})` : `核心接口 (${cc})`; }
    $("sort-select").value = state.sort;
    if ($("search-input").value !== state.q) $("search-input").value = state.q;
    $("search-box").classList.toggle("has-value", Boolean(state.q));
    const af = ["major", "surface", "tier", "cat", "status"].filter((k) => state[k] !== "all").length + (state.sort !== "default") + (state.includeAux ? 1 : 0) + (state.q.trim() ? 1 : 0);
    $("btn-reset").classList.toggle("is-visible", af > 0);
    $("mobile-filter-label").textContent = af > 0 ? `筛选 (${af})` : "筛选";
  }

  function getFilteredList() {
    const q = state.q.trim().toLowerCase(), isFlat = state.view === "endpoints";
    let list = (isFlat ? FLAT_ENDPOINTS : DATA.items).filter((it) => {
      if (state.major !== "all" && it.major !== state.major) return false;
      if (isFlat ? (state.surface !== "all" ? it.surface !== state.surface : (!state.includeAux && it.surface === "asset_seo")) : !itemMatchesSurface(it, state.surface)) return false;
      if (state.tier !== "all" && it.tier !== state.tier) return false;
      if (state.cat !== "all" && it.cat !== state.cat) return false;
      if (state.status === "probed" && !collectProbes(it).length && !pingCache[it.url]) return false;
      if (state.status === "failed" && !itemHasFailure(it)) return false;
      if (state.status === "pinned" && !isPinned(it.parentId || it.id)) return false;
      if (q) {
        const hay = `${it.name} ${it.id} ${it.desc} ${it.url} ${it.worker} ${it.catName} ${surfaceInfo(it.surface).label} ${majorTitleMap[it.major] || ""} ${(it.endpoints || []).map((ep) => `${ep.role} ${ep.label} ${ep.url}`).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    if (["v7-desc", "v30-desc", "v1-desc", "req-desc"].includes(state.sort)) {
      list = [...list].sort((a, b) => {
        const ta = itemTriTraffic(a) || { v1: 0, v7: 0, v30: 0, r30: 0 }, tb = itemTriTraffic(b) || { v1: 0, v7: 0, v30: 0, r30: 0 };
        return state.sort === "v1-desc" ? (tb.v1 - ta.v1 || tb.v7 - ta.v7) : state.sort === "v30-desc" ? (tb.v30 - ta.v30 || tb.r30 - ta.r30) : state.sort === "req-desc" ? (tb.r30 - ta.r30 || tb.v30 - ta.v30) : (tb.v7 - ta.v7 || tb.v30 - ta.v30);
      });
    } else if (state.sort === "ms-asc" || state.sort === "ms-desc") {
      const dir = state.sort === "ms-asc" ? 1 : -1;
      list = [...list].sort((a, b) => { const ma = itemLatency(a), mb = itemLatency(b); return ma === null && mb === null ? 0 : ma === null ? 1 : mb === null ? -1 : (ma - mb) * dir; });
    } else if (state.sort === "name") list = [...list].sort((a, b) => String(a.name).localeCompare(String(b.name), "zh-CN"));
    return list;
  }

  const renderEndpointsHtml = (it, cap = 99) => {
    if (!it.endpoints?.length) return "";
    const extra = Math.max(0, it.endpoints.length - cap);
    return `<div class="ep-list">${it.endpoints.map((ep, i) => {
      const c = ep.checkId ? checkMap[ep.checkId] : null;
      return `<a class="ep-pill${i >= cap ? " ep-hidden" : ""}" href="${esc(ep.url)}" target="_blank" rel="noopener" title="${esc(surfaceInfo(ep.surface).label + " · " + ep.url)}">${c ? `<span class="dot-sm" style="color:${c.ok ? "var(--ok)" : "var(--err)"}"></span>` : '<span class="dot-ring"></span>'}<span class="ep-role">${esc(ep.role)}</span><span class="ep-path">${esc(ep.label)}</span>${c ? (c.ok ? `<span class="ep-ms">${c.ms}ms</span>` : '<span class="ep-err">ERR</span>') : ""}</a>`;
    }).join("")}${extra ? `<button type="button" class="ep-pill ep-more" data-expand-ep="1">+${extra} 更多</button>` : ""}</div>`;
  };

  const renderTrafficCell = (it) => {
    const tri = itemTriTraffic(it);
    if (!tri) return '<div class="traffic-col"><span class="tf-sub">--</span></div>';
    if (tri.pending) return '<div class="traffic-col"><span class="tf-sub">加载中...</span></div>';
    if (tri.scope === "api") return '<div class="traffic-col"><span class="tf-main" style="color:var(--text-4)">—</span><span class="tf-sub">非网页端点</span></div>';
    const curV = state.win === "today" ? tri.v1 : (state.win === "d30" ? tri.v30 : tri.v7), curR = state.win === "d30" ? tri.r30 : tri.r7;
    if (tri.scope === "host") return `<div class="traffic-col"><span class="tf-main" style="color:var(--text-3)">— <span class="tf-host-tag">主域汇总</span></span><span class="tf-sub">${fmtNum(curV)} 真人 · 30d ${fmtNum(tri.v30)}</span></div>`;
    return `<div class="traffic-col"><span class="tf-main">${fmtNum(curV)} <span style="font-weight:400;color:var(--text-4);font-size:11px">真人</span></span><span class="tf-sub">今${fmtNum(tri.v1)} · 30d ${fmtNum(tri.v30)} · 请求 ${fmtNum(curR)}</span></div>`;
  };

  function renderFleet() {
    const full = getFilteredList(), autoAll = state.major !== "all" || state.surface !== "all" || state.status !== "all" || state.q.trim().length > 0;
    const list = full.slice(0, autoAll ? Math.max(state.limit, 120) : state.limit);
    $("fleet-count").textContent = `匹配 ${full.length}${state.view === "endpoints" ? " 条独立接口/页面" : " 项服务"}${state.major !== "all" ? " · " + majorTitleMap[state.major] : ""}${state.surface !== "all" ? " · " + surfaceInfo(state.surface).label : ""}`;
    $("fleet-head").style.display = state.view === "cards" ? "none" : "";
    const body = $("fleet-body"), bar = $("pager-bar");
    const setPager = (s, t) => {
      if (s >= t) { bar.style.display = "none"; bar.innerHTML = ""; return; }
      bar.style.display = "flex";
      bar.innerHTML = `<span class="pager-info">当前显示 ${s} / ${t} 项</span><div class="pager-acts"><button type="button" class="btn" id="btn-load-more">加载更多 (+${Math.min(PAGE_STEP, t - s)})</button><button type="button" class="btn" id="btn-load-all">展开全部 (${t})</button></div>`;
      $("btn-load-more").onclick = () => { state.limit += PAGE_STEP; renderFleet(); };
      $("btn-load-all").onclick = () => { state.limit = t + 100; renderFleet(); };
    };
    if (CATALOG_LOADING) { body.innerHTML = '<div style="padding:36px 20px;text-align:center;color:var(--text-3)">正在加载全站产品与接口台账...</div>'; return setPager(0, 0); }
    if (!full.length) { body.innerHTML = '<div style="padding:40px 20px;text-align:center;color:var(--text-3)">没有匹配的服务或接口，点击上方“重置筛选”查看全部</div>'; return setPager(0, 0); }

    if (state.view === "cards") {
      const grouped = Object.create(null), order = [];
      list.forEach((it) => { const gk = state.major === "all" ? it.major : it.cat; if (!grouped[gk]) { grouped[gk] = []; order.push(gk); } grouped[gk].push(it); });
      body.innerHTML = `<div class="cards-wrap">${order.map((gk) => {
        const arr = grouped[gk], hd = state.major === "all" ? (majorTitleMap[gk] || gk) : (GAME_SUB_LABELS[gk] || arr[0].catName || gk);
        return `<div><div class="cat-block-head"><span class="cat-block-title">${esc(hd)}</span><span class="cat-block-count">${arr.length} 项</span></div><div class="cards-grid">${arr.map((it) => {
          const tl = tierLabel(it.tier), sf = surfaceInfo(it.surface), h = itemHealth(it), tri = itemTriTraffic(it), pin = isPinned(it.id);
          return `<div class="nav-card"><div><div class="nav-card-top"><div class="game-title"><button type="button" class="star-btn ${pin ? "is-pinned" : ""}" data-pin="${esc(it.id)}">${starSvg(pin)}</button>${h.dot}<a href="${esc(it.url)}" target="_blank" rel="noopener">${esc(it.name)}</a></div><div class="badges-col"><span class="sf-badge ${sf.cls}">${sf.short}</span><span class="tier-badge ${tl[1]}">${tl[0]}</span></div></div><div class="nav-card-desc">${esc(it.desc)}</div>${renderEndpointsHtml(it, 3)}${tri && !tri.pending ? `<div class="nav-card-stats"><span>真人 今 ${fmtNum(tri.v1)} / 7d ${fmtNum(tri.v7)} / 30d ${fmtNum(tri.v30)}</span><span>${esc(it.runtime || "Workers")}</span></div>` : ""}</div><div class="nav-card-foot"><a class="mono-url" href="${esc(it.url)}" target="_blank" rel="noopener">${esc(shortUrl(it.url))}</a><div class="row-acts"><button type="button" class="mini-btn is-inspect" data-inspect="${esc(it.id)}">数据</button><button type="button" class="${h.cls}" data-ping="${esc(it.url)}" data-pm="${it.pingMethod || "GET"}" data-mode="${it.pingMode || ""}">${h.label}</button></div></div></div>`;
        }).join("")}</div></div>`;
      }).join("")}</div>`;
      return setPager(list.length, full.length);
    }

    body.innerHTML = list.map((it) => {
      const tl = tierLabel(it.tier), sf = surfaceInfo(it.surface), ml = mainlineBadge(it.major), h = itemHealth(it), pid = it.parentId || it.id, pin = isPinned(pid);
      return `<div class="fleet-row"><div class="game-cell"><div class="game-title"><button type="button" class="star-btn ${pin ? "is-pinned" : ""}" data-pin="${esc(pid)}">${starSvg(pin)}</button>${h.dot}<a href="${esc(it.url)}" target="_blank" rel="noopener">${esc(it.name)}</a><span class="ml-tag ${ml.cls}">${esc(ml.label)}</span></div><div class="game-desc">${esc(it.desc)} · <span style="font-family:var(--font-mono);color:var(--text-4)">${esc(it.worker)} · ${esc(shortCatLabel(it))}</span></div>${state.view === "endpoints" ? "" : renderEndpointsHtml(it, 99)}</div><div class="badges-col"><span class="sf-badge ${sf.cls}">${sf.short}</span><span class="tier-badge ${tl[1]}">${tl[0]}</span></div><a class="mono-url" href="${esc(it.url)}" target="_blank" rel="noopener">${esc(shortUrl(it.url))}</a>${renderTrafficCell(it)}<div class="row-acts"><button type="button" class="mini-btn is-inspect" data-inspect="${esc(pid)}">数据</button><button type="button" class="${h.cls}" data-ping="${esc(it.url)}" data-pm="${it.pingMethod || "GET"}" data-mode="${it.pingMode || ""}">${h.label}</button><button type="button" class="mini-btn icon-btn" data-copy="${esc(it.url)}" title="复制 URL"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg></button><a class="mini-btn icon-btn" href="${esc(it.url)}" target="_blank" rel="noopener" title="打开"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg></a></div></div>`;
    }).join("");
    setPager(list.length, full.length);
  }

  /* ── Controls, Live Ping & Report Refresh ── */
  const setWindow = (w) => { state.win = w; syncControlUI(); syncUrlState(); renderCoverTrafficKpis(); renderTrafficSection(); renderMajors(); renderFleet(); };
  const bindTabs = (id, attr, fn) => { const el = $(id); if (el) el.onclick = (e) => { const b = e.target.closest(`[${attr}]`); if (b) fn(b.getAttribute(attr), b); }; };
  bindTabs("cover-win-tabs", "data-win", setWindow);
  bindTabs("traffic-win-tabs", "data-win", setWindow);
  bindTabs("trend-metric-tabs", "data-tmetric", (v) => { state.trendMetric = v; syncControlUI(); renderDailyTrend(); });
  bindTabs("geo-mode-tabs", "data-geomode", (v) => { state.geoMode = v; syncControlUI(); renderTrafficSection(); });
  bindTabs("top-scope-tabs", "data-topscope", (v) => { state.topScope = v; syncControlUI(); renderTrafficSection(); });
  bindTabs("surface-tabs", "data-surface", (v) => { state.surface = v; if (v === "asset_seo") state.includeAux = true; state.cat = "all"; state.limit = PAGE_STEP; syncControlUI(); syncUrlState(); renderSubChips(); renderFleet(); });
  bindTabs("tier-tabs", "data-tier", (v) => { state.tier = v; syncControlUI(); syncUrlState(); renderFleet(); });
  bindTabs("status-tabs", "data-status", (v) => { state.status = v; syncControlUI(); syncUrlState(); renderFleet(); });
  bindTabs("view-tabs", "data-view", (v) => { state.view = v; state.cat = "all"; syncControlUI(); syncUrlState(); renderSubChips(); renderFleet(); });
  $("btn-mobile-filters").onclick = () => $("filter-drawer").classList.toggle("is-open");
  if ($("btn-toggle-aux")) $("btn-toggle-aux").onclick = () => { state.includeAux = !state.includeAux; if (!state.includeAux && state.surface === "asset_seo") state.surface = "all"; if (state.view !== "endpoints") state.view = "endpoints"; state.cat = "all"; syncControlUI(); syncUrlState(); renderSubChips(); renderFleet(); };
  $("sort-select").onchange = function () { state.sort = this.value; syncControlUI(); syncUrlState(); renderFleet(); };
  $("btn-reset").onclick = () => { Object.assign(state, { major: "all", surface: "all", tier: "all", cat: "all", status: "all", sort: "default", includeAux: false, q: "", limit: PAGE_STEP }); syncControlUI(); syncUrlState(); renderMajors(); renderSubChips(); renderFleet(); };
  $("search-input").oninput = function () { state.q = this.value; syncControlUI(); syncUrlState(); renderFleet(); };
  $("search-clear").onclick = () => { state.q = ""; syncControlUI(); syncUrlState(); renderFleet(); $("search-input").focus(); };

  document.addEventListener("keydown", (e) => {
    const typing = ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName || "");
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); isCmdOpen() ? closeCmdPalette() : openCmdPalette(); return; }
    if (e.key === "Escape") {
      if (isCmdOpen()) return closeCmdPalette();
      if (document.body.classList.contains("is-sb-open")) return closeMobileSidebar();
      if (state.project) return closeProjectDrawer();
      if (document.activeElement === $("search-input")) { if (state.q) { state.q = ""; syncControlUI(); syncUrlState(); renderFleet(); } $("search-input").blur(); }
      return;
    }
    if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey) { e.preventDefault(); state.section === "catalog" ? $("search-input").focus() : openCmdPalette(); }
    else if (e.key.toLowerCase() === "t" && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) toggleTheme();
  });

  function handleAuthStatus(r) {
    if (r.status !== 401) return false;
    if (AUTH_MODE === "token" || !DATA.viewer?.accountUrl) { location.assign("/login"); return true; }
    location.assign(`${DATA.viewer.accountUrl}/?redirect=${encodeURIComponent(location.href)}&app=${location.hostname === CANONICAL_HOST ? "analytics" : "console"}&auto=1`);
    return true;
  }

  function retestProbeRow(checkId, target, btn) {
    if (DATA.viewer?.canOps === false) { if (btn && !btn.classList.contains("icon-btn")) { btn.className = "mini-btn err"; btn.textContent = "只读"; } return Promise.resolve(); }
    const isIcon = btn?.classList.contains("icon-btn");
    if (btn) { btn.disabled = true; isIcon ? btn.classList.add("is-spinning") : (btn.textContent = "重测中..."); }
    const qs = `url=${encodeURIComponent(target)}${checkId === "epochlens-e2e" ? "&method=POST" : ""}`;
    return fetch(apiUrl("/api/ping?" + qs)).then((r) => handleAuthStatus(r) ? null : (r.status === 403 || r.status === 429 ? null : r.json())).then((d) => {
      if (!d) return;
      pingCache[target] = d;
      const res = DATA.report.results || [], hit = res.find((r) => (checkId && r.id === checkId) || r.url === target);
      if (hit) {
        hit.ok = Boolean(d.ok); hit.status = +d.status || 0; hit.ms = +d.ms || 0;
        if (hit.ok) { delete hit.error; hit.detail = `HTTP ${hit.status} · 实时复测`; } else { hit.error = d.error || (hit.status ? `HTTP ${hit.status}` : "network error"); hit.detail = hit.error; }
        const failed = res.filter((r) => !r.ok), ms = res.map((r) => +r.ms || 0).sort((a, b) => a - b);
        Object.assign(DATA.report, { failed, failedCount: failed.length, passed: res.length - failed.length, ok: !failed.length, avgMs: Math.round(res.reduce((s, r) => s + (+r.ms || 0), 0) / (res.length || 1)), p50Ms: ms[Math.floor((ms.length - 1) * 0.5)] || 0, p95Ms: ms[Math.floor((ms.length - 1) * 0.95)] || 0, checkedAt: new Date().toISOString() });
        applyReport(DATA.report);
      }
    }).catch(() => {}).finally(() => { if (btn?.isConnected) { btn.disabled = false; isIcon ? btn.classList.remove("is-spinning") : (btn.textContent = "重测"); } });
  }

  function pingOne(target, method, mode, btn) {
    if (DATA.viewer?.canOps === false) { if (btn) { btn.className = "mini-btn err"; btn.textContent = "只读"; } return Promise.resolve(); }
    if (btn) btn.textContent = "...";
    const qs = `url=${encodeURIComponent(target)}${method === "POST" ? "&method=POST" : ""}${mode === "alive" ? "&mode=alive" : ""}`;
    return fetch(apiUrl("/api/ping?" + qs)).then((r) => handleAuthStatus(r) ? { ok: false, status: 401, ms: 0 } : (r.status === 403 ? { ok: false, status: 403, ms: 0, forbidden: 1 } : r.json())).then((d) => {
      if (d.status === 429 || d.forbidden) { if (btn) { btn.className = "mini-btn err"; btn.textContent = d.forbidden ? "只读" : "限流"; } return; }
      pingCache[target] = d;
      if (btn) { btn.className = `mini-btn ${d.ok ? "ok" : "err"}`; btn.textContent = d.ok ? `${d.status} · ${d.ms}ms` : `ERR ${d.status}`; }
    }).catch(() => { pingCache[target] = { ok: false, status: 0, ms: 0 }; if (btn) { btn.className = "mini-btn err"; btn.textContent = "FAIL"; } });
  }

  $("top-traffic-body").onclick = (e) => { const i = e.target.closest("[data-inspect]"); if (i) openProjectDrawer(i.getAttribute("data-inspect")); };
  $("fleet-body").onclick = (e) => {
    const ins = e.target.closest("[data-inspect]"); if (ins) return openProjectDrawer(ins.getAttribute("data-inspect"));
    const pin = e.target.closest("[data-pin]"); if (pin) return togglePin(pin.getAttribute("data-pin"));
    const cp = e.target.closest("[data-copy]"); if (cp) return copyText(cp.getAttribute("data-copy"), cp);
    const ex = e.target.closest("[data-expand-ep]"); if (ex) return ex.parentElement.classList.add("is-expanded");
    const btn = e.target.closest("[data-ping]");
    if (btn) pingOne(btn.getAttribute("data-ping"), btn.getAttribute("data-pm") || "GET", btn.getAttribute("data-mode") || "", btn).then(() => { renderPinnedBar(); renderFleet(); });
  };
  $("btn-batch-ping").onclick = function () {
    const items = getFilteredList().slice(0, 20); if (!items.length) return;
    this.disabled = true; let idx = 0, done = 0; this.textContent = `测活中 0/${items.length}`;
    const w = () => idx < items.length ? pingOne(items[idx].url, items[idx].pingMethod || "GET", items[idx++].pingMode || "", null).then(() => { this.textContent = `测活中 ${++done}/${items.length}`; return w(); }) : Promise.resolve();
    Promise.all([w(), w(), w(), w()]).finally(() => { this.disabled = false; this.textContent = "批量 Ping"; renderPinnedBar(); renderFleet(); });
  };

  function applyReport(rep) {
    const ms = (rep.results || []).map((r) => +r.ms || 0).sort((a, b) => a - b);
    rep.p50Ms ??= ms[Math.floor((ms.length - 1) * 0.5)] || 0; rep.p95Ms ??= ms[Math.floor((ms.length - 1) * 0.95)] || 0;
    DATA.report = rep; rebuildCheckMap();
    const hE = { date: rep.utcDate, passed: rep.passed, total: rep.total, avgMs: rep.avgMs || 0, ok: rep.ok, checkedAt: rep.checkedAt };
    const hi = (DATA.history || []).findIndex((h) => h.date === rep.utcDate);
    if (hi >= 0) DATA.history[hi] = hE; else DATA.history.push(hE);
    $("exec-header").classList.toggle("is-degraded", !rep.ok);
    $("banner-status-text").textContent = rep.ok ? "全部服务运行正常 · All systems operational" : `${rep.failedCount} 项服务探针异常 · Degraded`;
    syncHeaderTimes();
    $("kpi-pass").textContent = `${rep.passed} / ${rep.total}`;
    if ($("kpi-day-tag")) $("kpi-day-tag").className = "kpi-tag" + (rep.ok ? "" : " is-err");
    $("kpi-ms").innerHTML = `${rep.p50Ms} <span class="kpi-val-sm">/ ${rep.p95Ms} ms</span>`;
    $("kpi-ms-sub").textContent = `均值 ${rep.avgMs || 0} ms · Workers / Pages / Tunnel`;
    if ($("sb-probes-badge")) { $("sb-probes-badge").className = `sb-badge ${rep.ok ? "is-ok" : "is-err"}`; $("sb-probes-badge").textContent = rep.ok ? String(rep.total) : `${rep.failedCount} 异常`; }
    document.querySelector('.sb-item[data-nav="probes"]')?.classList.toggle("has-err", !rep.ok);
    const tp = $("topbar-status-pill");
    if (tp) { tp.classList.toggle("is-err", !rep.ok); const sp = tp.querySelector("span:last-child"); if (sp) sp.textContent = `${rep.passed}/${rep.total}`; }
    renderMainlineHealthKpi(); renderIncidents(); renderHistory(); renderDomainBars(); renderGroups(); renderMajors(); renderPinnedBar(); renderFleet();
  }

  const fetchStatus = (force) => fetch(apiUrl(force ? "/api/status.json?run=1" : "/api/status.json")).then((r) => handleAuthStatus(r) ? null : (r.status === 403 ? { _forbidden: 1 } : r.json())).then((rep) => { if (rep?.results) applyReport(rep); return rep; });
  $("btn-refresh").onclick = function () {
    const sp = this.querySelector("span"); this.disabled = true; sp.textContent = "巡检中...";
    fetchStatus(true).then((rep) => {
      sp.textContent = rep?._forbidden ? "仅只读权限" : rep?._cooldownSec > 0 ? `冷却 ${rep._cooldownSec}s` : "立即重测";
      if (rep?._forbidden || rep?._cooldownSec > 0) setTimeout(() => { sp.textContent = "立即重测"; }, 2200);
    }).catch(() => { sp.textContent = "立即重测"; }).finally(() => { this.disabled = false; });
  };

  function hydrateFullTraffic(force, onDone) {
    fetch(apiUrl(force ? "/api/traffic.json?refresh=1" : "/api/traffic.json")).then((r) => handleAuthStatus(r) ? null : (r.status === 403 ? { _forbidden: 1 } : (r.ok ? r.json() : null))).then((tf) => {
      if (tf?.windows) { DATA.traffic = tf; renderCoverTrafficKpis(); renderTrafficSection(); renderDailyTrend(); renderMajors(); renderFleet(); }
      onDone?.(tf);
    }).catch(() => onDone?.(null));
  }
  $("btn-refresh-traffic").onclick = function () {
    this.disabled = true; this.textContent = "拉取中...";
    hydrateFullTraffic(true, (tf) => {
      this.disabled = false;
      this.textContent = tf?._forbidden ? "仅只读权限" : tf?._cooldownSec > 0 ? `冷却 ${tf._cooldownSec}s` : "刷新统计";
      if (tf?._forbidden || tf?._cooldownSec > 0) setTimeout(() => { this.textContent = "刷新统计"; }, 2200);
    });
  };
  let autoTimer = null;
  $("btn-auto").onclick = function () {
    state.autoRefresh = !state.autoRefresh; this.classList.toggle("is-active", state.autoRefresh);
    if (autoTimer) { clearInterval(autoTimer); autoTimer = null; }
    if (!state.autoRefresh) { $("auto-label").textContent = "自动刷新"; return; }
    state.autoSec = 60; $("auto-label").textContent = "60s";
    autoTimer = setInterval(() => {
      if (--state.autoSec <= 0) { state.autoSec = 60; $("auto-label").textContent = "同步中"; fetchStatus(false).finally(() => { if (state.autoRefresh) $("auto-label").textContent = `${state.autoSec}s`; }); }
      else $("auto-label").textContent = `${state.autoSec}s`;
    }, 1000);
  };
  if (DATA.viewer?.canOps === false) ["btn-refresh", "btn-refresh-traffic", "btn-batch-ping", "pd-refresh"].forEach((id) => { const el = $(id); if (el) { el.disabled = true; el.title = "当前账号为只读权限"; } });

  /* ── Single-Project Deep-Dive Drawer (Edge + Telemetry) ── */
  const getProjectById = (id) => DATA.items.find((x) => x.id === id) || null;
  const syncDrawerWinUI = () => {
    $$("#pd-mode-tabs .seg-btn").forEach((b) => b.classList.toggle("active", b.getAttribute("data-pmode") === state.projMode));
    $$("#pd-win-tabs .seg-btn").forEach((b) => b.classList.toggle("active", b.getAttribute("data-pwin") === state.projWin));
  };
  const loadDrawerTab = (pid, win, force) => state.projMode === "telemetry" ? loadTelemetryData(pid, win, force) : loadProjectData(pid, win, force);

  function openProjectDrawer(projId) {
    if (!projId) return;
    state.project = projId; if (!state.projWin) state.projWin = state.win || "d7"; syncUrlState();
    const d = $("proj-drawer"), b = $("proj-backdrop"); if (!d || !b) return;
    d.classList.add("is-open"); d.setAttribute("aria-hidden", "false"); b.classList.add("is-open"); b.setAttribute("aria-hidden", "false");
    document.body.classList.add("is-drawer-open"); syncDrawerWinUI();
    const it = getProjectById(projId);
    if (!it) { $("pd-title").textContent = CATALOG_LOADING ? "正在加载项目目录..." : `未找到项目：${projId}`; $("pd-badges").innerHTML = ""; $("pd-subtitle").textContent = ""; $("pd-body").innerHTML = `<div class="pd-loading">${CATALOG_LOADING ? "正在加载全站项目台账..." : "未在台账中匹配到该项目 ID。"}</div>`; return; }
    const edgeTab = document.querySelector('#pd-mode-tabs [data-pmode="edge"]'); if (edgeTab) edgeTab.textContent = "边缘流量 (Edge)";
    const ml = mainlineBadge(it.major), tl = tierLabel(it.tier), sf = surfaceInfo(it.surface);
    $("pd-badges").innerHTML = `<span class="ml-tag ${ml.cls}">${esc(ml.label)}</span><span class="sf-badge ${sf.cls}">${sf.short}</span><span class="tier-badge ${tl[1]}">${tl[0]}</span><span class="proto-pill">${esc(it.runtime || "Workers")} · ${esc(it.worker || "")}</span>`;
    $("pd-title").textContent = it.name; $("pd-subtitle").textContent = `${shortUrl(it.url)} · ${it.desc}`;
    if ($("pd-visit")) $("pd-visit").href = it.url;
    loadDrawerTab(projId, state.projWin, false);
  }
  function closeProjectDrawer() {
    state.project = ""; syncUrlState();
    ["proj-drawer", "proj-backdrop"].forEach((id) => { const el = $(id); if (el) { el.classList.remove("is-open"); el.setAttribute("aria-hidden", "true"); } });
    document.body.classList.remove("is-drawer-open");
  }

  function renderProjectProbesSection(it) {
    if (!it) return "";
    const seen = Object.create(null), rows = [];
    const push = (role, url, cid, m, mode) => {
      if (!url || seen[url]) return; seen[url] = 1;
      const c = cid ? checkMap[cid] : null, p = pingCache[url], ok = p ? p.ok : (c ? c.ok : null);
      rows.push(`<div class="pd-probe-row"><div class="pd-probe-left">${ok === null ? '<span class="dot-ring"></span>' : `<span class="dot-sm" style="color:${ok ? "var(--ok)" : "var(--err)"}"></span>`}<strong>${esc(role)}</strong><a class="mono-url" href="${esc(url)}" target="_blank" rel="noopener">${esc(shortUrl(url))}</a></div><div class="pd-probe-right"><span style="color:var(--text-3)">${esc(p ? `HTTP ${p.status}` : c ? `HTTP ${c.status}` : "未巡检")}</span><span style="color:${ok === false ? "var(--err)" : "var(--text-2)"}">${esc(p ? `${p.ms}ms` : c ? `${c.ms}ms` : "--")}</span><span style="color:${ok === false ? "var(--err)" : "var(--text-4)"}">${esc(p ? (p.ok ? "实时测活" : p.error || "err") : c ? (c.error || c.detail || "ok") : "点击 Ping")}</span><button type="button" class="mini-btn${ok === true ? " ok" : ok === false ? " err" : ""}" data-pd-ping="${esc(url)}" data-pm="${esc(m || "GET")}" data-mode="${esc(mode || "")}">Ping</button></div></div>`);
    };
    push("主入口", it.url, it.checkId, it.pingMethod, it.pingMode);
    (it.endpoints || []).forEach((ep) => push(ep.role || "子接口", ep.url, ep.checkId, ep.pingMethod, ep.pingMode));
    return `<section class="pd-section"><div class="pd-sec-head"><span class="pd-sec-title">关联探针与聚合子接口（${rows.length} 端点）</span><span class="panel-meta-muted">单点白名单实时测活</span></div><div class="pd-probe-list">${rows.join("")}</div></section>`;
  }

  function loadProjectData(pid, win, force) {
    const ck = `${pid}:${win}`;
    if (!force && projCache[ck]) return renderProjectDrawer(getProjectById(pid), projCache[ck]);
    if ($("pd-updated")) $("pd-updated").textContent = "拉取中...";
    $("pd-body").innerHTML = '<div class="pd-loading">正在从 Cloudflare Edge GraphQL 拉取该项目专属明细...</div>' + renderProjectProbesSection(getProjectById(pid));
    fetch(apiUrl(`/api/project.json?id=${encodeURIComponent(pid)}&win=${encodeURIComponent(win)}${force ? "&refresh=1" : ""}`))
      .then((r) => handleAuthStatus(r) ? null : (r.status === 403 ? { _forbidden: 1 } : r.json()))
      .then((res) => {
        if (!res || state.project !== pid || state.projWin !== win) return;
        if (res._forbidden) { if ($("pd-updated")) $("pd-updated").textContent = "仅只读权限"; return; }
        if (res.ok) { projCache[ck] = res; renderProjectDrawer(getProjectById(pid), res); }
        else { if ($("pd-updated")) $("pd-updated").textContent = "拉取失败"; $("pd-body").innerHTML = `<div class="pd-notice">无法拉取该项目边缘数据（${esc(res.error || "unavailable")}）。</div>` + renderProjectProbesSection(getProjectById(pid)); }
      }).catch(() => { if (state.project === pid) $("pd-body").innerHTML = '<div class="pd-notice">拉取单项目数据接口失败。</div>' + renderProjectProbesSection(getProjectById(pid)); });
  }

  function renderProjectDrawer(it, data) {
    const body = $("pd-body"); if (!body || !it || !data) return;
    if ($("pd-updated")) $("pd-updated").textContent = `${WIN_LABELS[data.win] || data.win} · ${String(data.fetchedAt || "").slice(11, 19)} UTC`;
    const edgeTab = document.querySelector('#pd-mode-tabs [data-pmode="edge"]');
    if (!data.supported) {
      if (edgeTab) edgeTab.textContent = "边缘流量 (非 CF)";
      body.innerHTML = `<div class="pd-notice"><strong>非 Cloudflare Edge 托管域：</strong><code>${esc(it.host)}</code> 未接入 CF Zone 分析，可切换至 <strong>D1 第一方埋点</strong> 获取完整 UV / 来源 / 转化数据。<div class="pd-notice-acts"><button type="button" class="btn btn-primary" data-pd-switch-tel="1">切换至第一方埋点</button><button type="button" class="btn" data-pd-goto-int="${esc(it.id)}">前往 SDK 工作台</button></div></div>` + renderProjectProbesSection(it);
      return;
    }
    if (edgeTab) edgeTab.textContent = "边缘流量 (Edge)";
    const s = data.summary || {}, pr = collectProbes(it), pF = pr.filter((r) => !r.ok).length;
    const pAvg = pr.length ? Math.round(pr.reduce((a, r) => a + (r.ms || 0), 0) / pr.length) : null;
    const devs = data.devices || [], devTot = devs.reduce((a, d) => a + (d.visits || 0), 0) || 1;
    const topDev = devs[0] ? `${DEVICE_LABELS[devs[0].type] || devs[0].type} ${Math.round((devs[0].visits / devTot) * 100)}%` : "--";
    const kpiHtml = `<section class="pd-kpi-grid">${[
      ["真人浏览器访客", `真实 ${s.humanSharePct}%`, "", fmtNum(s.humanVisits), `真人请求 ${fmtNum(s.humanReqs)} · ${fmtBytes(s.humanBytes)}`],
      ["全量边缘请求", fmtBytes(s.totalBytes), " is-muted", fmtNum(s.totalReqs), `总访客 ${fmtNum(s.totalVisits)}（含爬虫/API）`],
      ["4xx / 5xx 异常率", `5xx: ${fmtNum(s.err5xxReqs)}`, s.err5xxReqs > 0 ? " is-err" : " is-muted", `${s.errorRatePct}%`, `4xx ${fmtNum(s.err4xxReqs)} · 5xx ${fmtNum(s.err5xxReqs)}`],
      ["边缘缓存命中", "CF Edge", " is-muted", `${s.cacheHitPct}%`, `命中/协商 ${fmtNum(s.cacheHitReqs)} 请求`],
      ["主力访问终端", "真人 UA", " is-muted", esc(topDev), esc(devs.slice(0, 3).map((d) => `${DEVICE_LABELS[d.type] || d.type} ${Math.round((d.visits / devTot) * 100)}%`).join(" · ") || "暂无设备数据")],
      ["语义探针健康", pAvg != null ? `${pAvg} ms` : "--", pF > 0 ? " is-err" : pr.length ? "" : " is-muted", pr.length ? `${pr.length - pF} / ${pr.length}` : "未纳管", pF ? `${pF} 项探针异常` : "探针与子接口正常"],
    ].map(([l, t, tc, v, sub]) => `<div class="pd-kpi"><div class="pd-kpi-top"><span class="pd-kpi-label">${l}</span><span class="kpi-tag${tc}">${t}</span></div><div class="pd-kpi-val">${v}</div><div class="pd-kpi-sub">${sub}</div></div>`).join("")}</section>`;

    const m = renderMixCells(s, true);
    const sg = data.statuses?.groups || { s2xx: 0, s3xx: 0, s4xx: 0, s5xx: 0 }, stTot = Math.max(1, sg.s2xx + sg.s3xx + sg.s4xx + sg.s5xx);
    const codes = data.statuses?.codes || [], cMax = Math.max(1, codes[0]?.reqs || 1);
    const statusHtml = `<section class="pd-section"><div class="pd-sec-head"><span class="pd-sec-title">HTTP 状态码分布</span><span class="panel-meta-muted">${fmtNum(sg.s2xx + sg.s3xx + sg.s4xx + sg.s5xx)} reqs</span></div><div class="pd-status-bar">${[["2xx", sg.s2xx], ["3xx", sg.s3xx], ["4xx", sg.s4xx], ["5xx", sg.s5xx]].map(([k, v]) => `<div class="pd-st-${k}" style="width:${((v / stTot) * 100).toFixed(1)}%"></div>`).join("")}</div><div class="pd-st-summary">${[["2xx", "var(--ok)", sg.s2xx], ["3xx", "var(--accent)", sg.s3xx], ["4xx", "var(--warn)", sg.s4xx], ["5xx", "var(--err)", sg.s5xx]].map(([k, c, v]) => `<div class="pd-st-box"><div class="pd-st-box-lbl"><span class="dot-sm" style="color:${c}"></span>${k}</div><div class="pd-st-box-val">${fmtNum(v)}</div></div>`).join("")}</div><div class="pd-code-list">${codes.slice(0, 6).map((c) => { const g = c.code >= 500 ? ["is-5xx", "var(--err)"] : c.code >= 400 ? ["is-4xx", "var(--warn)"] : c.code >= 300 ? ["is-3xx", "var(--accent)"] : ["is-2xx", "var(--ok)"]; return `<div class="pd-code-row"><span class="pd-code-tag ${g[0]}">${c.code}</span><span class="geo-bar"><span class="geo-fill" style="width:${Math.max(5, Math.round((c.reqs / cMax) ** 0.55 * 100))}%;background:${g[1]}"></span></span><span class="pd-num">${fmtNum(c.reqs)}</span><span class="pd-num-muted">${((c.reqs / stTot) * 100).toFixed(1)}%</span></div>`; }).join("") || '<div class="panel-meta-muted">暂无状态码明细</div>'}</div></section>`;
    const clientHtml = `<section class="pd-section"><div class="pd-sec-head"><span class="pd-sec-title">终端、浏览器与边缘缓存</span><span class="panel-meta-muted">Edge 维度</span></div><div class="pd-mini-list">${devs.slice(0, 4).map((d) => { const pct = ((d.visits / devTot) * 100).toFixed(1); return `<div class="pd-kv-row"><span class="pd-kv-name">${esc(DEVICE_LABELS[d.type] || d.type)}</span><span class="geo-bar"><span class="geo-fill" style="width:${Math.max(4, Math.round(+pct))}%"></span></span><span class="pd-num">${fmtNum(d.visits)}</span><span class="pd-num-muted">${pct}%</span></div>`; }).join("") || '<div class="panel-meta-muted">暂无终端明细</div>'}</div><div class="pd-pill-wrap">${(data.browsers || []).slice(0, 6).map((b) => `<span class="pd-stat-pill">${esc(b.name)} <strong>${fmtNum(b.visits)}</strong></span>`).join("")}</div><div class="pd-pill-wrap">${(data.cache || []).slice(0, 5).map((c) => `<span class="pd-stat-pill">${esc(CACHE_LABELS[c.status] || c.status)} <strong>${fmtNum(c.reqs)}</strong></span>`).join("")}</div></section>`;
    const paths = data.paths || [], geo = (data.geo || []).filter((g) => +g.visits > 0), gTot = geo.reduce((a, g) => a + g.visits, 0) || 1, gMax = Math.max(1, geo[0]?.visits || 1);
    const pathsHtml = `<section class="pd-section"><div class="pd-sec-head"><span class="pd-sec-title">站内热门路径 Top ${Math.min(15, paths.length)}</span><span class="panel-meta-muted">真人访客 / 请求</span></div><div class="pd-path-list">${paths.slice(0, 15).map((p) => `<div class="pd-path-row"><a class="pd-path-link" href="${esc("https://" + it.host + (p.path.startsWith("/") ? p.path : "/" + p.path))}" target="_blank" rel="noopener">${esc(p.path)}</a><span class="pd-num">${fmtNum(p.visits)}</span><span class="pd-num-muted">${fmtNum(p.reqs)} req</span></div>`).join("") || '<div class="panel-meta-muted">暂无路径数据</div>'}</div></section>`;
    const geoHtml = `<section class="pd-section"><div class="pd-sec-head"><span class="pd-sec-title">该项目访客地域 Top 10</span><span class="panel-meta-muted">真人访客</span></div><div class="geo-list">${geo.slice(0, 10).map((g) => `<div class="geo-row" style="cursor:default"><span class="geo-code">${esc(g.code)}</span><span class="geo-name">${esc(COUNTRY_NAMES[g.code] || g.code)}</span><span class="geo-bar"><span class="geo-fill" style="width:${Math.max(6, Math.round((g.visits / gMax) ** 0.55 * 100))}%"></span></span><span class="geo-val">${fmtNum(g.visits)}</span><span class="geo-pct">${((g.visits / gTot) * 100).toFixed(1)}%</span></div>`).join("") || '<div class="panel-meta-muted">暂无地域数据</div>'}</div></section>`;

    body.innerHTML = kpiHtml + `<section class="pd-section"><div class="pd-sec-head"><span class="pd-sec-title">${data.granularity === "hour" ? "近 24 小时分时趋势" : `近 ${data.win === "d30" ? "30" : "7"} 天按日趋势`}</span><div class="seg-tabs" id="pd-metric-tabs"><button type="button" class="seg-btn${state.projMetric !== "totalReqs" ? " active" : ""}" data-pmetric="humanVisits">真人访客</button><button type="button" class="seg-btn${state.projMetric === "totalReqs" ? " active" : ""}" data-pmetric="totalReqs">全量请求</button></div></div><svg class="trend-svg" id="pd-series-svg" style="height:164px"></svg><div class="trend-readout" id="pd-series-tip">--</div></section>` + `<section class="pd-section"><div class="pd-sec-head"><span class="pd-sec-title">流量构成拆解</span><span class="panel-meta-muted">${esc(WIN_LABELS[data.win] || data.win)}</span></div>${m.bar}<div class="pd-mix-grid">${m.grid}</div></section>` + `<div class="pd-2col">${statusHtml}${clientHtml}</div><div class="pd-2col">${pathsHtml}${geoHtml}</div>` + renderProjectProbesSection(it) + `<div class="pd-foot">数据源：CF Edge GraphQL · Zone ${esc(data.scope.zoneDomain || "-")} · 主机 ${esc((data.scope.hosts || []).join(", "))}${data.scope.pathPrefix ? " · 前缀 " + esc(data.scope.pathPrefix) : ""}</div>`;

    const drawSeries = () => {
      const mk = state.projMetric === "totalReqs" ? "totalReqs" : "humanVisits", arr = data.series || [], lat = arr[arr.length - 1];
      const avg = arr.length ? Math.round(arr.reduce((a, d) => a + (+d[mk] || 0), 0) / arr.length) : 0;
      renderBarLineChart("pd-series-svg", "pd-series-tip", { items: arr, getVal: (d) => d[mk], getLabel: (d) => d.label, getTip: (d) => `${d.label} · 真人访客 ${fmtNum(d.humanVisits)} · 全量请求 ${fmtNum(d.totalReqs)} · 带宽 ${fmtBytes(d.bytes)}`, defaultTipHtml: lat ? `<span>最新 (${esc(lat.label)}) · ${mk === "totalReqs" ? "全量请求" : "真人访客"} <strong>${fmtNum(lat[mk])}</strong></span><span style="color:var(--text-4)">窗口均值 ${fmtNum(avg)}</span>` : "该时间窗内无请求记录", emptyText: "当前时间窗口内暂无边缘访问记录" });
    };
    drawSeries();
    bindTabs("pd-metric-tabs", "data-pmetric", (v, b) => { state.projMetric = v; $$("#pd-metric-tabs .seg-btn").forEach((x) => x.classList.toggle("active", x === b)); drawSeries(); });
  }

  const renderTelemetrySnippets = (it) => {
    const pid = it.id, sc = `<script defer src="${INGEST_ORIGIN}/z/v1.js" data-project="${pid}"></script>`;
    const sdk = `import { createZalizeTelemetry } from '@zalize/telemetry'\nconst tel = createZalizeTelemetry({ project: '${pid}', endpoint: '${INGEST_ORIGIN}/z/e' })\ntel.track('signup', { plan: 'free' })`;
    return `<section class="pd-section"><div class="pd-sec-head"><span class="pd-sec-title">一键接入第一方埋点（防拦截路径 /z/v1.js）</span>${DATA.viewer?.canOps !== false ? `<button type="button" class="mini-btn is-inspect" data-pd-test-tel="${esc(pid)}">发送测试事件</button>` : ""}</div><div class="pd-code-grid"><div class="pd-code-card"><div class="pd-code-head"><span>Web / SPA 一行脚本（零 Cookie · 防 AdBlocker）</span><button type="button" class="mini-btn" data-pd-copy="${esc(sc)}">复制</button></div><pre class="pd-code-pre is-wrap">${esc(sc)}</pre></div><div class="pd-code-card"><div class="pd-code-head"><span>TypeScript / 小程序 / 桌面端 SDK</span><button type="button" class="mini-btn" data-pd-copy="${esc(sdk)}">复制</button></div><pre class="pd-code-pre">${esc(sdk)}</pre></div></div></section>`;
  };

  function loadTelemetryData(pid, win, force) {
    const ck = `${pid}:${win}`;
    if (!force && telCache[ck]) return renderTelemetryDrawer(getProjectById(pid), telCache[ck]);
    if ($("pd-updated")) $("pd-updated").textContent = "查询 D1...";
    $("pd-body").innerHTML = '<div class="pd-loading">正在查询 D1 第一方埋点数据库（Rollup + 覆盖索引）...</div>';
    fetch(apiUrl(`/api/telemetry.json?id=${encodeURIComponent(pid)}&win=${encodeURIComponent(win)}`)).then((r) => handleAuthStatus(r) ? null : r.json()).then((res) => {
      if (!res || state.project !== pid || state.projWin !== win || state.projMode !== "telemetry") return;
      if (res.ok) { telCache[ck] = res; renderTelemetryDrawer(getProjectById(pid), res); }
      else $("pd-body").innerHTML = `<div class="pd-notice">第一方埋点查询失败（${esc(res.error || "unavailable")}）。</div>` + renderTelemetrySnippets(getProjectById(pid));
    }).catch(() => { if (state.project === pid && state.projMode === "telemetry") $("pd-body").innerHTML = '<div class="pd-notice">无法连接第一方埋点接口。</div>' + renderTelemetrySnippets(getProjectById(pid)); });
  }

  function renderTelemetryDrawer(it, data) {
    const body = $("pd-body"); if (!body || !it || !data) return;
    if ($("pd-updated")) $("pd-updated").textContent = `D1 第一方 · ${WIN_LABELS[data.win] || data.win}`;
    if (!data.available) { body.innerHTML = '<div class="pd-notice">尚未绑定 D1 数据库 <code>TELEMETRY_DB</code>。</div>' + renderTelemetrySnippets(it); return; }
    const s = data.summary || {}, kpiHtml = `<section class="pd-kpi-grid">${[
      ["去重独立访客 (UV)", "双轨去重", "", fmtNum(s.uv), "跨会话/跨端 person_id 精确去重"],
      ["页面浏览 (PV)", `${fmtNum(s.sessions)} 会话`, " is-muted", fmtNum(s.pageviews), "支持 SPA 路由切换自动采集"],
      ["平均停留时长", "有效可见", " is-muted", fmtDurSec(s.avgDurationSec), "visibilitychange 精准上报"],
      ["单页跳出率", "Bounce", " is-muted", `${s.bounceRatePct || 0}%`, "单次会话仅浏览 1 页占比"],
      ["多次回访占比", `${fmtNum(s.returningUv)} 人`, "", `${s.returningPct || 0}%`, "跨日或跨会话重复活跃"],
      ["自定义转化事件", "Funnel", " is-muted", fmtNum(s.customEvents), "signup / export / purchase"],
    ].map(([l, t, tc, v, sub]) => `<div class="pd-kpi"><div class="pd-kpi-top"><span class="pd-kpi-label">${l}</span><span class="kpi-tag${tc}">${t}</span></div><div class="pd-kpi-val">${v}</div><div class="pd-kpi-sub">${sub}</div></div>`).join("")}</section>`;
    const jumpHtml = `<div class="v9-bar" style="margin-bottom:12px"><span class="panel-meta-muted">单项目深度分析：</span><button type="button" class="chip" data-pd-v9="funnels" data-pid="${esc(it.id)}">漏斗与路径 →</button><button type="button" class="chip" data-pd-v9="cohorts" data-pid="${esc(it.id)}">留存与人群 →</button><button type="button" class="chip" data-pd-v9="ai" data-pid="${esc(it.id)}">AI 问数诊断 →</button></div>`;
    const serHtml = `<section class="pd-section"><div class="pd-sec-head"><span class="pd-sec-title">第一方 UV / PV 趋势（D1 预聚合）</span><div class="seg-tabs" id="pd-tel-metric-tabs"><button type="button" class="seg-btn${state.telMetric !== "pageviews" ? " active" : ""}" data-tmet="uv">去重 UV</button><button type="button" class="seg-btn${state.telMetric === "pageviews" ? " active" : ""}" data-tmet="pageviews">页面 PV</button></div></div><svg class="trend-svg" id="pd-tel-svg" style="height:156px"></svg><div class="trend-readout" id="pd-tel-tip">--</div></section>`;
    const paths = data.paths || [], pathHtml = paths.length ? `<section class="pd-section"><div class="pd-sec-head"><span class="pd-sec-title">页面路径与停留时长 Top ${Math.min(15, paths.length)}</span><span class="panel-meta-muted">PV / 平均停留</span></div><div class="pd-path-list">${paths.map((p) => `<div class="pd-path-row"><span class="pd-path-link" style="cursor:default">${esc(p.path)}</span><span class="pd-num">${fmtNum(p.pageviews)} PV</span><span class="pd-num-muted">${fmtDurSec(p.avgDurationSec)}</span></div>`).join("")}</div></section>` : "";
    const two = `<div class="pd-2col">${renderRefPanel(data, "pd-section", "pd-sec-head", "pd-sec-title", "真实引流来源 (Referrer)")}${renderEvtPanel(data, "pd-section", "pd-sec-head", "pd-sec-title", "自定义转化事件与多端分布", false)}</div>`;
    const snips = renderTelemetrySnippets(it), foot = `<div class="pd-foot">数据源：Cloudflare D1 (TELEMETRY_DB) · 防拦截上报：POST ${esc(INGEST_ORIGIN)}/z/e · MCP：POST ${esc(CANONICAL_ORIGIN)}/mcp</div>`;
    body.innerHTML = !data.hasData ? `<div class="pd-notice"><strong>该项目尚未接入第一方埋点（或当前窗口暂无上报）：</strong>复制下方一行 <code>&lt;script&gt;</code> 即可实时统计。</div>${jumpHtml}${snips}${kpiHtml}${serHtml}${two}${foot}` : `${jumpHtml}${kpiHtml}${serHtml}${two}${pathHtml}${snips}${foot}`;

    const draw = () => {
      const mk = state.telMetric === "pageviews" ? "pageviews" : "uv", arr = data.series || [], lat = arr[arr.length - 1];
      renderBarLineChart("pd-tel-svg", "pd-tel-tip", { items: arr, H: 156, color: "var(--ok)", crosshair: false, getVal: (d) => d[mk], getLabel: (d) => d.label, getTip: (d) => `${d.label} · 去重 UV ${fmtNum(d.uv)} · PV ${fmtNum(d.pageviews)} · 转化事件 ${fmtNum(d.events)}`, defaultTipHtml: lat ? `<span>最新 (${esc(lat.label)}) · ${mk === "pageviews" ? "PV" : "UV"} <strong>${fmtNum(lat[mk])}</strong> · 事件 ${fmtNum(lat.events)}</span>` : "暂无上报", emptyText: "当前窗口暂无第一方埋点事件" });
    };
    draw();
    bindTabs("pd-tel-metric-tabs", "data-tmet", (v, b) => { state.telMetric = v; $$("#pd-tel-metric-tabs .seg-btn").forEach((x) => x.classList.toggle("active", x === b)); draw(); });
  }

  $("pd-close").onclick = $("proj-backdrop").onclick = closeProjectDrawer;
  bindTabs("pd-mode-tabs", "data-pmode", (v) => { if (!state.project) return; state.projMode = v; syncDrawerWinUI(); syncUrlState(); loadDrawerTab(state.project, state.projWin, false); });
  bindTabs("pd-win-tabs", "data-pwin", (v) => { if (!state.project) return; state.projWin = v; syncDrawerWinUI(); loadDrawerTab(state.project, state.projWin, false); });
  $("pd-refresh").onclick = function () {
    if (!state.project) return;
    this.disabled = true; this.textContent = "拉取中...";
    delete projCache[`${state.project}:${state.projWin}`]; delete telCache[`${state.project}:${state.projWin}`];
    loadDrawerTab(state.project, state.projWin, true);
    setTimeout(() => { this.disabled = DATA.viewer?.canOps === false; this.textContent = "刷新"; }, 900);
  };
  $("pd-copy-link").onclick = function () { if (state.project) copyText(`${location.origin}${location.pathname}?project=${encodeURIComponent(state.project)}&win=${encodeURIComponent(state.projWin || "d7")}${state.projMode === "telemetry" ? "&tab=telemetry" : ""}`, this); };
  $("pd-body").onclick = (e) => {
    const jv9 = e.target.closest("[data-pd-v9]");
    if (jv9) { const sec = jv9.getAttribute("data-pd-v9"), pid = jv9.getAttribute("data-pid"); closeProjectDrawer(); window.__Z_V9?.scopeProject(sec, pid); return navigateToSection(sec); }
    if (e.target.closest("[data-pd-switch-tel]") && state.project) { state.projMode = "telemetry"; syncDrawerWinUI(); syncUrlState(); return loadTelemetryData(state.project, state.projWin, false); }
    const gi = e.target.closest("[data-pd-goto-int]"); if (gi) { if (gi.getAttribute("data-pd-goto-int")) state.integrateProj = gi.getAttribute("data-pd-goto-int"); closeProjectDrawer(); return navigateToSection("integrate"); }
    const cp = e.target.closest("[data-pd-copy]"); if (cp) return copyText(cp.getAttribute("data-pd-copy"), cp);
    const tb = e.target.closest("[data-pd-test-tel]");
    if (tb) {
      const pid = tb.getAttribute("data-pd-test-tel"), sid = "test_" + Date.now().toString(36);
      tb.disabled = true; tb.textContent = "上报中...";
      fetch("/z/e", { method: "POST", headers: { "content-type": "text/plain;charset=UTF-8" }, body: JSON.stringify({ events: [{ project: pid, event: "pageview", path: "/", referrer: shortUrl(INGEST_ORIGIN), utm_source: "zanalytics", utm_campaign: "smoke_test", sid, platform: "web" }, { project: pid, event: "zanalytics_smoke_test", path: "/", sid, platform: "web", props: { source: "drawer" } }] }) })
        .then(() => { delete telCache[`${pid}:${state.projWin}`]; delete telOvCache[state.telOvWin]; loadTelemetryData(pid, state.projWin, true); })
        .finally(() => { tb.disabled = false; tb.textContent = "发送测试事件"; });
      return;
    }
    const pb = e.target.closest("[data-pd-ping]"); if (pb) pingOne(pb.getAttribute("data-pd-ping"), pb.getAttribute("data-pm") || "GET", pb.getAttribute("data-mode") || "", pb);
  };

  /* ── 7-Section History Router & Sidebar ── */
  const closeMobileSidebar = () => { document.body.classList.remove("is-sb-open"); $("sb-backdrop")?.classList.remove("is-open"); };
  const openMobileSidebar = () => { document.body.classList.add("is-sb-open"); $("sb-backdrop")?.classList.add("is-open"); };
  function ensureWorldMap() {
    if (WORLD_MAP || WORLD_MAP_LOADING) return;
    WORLD_MAP_LOADING = true;
    fetch(apiUrl("/assets/world-map.json?v=" + encodeURIComponent(DATA.assetVer || "80"))).then((r) => r.ok ? r.json() : null).then((wm) => { WORLD_MAP_LOADING = false; if (wm?.countries) { WORLD_MAP = wm; renderTrafficSection(); } }).catch(() => { WORLD_MAP_LOADING = false; });
  }
  function syncSectionUI(sec) {
    const m = NAV_SECTIONS[sec] || NAV_SECTIONS.overview;
    document.body.setAttribute("data-section", sec);
    $$("[data-view-pane]").forEach((p) => p.classList.toggle("is-active", p.getAttribute("data-view-pane") === sec));
    $$(".sb-item[data-nav]").forEach((e) => e.classList.toggle("is-active", e.getAttribute("data-nav") === sec));
    if ($("topbar-crumb-group")) $("topbar-crumb-group").textContent = m.group;
    if ($("topbar-crumb-page")) $("topbar-crumb-page").textContent = m.title;
    document.title = `${m.title} — ${BRAND_NAME}`;
  }
  function navigateToSection(sec, opts = {}) {
    if (!NAV_SECTIONS[sec]) sec = "overview";
    state.section = sec; syncSectionUI(sec); closeMobileSidebar();
    if (!opts.skipHistory) { try { const u = sectionUrlPath(sec) + buildSectionSearch(sec); if (location.pathname + location.search !== u) history.pushState({ section: sec }, "", u); } catch {} }
    if (!opts.keepScroll) scrollTo({ top: 0, behavior: "instant" });
    if (sec === "traffic") { ensureWorldMap(); renderTrafficSection(); }
    else if (sec === "telemetry") { loadTelemetryOverview(state.telOvWin, false); window.__Z_V9?.onNavigate("telemetry"); }
    else if (sec === "funnels" || sec === "cohorts" || sec === "ai") window.__Z_V9?.onNavigate(sec);
    else if (sec === "integrate") { populateIntegrateSelect(); renderIntegrateView(); }
    else if (sec === "overview") { renderDailyTrend(); renderDomainBars(); }
  }
  document.addEventListener("click", (e) => {
    const nav = e.target.closest("[data-nav]");
    if (!nav || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button === 1) return;
    const sec = nav.getAttribute("data-nav"); if (!sec || !NAV_SECTIONS[sec]) return;
    e.preventDefault(); navigateToSection(sec);
  });
  addEventListener("popstate", () => {
    navigateToSection(detectSection(location.pathname), { skipHistory: true, keepScroll: true });
    const pid = (new URLSearchParams(location.search).get("project") || "").trim();
    if (pid && pid !== state.project) openProjectDrawer(pid); else if (!pid && state.project) closeProjectDrawer();
  });
  if ($("btn-menu-toggle")) $("btn-menu-toggle").onclick = openMobileSidebar;
  if ($("sb-mobile-close")) $("sb-mobile-close").onclick = closeMobileSidebar;
  if ($("sb-backdrop")) $("sb-backdrop").onclick = closeMobileSidebar;
  if ($("sb-collapse")) $("sb-collapse").onclick = () => { const c = document.documentElement.classList.toggle("is-sb-collapsed"); try { localStorage.setItem("zalize_sb_collapsed", c ? "1" : "0"); } catch {} };
  if ($("topbar-status-pill")) $("topbar-status-pill").onclick = () => { state.probeFilter = DATA.report?.failedCount > 0 ? "failed" : "all"; renderGroups(); navigateToSection("probes"); };

  /* ── Global Telemetry Overview (/telemetry) ── */
  function renderTelemetryOverview(data) {
    const box = $("tel-ov-body"); if (!box) return;
    if (!data?.available) { box.innerHTML = `<div class="pd-notice">D1 第一方埋点数据库暂不可用：${esc(data?.reason || "unavailable")}</div>`; return; }
    const s = data.summary || {};
    if (s.activeProjects > 0) state.telActiveCount = s.activeProjects;
    if ($("sb-tel-badge") && state.telActiveCount > 0) $("sb-tel-badge").textContent = String(state.telActiveCount);
    const projs = data.projects || [];
    box.innerHTML = (!data.hasData ? '<div class="int-banner"><strong>当前时间窗口暂无第一方埋点数据：</strong>点击「接入新项目」复制 <code>/z/v1.js</code> 脚本或发送冒烟测试事件即可实时看到统计。</div>' : "") +
      `<section class="tel-kpi-grid">${[
        ["全站去重独立访客 (UV)", "零 Cookie", "", fmtNum(s.uv), "按月轮换匿名哈希"],
        ["全站页面浏览 (PV)", `${fmtNum(s.sessions)} 会话`, " is-muted", fmtNum(s.pageviews), `平均停留 ${fmtDurSec(s.avgDurationSec)}`],
        ["自定义转化事件", "Funnel", " is-muted", fmtNum(s.customEvents), "signup / export / purchase"],
        ["已上报活跃项目", data.win === "today" ? "24h" : data.win === "d30" ? "30 天" : "7 天", "", `${fmtNum(s.activeProjects)}<span class="kpi-val-sm">/ ${DATA.items.length || 180}</span>`, "点击下方项目直达深钻抽屉"],
      ].map(([l, t, tc, v, sub]) => `<div class="kpi"><div class="kpi-top"><span class="kpi-label">${l}</span><span class="kpi-tag${tc}">${t}</span></div><div class="kpi-val">${v}</div><div class="kpi-sub">${sub}</div></div>`).join("")}</section>` +
      `<section class="panel"><div class="panel-head"><span class="panel-title">全站第一方埋点趋势（D1 实时聚合）</span><div class="seg-tabs" id="tel-ov-metric-tabs"><button type="button" class="seg-btn${state.telOvMetric === "uv" ? " active" : ""}" data-tovmet="uv">去重 UV</button><button type="button" class="seg-btn${state.telOvMetric === "pageviews" ? " active" : ""}" data-tovmet="pageviews">页面 PV</button><button type="button" class="seg-btn${state.telOvMetric === "events" ? " active" : ""}" data-tovmet="events">转化事件</button></div></div><svg class="trend-svg" id="tel-ov-svg" style="height:178px"></svg><div class="trend-readout" id="tel-ov-tip">--</div></section>` +
      `<section class="panel"><div class="panel-head"><span class="panel-title">已接入项目第一方数据排行（${projs.length} 项）</span><span class="panel-meta-muted">点击项目打开埋点抽屉</span></div>${projs.length ? `<div style="overflow-x:auto"><table class="tel-proj-table"><thead><tr><th>项目 / 主线</th><th class="r">去重 UV</th><th class="r">页面 PV</th><th class="r">转化事件</th><th class="r">平均停留</th><th class="r">最近上报</th></tr></thead><tbody>${projs.map((p) => { const ml = mainlineBadge(p.major); return `<tr data-tel-open="${esc(p.projectId)}"><td><div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap"><span class="tel-proj-name">${esc(p.name)}</span>${p.major ? `<span class="ml-tag ${ml.cls}">${esc(ml.label)}</span>` : ""}</div><div class="tel-proj-id">${esc(p.projectId)}</div></td><td class="r">${fmtNum(p.uv)}</td><td class="r">${fmtNum(p.pageviews)}</td><td class="r">${fmtNum(p.customEvents)}</td><td class="r">${fmtDurSec(p.avgDurationSec)}</td><td class="r" style="color:var(--text-4)">${esc(p.lastTs ? formatLocalTime(new Date(p.lastTs * 1000).toISOString()).replace(" 本地", "") : "--")}</td></tr>`; }).join("")}</tbody></table></div>` : `<div class="panel-meta-muted" style="padding:12px 0">暂无已上报项目，可前往 <a href="${esc(sectionUrlPath("integrate"))}" data-nav="integrate" style="color:var(--accent-ink);text-decoration:underline">SDK 与 MCP 接入工作台</a> 快速接入。</div>`}</section>` +
      `<div class="tel-2col">${renderRefPanel(data, "panel", "panel-head", "panel-title", "全站引流来源 (Referrer & UTM)")}${renderEvtPanel(data, "panel", "panel-head", "panel-title", "全站自定义转化事件与多端分布", true)}</div>`;

    const drawOv = () => {
      const mk = ["pageviews", "events"].includes(state.telOvMetric) ? state.telOvMetric : "uv", arr = data.series || [], lat = arr[arr.length - 1];
      renderBarLineChart("tel-ov-svg", "tel-ov-tip", { items: arr, W: 1040, H: 186, color: "var(--ok)", crosshair: false, getVal: (d) => d[mk], getLabel: (d) => data.granularity === "hour" ? d.label : d.label.slice(5), getTip: (d) => `${d.label} · 去重 UV ${fmtNum(d.uv)} · 页面 PV ${fmtNum(d.pageviews)} · 转化事件 ${fmtNum(d.events)}`, defaultTipHtml: lat ? `<span>最新 (${esc(lat.label)}) · UV ${fmtNum(lat.uv)} · PV ${fmtNum(lat.pageviews)} · 事件 ${fmtNum(lat.events)}</span>` : "暂无上报", emptyText: "当前窗口暂无第一方埋点上报趋势" });
    };
    drawOv();
    bindTabs("tel-ov-metric-tabs", "data-tovmet", (v, b) => { state.telOvMetric = v; $$("#tel-ov-metric-tabs .seg-btn").forEach((x) => x.classList.toggle("active", x === b)); drawOv(); });
    box.onclick = (e) => { const r = e.target.closest("[data-tel-open]"); if (r) { state.projMode = "telemetry"; openProjectDrawer(r.getAttribute("data-tel-open")); } };
  }

  function loadTelemetryOverview(winKey, force) {
    const win = winKey || state.telOvWin || "d7";
    if (!force && telOvCache[win]) return renderTelemetryOverview(telOvCache[win]);
    if ($("tel-ov-body")) $("tel-ov-body").innerHTML = '<div class="pd-loading">正在聚合 Cloudflare D1 全站第一方埋点数据...</div>';
    fetch(apiUrl("/api/telemetry-overview.json?win=" + encodeURIComponent(win))).then((r) => handleAuthStatus(r) ? null : r.json()).then((res) => { if (res?.ok) { telOvCache[win] = res; renderTelemetryOverview(res); } }).catch(() => { if ($("tel-ov-body")) $("tel-ov-body").innerHTML = '<div class="pd-notice">无法连接 D1 汇总接口。</div>'; });
  }
  bindTabs("tel-ov-win-tabs", "data-telwin", (v, b) => { state.telOvWin = v; $$("#tel-ov-win-tabs .seg-btn").forEach((x) => x.classList.toggle("active", x === b)); loadTelemetryOverview(v, false); });
  if ($("btn-refresh-tel-ov")) $("btn-refresh-tel-ov").onclick = () => { delete telOvCache[state.telOvWin]; loadTelemetryOverview(state.telOvWin, true); };

  /* ── SDK & MCP Integration Workbench (/integrate) ── */
  function populateIntegrateSelect() {
    const sel = $("int-proj-select"); if (!sel) return;
    if (!DATA.items.length) { const fb = DATA.defaultProjectId || "main-site"; sel.innerHTML = `<option value="${esc(fb)}">${esc(fb)}</option>`; return; }
    let cur = state.integrateProj || DATA.defaultProjectId || DATA.items[0].id;
    if (!DATA.items.some((x) => x.id === cur)) cur = DATA.items[0].id;
    sel.innerHTML = DATA.majors.map((m) => { const list = DATA.items.filter((it) => it.major === m.id); return list.length ? `<optgroup label="${esc(m.title)}">${list.map((it) => `<option value="${esc(it.id)}"${it.id === cur ? " selected" : ""}>${esc(it.name)} (${esc(it.id)})</option>`).join("")}</optgroup>` : ""; }).join("");
    if (sel.value) state.integrateProj = sel.value;
  }

  function renderIntegrateView() {
    const box = $("int-body"); if (!box) return;
    const pid = state.integrateProj || DATA.defaultProjectId || DATA.items[0]?.id || "main-site", ih = shortUrl(INGEST_ORIGIN);
    const htmlSnip = `<script defer src="${INGEST_ORIGIN}/z/v1.js" data-project="${pid}"></script>`;
    const idSnip = `// 用户登录后打通历史匿名行为与跨站人群画像\nwindow.zalizeIdentify?.(user.id, { plan: 'pro', track: 'kaoyan' })\n// 自定义事件 + 属性拆解\nwindow.zalizeTrack?.('export_pdf', { template: 'minimal' })\n// 退出登录时重置本地匿名 ID（防共享设备串号）\nwindow.zalizeReset?.()`;
    const wxSnip = `import { createWeChatTelemetry } from '@zalize/telemetry'\nconst tel = createWeChatTelemetry({ project: '${pid}', endpoint: '${INGEST_ORIGIN}/z/e' })\ntel.pageview('/pages/index/index')\ntel.track('submit_exam', { score: 86 })`;
    const mcpSnip = JSON.stringify({ mcpServers: { [MCP_SERVER_NAME]: { url: `${CANONICAL_ORIGIN}/mcp`, headers: { Authorization: "Bearer <ADMIN_TOKEN_OR_EMERGENCY_TOKEN>" } } } }, null, 2);
    const curlSnip = `curl -X POST ${INGEST_ORIGIN}/z/e -H 'Content-Type: text/plain;charset=UTF-8' -d '{"project":"${pid}","event":"signup","path":"/pricing","utm_source":"github"}'`;
    const tools = [
      ["get_global_status", "只读", "全站探针健康状态、P50/P95 延迟与异常清单"],
      ["get_traffic_overview", "只读", "Cloudflare 边缘流量结构、Top 10 地域与 Top 15 站点"],
      ["get_telemetry_overview", "只读", "D1 全站第一方去重 UV、PV、已上报项目榜、Referrer 与转化事件"],
      ["get_project_analytics", "只读", "按 project_id 联合拉取单项目 Edge GraphQL + D1 埋点分析"],
      ["list_mainlines", "只读", "列出业务主线及其资产数、探针数元数据"],
      ["ping_registered_url", "运维 (ops)", "对已登记白名单 URL 执行实时按需 HTTP 测活"],
      ["query_events", "只读", "事件列表、props_json 结构化属性拆解与可筛选实时事件流"],
      ["run_funnel", "只读", "多步（2–8 步）跨会话转化漏斗、中位转化耗时与维度拆解"],
      ["get_retention_and_lifecycle", "只读", "D1–D30 / W1–W7 队列留存热力矩阵、生命周期四象限与 DAU/WAU/MAU"],
      ["get_user_paths", "只读", "从入口页向后展开或从转化事件向前溯源的 Top 流转路径"],
      ["query_cohorts", "只读", "列出或实时计算内置/自定义规则人群规模、设备/来源分布"],
      ["compare_cohorts", "只读", "两组人群规模、活跃天数、高频转化事件横向对比"],
      ["inspect_person", "只读 (脱敏)", "检索用户目录或查看单用户跨项目画像、标签与完整时间轴"],
      ["detect_anomalies", "只读", "DoD/WoW/MoM 周期环比对比与 ≥25% 显著异动自动诊断"],
      ["query_analytics_sql", "运维 (ops)", "对 telemetry_* 表的严格只读 SELECT 查询（最多 200 行）"],
    ];
    box.innerHTML = `<div class="int-banner"><strong>v9.0 双轨身份 + 防拦截架构：</strong>控制台运行在 <code>${esc(CANONICAL_ORIGIN)}</code>，终端采集走中性路径 <code>${esc(INGEST_ORIGIN)}/z/v1.js</code> 与 <code>/z/e</code>（&lt; 4.5 KB），默认支持 <code>anon_id</code> + <code>zalizeIdentify</code> 跨站合并、滚动深度、<code>data-track</code> 点击与 LCP/CLS；加 <code>data-mode="strict"</code> 可切回严格零存储模式。</div><div class="int-test-status" id="int-test-status"></div><div class="int-grid"><section class="int-card"><div class="int-card-head"><span class="int-card-title">1. HTML / SPA 一行防拦截脚本</span><button type="button" class="mini-btn" data-int-copy="${esc(htmlSnip)}">复制</button></div><div class="int-card-sub">自动采集 SPA 路由、Referrer/UTM、停留时长、滚动深度、外链点击与 LCP/CLS。</div><div class="pd-code-card"><pre class="pd-code-pre is-wrap">${esc(htmlSnip)}</pre></div></section><section class="int-card"><div class="int-card-head"><span class="int-card-title">2. 身份识别、自定义事件与退出重置</span><button type="button" class="mini-btn" data-int-copy="${esc(idSnip)}">复制</button></div><div class="int-card-sub">登录后调用 <code>zalizeIdentify</code> 自动合并匿名历史，支持跨产品人群与留存分析。</div><div class="pd-code-card"><pre class="pd-code-pre">${esc(idSnip)}</pre></div></section><section class="int-card"><div class="int-card-head"><span class="int-card-title">3. 小程序 / 桌面端 / REST 直报</span><button type="button" class="mini-btn" data-int-copy="${esc(wxSnip)}">复制小程序</button></div><div class="int-card-sub">小程序配置合法域名 <code>${esc(ih)}</code> 后向 <code>POST ${esc(INGEST_ORIGIN)}/z/e</code> 批量上报。</div><div class="pd-code-card"><pre class="pd-code-pre">${esc(wxSnip)}</pre></div><div class="pd-code-card"><div class="pd-code-head"><span>cURL / 服务端直报</span><button type="button" class="mini-btn" data-int-copy="${esc(curlSnip)}">复制</button></div><pre class="pd-code-pre is-wrap">${esc(curlSnip)}</pre></div></section><section class="int-card"><div class="int-card-head"><span class="int-card-title">4. AI Agent MCP 接入（15 工具 + 3 剧本）</span><button type="button" class="mini-btn" data-int-copy="${esc(mcpSnip)}">复制配置</button></div><div class="int-card-sub">标准 JSON-RPC 2.0 Streamable HTTP，端点 <code>POST ${esc(CANONICAL_ORIGIN)}/mcp</code>，兼容 Antigravity / Claude / Cursor。</div><div class="pd-code-card"><pre class="pd-code-pre">${esc(mcpSnip)}</pre></div></section><section class="int-card is-full"><div class="int-card-head"><span class="int-card-title">内置 MCP 分析工具清单（${esc(MCP_SERVER_NAME)} · 15 Tools）</span><span class="panel-meta-muted">权限对齐 read / ops</span></div><div style="overflow-x:auto"><table class="link-table"><thead><tr><th>工具名</th><th>所需权限</th><th>能力说明</th></tr></thead><tbody>${tools.map(([n, p, d]) => `<tr><td><span class="proto-pill">${n}</span></td><td>${p}</td><td>${d}</td></tr>`).join("")}</tbody></table></div></section></div>`;
    box.onclick = (e) => {
      const cp = e.target.closest("[data-int-copy]"); if (cp) return copyText(cp.getAttribute("data-int-copy"), cp);
      const op = e.target.closest("[data-int-open-drawer]"); if (op) { state.projMode = "telemetry"; openProjectDrawer(op.getAttribute("data-int-open-drawer")); }
    };
  }
  if ($("int-proj-select")) $("int-proj-select").onchange = function () { state.integrateProj = this.value; renderIntegrateView(); };
  if ($("int-test-btn")) $("int-test-btn").onclick = function () {
    const pid = state.integrateProj || DATA.defaultProjectId || "main-site", sid = "wb_" + Date.now().toString(36), stEl = $("int-test-status");
    this.disabled = true; this.textContent = "发送中...";
    fetch("/z/e", { method: "POST", headers: { "content-type": "text/plain;charset=UTF-8" }, body: JSON.stringify({ events: [{ project: pid, event: "pageview", path: "/", referrer: shortUrl(INGEST_ORIGIN), utm_source: "zanalytics", utm_campaign: "workbench_smoke", sid, platform: "web" }, { project: pid, event: "zanalytics_smoke_test", path: "/", sid, platform: "web", props: { source: "integrate" } }] }) }).then((r) => {
      delete telCache[`${pid}:${state.projWin}`]; delete telOvCache[state.telOvWin];
      if (stEl) { stEl.className = "int-test-status is-visible" + (r.ok ? "" : " is-err"); stEl.innerHTML = r.ok ? `<span>✓ 已通过 POST /z/e 写入 D1（project=${esc(pid)} · HTTP ${r.status}）</span><button type="button" class="mini-btn is-inspect" data-int-open-drawer="${esc(pid)}">立即查看项目埋点</button>` : `<span>✗ 上报失败（HTTP ${r.status}）</span>`; }
    }).catch(() => { if (stEl) { stEl.className = "int-test-status is-visible is-err"; stEl.textContent = "✗ 网络请求失败"; } }).finally(() => { this.disabled = false; this.textContent = "发送冒烟测试事件"; });
  };

  /* ── Command Palette (Ctrl+K) ── */
  let cmdIdx = 0, cmdEntries = [];
  const isCmdOpen = () => Boolean($("cmd-modal")?.classList.contains("is-open"));
  function renderCmdList(query) {
    const listEl = $("cmd-list"); if (!listEl) return;
    const q = String(query || "").trim().toLowerCase();
    const secs = Object.keys(NAV_SECTIONS).filter((k) => !q || `${NAV_SECTIONS[k].title} ${NAV_SECTIONS[k].group} ${k} ${NAV_SECTIONS[k].path}`.toLowerCase().includes(q));
    const projs = DATA.items.filter((it) => !q ? ["career", "tools_saas", "infra_core"].includes(it.major) : `${it.name} ${it.id} ${it.host} ${it.desc || ""}`.toLowerCase().includes(q)).slice(0, q ? 12 : 8);
    cmdEntries = []; let html = "";
    if (secs.length) {
      html += '<div class="cmd-sec-lbl">控制台栏目</div>' + secs.map((k) => { const m = NAV_SECTIONS[k], idx = cmdEntries.push({ type: "nav", id: k }) - 1; return `<button type="button" class="cmd-item${idx === 0 ? " is-selected" : ""}" data-cmd-idx="${idx}"><span class="cmd-item-main"><span class="cmd-item-title">${esc(m.title)}</span><span class="cmd-item-sub">${esc(m.group + " · " + m.path)}</span></span><span class="cmd-item-tag">栏目</span></button>`; }).join("");
    }
    if (projs.length) {
      html += `<div class="cmd-sec-lbl">项目深钻抽屉（${projs.length}）</div>` + projs.map((it) => { const idx = cmdEntries.push({ type: "proj", id: it.id }) - 1, ml = mainlineBadge(it.major); return `<button type="button" class="cmd-item${idx === 0 ? " is-selected" : ""}" data-cmd-idx="${idx}"><span class="cmd-item-main"><span class="cmd-item-title">${esc(it.name)}</span><span class="cmd-item-sub">${esc(it.host + " · " + it.id)}</span></span><span class="ml-tag ${ml.cls}">${esc(ml.label)}</span></button>`; }).join("");
    }
    cmdIdx = 0; listEl.innerHTML = html || '<div class="panel-meta-muted" style="padding:20px;text-align:center">未找到匹配的栏目或项目</div>';
  }
  const execCmd = (e) => { if (!e) return; closeCmdPalette(); e.type === "nav" ? navigateToSection(e.id) : openProjectDrawer(e.id); };
  function openCmdPalette() {
    ["cmd-modal", "cmd-backdrop"].forEach((id) => { const el = $(id); if (el) { el.classList.add("is-open"); el.setAttribute("aria-hidden", "false"); } });
    if ($("cmd-input")) { $("cmd-input").value = ""; renderCmdList(""); setTimeout(() => $("cmd-input").focus(), 20); }
  }
  function closeCmdPalette() { ["cmd-modal", "cmd-backdrop"].forEach((id) => { const el = $(id); if (el) { el.classList.remove("is-open"); el.setAttribute("aria-hidden", "true"); } }); }
  if ($("sb-search-btn")) $("sb-search-btn").onclick = openCmdPalette;
  if ($("cmd-close")) $("cmd-close").onclick = closeCmdPalette;
  if ($("cmd-backdrop")) $("cmd-backdrop").onclick = closeCmdPalette;
  if ($("cmd-input")) {
    $("cmd-input").oninput = function () { renderCmdList(this.value); };
    $("cmd-input").onkeydown = (e) => {
      if (!cmdEntries.length) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); cmdIdx = (cmdIdx + (e.key === "ArrowDown" ? 1 : -1) + cmdEntries.length) % cmdEntries.length; $$("#cmd-list .cmd-item").forEach((el, i) => { el.classList.toggle("is-selected", i === cmdIdx); if (i === cmdIdx) el.scrollIntoView({ block: "nearest" }); }); }
      else if (e.key === "Enter") { e.preventDefault(); execCmd(cmdEntries[cmdIdx]); }
    };
  }
  if ($("cmd-list")) $("cmd-list").onclick = (e) => { const b = e.target.closest("[data-cmd-idx]"); if (b) execCmd(cmdEntries[+b.getAttribute("data-cmd-idx")]); };

  /* ── Expose Clean Bridge for ui/v9.js Product Analytics Views ── */
  window.__Z_CTX = { $, $$, DATA, state, apiUrl, esc, fmtNum, fmtDurSec, navigateToSection, handleAuthStatus, copyText, formatLocalTime, bindTabs };

  /* ── Boot & Async Hydration ── */
  syncSectionUI(state.section); syncControlUI();
  renderCoverTrafficKpis(); renderMainlineHealthKpi(); renderIncidents(); renderHistory(); renderDailyTrend(); renderDomainBars(); renderTrafficSection(); renderGroups(); renderMajors(); renderSubChips(); renderPinnedBar(); renderFleet();
  if (state.section === "traffic") ensureWorldMap();
  if (state.section === "telemetry") loadTelemetryOverview(state.telOvWin, false);
  if (state.section === "integrate") { populateIntegrateSelect(); renderIntegrateView(); }
  if (CATALOG_LOADING) {
    fetch(apiUrl("/assets/catalog.json?v=" + encodeURIComponent(DATA.assetVer || "90"))).then((r) => r.ok ? r.json() : []).then((items) => {
      if (!Array.isArray(items)) return;
      DATA.items = items; CATALOG_LOADING = false; rebuildItemLookup(); FLAT_ENDPOINTS = buildFlatEndpoints(); syncControlUI();
      renderTrafficSection(); renderGroups(); renderMajors(); renderSubChips(); renderPinnedBar(); renderFleet();
      if (state.section === "integrate") { populateIntegrateSelect(); renderIntegrateView(); }
      window.__Z_V9?.onCatalogReady();
      if (state.project) openProjectDrawer(state.project);
    }).catch(() => { CATALOG_LOADING = false; });
  } else if (state.project) openProjectDrawer(state.project);
  if (!DATA.traffic || DATA.traffic.partial) hydrateFullTraffic(false);
})();
