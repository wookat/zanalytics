#!/usr/bin/env node
// zanalytics v8.0 — Zero-Dependency Pure-Node ESM Builder, Minifier & Generic SVG Generator
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const VERSION = "9.0";
const ASSET_VER = "90";

function parseArgs(argv) {
  let configPath = process.env.ZANALYTICS_CONFIG || "";
  let outPath = "";
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--config" && argv[i + 1]) configPath = argv[++i];
    else if (argv[i] === "--out" && argv[i + 1]) outPath = argv[++i];
  }
  if (!configPath) {
    const studio = path.join(ROOT, "config", "studio.json");
    configPath = fs.existsSync(studio) ? studio : path.join(ROOT, "config.example.json");
  }
  return { configPath: path.resolve(configPath), outPath: path.resolve(outPath || path.join(ROOT, "worker.js")) };
}

function minifyCss(css) {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\s+/g, " ")
    .replace(/\s*([{}:;,>~])\s*/g, "$1")
    .replace(/;}/g, "}")
    .trim();
}

// Safe zero-dependency JS compactor: strips full-line comments, leading indentation & blank lines
// without ever risking quote/regex/nested-template-literal corruption.
function minifyJs(src) {
  return src
    .replace(/\r\n/g, "\n")
    .replace(/^[ \t]*\/\*[\s\S]*?\*\/[ \t]*$/gm, "")
    .replace(/^[ \t]*\/\/.*$/gm, "")
    .replace(/^[ \t]+/gm, "")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

const escXml = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function buildGenericArchSvg(brand, mainlines, sites, checks) {
  const bName = escXml(brand.name || "Analytics");
  const ingestHost = escXml(new URL(brand.ingestOrigin || "https://example.com").hostname);
  const canonHost = escXml(new URL(brand.canonicalOrigin || "https://analytics.example.com").hostname);
  const mls = mainlines.slice(0, 5);
  const n = Math.max(1, mls.length), gap = 12, boxW = Math.floor((1076 - gap * (n - 1)) / n);
  const nodes = mls.map((ml, i) => {
    const x = 22 + i * (boxW + gap), sc = sites.filter((s) => s.major === ml.id).length, cc = checks.filter((c) => c.group === ml.id).length;
    return `<g class="arch-node" data-arch-major="${escXml(ml.id)}" data-arch-tip="${escXml(ml.title)} (${sc} sites · ${cc} probes)"><rect x="${x}" y="206" width="${boxW}" height="79" rx="3" fill="var(--surface)" stroke="var(--ok-bd)"/><text x="${x + 12}" y="226" fill="var(--ok)" font-size="10" font-family="var(--font-mono)">${escXml(ml.tag || ml.id)} (${sc} / ${cc})</text><text x="${x + 12}" y="247" fill="var(--text)" font-size="13" font-weight="560">${escXml(ml.title)}</text><text x="${x + 12}" y="268" fill="var(--text-3)" font-size="10" font-family="var(--font-mono)">${escXml((ml.desc || "").slice(0, 32))}</text></g>`;
  }).join("");
  return `<svg class="arch-svg" viewBox="0 0 1120 440" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${bName} Architecture">
  <rect x="6" y="6" width="1108" height="74" rx="3" fill="var(--bg)" stroke="var(--border)"/>
  <rect x="6" y="92" width="1108" height="70" rx="3" fill="var(--bg)" stroke="var(--border)"/>
  <rect x="6" y="174" width="1108" height="122" rx="3" fill="var(--bg)" stroke="var(--border)"/>
  <rect x="6" y="308" width="1108" height="122" rx="3" fill="var(--bg)" stroke="var(--border)"/>
  <text x="20" y="25" fill="var(--text-4)" font-size="10.5" font-family="var(--font-mono)">LAYER 01 · CLIENTS &amp; FIRST-PARTY BEACONS</text>
  <text x="20" y="111" fill="var(--text-4)" font-size="10.5" font-family="var(--font-mono)">LAYER 02 · CLOUDFLARE EDGE &amp; ANTI-ADBLOCK ROUTING (${ingestHost}/z/*)</text>
  <text x="20" y="193" fill="var(--text-4)" font-size="10.5" font-family="var(--font-mono)">LAYER 03 · MONITORED MAINLINES (${sites.length} SITES · ${checks.length} PROBES)</text>
  <text x="20" y="327" fill="var(--text-4)" font-size="10.5" font-family="var(--font-mono)">LAYER 04 · ${bName.toUpperCase()} CONTROL PLANE (${canonHost})</text>
  <g class="arch-node" data-arch-tip="Web &amp; App clients loading /z/v1.js"><rect x="20" y="34" width="520" height="36" rx="3" fill="var(--surface)" stroke="var(--border-strong)"/><text x="34" y="57" fill="var(--text)" font-size="12" font-weight="500">Web / Mobile / App Clients</text><text x="260" y="57" fill="var(--text-3)" font-size="10.5" font-family="var(--font-mono)">${ingestHost}/z/v1.js → /z/e</text></g>
  <g class="arch-node" data-arch-nav="integrate" data-arch-tip="AI Agents via Streamable HTTP POST /mcp"><rect x="556" y="34" width="542" height="36" rx="3" fill="var(--surface)" stroke="var(--accent-bd)"/><text x="570" y="57" fill="var(--text)" font-size="12" font-weight="500">AI Agents &amp; MCP Clients</text><text x="780" y="57" fill="var(--accent-ink)" font-size="10.5" font-family="var(--font-mono)">POST ${canonHost}/mcp</text></g>
  <g class="arch-node" data-arch-nav="traffic" data-arch-tip="Cloudflare Edge GraphQL &amp; Workers routing"><rect x="20" y="120" width="1078" height="34" rx="3" fill="var(--surface-raised)" stroke="var(--accent-bd)"/><text x="34" y="142" fill="var(--text)" font-size="12" font-weight="500">Cloudflare Edge Network</text><text x="260" y="142" fill="var(--text-3)" font-size="10.5" font-family="var(--font-mono)">GraphQL Analytics · /z/* Ingest · Health Cron</text></g>
  ${nodes}
  <g class="arch-node" data-arch-nav="telemetry" data-arch-tip="D1 Rollup Telemetry + L1/L2 Edge Cache + KV Probes"><rect x="20" y="340" width="1078" height="76" rx="3" fill="var(--surface)" stroke="var(--accent-bd)"/><text x="34" y="365" fill="var(--text)" font-size="13" font-weight="560">${bName} (zanalytics v${VERSION})</text><text x="34" y="388" fill="var(--accent-ink)" font-size="10.5" font-family="var(--font-mono)">${canonHost} · D1 Rollups · L1 SWR + L2 Cache · ${checks.length} Probes · MCP</text></g>
</svg>`;
}

function classifySurface(item) {
  if (item.surface) return item.surface;
  const u = String(item.url || "").toLowerCase();
  if (u.includes("/health") || u.includes("/api/")) return "api";
  return "web";
}

function normalizeConfig(raw) {
  const isCustom = !raw.isStudioDefault;
  const brand = raw.brand || {};
  const auth = raw.auth || {};
  const domains = raw.domains || {};
  const mainlines = raw.mainlines || [];
  const sites = (raw.sites || []).map((s) => {
    const u = new URL(s.url);
    const endpoints = (s.endpoints || []).map((ep) => ({ ...ep, surface: classifySurface(ep) }));
    return { ...s, host: s.host || u.hostname.toLowerCase(), tier: s.tier || "subdomain", major: s.major || mainlines[0]?.id || "web_apps", surface: classifySurface(s), endpoints };
  });
  const checks = raw.checks || [];
  const surfCounts = { web: 0, api: 0, compute: 0, gateway: 0, mail_mcp: 0, asset_seo: 0 };
  let aggEndpoints = 0;
  for (const s of sites) {
    surfCounts[s.surface] = (surfCounts[s.surface] || 0) + 1;
    for (const ep of (s.endpoints || [])) { aggEndpoints++; surfCounts[ep.surface] = (surfCounts[ep.surface] || 0) + 1; }
  }
  const cfZones = domains.cfZones || {};
  const allZoneIds = Object.values(cfZones);
  const canonicalOrigin = (brand.canonicalOrigin || "https://analytics.example.com").replace(/\/+$/, "");
  const ingestOrigin = (brand.ingestOrigin || "https://example.com").replace(/\/+$/, "");
  const canonicalHost = new URL(canonicalOrigin).hostname.toLowerCase();
  const ingestHost = new URL(ingestOrigin).hostname.toLowerCase();
  const cfg = {
    version: VERSION, assetVer: ASSET_VER, isCustomConfig: isCustom,
    brandName: brand.name || "Analytics", brandShort: brand.shortName || "analytics", brandSub: brand.subtitle || "Analytics",
    pageTitle: brand.title || `${brand.name || "Analytics"} — Edge Traffic & Telemetry`,
    canonicalOrigin, canonicalHost, ingestOrigin, ingestHost,
    homeUrl: brand.homeUrl || `${ingestOrigin}/`,
    alertFrom: brand.alertFrom || `Analytics <noreply@${ingestHost}>`,
    zmailUrl: brand.zmailUrl || "",
    mcpServerName: brand.mcpServerName || "zanalytics-mcp",
    defaultZaccountUrl: String(auth.defaultAccountUrl || "").replace(/\/+$/, ""),
    defaultAuthMode: auth.mode || (isCustom ? "token" : "sso"),
    defaultProjectId: brand.defaultProjectId || sites[0]?.id || "main-site",
    defaultGroupId: mainlines[mainlines.length - 1]?.id || "infra_core",
    sidebarLinks: brand.sidebarLinks || [], footerLinks: brand.footerLinks || [],
    archRows: raw.archRows || [], govCards: raw.govCards || [],
    ownedDomains: domains.owned || [ingestHost],
    domainToZoneId: cfZones,
    zoneId: allZoneIds[0] || "",
    allZoneIds,
    extraZoneIds: allZoneIds.slice(1),
    hostCanonicalMap: domains.hostCanonicalMap || {},
    dailyTrafficHost: domains.dailyTrafficHost || ingestHost,
  };
  const checkGroups = mainlines.map((m) => ({ id: m.id, title: m.groupTitle || m.title, subtitle: m.groupSubtitle || m.desc || "" }));
  const majorCats = mainlines.map(({ groupTitle, groupSubtitle, ...rest }) => rest);
  const archSvg = brand.archSvgPath && fs.existsSync(path.join(ROOT, brand.archSvgPath))
    ? fs.readFileSync(path.join(ROOT, brand.archSvgPath), "utf8").trim()
    : buildGenericArchSvg(brand, mainlines, sites, checks);
  return { cfg, sites, checks, checkGroups, majorCats, aggEndpoints, surfCounts, archSvg };
}

function bundleWorker(genCode) {
  const order = ["cache.js", "auth.js", "probes.js", "edge.js", "telemetry.js", "cohorts.js", "analytics.js", "mcp.js", "ai_analyst.js", "shell.js", "index.js"];
  const chunks = [`// Auto-generated zanalytics v${VERSION} single-file Worker bundle — DO NOT EDIT DIRECTLY\n`, genCode];
  for (const file of order) {
    let code = fs.readFileSync(path.join(ROOT, "src", file), "utf8");
    // Strip internal relative imports (all modules are concatenated in topological order)
    code = code.replace(/^import\s+[\s\S]*?from\s+["']\.\/[^"']+["'];?\r?\n/gm, "");
    if (file !== "index.js") {
      // Drop module-internal export keywords so only index.js defines public exports
      code = code.replace(/^export\s+(?=(?:async\s+)?(?:function|class|const|let|var)\s)/gm, "");
    }
    chunks.push(`\n/* ── ${file} ── */\n` + code.trim() + "\n");
  }
  return chunks.join("");
}

function main() {
  const { configPath, outPath } = parseArgs(process.argv.slice(2));
  const rawCfg = JSON.parse(fs.readFileSync(configPath, "utf8"));
  const { cfg, sites, checks, checkGroups, majorCats, aggEndpoints, surfCounts, archSvg } = normalizeConfig(rawCfg);

  const rawCss = fs.readFileSync(path.join(ROOT, "ui", "styles.css"), "utf8");
  const rawApp = fs.readFileSync(path.join(ROOT, "ui", "app.js"), "utf8") + "\n" + fs.readFileSync(path.join(ROOT, "ui", "v9.js"), "utf8");
  const rawBeacon = fs.readFileSync(path.join(ROOT, "ui", "t.js"), "utf8").replaceAll("__INGEST_ORIGIN__", cfg.ingestOrigin);
  const worldMap = fs.readFileSync(path.join(ROOT, "data", "world_map.json"), "utf8").trim();

  const minCss = minifyCss(rawCss);
  const minApp = minifyJs(rawApp);
  const minBeacon = minifyJs(rawBeacon);
  // Syntax-verify minified JS right at build time
  new Function(minApp);
  new Function(minBeacon);

  const genCode = [
    `const CFG = ${JSON.stringify(cfg)};`,
    `const ALL_SITES = ${JSON.stringify(sites)};`,
    `const SITE_BY_ID = Object.fromEntries(ALL_SITES.map((s) => [s.id, s]));`,
    `const CHECKS = ${JSON.stringify(checks)};`,
    `const CHECK_GROUPS = ${JSON.stringify(checkGroups)};`,
    `const CHECK_GROUP_BY_ID = Object.fromEntries(CHECK_GROUPS.map((g) => [g.id, g]));`,
    `const MAJOR_CATS = ${JSON.stringify(majorCats)};`,
    `const AGG_ENDPOINTS_COUNT = ${aggEndpoints};`,
    `const SURFACE_COUNTS = ${JSON.stringify(surfCounts)};`,
    `const ARCH_SVG = ${JSON.stringify(archSvg)};`,
    `const STYLES_CSS = ${JSON.stringify(minCss)};`,
    `const APP_JS = ${JSON.stringify(minApp)};`,
    `const BEACON_JS = ${JSON.stringify(minBeacon)};`,
    `const WORLD_MAP_JSON = ${JSON.stringify(worldMap)};`,
  ].join("\n") + "\n";

  // Also emit src/generated.js for direct IDE/module inspection
  fs.writeFileSync(
    path.join(ROOT, "src", "generated.js"),
    genCode.replace(/^const /gm, "export const "),
    "utf8"
  );

  const bundled = bundleWorker(genCode);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, bundled, "utf8");
  console.log(
    `Built ${path.relative(ROOT, outPath)} v${VERSION} (${Buffer.byteLength(bundled).toLocaleString()} B | CSS ${Buffer.byteLength(minCss).toLocaleString()} B | App ${Buffer.byteLength(minApp).toLocaleString()} B | Beacon ${Buffer.byteLength(minBeacon).toLocaleString()} B | Map ${Buffer.byteLength(worldMap).toLocaleString()} B | ${sites.length} sites, ${checks.length} checks)`
  );
}

main();
