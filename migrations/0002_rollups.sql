-- Zalize Analytics (zanalytics) v8.0 — Pre-Aggregated Rollups & Covering Indexes
-- Turns O(N raw rows * 10 queries) into O(24..30 rollup rows) + index-only distinct scans.

CREATE TABLE IF NOT EXISTS telemetry_rollup_hourly (
  project_id TEXT NOT NULL,
  bucket_hour INTEGER NOT NULL, -- Math.floor(ts / 3600) * 3600
  pageviews INTEGER NOT NULL DEFAULT 0,
  custom_events INTEGER NOT NULL DEFAULT 0,
  leave_count INTEGER NOT NULL DEFAULT 0,
  duration_ms_sum INTEGER NOT NULL DEFAULT 0,
  last_ts INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (project_id, bucket_hour)
);

CREATE INDEX IF NOT EXISTS idx_trh_bucket ON telemetry_rollup_hourly (bucket_hour, project_id);

CREATE TABLE IF NOT EXISTS telemetry_rollup_dims (
  project_id TEXT NOT NULL,
  day TEXT NOT NULL,        -- YYYY-MM-DD (UTC)
  dim_type TEXT NOT NULL,   -- 'path' | 'ref' | 'utm' | 'event' | 'platform' | 'country'
  dim_key TEXT NOT NULL,
  hits INTEGER NOT NULL DEFAULT 0,
  duration_ms_sum INTEGER NOT NULL DEFAULT 0,
  leave_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (project_id, day, dim_type, dim_key)
);

CREATE INDEX IF NOT EXISTS idx_trd_day_type ON telemetry_rollup_dims (day, dim_type, project_id);

-- Covering indexes for ultra-fast index-only COUNT(DISTINCT visitor_hash / session_id)
CREATE INDEX IF NOT EXISTS idx_te_proj_ts_cover
  ON telemetry_events (project_id, ts, event, visitor_hash, session_id);

CREATE INDEX IF NOT EXISTS idx_te_ts_proj_cover
  ON telemetry_events (ts, project_id, event, visitor_hash, session_id);

CREATE INDEX IF NOT EXISTS idx_te_ts_vh_sid
  ON telemetry_events (ts, visitor_hash, session_id);

-- One-time idempotent backfill for any existing raw events already in D1
INSERT OR REPLACE INTO telemetry_rollup_hourly
  (project_id, bucket_hour, pageviews, custom_events, leave_count, duration_ms_sum, last_ts)
SELECT
  project_id,
  (ts / 3600) * 3600 AS bucket_hour,
  SUM(CASE WHEN event = 'pageview' THEN 1 ELSE 0 END),
  SUM(CASE WHEN event NOT IN ('pageview', 'leave') THEN 1 ELSE 0 END),
  SUM(CASE WHEN event = 'leave' AND duration_ms > 0 THEN 1 ELSE 0 END),
  SUM(CASE WHEN event = 'leave' AND duration_ms > 0 THEN duration_ms ELSE 0 END),
  MAX(ts)
FROM telemetry_events
GROUP BY project_id, (ts / 3600) * 3600;

INSERT OR REPLACE INTO telemetry_rollup_dims (project_id, day, dim_type, dim_key, hits, duration_ms_sum, leave_count)
SELECT project_id, strftime('%Y-%m-%d', ts, 'unixepoch'), 'path', path,
  SUM(CASE WHEN event = 'pageview' THEN 1 ELSE 0 END),
  SUM(CASE WHEN event = 'leave' AND duration_ms > 0 THEN duration_ms ELSE 0 END),
  SUM(CASE WHEN event = 'leave' AND duration_ms > 0 THEN 1 ELSE 0 END)
FROM telemetry_events WHERE event IN ('pageview', 'leave') GROUP BY 1, 2, 4;

INSERT OR REPLACE INTO telemetry_rollup_dims (project_id, day, dim_type, dim_key, hits, duration_ms_sum, leave_count)
SELECT project_id, strftime('%Y-%m-%d', ts, 'unixepoch'), 'ref', referrer_host, COUNT(*), 0, 0
FROM telemetry_events WHERE event = 'pageview' GROUP BY 1, 2, 4;

INSERT OR REPLACE INTO telemetry_rollup_dims (project_id, day, dim_type, dim_key, hits, duration_ms_sum, leave_count)
SELECT project_id, strftime('%Y-%m-%d', ts, 'unixepoch'), 'utm', utm_source || char(9) || utm_medium || char(9) || utm_campaign, COUNT(*), 0, 0
FROM telemetry_events WHERE event = 'pageview' AND utm_source != '' GROUP BY 1, 2, 4;

INSERT OR REPLACE INTO telemetry_rollup_dims (project_id, day, dim_type, dim_key, hits, duration_ms_sum, leave_count)
SELECT project_id, strftime('%Y-%m-%d', ts, 'unixepoch'), 'event', event, COUNT(*), 0, 0
FROM telemetry_events WHERE event NOT IN ('pageview', 'leave') GROUP BY 1, 2, 4;

INSERT OR REPLACE INTO telemetry_rollup_dims (project_id, day, dim_type, dim_key, hits, duration_ms_sum, leave_count)
SELECT project_id, strftime('%Y-%m-%d', ts, 'unixepoch'), 'platform', platform, COUNT(*), 0, 0
FROM telemetry_events GROUP BY 1, 2, 4;

INSERT OR REPLACE INTO telemetry_rollup_dims (project_id, day, dim_type, dim_key, hits, duration_ms_sum, leave_count)
SELECT project_id, strftime('%Y-%m-%d', ts, 'unixepoch'), 'country', country, COUNT(*), 0, 0
FROM telemetry_events WHERE country != '' GROUP BY 1, 2, 4;
