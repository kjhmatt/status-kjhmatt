CREATE TABLE IF NOT EXISTS probe_checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  checked_at INTEGER NOT NULL,
  endpoint_id TEXT NOT NULL,
  status TEXT NOT NULL,
  http_code INTEGER NOT NULL,
  latency_ms INTEGER NOT NULL,
  detail TEXT NOT NULL,
  model TEXT
);

CREATE INDEX IF NOT EXISTS idx_probe_checks_time
  ON probe_checks (checked_at);

CREATE INDEX IF NOT EXISTS idx_probe_checks_endpoint_time
  ON probe_checks (endpoint_id, checked_at);
