import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFeatureRows } from '../src/features/pipeline.js';
import { TradingEnvironment, ActionSpaceV2 } from '../src/trading/environment.js';
import { RiskManager } from '../src/trading/riskManager.js';
import { makeCandles } from './helpers.js';

const baseConfig = {
  portfolio: { initialCash: 100000, transactionCostBps: 0 },
  reward: { overtradePenalty: 0, invalidActionPenalty: 0.001, drawdownPenalty: 0 },
  risk: { maxDrawdownPct: 1 }
};

function makeBearCandles(count) {
  const start = Date.parse('2026-01-05T03:45:00.000Z');
  let close = 200;
  const candles = [];
  for (let i = 0; i < count; i += 1) {
    close -= 1.2;
    const open = close + 0.6;
    const high = open + 0.3;
    const low = close - 0.5;
    candles.push({
      timestamp: start + i * 15 * 60 * 1000,
      time: new Date(start + i * 15 * 60 * 1000).toISOString(),
      open,
      high,
      low,
      close,
      volume: 100000 + i * 50
    });
  }
  return candles;
}

test('ATR stop fires when price drops through stop', () => {
  const rows = buildFeatureRows(makeCandles(80), { warmup: 20 });
  const risk = new RiskManager({ atrStopMultiple: 0.5, riskPerTradePct: 0.5, dailyLossPct: 0.99, maxDrawdownPct: 0.99 });
  const env = new TradingEnvironment(rows, baseConfig, {
    actionSpace: new ActionSpaceV2(),
    riskManager: risk
  });
  env.reset();

  const buyResult = env.step(env.actionSpace.indexOf('BUY_100'));
  assert.ok(buyResult.didTrade, 'first step should buy');
  assert.ok(env.shares > 0);
  assert.ok(risk.stopPrice !== null, 'stop should be armed');

  // Force the stop high enough that the next bar's low pierces it.
  risk.stopPrice = rows[1].low + 100;

  const next = env.step(env.actionSpace.indexOf('HOLD'));
  assert.equal(next.riskEvent, 'STOP');
  assert.equal(env.shares, 0, 'position closed by stop');
  assert.equal(env.trades.length, 2);
  assert.equal(env.trades[1].action, 'SELL');
});

test('drawdown breaker terminates the episode with riskEvent BREAKER', () => {
  // atrStopMultiple is large so the stop is far below entry; the falling market
  // breaches the drawdown cap before the stop ever fires.
  const rows = buildFeatureRows(makeBearCandles(160), { warmup: 20 });
  const risk = new RiskManager({ atrStopMultiple: 200, riskPerTradePct: 1, dailyLossPct: 0.99, maxDrawdownPct: 0.10 });
  const env = new TradingEnvironment(rows, baseConfig, {
    actionSpace: new ActionSpaceV2(),
    riskManager: risk
  });
  env.reset();

  const events = [];
  let result = env.step(env.actionSpace.indexOf('BUY_100'));
  if (result.riskEvent) events.push(result.riskEvent);
  let steps = 1;
  while (!result.done && steps < 300) {
    result = env.step(env.actionSpace.indexOf('HOLD'));
    if (result.riskEvent) events.push(result.riskEvent);
    steps += 1;
  }

  assert.equal(result.done, true);
  assert.ok(events.includes('BREAKER'), `expected BREAKER among ${JSON.stringify(events)}`);
});

test('atr stop fires before drawdown breaker on a steady decline', () => {
  const rows = buildFeatureRows(makeBearCandles(140), { warmup: 20 });
  const risk = new RiskManager({ atrStopMultiple: 1, riskPerTradePct: 0.5, dailyLossPct: 0.99, maxDrawdownPct: 0.99 });
  const env = new TradingEnvironment(rows, baseConfig, {
    actionSpace: new ActionSpaceV2(),
    riskManager: risk
  });
  env.reset();

  const events = [];
  let result = env.step(env.actionSpace.indexOf('BUY_100'));
  let steps = 1;
  while (!result.done && steps < 300) {
    result = env.step(env.actionSpace.indexOf('HOLD'));
    if (result.riskEvent) events.push(result.riskEvent);
    steps += 1;
  }
  assert.ok(events.includes('STOP'), `expected STOP among ${JSON.stringify(events)}`);
});

test('legacy v1 path still works without risk manager', () => {
  const rows = buildFeatureRows(makeCandles(40), { warmup: 20 });
  const env = new TradingEnvironment(rows, baseConfig);
  env.reset();
  const buy = env.step(env.actionSpace.indexOf('BUY'));
  assert.equal(buy.action, 'BUY');
  assert.equal(buy.didTrade, true);
});
