import { renderHook } from '@testing-library/react';
import { useTraceDefaultsOnMount, useOtelColumns, useDefaultColumns, useAttributeColumnBackfill, useDefaultFilters } from './traceQueryBuilderHooks';
import { mockDatasource } from '__mocks__/datasource';
import { ColumnHint, FilterOperator, QueryBuilderOptions, SelectedColumn, TableColumn, TimeUnit } from 'types/queryBuilder';
import { setOptions } from 'hooks/useBuilderOptionsState';
import otel from 'otel';

describe('useTraceDefaultsOnMount', () => {
  it('should call builderOptionsDispatch with default trace columns', async () => {
    const builderOptionsDispatch = jest.fn();
    jest.spyOn(mockDatasource, 'getTraceOtelVersion').mockReturnValue(undefined);
    jest.spyOn(mockDatasource, 'getDefaultTraceColumns').mockReturnValue(new Map<ColumnHint, string>([[ColumnHint.Time, 'timestamp']]));

    renderHook(() => useTraceDefaultsOnMount(mockDatasource, true, {} as QueryBuilderOptions, builderOptionsDispatch));

    const expectedOptions = {
      database: expect.anything(),
      table: expect.anything(),
      columns: [{ name: 'timestamp', hint: ColumnHint.Time }],
      meta: {
        otelEnabled: expect.anything(),
        otelVersion: undefined,
        traceDurationUnit: expect.anything()
      }
    };

    expect(builderOptionsDispatch).toHaveBeenCalledTimes(1);
    expect(builderOptionsDispatch).toHaveBeenCalledWith(expect.objectContaining(setOptions(expectedOptions)));
  });

  it('should not call builderOptionsDispatch after defaults are set', async () => {
    const builderOptions = {} as QueryBuilderOptions;
    const builderOptionsDispatch = jest.fn();

    const hook = renderHook(() => useTraceDefaultsOnMount(mockDatasource, true, builderOptions, builderOptionsDispatch));
    hook.rerender();

    expect(builderOptionsDispatch).toHaveBeenCalledTimes(1);
  });

  it('should not call builderOptionsDispatch for existing query', async () => {
    const isNewQuery = false; // query already exists, is not new
    const builderOptionsDispatch = jest.fn();
    renderHook(() => useTraceDefaultsOnMount(mockDatasource, isNewQuery, {} as QueryBuilderOptions, builderOptionsDispatch));

    expect(builderOptionsDispatch).toHaveBeenCalledTimes(0);
  });
});

describe('useOtelColumns', () => {
  const testOtelVersion = otel.getLatestVersion();
  const tableName = 'opentelemetry_traces';

  it('should not call builderOptionsDispatch if OTEL is disabled', async () => {
    const builderOptionsDispatch = jest.fn();
    renderHook(() => useOtelColumns(false, testOtelVersion.version, tableName, true, builderOptionsDispatch));

    expect(builderOptionsDispatch).toHaveBeenCalledTimes(0);
  });

  it('should not overwrite an existing query columns on mount', () => {
    const builderOptionsDispatch = jest.fn();
    // Existing query with OTel already enabled: keep its saved column mapping.
    renderHook(() => useOtelColumns(true, testOtelVersion.version, tableName, false, builderOptionsDispatch));

    expect(builderOptionsDispatch).toHaveBeenCalledTimes(0);
  });

  it('should call builderOptionsDispatch with columns when OTEL is toggled on', async () => {
    const builderOptionsDispatch = jest.fn();

    let otelEnabled = false;
    const hook = renderHook(
      ({ enabled, table }) => useOtelColumns(enabled, testOtelVersion.version, table, true, builderOptionsDispatch),
      { initialProps: { enabled: otelEnabled, table: tableName } }
    );
    otelEnabled = true;
    hook.rerender({ enabled: otelEnabled, table: tableName });

    const columns: SelectedColumn[] = [];
    testOtelVersion.traceColumnMap.forEach((v, k) => columns.push({ name: v, hint: k }));
    const expectedOptions = {
      columns,
      meta: {
        traceDurationUnit: expect.anything()
      }
    };

    expect(builderOptionsDispatch).toHaveBeenCalledTimes(1);
    expect(builderOptionsDispatch).toHaveBeenCalledWith(expect.objectContaining(setOptions(expectedOptions)));
  });

  it('should not call builderOptionsDispatch after OTEL columns are set', async () => {
    const builderOptionsDispatch = jest.fn();

    let otelEnabled = false;
    const hook = renderHook(
      ({ enabled, table }) => useOtelColumns(enabled, testOtelVersion.version, table, true, builderOptionsDispatch),
      { initialProps: { enabled: otelEnabled, table: tableName } }
    );
    otelEnabled = true;
    hook.rerender({ enabled: otelEnabled, table: tableName });
    hook.rerender({ enabled: otelEnabled, table: tableName });

    expect(builderOptionsDispatch).toHaveBeenCalledTimes(1);
  });

  it('should re-apply OTEL columns when table changes', async () => {
    const builderOptionsDispatch = jest.fn();

    const hook = renderHook(
      ({ enabled, table }) => useOtelColumns(enabled, testOtelVersion.version, table, true, builderOptionsDispatch),
      { initialProps: { enabled: false, table: tableName } }
    );
    hook.rerender({ enabled: true, table: tableName });
    expect(builderOptionsDispatch).toHaveBeenCalledTimes(1);

    hook.rerender({ enabled: true, table: 'other_traces' });
    expect(builderOptionsDispatch).toHaveBeenCalledTimes(2);
  });
});

describe('useDefaultColumns', () => {
  beforeEach(() => {
    jest.spyOn(mockDatasource, 'getDefaultTraceColumns').mockReturnValue(
      new Map<ColumnHint, string>([
        [ColumnHint.Time, 'timestamp'],
        [ColumnHint.TraceId, 'trace_id'],
      ])
    );
    jest.spyOn(mockDatasource, 'getDefaultTraceDurationUnit').mockReturnValue(TimeUnit.Nanoseconds);
  });

  it('should apply default columns for a new query', () => {
    const builderOptionsDispatch = jest.fn();
    renderHook(() => useDefaultColumns(mockDatasource, 'e2e_traces', false, true, builderOptionsDispatch));

    expect(builderOptionsDispatch).toHaveBeenCalledTimes(1);
    expect(builderOptionsDispatch).toHaveBeenCalledWith(
      expect.objectContaining(
        setOptions({
          columns: [
            { name: 'timestamp', hint: ColumnHint.Time },
            { name: 'trace_id', hint: ColumnHint.TraceId },
          ],
          meta: { traceDurationUnit: TimeUnit.Nanoseconds },
        })
      )
    );
  });

  it('should not apply defaults when OTel is enabled', () => {
    const builderOptionsDispatch = jest.fn();
    renderHook(() => useDefaultColumns(mockDatasource, 'e2e_traces', true, true, builderOptionsDispatch));

    expect(builderOptionsDispatch).toHaveBeenCalledTimes(0);
  });

  it('should re-apply defaults when table changes', () => {
    const builderOptionsDispatch = jest.fn();
    const hook = renderHook(
      ({ table }) => useDefaultColumns(mockDatasource, table, false, false, builderOptionsDispatch),
      { initialProps: { table: 'e2e_traces' } }
    );

    expect(builderOptionsDispatch).toHaveBeenCalledTimes(0);

    hook.rerender({ table: 'opentelemetry_traces' });
    expect(builderOptionsDispatch).toHaveBeenCalledTimes(1);
    expect(builderOptionsDispatch).toHaveBeenCalledWith(
      expect.objectContaining(
        setOptions({
          columns: [
            { name: 'timestamp', hint: ColumnHint.Time },
            { name: 'trace_id', hint: ColumnHint.TraceId },
          ],
          meta: { traceDurationUnit: TimeUnit.Nanoseconds },
        })
      )
    );
  });
});

describe('useAttributeColumnBackfill', () => {
  const tableColumns: readonly TableColumn[] = [
    { name: 'timestamp', type: 'TimestampNanosecond', picklistValues: [] },
    { name: 'trace_id', type: 'String', picklistValues: [] },
    { name: 'span_attributes', type: 'Json2', picklistValues: [] },
    { name: 'resource_attributes', type: 'Json2', picklistValues: [] },
    { name: 'span_events', type: 'Json2', picklistValues: [] },
  ];

  it('backfills missing attribute columns from table schema', () => {
    const builderOptionsDispatch = jest.fn();
    const currentColumns: SelectedColumn[] = [
      { name: 'timestamp', hint: ColumnHint.Time },
      { name: 'trace_id', hint: ColumnHint.TraceId },
    ];

    renderHook(() =>
      useAttributeColumnBackfill(tableColumns, 'opentelemetry_traces', false, currentColumns, true, builderOptionsDispatch)
    );

    expect(builderOptionsDispatch).toHaveBeenCalledTimes(1);
    const action = builderOptionsDispatch.mock.calls[0][0];
    const columns: SelectedColumn[] = action.payload.columns;
    expect(columns).toEqual(
      expect.arrayContaining([
        { name: 'timestamp', hint: ColumnHint.Time },
        { name: 'trace_id', hint: ColumnHint.TraceId },
        { name: 'span_attributes', hint: ColumnHint.TraceTags },
        { name: 'resource_attributes', hint: ColumnHint.TraceServiceTags },
        { name: 'span_events', hint: ColumnHint.TraceEventsPrefix },
      ])
    );
  });

  it('does nothing when attribute columns are already mapped', () => {
    const builderOptionsDispatch = jest.fn();
    const currentColumns: SelectedColumn[] = [
      { name: 'span_attributes', hint: ColumnHint.TraceTags },
      { name: 'resource_attributes', hint: ColumnHint.TraceServiceTags },
      { name: 'span_events', hint: ColumnHint.TraceEventsPrefix },
    ];

    renderHook(() =>
      useAttributeColumnBackfill(tableColumns, 'opentelemetry_traces', false, currentColumns, true, builderOptionsDispatch)
    );

    expect(builderOptionsDispatch).toHaveBeenCalledTimes(0);
  });

  it('does not backfill an existing query on mount', () => {
    const builderOptionsDispatch = jest.fn();
    const currentColumns: SelectedColumn[] = [
      { name: 'timestamp', hint: ColumnHint.Time },
      { name: 'trace_id', hint: ColumnHint.TraceId },
    ];

    renderHook(() =>
      useAttributeColumnBackfill(
        tableColumns,
        'opentelemetry_traces',
        false,
        currentColumns,
        false,
        builderOptionsDispatch
      )
    );

    expect(builderOptionsDispatch).toHaveBeenCalledTimes(0);
  });

  it('skips when OTel is enabled', () => {
    const builderOptionsDispatch = jest.fn();
    renderHook(() =>
      useAttributeColumnBackfill(tableColumns, 'opentelemetry_traces', true, [], true, builderOptionsDispatch)
    );

    expect(builderOptionsDispatch).toHaveBeenCalledTimes(0);
  });

  it('skips when attribute columns are absent from the table', () => {
    const builderOptionsDispatch = jest.fn();
    const noAttrColumns: readonly TableColumn[] = [
      { name: 'timestamp', type: 'TimestampNanosecond', picklistValues: [] },
      { name: 'trace_id', type: 'String', picklistValues: [] },
    ];

    renderHook(() =>
      useAttributeColumnBackfill(noAttrColumns, 'e2e_traces', false, [{ name: 'trace_id', hint: ColumnHint.TraceId }], true, builderOptionsDispatch)
    );

    expect(builderOptionsDispatch).toHaveBeenCalledTimes(0);
  });

  it('does not re-backfill after the user clears an attribute column', () => {
    const builderOptionsDispatch = jest.fn();
    const withEvents: SelectedColumn[] = [
      { name: 'timestamp', hint: ColumnHint.Time },
      { name: 'span_attributes', hint: ColumnHint.TraceTags },
      { name: 'resource_attributes', hint: ColumnHint.TraceServiceTags },
      { name: 'span_events', hint: ColumnHint.TraceEventsPrefix },
    ];
    const clearedEvents: SelectedColumn[] = [
      { name: 'timestamp', hint: ColumnHint.Time },
      { name: 'span_attributes', hint: ColumnHint.TraceTags },
      { name: 'resource_attributes', hint: ColumnHint.TraceServiceTags },
    ];

    const hook = renderHook(
      ({ columns }) =>
        useAttributeColumnBackfill(tableColumns, 'opentelemetry_traces', false, columns, true, builderOptionsDispatch),
      { initialProps: { columns: withEvents } }
    );

    // First pass: nothing missing → no dispatch, but table is marked backfilled.
    expect(builderOptionsDispatch).toHaveBeenCalledTimes(0);

    hook.rerender({ columns: clearedEvents });
    expect(builderOptionsDispatch).toHaveBeenCalledTimes(0);
  });
});

describe('useDefaultFilters', () => {
  it('should call builderOptionsDispatch when query is new', async () => {
    const builderOptionsDispatch = jest.fn();
    const tableName = 'timeseries';
    const isTraceIdMode = false;
    const isNewQuery = true;

    renderHook(() => useDefaultFilters(tableName, isTraceIdMode, isNewQuery, builderOptionsDispatch));

    const expectedOptions = {
      filters: [expect.anything(), expect.anything(), expect.anything(), expect.anything()],
      orderBy: [expect.anything(), expect.anything()],
    };
    expect(builderOptionsDispatch).toHaveBeenCalledTimes(1);
    expect(builderOptionsDispatch).toHaveBeenCalledWith(expect.objectContaining(setOptions(expectedOptions)));
  });

  it('filters root spans with NULL or empty parent_span_id', () => {
    const builderOptionsDispatch = jest.fn();
    renderHook(() => useDefaultFilters('timeseries', false, true, builderOptionsDispatch));

    const action = builderOptionsDispatch.mock.calls[0][0];
    const parentFilter = action.payload.filters.find((f: any) => f.hint === ColumnHint.TraceParentSpanId);
    expect(parentFilter.operator).toBe(FilterOperator.IsNullOrEmpty);
  });

  it('should not call builderOptionsDispatch when query is not new', async () => {
    const builderOptionsDispatch = jest.fn();
    const tableName = 'timeseries';
    const isTraceIdMode = false;
    const isNewQuery = false;

    renderHook(() => useDefaultFilters(tableName, isTraceIdMode, isNewQuery, builderOptionsDispatch));

    expect(builderOptionsDispatch).toHaveBeenCalledTimes(0);
  });

  it('should not call builderOptionsDispatch when query is trace ID mode', async () => {
    const builderOptionsDispatch = jest.fn();
    const tableName = 'timeseries';
    const isTraceIdMode = true;
    const isNewQuery = true;

    renderHook(() => useDefaultFilters(tableName, isTraceIdMode, isNewQuery, builderOptionsDispatch));

    expect(builderOptionsDispatch).toHaveBeenCalledTimes(0);
  });

  it('should call builderOptionsDispatch when table changes', async () => {
    const builderOptionsDispatch = jest.fn();
    const tableName = 'timeseries';
    const isTraceIdMode = false;
    const isNewQuery = false;

    const hook = renderHook(table =>
      useDefaultFilters(table, isTraceIdMode, isNewQuery, builderOptionsDispatch),
      { initialProps: tableName }
    );
    hook.rerender('other_timeseries');

    const expectedOptions = {
      filters: [expect.anything(), expect.anything(), expect.anything(), expect.anything()],
      orderBy: [expect.anything(), expect.anything()],
    };
    expect(builderOptionsDispatch).toHaveBeenCalledTimes(1);
    expect(builderOptionsDispatch).toHaveBeenCalledWith(expect.objectContaining(setOptions(expectedOptions)));
  });
});
