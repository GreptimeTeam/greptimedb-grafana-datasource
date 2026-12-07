# GreptimeDB DataSource for Grafana

![GitHub
Release](https://img.shields.io/github/v/release/greptimeteam/greptimedb-grafana-datasource)
![GitHub
License](https://img.shields.io/github/license/greptimeteam/greptimedb-grafana-datasource)

This is a [Grafana](https://grafana.com/grafana) data source plugin built for
[GreptimeDB](https://github.com/GreptimeTeam/greptimedb). This plugin is built
on top of the original Grafana ClickHouse data source and enhanced for
GreptimeDB's additional features.

## Installation

The recommended install path is the **unsigned** plugin zip from the [latest
release](https://github.com/GreptimeTeam/greptimedb-grafana-datasource/releases/latest/).
Allow unsigned loading for this plugin id first.

In `grafana.ini`:

```
allow_loading_unsigned_plugins = info8fcc-greptimedb-datasource
```

Or with Grafana in Docker:

```
GF_PLUGINS_ALLOW_LOADING_UNSIGNED_PLUGINS=info8fcc-greptimedb-datasource
```

### Manual install

Download `info8fcc-greptimedb-datasource-unsigned.zip` and unzip it into your
[Grafana plugins
directory](https://grafana.com/docs/grafana/latest/setup-grafana/configure-grafana/#plugins).

### Install with grafana cli

```
grafana cli --pluginUrl https://github.com/GreptimeTeam/greptimedb-grafana-datasource/releases/latest/download/info8fcc-greptimedb-datasource-unsigned.zip plugins install info8fcc
```

Restart Grafana after installing the plugin.

For a **signed** build (Private, bound to your Grafana `root_url`), please
[contact us](https://greptime.com/contactus).

### Docker Image

We also build Grafana docker image that includes GreptimeDB datasource by
default. To run the docker image:

```
docker pull greptime/grafana-greptimedb:latest
docker run -p 3000:3000 greptime/grafana-greptimedb:latest
```

You can log in Grafana by visiting http://localhost:3000. The default username and password are both set to admin.

## Example Dashboards

For a full GenAI / OTel example (sample data, Flow aggregations, and Grafana
dashboards), use
[genai-observability](https://github.com/GreptimeTeam/demo-scene/tree/main/genai-observability)
in [demo-scene](https://github.com/GreptimeTeam/demo-scene).

That stack installs this GreptimeDB Grafana plugin and uses it for SQL panels
and the trace waterfall (plus Prometheus for a few OTel histogram panels).


## Connection Settings

Click the Add data source button and select GreptimeDB as the type.

![grafana-add-greptimedb-data-source](https://raw.githubusercontent.com/GreptimeTeam/greptimedb-grafana-datasource/refs/heads/main/screenshots/connection.png)

Fill in the following URL in the GreptimeDB server URL:

```txt
http://<host>:4000
```

In the Auth section, click basic auth, and fill in the username and password for GreptimeDB in the Basic Auth Details section (not set by default, no need to fill in).
- User: `<username>`
- Password: `<password>`

Then click the Save & Test button to test the connection.

## Configuring Column Mappings

Before using the Logs or Traces query types, configure the default column names
in the data source settings so the Query Builder can automatically map them.

### Logs Config

| Field | Purpose | Suggested (OTel table) |
|-------|---------|------------------------|
| Default Table | Default log table | `genai_conversations` |
| Time Column | Timestamp column | `timestamp` |
| Message Column | Log body column | `body` |
| Level Column | Log severity/level column | `severity_text` |
| Trace ID Column | Trace ID for linking | `trace_id` |
| Context Columns | Extra columns shown on log line expand | `scope_name`, `trace_id` |

Enable **Select context columns** to automatically include them in log queries.

### Traces Config

| Field | Purpose | Suggested (OTel table) |
|-------|---------|---------|
| Default Table | Default trace table | `opentelemetry_traces` |
| Trace ID Column | Trace ID | `trace_id` |
| Span ID Column | Span ID | `span_id` |
| Parent Span ID Column | Parent Span ID | `parent_span_id` |
| Service Name Column | Service name | `service_name` |
| Operation Name Column | Span/operation name | `span_name` |
| Duration Column | Duration value | `duration_nano` |
| Duration Unit | Unit of duration column | `nanoseconds` |
| Start Time Column | Span start time | `timestamp` |
| Tags Column | Span attributes prefix | `span_attributes` |
| Service Tags Column | Resource attributes prefix | `resource_attributes` |

### OTel Preset

If your table follows OpenTelemetry conventions, enable **Use OTel** and select
a version. All column fields above are filled automatically. You can toggle OTel
on/off in both the data source config and the Query Builder panel editor.

When OTel is enabled, the OTel preset uses GreptimeDB-style lowercase underscore
column names (e.g. `trace_id` not `TraceId`), since GreptimeDB does not preserve
case.

Full OTel 1.29.0 column map:

| Hint | Column |
|------|--------|
| Time | `timestamp` |
| LogLevel | `severity_text` |
| LogMessage | `body` |
| TraceId | `trace_id` |
| TraceSpanId | `span_id` |
| TraceParentSpanId | `parent_span_id` |
| TraceServiceName | `service_name` |
| TraceOperationName | `span_name` |
| TraceDurationTime | `duration_nano` |
| TraceTags | `span_attributes` |
| TraceServiceTags | `resource_attributes` |
| TraceStatusCode | `span_status_code` |
| TraceEventsPrefix | `span_events` |

## Query Builder

### General Settings

Before selecting any query type, you first need to configure the **Database**
and **Table** to query from.

| Setting | Description |
|:--------|:------------|
| **Database** | Select the database you want to query. |
| **Table** | Select the table you want to query from. |

Every Builder panel automatically includes a **Within Dashboard Time Range**
filter. This generates `$__timeFilter("col")` in the SQL, which the plugin
expands to the dashboard's current time range.

---

### Table Query

Choose the `Table` query type when your query results **do not include a time
column**. Suitable for displaying tabular data.

| Setting | Description |
|:--------|:------------|
| **Columns** | Select the columns you want to retrieve. Multiple selections allowed. |
| **Filters** | Set conditions to filter your data. |

![Table Query](https://raw.githubusercontent.com/GreptimeTeam/greptimedb-grafana-datasource/refs/heads/main/screenshots/table.png)

---

### Metrics Query (Time Series)

Select the `Time Series` query type when your query includes a time column and
numerical values. Ideal for visualizing metrics over time.

**Three modes** control how data is aggregated:

| Mode | Builder Label | Behavior | Example |
|------|--------------|----------|---------|
| **Trend** | Aggregate | Bucket by `date_bin`, GROUP BY, aggregate | `SELECT date_bin('$__interval', ts) AS time, host, AVG(cpu) FROM t GROUP BY time, host` |
| **Aggregate** | Simple | GROUP BY, aggregate (no date_bin) | `SELECT ts AS time, host, AVG(cpu) FROM t GROUP BY ts, host` |
| **List** | List | Raw rows, no grouping or aggregation | `SELECT ts AS time, host, cpu FROM t ORDER BY time` |

| Setting | Description |
|:--------|:------------|
| **Time** | Select the time column. |
| **Columns** | Select label columns (e.g. `host`, `region`). |
| **Aggregate functions** | AVG / MAX / MIN / SUM / COUNT on value columns. |
| **Group By** | Select columns to group by. |
| **Filters** | Optional conditions: `=`, `!=`, `>`, `<`, `LIKE`, `IN`, `IS NULL`, AND/OR. |

![Time Series](screenshots/series.png)

#### Multi-Frame Splitting

When the query result contains **time + string + number** fields, the plugin
automatically splits the long table into multiple frames — one per unique label
combination. Grafana renders each frame as a separate series in the chart.

For example, `GROUP BY host` with three hosts produces three frames (host-a,
host-b, host-c), each with its own label and color.

To avoid splitting, use the `Table` query type instead.

---

### Logs Query

Choose the `Logs` query type for log data.

| Setting | Description |
|:--------|:------------|
| **Time** | Select the timestamp column. |
| **Message** | Select the column containing the log content. |
| **Log Level** | (Optional) Select the column for log severity. |
| **Context Columns** | Extra columns shown when you expand a log line (from data source config). |

![Logs](https://raw.githubusercontent.com/GreptimeTeam/greptimedb-grafana-datasource/refs/heads/main/screenshots/logs.png)

**Full-text search**: use `matches_term(body, 'keyword')` for exact
term/phrase matching.

**View logs from traces**: clicking a `trace_id` cell shows a "View logs"
option. Requires a **Default Table** configured in the Logs Config section.

**Show context**: click a log line → Show context to see surrounding log
entries and configured context columns.

---

### Traces Query

Select the `Traces` query type for distributed tracing data.

**Two modes:**

| Mode | Purpose | Panel |
|------|---------|-------|
| **Trace Search** | List recent traces | Table |
| **Trace ID** | View a single trace's span waterfall | Traces (Gantt chart + span tree) |

To view a trace waterfall, either:
- Switch mode to **Trace ID** and enter a trace ID
- Click a `trace_id` cell in the Trace Search table → "View trace"

Trace ID mode is an exact lookup: it queries only the configured **Trace Id
Column** and does not apply Trace Search filters (root span / duration), so the
waterfall always contains every span of that trace.

| Setting | Description | Default |
|:--------|:------------|---------|
| **Trace Mode** | `Trace Search` or `Trace ID` | |
| **Trace Id Column** | Trace ID field | `trace_id` |
| **Span Id Column** | Span ID field | `span_id` |
| **Parent Span ID Column** | Parent Span ID field | `parent_span_id` |
| **Service Name Column** | Service name field | `service_name` |
| **Operation Name Column** | Span/operation name field | `span_name` |
| **Start Time Column** | Span start time field | `timestamp` |
| **Duration Time Column** | Duration field | `duration_nano` |
| **Duration Unit** | Unit of duration column | `nanoseconds` |
| **Tags Column** | Span attributes (prefix like `span_attributes`) | |
| **Service Tags Column** | Resource attributes (prefix like `resource_attributes`) | |

![Traces](https://raw.githubusercontent.com/GreptimeTeam/greptimedb-grafana-datasource/refs/heads/main/screenshots/traceconfig.png)

#### Attribute Mapping

When the Trace ID query uses `SELECT *`, the plugin maps attributes into the
waterfall view from the **Query Builder column hints** (Tags / Service Tags /
Events Prefix), not by guessing from arbitrary result columns:

- **greptime_trace_v1** — hint names that are prefixes (e.g.
  `span_attributes`) also pull in flattened children
  `span_attributes.*` / `resource_attributes.*`
- **greptime_trace_v2** — the hinted JSON2 columns `span_attributes`,
  `resource_attributes`, and `scope_attributes` are unpacked into individual
  tags (OTel keys such as `gen_ai.request.model` / `service.name`)

For OTel tables the column map is applied automatically for a new query, when
the table changes, or when OTel is turned on. For custom tables, configure the
Tags / Service Tags / Events Prefix fields; a new query also backfills them from
the table schema. Existing queries keep their saved mapping unchanged, so
clearing a field stays cleared across reloads. Raw SQL queries (`SELECT *`, no
builder columns) fall back to discovering `span_attributes*` /
`resource_attributes*` / `span_events` from the result fields.

Root spans are selected with `parent_span_id IS NULL OR parent_span_id = ''`,
because GreptimeDB trace tables define that column as `STRING NULL` and writers
may store a missing parent as either NULL or the empty string.

#### Filtering JSON / JSON2 keys

In Query Builder filters, JSON2 columns (e.g. Trace v2 `span_attributes`) are
sampled for outermost keys and offered as suggestions. You can also pick the
JSON column (e.g. `span_attributes`) and type/edit the key in the adjacent text
box (e.g. `gen_ai.system`) — the key field stays editable. Sampling is
best-effort (`LIMIT 200`) and may miss rare keys. Only JSON2 (Struct) columns are
sampled: plain `Json` columns use `json_get_*` functions, not the
`column."key"` syntax, so they are not offered as builder suggestions. Generated SQL:

```sql
"span_attributes"."gen_ai.system"::STRING = 'openai'
```

Flattened v1 column filters are unchanged.

JSON / JSON2 columns and their sampled keys are intentionally **not** offered in
`GROUP BY`, `ORDER BY`, or aggregate pickers: these clauses do not yet emit the
`column."key"` expression, so exposing them there would generate invalid SQL.

## SQL Macros

Use these macros in raw SQL mode. The Go backend expands them to
GreptimeDB-compatible SQL.

### Time Range

| Macro | Expands To |
|-------|-----------|
| `$__timeFilter(col)` | `"col" >= 'ISO' AND "col" <= 'ISO'` |
| `$__timeFilter_ms(col)` | Same (ms precision) |
| `$__fromTime` | Start time as ISO string |
| `$__toTime` | End time as ISO string |
| `$__fromTime_ms` | Start time as ms ISO string |
| `$__toTime_ms` | End time as ms ISO string |

### Time Interval

| Macro | Expands To |
|-------|-----------|
| `$__timeInterval(col)` | `date_bin('<interval>', col)` (column not quoted) |
| `$__timeInterval_ms(col)` | `date_bin('<interval>', "col")` (ms; column quoted) |
| `$__interval` | Panel interval literal (e.g. `15s`) |
| `$__interval_s` | Panel interval in seconds (e.g. `15`) |

### Date Filters

| Macro | Expands To |
|-------|-----------|
| `$__dateFilter(col)` | `"col" >= 'YYYY-MM-DD' AND "col" <= 'YYYY-MM-DD'` |
| `$__dateTimeFilter(dc, tc)` | Date + time combined filter |
| `$__dt(dc, tc)` | Alias for `$__dateTimeFilter` |

### Special

| Macro | Expands To |
|-------|-----------|
| `$__conditionalAll(condition, $variable)` | Variable is All/empty → `1=1`; otherwise keep `condition` as written |

Example:

```sql
WHERE $__conditionalAll(host IN (${host:singlequote}), $host)
```

### Identifier Quoting

The plugin automatically adds double quotes around column names in most macros.
`$__timeFilter(timestamp)` and `$__timeFilter("timestamp")` both expand to
`"timestamp" >= 'ISO1' AND "timestamp" <= 'ISO2'`.
`$__timeInterval(col)` leaves the column unquoted (`date_bin('15s', ts)`);
`$__timeInterval_ms(col)` quotes it (`date_bin('15s', "ts")`).

## Development

Yarn 1.x is required for this project. Execute these commands in code root folder

1. Install dependencies

   ```bash
   yarn install
   ```

2. Build plugin in development mode and run in watch mode

   ```bash
   yarn run dev
   ```

3. Build backend plugin binaries for Linux, Windows and Darwin:

   ```bash
   mage -v build:linux
   ```

4. Start Docker Service

   ```bash
   docker compose up
   ```

5. Seed e2e fixtures and run Playwright smoke tests

   ```bash
   bash scripts/seed-e2e.sh
   yarn e2e
   ```

   Self-contained report (screenshots embedded as base64 — open from disk, no web server):

   ```bash
   yarn e2e:report
   # or: open artifacts/e2e/report.html
   ```

   Named PNGs are also written under `test-results/screenshots/` (`sql-*.png`, `builder-*.png`).

## License

GreptimeDB uses the [Apache License
2.0](https://apache.org/licenses/LICENSE-2.0.txt) to strike a balance between
open contributions and allowing you to use the software however you want.
