import { DataSourceSettings, KeyValue } from "@grafana/data";
import { defaultLogsTable, defaultTraceTable } from "otel";
import { useEffect, useRef } from "react";
import { GreptimeConfig, GreptimeHttpHeader, GreptimeSecureConfig, GreptimeTracesConfig, Protocol } from "types/config";
import { TimeUnit } from "types/queryBuilder";
import { pluginVersion } from "utils/version";

/**
 * Handles saving HTTP headers to Grafana config.
 * 
 * All header keys go to the unsecure config.
 * If the header is marked as secure, its value goes to the
 * secure json config where it is hidden.
 */
export const onHttpHeadersChange = (headers: GreptimeHttpHeader[], options: DataSourceSettings<GreptimeConfig, GreptimeSecureConfig>, onOptionsChange: (opts: DataSourceSettings<GreptimeConfig, GreptimeSecureConfig>) => void) => {
  const httpHeaders: GreptimeHttpHeader[] = [];
  const secureHttpHeaderKeys: KeyValue<boolean> = {};
  const secureHttpHeaderValues: KeyValue<string> = {};

  for (let header of headers) {
    if (!header.name) {
      continue;
    }

    if (header.secure) {
      const key = `secureHttpHeaders.${header.name}`;
      secureHttpHeaderKeys[key] = true;

      if (header.value) {
        secureHttpHeaderValues[key] = header.value;
        header.value = '';
      }
    }

    httpHeaders.push(header);
  }

  const currentSecureJsonFields: KeyValue<boolean> = { ...options.secureJsonFields };
  for (let key in currentSecureJsonFields) {
    if (!secureHttpHeaderKeys[key] && key.startsWith('secureHttpHeaders.')) {
      // Remove key from secureJsonData when it is no longer present in header config
      secureHttpHeaderKeys[key] = false;
      secureHttpHeaderValues[key] = '';
    }
  }

  onOptionsChange({
    ...options,
    jsonData: {
      ...options.jsonData,
      httpHeaders
    },
    secureJsonFields: {
      ...options.secureJsonFields,
      ...secureHttpHeaderKeys
    },
    secureJsonData: {
      ...options.secureJsonData,
      ...secureHttpHeaderValues
    },
  });
}

const defaultTraceConfig: GreptimeTracesConfig = {
  traceIdColumn: 'trace_id',
  spanIdColumn: 'span_id',
  operationNameColumn: 'span_name',
  parentSpanIdColumn: 'parent_span_id',
  serviceNameColumn: 'service_name',
  durationColumn: 'duration_nano',
  durationUnit: TimeUnit.Nanoseconds,
  startTimeColumn: 'timestamp',
  tagsColumn: 'span_attributes',
  serviceTagsColumn: 'resource_attributes',
  eventsColumnPrefix: 'span_events',
}

/**
 * Applies default settings and migrations to config options.
 */
export const useConfigDefaults = (options: DataSourceSettings<GreptimeConfig>, onOptionsChange: (opts: DataSourceSettings<GreptimeConfig>) => void) => {
  const appliedDefaults = useRef<boolean>(false);
  useEffect(() => {
    if (appliedDefaults.current) {
      return;
    }

    const jsonData = { ...options.jsonData };
    jsonData.version = pluginVersion; // Always overwrite version

    // v3 Migration

    const v3ServerField = (jsonData as any)['server'];
    if (v3ServerField && !jsonData.host) {
      jsonData.host = v3ServerField;
    }
    delete (jsonData as any)['server'];

    const v3TimeoutField = (jsonData as any)['timeout'];
    if (v3TimeoutField && !jsonData.dialTimeout) {
      jsonData.dialTimeout = v3TimeoutField;
    }
    delete (jsonData as any)['timeout'];

    // Defaults

    if (!jsonData.protocol) {
      jsonData.protocol = Protocol.Native;
    }

    if (!jsonData.logs || jsonData.logs.defaultTable === undefined) {
      jsonData.logs = {
        ...jsonData.logs,
        defaultTable: defaultLogsTable,
        traceIdColumn: jsonData.logs?.traceIdColumn || 'trace_id',
        selectContextColumns: true,
        contextColumns: []
      };
    }

    if (!jsonData.traces || jsonData.traces.defaultTable === undefined) {
      jsonData.traces = {
        ...jsonData.traces,
        ...defaultTraceConfig,
        defaultTable: defaultTraceTable
      };
    } else {
      // Backfill attribute columns for configs created before these defaults existed
      jsonData.traces = {
        ...jsonData.traces,
        tagsColumn: jsonData.traces.tagsColumn ?? defaultTraceConfig.tagsColumn,
        serviceTagsColumn: jsonData.traces.serviceTagsColumn ?? defaultTraceConfig.serviceTagsColumn,
        eventsColumnPrefix: jsonData.traces.eventsColumnPrefix ?? defaultTraceConfig.eventsColumnPrefix,
      };
    }

    onOptionsChange({
      ...options,
      jsonData,
    });
    appliedDefaults.current = true;
  }, [options, onOptionsChange]);
}
