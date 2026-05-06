import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFeatureRows, FEATURE_VECTOR_NAMES } from '../src/features/pipeline.js';
import { makeCandles } from './helpers.js';

test('rich rows preserve byte-identical legacy state strings', () => {
  const candles = makeCandles(80);
  const richRows = buildFeatureRows(candles, { warmup: 20 });
  const legacyRows = buildFeatureRows(candles, { warmup: 20, legacyOnly: true });

  assert.equal(richRows.length, legacyRows.length);
  for (let i = 0; i < richRows.length; i += 1) {
    assert.equal(richRows[i].state, legacyRows[i].state, `mismatch at ${i}`);
    assert.equal(richRows[i].time, legacyRows[i].time);
    assert.equal(richRows[i].close, legacyRows[i].close);
  }
});

test('rich rows include indicators, regime, micro, vector', () => {
  const candles = makeCandles(120);
  const rows = buildFeatureRows(candles, { warmup: 20 });

  const last = rows[rows.length - 1];
  assert.ok(last.indicators);
  assert.ok(Number.isFinite(last.indicators.atr14));
  assert.ok(Number.isFinite(last.indicators.adx14));
  assert.ok(Number.isFinite(last.indicators.macdLine));
  assert.ok(Number.isFinite(last.indicators.bbWidth));
  assert.ok(Number.isFinite(last.indicators.stochK));
  assert.ok(last.regime);
  assert.ok(typeof last.regime.trendStrength === 'string');
  assert.ok(last.micro);
  assert.ok(Number.isFinite(last.micro.bodyPct));
  assert.ok(last.vector instanceof Float32Array);
  assert.equal(last.vector.length, FEATURE_VECTOR_NAMES.length);
});

test('legacyOnly rows omit rich columns', () => {
  const candles = makeCandles(40);
  const rows = buildFeatureRows(candles, { warmup: 20, legacyOnly: true });
  for (const row of rows) {
    assert.equal(row.indicators, undefined);
    assert.equal(row.vector, undefined);
    assert.equal(row.regime, undefined);
  }
});

test('feature vector entries are bounded after warmup', () => {
  const candles = makeCandles(200);
  const rows = buildFeatureRows(candles, { warmup: 20 });
  const tail = rows.slice(-50);
  for (const row of tail) {
    for (const value of row.vector) {
      assert.ok(Number.isFinite(value), 'vector contains non-finite value');
      assert.ok(Math.abs(value) <= 5.001, `vector value ${value} exceeds clamp`);
    }
  }
});
