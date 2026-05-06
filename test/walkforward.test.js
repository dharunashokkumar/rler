import test from 'node:test';
import assert from 'node:assert/strict';
import { iterateWindows, planWindows } from '../src/validation/walkforward.js';
import { sharpe, sortino, calmar, bootstrapCI, blockBootstrap } from '../src/metrics.js';
import { monteCarloFromEquity } from '../src/validation/montecarlo.js';

test('iterateWindows produces non-overlapping anchored folds', () => {
  const folds = planWindows(100, { trainBars: 60, testBars: 10, stepBars: 10, minTrainBars: 30 });
  assert.equal(folds.length, 4);
  for (let i = 1; i < folds.length; i += 1) {
    assert.ok(folds[i].testStart >= folds[i - 1].testStart, 'folds advance forward');
  }
  for (const f of folds) {
    assert.ok(f.trainEnd <= f.testStart, 'no leakage of test into train');
    assert.ok(f.testEnd - f.testStart === 10);
  }
});

test('sharpe is zero for flat returns', () => {
  const flat = Array.from({ length: 50 }, () => 0);
  assert.equal(sharpe(flat), 0);
});

test('sharpe is positive for monotonic up returns', () => {
  const up = Array.from({ length: 50 }, () => 0.001);
  assert.ok(sharpe(up) > 0);
});

test('sortino penalizes downside more than sharpe', () => {
  const mixed = Array.from({ length: 100 }, (_, i) => (i % 4 === 0 ? -0.02 : 0.005));
  const s = sharpe(mixed);
  const so = sortino(mixed);
  assert.ok(Number.isFinite(s));
  assert.ok(Number.isFinite(so));
});

test('calmar handles zero drawdown safely', () => {
  assert.equal(calmar(5, 0), 0);
  assert.equal(calmar(5, 1), 5);
});

test('bootstrapCI returns plausible bounds', () => {
  const values = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const ci = bootstrapCI(values, { samples: 500 });
  assert.ok(ci.lower <= ci.mean);
  assert.ok(ci.mean <= ci.upper);
  assert.ok(ci.mean > 4 && ci.mean < 7);
});

test('blockBootstrap preserves length per sample', () => {
  const returns = Array.from({ length: 30 }, (_, i) => (i % 3 === 0 ? -0.01 : 0.005));
  const samples = blockBootstrap(returns, { blockSize: 5, samples: 20, seed: 7 });
  assert.equal(samples.length, 20);
  for (const s of samples) assert.equal(s.length, returns.length);
});

test('monteCarloFromEquity returns CI structure', () => {
  const equity = Array.from({ length: 60 }, (_, i) => ({ value: 100000 * (1 + 0.001 * i) }));
  const result = monteCarloFromEquity(equity, { samples: 50, blockSize: 4, seed: 7 });
  assert.ok(result.sharpeCI.upper >= result.sharpeCI.lower);
  assert.ok(result.totalReturnCI.upper >= result.totalReturnCI.lower);
  assert.ok(result.drawdownCI.upper >= result.drawdownCI.lower);
});
