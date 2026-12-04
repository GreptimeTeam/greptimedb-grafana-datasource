import fs from 'fs';
import path from 'path';
import { expect, test, type ExplorePage } from '@grafana/plugin-e2e';
import type { Locator, Page } from '@playwright/test';

export const DS_NAME = 'info8fcc-greptimedb-datasource';
export const SCREENSHOT_DIR = path.join('test-results', 'screenshots');
export const TRACE_ID = 'trace-e2e-1';

export async function openExplore(explorePage: ExplorePage, page: Page) {
  await explorePage.goto();
  await explorePage.datasource.set(DS_NAME);
  // Radio inputs may be visually hidden; wait for the visible editor label text.
  await page.getByText('Query Builder', { exact: true }).or(page.getByText('SQL Editor', { exact: true })).first().waitFor({
    state: 'visible',
    timeout: 30_000,
  });
}

export async function switchEditorType(page: Page, type: 'SQL Editor' | 'Query Builder') {
  if (type === 'Query Builder') {
    const builder = page.getByTestId('query-editor-section-builder');
    if (await builder.isVisible().catch(() => false)) {
      return;
    }
  } else if (await page.getByLabel('SQL Editor').isVisible().catch(() => false)) {
    return;
  }

  await page.getByText(type, { exact: true }).click({ force: true });

  if (type === 'Query Builder') {
    await page.getByTestId('query-editor-section-builder').waitFor({ state: 'visible', timeout: 15_000 });
  } else {
    await page.getByLabel('SQL Editor').waitFor({ state: 'visible', timeout: 15_000 });
  }
}

export async function switchQueryType(page: Page, type: 'Table' | 'Logs' | 'Time Series' | 'Traces') {
  const group = page.locator('.gf-form').filter({ hasText: 'Query Type' }).first();
  await group.getByText(type, { exact: true }).click({ force: true });
}

async function readMonacoValue(page: Page): Promise<string> {
  return page.evaluate(() => {
    const monaco = (window as unknown as {
      monaco?: { editor: { getModels: () => Array<{ getValue: () => string }> } };
    }).monaco;
    const models = monaco?.editor?.getModels?.() || [];
    return models[0]?.getValue?.() || '';
  });
}

/**
 * Writes SQL into the Monaco editor and commits it into the Grafana query model.
 * SqlEditor listens to CodeEditor onChange (model content changes).
 */
export async function setSqlEditorValue(page: Page, sql: string) {
  await page.getByLabel('SQL Editor').click();
  await page.waitForTimeout(150);

  await page.evaluate((value) => {
    const monaco = (window as unknown as {
      monaco?: {
        editor: {
          getEditors: () => Array<{ setValue: (v: string) => void; focus: () => void; getModel: () => unknown }>;
        };
      };
    }).monaco;
    const editors = monaco?.editor?.getEditors?.() || [];
    if (!editors.length) {
      throw new Error('Monaco editor not mounted');
    }
    editors[0].setValue(value);
    editors[0].focus();
  }, sql);

  // Ensure blur/save paths also flush state.
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  await page.keyboard.press(`${modifier}+KeyS`);
  await page.getByText('Query Type', { exact: true }).click();
  await page.waitForTimeout(300);

  const marker = sql.trim().slice(0, 24);
  const finalValue = await readMonacoValue(page);
  if (!finalValue.includes(marker)) {
    throw new Error(`SQL editor did not accept value. expected prefix=${marker} got=${finalValue.slice(0, 120)}`);
  }
}

export async function selectGrafanaOption(container: Locator, optionText: string) {
  await container.locator('[class*="input-wrapper"], input').first().click();
  await container.page().getByText(optionText, { exact: true }).last().click();
}

export async function runAndExpectOk(explorePage: ExplorePage) {
  const responsePromise = explorePage.runQuery();
  try {
    await expect(responsePromise).toBeOK();
  } catch (err) {
    const response = await responsePromise.catch(() => null);
    const body = response ? await response.text().catch(() => '') : '';
    throw new Error(`Explore runQuery failed.${body ? ` Body: ${body.slice(0, 1000)}` : ''} Original: ${String(err)}`);
  }
}

/** Wait until Explore shows real result content (not empty/loading). */
export async function waitForResults(page: Page, hint?: RegExp | string) {
  // Prefer explicit content when provided.
  if (hint) {
    await page.getByText(hint).first().waitFor({ state: 'visible', timeout: 20_000 });
    return;
  }

  const resultHints = [
    page.getByRole('table').locator('tbody tr').first(),
    page.locator('[class*="logs-row"]').first(),
    page.locator('[data-testid*="data-testid Panel header"]').first(),
    page.getByText(/e2e-|host-a|host-b|e2e-service|e2e hello|e2e info/).first(),
  ];

  await expect
    .poll(
      async () => {
        for (const loc of resultHints) {
          if (await loc.isVisible().catch(() => false)) {
            return true;
          }
        }
        return false;
      },
      { timeout: 20_000, message: 'Explore results did not appear' }
    )
    .toBeTruthy();
}

/** Collapse bulky Query Builder sections so query + results fit in one tall viewport. */
async function collapseBuilderSections(page: Page) {
  for (const label of ['Columns', 'Filters']) {
    const section = page.locator('div').filter({ has: page.getByText(label, { exact: true }) }).filter({ hasText: label }).first();
    // Prefer Grafana Collapse toggle buttons that are expanded.
    const toggle = page.getByRole('button', { name: label }).first();
    if (await toggle.isVisible().catch(() => false)) {
      const expanded = await toggle.getAttribute('aria-expanded');
      if (expanded === 'true') {
        await toggle.click();
        await page.waitForTimeout(150);
      }
    }
    void section;
  }
}

/**
 * Capture Explore with both the query editor and result pane visible.
 *
 * Explore keeps results in an inner flex/scroll pane, so Playwright `fullPage` stays at
 * viewport size (1280x720). We temporarily use a tall viewport so query UI + results share one shot.
 */
export async function captureExplore(page: Page, name: string, resultHint?: RegExp | string) {
  await waitForResults(page, resultHint);
  await collapseBuilderSections(page);

  const previous = page.viewportSize() || { width: 1280, height: 720 };
  await page.setViewportSize({ width: Math.max(previous.width, 1440), height: 2200 });
  await page.waitForTimeout(250);

  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const filePath = path.join(SCREENSHOT_DIR, `${name}.png`);
  await page.screenshot({ path: filePath, fullPage: false });
  await test.info().attach(name, { path: filePath, contentType: 'image/png' });

  await page.setViewportSize(previous);
}

/** Switch Trace Mode radio (Trace Search / Trace ID). */
export async function switchTraceMode(page: Page, mode: 'Trace Search' | 'Trace ID') {
  const group = page.locator('.gf-form').filter({ hasText: 'Trace Mode' }).first();
  await group.getByText(mode, { exact: true }).click({ force: true });
}

export async function setTraceIdFilter(page: Page, traceId: string) {
  const input = page.getByTestId('query-builder__trace-id-input__input');
  await input.waitFor({ state: 'visible', timeout: 10_000 });
  await input.fill(traceId);
  await input.blur();
  await page.waitForTimeout(200);
}

/**
 * Open Grafana data-link "View trace" for a trace id cell (list → detail).
 */
export async function openViewTraceLink(page: Page, traceId: string) {
  const cell = page.getByText(traceId, { exact: true }).first();
  await cell.click();
  const viewTrace = page.getByText('View trace', { exact: true });
  await viewTrace.waitFor({ state: 'visible', timeout: 10_000 });
  await viewTrace.click();
  // Wait for the data-link menu to dismiss and the waterfall to mount.
  await viewTrace.waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => undefined);
  await waitForResults(page, /root|child|e2e-service/);
  await page.waitForTimeout(400);
}
