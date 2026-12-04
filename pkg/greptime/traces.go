package greptime

import (
	"encoding/json"
	"fmt"
	"math"
	"sort"
	"strings"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/data"
)

// Column hints mirrored from src/types/queryBuilder.ts ColumnHint.
const (
	hintTraceID           = "trace_id"
	hintTraceSpanID       = "trace_span_id"
	hintTraceParentSpanID = "trace_parent_span_id"
	hintTraceServiceName  = "trace_service_name"
	hintTraceOperation    = "trace_operation_name"
	hintTime              = "time"
	hintTraceDuration     = "trace_duration_time"
	hintTraceTags         = "trace_tags"
	hintTraceServiceTags  = "trace_service_tags"
	hintTraceStatusCode   = "trace_status_code"
	hintTraceEventsPrefix = "trace_events_prefix"
)

// TransformTraceDetailFrames reshapes long SQL frames into Grafana Trace panel frames.
// Mirrors src/greptimedb transformDataFrameToTraceDetails:
//   - maps core columns (via Grafana aliases or builder column hints)
//   - folds flattened v1 attribute columns (span_attributes.*) into tags / serviceTags
//   - unpacks greptime_trace_v2 JSON2 columns (span_attributes / resource_attributes /
//     scope_attributes) into individual tags with OTel attribute keys
//   - unpacks span_events into Grafana Trace panel "logs"
func TransformTraceDetailFrames(frames []*data.Frame, columns []BuilderColumn, durationUnit string) []*data.Frame {
	out := make([]*data.Frame, 0, len(frames))
	for _, frame := range frames {
		if transformed := TransformTraceDetailFrame(frame, columns, durationUnit); transformed != nil {
			out = append(out, transformed)
		}
	}
	return out
}

// TransformTraceDetailFrame converts one long frame into a Trace Details frame.
func TransformTraceDetailFrame(frame *data.Frame, columns []BuilderColumn, durationUnit string) *data.Frame {
	if frame == nil || len(frame.Fields) == 0 || frame.Rows() == 0 {
		return nil
	}

	fieldByName := map[string]*data.Field{}
	for _, f := range frame.Fields {
		fieldByName[strings.ToLower(f.Name)] = f
	}

	// Attribute families follow Query Builder hints when columns are mapped
	// (clearing Tags / Service Tags / Events hides them). Raw SQL has no builder
	// columns, so fall back to discovering OTel attribute columns from the frame.
	rawSQL := len(columns) == 0
	tagNames := expandHintedAttributeColumns(fieldByName, columnNamesByHint(columns, hintTraceTags))
	serviceTagNames := expandHintedAttributeColumns(fieldByName, columnNamesByHint(columns, hintTraceServiceTags))
	if rawSQL {
		tagNames = autoDiscoverAttributeColumns(fieldByName, "span_attributes")
		serviceTagNames = autoDiscoverAttributeColumns(fieldByName, "resource_attributes")
	}
	hasTagHints := len(tagNames) > 0

	// Core identity fields: builder hint wins; Grafana/OTel aliases are fallback
	// so partial configs and SELECT * still produce a waterfall.
	traceIDField := findTraceField(fieldByName, columns, hintTraceID, "traceID", "trace_id")
	spanIDField := findTraceField(fieldByName, columns, hintTraceSpanID, "spanID", "span_id")
	parentField := findTraceField(fieldByName, columns, hintTraceParentSpanID, "parentSpanID", "parent_span_id")
	serviceField := findTraceField(fieldByName, columns, hintTraceServiceName, "serviceName", "service_name")
	opField := findTraceField(fieldByName, columns, hintTraceOperation, "operationName", "span_name", "operation_name")
	startField := findTraceField(fieldByName, columns, hintTime, "startTime", "timestamp", "ts_ms")
	durationField := findTraceField(fieldByName, columns, hintTraceDuration, "duration", "duration_nano", "dur_ms")
	statusField := findTraceField(fieldByName, columns, hintTraceStatusCode, "statusCode", "span_status_code")

	// Prefer already-assembled tags/serviceTags when SQL provided them.
	existingTags := fieldByName["tags"]
	existingServiceTags := fieldByName["servicetags"]

	rowCount := frame.Rows()
	traceIDs := make([]*string, rowCount)
	spanIDs := make([]*string, rowCount)
	parentIDs := make([]*string, rowCount)
	serviceNames := make([]*string, rowCount)
	operationNames := make([]*string, rowCount)
	startTimes := make([]time.Time, rowCount)
	durations := make([]*float64, rowCount)
	statusCodes := make([]*float64, rowCount)
	tagsJSON := make([]json.RawMessage, rowCount)
	serviceTagsJSON := make([]json.RawMessage, rowCount)
	logsJSON := make([]json.RawMessage, rowCount)

	eventsField := findFieldByHint(fieldByName, columns, hintTraceEventsPrefix)
	if eventsField == nil && rawSQL {
		eventsField = fieldByName["span_events"]
	}

	durationIsAlreadyMs := durationField != nil && strings.EqualFold(durationField.Name, "duration")
	durationIsMsAlias := durationField != nil && strings.EqualFold(durationField.Name, "dur_ms")

	for row := 0; row < rowCount; row++ {
		traceIDs[row] = strPtr(stringAt(traceIDField, row))
		spanIDs[row] = strPtr(stringAt(spanIDField, row))
		parentIDs[row] = strPtr(stringAt(parentField, row))

		svc := stringAt(serviceField, row)
		if svc == "" {
			svc = "unknown"
		}
		serviceNames[row] = &svc

		op := stringAt(opField, row)
		if op == "" {
			op = "unknown"
		}
		operationNames[row] = &op

		startTimes[row] = startTimeAt(startField, row)
		durations[row] = durationMsAt(durationField, row, durationUnit, durationIsAlreadyMs || durationIsMsAlias)

		if statusField != nil {
			statusCodes[row] = statusCodeAt(statusField, row)
		}

		if existingTags != nil {
			tagsJSON[row] = rawJSONAt(existingTags, row)
		} else {
			tags := collectAttributeKeyValues(fieldByName, tagNames, row)
			// OTel scope attrs fold into span tags only when Tags Column is mapped.
			if hasTagHints {
				tags = append(tags, unpackJSONObjectField(fieldByName, "scope_attributes", row)...)
			}
			tagsJSON[row] = marshalKeyValues(tags)
		}
		if existingServiceTags != nil {
			serviceTagsJSON[row] = rawJSONAt(existingServiceTags, row)
		} else {
			serviceTagsJSON[row] = marshalKeyValues(collectAttributeKeyValues(fieldByName, serviceTagNames, row))
		}

		logsJSON[row] = parseSpanEventsLogs(valueAt(eventsField, row))
	}

	fields := []*data.Field{
		data.NewField("traceID", nil, traceIDs),
		data.NewField("spanID", nil, spanIDs),
		data.NewField("parentSpanID", nil, parentIDs),
		data.NewField("operationName", nil, operationNames),
		data.NewField("serviceName", nil, serviceNames),
		data.NewField("startTime", nil, startTimes),
		data.NewField("duration", nil, durations),
	}
	for _, f := range fields {
		f.SetConfig(&data.FieldConfig{})
	}
	fields[6].SetConfig(&data.FieldConfig{Unit: "ms"})

	if statusField != nil {
		sc := data.NewField("statusCode", nil, statusCodes)
		sc.SetConfig(&data.FieldConfig{})
		fields = append(fields, sc)
	}

	tagsField := data.NewField("tags", nil, tagsJSON)
	tagsField.SetConfig(&data.FieldConfig{})
	serviceTagsField := data.NewField("serviceTags", nil, serviceTagsJSON)
	serviceTagsField.SetConfig(&data.FieldConfig{})
	logsField := data.NewField("logs", nil, logsJSON)
	logsField.SetConfig(&data.FieldConfig{})
	fields = append(fields, tagsField, serviceTagsField, logsField)

	out := data.NewFrame("Trace Details", fields...)
	out.RefID = frame.RefID
	if out.RefID == "" {
		out.RefID = "Trace ID"
	}
	out.Meta = &data.FrameMeta{
		PreferredVisualization: data.VisTypeTrace,
	}
	return out
}

func columnNamesByHint(columns []BuilderColumn, hint string) []string {
	var names []string
	for _, c := range columns {
		if c.Hint == hint && c.Name != "" {
			names = append(names, c.Name)
		}
	}
	return names
}

// findTraceField prefers Query Builder column hints, then falls back to aliases
// (Grafana names / OTel defaults) when that hint is unset.
func findTraceField(fieldByName map[string]*data.Field, columns []BuilderColumn, hint string, aliases ...string) *data.Field {
	if f := findFieldByHint(fieldByName, columns, hint); f != nil {
		return f
	}
	for _, alias := range aliases {
		if f := fieldByName[strings.ToLower(alias)]; f != nil {
			return f
		}
	}
	return nil
}

// findFieldByHint resolves a frame field only from builder column hints.
func findFieldByHint(fieldByName map[string]*data.Field, columns []BuilderColumn, hint string) *data.Field {
	for _, c := range columns {
		if c.Hint == hint && c.Name != "" {
			if f := fieldByName[strings.ToLower(c.Name)]; f != nil {
				return f
			}
		}
	}
	return nil
}

// expandHintedAttributeColumns keeps configured attribute columns and, for each
// hint like "span_attributes", also includes flattened children "span_attributes.*".
func expandHintedAttributeColumns(fieldByName map[string]*data.Field, hinted []string) []string {
	if len(hinted) == 0 {
		return nil
	}
	known := make(map[string]bool, len(hinted))
	out := make([]string, 0, len(hinted))
	for _, name := range hinted {
		lower := strings.ToLower(name)
		if known[lower] {
			continue
		}
		known[lower] = true
		out = append(out, name)
	}
	var discovered []string
	for name := range fieldByName {
		lower := strings.ToLower(name)
		if known[lower] {
			continue
		}
		for _, hintName := range hinted {
			prefix := strings.ToLower(hintName) + "."
			if strings.HasPrefix(lower, prefix) {
				discovered = append(discovered, name)
				known[lower] = true
				break
			}
		}
	}
	sort.Strings(discovered)
	return append(out, discovered...)
}

// autoDiscoverAttributeColumns returns the exact OTel attribute column (when the
// frame has it) plus flattened children. Used for raw SQL without builder hints.
func autoDiscoverAttributeColumns(fieldByName map[string]*data.Field, root string) []string {
	rootLower := strings.ToLower(root)
	var out []string
	if f, ok := fieldByName[rootLower]; ok && f != nil {
		out = append(out, f.Name)
	}
	var children []string
	for lower, f := range fieldByName {
		if f == nil {
			continue
		}
		if strings.HasPrefix(lower, rootLower+".") {
			children = append(children, f.Name)
		}
	}
	sort.Strings(children)
	return append(out, children...)
}

// collectAttributeKeyValues builds Grafana tag pairs from builder-mapped columns.
// JSON/JSON2 object columns are unpacked; scalar/flattened columns become one tag each.
func collectAttributeKeyValues(fieldByName map[string]*data.Field, names []string, row int) []map[string]any {
	out := make([]map[string]any, 0, len(names))
	for _, name := range names {
		if unpacked := unpackJSONObjectField(fieldByName, name, row); len(unpacked) > 0 {
			out = append(out, unpacked...)
			continue
		}
		f := fieldByName[strings.ToLower(name)]
		if f == nil {
			continue
		}
		v := valueAt(f, row)
		if v == nil {
			continue
		}
		// Skip empty JSON containers that failed to unpack as objects.
		if s, ok := v.(string); ok && (strings.TrimSpace(s) == "" || s == "{}" || s == "[]") {
			continue
		}
		out = append(out, map[string]any{"key": name, "value": v})
	}
	return out
}

func unpackJSONObjectField(fieldByName map[string]*data.Field, column string, row int) []map[string]any {
	f := fieldByName[strings.ToLower(column)]
	if f == nil {
		return nil
	}
	obj, ok := asJSONObject(valueAt(f, row))
	if !ok || len(obj) == 0 {
		return nil
	}
	keys := make([]string, 0, len(obj))
	for k := range obj {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	out := make([]map[string]any, 0, len(keys))
	for _, k := range keys {
		out = append(out, map[string]any{"key": k, "value": normalizeTagValue(obj[k])})
	}
	return out
}

func asJSONObject(v any) (map[string]any, bool) {
	if v == nil {
		return nil, false
	}
	switch t := v.(type) {
	case map[string]any:
		return t, true
	case json.RawMessage:
		return parseJSONObject([]byte(t))
	case []byte:
		return parseJSONObject(t)
	case string:
		if strings.TrimSpace(t) == "" {
			return nil, false
		}
		return parseJSONObject([]byte(t))
	default:
		// Last resort: marshal then parse (e.g. map[string]string from some drivers).
		raw, err := json.Marshal(t)
		if err != nil {
			return nil, false
		}
		return parseJSONObject(raw)
	}
}

func parseJSONObject(raw []byte) (map[string]any, bool) {
	var obj map[string]any
	if err := json.Unmarshal(raw, &obj); err != nil {
		return nil, false
	}
	return obj, true
}

func normalizeTagValue(v any) any {
	switch t := v.(type) {
	case nil:
		return nil
	case string, float64, bool:
		return t
	case json.Number:
		if i, err := t.Int64(); err == nil {
			return float64(i)
		}
		if f, err := t.Float64(); err == nil {
			return f
		}
		return t.String()
	default:
		raw, err := json.Marshal(t)
		if err != nil {
			return fmt.Sprint(t)
		}
		return string(raw)
	}
}

func marshalKeyValues(kvs []map[string]any) json.RawMessage {
	if kvs == nil {
		kvs = []map[string]any{}
	}
	raw, err := json.Marshal(kvs)
	if err != nil {
		return json.RawMessage("[]")
	}
	return raw
}

// parseSpanEventsLogs converts greptime_trace_v2 span_events JSON into Grafana
// Trace panel logs: [{ timestamp: ms, fields: [{ key, value }, ...] }, ...]
func parseSpanEventsLogs(value any) json.RawMessage {
	events := asJSONArray(value)
	if len(events) == 0 {
		return json.RawMessage("[]")
	}

	logs := make([]map[string]any, 0, len(events))
	for _, rawEvent := range events {
		event, ok := rawEvent.(map[string]any)
		if !ok {
			continue
		}

		fields := make([]map[string]any, 0)
		name, _ := event["name"].(string)
		// Grafana TraceView AccordianLogs prefers a top-level log.name for the
		// summary label; also keep "event" in fields (Jaeger-style).
		if name != "" {
			fields = append(fields, map[string]any{"key": "event", "value": name})
		}
		if attrs, ok := asJSONObject(event["attributes"]); ok {
			keys := make([]string, 0, len(attrs))
			for k := range attrs {
				keys = append(keys, k)
			}
			sort.Strings(keys)
			for _, k := range keys {
				fields = append(fields, map[string]any{"key": k, "value": normalizeTagValue(attrs[k])})
			}
		}

		logEntry := map[string]any{
			"timestamp": spanEventTimestampMs(event["time"]),
			"fields":    fields,
		}
		if name != "" {
			logEntry["name"] = name
		}
		logs = append(logs, logEntry)
	}

	return marshalKeyValues(logs)
}

func asJSONArray(v any) []any {
	if v == nil {
		return nil
	}
	switch t := v.(type) {
	case []any:
		return t
	case json.RawMessage:
		return parseJSONArray([]byte(t))
	case []byte:
		return parseJSONArray(t)
	case string:
		if strings.TrimSpace(t) == "" || t == "[]" {
			return nil
		}
		return parseJSONArray([]byte(t))
	default:
		raw, err := json.Marshal(t)
		if err != nil {
			return nil
		}
		return parseJSONArray(raw)
	}
}

func parseJSONArray(raw []byte) []any {
	var arr []any
	if err := json.Unmarshal(raw, &arr); err != nil {
		return nil
	}
	return arr
}

func spanEventTimestampMs(v any) int64 {
	if v == nil {
		return 0
	}
	switch t := v.(type) {
	case float64:
		// Heuristic: values that look like seconds vs ms vs ns.
		if t > 1e14 {
			return int64(t / 1e6)
		}
		if t > 1e11 {
			return int64(t)
		}
		return int64(t * 1000)
	case string:
		s := strings.TrimSpace(t)
		if s == "" {
			return 0
		}
		layouts := []string{
			"2006-01-02 15:04:05.999999-0700",
			"2006-01-02 15:04:05.999999Z07:00",
			time.RFC3339Nano,
			time.RFC3339,
			"2006-01-02 15:04:05.999999",
			"2006-01-02 15:04:05",
		}
		for _, layout := range layouts {
			if parsed, err := time.Parse(layout, s); err == nil {
				return parsed.UnixMilli()
			}
		}
		return 0
	case time.Time:
		return t.UnixMilli()
	default:
		return 0
	}
}

func rawJSONAt(field *data.Field, row int) json.RawMessage {
	if field == nil || row < 0 || row >= field.Len() {
		return json.RawMessage("[]")
	}
	v := field.At(row)
	switch t := v.(type) {
	case json.RawMessage:
		if len(t) == 0 {
			return json.RawMessage("[]")
		}
		return t
	case []byte:
		if len(t) == 0 {
			return json.RawMessage("[]")
		}
		return json.RawMessage(t)
	case string:
		if strings.TrimSpace(t) == "" {
			return json.RawMessage("[]")
		}
		return json.RawMessage(t)
	case *string:
		if t == nil || strings.TrimSpace(*t) == "" {
			return json.RawMessage("[]")
		}
		return json.RawMessage(*t)
	default:
		raw, err := json.Marshal(v)
		if err != nil {
			return json.RawMessage("[]")
		}
		return raw
	}
}

func valueAt(field *data.Field, row int) any {
	if field == nil || row < 0 || row >= field.Len() {
		return nil
	}
	v := field.At(row)
	if v == nil {
		return nil
	}
	switch t := v.(type) {
	case *string:
		if t == nil {
			return nil
		}
		return *t
	case *float64:
		if t == nil {
			return nil
		}
		return *t
	case *bool:
		if t == nil {
			return nil
		}
		return *t
	case *int64:
		if t == nil {
			return nil
		}
		return *t
	case time.Time:
		if t.IsZero() {
			return nil
		}
		return t
	case *time.Time:
		if t == nil || t.IsZero() {
			return nil
		}
		return *t
	default:
		return v
	}
}

func strPtr(s string) *string { return &s }

func startTimeAt(field *data.Field, row int) time.Time {
	if field == nil {
		return time.Time{}
	}
	// Prefer numeric epoch ms when the column is already startTime / ts_ms.
	lower := strings.ToLower(field.Name)
	if lower == "starttime" || lower == "ts_ms" {
		if ms, ok := numericAt(field, row); ok {
			return time.UnixMilli(int64(ms))
		}
	}
	return timeAt(field, row)
}

func durationMsAt(field *data.Field, row int, unit string, alreadyMs bool) *float64 {
	ms, ok := numericAt(field, row)
	if !ok {
		return nil
	}
	if alreadyMs {
		return &ms
	}
	switch strings.ToLower(unit) {
	case "seconds":
		v := ms * 1000
		return &v
	case "milliseconds", "ms":
		return &ms
	case "microseconds":
		v := math.Floor(ms * 0.001)
		return &v
	case "nanoseconds":
		v := math.Floor(ms * 0.000001)
		return &v
	default:
		// Greptime OTel stores duration_nano; convert when column name indicates ns.
		if field != nil && strings.Contains(strings.ToLower(field.Name), "nano") {
			v := math.Floor(ms * 0.000001)
			return &v
		}
		return &ms
	}
}

func statusCodeAt(field *data.Field, row int) *float64 {
	if field == nil {
		return nil
	}
	// Already numeric statusCode (0/2).
	if ms, ok := numericAt(field, row); ok && (field.Type() == data.FieldTypeFloat64 || field.Type() == data.FieldTypeNullableFloat64) {
		return &ms
	}
	s := strings.ToUpper(stringAt(field, row))
	var code float64
	if s == "ERROR" || s == "STATUS_CODE_ERROR" {
		code = 2
	}
	return &code
}

func numericAt(field *data.Field, row int) (float64, bool) {
	if field == nil || row < 0 || row >= field.Len() {
		return 0, false
	}
	v := field.At(row)
	switch t := v.(type) {
	case float64:
		return t, true
	case *float64:
		if t == nil {
			return 0, false
		}
		return *t, true
	case int64:
		return float64(t), true
	case *int64:
		if t == nil {
			return 0, false
		}
		return float64(*t), true
	case int:
		return float64(t), true
	case json.Number:
		f, err := t.Float64()
		return f, err == nil
	case string:
		var f float64
		_, err := fmt.Sscanf(t, "%f", &f)
		return f, err == nil
	default:
		return 0, false
	}
}

// ResolveBuilderOptions returns builder options from either top-level or SQL meta.
func ResolveBuilderOptions(model QueryModel) *BuilderOptions {
	if strings.EqualFold(model.EditorType, "sql") && model.Meta != nil && model.Meta.BuilderOptions != nil {
		return model.Meta.BuilderOptions
	}
	return model.BuilderOptions
}
