import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_GREPTIME_URL = 'http://localhost:4000/v1/sql';
const SEED_FILE = path.resolve(__dirname, '..', 'fixtures', 'seed.sql');
const WAIT_TIMEOUT_MS = 120_000;
const RETRY_INTERVAL_MS = 2_000;

/**
 * The e2e fixture is plain SQL with `--` comments and no semicolons inside
 * string literals, so a comment strip + split on `;` is sufficient.
 */
export function splitSqlStatements(sql: string): string[] {
  return sql
    .replace(/--.*$/gm, '')
    .split(';')
    .map((statement) => statement.trim())
    .filter(Boolean);
}

async function postSql(url: string, sql: string): Promise<void> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ sql }).toString(),
  });
  const body = await response.text();
  if (!response.ok) {
    throw new Error(`GreptimeDB request failed (${response.status}): ${body.slice(0, 500)}`);
  }

  let parsed: { error?: string };
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new Error(`GreptimeDB returned a non-JSON response: ${body.slice(0, 500)}`);
  }
  if (parsed?.error) {
    throw new Error(`GreptimeDB statement failed: ${parsed.error}`);
  }
}

async function waitForGreptime(url: string): Promise<void> {
  const deadline = Date.now() + WAIT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      await postSql(url, 'SELECT 1');
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, RETRY_INTERVAL_MS));
    }
  }
  throw new Error(`GreptimeDB at ${url} did not become ready within ${WAIT_TIMEOUT_MS}ms`);
}

/**
 * Seed the shared e2e fixtures before any spec runs. This keeps `yarn e2e`
 * self-contained: it no longer depends on a CI workflow step having seeded the
 * database, and it also fixes environments whose workflow file comes from the
 * base branch (which has no seed step).
 */
export default async function globalSetup(): Promise<void> {
  const url = process.env.GREPTIME_URL || DEFAULT_GREPTIME_URL;
  await waitForGreptime(url);

  const statements = splitSqlStatements(fs.readFileSync(SEED_FILE, 'utf8'));
  for (const statement of statements) {
    await postSql(url, statement);
  }
}
