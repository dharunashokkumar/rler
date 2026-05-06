// Monte Carlo robustness for backtest results. Two flavors:
//   1. block bootstrap of period returns to derive Sharpe/return CIs from a
//      single equity curve.
//   2. seed resamples to measure how stable the policy is across different
//      RNG paths through training (used for tabular only — DQN seed sweeps
//      are too costly for the dashboard).

import {
  blockBootstrap,
  bootstrapCI,
  sharpe,
  maxDrawdown,
  periodReturns
} from '../metrics.js';

export function monteCarloFromEquity(equityCurve, options = {}) {
  const { samples = 200, blockSize = 5, seed = 17 } = options;
  const returns = periodReturns(equityCurve);
  if (returns.length === 0) {
    return {
      samples: 0,
      sharpeCI: { lower: 0, upper: 0, mean: 0 },
      totalReturnCI: { lower: 0, upper: 0, mean: 0 },
      drawdownCI: { lower: 0, upper: 0, mean: 0 }
    };
  }

  const series = blockBootstrap(returns, { blockSize, samples, seed });
  const sharpes = [];
  const totalReturns = [];
  const drawdowns = [];
  const initial = equityCurve[0]?.value ?? 1;

  for (const path of series) {
    sharpes.push(sharpe(path));
    let equity = initial;
    const curve = [equity];
    for (const r of path) {
      equity *= 1 + r;
      curve.push(equity);
    }
    totalReturns.push((equity - initial) / initial);
    drawdowns.push(maxDrawdown(curve));
  }

  return {
    samples,
    sharpeCI: bootstrapCI(sharpes, { samples: 500, seed: seed + 1 }),
    totalReturnCI: bootstrapCI(totalReturns, { samples: 500, seed: seed + 2 }),
    drawdownCI: bootstrapCI(drawdowns, { samples: 500, seed: seed + 3 })
  };
}

export async function seedResample(runFold, { seeds = [11, 23, 41, 53, 71] } = {}) {
  const results = [];
  for (const seed of seeds) {
    const summary = await runFold(seed);
    results.push({ seed, summary });
  }
  return results;
}
