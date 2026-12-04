import { test } from '@grafana/plugin-e2e';
import {
  TRACE_ID,
  captureExplore,
  openExplore,
  runAndExpectOk,
  selectGrafanaOption,
  setTraceIdFilter,
  switchEditorType,
  switchQueryType,
  switchTraceMode,
} from './helpers';

async function selectTable(page: import('@playwright/test').Page, table: string) {
  const tableSelect = page.getByTestId('query-builder-table-select');
  await selectGrafanaOption(tableSelect, table);
}

async function selectColumnsStar(page: import('@playwright/test').Page) {
  const columns = page.getByTestId('query-builder__columns-editor__multi-select-wrapper');
  await columns.locator('[class*="input-wrapper"], input').first().click();
  await page.getByText('*', { exact: true }).last().click();
  await page.keyboard.press('Escape');
}

test.describe('Explore Query Builder query types', () => {
  test.setTimeout(90_000);

  test.beforeEach(async ({ explorePage, page }) => {
    await openExplore(explorePage, page);
    await switchEditorType(page, 'Query Builder');
    await page.getByTestId('query-editor-section-builder').waitFor({ state: 'visible' });
  });

  test('Table query type runs', async ({ explorePage, page }) => {
    await switchQueryType(page, 'Table');
    await selectTable(page, 'e2e_metrics');
    await selectColumnsStar(page);
    await runAndExpectOk(explorePage);
    await captureExplore(page, 'builder-table', /host-a|host-b|0\.\d+/);
  });

  test('Time Series query type runs', async ({ explorePage, page }) => {
    await switchQueryType(page, 'Time Series');
    await selectTable(page, 'e2e_metrics');
    const columns = page.getByTestId('query-builder__columns-editor__multi-select-wrapper');
    if (await columns.count()) {
      await columns.locator('[class*="input-wrapper"], input').first().click();
      const hostOpt = page.getByText('host', { exact: true }).last();
      if (await hostOpt.isVisible().catch(() => false)) {
        await hostOpt.click();
      }
      await page.keyboard.press('Escape');
    }
    await runAndExpectOk(explorePage);
    await captureExplore(page, 'builder-timeseries', /host-a|host-b|Series|cpu/);
  });

  test('Logs query type runs with provisioned defaults', async ({ explorePage, page }) => {
    await switchQueryType(page, 'Logs');
    await page.getByTestId('query-builder-table-select').waitFor({ state: 'visible' });
    await runAndExpectOk(explorePage);
    await captureExplore(page, 'builder-logs', /e2e hello logs|e2e info line|e2e warn line|info|warn/);
  });

  test('Traces list (search) and detail (trace id) views', async ({ explorePage, page }) => {
    await switchQueryType(page, 'Traces');
    await page.getByTestId('query-builder-table-select').waitFor({ state: 'visible' });

    // List: Trace Search → table of traces
    await switchTraceMode(page, 'Trace Search');
    await runAndExpectOk(explorePage);
    await captureExplore(page, 'builder-traces-list', /trace-e2e-1|e2e-service|root|solo/);

    // Detail: Trace ID mode clears Search-only filters and renders the span waterfall.
    await switchTraceMode(page, 'Trace ID');
    await setTraceIdFilter(page, TRACE_ID);
    await runAndExpectOk(explorePage);
    await captureExplore(page, 'builder-traces-detail', /root|child|e2e-service|trace-e2e-1/);
  });
});
