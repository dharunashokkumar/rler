import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFeatureRows } from '../src/features.js';
import { ACTIONS, TradingEnvironment } from '../src/trading/environment.js';
import { makeCandles } from './helpers.js';

const config = {
  portfolio: {
    initialCash: 100000,
    transactionCostBps: 0
  },
  reward: {
    overtradePenalty: 0,
    invalidActionPenalty: 0.001,
    drawdownPenalty: 0
  },
  risk: {
    maxDrawdownPct: 1
  }
};

test('environment buys, holds value, and records trades', () => {
  const rows = buildFeatureRows(makeCandles(35), { warmup: 20 });
  const environment = new TradingEnvironment(rows, config);
  environment.reset();

  const result = environment.step(ACTIONS.indexOf('BUY'));

  assert.equal(result.action, 'BUY');
  assert.equal(result.didTrade, true);
  assert.equal(environment.trades.length, 1);
  assert.ok(environment.shares > 0);
  assert.ok(result.afterValue > 0);
});

test('environment penalizes invalid sell without position', () => {
  const rows = buildFeatureRows(makeCandles(35), { warmup: 20 });
  const environment = new TradingEnvironment(rows, config);
  environment.reset();

  const result = environment.step(ACTIONS.indexOf('SELL'));

  assert.equal(result.invalidAction, true);
  assert.equal(environment.invalidActionCount, 1);
  assert.ok(result.reward < 0);
});
