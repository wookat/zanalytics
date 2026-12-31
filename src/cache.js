// zanalytics v8.0 — 3-Tier Edge Caching (L1 Isolate SWR + L2 Cache API + ETag) & Sliding Rate Limiter

export const ENC = new TextEncoder();

export class SWRStore {
  constructor(maxEntries = 256) {
    this.max = maxEntries;
    this.map = new Map();
    this.inflight = new Map();
  }
  get(key) {
    const e = this.map.get(key);
    if (!e) return null;
    if (Date.now() > e.staleAt) { this.map.delete(key); return null; }
    return e;
  }
  set(key, value, freshMs = 15000, staleMs = 120000) {
    if (this.map.size >= this.max) this.map.delete(this.map.keys().next().value);
    const now = Date.now();
    this.map.set(key, { value, freshAt: now + freshMs, staleAt: now + staleMs });
    return value;
  }
  invalidate(prefix = "") {
    if (!prefix) { this.map.clear(); return; }
    for (const k of this.map.keys()) if (k.startsWith(prefix)) this.map.delete(k);
  }
  async wrap(key, freshMs, staleMs, loader, ctx = null) {
    const now = Date.now();
    const hit = this.get(key);
    if (hit && now <= hit.freshAt) return { value: hit.value, tier: "L1" };
    if (hit) {
      if (!this.inflight.has(key)) {
        const bg = Promise.resolve().then(loader)
          .then((v) => { if (v !== null && v !== undefined) this.set(key, v, freshMs, staleMs); return v; })
          .catch(() => null)
          .finally(() => this.inflight.delete(key));
        this.inflight.set(key, bg);
        if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(bg);
      }
      return { value: hit.value, tier: "L1-stale" };
    }
    if (this.inflight.has(key)) return { value: await this.inflight.get(key), tier: "L1-coalesced" };
    const p = Promise.resolve().then(loader)
      .then((v) => { if (v !== null && v !== undefined) this.set(key, v, freshMs, staleMs); return v; })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return { value: await p, tier: "MISS" };
  }
}

export class RateLimiter {
  constructor(windowMs, max, cap = 512) {
    this.windowMs = windowMs;
    this.max = max;
    this.cap = cap;
    this.buckets = new Map();
  }
  check(clientKey, nowMs = Date.now()) {
    const key = String(clientKey || "anon");
    if (this.buckets.size > this.cap) {
      for (const [k, b] of this.buckets) if (nowMs >= b.resetAt) this.buckets.delete(k);
    }
    let b = this.buckets.get(key);
    if (!b || nowMs >= b.resetAt) {
      b = { count: 0, resetAt: nowMs + this.windowMs };
      this.buckets.set(key, b);
    }
    if (b.count >= this.max) {
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((b.resetAt - nowMs) / 1000)) };
    }
    b.count += 1;
    return { allowed: true, remaining: this.max - b.count };
  }
}

export function weakEtag(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return `W/"${(h >>> 0).toString(36)}-${str.length.toString(36)}"`;
}

export function staticAssetResponse(request, body, contentType, cacheControl, extra = {}) {
  const etag = weakEtag(body);
  const headers = {
    "content-type": contentType,
    "cache-control": cacheControl,
    etag,
    "x-robots-tag": "noindex, nofollow",
    ...extra,
  };
  if (request.headers.get("if-none-match") === etag) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(body, { status: 200, headers });
}

export async function edgeCacheRead(cacheKeyUrl) {
  try {
    if (typeof caches === "undefined" || !caches.default) return null;
    const hit = await caches.default.match(new Request(cacheKeyUrl));
    return hit ? await hit.json() : null;
  } catch { return null; }
}

export function edgeCacheWrite(cacheKeyUrl, data, ttlSec = 20, ctx = null) {
  try {
    if (typeof caches === "undefined" || !caches.default) return;
    const p = caches.default.put(
      new Request(cacheKeyUrl),
      new Response(JSON.stringify(data), { headers: { "content-type": "application/json", "cache-control": `public, max-age=${ttlSec}` } })
    ).catch(() => {});
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(p);
  } catch {}
}

export function timingHeader(t0, tier = "") {
  const dur = Math.max(0.01, performance.now() - t0).toFixed(2);
  return tier ? `app;dur=${dur}, cache;desc="${tier}"` : `app;dur=${dur}`;
}
