// zanalytics v8.0 — SSO RBAC + Standalone ADMIN_TOKEN Auth + Cached-Key HMAC Cookies
import { CFG } from "./generated.js";
import { ENC, RateLimiter } from "./cache.js";

export const EMERGENCY_COOKIE_NAME = "zl_sentinel_emg";
export const EMERGENCY_COOKIE_TTL_SEC = 12 * 3600;
const emgLimiter = new RateLimiter(60_000, 10, 256);
const hmacKeyCache = new Map();

export const escHtml = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export function readCookie(hdr, name) {
  if (!hdr) return "";
  const pref = name + "=";
  for (const part of String(hdr).split(";")) {
    const t = part.trim();
    if (t.startsWith(pref)) return t.slice(pref.length);
  }
  return "";
}

export async function sha256Bytes(text) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", ENC.encode(String(text))));
}

export async function constantTimeEqual(a, b) {
  const sa = String(a ?? ""), sb = String(b ?? "");
  if (!sa || !sb) return false;
  const [ha, hb] = await Promise.all([sha256Bytes(sa), sha256Bytes(sb)]);
  let diff = ha.length ^ hb.length;
  for (let i = 0; i < ha.length; i++) diff |= ha[i] ^ hb[i];
  return diff === 0 && sa.length === sb.length;
}

async function getHmacKey(secret) {
  let k = hmacKeyCache.get(secret);
  if (!k) {
    if (hmacKeyCache.size > 16) hmacKeyCache.clear();
    k = await crypto.subtle.importKey("raw", ENC.encode(String(secret)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    hmacKeyCache.set(secret, k);
  }
  return k;
}

async function hmacEmergencySig(expSec, secret) {
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await getHmacKey(secret), ENC.encode(`sentinel-emg:${expSec}`)));
  let bin = "";
  for (let i = 0; i < sig.length; i++) bin += String.fromCharCode(sig[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export async function mintEmergencyCookieValue(secret, nowSec = Math.floor(Date.now() / 1000)) {
  const expSec = nowSec + EMERGENCY_COOKIE_TTL_SEC;
  return `${expSec}.${await hmacEmergencySig(expSec, secret)}`;
}

export async function verifyEmergencyCookie(cookieHeader, secret, nowSec = Math.floor(Date.now() / 1000)) {
  if (!secret || String(secret).length < 16) return false;
  const raw = readCookie(cookieHeader, EMERGENCY_COOKIE_NAME);
  if (!raw || !raw.includes(".")) return false;
  const [expStr, sig] = raw.split(".", 2);
  const expSec = Number(expStr);
  if (!Number.isFinite(expSec) || expSec <= nowSec || expSec > nowSec + EMERGENCY_COOKIE_TTL_SEC + 60) return false;
  return constantTimeEqual(sig, await hmacEmergencySig(expSec, secret));
}

export const getZaccountBaseUrl = (env) => String(env?.ZACCOUNT_URL ?? CFG.defaultZaccountUrl).trim().replace(/\/+$/, "");
export const getAdminSecret = (env) => String(env?.ADMIN_TOKEN || env?.EMERGENCY_TOKEN || "").trim();
export const isStandaloneTokenMode = (env) => {
  const hasBinding = Boolean(env?.ZACCOUNT && typeof env.ZACCOUNT.fetch === "function");
  if (String(env?.AUTH_MODE || CFG.defaultAuthMode) === "token" && !hasBinding) return true;
  return !hasBinding && !getZaccountBaseUrl(env);
};

export function buildZaccountLoginUrl(env, returnTo, auto = true) {
  const base = getZaccountBaseUrl(env);
  if (!base) return "/login";
  const safe = returnTo || `${CFG.canonicalOrigin}/`;
  const app = safe.startsWith(CFG.canonicalOrigin) ? "analytics" : "zalize";
  return `${base}/?redirect=${encodeURIComponent(safe)}&app=${app}${auto ? "&auto=1" : ""}`;
}

function extractToken(request) {
  const direct = request.headers.get("x-analytics-token") || request.headers.get("x-sentinel-emergency-token");
  if (direct?.trim()) return direct.trim();
  const auth = request.headers.get("authorization") || "";
  return auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
}

export async function authenticateRequest(request, env, fetchImpl = fetch) {
  if (String(env?.REQUIRE_ACCESS || "") !== "1") {
    return { ok: true, mode: "open", email: "", name: "", role: "super_admin", permissions: ["zstatus:read", "zstatus:ops"], canOps: true };
  }
  const tokenMode = isStandaloneTokenMode(env);
  const emgSecret = getAdminSecret(env);
  if (emgSecret.length >= 16) {
    const hdrTok = extractToken(request);
    if ((hdrTok && await constantTimeEqual(hdrTok, emgSecret)) || await verifyEmergencyCookie(request.headers.get("cookie"), emgSecret)) {
      return {
        ok: true, mode: tokenMode ? "token" : "emergency",
        email: tokenMode ? "" : `emergency@${CFG.ingestHost}`,
        name: tokenMode ? "Admin" : "Emergency Break-Glass",
        role: "super_admin", permissions: ["zstatus:read", "zstatus:ops"], canOps: true,
      };
    }
  }
  if (tokenMode) return { ok: false, reason: "unauthenticated", status: 401, tokenMode: true };

  const hasBinding = Boolean(env?.ZACCOUNT && typeof env.ZACCOUNT.fetch === "function");
  const zaccountUrl = getZaccountBaseUrl(env);
  if (!hasBinding && !env?.ZACCOUNT_URL) return { ok: false, reason: "auth_unavailable", status: 503, detail: "zaccount_not_configured" };

  const cookie = request.headers.get("cookie") || "";
  const authHeader = request.headers.get("authorization") || "";
  if (!cookie && !authHeader) return { ok: false, reason: "unauthenticated", status: 401 };

  const fwd = new Headers({ accept: "application/json", "x-zalize-origin": CFG.ingestOrigin, "x-zalize-app": "zalize" });
  if (cookie) fwd.set("cookie", cookie);
  if (authHeader) fwd.set("authorization", authHeader);
  const ua = request.headers.get("user-agent");
  if (ua) fwd.set("user-agent", ua);

  let res;
  try {
    const init = { method: "GET", headers: fwd, signal: AbortSignal.timeout(5000) };
    res = hasBinding ? await env.ZACCOUNT.fetch(`${zaccountUrl}/api/me`, init) : await fetchImpl(`${zaccountUrl}/api/me`, init);
  } catch (err) {
    return { ok: false, reason: "auth_unavailable", status: 503, detail: String(err).slice(0, 120) };
  }
  if (!res?.ok) return { ok: false, reason: "auth_unavailable", status: 503, detail: `zaccount_http_${res ? res.status : 0}` };

  let me;
  try { me = await res.json(); } catch { return { ok: false, reason: "auth_unavailable", status: 503, detail: "zaccount_bad_json" }; }
  if (!me || me.authenticated !== true || !me.user?.email) return { ok: false, reason: "unauthenticated", status: 401 };

  const role = String(me.role || "user"), email = String(me.user.email), name = String(me.user.name || "");
  if (me.banned === true || me.user.emailVerified !== true) {
    return { ok: false, reason: "forbidden", status: 403, email, name, role, detail: me.banned ? "banned" : "email_unverified" };
  }
  const permissions = Array.isArray(me.permissions) ? me.permissions.map(String) : [];
  const isAdmin = me.isAdmin === true || role === "super_admin" || role === "admin";
  const canOps = isAdmin || permissions.includes("zstatus:ops");
  if (!canOps && !permissions.includes("zstatus:read")) {
    return { ok: false, reason: "forbidden", status: 403, email, name, role, detail: "missing_zstatus_permission" };
  }
  return { ok: true, mode: "zaccount", email, name, role, permissions, canOps };
}

export async function isAccessAuthorized(request, env, fetchImpl = fetch) {
  const auth = await authenticateRequest(request, env, fetchImpl);
  return auth.ok && auth.canOps;
}

export function renderAuthGateHtml({ statusCode, title, subtitle, detail, loginUrl, switchUrl, showEmergencyForm, emergencyError, emergencyAction = "/emergency", isToken = false }) {
  const emgBlock = showEmergencyForm ? `<form class="emg-form" method="POST" action="${escHtml(emergencyAction)}"><label class="emg-label" for="emg-token">${isToken ? "管理员访问令牌（ADMIN_TOKEN）" : "应急逃生口令（Break-Glass）"}</label><div class="emg-row"><input id="emg-token" name="token" type="password" required autocomplete="off" placeholder="${isToken ? "输入 ADMIN_TOKEN" : "输入 EMERGENCY_TOKEN"}"><button type="submit" class="btn btn-primary">${isToken ? "登录控制台" : "应急进入"}</button></div>${emergencyError ? `<p class="emg-err">${escHtml(emergencyError)}</p>` : ""}</form>` : "";
  return `<!doctype html><html lang="zh-CN" data-theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${escHtml(title)} — ${escHtml(CFG.brandName)}</title><style>:root{color-scheme:dark;--bg:#070708;--sf:#101012;--bd:#27272c;--tx:#f6f6f3;--mu:#969690;--er:#ff5c35}@media(prefers-color-scheme:light){:root{color-scheme:light;--bg:#fff;--sf:#f5f5f3;--bd:#e3e3de;--tx:#0b0b0a;--mu:#6b6b65;--er:#e84118}}*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:var(--bg);color:var(--tx);font:14px/1.6 system-ui,-apple-system,sans-serif}.card{width:100%;max-width:460px;background:var(--sf);border:1px solid var(--bd);border-radius:4px;padding:28px}.eyebrow{font:11.5px ui-monospace,monospace;color:var(--mu);letter-spacing:.04em;text-transform:uppercase;margin-bottom:10px}h1{margin:0 0 8px;font-size:20px;font-weight:560}p{margin:0 0 16px;color:var(--mu)}.detail{font:12px ui-monospace,monospace;padding:10px 12px;border:1px solid var(--bd);background:var(--bg);margin-bottom:18px;word-break:break-all}.actions{display:flex;flex-wrap:wrap;gap:8px}.btn{display:inline-flex;align-items:center;height:36px;padding:0 15px;border-radius:3px;border:1px solid var(--bd);background:transparent;color:var(--tx);text-decoration:none;font:500 13px inherit;cursor:pointer}.btn-primary{background:var(--tx);border-color:var(--tx);color:var(--bg)}.emg-form{margin-top:22px;padding-top:18px;border-top:1px solid var(--bd)}.emg-label{display:block;font-size:12px;color:var(--mu);margin-bottom:8px}.emg-row{display:flex;gap:8px}.emg-row input{flex:1;min-width:0;height:36px;padding:0 12px;border-radius:3px;border:1px solid var(--bd);background:var(--bg);color:var(--tx);font:inherit}.emg-err{margin:8px 0 0;font-size:12px;color:var(--er)}</style></head><body><main class="card"><div class="eyebrow">${escHtml(CFG.brandName.toUpperCase())} · HTTP ${statusCode}</div><h1>${escHtml(title)}</h1><p>${escHtml(subtitle)}</p>${detail ? `<div class="detail">${escHtml(detail)}</div>` : ""}<div class="actions">${switchUrl ? `<a class="btn btn-primary" href="${escHtml(switchUrl)}">前往账号中心切换账号</a>` : ""}${loginUrl ? `<a class="btn btn-primary" href="${escHtml(loginUrl)}">使用 SSO 账号登录</a>` : ""}<a class="btn" href="${escHtml(CFG.homeUrl)}">返回 ${escHtml(CFG.ingestHost)}</a></div>${emgBlock}</main></body></html>`;
}

export async function handleTokenAuthRoute(request, env, normP, url, isAnalyticsHost, baseHeaders) {
  const tokenMode = isStandaloneTokenMode(env);
  const emgAction = tokenMode ? "/login" : (isAnalyticsHost ? "/emergency" : "/status/emergency");
  const homeDest = isAnalyticsHost ? "/" : `${CFG.canonicalOrigin}/`;
  const emgSecret = getAdminSecret(env);
  const cookieAttrs = `Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${EMERGENCY_COOKIE_TTL_SEC}`;

  if (normP === "/logout" || normP === "/emergency/logout") {
    const h = new Headers({ ...baseHeaders, location: tokenMode ? "/login" : homeDest });
    h.append("set-cookie", `${EMERGENCY_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
    h.append("set-cookie", `${EMERGENCY_COOKIE_NAME}=; Path=/status; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
    return new Response(null, { status: 302, headers: h });
  }

  const gate = (status, title, sub, err = "", isTok = tokenMode) => new Response(
    renderAuthGateHtml({
      statusCode: status, title, subtitle: sub, isToken: isTok,
      loginUrl: isTok ? "" : buildZaccountLoginUrl(env, `${CFG.canonicalOrigin}/`, true),
      showEmergencyForm: emgSecret.length >= 16, emergencyError: err, emergencyAction: emgAction,
    }),
    { status, headers: { ...baseHeaders, "content-type": "text/html; charset=utf-8" } }
  );

  const queryEmg = url.searchParams.get("emergency_token");
  if (queryEmg && (normP === "/" || normP === "/emergency" || normP === "/login")) {
    const rl = emgLimiter.check(request.headers.get("cf-connecting-ip"));
    if (!rl.allowed) return new Response("Too many attempts", { status: 429, headers: { ...baseHeaders, "retry-after": String(rl.retryAfterSec) } });
    if (emgSecret.length >= 16 && await constantTimeEqual(queryEmg.trim(), emgSecret)) {
      return new Response(null, { status: 302, headers: { ...baseHeaders, location: homeDest, "set-cookie": `${EMERGENCY_COOKIE_NAME}=${await mintEmergencyCookieValue(emgSecret)}; ${cookieAttrs}` } });
    }
    return gate(403, tokenMode ? "访问令牌无效" : "应急口令无效", tokenMode ? "请确认 ADMIN_TOKEN 是否正确。" : "请确认 EMERGENCY_TOKEN 是否正确，或返回使用 SSO 账号登录。", "口令不匹配或未配置密钥。");
  }

  if (normP === "/emergency" || normP === "/login") {
    const isLogin = normP === "/login" || tokenMode;
    if (request.method === "POST") {
      const rl = emgLimiter.check(request.headers.get("cf-connecting-ip"));
      if (!rl.allowed) return Response.json({ ok: false, error: "rate_limited", retryAfterSec: rl.retryAfterSec }, { status: 429, headers: { ...baseHeaders, "retry-after": String(rl.retryAfterSec) } });
      let submitted = "";
      const ct = (request.headers.get("content-type") || "").toLowerCase();
      try { submitted = ct.includes("application/json") ? String((await request.json())?.token || "").trim() : String((await request.formData()).get("token") || "").trim(); } catch {}
      if (emgSecret.length >= 16 && submitted && await constantTimeEqual(submitted, emgSecret)) {
        const ck = `${EMERGENCY_COOKIE_NAME}=${await mintEmergencyCookieValue(emgSecret)}; ${cookieAttrs}`;
        return ct.includes("application/json")
          ? Response.json({ ok: true, redirect: homeDest }, { headers: { ...baseHeaders, "set-cookie": ck } })
          : new Response(null, { status: 302, headers: { ...baseHeaders, location: homeDest, "set-cookie": ck } });
      }
      if (ct.includes("application/json")) return Response.json({ ok: false, error: "invalid_emergency_token" }, { status: 403, headers: baseHeaders });
      return gate(403, isLogin ? "访问令牌无效" : "应急口令无效", isLogin ? "请检查 ADMIN_TOKEN / EMERGENCY_TOKEN 后重试。" : "请确认 EMERGENCY_TOKEN 是否正确。", "口令校验失败。", isLogin);
    }
    return gate(200, isLogin ? `${CFG.brandName} · 控制台登录` : `${CFG.brandName} · 应急逃生入口`,
      isLogin ? "使用部署时配置的 ADMIN_TOKEN（或 EMERGENCY_TOKEN）登录控制台。" : "仅当账号中心不可达时使用此通道。",
      emgSecret.length < 16 ? "当前环境尚未配置 ADMIN_TOKEN / EMERGENCY_TOKEN（长度需 >= 16 位）。" : "", isLogin);
  }
  return null;
}
