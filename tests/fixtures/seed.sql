-- Minimal GreptimeDB fixtures for Grafana plugin e2e smoke tests.
-- Apply via: bash scripts/seed-e2e.sh

CREATE TABLE IF NOT EXISTS e2e_metrics (
  ts TIMESTAMP TIME INDEX,
  host STRING,
  cpu DOUBLE,
  PRIMARY KEY (host)
);

DELETE FROM e2e_metrics;

INSERT INTO e2e_metrics VALUES
  (now() - INTERVAL '5 minutes', 'host-a', 0.21),
  (now() - INTERVAL '3 minutes', 'host-a', 0.31),
  (now() - INTERVAL '1 minute', 'host-a', 0.42),
  (now() - INTERVAL '4 minutes', 'host-b', 0.55),
  (now() - INTERVAL '2 minutes', 'host-b', 0.61),
  (now(), 'host-b', 0.70);

CREATE TABLE IF NOT EXISTS e2e_logs (
  "timestamp" TIMESTAMP TIME INDEX,
  body STRING,
  severity_text STRING,
  trace_id STRING,
  scope_name STRING
);

DELETE FROM e2e_logs;

INSERT INTO e2e_logs VALUES
  (now() - INTERVAL '3 minutes', 'e2e warn line', 'warn', 'trace-e2e-1', 'e2e.scope'),
  (now() - INTERVAL '1 minute', 'e2e info line', 'info', 'trace-e2e-1', 'e2e.scope'),
  (now(), 'e2e hello logs', 'info', 'trace-e2e-2', 'e2e.scope');

CREATE TABLE IF NOT EXISTS e2e_traces (
  "timestamp" TIMESTAMP TIME INDEX,
  trace_id STRING,
  span_id STRING,
  parent_span_id STRING,
  service_name STRING,
  span_name STRING,
  duration_nano BIGINT,
  PRIMARY KEY (trace_id, span_id)
);

DELETE FROM e2e_traces;

INSERT INTO e2e_traces VALUES
  (now() - INTERVAL '2 minutes', 'trace-e2e-1', 'span-root', '', 'e2e-service', 'root', 5000000),
  (now() - INTERVAL '1 minute', 'trace-e2e-1', 'span-child', 'span-root', 'e2e-service', 'child', 2000000),
  (now(), 'trace-e2e-2', 'span-solo', '', 'e2e-service', 'solo', 1000000);
