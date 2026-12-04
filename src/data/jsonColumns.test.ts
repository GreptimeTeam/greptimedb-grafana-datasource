import {
  asJsonObject,
  collectJsonObjectKeys,
  formatJson2PathSql,
  isJson2ColumnType,
  isJsonColumnType,
  jsonPathCastType,
  parseJsonPathFromFieldName,
  resolveJsonPath,
  unpackJsonObjectEntries,
} from './jsonColumns';

describe('isJsonColumnType', () => {
  it.each(['Json', 'Json2', 'JSON', 'JSON2', 'json', 'json2'])('accepts %s', (t) => {
    expect(isJsonColumnType(t)).toBe(true);
  });

  it.each(['String', 'Int64', undefined, ''])('rejects %s', (t) => {
    expect(isJsonColumnType(t)).toBe(false);
  });
});

describe('isJson2ColumnType', () => {
  it.each(['Json2', 'JSON2', 'json2'])('accepts %s', (t) => {
    expect(isJson2ColumnType(t)).toBe(true);
  });

  it.each(['Json', 'JSON', 'json', 'String', undefined, ''])('rejects %s', (t) => {
    expect(isJson2ColumnType(t)).toBe(false);
  });
});

describe('formatJson2PathSql', () => {
  it('quotes dotted OTel keys and casts', () => {
    expect(formatJson2PathSql('span_attributes', 'gen_ai.system', 'STRING')).toBe(
      '"span_attributes"."gen_ai.system"::STRING'
    );
  });

  it('quotes unusual column names', () => {
    expect(formatJson2PathSql('Span Attrs', 'k', 'BIGINT')).toBe('"Span Attrs"."k"::BIGINT');
  });
});

describe('jsonPathCastType', () => {
  it('maps numeric and bool types', () => {
    expect(jsonPathCastType('Int64')).toBe('BIGINT');
    expect(jsonPathCastType('Float64')).toBe('DOUBLE');
    expect(jsonPathCastType('Boolean')).toBe('BOOLEAN');
    expect(jsonPathCastType('String')).toBe('STRING');
  });

  it('keeps STRING for untyped keys regardless of operator', () => {
    expect(jsonPathCastType('String')).toBe('STRING');
  });
});

describe('parseJsonPathFromFieldName', () => {
  const parents = [
    { name: 'span_attributes', type: 'Json2' },
    { name: 'resource_attributes', type: 'Json2' },
  ];

  it('parses OTel dotted keys under a JSON parent', () => {
    expect(parseJsonPathFromFieldName('span_attributes.gen_ai.system', parents)).toEqual({
      column: 'span_attributes',
      key: 'gen_ai.system',
    });
  });

  it('returns undefined for the parent alone', () => {
    expect(parseJsonPathFromFieldName('span_attributes', parents)).toBeUndefined();
  });

  it('returns undefined for unrelated names', () => {
    expect(parseJsonPathFromFieldName('service_name', parents)).toBeUndefined();
  });
});

describe('resolveJsonPath', () => {
  const columns = [
    { name: 'span_attributes', type: 'Json2' },
    {
      name: 'span_attributes.gen_ai.system',
      type: 'String',
      jsonPath: { column: 'span_attributes', key: 'gen_ai.system' },
    },
  ];

  it('keeps an existing path', () => {
    expect(
      resolveJsonPath('anything', columns, { column: 'resource_attributes', key: 'service.name' })
    ).toEqual({ column: 'resource_attributes', key: 'service.name' });
  });

  it('uses a matching table suggestion', () => {
    expect(resolveJsonPath('span_attributes.gen_ai.system', columns)).toEqual({
      column: 'span_attributes',
      key: 'gen_ai.system',
    });
  });

  it('parses against JSON parents when suggestion is missing', () => {
    expect(resolveJsonPath('span_attributes.http.route', columns)).toEqual({
      column: 'span_attributes',
      key: 'http.route',
    });
  });
});

describe('asJsonObject / unpackJsonObjectEntries', () => {
  it('parses object and JSON-string cells', () => {
    expect(asJsonObject({ a: 1 })).toEqual({ a: 1 });
    expect(asJsonObject('{"b":2}')).toEqual({ b: 2 });
    expect(asJsonObject('not-json')).toBeNull();
  });

  it('unpacks sorted key/value pairs with optional normalize', () => {
    expect(unpackJsonObjectEntries({ z: 1, a: { nested: true } }, (v) => (typeof v === 'object' ? JSON.stringify(v) : v))).toEqual([
      { key: 'a', value: '{"nested":true}' },
      { key: 'z', value: 1 },
    ]);
  });
});

describe('collectJsonObjectKeys', () => {
  it('unions keys from object and JSON-string cells', () => {
    const keys = collectJsonObjectKeys([
      { 'gen_ai.system': 'openai', 'gen_ai.request.model': 'gpt' },
      JSON.stringify({ 'gen_ai.system': 'openai', 'http.route': '/x' }),
      null,
      'not-json',
    ]);
    expect([...keys.keys()].sort()).toEqual(['gen_ai.request.model', 'gen_ai.system', 'http.route']);
    expect(keys.get('gen_ai.system')).toBe('String');
  });
});
