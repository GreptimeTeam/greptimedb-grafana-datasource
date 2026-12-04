import { test } from '@grafana/plugin-e2e';
import {
  TRACE_ID,
  captureExplore,
  openExplore,
  openViewTraceLink,
  runAndExpectOk,
  setSqlEditorValue,
  switchEditorType,
  switchQueryType,
} from './helpers';

test.describe('Explore SQL query types', () => {
  test.setTimeout(90_000);

  test.beforeEach(async ({ explorePage, page }) => {
    await openExplore(explorePage, page);
    await switchEditorType(page, 'SQL Editor');
  });

  test('Table format returns rows', async ({ explorePage, page }) => {
    await switchQueryType(page, 'Table');
    await setSqlEditorValue(page, `SELECT host, cpu FROM e2e_metrics ORDER BY ts DESC LIMIT 10`);
    await runAndExpectOk(explorePage);
    await captureExplore(page, 'sql-table', /host-a|host-b/);
  });

  test('Time Series format returns rows', async ({ explorePage, page }) => {
    await switchQueryType(page, 'Time Series');
    await setSqlEditorValue(
      page,
      `SELECT ts AS time, host, cpu FROM e2e_metrics WHERE $__timeFilter(ts) ORDER BY time`
    );
    await runAndExpectOk(explorePage);
    await captureExplore(page, 'sql-timeseries', /host-a|host-b|cpu|Series/);
  });

  test('Logs format returns rows', async ({ explorePage, page }) => {
    await switchQueryType(page, 'Logs');
    await setSqlEditorValue(
      page,
      `SELECT "timestamp" AS timestamp, body, severity_text, trace_id FROM e2e_logs WHERE $__timeFilter("timestamp") ORDER BY timestamp DESC LIMIT 50`
    );
    await runAndExpectOk(explorePage);
    await captureExplore(page, 'sql-logs', /e2e hello logs|e2e info line|e2e warn line/);
  });

  test('Traces list and detail views', async ({ explorePage, page }) => {
    await switchQueryType(page, 'Traces');
    await setSqlEditorValue(
      page,
      `SELECT "timestamp", trace_id, span_id, parent_span_id, service_name, span_name, duration_nano FROM e2e_traces WHERE $__timeFilter("timestamp") ORDER BY timestamp DESC LIMIT 50`
    );
    await runAndExpectOk(explorePage);
    await captureExplore(page, 'sql-traces-list', /trace-e2e-1|e2e-service/);

    await openViewTraceLink(page, TRACE_ID);
    await captureExplore(page, 'sql-traces-detail', /root|child|trace-e2e-1|e2e-service/);
  });
});
