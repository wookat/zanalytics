-- Zalize Status / Telemetry Infrastructure (Pillar 3) — First-Party Event Store
-- Privacy-first: stores monthly salted anonymous visitor_hash (zero raw IP, zero cookie PII).
-- Raw events are pruned after 90 days by the daily Sentinel cron job.

CREATE TABLE IF NOT EXISTS telemetry_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  event TEXT NOT NULL,
  path TEXT NOT NULL DEFAULT '/',
  referrer_host TEXT NOT NULL DEFAULT '',
  utm_source TEXT NOT NULL DEFAULT '',
  utm_medium TEXT NOT NULL DEFAULT '',
  utm_campaign TEXT NOT NULL DEFAULT '',
  visitor_hash TEXT NOT NULL,
  session_id TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT 'web',
  country TEXT NOT NULL DEFAULT '',
  device TEXT NOT NULL DEFAULT 'desktop',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  props_json TEXT NOT NULL DEFAULT '',
  ts INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_te_proj_ts ON telemetry_events (project_id, ts);
CREATE INDEX IF NOT EXISTS idx_te_proj_evt_ts ON telemetry_events (project_id, event, ts);
CREATE INDEX IF NOT EXISTS idx_te_ts ON telemetry_events (ts);
