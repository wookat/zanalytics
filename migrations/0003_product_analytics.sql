-- Zalize Analytics (zanalytics) v9.0 — Product, Behavioral, Cohort & AI Analytics Schema
-- Additive over 0001_telemetry.sql & 0002_rollups.sql; safe on empty or existing D1 databases.

ALTER TABLE telemetry_events ADD COLUMN person_id TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_te_person_ts
  ON telemetry_events (person_id, ts);

CREATE INDEX IF NOT EXISTS idx_te_proj_evt_person_ts
  ON telemetry_events (project_id, event, person_id, ts);

CREATE INDEX IF NOT EXISTS idx_te_proj_ts_person_cover
  ON telemetry_events (project_id, ts, person_id, session_id);

CREATE INDEX IF NOT EXISTS idx_te_ts_person_cover
  ON telemetry_events (ts, person_id, session_id);

-- Canonical Person Profiles (retained 365 days since last_seen_ts)
CREATE TABLE IF NOT EXISTS telemetry_persons (
  person_id TEXT PRIMARY KEY,
  external_user_id TEXT NOT NULL DEFAULT '',
  is_identified INTEGER NOT NULL DEFAULT 0,
  first_seen_ts INTEGER NOT NULL,
  last_seen_ts INTEGER NOT NULL,
  first_project TEXT NOT NULL DEFAULT '',
  last_project TEXT NOT NULL DEFAULT '',
  first_referrer TEXT NOT NULL DEFAULT '',
  first_utm_source TEXT NOT NULL DEFAULT '',
  first_utm_medium TEXT NOT NULL DEFAULT '',
  first_utm_campaign TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT '',
  device TEXT NOT NULL DEFAULT 'desktop',
  platform TEXT NOT NULL DEFAULT 'web',
  projects_json TEXT NOT NULL DEFAULT '[]',
  traits_json TEXT NOT NULL DEFAULT '{}',
  total_events INTEGER NOT NULL DEFAULT 0,
  total_pageviews INTEGER NOT NULL DEFAULT 0,
  total_sessions INTEGER NOT NULL DEFAULT 0,
  active_days INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_tp_last_seen ON telemetry_persons (last_seen_ts DESC);
CREATE INDEX IF NOT EXISTS idx_tp_ext_uid ON telemetry_persons (external_user_id) WHERE external_user_id != '';
CREATE INDEX IF NOT EXISTS idx_tp_identified ON telemetry_persons (is_identified, last_seen_ts DESC);

-- Anonymous -> Identified Alias Map (first-claim wins via INSERT OR IGNORE)
CREATE TABLE IF NOT EXISTS telemetry_aliases (
  alias_id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL,
  linked_ts INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ta_person ON telemetry_aliases (person_id);

-- 365-Day Pre-Aggregated User-Daily Table (fast D1/D7/D30 Retention, Lifecycle, DAU/WAU/MAU & Project Cohorts)
CREATE TABLE IF NOT EXISTS telemetry_user_daily (
  project_id TEXT NOT NULL,
  day TEXT NOT NULL,          -- YYYY-MM-DD (UTC)
  person_id TEXT NOT NULL,
  pageviews INTEGER NOT NULL DEFAULT 0,
  custom_events INTEGER NOT NULL DEFAULT 0,
  sessions INTEGER NOT NULL DEFAULT 0,
  duration_ms_sum INTEGER NOT NULL DEFAULT 0,
  first_ts INTEGER NOT NULL,
  last_ts INTEGER NOT NULL,
  PRIMARY KEY (project_id, day, person_id)
);

CREATE INDEX IF NOT EXISTS idx_tud_day_proj ON telemetry_user_daily (day, project_id, person_id);
CREATE INDEX IF NOT EXISTS idx_tud_person_day ON telemetry_user_daily (person_id, day, project_id);

-- Saved Dynamic Audience Cohorts (declarative JSON AST rules)
CREATE TABLE IF NOT EXISTS telemetry_cohorts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  project_id TEXT NOT NULL DEFAULT '*',
  rules_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Saved Multi-Step Conversion Funnels
CREATE TABLE IF NOT EXISTS telemetry_funnels (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  project_id TEXT NOT NULL,
  steps_json TEXT NOT NULL,
  window_sec INTEGER NOT NULL DEFAULT 604800,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Persisted AI Analyst Reports & Weekly Briefings
CREATE TABLE IF NOT EXISTS telemetry_insights (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,          -- 'weekly_briefing' | 'anomaly' | 'adhoc_qa'
  project_id TEXT NOT NULL DEFAULT '*',
  title TEXT NOT NULL,
  summary_md TEXT NOT NULL,
  evidence_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ti_created ON telemetry_insights (created_at DESC);

-- Idempotent historical backfill from pre-v9 telemetry_events
UPDATE telemetry_events
SET person_id = 'h:' || visitor_hash
WHERE person_id = '';

INSERT OR IGNORE INTO telemetry_user_daily
  (project_id, day, person_id, pageviews, custom_events, sessions, duration_ms_sum, first_ts, last_ts)
SELECT
  project_id,
  strftime('%Y-%m-%d', ts, 'unixepoch') AS day,
  person_id,
  SUM(CASE WHEN event = 'pageview' THEN 1 ELSE 0 END),
  SUM(CASE WHEN event NOT IN ('pageview', 'leave', '$identify') THEN 1 ELSE 0 END),
  COUNT(DISTINCT session_id),
  SUM(CASE WHEN event = 'leave' AND duration_ms > 0 THEN duration_ms ELSE 0 END),
  MIN(ts),
  MAX(ts)
FROM telemetry_events
WHERE person_id != ''
GROUP BY project_id, strftime('%Y-%m-%d', ts, 'unixepoch'), person_id;

INSERT OR IGNORE INTO telemetry_persons
  (person_id, external_user_id, is_identified, first_seen_ts, last_seen_ts, first_project, last_project,
   first_referrer, first_utm_source, first_utm_medium, first_utm_campaign, country, device, platform,
   projects_json, traits_json, total_events, total_pageviews, total_sessions, active_days)
SELECT
  person_id,
  '',
  0,
  MIN(ts),
  MAX(ts),
  MIN(project_id),
  MAX(project_id),
  COALESCE(MAX(CASE WHEN referrer_host != '' THEN referrer_host END), ''),
  COALESCE(MAX(CASE WHEN utm_source != '' THEN utm_source END), ''),
  COALESCE(MAX(CASE WHEN utm_medium != '' THEN utm_medium END), ''),
  COALESCE(MAX(CASE WHEN utm_campaign != '' THEN utm_campaign END), ''),
  COALESCE(MAX(CASE WHEN country != '' THEN country END), ''),
  COALESCE(MAX(device), 'desktop'),
  COALESCE(MAX(platform), 'web'),
  '["' || MIN(project_id) || '"]',
  '{}',
  COUNT(*),
  SUM(CASE WHEN event = 'pageview' THEN 1 ELSE 0 END),
  COUNT(DISTINCT session_id),
  COUNT(DISTINCT strftime('%Y-%m-%d', ts, 'unixepoch'))
FROM telemetry_events
WHERE person_id != ''
GROUP BY person_id;
