#!/usr/bin/env node
// zanalytics v10.0 — Zero-Dependency Pure-Node ESM Bundler, Minifier & Generic SVG Generator
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const VERSION = "10.0", ASSET_VER = "100";
const escXml = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const minCss = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ").replace(/\s*([{}:;,>~])\s*/g, "$1").replace(/;}/g, "}").trim();
const minJs = (s) => s.replace(/\r\n/g, "\n").replace(/^[ \t]*\/\*[\s\S]*?\*\/[ \t]*$/gm, "").replace(/^[ \t]*\/\/.*$/gm, "").replace(/^[ \t]+/gm, "").replace(/\n{2,}/g, "\n").trim();

function parseArgs(argv) {
  let cfg = process.env.ZANALYTICS_CONFIG || "", out = "";
  for (let i = 0; i < argv.length; i++) { if (argv[i] === "--config" && argv[i + 1]) cfg = argv[++i]; else if (argv[i] === "--out" && argv[i + 1]) out = argv[++i]; }
  if (!cfg) { const st = path.join(ROOT, "config", "studio.json"); cfg = fs.existsSync(st) ? st : path.join(ROOT, "config.example.json"); }
  return { configPath: path.resolve(cfg), outPath: path.resolve(out || path.join(ROOT, "worker.js")) };
}

function buildGenericArchSvg(brand, mainlines, sites, checks) {
  const bN = escXml(brand.name || "Analytics"), ih = escXml(new URL(brand.ingestOrigin || "https://example.com").hostname), ch = escXml(new URL(brand.canonicalOrigin || "https://analytics.example.com").hostname);
  const mls = mainlines.slice(0, 5), n = Math.max(1, mls.length), boxW = Math.floor((1076 - 12 * (n - 1)) / n);
  const nodes = mls.map((ml, i) => {
    const x = 22 + i * (boxW + 12), sc = sites.filter((s) => s.major === ml.id).length, cc = checks.filter((c) => c.group === ml.id).length;
    return `<g class="arch-node" data-arch-major="${escXml(ml.id)}" data-arch-tip="${escXml(ml.title)} (${sc} sites · ${cc} probes)"><rect x="${x}" y="206" width="${boxW}" height="79" rx="3" fill="var(--surface)" stroke="var(--ok-bd)"/><text x="${x + 12}" y="226" fill="var(--ok)" font-size="10" font-family="var(--font-mono)">${escXml(ml.tag || ml.id)} (${sc}/${cc})</text><text x="${x + 12}" y="247" fill="var(--text)" font-size="13" font-weight="560">${escXml(ml.title)}</text><text x="${x + 12}" y="268" fill="var(--text-3)" font-size="10" font-family="var(--font-mono)">${escXml((ml.desc || "").slice(0, 32))}</text></g>`;
  }).join("");
  return `<svg class="arch-svg" viewBox="0 0 1120 440" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${bN} Architecture"><rect x="6" y="6" width="1108" height="74" rx="3" fill="var(--bg)" stroke="var(--border)"/><rect x="6" y="92" width="1108" height="70" rx="3" fill="var(--bg)" stroke="var(--border)"/><rect x="6" y="174" width="1108" height="122" rx="3" fill="var(--bg)" stroke="var(--border)"/><rect x="6" y="308" width="1108" height="122" rx="3" fill="var(--bg)" stroke="var(--border)"/><text x="20" y="25" fill="var(--text-4)" font-size="10.5" font-family="var(--font-mono)">LAYER 01 · CLIENTS &amp; DUAL-TRACK BEACONS</text><text x="20" y="111" fill="var(--text-4)" font-size="10.5" font-family="var(--font-mono)">LAYER 02 · CLOUDFLARE EDGE &amp; ANTI-ADBLOCK ROUTING (${ih}/z/*)</text><text x="20" y="193" fill="var(--text-4)" font-size="10.5" font-family="var(--font-mono)">LAYER 03 · MONITORED MAINLINES (${sites.length} SITES · ${checks.length} PROBES)</text><text x="20" y="327" fill="var(--text-4)" font-size="10.5" font-family="var(--font-mono)">LAYER 04 · ${bN.toUpperCase()} CONTROL PLANE (${ch})</text><g class="arch-node" data-arch-tip="Web &amp; App clients loading /z/v1.js"><rect x="20" y="34" width="520" height="36" rx="3" fill="var(--surface)" stroke="var(--border-strong)"/><text x="34" y="57" fill="var(--text)" font-size="12" font-weight="500">Web / Mobile / App Clients</text><text x="260" y="57" fill="var(--text-3)" font-size="10.5" font-family="var(--font-mono)">${ih}/z/v1.js → /z/e</text></g><g class="arch-node" data-arch-nav="integrate" data-arch-tip="15-Tool MCP + AI Data Analyst"><rect x="556" y="34" width="542" height="36" rx="3" fill="var(--surface)" stroke="var(--accent-bd)"/><text x="570" y="57" fill="var(--text)" font-size="12" font-weight="500">AI Agents &amp; 15-Tool MCP</text><text x="780" y="57" fill="var(--accent-ink)" font-size="10.5" font-family="var(--font-mono)">POST ${ch}/mcp</text></g><g class="arch-node" data-arch-nav="traffic" data-arch-tip="Cloudflare Edge GraphQL &amp; Workers routing"><rect x="20" y="120" width="1078" height="34" rx="3" fill="var(--surface-raised)" stroke="var(--accent-bd)"/><text x="34" y="142" fill="var(--text)" font-size="12" font-weight="500">Cloudflare Edge Network</text><text x="260" y="142" fill="var(--text-3)" font-size="10.5" font-family="var(--font-mono)">GraphQL Analytics · /z/* Ingest · Health Cron</text></g>${nodes}<g class="arch-node" data-arch-nav="telemetry" data-arch-tip="4-Layer D1 + Pre-Serialized SWR + AI Analyst"><rect x="20" y="340" width="1078" height="76" rx="3" fill="var(--surface)" stroke="var(--accent-bd)"/><text x="34" y="365" fill="var(--text)" font-size="13" font-weight="560">${bN} (zanalytics v${VERSION})</text><text x="34" y="388" fill="var(--accent-ink)" font-size="10.5" font-family="var(--font-mono)">${ch} · D1 Rollups · Funnels/Retention/Cohorts · 15-Tool MCP · AI</text></g></svg>`;
}

const surfOf = (it) => it.surface || (/\/(health|api)\//i.test(String(it.url || "")) ? "api" : "web");

function main() {
  const { configPath, outPath } = parseArgs(process.argv.slice(2));
  const raw = JSON.parse(fs.readFileSync(configPath, "utf8")), isCustom = !raw.isStudioDefault, brand = raw.brand || {}, auth = raw.auth || {}, dom = raw.domains || {}, mainlines = raw.mainlines || [], checks = raw.checks || [];
  const sites = (raw.sites || []).map((s) => ({ ...s, host: s.host || new URL(s.url).hostname.toLowerCase(), tier: s.tier || "subdomain", major: s.major || mainlines[0]?.id || "web_apps", surface: surfOf(s), endpoints: (s.endpoints || []).map((ep) => ({ ...ep, surface: surfOf(ep) })) }));
  const surfCounts = { web: 0, api: 0, compute: 0, gateway: 0, mail_mcp: 0, asset_seo: 0 }; let aggEndpoints = 0;
  for (const s of sites) { surfCounts[s.surface] = (surfCounts[s.surface] || 0) + 1; for (const ep of s.endpoints) { aggEndpoints++; surfCounts[ep.surface] = (surfCounts[ep.surface] || 0) + 1; } }
  const cfZones = dom.cfZones || {}, allZoneIds = Object.values(cfZones);
  const canonicalOrigin = (brand.canonicalOrigin || "https://analytics.example.com").replace(/\/+$/, ""), ingestOrigin = (brand.ingestOrigin || "https://example.com").replace(/\/+$/, "");
  const canonicalHost = new URL(canonicalOrigin).hostname.toLowerCase(), ingestHost = new URL(ingestOrigin).hostname.toLowerCase();
  const cfg = {
    version: VERSION, assetVer: ASSET_VER, isCustomConfig: isCustom,
    brandName: brand.name || "Analytics", brandShort: brand.shortName || "analytics", brandSub: brand.subtitle || "Analytics",
    pageTitle: brand.title || `${brand.name || "Analytics"} — Edge Traffic & Telemetry`, canonicalOrigin, canonicalHost, ingestOrigin, ingestHost,
    homeUrl: brand.homeUrl || `${ingestOrigin}/`, alertFrom: brand.alertFrom || `Analytics <noreply@${ingestHost}>`, zmailUrl: brand.zmailUrl || "",
    mcpServerName: brand.mcpServerName || "zanalytics-mcp", defaultZaccountUrl: String(auth.defaultAccountUrl || "").replace(/\/+$/, ""),
    defaultAuthMode: auth.mode || (isCustom ? "token" : "sso"), defaultProjectId: brand.defaultProjectId || sites[0]?.id || "main-site",
    defaultGroupId: mainlines[mainlines.length - 1]?.id || "infra_core", sidebarLinks: brand.sidebarLinks || [], footerLinks: brand.footerLinks || [],
    archRows: raw.archRows || [], govCards: raw.govCards || [], ownedDomains: dom.owned || [ingestHost], domainToZoneId: cfZones,
    zoneId: allZoneIds[0] || "", allZoneIds, extraZoneIds: allZoneIds.slice(1), hostCanonicalMap: dom.hostCanonicalMap || {}, dailyTrafficHost: dom.dailyTrafficHost || ingestHost,
  };
  const checkGroups = mainlines.map((m) => ({ id: m.id, title: m.groupTitle || m.title, subtitle: m.groupSubtitle || m.desc || "" }));
  const majorCats = mainlines.map(({ groupTitle, groupSubtitle, ...rest }) => rest);
  const archSvg = brand.archSvgPath && fs.existsSync(path.join(ROOT, brand.archSvgPath)) ? fs.readFileSync(path.join(ROOT, brand.archSvgPath), "utf8").trim() : buildGenericArchSvg(brand, mainlines, sites, checks);

  const minC = minCss(fs.readFileSync(path.join(ROOT, "ui", "styles.css"), "utf8"));
  const minA = minJs(fs.readFileSync(path.join(ROOT, "ui", "app.js"), "utf8"));
  const minB = minJs(fs.readFileSync(path.join(ROOT, "ui", "t.js"), "utf8").replaceAll("__INGEST_ORIGIN__", cfg.ingestOrigin));
  const worldMap = fs.readFileSync(path.join(ROOT, "data", "world_map.json"), "utf8").trim();
  new Function(minA); new Function(minB);

  const genCode = [
    `const CFG = ${JSON.stringify(cfg)};`, `const ALL_SITES = ${JSON.stringify(sites)};`,
    `const SITE_BY_ID = Object.fromEntries(ALL_SITES.map((s) => [s.id, s]));`, `const CHECKS = ${JSON.stringify(checks)};`,
    `const CHECK_GROUPS = ${JSON.stringify(checkGroups)};`, `const CHECK_GROUP_BY_ID = Object.fromEntries(CHECK_GROUPS.map((g) => [g.id, g]));`,
    `const MAJOR_CATS = ${JSON.stringify(majorCats)};`, `const AGG_ENDPOINTS_COUNT = ${aggEndpoints};`, `const SURFACE_COUNTS = ${JSON.stringify(surfCounts)};`,
    `const ARCH_SVG = ${JSON.stringify(archSvg)};`, `const STYLES_CSS = ${JSON.stringify(minC)};`, `const APP_JS = ${JSON.stringify(minA)};`,
    `const BEACON_JS = ${JSON.stringify(minB)};`, `const WORLD_MAP_JSON = ${JSON.stringify(worldMap)};`,
  ].join("\n") + "\n";
  fs.writeFileSync(path.join(ROOT, "src", "generated.js"), genCode.replace(/^const /gm, "export const "), "utf8");

  const order = ["cache.js", "auth.js", "probes.js", "edge.js", "telemetry.js", "analytics.js", "ai.js", "shell.js", "index.js"];
  const chunks = [`// Auto-generated zanalytics v${VERSION} single-file Worker bundle — DO NOT EDIT DIRECTLY\n`, genCode];
  for (const file of order) {
    let code = fs.readFileSync(path.join(ROOT, "src", file), "utf8").replace(/^import\s+[\s\S]*?from\s+["']\.\/[^"']+["'];?\r?\n/gm, "");
    if (file !== "index.js") code = code.replace(/^export\s+(?=(?:async\s+)?(?:function|class|const|let|var)\s)/gm, "");
    chunks.push(`\n/* ── ${file} ── */\n` + code.trim() + "\n");
  }
  const bundled = chunks.join("");
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, bundled, "utf8");
  console.log(`Built ${path.relative(ROOT, outPath)} v${VERSION} (${Buffer.byteLength(bundled).toLocaleString()} B | CSS ${Buffer.byteLength(minC).toLocaleString()} B | App ${Buffer.byteLength(minA).toLocaleString()} B | Beacon ${Buffer.byteLength(minB).toLocaleString()} B | Map ${Buffer.byteLength(worldMap).toLocaleString()} B | ${sites.length} sites, ${checks.length} checks)`);
}
main();
