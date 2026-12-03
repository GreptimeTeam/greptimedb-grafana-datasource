import {
  collectJsonObjectKeys,
  formatJson2PathSql,
  isJsonColumnType,
  jsonPathCastType,
  parseJsonPathFromFieldName,
} from './jsonColumns';

describe('isJsonColumnType', () => {
  it.each(['Json', 'Json2', 'JSON', 'JSON2', 'json', 'json2'])('accepts %s', (t) => {
    expect(isJsonColumnType(t)).toBe(true);
  });

  it.each(['String', 'Int64', undefined, ''])('rejects %s', (t) => {
    expect(isJsonColumnType(t)).toBe(false);
  });
});

describe('formatJson2PathSql', () => {
  it('quotes dotted OTel keys and casts', () => {
    expect(formatJson2PathSql('span_attributes', 'gen_ai.system', 'STRING')).toBe(
      'span_attributes."gen_ai.system"::STRING'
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

  it('uses DOUBLE for inequality operators on unknown types', () => {
    expect(jsonPathCastType('String', '>')).toBe('DOUBLE');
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
