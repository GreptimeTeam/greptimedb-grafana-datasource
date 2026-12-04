import {
  DataFrame,
  Field,
  FieldType,
  createDataFrame,
  DataFrameType,
} from '@grafana/data';

import { GreptimeDataTypes, GreptimeResponse } from './types';
import { unpackJsonObjectEntries } from 'data/jsonColumns';
import { getColumnByHint, getColumnsByHint, logColumnHintsToAlias } from 'data/sqlGenerator';
import { ColumnHint, QueryBuilderOptions } from 'types/queryBuilder';
import { GreptimeQuery } from 'types/sql';

/**
 * Maps GreptimeDB data type strings to Grafana FieldType enums.
 */
function mapGreptimeTypeToGrafana(greptimeType: string | undefined | null): FieldType {
  if (!greptimeType) {
    return FieldType.other;
  }
  const lowerType = greptimeType.toLowerCase();

  if (lowerType.includes('timestamp')) {
    return FieldType.time;
  }
  if (lowerType.includes('int') || lowerType.includes('float') || lowerType.includes('double') || lowerType.includes('decimal') || lowerType.includes('numeric')) {
    return FieldType.number;
  }
  if (lowerType.includes('bool')) {
    return FieldType.boolean;
  }
  if (lowerType.includes('string') || lowerType.includes('varchar') || lowerType.includes('text')) {
    return FieldType.string;
  }
  if (lowerType.includes('date')) {
    return FieldType.time;
  }
  if (lowerType.includes('interval')) {
    return FieldType.string;
  }

  console.warn(`Unhandled GreptimeDB type: "${greptimeType}", mapping to FieldType.other.`);
  return FieldType.other;
}

export const greptimeTypeToGrafana: Record<GreptimeDataTypes, FieldType> = {
  [GreptimeDataTypes.Null]: FieldType.other,

  // Numeric types:
  [GreptimeDataTypes.Boolean]: FieldType.boolean,
  [GreptimeDataTypes.UInt8]: FieldType.number,
  [GreptimeDataTypes.UInt16]: FieldType.number,
  [GreptimeDataTypes.UInt32]: FieldType.number,
  [GreptimeDataTypes.UInt64]: FieldType.number,
  [GreptimeDataTypes.Int8]: FieldType.number,
  [GreptimeDataTypes.Int16]: FieldType.number,
  [GreptimeDataTypes.Int32]: FieldType.number,
  [GreptimeDataTypes.Int64]: FieldType.number,
  [GreptimeDataTypes.Float32]: FieldType.number,
  [GreptimeDataTypes.Float64]: FieldType.number,

  // String types:
  [GreptimeDataTypes.String]: FieldType.string,
  [GreptimeDataTypes.Binary]: FieldType.string,

  // Date & Time types:
  [GreptimeDataTypes.Date]: FieldType.time,
  [GreptimeDataTypes.DateTime]: FieldType.time,

  [GreptimeDataTypes.TimestampSecond]: FieldType.time,
  [GreptimeDataTypes.TimestampMillisecond]: FieldType.time,
  [GreptimeDataTypes.TimestampMicrosecond]: FieldType.time,
  [GreptimeDataTypes.TimestampNanosecond]: FieldType.time,

  [GreptimeDataTypes.List]: FieldType.other,
};


type GreptimeTimeType = GreptimeDataTypes.Date | GreptimeDataTypes.TimestampSecond | GreptimeDataTypes.TimestampMillisecond | GreptimeDataTypes.TimestampMicrosecond | GreptimeDataTypes.TimestampNanosecond
export function toMs(time: number, columnType: GreptimeTimeType) {
  switch (columnType) {
    case GreptimeDataTypes.Date:
      return time * 86400000
    case GreptimeDataTypes.TimestampSecond:
      return time * 1000
    case GreptimeDataTypes.TimestampMillisecond:
      return time
    case GreptimeDataTypes.TimestampMicrosecond:
      return time / 1000
    case GreptimeDataTypes.TimestampNanosecond:
      return time / 1000000
    default:  // Handle unexpected types
      console.warn(`Unexpected column type: ${columnType}. Defaulting to milliseconds.`);
      return time; // Default to milliseconds
  }
}


export function transformGreptimeDBLogs(sqlResponse: GreptimeResponse, query: GreptimeQuery, contextColumns: string[]) {
  if (!sqlResponse.output || sqlResponse.output.length === 0) {
    console.error('GreptimeDB query failed or returned no data:', sqlResponse.error);
    return null; // Or handle the error as needed
  }

  const records = sqlResponse.output[0]?.records;
  if (!records || !records.schema || !records.rows) {
    console.error('Invalid GreptimeDB records format:', records);
    return null;
  }

  const columnSchemas = records.schema.column_schemas;
  const rows = records.rows;

  let timestampColumnIndex = -1;
  let bodyColumnIndex = -1;
  let severityColumnIndex = -1;
  let idColumnIndex = -1;
  const labelColumnIndices: Record<string, number> = {};
  const contextColumnIndices: Record<string, number> = {};

  
  if('builderOptions' in query) {

    columnSchemas.forEach((schema, index) => {
      const lowerCaseName = schema.name.toLowerCase();
      if (lowerCaseName === logColumnHintsToAlias.get(ColumnHint.Time)) {
        timestampColumnIndex = index;
      } else if (lowerCaseName === logColumnHintsToAlias.get(ColumnHint.LogMessage)) {
        bodyColumnIndex = index;
      } else if (lowerCaseName === logColumnHintsToAlias.get(ColumnHint.LogLevel)) {
        severityColumnIndex = index;
      } else if (contextColumns.includes(schema.name)) {
        contextColumnIndices[schema.name] = index;
      } else {
        // Consider other columns as potential labels
        labelColumnIndices[schema.name] = index;
      }
    });
  }

  const timestamps: number[] = [];
  const bodies: string[] = [];
  const severities: string[] = [];
  const ids: string[] = [];
  const labelsArray: Array<Record<string, any>> = [];
  const contextColumnValues: Record<string, string[]> = {};
  rows.forEach((row) => {
    const timestampValue = toMs(row[timestampColumnIndex], columnSchemas[timestampColumnIndex].data_type as GreptimeTimeType);

    timestamps.push(
      typeof timestampValue === 'string' || typeof timestampValue === 'number'
        ? new Date(timestampValue).getTime()
        : timestampValue
    );
    if (bodyColumnIndex !== -1) {
      bodies.push(String(row[bodyColumnIndex]));
    }
    if (severityColumnIndex !== -1) {
      severities.push(String(row[severityColumnIndex]));
    }


    const labels: Record<string, any> = {};
    for (const labelName in labelColumnIndices) {
      if (Object.prototype.hasOwnProperty.call(labelColumnIndices, labelName)) {
        labels[labelName] = row[labelColumnIndices[labelName]];
      }
    }
    // Per Grafana dataplane LogLines: extra top-level fields are ignored by the logs UI.
    // Put context columns into `labels` so they appear in single-line log details (Fields/Labels).
    for (const contextName in contextColumnIndices) {
      if (!contextColumnValues[contextName]) {
        contextColumnValues[contextName] = [];
      }
      const contextValue = row[contextColumnIndices[contextName]];
      contextColumnValues[contextName].push(contextValue);
      labels[contextName] = contextValue;
    }
    labelsArray.push(labels);

  });

  const fields = [
    { name: 'timestamp', type: FieldType.time, values: timestamps },
    { name: 'body', type: FieldType.string, values: bodies },
  ] as any;

  if (severityColumnIndex !== -1) {
    fields.push({ name: 'severity', type: FieldType.string, values: severities });
  }

  if (idColumnIndex !== -1) {
    fields.push({ name: 'id', type: FieldType.string, values: ids });
  }

  for (const contextName in contextColumnValues) {
    fields.push({ name: contextName, type: FieldType.string, values: contextColumnValues[contextName] });
  }

  fields.push({ name: 'labels', type: FieldType.other, values: labelsArray });

  const result = createDataFrame({
    refId: query.refId,
    fields: fields,
    meta: {
      preferredVisualisationType: 'logs',
      type: DataFrameType.LogLines,
    },
  });

  return result;
}

function getFieldValues(field: Field, rowCount: number): any[] {
  const values = field.values as any;
  if (values == null) {
    return [];
  }
  if (typeof values.toArray === 'function') {
    return values.toArray();
  }
  if (typeof values.get === 'function') {
    return Array.from({ length: rowCount }, (_, i) => values.get(i));
  }
  return Array.from(values);
}

/** Converts a long backend DataFrame (M1 Go path) into a LogLines frame. */
export function transformDataFrameToLogs(frame: DataFrame, query: GreptimeQuery, contextColumns: string[]): DataFrame | null {
  if (!frame?.fields?.length || !frame.length) {
    return null;
  }

  const fieldByName = new Map(frame.fields.map((f) => [f.name.toLowerCase(), f]));
  const timeAlias = logColumnHintsToAlias.get(ColumnHint.Time)?.toLowerCase();
  const bodyAlias = logColumnHintsToAlias.get(ColumnHint.LogMessage)?.toLowerCase();
  const levelAlias = logColumnHintsToAlias.get(ColumnHint.LogLevel)?.toLowerCase();

  const timestampField = timeAlias ? fieldByName.get(timeAlias) : undefined;
  const bodyField = bodyAlias ? fieldByName.get(bodyAlias) : undefined;
  const severityField = levelAlias ? fieldByName.get(levelAlias) : undefined;

  const timestamps: number[] = [];
  const bodies: string[] = [];
  const severities: string[] = [];
  const labelsArray: Array<Record<string, any>> = [];
  const contextColumnValues: Record<string, string[]> = {};

  const labelFields = frame.fields.filter((f) => {
    const lower = f.name.toLowerCase();
    if (lower === timeAlias || lower === bodyAlias || lower === levelAlias) {
      return false;
    }
    if (contextColumns.includes(f.name)) {
      return false;
    }
    return f.type === FieldType.string;
  });

  const contextFields = frame.fields.filter((f) => contextColumns.includes(f.name));

  for (let row = 0; row < frame.length; row++) {
    const tsVal = timestampField ? getFieldValues(timestampField, frame.length)[row] : undefined;
    timestamps.push(typeof tsVal === 'number' ? tsVal : new Date(tsVal).getTime());

    if (bodyField) {
      bodies.push(String(getFieldValues(bodyField, frame.length)[row] ?? ''));
    }
    if (severityField) {
      severities.push(String(getFieldValues(severityField, frame.length)[row] ?? ''));
    }

    const labels: Record<string, any> = {};
    for (const lf of labelFields) {
      labels[lf.name] = getFieldValues(lf, frame.length)[row];
    }
    for (const cf of contextFields) {
      if (!contextColumnValues[cf.name]) {
        contextColumnValues[cf.name] = [];
      }
      const contextValue = getFieldValues(cf, frame.length)[row];
      contextColumnValues[cf.name].push(String(contextValue ?? ''));
      labels[cf.name] = contextValue;
    }
    labelsArray.push(labels);
  }

  const fields = [
    { name: 'timestamp', type: FieldType.time, values: timestamps },
    { name: 'body', type: FieldType.string, values: bodies },
  ] as any;

  if (severityField) {
    fields.push({ name: 'severity', type: FieldType.string, values: severities });
  }

  for (const contextName in contextColumnValues) {
    fields.push({ name: contextName, type: FieldType.string, values: contextColumnValues[contextName] });
  }

  fields.push({ name: 'labels', type: FieldType.other, values: labelsArray });

  return createDataFrame({
    refId: frame.refId,
    fields,
    meta: {
      preferredVisualisationType: 'logs',
      type: DataFrameType.LogLines,
    },
  });
}

type TraceTagKV = { key: string; value: any };

function normalizeTraceTagValue(value: unknown): any {
  if (value == null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** Unpack a greptime_trace_v2 JSON2 object into Grafana tag pairs (OTel keys). */
function unpackJSONObjectTags(value: unknown): TraceTagKV[] {
  return unpackJsonObjectEntries(value, normalizeTraceTagValue) as TraceTagKV[];
}

/**
 * Build tags from Query Builder–mapped columns.
 * With builder columns, only hint names and their "hint.*" children are used
 * (clearing a field hides it). With no builder columns (raw SQL `SELECT *`),
 * pass `autoDiscoverRoot` to rediscover `<root>` / `<root>.*` from the frame.
 */
function collectAttributeTags(
  valuesByName: Map<string, any>,
  hintedNames: string[],
  autoDiscoverRoot?: string
): TraceTagKV[] {
  const roots = hintedNames.length > 0 ? hintedNames : autoDiscoverRoot ? [autoDiscoverRoot] : [];
  if (!roots.length) {
    return [];
  }

  const names: string[] = [];
  const seen = new Set<string>();
  const addName = (name: string) => {
    const lower = name.toLowerCase();
    if (seen.has(lower)) {
      return;
    }
    seen.add(lower);
    names.push(name);
  };

  hintedNames.forEach(addName);
  for (const name of valuesByName.keys()) {
    const lower = name.toLowerCase();
    if (seen.has(lower)) {
      continue;
    }
    for (const root of roots) {
      const lowerRoot = root.toLowerCase();
      if (lower === lowerRoot || lower.startsWith(`${lowerRoot}.`)) {
        addName(name);
        break;
      }
    }
  }
  names.sort((a, b) => a.localeCompare(b));

  const out: TraceTagKV[] = [];
  for (const name of names) {
    if (!valuesByName.has(name)) {
      continue;
    }
    const value = valuesByName.get(name);
    const unpacked = unpackJSONObjectTags(value);
    if (unpacked.length > 0) {
      out.push(...unpacked);
      continue;
    }
    if (value == null || value === '' || value === '{}' || value === '[]') {
      continue;
    }
    out.push({ key: name, value });
  }
  return out;
}

/** Prefer Query Builder hint column, then fall back to Grafana/OTel aliases. */
function valueByHintOrAlias(
  valuesByName: Map<string, any>,
  builderOptions: QueryBuilderOptions,
  hint: ColumnHint,
  ...aliases: string[]
): any {
  const hinted = getColumnByHint(builderOptions, hint)?.name;
  if (hinted && valuesByName.has(hinted)) {
    return valuesByName.get(hinted);
  }
  for (const alias of aliases) {
    if (valuesByName.has(alias)) {
      return valuesByName.get(alias);
    }
  }
  return undefined;
}

function buildTraceSpanFromValues(
  valuesByName: Map<string, any>,
  builderOptions: QueryBuilderOptions,
  tagColumnNames: string[],
  serviceTagColumnNames: string[]
): GrafanaTraceSpan {
  // Raw SQL (no builder column mapping): fall back to OTel column discovery.
  const rawSqlMode = !builderOptions.columns?.length;
  const tags = [
    ...collectAttributeTags(valuesByName, tagColumnNames, rawSqlMode ? 'span_attributes' : undefined),
    ...(tagColumnNames.length > 0 || rawSqlMode
      ? unpackJSONObjectTags(valuesByName.get('scope_attributes'))
      : []),
  ];
  const serviceTags = collectAttributeTags(
    valuesByName,
    serviceTagColumnNames,
    rawSqlMode ? 'resource_attributes' : undefined
  );

  const eventsColumn = getColumnByHint(builderOptions, ColumnHint.TraceEventsPrefix)?.name;
  const events = eventsColumn
    ? parseSpanEvents(valuesByName.get(eventsColumn))
    : rawSqlMode
      ? parseSpanEvents(valuesByName.get('span_events'))
      : null;
  const logs = events && events.length > 0 ? transformGreptimeDBEvents(events) : [];

  const timestamp = valueByHintOrAlias(valuesByName, builderOptions, ColumnHint.Time, 'timestamp', 'startTime', 'ts_ms');

  return {
    traceId: valueByHintOrAlias(valuesByName, builderOptions, ColumnHint.TraceId, 'trace_id', 'traceID'),
    spanId: valueByHintOrAlias(valuesByName, builderOptions, ColumnHint.TraceSpanId, 'span_id', 'spanID'),
    parentSpanId: valueByHintOrAlias(valuesByName, builderOptions, ColumnHint.TraceParentSpanId, 'parent_span_id', 'parentSpanID') || undefined,
    operationName: valueByHintOrAlias(valuesByName, builderOptions, ColumnHint.TraceOperationName, 'span_name', 'operationName', 'operation_name') || 'unknown',
    serviceName: valueByHintOrAlias(valuesByName, builderOptions, ColumnHint.TraceServiceName, 'service_name', 'serviceName') || 'unknown',
    startTime: timestamp != null ? new Date(timestamp).getTime() : NaN,
    duration: valueByHintOrAlias(valuesByName, builderOptions, ColumnHint.TraceDurationTime, 'duration_nano', 'duration', 'dur_ms'),
    tags,
    serviceTags,
    logs,
  };
}

function parseSpanEvents(value: unknown): any[] | null {
  if (Array.isArray(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim()) {
    try {
      const events = JSON.parse(value);
      return Array.isArray(events) ? events : null;
    } catch (e) {
      console.error('Failed to parse span_events from GreptimeDB:', value, e);
      return null;
    }
  }
  return null;
}

/** Converts a long backend DataFrame (M1 Go path) into trace detail frames. */
export function transformDataFrameToTraceDetails(frame: DataFrame, builderOptions: QueryBuilderOptions): DataFrame[] {
  if (!frame?.fields?.length || !frame.length) {
    return [];
  }

  const columns = builderOptions.columns || [];
  const tagColumnNames = getColumnsByHint(builderOptions, ColumnHint.TraceTags)?.map((v) => v.name) || [];
  const serviceTagColumnNames = getColumnsByHint(builderOptions, ColumnHint.TraceServiceTags)?.map((v) => v.name) || [];

  const fieldMap = new Map(frame.fields.map((f) => [f.name, f]));
  const rowCount = frame.length;

  const spans: GrafanaTraceSpan[] = [];
  for (let row = 0; row < rowCount; row++) {
    const valuesByName = new Map<string, any>();
    for (const field of frame.fields) {
      valuesByName.set(field.name, getFieldValues(field, rowCount)[row]);
    }
    // Prefer builder column order / aliases when present.
    columns.forEach((schema) => {
      const field = fieldMap.get(schema.name);
      if (field) {
        valuesByName.set(schema.name, getFieldValues(field, rowCount)[row]);
      }
    });

    spans.push(buildTraceSpanFromValues(valuesByName, builderOptions, tagColumnNames, serviceTagColumnNames));
  }

  const traceFrame = createDataFrame({
    refId: frame.refId || 'Trace ID',
    name: 'Trace Details',
    fields: [
      { name: 'traceID', type: FieldType.string, values: spans.map((s) => s.traceId) },
      { name: 'spanID', type: FieldType.string, values: spans.map((s) => s.spanId) },
      { name: 'parentSpanID', type: FieldType.string, values: spans.map((s) => s.parentSpanId) },
      { name: 'operationName', type: FieldType.string, values: spans.map((s) => s.operationName) },
      { name: 'serviceName', type: FieldType.string, values: spans.map((s) => s.serviceName) },
      { name: 'startTime', type: FieldType.time, values: spans.map((s) => s.startTime) },
      { name: 'duration', type: FieldType.number, values: spans.map((s) => s.duration), config: { unit: 'ms' } },
      { name: 'tags', type: FieldType.other, values: spans.map((s) => s.tags) },
      { name: 'serviceTags', type: FieldType.other, values: spans.map((s) => s.serviceTags) },
      { name: 'logs', type: FieldType.other, values: spans.map((s) => s.logs) },
    ],
    meta: {
      preferredVisualisationType: 'trace',
    },
  });

  return [traceFrame];
}


interface GrafanaTraceSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  operationName: string;
  serviceName: string;
  startTime: number; // Unix timestamp in milliseconds
  duration: number;  // Duration in milliseconds
  tags?: Array<Record<string, any>>;
  serviceTags?: Array<Record<string, any>>;
  logs?: Array<{ timestamp: number; fields: Record<string, any> }>;
  // Add other relevant fields as needed (kind, status, etc.)
}

export type Column = {
  name: string,
  alias: string
}

export function transformGreptimeDBTraceDetails(response: GreptimeResponse, builderOptions: QueryBuilderOptions): DataFrame[] {
  if (!response?.output?.[0]?.records?.rows) {
    return [];
  }
  const columns = builderOptions.columns || [];
  const records = response.output[0].records;
  const rows = records.rows;
  const tagColumnNames = getColumnsByHint(builderOptions, ColumnHint.TraceTags)?.map((v) => v.name) || [];
  const serviceTagColumnNames = getColumnsByHint(builderOptions, ColumnHint.TraceServiceTags)?.map((v) => v.name) || [];

  const spans: GrafanaTraceSpan[] = rows.map((row) => {
    const valuesByName = new Map<string, any>();
    columns.forEach((schema, index) => {
      valuesByName.set(schema.name, row[index]);
    });
    return buildTraceSpanFromValues(valuesByName, builderOptions, tagColumnNames, serviceTagColumnNames);
  });

  const fields = [
    { name: 'traceID', type: FieldType.string, values: spans.map(s => s.traceId) },
    { name: 'spanID', type: FieldType.string, values: spans.map(s => s.spanId) },
    { name: 'parentSpanID', type: FieldType.string, values: spans.map(s => s.parentSpanId) },
    { name: 'operationName', type: FieldType.string, values: spans.map(s => s.operationName) },
    { name: 'serviceName', type: FieldType.string, values: spans.map(s => s.serviceName) },
    { name: 'startTime', type: FieldType.time, values: spans.map(s => s.startTime) },
    { name: 'duration', type: FieldType.number, values: spans.map(s => s.duration), "config": { "unit": "ms" }, },
    { name: 'tags', type: FieldType.other, values: spans.map(s => s.tags) },
    { name: 'serviceTags', type: FieldType.other, values: spans.map(s => s.serviceTags) },
    { name: 'logs', type: FieldType.other, values: spans.map(s => s.logs) },
  ];

  const frame = createDataFrame({
    refId: 'Trace ID',
    name: 'Trace Details',
    fields: fields,
    meta: {
      preferredVisualisationType: 'trace',
    },
  });

  return [frame];
}

function transformGreptimeDBEvents(
  events: any[]
): Array<{ timestamp: number; name?: string; fields: Array<{ key: string; value: any }> }> {
  if (!Array.isArray(events)) {
    return [];
  }
  return events.map((event) => {
    const fields: Array<{ key: string; value: any }> = [];
    if (event?.name) {
      fields.push({ key: 'event', value: event.name });
    }
    const attrs = event?.attributes;
    if (attrs && typeof attrs === 'object' && !Array.isArray(attrs)) {
      for (const key of Object.keys(attrs).sort()) {
        fields.push({ key, value: attrs[key] });
      }
    }
    return {
      timestamp: new Date(event.time).getTime(),
      ...(event?.name ? { name: event.name } : {}),
      fields,
    };
  });
}


/**
 * Transforms GreptimeDB /v1/sql JSON into Grafana DataFrames (long table format).
 * Mirrors ClickHouse/sqlutil FrameFromRows: one frame per result set, no GROUP BY
 * splitting, and no forced displayName (so panel Display name and Grafana labels work).
 */
export function transformGreptimeResponseToGrafana(
  response: GreptimeResponse,
  refId?: string
): DataFrame[] {
  const dataFrames: DataFrame[] = [];

  if (!response || !response.output || !Array.isArray(response.output)) {
    if (response?.error) {
      console.error(`GreptimeDB query failed: ${response.error} (Code: ${response.code})`);
      dataFrames.push({
        refId: refId,
        fields: [{ name: 'Error', type: FieldType.string, values: [response.error], config: {} }],
        length: 1,
      });
    } else {
      console.error('Invalid or missing "output" array in GreptimeDB response.');
    }
    return dataFrames;
  }

  response.output.forEach((resultSet, index) => {
    if (!resultSet?.records?.schema?.column_schemas || !resultSet?.records?.rows) {
      console.warn(`Skipping invalid result set at index ${index}. Missing schema, column_schemas, or rows.`);
      return;
    }

    const { schema, rows } = resultSet.records;
    const columnSchemas = schema.column_schemas;
    const numCols = columnSchemas.length;
    const numRows = rows.length;

    if (numCols === 0) {
      console.info(`Result set at index ${index} contains no columns.`);
      dataFrames.push({ name: `Result ${index + 1}`, refId, fields: [], length: 0 });
      return;
    }

    const columnValueArrays: any[][] = Array.from({ length: numCols }, () => new Array(numRows));

    for (let rowIndex = 0; rowIndex < numRows; rowIndex++) {
      const row = rows[rowIndex];

      if (!Array.isArray(row) || row.length !== numCols) {
        console.error(
          `Row ${rowIndex} in result set ${index} has incorrect length (${row?.length ?? 'undefined'}), expected ${numCols}. Filling with undefined.`
        );
        for (let colIndex = 0; colIndex < numCols; colIndex++) {
          columnValueArrays[colIndex][rowIndex] = undefined;
        }
        continue;
      }

      for (let colIndex = 0; colIndex < numCols; colIndex++) {
        const colSchema = columnSchemas[colIndex];
        const grafanaDataType = mapGreptimeTypeToGrafana(colSchema.data_type);
        if (grafanaDataType === FieldType.time) {
          columnValueArrays[colIndex][rowIndex] = toMs(row[colIndex], colSchema.data_type as GreptimeTimeType);
        } else {
          columnValueArrays[colIndex][rowIndex] = row[colIndex];
        }
      }
    }

    const fields: Field[] = columnSchemas.map((colSchema, i) => {
      const fieldName = colSchema.name || `column_${i + 1}`;
      return {
        name: fieldName,
        type: mapGreptimeTypeToGrafana(colSchema.data_type),
        // Empty config: do not set displayName (ClickHouse/sqlutil behavior; fixes #63)
        config: {},
        values: columnValueArrays[i],
      };
    });

    dataFrames.push({
      name: `Result ${index + 1}`,
      refId: refId,
      fields: fields,
      length: numRows,
    });
  });

  return dataFrames;
}
