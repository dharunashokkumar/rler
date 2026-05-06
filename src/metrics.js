export function summarizeRun(environment, rows) {
  const firstPrice = rows[0].close;
  const lastPrice = rows[rows.length - 1].close;
  const finalValue = environment.equityCurve.at(-1).value;
  const initialValue = environment.initialCash;
  const totalReturnPct = percentage((finalValue - initialValue) / initialValue);
  const buyHoldReturnPct = percentage((lastPrice - firstPrice) / firstPrice);
  const maxDrawdownPct = percentage(maxDrawdown(environment.equityCurve.map((point) => point.value)));

  return {
    initialValue: round(initialValue),
    finalValue: round(finalValue),
    totalReturnPct,
    buyHoldReturnPct,
    maxDrawdownPct,
    trades: environment.tradeCount,
    invalidActions: environment.invalidActionCount,
    candlesEvaluated: rows.length
  };
}

export function maxDrawdown(values) {
  let peak = values[0] ?? 0;
  let worst = 0;

  for (const value of values) {
    peak = Math.max(peak, value);
    const drawdown = peak === 0 ? 0 : (peak - value) / peak;
    worst = Math.max(worst, drawdown);
  }

  return worst;
}

const PERIODS_PER_YEAR_15M = 25 * 252;

export function periodReturns(equityCurve) {
  const returns = [];
  for (let i = 1; i < equityCurve.length; i += 1) {
    const prev = equityCurve[i - 1].value;
    const cur = equityCurve[i].value;
    if (prev > 0) returns.push((cur - prev) / prev);
  }
  return returns;
}

export function sharpe(returns, periodsPerYear = PERIODS_PER_YEAR_15M, riskFree = 0) {
  if (returns.length < 2) return 0;
  const excess = returns.map((r) => r - riskFree / periodsPerYear);
  const mean = excess.reduce((a, b) => a + b, 0) / excess.length;
  let variance = 0;
  for (const r of excess) {
    const d = r - mean;
    variance += d * d;
  }
  const stdev = Math.sqrt(variance / (excess.length - 1));
  if (stdev === 0) return 0;
  return (mean / stdev) * Math.sqrt(periodsPerYear);
}

export function sortino(returns, periodsPerYear = PERIODS_PER_YEAR_15M, riskFree = 0) {
  if (returns.length < 2) return 0;
  const excess = returns.map((r) => r - riskFree / periodsPerYear);
  const mean = excess.reduce((a, b) => a + b, 0) / excess.length;
  let downside = 0;
  let downCount = 0;
  for (const r of excess) {
    if (r < 0) {
      downside += r * r;
      downCount += 1;
    }
  }
  if (downCount === 0) return 0;
  const downsideStdev = Math.sqrt(downside / downCount);
  if (downsideStdev === 0) return 0;
  return (mean / downsideStdev) * Math.sqrt(periodsPerYear);
}

export function calmar(totalReturnPct, maxDrawdownPct) {
  if (!Number.isFinite(maxDrawdownPct) || maxDrawdownPct <= 0) return 0;
  return totalReturnPct / maxDrawdownPct;
}

export function bootstrapCI(values, { samples = 1000, alpha = 0.05, seed = 13 } = {}) {
  if (values.length === 0) return { lower: 0, upper: 0, mean: 0 };
  const rng = seededRandom(seed);
  const means = [];
  for (let i = 0; i < samples; i += 1) {
    let total = 0;
    for (let k = 0; k < values.length; k += 1) {
      total += values[Math.floor(rng() * values.length)];
    }
    means.push(total / values.length);
  }
  means.sort((a, b) => a - b);
  const lowerIdx = Math.floor((alpha / 2) * means.length);
  const upperIdx = Math.min(means.length - 1, Math.floor((1 - alpha / 2) * means.length));
  const meanOfMeans = means.reduce((a, b) => a + b, 0) / means.length;
  return { lower: means[lowerIdx], upper: means[upperIdx], mean: meanOfMeans };
}

export function blockBootstrap(returns, { blockSize = 5, samples = 1000, seed = 17 } = {}) {
  if (returns.length === 0) return [];
  const rng = seededRandom(seed);
  const result = [];
  for (let i = 0; i < samples; i += 1) {
    const series = [];
    while (series.length < returns.length) {
      const start = Math.floor(rng() * returns.length);
      for (let k = 0; k < blockSize && series.length < returns.length; k += 1) {
        series.push(returns[(start + k) % returns.length]);
      }
    }
    result.push(series);
  }
  return result;
}

function seededRandom(seed) {
  let state = seed >>> 0;
  return function random() {
    state += 0x6D2B79F5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export function round(value, decimals = 2) {
  return Number(value.toFixed(decimals));
}

function percentage(value) {
  return round(value * 100, 3);
}
