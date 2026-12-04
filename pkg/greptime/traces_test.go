package greptime

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/data"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestTransformTraceDetailFrame_FoldsTags(t *testing.T) {
	frame := data.NewFrame("Result 1",
		data.NewField("trace_id", nil, []*string{str("t1"), str("t1")}),
		data.NewField("span_id", nil, []*string{str("s1"), str("s2")}),
		data.NewField("parent_span_id", nil, []*string{str(""), str("s1")}),
		data.NewField("service_name", nil, []*string{str("api"), str("api")}),
		data.NewField("span_name", nil, []*string{str("root"), str("child")}),
		data.NewField("timestamp", nil, []time.Time{time.UnixMilli(1000), time.UnixMilli(1100)}),
		data.NewField("duration_nano", nil, []*float64{f64(2_000_000), f64(500_000)}),
		data.NewField("span_attributes.gen_ai.system", nil, []*string{str("openai"), str("openai")}),
		data.NewField("span_attributes.gen_ai.request.model", nil, []*string{str("gpt"), str("gpt")}),
		data.NewField("resource_attributes.telemetry.sdk.name", nil, []*string{str("opentelemetry"), str("opentelemetry")}),
		data.NewField("span_status_code", nil, []*string{str("STATUS_CODE_UNSET"), str("STATUS_CODE_ERROR")}),
	)
	frame.RefID = "Trace ID"

	columns := []BuilderColumn{
		{Name: "trace_id", Hint: hintTraceID},
		{Name: "span_id", Hint: hintTraceSpanID},
		{Name: "parent_span_id", Hint: hintTraceParentSpanID},
		{Name: "service_name", Hint: hintTraceServiceName},
		{Name: "span_name", Hint: hintTraceOperation},
		{Name: "timestamp", Hint: hintTime},
		{Name: "duration_nano", Hint: hintTraceDuration},
		{Name: "span_attributes.gen_ai.system", Hint: hintTraceTags},
		{Name: "span_attributes.gen_ai.request.model", Hint: hintTraceTags},
		{Name: "resource_attributes.telemetry.sdk.name", Hint: hintTraceServiceTags},
		{Name: "span_status_code", Hint: hintTraceStatusCode},
	}

	out := TransformTraceDetailFrame(frame, columns, "nanoseconds")
	require.NotNil(t, out)
	assert.Equal(t, data.VisType("trace"), out.Meta.PreferredVisualization)

	names := fieldNames(out)
	assert.Equal(t, []string{
		"traceID", "spanID", "parentSpanID", "operationName", "serviceName",
		"startTime", "duration", "statusCode", "tags", "serviceTags", "logs",
	}, names)

	assert.Equal(t, "t1", *out.Fields[0].At(0).(*string))
	assert.Equal(t, "s1", *out.Fields[1].At(0).(*string))
	assert.Equal(t, "root", *out.Fields[3].At(0).(*string))
	assert.Equal(t, time.UnixMilli(1000), out.Fields[5].At(0).(time.Time))
	assert.Equal(t, 2.0, *out.Fields[6].At(0).(*float64)) // 2ms from 2e6 ns
	assert.Equal(t, "ms", out.Fields[6].Config.Unit)
	assert.Equal(t, 0.0, *out.Fields[7].At(0).(*float64))
	assert.Equal(t, 2.0, *out.Fields[7].At(1).(*float64)) // ERROR

	var tags []map[string]any
	require.NoError(t, json.Unmarshal(out.Fields[8].At(0).(json.RawMessage), &tags))
	require.Len(t, tags, 2)
	assert.Equal(t, "span_attributes.gen_ai.system", tags[0]["key"])
	assert.Equal(t, "openai", tags[0]["value"])
	assert.Equal(t, "span_attributes.gen_ai.request.model", tags[1]["key"])
	assert.Equal(t, "gpt", tags[1]["value"])

	var serviceTags []map[string]any
	require.NoError(t, json.Unmarshal(out.Fields[9].At(0).(json.RawMessage), &serviceTags))
	require.Len(t, serviceTags, 1)
	assert.Equal(t, "resource_attributes.telemetry.sdk.name", serviceTags[0]["key"])
	assert.Equal(t, "opentelemetry", serviceTags[0]["value"])
}

func TestTransformTraceDetailFrame_KeepsGrafanaAliases(t *testing.T) {
	frame := data.NewFrame("Result 1",
		data.NewField("traceID", nil, []*string{str("abc")}),
		data.NewField("spanID", nil, []*string{str("s1")}),
		data.NewField("parentSpanID", nil, []*string{str("")}),
		data.NewField("serviceName", nil, []*string{str("svc")}),
		data.NewField("operationName", nil, []*string{str("op")}),
		data.NewField("startTime", nil, []*float64{f64(1700000000000)}),
		data.NewField("duration", nil, []*float64{f64(12.5)}),
		data.NewField("span_attributes.gen_ai.system", nil, []*string{str("openai")}),
		data.NewField("resource_attributes.telemetry.sdk.name", nil, []*string{str("otel")}),
	)

	columns := []BuilderColumn{
		{Name: "span_attributes.gen_ai.system", Hint: hintTraceTags},
		{Name: "resource_attributes.telemetry.sdk.name", Hint: hintTraceServiceTags},
	}

	out := TransformTraceDetailFrame(frame, columns, "milliseconds")
	require.NotNil(t, out)
	assert.Equal(t, "abc", *out.Fields[0].At(0).(*string))
	assert.Equal(t, time.UnixMilli(1700000000000), out.Fields[5].At(0).(time.Time))
	assert.Equal(t, 12.5, *out.Fields[6].At(0).(*float64))

	var tags []map[string]any
	require.NoError(t, json.Unmarshal(out.Fields[7].At(0).(json.RawMessage), &tags))
	require.Len(t, tags, 1)
	assert.Equal(t, "openai", tags[0]["value"])
}

func TestTransformTraceDetailFrame_UnpacksJSON2Attributes(t *testing.T) {
	spanAttrs := `{"gen_ai.request.model":"gpt-4o-mini","gen_ai.system":"openai"}`
	resourceAttrs := `{"service.name":"genai-demo","telemetry.sdk.name":"opentelemetry"}`
	scopeAttrs := `{"scope.extra":"v"}`

	frame := data.NewFrame("Result 1",
		data.NewField("trace_id", nil, []*string{str("t-v2")}),
		data.NewField("span_id", nil, []*string{str("s1")}),
		data.NewField("parent_span_id", nil, []*string{str("")}),
		data.NewField("service_name", nil, []*string{str("genai-demo")}),
		data.NewField("span_name", nil, []*string{str("chat")}),
		data.NewField("timestamp", nil, []time.Time{time.UnixMilli(1000)}),
		data.NewField("duration_nano", nil, []*float64{f64(1_000_000)}),
		data.NewField("span_attributes", nil, []*string{str(spanAttrs)}),
		data.NewField("resource_attributes", nil, []*string{str(resourceAttrs)}),
		data.NewField("scope_attributes", nil, []*string{str(scopeAttrs)}),
	)

	// OTel preset maps TraceTags / TraceServiceTags to the JSON2 column names.
	columns := []BuilderColumn{
		{Name: "span_attributes", Hint: hintTraceTags},
		{Name: "resource_attributes", Hint: hintTraceServiceTags},
	}

	out := TransformTraceDetailFrame(frame, columns, "nanoseconds")
	require.NotNil(t, out)

	var tags []map[string]any
	require.NoError(t, json.Unmarshal(out.Fields[7].At(0).(json.RawMessage), &tags))
	require.Len(t, tags, 3)
	assert.Equal(t, "gen_ai.request.model", tags[0]["key"])
	assert.Equal(t, "gpt-4o-mini", tags[0]["value"])
	assert.Equal(t, "gen_ai.system", tags[1]["key"])
	assert.Equal(t, "openai", tags[1]["value"])
	assert.Equal(t, "scope.extra", tags[2]["key"])
	assert.Equal(t, "v", tags[2]["value"])

	var serviceTags []map[string]any
	require.NoError(t, json.Unmarshal(out.Fields[8].At(0).(json.RawMessage), &serviceTags))
	require.Len(t, serviceTags, 2)
	assert.Equal(t, "service.name", serviceTags[0]["key"])
	assert.Equal(t, "genai-demo", serviceTags[0]["value"])
	assert.Equal(t, "telemetry.sdk.name", serviceTags[1]["key"])
	assert.Equal(t, "opentelemetry", serviceTags[1]["value"])
}

func TestTransformTraceDetailFrame_UnpacksSpanEventsAsLogs(t *testing.T) {
	events := `[{"attributes":{"content":"What is GreptimeDB?"},"name":"gen_ai.content.prompt","time":"2026-12-03 07:40:03.610217+0000"},{"attributes":{"content":"GreptimeDB is a unified observability database."},"name":"gen_ai.content.completion","time":"2026-12-03 07:40:03.610226+0000"}]`

	frame := data.NewFrame("Result 1",
		data.NewField("trace_id", nil, []*string{str("4445f88bbfbc0a75ffe4c51fae07c493")}),
		data.NewField("span_id", nil, []*string{str("16a1fab963176f5c")}),
		data.NewField("parent_span_id", nil, []*string{str("e1b8bc878c95d080")}),
		data.NewField("service_name", nil, []*string{str("genai-demo")}),
		data.NewField("span_name", nil, []*string{str("openai.chat.completions")}),
		data.NewField("timestamp", nil, []time.Time{time.UnixMilli(1000)}),
		data.NewField("duration_nano", nil, []*float64{f64(1_000_000)}),
		data.NewField("span_events", nil, []*string{str(events)}),
	)

	columns := []BuilderColumn{
		{Name: "span_events", Hint: hintTraceEventsPrefix},
	}

	out := TransformTraceDetailFrame(frame, columns, "nanoseconds")
	require.NotNil(t, out)
	assert.Contains(t, fieldNames(out), "logs")

	logsField := out.Fields[len(out.Fields)-1]
	require.Equal(t, "logs", logsField.Name)

	var logs []map[string]any
	require.NoError(t, json.Unmarshal(logsField.At(0).(json.RawMessage), &logs))
	require.Len(t, logs, 2)

	expectedTs := time.Date(2026, 12, 3, 7, 40, 3, 610217000, time.UTC).UnixMilli()
	assert.Equal(t, expectedTs, int64(logs[0]["timestamp"].(float64)))
	assert.Equal(t, "gen_ai.content.prompt", logs[0]["name"])
	fields0 := logs[0]["fields"].([]any)
	require.Len(t, fields0, 2)
	assert.Equal(t, "event", fields0[0].(map[string]any)["key"])
	assert.Equal(t, "gen_ai.content.prompt", fields0[0].(map[string]any)["value"])
	assert.Equal(t, "content", fields0[1].(map[string]any)["key"])
	assert.Equal(t, "What is GreptimeDB?", fields0[1].(map[string]any)["value"])

	assert.Equal(t, "gen_ai.content.completion", logs[1]["name"])
}

func TestTransformTraceDetailFrame_SkipsEventsWithoutHint(t *testing.T) {
	events := `[{"attributes":{"content":"x"},"name":"evt","time":"2026-12-03 07:40:03.610217+0000"}]`
	frame := data.NewFrame("Result 1",
		data.NewField("trace_id", nil, []*string{str("t1")}),
		data.NewField("span_id", nil, []*string{str("s1")}),
		data.NewField("service_name", nil, []*string{str("svc")}),
		data.NewField("span_name", nil, []*string{str("op")}),
		data.NewField("timestamp", nil, []time.Time{time.UnixMilli(1000)}),
		data.NewField("duration_nano", nil, []*float64{f64(1_000_000)}),
		data.NewField("span_events", nil, []*string{str(events)}),
	)

	// Builder columns exist but Events Prefix was cleared: skip span_events.
	columns := []BuilderColumn{{Name: "trace_id", Hint: hintTraceID}}
	out := TransformTraceDetailFrame(frame, columns, "nanoseconds")
	require.NotNil(t, out)

	logsField, idx := out.FieldByName("logs")
	require.NotNil(t, logsField)
	require.GreaterOrEqual(t, idx, 0)
	var logs []map[string]any
	require.NoError(t, json.Unmarshal(logsField.At(0).(json.RawMessage), &logs))
	assert.Empty(t, logs)
}

func TestTransformTraceDetailFrame_NoAttributeHintsYieldsEmptyTags(t *testing.T) {
	frame := data.NewFrame("Result 1",
		data.NewField("trace_id", nil, []*string{str("t1")}),
		data.NewField("span_id", nil, []*string{str("s1")}),
		data.NewField("service_name", nil, []*string{str("api")}),
		data.NewField("span_name", nil, []*string{str("op")}),
		data.NewField("timestamp", nil, []time.Time{time.UnixMilli(1000)}),
		data.NewField("duration_nano", nil, []*float64{f64(1_000_000)}),
		data.NewField("span_attributes.http.method", nil, []*string{str("GET")}),
		data.NewField("resource_attributes.service.version", nil, []*string{str("1")}),
	)

	// Builder columns mapped but no attribute hints: clearing keeps them empty.
	columns := []BuilderColumn{{Name: "trace_id", Hint: hintTraceID}}
	out := TransformTraceDetailFrame(frame, columns, "nanoseconds")
	require.NotNil(t, out)

	var tags []map[string]any
	require.NoError(t, json.Unmarshal(out.Fields[7].At(0).(json.RawMessage), &tags))
	assert.Empty(t, tags)

	var serviceTags []map[string]any
	require.NoError(t, json.Unmarshal(out.Fields[8].At(0).(json.RawMessage), &serviceTags))
	assert.Empty(t, serviceTags)
}

func TestTransformTraceDetailFrame_AutoDiscoversWithoutBuilderColumns(t *testing.T) {
	events := `[{"attributes":{"content":"x"},"name":"evt","time":"2026-12-03 07:40:03.610217+0000"}]`
	frame := data.NewFrame("Result 1",
		data.NewField("trace_id", nil, []*string{str("t1")}),
		data.NewField("span_id", nil, []*string{str("s1")}),
		data.NewField("service_name", nil, []*string{str("api")}),
		data.NewField("span_name", nil, []*string{str("op")}),
		data.NewField("timestamp", nil, []time.Time{time.UnixMilli(1000)}),
		data.NewField("duration_nano", nil, []*float64{f64(1_000_000)}),
		data.NewField("span_attributes", nil, []*string{str(`{"gen_ai.system":"openai"}`)}),
		data.NewField("resource_attributes", nil, []*string{str(`{"service.version":"1"}`)}),
		data.NewField("scope_attributes", nil, []*string{str(`{"scope.extra":"v"}`)}),
		data.NewField("span_events", nil, []*string{str(events)}),
	)

	// Raw SQL `SELECT *` has no builder columns: discover attributes/events.
	out := TransformTraceDetailFrame(frame, nil, "nanoseconds")
	require.NotNil(t, out)

	var tags []map[string]any
	require.NoError(t, json.Unmarshal(out.Fields[7].At(0).(json.RawMessage), &tags))
	assert.Contains(t, tags, map[string]any{"key": "gen_ai.system", "value": "openai"})
	assert.Contains(t, tags, map[string]any{"key": "scope.extra", "value": "v"})

	var serviceTags []map[string]any
	require.NoError(t, json.Unmarshal(out.Fields[8].At(0).(json.RawMessage), &serviceTags))
	assert.Contains(t, serviceTags, map[string]any{"key": "service.version", "value": "1"})

	logsField, _ := out.FieldByName("logs")
	require.NotNil(t, logsField)
	var logs []map[string]any
	require.NoError(t, json.Unmarshal(logsField.At(0).(json.RawMessage), &logs))
	require.Len(t, logs, 1)
}

func TestTransformTraceDetailFrame_ExpandsFlattenedChildrenUnderHintPrefix(t *testing.T) {
	frame := data.NewFrame("Result 1",
		data.NewField("trace_id", nil, []*string{str("t1")}),
		data.NewField("span_id", nil, []*string{str("s1")}),
		data.NewField("service_name", nil, []*string{str("api")}),
		data.NewField("span_name", nil, []*string{str("op")}),
		data.NewField("timestamp", nil, []time.Time{time.UnixMilli(1000)}),
		data.NewField("duration_nano", nil, []*float64{f64(1_000_000)}),
		data.NewField("span_attributes.http.method", nil, []*string{str("GET")}),
		data.NewField("resource_attributes.service.version", nil, []*string{str("1")}),
	)

	columns := []BuilderColumn{
		{Name: "span_attributes", Hint: hintTraceTags},
		{Name: "resource_attributes", Hint: hintTraceServiceTags},
	}
	out := TransformTraceDetailFrame(frame, columns, "nanoseconds")
	require.NotNil(t, out)

	var tags []map[string]any
	require.NoError(t, json.Unmarshal(out.Fields[7].At(0).(json.RawMessage), &tags))
	require.Len(t, tags, 1)
	assert.Equal(t, "span_attributes.http.method", tags[0]["key"])
	assert.Equal(t, "GET", tags[0]["value"])

	var serviceTags []map[string]any
	require.NoError(t, json.Unmarshal(out.Fields[8].At(0).(json.RawMessage), &serviceTags))
	require.Len(t, serviceTags, 1)
	assert.Equal(t, "resource_attributes.service.version", serviceTags[0]["key"])
}

func TestTransformTraceDetailFrame_PrefersBuilderHintOverAlias(t *testing.T) {
	frame := data.NewFrame("Result 1",
		data.NewField("trace_id", nil, []*string{str("alias-id")}),
		data.NewField("custom_trace_id", nil, []*string{str("hint-id")}),
		data.NewField("span_id", nil, []*string{str("s1")}),
		data.NewField("service_name", nil, []*string{str("api")}),
		data.NewField("span_name", nil, []*string{str("op")}),
		data.NewField("timestamp", nil, []time.Time{time.UnixMilli(1000)}),
		data.NewField("duration_nano", nil, []*float64{f64(1_000_000)}),
	)

	columns := []BuilderColumn{
		{Name: "custom_trace_id", Hint: hintTraceID},
	}
	out := TransformTraceDetailFrame(frame, columns, "nanoseconds")
	require.NotNil(t, out)
	assert.Equal(t, "hint-id", *out.Fields[0].At(0).(*string))
}

func TestFormatFrames_TraceDetail(t *testing.T) {
	frame := data.NewFrame("Result 1",
		data.NewField("traceID", nil, []*string{str("t")}),
		data.NewField("spanID", nil, []*string{str("s")}),
		data.NewField("parentSpanID", nil, []*string{str("")}),
		data.NewField("serviceName", nil, []*string{str("svc")}),
		data.NewField("operationName", nil, []*string{str("op")}),
		data.NewField("startTime", nil, []*float64{f64(1)}),
		data.NewField("duration", nil, []*float64{f64(1)}),
		data.NewField("attr.a", nil, []*string{str("v")}),
	)
	out := FormatFrames([]*data.Frame{frame}, FormatOptions{
		QueryType:     QueryTypeTraces,
		TraceDetail:   true,
		TraceColumns:  []BuilderColumn{{Name: "attr.a", Hint: hintTraceTags}},
		TraceDuration: "milliseconds",
	})
	require.Len(t, out, 1)
	assert.Equal(t, data.VisType("trace"), out[0].Meta.PreferredVisualization)
	names := fieldNames(out[0])
	assert.Contains(t, names, "tags")
	assert.Contains(t, names, "serviceTags")
	assert.Contains(t, names, "logs")
}

func fieldNames(frame *data.Frame) []string {
	names := make([]string, len(frame.Fields))
	for i, f := range frame.Fields {
		names[i] = f.Name
	}
	return names
}
