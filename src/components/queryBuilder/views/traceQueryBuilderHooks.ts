import React, { useEffect, useRef } from 'react';
import { Datasource } from 'data/GreptimeDatasource';
import otel from 'otel';
import { ColumnHint, DateFilterWithoutValue, Filter, FilterOperator, NullFilter, NumberFilter, OrderBy, OrderByDirection, QueryBuilderOptions, SelectedColumn, StringFilter, TableColumn } from 'types/queryBuilder';
import { BuilderOptionsReducerAction, setOptions } from 'hooks/useBuilderOptionsState';

/** Hints that are often missing from older datasource defaults but exist on OTel tables. */
const ATTRIBUTE_COLUMN_HINTS: ColumnHint[] = [
  ColumnHint.TraceTags,
  ColumnHint.TraceServiceTags,
  ColumnHint.TraceEventsPrefix,
  ColumnHint.TraceStatusCode,
];

/**
 * Loads the default configuration for new queries. (Only runs on new queries)
 */
export const useTraceDefaultsOnMount = (datasource: Datasource, isNewQuery: boolean, builderOptions: QueryBuilderOptions, builderOptionsDispatch: React.Dispatch<BuilderOptionsReducerAction>) => {
  const didSetDefaults = useRef<boolean>(false);
  useEffect(() => {
    if (!isNewQuery || didSetDefaults.current) {
      return;
    }

    const defaultDb = datasource.getDefaultTraceDatabase() || datasource.getDefaultDatabase();
    const defaultTable = datasource.getDefaultTraceTable() || datasource.getDefaultTable();
    const defaultDurationUnit = datasource.getDefaultTraceDurationUnit();
    const otelVersion = datasource.getTraceOtelVersion();
    const defaultColumns = datasource.getDefaultTraceColumns();

    const nextColumns: SelectedColumn[] = [];
    for (let [hint, colName] of defaultColumns) {
      nextColumns.push({ name: colName, hint });
    }

    builderOptionsDispatch(setOptions({
      database: defaultDb,
      table: defaultTable || builderOptions.table,
      columns: nextColumns,
      meta: {
        otelEnabled: Boolean(otelVersion),
        otelVersion,
        traceDurationUnit: defaultDurationUnit
      }
    }));
    didSetDefaults.current = true;
  }, [builderOptions.columns, builderOptions.orderBy, builderOptions.table, builderOptionsDispatch, datasource, isNewQuery]);
};

/**
 * Sets OTEL Trace columns automatically when OTEL is enabled.
 * Re-applies when the table changes so a full editor reset (SetTable) still
 * gets the OTel column map after switching tables.
 */
export const useOtelColumns = (otelEnabled: boolean, otelVersion: string, table: string, builderOptionsDispatch: React.Dispatch<BuilderOptionsReducerAction>) => {
  const didSetColumns = useRef<boolean>(false);
  const lastTable = useRef<string>(table || '');
  if (!otelEnabled) {
    didSetColumns.current = false;
  }
  if (table !== lastTable.current) {
    didSetColumns.current = false;
  }

  useEffect(() => {
    if (!otelEnabled || !table || didSetColumns.current) {
      return;
    }

    const otelConfig = otel.getVersion(otelVersion);
    const traceColumnMap = otelConfig?.traceColumnMap;
    if (!traceColumnMap) {
      return;
    }

    const columns: SelectedColumn[] = [];
    traceColumnMap.forEach((name, hint) => {
      columns.push({ name, hint });
    });

    lastTable.current = table;
    builderOptionsDispatch(setOptions({
      columns,
      meta: {
        traceDurationUnit: otelConfig.traceDurationUnit
      }
    }));
    didSetColumns.current = true;
  }, [otelEnabled, otelVersion, table, builderOptionsDispatch]);
};

/**
 * Applies datasource default trace columns when the table changes.
 * SetTable resets the editor (clears columns); this re-seeds them the same way
 * first-load does via useTraceDefaultsOnMount. Skips when OTel is enabled —
 * useOtelColumns owns that path.
 */
export const useDefaultColumns = (
  datasource: Datasource,
  table: string,
  otelEnabled: boolean,
  isNewQuery: boolean,
  builderOptionsDispatch: React.Dispatch<BuilderOptionsReducerAction>
) => {
  const appliedDefaultColumns = useRef<boolean>(!isNewQuery);
  const lastTable = useRef<string>(table || '');
  if (table !== lastTable.current) {
    appliedDefaultColumns.current = false;
  }

  useEffect(() => {
    if (!table || appliedDefaultColumns.current || otelEnabled) {
      return;
    }

    const defaultColumns = datasource.getDefaultTraceColumns();
    const nextColumns: SelectedColumn[] = [];
    for (let [hint, colName] of defaultColumns) {
      nextColumns.push({ name: colName, hint });
    }

    lastTable.current = table;
    appliedDefaultColumns.current = true;

    if (nextColumns.length === 0) {
      return;
    }

    builderOptionsDispatch(setOptions({
      columns: nextColumns,
      meta: {
        traceDurationUnit: datasource.getDefaultTraceDurationUnit(),
      }
    }));
  }, [datasource, table, otelEnabled, builderOptionsDispatch]);
};

/**
 * After table schema loads, fill any missing attribute-column hints
 * (tags / service tags / events / status) when the physical OTel column names
 * are present. Runs at most once per table so clearing a field (e.g. Events
 * Prefix) is not immediately overwritten by another backfill.
 */
export const useAttributeColumnBackfill = (
  allColumns: readonly TableColumn[],
  table: string,
  otelEnabled: boolean,
  currentColumns: SelectedColumn[] | undefined,
  builderOptionsDispatch: React.Dispatch<BuilderOptionsReducerAction>
) => {
  const backfilledTable = useRef<string>('');

  useEffect(() => {
    if (otelEnabled || !table || allColumns.length === 0) {
      return;
    }
    // Already attempted backfill for this table — respect later user edits.
    if (backfilledTable.current === table) {
      return;
    }

    const existingHints = new Set(
      (currentColumns || []).map(c => c.hint).filter((h): h is ColumnHint => Boolean(h))
    );
    const missingHints = ATTRIBUTE_COLUMN_HINTS.filter(h => !existingHints.has(h));

    const available = new Map(allColumns.map(c => [c.name.toLowerCase(), c.name]));
    const otelMap = otel.getLatestVersion().traceColumnMap;
    const additions: SelectedColumn[] = [];

    for (const hint of missingHints) {
      const otelName = otelMap.get(hint);
      if (!otelName) {
        continue;
      }
      const physicalName = available.get(otelName.toLowerCase());
      if (!physicalName) {
        continue;
      }
      additions.push({ name: physicalName, hint });
    }

    // Mark done even when nothing to add, so we don't keep re-checking on edits.
    backfilledTable.current = table;
    if (additions.length === 0) {
      return;
    }

    builderOptionsDispatch(setOptions({
      columns: [...(currentColumns || []), ...additions],
    }));
  }, [allColumns, table, otelEnabled, currentColumns, builderOptionsDispatch]);
};

// Apply default filters on table change
export const useDefaultFilters = (table: string, isTraceIdMode: boolean, isNewQuery: boolean, builderOptionsDispatch: React.Dispatch<BuilderOptionsReducerAction>) => {
  const appliedDefaultFilters = useRef<boolean>(!isNewQuery);
  const lastTable = useRef<string>(table || '');
  if (table !== lastTable.current) {
    appliedDefaultFilters.current = false;
  }

  useEffect(() => {
    if (isTraceIdMode || !table || appliedDefaultFilters.current) {
      return;
    }

    const defaultFilters: Filter[] = [
      {
        type: 'datetime',
        operator: FilterOperator.WithInGrafanaTimeRange,
        filterType: 'custom',
        key: '',
        hint: ColumnHint.Time,
        condition: 'AND'
      } as DateFilterWithoutValue, // Filter to dashboard time range
      {
        type: 'string',
        operator: FilterOperator.IsNullOrEmpty,
        filterType: 'custom',
        key: '',
        hint: ColumnHint.TraceParentSpanId,
        condition: 'AND',
      } as NullFilter, // Only show top level spans (parent_span_id is NULL or '' in GreptimeDB)
      {
        type: 'UInt64',
        operator: FilterOperator.GreaterThan,
        filterType: 'custom',
        key: '',
        hint: ColumnHint.TraceDurationTime,
        condition: 'AND',
        value: 0
      } as NumberFilter, // Only show spans where duration > 0
      {
        type: 'string',
        operator: FilterOperator.IsAnything,
        filterType: 'custom',
        key: '',
        hint: ColumnHint.TraceServiceName,
        condition: 'AND',
        value: ''
      } as StringFilter, // Placeholder service name filter for convenience
    ];
    
    const defaultOrderBy: OrderBy[] = [
      { name: '', hint: ColumnHint.Time, dir: OrderByDirection.DESC, default: true },
      { name: '', hint: ColumnHint.TraceDurationTime, dir: OrderByDirection.DESC, default: true },
    ];

    lastTable.current = table;
    appliedDefaultFilters.current = true;
    builderOptionsDispatch(setOptions({
      filters: defaultFilters,
      orderBy: defaultOrderBy,
    }));
  }, [table, isTraceIdMode, builderOptionsDispatch]);
};
