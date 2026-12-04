import {
  arrayToDataFrame,
  CoreApp,
  DataQueryRequest,
  DataQueryResponse,
  SupplementaryQueryType,
  TimeRange,
  TypedVariableModel,
  toDataFrame,
} from '@grafana/data';
import { Observable, of } from 'rxjs';
import { mockDatasource } from '__mocks__/datasource';
import { GreptimeBuilderQuery, GreptimeQuery, GreptimeSqlQuery, EditorType } from 'types/sql';
import { ColumnHint, QueryType, BuilderMode, QueryBuilderOptions} from 'types/queryBuilder';
import { cloneDeep } from 'lodash';
import { Datasource } from './GreptimeDatasource';
import * as logs from './logs';

jest.mock('./logs', () => ({
  getTimeFieldRoundingClause: jest.fn(),
  getIntervalInfo: jest.fn(),
  queryLogsVolume: jest.fn(),
  TIME_FIELD_ALIAS: jest.requireActual('./logs').TIME_FIELD_ALIAS,
  DEFAULT_LOGS_ALIAS: jest.requireActual('./logs').DEFAULT_LOGS_ALIAS,
  LOG_LEVEL_TO_IN_CLAUSE: jest.requireActual('./logs').LOG_LEVEL_TO_IN_CLAUSE,
}));

interface InstanceConfig {
  queryResponse: {} | [];
}

const templateSrvMock = { replace: jest.fn(), getVariables: jest.fn(), getAdhocFilters: jest.fn() };
// noinspection JSUnusedGlobalSymbols
jest.mock('@grafana/runtime', () => ({
  ...(jest.requireActual('@grafana/runtime') as unknown as object),
  getTemplateSrv: () => templateSrvMock,
}));

const createInstance = ({ queryResponse }: Partial<InstanceConfig> = {}) => {
  const instance = cloneDeep(mockDatasource);
  jest.spyOn(instance, 'query').mockImplementation((_request) => of({ data: [toDataFrame(queryResponse ?? [])] }));
  return instance;
};

describe('GreptimeDatasource', () => {
  describe('metricFindQuery', () => {
    it('fetches values', async () => {
      const mockedValues = [1, 100];
      const queryResponse = {
        fields: [{ name: 'field', type: 'number', values: mockedValues }],
      };
      const expectedValues = mockedValues.map((v) => ({ text: v, value: v }));
      const values = await createInstance({ queryResponse }).metricFindQuery('mock', {});
      expect(values).toEqual(expectedValues);
    });

    it('fetches name/value pairs', async () => {
      const mockedIds = [1, 2];
      const mockedValues = [100, 200];
      const queryResponse = {
        fields: [
          { name: 'id', type: 'number', values: mockedIds },
          { name: 'values', type: 'number', values: mockedValues },
        ],
      };
      const expectedValues = mockedValues.map((v, i) => ({ text: v, value: mockedIds[i] }));
      const values = await createInstance({ queryResponse }).metricFindQuery('mock', {});
      expect(values).toEqual(expectedValues);
    });
  });

  describe('applyTemplateVariables', () => {
    it('interpolates', async () => {
      const rawSql = 'foo';
      const spyOnReplace = jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => rawSql);
      const query = { rawSql: 'select', editorType: EditorType.SQL } as GreptimeQuery;
      const val = createInstance({}).applyTemplateVariables(query, {});
      expect(spyOnReplace).toHaveBeenCalledWith('select', undefined, expect.any(Function));
      expect(val).toEqual({ rawSql, editorType: EditorType.SQL });
    });
    it('strips empty scopedVars before templateSrv.replace', async () => {
      const rawSql = 'SELECT DISTINCT "hostname" AS value';
      const spyOnReplace = jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => rawSql);
      const query = { rawSql: 'SELECT DISTINCT "$column" AS value', editorType: EditorType.SQL } as GreptimeQuery;
      createInstance({}).applyTemplateVariables(query, {
        column: { value: '', text: '' },
        table: { value: 'syslog', text: 'syslog' },
      });
      expect(spyOnReplace).toHaveBeenCalledWith(
        'SELECT DISTINCT "$column" AS value',
        { table: { value: 'syslog', text: 'syslog' } },
        expect.any(Function)
      );
    });
    it('should handle $__conditionalAll and not replace', async () => {
      const query = { rawSql: '$__conditionalAll(foo, $fieldVal)', editorType: EditorType.SQL } as GreptimeQuery;
      const vars = [{ current: { value: `'val1', 'val2'` }, name: 'fieldVal' }] as TypedVariableModel[];
      const spyOnReplace = jest.spyOn(templateSrvMock, 'replace').mockImplementation((x) => x);
      const spyOnGetVars = jest.spyOn(templateSrvMock, 'getVariables').mockImplementation(() => vars);
      const val = createInstance({}).applyTemplateVariables(query, {});
      expect(spyOnReplace).toHaveBeenCalled();
      expect(spyOnGetVars).toHaveBeenCalled();
      expect(val).toEqual({ rawSql: `foo`, editorType: EditorType.SQL });
    });
    it('should handle $__conditionalAll and replace', async () => {
      const query = { rawSql: '$__conditionalAll(foo, $fieldVal)', editorType: EditorType.SQL } as GreptimeQuery;
      const vars = [{ current: { value: '$__all' }, name: 'fieldVal' }] as TypedVariableModel[];
      const spyOnReplace = jest.spyOn(templateSrvMock, 'replace').mockImplementation((x) => x);
      const spyOnGetVars = jest.spyOn(templateSrvMock, 'getVariables').mockImplementation(() => vars);
      const val = createInstance({}).applyTemplateVariables(query, {});
      expect(spyOnReplace).toHaveBeenCalled();
      expect(spyOnGetVars).toHaveBeenCalled();
      expect(val).toEqual({ rawSql: `1=1`, editorType: EditorType.SQL });
    });
  });

  describe('Tag Keys', () => {
    it('should Fetch Default Tags When No Second AdHoc Variable', async () => {
      const spyOnReplace = jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => '$clickhouse_adhoc_query');
      const ds = cloneDeep(mockDatasource);
      const frame = arrayToDataFrame([{ name: 'foo', type: 'string', table: 'table' }]);
      jest.spyOn(ds, 'getDefaultDatabase').mockImplementation(() => undefined!); // Disable default DB
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((_request) => of({ data: [frame] }));

      const keys = await ds.getTagKeys();
      expect(spyOnReplace).toHaveBeenCalled();
      const expected = {
        rawSql:
          'SELECT column_name AS name, greptime_data_type AS type, table_name AS table FROM INFORMATION_SCHEMA.COLUMNS',
      };

      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({ targets: expect.arrayContaining([expect.objectContaining(expected)]) })
      );

      expect(keys).toEqual([{ text: 'table.foo' }]);
    });

    it('should Fetch Tags With Default Database', async () => {
      const spyOnReplace = jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => '$clickhouse_adhoc_query');
      const frame = arrayToDataFrame([{ name: 'foo', type: 'string', table: 'table' }]);
      const ds = cloneDeep(mockDatasource);
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((_request) => of({ data: [frame] }));

      const keys = await ds.getTagKeys();
      expect(spyOnReplace).toHaveBeenCalled();
      const expected = {
        rawSql:
          "SELECT column_name AS name, greptime_data_type AS type, table_name AS table FROM INFORMATION_SCHEMA.COLUMNS WHERE table_schema IN ('foo')",
      };

      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({ targets: expect.arrayContaining([expect.objectContaining(expected)]) })
      );

      expect(keys).toEqual([{ text: 'table.foo' }]);
    });

    it('should Fetch Tags From Query', async () => {
      const spyOnReplace = jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => 'select name from foo');
      const frame = arrayToDataFrame([{ name: 'foo' }]);
      const ds = cloneDeep(mockDatasource);
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((_request) => of({ data: [frame] }));

      const keys = await ds.getTagKeys();
      expect(spyOnReplace).toHaveBeenCalled();
      const expected = { rawSql: 'select name from foo' };

      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({ targets: expect.arrayContaining([expect.objectContaining(expected)]) })
      );

      expect(keys).toEqual([{ text: 'name' }]);
    });



  });

  describe('Tag Values', () => {
    it('should Fetch Tag Values from Schema', async () => {
      const spyOnReplace = jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => '$clickhouse_adhoc_query');
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.defaultDatabase = undefined;
      const frame = arrayToDataFrame([{ bar: 'foo' }]);
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((_request) => of({ data: [frame] }));
      const values = await ds.getTagValues({ key: 'foo.bar' });
      expect(spyOnReplace).toHaveBeenCalled();
      const expected = { rawSql: 'SELECT DISTINCT "bar" FROM "public"."foo" LIMIT 1000' };

      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({ targets: expect.arrayContaining([expect.objectContaining(expected)]) })
      );

      expect(values).toEqual([{ text: 'foo' }]);
    });

    it('should Fetch Tag Values from Query', async () => {
      const spyOnReplace = jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => 'select name from bar');
      const ds = cloneDeep(mockDatasource);
      const frame = arrayToDataFrame([{ name: 'foo' }]);
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((_request) => of({ data: [frame] }));
      const values = await ds.getTagValues({ key: 'name' });
      expect(spyOnReplace).toHaveBeenCalled();
      const expected = { rawSql: 'select name from bar' };

      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({ targets: expect.arrayContaining([expect.objectContaining(expected)]) })
      );

      expect(values).toEqual([{ text: 'foo' }]);
    });
  });

  describe('Conditional All', () => {
    it('should replace $__conditionalAll with 1=1 when all is selected', async () => {
      const rawSql = 'select stuff from table where $__conditionalAll(fieldVal in ($fieldVal), $fieldVal);';
      const val = createInstance({}).applyConditionalAll(rawSql, [
        { name: 'fieldVal', current: { value: '$__all' } } as any,
      ]);
      expect(val).toEqual('select stuff from table where 1=1;');
    });
    it('should replace $__conditionalAll with arg when anything else is selected', async () => {
      const rawSql = 'select stuff from table where $__conditionalAll(fieldVal in ($fieldVal), $fieldVal);';
      const val = createInstance({}).applyConditionalAll(rawSql, [
        { name: 'fieldVal', current: { value: `'val1', 'val2'` } } as any,
      ]);
      expect(val).toEqual(`select stuff from table where fieldVal in ($fieldVal);`);
    });
    it('should replace all $__conditionalAll', async () => {
      const rawSql =
        'select stuff from table where $__conditionalAll(fieldVal in ($fieldVal), $fieldVal) and $__conditionalAll(fieldVal in ($fieldVal2), $fieldVal2);';
      const val = createInstance({}).applyConditionalAll(rawSql, [
        { name: 'fieldVal', current: { value: `'val1', 'val2'` } } as any,
        { name: 'fieldVal2', current: { value: '$__all' } } as any,
      ]);
      expect(val).toEqual(`select stuff from table where fieldVal in ($fieldVal) and 1=1;`);
    });
  });

  describe('getDefaultTraceColumns', () => {
    it('maps only configured trace columns (no OTel attribute fallback)', () => {
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.traces = {
        traceIdColumn: 'trace_id',
        spanIdColumn: 'span_id',
        serviceNameColumn: 'service_name',
      } as any;

      const columns = ds.getDefaultTraceColumns();
      expect(columns.get(ColumnHint.TraceId)).toBe('trace_id');
      expect(columns.get(ColumnHint.TraceSpanId)).toBe('span_id');
      expect(columns.get(ColumnHint.TraceServiceName)).toBe('service_name');
      // Unset attribute columns must not be guessed from OTel names.
      expect(columns.has(ColumnHint.TraceTags)).toBe(false);
      expect(columns.has(ColumnHint.TraceServiceTags)).toBe(false);
      expect(columns.has(ColumnHint.TraceEventsPrefix)).toBe(false);
    });

    it('maps attribute columns when configured', () => {
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.traces = {
        traceIdColumn: 'trace_id',
        tagsColumn: 'span_attributes',
        serviceTagsColumn: 'resource_attributes',
        eventsColumnPrefix: 'span_events',
      } as any;

      const columns = ds.getDefaultTraceColumns();
      expect(columns.get(ColumnHint.TraceTags)).toBe('span_attributes');
      expect(columns.get(ColumnHint.TraceServiceTags)).toBe('resource_attributes');
      expect(columns.get(ColumnHint.TraceEventsPrefix)).toBe('span_events');
    });

    it('returns an empty map when trace settings are absent', () => {
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.traces = undefined;
      expect(ds.getDefaultTraceColumns().size).toBe(0);
    });
  });

  describe('fetchPathsForJSONColumns', () => {
    it('samples the JSON column with LIMIT when database and table are provided', async () => {
      const ds = cloneDeep(mockDatasource);
      const frame = arrayToDataFrame([{ jsonCol: JSON.stringify({ 'a.b.c': 1 }) }]);
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((_request) => of({ data: [frame] }));
      await ds.fetchPathsForJSONColumns('db_name', 'table_name', 'jsonCol');
      const expected = { rawSql: 'SELECT "jsonCol" FROM "db_name"."table_name" LIMIT 200' };

      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({ targets: expect.arrayContaining([expect.objectContaining(expected)]) })
      );
    });

    it('samples when only table name is provided', async () => {
      const ds = cloneDeep(mockDatasource);
      const frame = arrayToDataFrame([{ jsonCol: '{}' }]);
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((_request) => of({ data: [frame] }));
      await ds.fetchPathsForJSONColumns('', 'table_name', 'jsonCol');
      const expected = { rawSql: 'SELECT "jsonCol" FROM "table_name" LIMIT 200' };

      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({ targets: expect.arrayContaining([expect.objectContaining(expected)]) })
      );
    });

    it('quotes table names that contain a dot', async () => {
      const ds = cloneDeep(mockDatasource);
      const frame = arrayToDataFrame([{ jsonCol: '{}' }]);
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((_request) => of({ data: [frame] }));
      await ds.fetchPathsForJSONColumns('', 'table.name', 'jsonCol');
      const expected = { rawSql: 'SELECT "jsonCol" FROM "table.name" LIMIT 200' };

      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({ targets: expect.arrayContaining([expect.objectContaining(expected)]) })
      );
    });

    it('returns jsonPath suggestions from sampled objects', async () => {
      const ds = cloneDeep(mockDatasource);
      const frame = arrayToDataFrame([
        { jsonCol: JSON.stringify({ 'a.b.c': 1, 'a.b.d': 'x', 'a.b.e': true }) },
      ]);
      jest.spyOn(ds, 'query').mockImplementation((_request) => of({ data: [frame] }));

      const jsonColumns = await ds.fetchPathsForJSONColumns('db_name', 'table_name', 'jsonCol');
      expect(jsonColumns).toMatchObject([
        { name: 'jsonCol.a.b.c', label: 'jsonCol.a.b.c', type: 'Int64', jsonPath: { column: 'jsonCol', key: 'a.b.c' } },
        { name: 'jsonCol.a.b.d', label: 'jsonCol.a.b.d', type: 'String', jsonPath: { column: 'jsonCol', key: 'a.b.d' } },
        { name: 'jsonCol.a.b.e', label: 'jsonCol.a.b.e', type: 'Boolean', jsonPath: { column: 'jsonCol', key: 'a.b.e' } },
      ]);
    });

    it('returns empty list when sampling fails', async () => {
      const ds = cloneDeep(mockDatasource);
      jest.spyOn(ds, 'query').mockImplementation(() => {
        throw new Error('boom');
      });
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      await expect(ds.fetchPathsForJSONColumns('db', 't', 'jsonCol')).resolves.toEqual([]);
      warn.mockRestore();
    });
  });

  describe('fetchColumnsFromTable', () => {
    it('only samples Json2 columns for key suggestions', async () => {
      const ds = cloneDeep(mockDatasource);
      const frame = arrayToDataFrame([
        { name: 'span_attributes', type: 'Json2', table: 'table' },
        { name: 'span_events', type: 'Json', table: 'table' },
        { name: 'other', type: 'String', table: 'table' },
      ]);
      jest.spyOn(ds, 'query').mockImplementation((_request) => of({ data: [frame] }));
      const sample = jest.spyOn(ds, 'fetchPathsForJSONColumns').mockResolvedValue([]);

      await ds.fetchColumnsFromTable('db_name', 'table_name');

      // Plain Json columns do not support column."key" syntax, so only Json2 is sampled.
      expect(sample).toHaveBeenCalledTimes(1);
      expect(sample).toHaveBeenCalledWith('db_name', 'table_name', 'span_attributes');
    });

    it('sends a correct query when database and table names are provided', async () => {
      const ds = cloneDeep(mockDatasource);
      const frame = arrayToDataFrame([{ name: 'foo', type: 'string', table: 'table' }]);
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((_request) => of({ data: [frame] }));
      await ds.fetchColumnsFromTable('db_name', 'table_name');
      const expected = { rawSql: 'DESC TABLE "db_name"."table_name"' };

      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({ targets: expect.arrayContaining([expect.objectContaining(expected)]) })
      );
    });

    it('sends a correct query when only table name is provided', async () => {
      const ds = cloneDeep(mockDatasource);
      const frame = arrayToDataFrame([{ name: 'foo', type: 'string', table: 'table' }]);
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((_request) => of({ data: [frame] }));
      await ds.fetchColumnsFromTable('', 'table_name');
      const expected = { rawSql: 'DESC TABLE "table_name"' };

      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({ targets: expect.arrayContaining([expect.objectContaining(expected)]) })
      );
    });

    it('sends a correct query when table name contains a dot', async () => {
      const ds = cloneDeep(mockDatasource);
      const frame = arrayToDataFrame([{ name: 'foo', type: 'string', table: 'table' }]);
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((_) => of({ data: [frame] }));

      await ds.fetchColumnsFromTable('', 'table.name');
      const expected = { rawSql: 'DESC TABLE "table.name"' };

      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({ targets: expect.arrayContaining([expect.objectContaining(expected)]) })
      );
    });
  });

  describe('fetchColumnsFromAliasTable', () => {
    it('sends a correct query when full table name is provided', async () => {
      const ds = cloneDeep(mockDatasource);
      const frame = arrayToDataFrame([{ name: 'foo', type: 'string', table: 'table' }]);
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((_request) => of({ data: [frame] }));
      await ds.fetchColumnsFromAliasTable('"db_name"."table_name"');
      const expected = { rawSql: 'SELECT alias, select, "type" FROM "db_name"."table_name"' };

      expect(spyOnQuery).toHaveBeenCalledWith(
          expect.objectContaining({ targets: expect.arrayContaining([expect.objectContaining(expected)]) })
      );
    });
  });

  describe('getAliasTable', () => {
    it('returns the matching table alias', async () => {
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.aliasTables = [{
        targetDatabase: 'db_name',
        targetTable: 'table_name',
        aliasDatabase: 'alias_db',
        aliasTable: 'alias_table'
      }];
      const result = ds.getAliasTable('db_name', 'table_name');
      const expected = '"alias_db"."alias_table"';

      expect(result).toBe(expected);
    });

    it('returns null when no alias matches found', async () => {
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.aliasTables = [{
        targetDatabase: 'db_name',
        targetTable: 'table_name',
        aliasDatabase: 'alias_db',
        aliasTable: 'alias_table'
      }];
      const result = ds.getAliasTable('other_db', 'other_table');
      expect(result).toBeNull();
    });
  });

  describe('query', () => {
   
  });

  describe('SupplementaryQueriesSupport', () => {
    const query: GreptimeBuilderQuery = {
      pluginVersion: '',
      refId: '42',
      editorType: EditorType.Builder,
      rawSql: 'SELECT * FROM system.numbers LIMIT 1',
      builderOptions: {
        database: 'default',
        table: 'logs',
        queryType: QueryType.Logs,
        mode: BuilderMode.List,
        columns: [
          { name: 'created_at', hint: ColumnHint.Time },
          { name: 'level', hint: ColumnHint.LogLevel },
        ]
      },
    };
    const request: DataQueryRequest<GreptimeQuery> = {
      app: CoreApp.Explore,
      interval: '1s',
      intervalMs: 1000,
      range: {} as TimeRange,
      requestId: '',
      scopedVars: {
        __interval_ms: {
          text: '',
          value: 60001,
        },
      },
      startTime: 0,
      targets: [],
      timezone: '',
    };

    let datasource: Datasource;
    beforeEach(() => {
      datasource = cloneDeep(mockDatasource);
    });

    describe('getSupplementaryLogsVolumeQuery', () => {
      it('should return undefined if any of the conditions are not met', async () => {
        [QueryType.Table, QueryType.TimeSeries, QueryType.Traces].forEach(queryType => {
          expect(
            datasource.getSupplementaryLogsVolumeQuery(request, {
              ...query,
              builderOptions: {
                ...query.builderOptions,
                queryType
              }
            })
          ).toBeUndefined();
        });
        [BuilderMode.Aggregate, BuilderMode.Trend].forEach((mode) => {
          expect(
            datasource.getSupplementaryLogsVolumeQuery(request, {
              ...query,
              builderOptions: {
                ...query.builderOptions,
                mode
              },
            })
          ).toBeUndefined();
        });
        expect(
          datasource.getSupplementaryLogsVolumeQuery(request, {
            ...query,
            editorType: EditorType.SQL,
            queryType: undefined
          })
        ).toBeUndefined();
        expect(
          datasource.getSupplementaryLogsVolumeQuery(request, {
            ...query,
            builderOptions: {
              ...query.builderOptions,
              database: '',
            },
          })
        ).toBeUndefined();
        expect(
          datasource.getSupplementaryLogsVolumeQuery(request, {
            ...query,
            builderOptions: {
              ...query.builderOptions,
              table: '',
            },
          })
        ).toBeUndefined();
        expect(
          datasource.getSupplementaryLogsVolumeQuery(request, {
            ...query,
            builderOptions: {
              ...query.builderOptions,
              columns: query.builderOptions.columns?.filter(c => c.hint !== ColumnHint.Time)
            } as QueryBuilderOptions,
          })
        ).toBeUndefined();
      });

      it('should render a basic query if we have no log level field set', async () => {
        jest
          .spyOn(logs, 'getTimeFieldRoundingClause')
          .mockReturnValue('toStartOfInterval("created_at", INTERVAL 1 DAY)');
        const result = datasource.getSupplementaryLogsVolumeQuery(request, {
          ...query,
          builderOptions: {
            ...query.builderOptions,
            columns: query.builderOptions.columns?.filter(c => c.hint !== ColumnHint.LogLevel)
          } as QueryBuilderOptions,
        });
        expect(result?.rawSql).toEqual(
          'SELECT toStartOfInterval("created_at", INTERVAL 1 DAY) as "time", count(*) as logs ' +
            'FROM "default"."logs" ' +
            'GROUP BY toStartOfInterval(\"created_at\", INTERVAL 1 DAY) ' +
            'ORDER BY time ASC'
        );
      });

     
    });

    describe('getDataProvider', () => {
      it('should not support LogsSample yet', async () => {
        expect(datasource.getDataProvider(SupplementaryQueryType.LogsSample, {} as any)).toBeUndefined();
      });

      it('should do nothing if there are no supplementary queries for targets', async () => {
        jest.spyOn(Datasource.prototype, 'getSupplementaryLogsVolumeQuery').mockReturnValue(undefined);
        jest.spyOn(logs, 'getIntervalInfo').mockReturnValue({ interval: '1d' });
        expect(
          datasource.getDataProvider(SupplementaryQueryType.LogsVolume, {
            scopedVars: {
              __interval: {},
            },
            targets: ['foo', 'bar'],
          } as any)
        ).toBeUndefined();
      });

      it('should call logVolumeQuery if there are supplementary log volume queries for targets', async () => {
        const range = ['from', 'to'];
        const supplementaryQuery = {
          rawSql: 'supplementaryQuery',
        } as GreptimeSqlQuery;
        jest.spyOn(Datasource.prototype, 'getSupplementaryLogsVolumeQuery').mockReturnValue(supplementaryQuery);
        jest.spyOn(logs, 'getIntervalInfo').mockReturnValue({ interval: '1d' });
        const queryLogsVolumeSpy = jest
          .spyOn(logs, 'queryLogsVolume')
          .mockReturnValue('queryLogsVolumeResponse' as unknown as Observable<DataQueryResponse>);
        expect(
          datasource.getDataProvider(SupplementaryQueryType.LogsVolume, {
            scopedVars: {
              __interval: {},
            },
            targets: ['initialTarget'],
            range,
          } as any)
        ).toEqual('queryLogsVolumeResponse');
        expect(queryLogsVolumeSpy).toBeCalledTimes(1);
        expect(queryLogsVolumeSpy).toHaveBeenLastCalledWith(
          datasource,
          {
            hideFromInspector: true,
            interval: '1d',
            scopedVars: {
              __interval: {
                text: '1d',
                value: '1d',
              },
            },
            targets: [supplementaryQuery],
            range,
          },
          { range, targets: ['initialTarget'] }
        );
      });
    });
  });
});
