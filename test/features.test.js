import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFeatureRows, bucket } from '../src/features.js';
import { makeCandles } from './helpers.js';

test('bucket assigns threshold ranges', () => {
  assert.equal(bucket(-2, [-1, 0, 1]), 0);
  assert.equal(bucket(-0.5, [-1, 0, 1]), 1);
  assert.equal(bucket(0.5, [-1, 0, 1]), 2);
  assert.equal(bucket(2, [-1, 0, 1]), 3);
});

test('buildFeatureRows creates candle-only state rows after warmup', () => {
  const candles = makeCandles(40);
  const rows = buildFeatureRows(candles, { warmup: 20 });

  assert.equal(rows.length, 20);
  assert.match(rows[0].state, /^\d\|\d\|\d\|\d\|\d\|\d\|\d\|\d\|\d\|\d$/);
  assert.equal(rows[0].time, candles[20].time);
  assert.ok(Number.isFinite(rows[0].features.rsi14));
});
