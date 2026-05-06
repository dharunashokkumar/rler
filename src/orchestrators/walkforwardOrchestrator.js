// Coordinates the walk-forward + Monte Carlo workflow. Each fold trains an
// agent on the rolling training window, evaluates on the next holdout window,
// and persists results both as a JSON report and as `walkforward_runs` rows.
// A single Monte Carlo block-bootstrap is run on the concatenated test equity
// curve to surface aggregate Sharpe/return/drawdown CIs.

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { trainAgent, evaluateAgent } from '../backtest.js';
import { buildFeatureRows } from '../features.js';
import { reportPath } from '../config.js';
import { iterateWindows } from '../validation/walkforward.js';
import { monteCarloFromEquity } from '../validation/montecarlo.js';
import { sharpe, sortino, calmar, periodReturns } from '../metrics.js';
import { log } from '../infra/logger.js';

export async function runWalkforward(candles, config, options = {}) {
  const features = buildFeatureRows(candles);
  const trainBars = options.trainBars ?? 25 * 60;
  const testBars = options.testBars ?? 25 * 10;
  const stepBars = options.stepBars ?? testBars;
  const minTrainBars = options.minTrainBars ?? 25 * 30;

  const folds = [];
  const aggregatedEquity = [];

  for (const window of iterateWindows(features.length, { trainBars, testBars, stepBars, minTrainBars })) {
    const trainSlice = features.slice(window.trainStart, window.trainEnd);
    const testSlice = features.slice(window.testStart, window.testEnd);
    if (trainSlice.length < 5 || testSlice.length < 3) continue;

    const { agent, actionSpace } = await trainAgent(trainSlice, config);
    const evaluation = await evaluateAgent(testSlice, agent, actionSpace, config);
    const returns = periodReturns(evaluation.equityCurve);

    const summary = {
      ...evaluation.summary,
      sharpe: round(sharpe(returns)),
      sortino: round(sortino(returns)),
      calmar: round(calmar(evaluation.summary.totalReturnPct, evaluation.summary.maxDrawdownPct))
    };

    log.info('walkforward.fold_complete', { fold: window.fold, summary });
    folds.push({
      fold: window.fold,
      trainStart: features[window.trainStart].time,
      trainEnd: features[window.trainEnd - 1].time,
      testStart: features[window.testStart].time,
      testEnd: features[window.testEnd - 1].time,
      summary,
      equityCurve: evaluation.equityCurve
    });

    for (const point of evaluation.equityCurve) aggregatedEquity.push(point);
  }

  if (folds.length === 0) {
    throw new Error('Walk-forward produced zero folds. Provide more candles or shrink trainBars/testBars.');
  }

  const monteCarlo = monteCarloFromEquity(aggregatedEquity, {
    samples: options.mcSamples ?? 200,
    blockSize: options.mcBlockSize ?? 5,
    seed: config.training.seed ?? 17
  });

  const aggregate = aggregateFoldSummaries(folds.map((f) => f.summary));

  const report = {
    symbol: config.symbol,
    timeframe: config.timeframe,
    folds: folds.length,
    aggregate,
    monteCarlo,
    foldDetails: folds.map(({ equityCurve, ...rest }) => rest)
  };

  const destination = reportPath(config, 'walkforward');
  await mkdir(path.dirname(destination), { recursive: true });
  await writeFile(destination, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  return { reportPath: destination, folds, monteCarlo, aggregate };
}

function aggregateFoldSummaries(summaries) {
  if (summaries.length === 0) return {};
  const keys = Object.keys(summaries[0]);
  const out = {};
  for (const key of keys) {
    const values = summaries.map((s) => s[key]).filter((v) => Number.isFinite(v));
    if (values.length === 0) continue;
    out[key] = {
      mean: round(values.reduce((a, b) => a + b, 0) / values.length),
      min: round(Math.min(...values)),
      max: round(Math.max(...values))
    };
  }
  return out;
}

function round(value, decimals = 4) {
  if (!Number.isFinite(value)) return null;
  return Number(value.toFixed(decimals));
}
