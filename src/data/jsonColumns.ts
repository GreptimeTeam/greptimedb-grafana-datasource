/**
 * Helpers for GreptimeDB JSON / JSON2 columns in the Query Builder.
 * Trace v2 stores attributes in JSON2 objects; filters must use
 *   span_attributes."gen_ai.system"::STRING
 * rather than flattened column identifiers.
 */

export type JsonPathRef = {
  column: string;
  key: string;
};

/** True for Greptime Json / Json2 (DESC may return mixed casing). */
export function isJsonColumnType(type: string | undefined | null): boolean {
  if (!type) {
    return false;
  }
  return type.toLowerCase().startsWith('json');
}

export function escapeJson2Key(key: string): string {
  return key.replace(/"/g, '""');
}

/**
 * SQL expression for a JSON2 object key with an explicit cast.
 * Always quotes the key so OTel dotted names are literal keys, not nested paths.
 */
export function formatJson2PathSql(column: string, key: string, castType: string): string {
  const col = needsIdentifierQuotes(column) ? `"${column.replace(/"/g, '""')}"` : column;
  return `${col}."${escapeJson2Key(key)}"::${castType}`;
}

function needsIdentifierQuotes(id: string): boolean {
  return !/^[a-z_][a-z0-9_]*$/.test(id);
}

/** Map Grafana/Greptime column type + operator to a Greptime cast target. */
export function jsonPathCastType(columnType: string | undefined, operator?: string): string {
  const t = (columnType || '').toLowerCase();
  if (t.includes('bool')) {
    return 'BOOLEAN';
  }
  if (
    t.includes('int') ||
    t.includes('uint') ||
    t.includes('float') ||
    t.includes('double') ||
    t.includes('decimal') ||
    t.includes('numeric')
  ) {
    if (t.includes('float') || t.includes('double') || t.includes('decimal') || t.includes('numeric')) {
      return 'DOUBLE';
    }
    return 'BIGINT';
  }
  // Inequality on untyped paths still needs a numeric cast when the UI treats them as numbers.
  if (
    operator === '<' ||
    operator === '<=' ||
    operator === '>' ||
    operator === '>='
  ) {
    return 'DOUBLE';
  }
  return 'STRING';
}

/**
 * If fieldName is `jsonColumn.key…` and jsonColumn is a known JSON parent, return the path.
 * Longest parent match wins (e.g. prefer `span_attributes` over a shorter name).
 */
export function parseJsonPathFromFieldName(
  fieldName: string,
  jsonParentColumns: Array<{ name: string; type?: string }>
): JsonPathRef | undefined {
  if (!fieldName?.trim()) {
    return undefined;
  }
  const parents = jsonParentColumns
    .filter((c) => isJsonColumnType(c.type) && c.name && !c.name.includes('.'))
    .slice()
    .sort((a, b) => b.name.length - a.name.length);

  for (const parent of parents) {
    const prefix = `${parent.name}.`;
    if (fieldName.startsWith(prefix) && fieldName.length > prefix.length) {
      return { column: parent.name, key: fieldName.slice(prefix.length) };
    }
  }
  return undefined;
}

/** Infer a simple Greptime-ish type from a JS value for filter operator UI. */
export function inferTypeFromJsonValue(value: unknown): string {
  if (typeof value === 'boolean') {
    return 'Boolean';
  }
  if (typeof value === 'number') {
    return Number.isInteger(value) ? 'Int64' : 'Float64';
  }
  return 'String';
}

/**
 * Collect unique outermost keys from sampled JSON object cells (string or object).
 */
export function collectJsonObjectKeys(cells: unknown[]): Map<string, string> {
  const keyTypes = new Map<string, string>();
  for (const cell of cells) {
    const obj = asPlainObject(cell);
    if (!obj) {
      continue;
    }
    for (const [key, value] of Object.entries(obj)) {
      if (!keyTypes.has(key)) {
        keyTypes.set(key, inferTypeFromJsonValue(value));
      }
    }
  }
  return keyTypes;
}

function asPlainObject(value: unknown): Record<string, unknown> | null {
  if (value == null) {
    return null;
  }
  if (typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }
  return null;
}
