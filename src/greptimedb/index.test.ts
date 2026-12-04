import { createDataFrame, FieldType } from '@grafana/data';
import { transformDataFrameToTraceDetails, transformGreptimeResponseToGrafana, toMs } from './index';
import { GreptimeDataTypes, GreptimeResponse } from './types';
import { ColumnHint, QueryBuilderOptions, QueryType } from 'types/queryBuilder';

function makeResponse(columns: Array<{ name: string; data_type: string }>, rows: any[][]): GreptimeResponse {
  return {
    code: 0,
    output: [
      {
        records: {
          schema: { column_schemas: columns },
          rows,
        },
      },
    ],
  };
}

describe('transformGreptimeResponseToGrafana', () => {
  it('returns one long frame without displayName (even when SQL would have GROUP BY time)', () => {
    const response = makeResponse(
      [
        { name: 'time', data_type: GreptimeDataTypes.TimestampMillisecond },
        { name: 'cpu', data_type: GreptimeDataTypes.Float64 },
      ],
      [
        [1000, 1.5],
        [2000, 2.5],
      ]
    );

    const frames = transformGreptimeResponseToGrafana(response, 'A');

    expect(frames).toHaveLength(1);
    expect(frames[0].length).toBe(2);
    expect(frames[0].fields).toHaveLength(2);
    expect(frames[0].fields[0].type).toBe(FieldType.time);
    expect(frames[0].fields[0].values).toEqual([1000, 2000]);
    expect(frames[0].fields[1].type).toBe(FieldType.number);
    expect(frames[0].fields[1].config.displayName).toBeUndefined();
    expect(frames[0].fields[1].config).toEqual({});
  });

  it('keeps multiple string dimensions in a single frame', () => {
    const response = makeResponse(
      [
        { name: 'foo', data_type: GreptimeDataTypes.String },
        { name: 'bar', data_type: GreptimeDataTypes.String },
        { name: 'sum(value)', data_type: GreptimeDataTypes.Int64 },
      ],
      [
        ['a', 'b', 1],
        ['a', 'c', 1],
      ]
    );

    const frames = transformGreptimeResponseToGrafana(response, 'A');

    expect(frames).toHaveLength(1);
    expect(frames[0].fields.map((f) => f.name)).toEqual(['foo', 'bar', 'sum(value)']);
    expect(frames[0].fields[0].type).toBe(FieldType.string);
    expect(frames[0].fields[1].type).toBe(FieldType.string);
    frames[0].fields.forEach((f) => {
      expect(f.config.displayName).toBeUndefined();
    });
  });

  it('converts TimestampSecond to milliseconds', () => {
    const response = makeResponse(
      [{ name: 'time', data_type: GreptimeDataTypes.TimestampSecond }],
      [[10], [20]]
    );

    const frames = transformGreptimeResponseToGrafana(response, 'A');
    expect(frames[0].fields[0].values).toEqual([10000, 20000]);
  });

  it('returns an error frame when response has an error', () => {
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const frames = transformGreptimeResponseToGrafana({ code: 1, error: 'boom' }, 'A');
    expect(frames).toHaveLength(1);
    expect(frames[0].fields[0].name).toBe('Error');
    expect(frames[0].fields[0].values).toEqual(['boom']);
    errSpy.mockRestore();
  });
});

describe('toMs', () => {
  it('scales timestamp units to milliseconds', () => {
    expect(toMs(1, GreptimeDataTypes.TimestampSecond)).toBe(1000);
    expect(toMs(1000, GreptimeDataTypes.TimestampMillisecond)).toBe(1000);
    expect(toMs(1_000_000, GreptimeDataTypes.TimestampMicrosecond)).toBe(1000);
    expect(toMs(1_000_000_000, GreptimeDataTypes.TimestampNanosecond)).toBe(1000);
  });
});

describe('transformDataFrameToTraceDetails', () => {
  it('unpacks greptime_trace_v2 JSON2 attribute columns into tags', () => {
    const frame = createDataFrame({
      refId: 'Trace ID',
      fields: [
        { name: 'trace_id', type: FieldType.string, values: ['t-v2'] },
        { name: 'span_id', type: FieldType.string, values: ['s1'] },
        { name: 'parent_span_id', type: FieldType.string, values: [''] },
        { name: 'service_name', type: FieldType.string, values: ['genai-demo'] },
        { name: 'span_name', type: FieldType.string, values: ['chat'] },
        { name: 'timestamp', type: FieldType.time, values: [1000] },
        { name: 'duration_nano', type: FieldType.number, values: [1_000_000] },
        {
          name: 'span_attributes',
          type: FieldType.string,
          values: [JSON.stringify({ 'gen_ai.system': 'openai', 'gen_ai.request.model': 'gpt-4o-mini' })],
        },
        {
          name: 'resource_attributes',
          type: FieldType.string,
          values: [JSON.stringify({ 'service.name': 'genai-demo' })],
        },
      ],
    });

    const builderOptions: QueryBuilderOptions = {
      database: 'public',
      table: 'opentelemetry_traces',
      queryType: QueryType.Traces,
      columns: [
        { name: 'span_attributes', hint: ColumnHint.TraceTags },
        { name: 'resource_attributes', hint: ColumnHint.TraceServiceTags },
      ],
    };

    const out = transformDataFrameToTraceDetails(frame, builderOptions);
    expect(out).toHaveLength(1);
    const tags = out[0].fields.find((f) => f.name === 'tags')?.values[0] as Array<{ key: string; value: any }>;
    const serviceTags = out[0].fields.find((f) => f.name === 'serviceTags')?.values[0] as Array<{
      key: string;
      value: any;
    }>;

    expect(tags).toEqual([
      { key: 'gen_ai.request.model', value: 'gpt-4o-mini' },
      { key: 'gen_ai.system', value: 'openai' },
    ]);
    expect(serviceTags).toEqual([{ key: 'service.name', value: 'genai-demo' }]);
  });

  it('unpacks span_events into Grafana Trace logs', () => {
    const events = [
      {
        name: 'gen_ai.content.prompt',
        time: '2026-12-03 07:40:03.610217+0000',
        attributes: { content: 'What is GreptimeDB?' },
      },
      {
        name: 'gen_ai.content.completion',
        time: '2026-12-03 07:40:03.610226+0000',
        attributes: { content: 'GreptimeDB is a unified observability database.' },
      },
    ];
    const frame = createDataFrame({
      refId: 'Trace ID',
      fields: [
        { name: 'trace_id', type: FieldType.string, values: ['4445f88bbfbc0a75ffe4c51fae07c493'] },
        { name: 'span_id', type: FieldType.string, values: ['16a1fab963176f5c'] },
        { name: 'parent_span_id', type: FieldType.string, values: ['e1b8bc878c95d080'] },
        { name: 'service_name', type: FieldType.string, values: ['genai-demo'] },
        { name: 'span_name', type: FieldType.string, values: ['openai.chat.completions'] },
        { name: 'timestamp', type: FieldType.time, values: [1000] },
        { name: 'duration_nano', type: FieldType.number, values: [1_000_000] },
        { name: 'span_events', type: FieldType.string, values: [JSON.stringify(events)] },
      ],
    });

    const out = transformDataFrameToTraceDetails(frame, {
      database: 'public',
      table: 'opentelemetry_traces',
      queryType: QueryType.Traces,
      columns: [{ name: 'span_events', hint: ColumnHint.TraceEventsPrefix }],
    });

    const logs = out[0].fields.find((f) => f.name === 'logs')?.values[0] as Array<{
      timestamp: number;
      fields: Array<{ key: string; value: any }>;
    }>;
    expect(logs).toHaveLength(2);
    expect(logs[0].fields).toEqual([
      { key: 'event', value: 'gen_ai.content.prompt' },
      { key: 'content', value: 'What is GreptimeDB?' },
    ]);
    expect(logs[1].fields[0]).toEqual({ key: 'event', value: 'gen_ai.content.completion' });
  });

  it('skips span_events when Events Prefix hint is not mapped', () => {
    const frame = createDataFrame({
      refId: 'Trace ID',
      fields: [
        { name: 'trace_id', type: FieldType.string, values: ['t1'] },
        { name: 'span_id', type: FieldType.string, values: ['s1'] },
        { name: 'service_name', type: FieldType.string, values: ['svc'] },
        { name: 'span_name', type: FieldType.string, values: ['op'] },
        { name: 'timestamp', type: FieldType.time, values: [1000] },
        { name: 'duration_nano', type: FieldType.number, values: [1_000_000] },
        {
          name: 'span_events',
          type: FieldType.string,
          values: [JSON.stringify([{ name: 'evt', time: '2026-12-03 07:40:03.610217+0000', attributes: {} }])],
        },
      ],
    });

    const out = transformDataFrameToTraceDetails(frame, {
      database: 'public',
      table: 'opentelemetry_traces',
      queryType: QueryType.Traces,
      columns: [{ name: 'trace_id', hint: ColumnHint.TraceId }],
    });

    const logs = out[0].fields.find((f) => f.name === 'logs')?.values[0];
    expect(logs).toEqual([]);
  });

  it('yields empty tags when Tags / Service Tags hints are unset', () => {
    const frame = createDataFrame({
      refId: 'Trace ID',
      fields: [
        { name: 'trace_id', type: FieldType.string, values: ['t1'] },
        { name: 'span_id', type: FieldType.string, values: ['s1'] },
        { name: 'service_name', type: FieldType.string, values: ['api'] },
        { name: 'span_name', type: FieldType.string, values: ['op'] },
        { name: 'timestamp', type: FieldType.time, values: [1000] },
        { name: 'duration_nano', type: FieldType.number, values: [1_000_000] },
        { name: 'span_attributes.gen_ai.system', type: FieldType.string, values: ['openai'] },
        { name: 'resource_attributes.telemetry.sdk.name', type: FieldType.string, values: ['otel'] },
      ],
    });

    const out = transformDataFrameToTraceDetails(frame, {
      database: 'public',
      table: 'opentelemetry_traces',
      queryType: QueryType.Traces,
      columns: [{ name: 'trace_id', hint: ColumnHint.TraceId }],
    });

    expect(out[0].fields.find((f) => f.name === 'tags')?.values[0]).toEqual([]);
    expect(out[0].fields.find((f) => f.name === 'serviceTags')?.values[0]).toEqual([]);
  });

  it('auto-discovers attributes and events for raw SQL without builder columns', () => {
    const frame = createDataFrame({
      refId: 'Trace ID',
      fields: [
        { name: 'trace_id', type: FieldType.string, values: ['t1'] },
        { name: 'span_id', type: FieldType.string, values: ['s1'] },
        { name: 'service_name', type: FieldType.string, values: ['api'] },
        { name: 'span_name', type: FieldType.string, values: ['op'] },
        { name: 'timestamp', type: FieldType.time, values: [1000] },
        { name: 'duration_nano', type: FieldType.number, values: [1_000_000] },
        { name: 'span_attributes', type: FieldType.string, values: [JSON.stringify({ 'gen_ai.system': 'openai' })] },
        { name: 'resource_attributes', type: FieldType.string, values: [JSON.stringify({ 'service.version': '1' })] },
        { name: 'scope_attributes', type: FieldType.string, values: [JSON.stringify({ 'scope.extra': 'v' })] },
        {
          name: 'span_events',
          type: FieldType.string,
          values: [JSON.stringify([{ name: 'evt', time: '2026-12-03 07:40:03.610217+0000', attributes: {} }])],
        },
      ],
    });

    const out = transformDataFrameToTraceDetails(frame, {
      database: 'public',
      table: 'opentelemetry_traces',
      queryType: QueryType.Traces,
      columns: [],
    });

    expect(out[0].fields.find((f) => f.name === 'tags')?.values[0]).toEqual(
      expect.arrayContaining([
        { key: 'gen_ai.system', value: 'openai' },
        { key: 'scope.extra', value: 'v' },
      ])
    );
    expect(out[0].fields.find((f) => f.name === 'serviceTags')?.values[0]).toEqual(
      expect.arrayContaining([{ key: 'service.version', value: '1' }])
    );
    expect(out[0].fields.find((f) => f.name === 'logs')?.values[0]).toHaveLength(1);
  });

  it('expands flattened children under a configured hint prefix', () => {
    const frame = createDataFrame({
      refId: 'Trace ID',
      fields: [
        { name: 'trace_id', type: FieldType.string, values: ['t1'] },
        { name: 'span_id', type: FieldType.string, values: ['s1'] },
        { name: 'service_name', type: FieldType.string, values: ['api'] },
        { name: 'span_name', type: FieldType.string, values: ['op'] },
        { name: 'timestamp', type: FieldType.time, values: [1000] },
        { name: 'duration_nano', type: FieldType.number, values: [1_000_000] },
        { name: 'span_attributes.gen_ai.system', type: FieldType.string, values: ['openai'] },
        { name: 'resource_attributes.telemetry.sdk.name', type: FieldType.string, values: ['otel'] },
      ],
    });

    const out = transformDataFrameToTraceDetails(frame, {
      database: 'public',
      table: 'opentelemetry_traces',
      queryType: QueryType.Traces,
      columns: [
        { name: 'span_attributes', hint: ColumnHint.TraceTags },
        { name: 'resource_attributes', hint: ColumnHint.TraceServiceTags },
      ],
    });

    expect(out[0].fields.find((f) => f.name === 'tags')?.values[0]).toEqual([
      { key: 'span_attributes.gen_ai.system', value: 'openai' },
    ]);
    expect(out[0].fields.find((f) => f.name === 'serviceTags')?.values[0]).toEqual([
      { key: 'resource_attributes.telemetry.sdk.name', value: 'otel' },
    ]);
  });

  it('prefers builder hint column over default alias for core fields', () => {
    const frame = createDataFrame({
      refId: 'Trace ID',
      fields: [
        { name: 'trace_id', type: FieldType.string, values: ['alias-id'] },
        { name: 'custom_trace_id', type: FieldType.string, values: ['hint-id'] },
        { name: 'span_id', type: FieldType.string, values: ['s1'] },
        { name: 'service_name', type: FieldType.string, values: ['api'] },
        { name: 'span_name', type: FieldType.string, values: ['op'] },
        { name: 'timestamp', type: FieldType.time, values: [1000] },
        { name: 'duration_nano', type: FieldType.number, values: [1_000_000] },
      ],
    });

    const out = transformDataFrameToTraceDetails(frame, {
      database: 'public',
      table: 'opentelemetry_traces',
      queryType: QueryType.Traces,
      columns: [{ name: 'custom_trace_id', hint: ColumnHint.TraceId }],
    });

    expect(out[0].fields.find((f) => f.name === 'traceID')?.values[0]).toBe('hint-id');
  });
});
