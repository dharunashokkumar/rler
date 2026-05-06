import test from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG_SCHEMA, validate, assertValid } from '../src/infra/configSchema.js';
import { DEFAULT_CONFIG } from '../src/config.js';

test('default config passes schema validation', () => {
  const { ok, errors } = validate(DEFAULT_CONFIG, CONFIG_SCHEMA);
  assert.equal(ok, true, errors.join('\n'));
});

test('schema rejects empty symbol', () => {
  const config = { ...DEFAULT_CONFIG, symbol: '' };
  const { ok, errors } = validate(config, CONFIG_SCHEMA);
  assert.equal(ok, false);
  assert.match(errors.join(' '), /symbol/);
});

test('schema rejects non-15m timeframe', () => {
  const config = { ...DEFAULT_CONFIG, timeframe: '5m' };
  const { ok, errors } = validate(config, CONFIG_SCHEMA);
  assert.equal(ok, false);
  assert.match(errors.join(' '), /timeframe/);
});

test('schema rejects unknown provider', () => {
  const config = {
    ...DEFAULT_CONFIG,
    data: { ...DEFAULT_CONFIG.data, provider: 'binance' }
  };
  const { ok } = validate(config, CONFIG_SCHEMA);
  assert.equal(ok, false);
});

test('schema rejects negative initialCash', () => {
  const config = {
    ...DEFAULT_CONFIG,
    portfolio: { ...DEFAULT_CONFIG.portfolio, initialCash: -1 }
  };
  const { ok } = validate(config, CONFIG_SCHEMA);
  assert.equal(ok, false);
});

test('assertValid throws with collected errors', () => {
  assert.throws(() => assertValid({}, CONFIG_SCHEMA), /Config validation failed/);
});

test('schema accepts optional agent.kind', () => {
  const config = { ...DEFAULT_CONFIG, agent: { kind: 'dqn' } };
  const { ok, errors } = validate(config, CONFIG_SCHEMA);
  assert.equal(ok, true, errors.join('\n'));
});
