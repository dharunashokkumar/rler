import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sma,
  ema,
  rsi,
  atr,
  macd,
  bollinger,
  stochastic,
  cci,
  donchian,
  mfi,
  roc,
  williamsR
} from '../src/features/indicators.js';

const closes = Array.from({ length: 60 }, (_, i) => 10 + Math.sin(i / 4) * 2 + i * 0.1);
const highs = closes.map((c) => c + 0.5);
const lows = closes.map((c) => c - 0.5);
const volumes = closes.map((_, i) => 1000 + i * 10);

test('sma matches manual mean', () => {
  const expected = (closes[0] + closes[1] + closes[2] + closes[3] + closes[4]) / 5;
  assert.ok(Math.abs(sma(closes, 4, 5) - expected) < 1e-9);
});

test('rsi handles all gains as 100', () => {
  const allUp = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
  assert.equal(rsi(allUp, 14, 14), 100);
});

test('atr returns positive average range', () => {
  const value = atr(highs, lows, closes, 20, 14);
  assert.ok(Number.isFinite(value));
  assert.ok(value > 0);
});

test('macd produces line, signal, histogram', () => {
  const result = macd(closes, closes.length - 1);
  assert.ok(Number.isFinite(result.line));
  assert.ok(Number.isFinite(result.signal));
  assert.ok(Number.isFinite(result.histogram));
  assert.ok(Math.abs(result.histogram - (result.line - result.signal)) < 1e-9);
});

test('bollinger upper and lower bracket the price', () => {
  const result = bollinger(closes, closes.length - 1, 20, 2);
  assert.ok(result.upper >= result.mean);
  assert.ok(result.lower <= result.mean);
  assert.ok(result.percentB >= 0 && result.percentB <= 1.5);
});

test('stochastic returns values in [0,100]', () => {
  const result = stochastic(highs, lows, closes, closes.length - 1);
  assert.ok(result.k >= 0 && result.k <= 100);
  assert.ok(result.d >= 0 && result.d <= 100);
});

test('cci is finite', () => {
  assert.ok(Number.isFinite(cci(highs, lows, closes, closes.length - 1, 20)));
});

test('donchian position lies in [0,1]', () => {
  const result = donchian(highs, lows, closes.length - 1, 20);
  assert.ok(result.position >= 0 && result.position <= 1);
});

test('mfi is in [0,100]', () => {
  const v = mfi(highs, lows, closes, volumes, closes.length - 1, 14);
  assert.ok(v >= 0 && v <= 100);
});

test('roc and williamsR produce finite values', () => {
  assert.ok(Number.isFinite(roc(closes, closes.length - 1, 10)));
  assert.ok(Number.isFinite(williamsR(highs, lows, closes, closes.length - 1, 14)));
});

test('ema matches sma seed at first valid index', () => {
  const seed = sma(closes, 4, 5);
  const v = ema(closes, 4, 5);
  assert.ok(Math.abs(v - seed) < 1e-9);
});
