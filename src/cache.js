// zanalytics v10.0 — 3-Tier Edge Cache (L1 SWR + Pre-Serialized JSON/ETag + L2 Cache API) & Rate Limiter
export const ENC = new TextEncoder();
const etagMemo = new Map();

export function weakEtag(str) {
  const s = String(str ?? "");
  if (s.length >= 1024) { const hit = etagMemo.get(s); if (hit) return hit; }
  let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  const tag = `W/"${(h >>> 0).toString(36)}-${s.length.toString(36)}"`;
  if (s.length >= 1024) { if (etagMemo.size >= 64) etagMemo.clear(); etagMemo.set(s, tag); }
  return tag;
}

export class SWRStore {
  constructor(max = 512) { this.max = max; this.map = new Map(); this.inflight = new Map(); this.refreshing = new Set(); }
  get(key) { const e = this.map.get(key); if (!e) return null; if (Date.now() > e.staleAt) { this.map.delete(key); return null; } return e; }
  set(key, value, freshMs = 15000, staleMs = 120000) {
    if (this.map.size >= this.max) this.map.delete(this.map.keys().next().value);
    const now = Date.now(); this.map.set(key, { value, json: null, etag: "", freshAt: now + freshMs, staleAt: now + staleMs }); return value;
  }
  invalidate(prefix = "") { if (!prefix) return this.map.clear(); for (const k of this.map.keys()) if (k.startsWith(prefix)) this.map.delete(k); }
  markStale(prefix = "") { const past = Date.now() - 1; for (const [k, e] of this.map) if (!prefix || k.startsWith(prefix)) e.freshAt = Math.min(e.freshAt, past); }
  async wrap(key, freshMs, staleMs, loader, ctx = null) {
    const now = Date.now(), hit = this.get(key);
    if (hit && now <= hit.freshAt) return { value: hit.value, entry: hit, tier: "L1" };
    if (hit && ctx?.waitUntil) {
      if (!this.refreshing.has(key)) {
        this.refreshing.add(key);
        ctx.waitUntil(Promise.resolve().then(loader).then((v) => v != null ? this.set(key, v, freshMs, staleMs) : null).catch(() => null).finally(() => this.refreshing.delete(key)));
      }
      return { value: hit.value, entry: hit, tier: "L1-stale" };
    }
    if (this.inflight.has(key)) {
      try { return { value: await this.inflight.get(key), entry: this.map.get(key), tier: "L1-coalesced" }; } catch {}
    }
    const p = Promise.resolve().then(loader).then((v) => v != null ? this.set(key, v, freshMs, staleMs) : v).finally(() => this.inflight.delete(key));
    this.inflight.set(key, p); return { value: await p, entry: this.map.get(key), tier: "MISS" };
  }
}

export class RateLimiter {
  constructor(windowMs, max, cap = 512) { this.windowMs = windowMs; this.max = max; this.cap = cap; this.buckets = new Map(); }
  check(clientKey, nowMs = Date.now()) {
    const key = String(clientKey || "anon");
    if (this.buckets.size > this.cap) for (const [k, b] of this.buckets) if (nowMs >= b.resetAt) this.buckets.delete(k);
    let b = this.buckets.get(key); if (!b || nowMs >= b.resetAt) { b = { count: 0, resetAt: nowMs + this.windowMs }; this.buckets.set(key, b); }
    if (b.count >= this.max) return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((b.resetAt - nowMs) / 1000)) };
    return { allowed: true, remaining: this.max - (++b.count) };
  }
}

export const timingHeader = (t0, tier = "") => { const d = Math.max(0.01, performance.now() - t0).toFixed(2); return tier ? `app;dur=${d}, cache;desc="${tier}"` : `app;dur=${d}`; };
export function staticAssetResponse(request, body, contentType, cacheControl, extra = {}) {
  const etag = weakEtag(body), headers = { "content-type": contentType, "cache-control": cacheControl, etag, "x-robots-tag": "noindex, nofollow", ...extra };
  return request.headers.get("if-none-match") === etag ? new Response(null, { status: 304, headers }) : new Response(body, { status: 200, headers });
}
export function jsonResponse(request, data, { status, cache = "no-store", t0 = 0, tier = "", extra = {}, entry = null } = {}) {
  const st = status || data?.status || (data?.ok === false ? 400 : 200), body = entry ? (entry.json ??= JSON.stringify(data)) : JSON.stringify(data);
  const headers = { "content-type": "application/json; charset=utf-8", "cache-control": cache, "x-robots-tag": "noindex, nofollow", ...extra };
  if (t0) headers["server-timing"] = timingHeader(t0, tier);
  if (st === 200 && request?.method === "GET" && cache !== "no-store") {
    const etag = entry ? (entry.etag ||= weakEtag(body)) : weakEtag(body); headers.etag = etag;
    if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
  }
  return new Response(body, { status: st, headers });
}
export const edgeCacheRead = async (url) => { try { const h = typeof caches !== "undefined" && caches.default ? await caches.default.match(new Request(url)) : null; return h ? await h.json() : null; } catch { return null; } };
export const edgeCacheWrite = (url, data, ttlSec = 20, ctx = null) => { try { if (typeof caches === "undefined" || !caches.default) return; const p = caches.default.put(new Request(url), new Response(JSON.stringify(data), { headers: { "content-type": "application/json", "cache-control": `public, max-age=${ttlSec}` } })).catch(() => {}); if (ctx?.waitUntil) ctx.waitUntil(p); } catch {} };
