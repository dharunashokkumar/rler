// Market-regime detection. Combines ADX (trend strength), ATR percentile (volatility),
// and a simple Hurst-lite range estimator (rangeBound). Returns labeled buckets so
// the tabular agent can use the regime as part of its discretized state.

export function detectRegime({ adxValue, atrValue, atrSeries, closes, index, lookback = 60 }) {
  const trendBucket = trendStrength(adxValue);
  const volBucket = volatilityPercentile(atrValue, atrSeries, index, lookback);
  const rangeBound = isRangeBound(closes, index, lookback);
  return {
    trendStrength: trendBucket.label,
    trendScore: trendBucket.score,
    volatility: volBucket.label,
    volatilityPercentile: volBucket.percentile,
    rangeBound: rangeBound.label,
    rangeScore: rangeBound.score
  };
}

function trendStrength(adxValue) {
  if (!Number.isFinite(adxValue)) return { label: 'unknown', score: 0 };
  if (adxValue < 15) return { label: 'no_trend', score: 0 };
  if (adxValue < 25) return { label: 'weak', score: 1 };
  if (adxValue < 40) return { label: 'strong', score: 2 };
  return { label: 'very_strong', score: 3 };
}

function volatilityPercentile(atrValue, atrSeries, index, lookback) {
  if (!Number.isFinite(atrValue)) return { label: 'unknown', percentile: 0.5 };
  const window = [];
  for (let offset = 0; offset < lookback; offset += 1) {
    const v = atrSeries[index - offset];
    if (Number.isFinite(v)) window.push(v);
  }
  if (window.length < 5) return { label: 'unknown', percentile: 0.5 };
  const sorted = window.slice().sort((a, b) => a - b);
  let rank = 0;
  while (rank < sorted.length && sorted[rank] <= atrValue) rank += 1;
  const percentile = rank / sorted.length;
  let label;
  if (percentile < 0.25) label = 'low';
  else if (percentile < 0.6) label = 'medium';
  else if (percentile < 0.85) label = 'high';
  else label = 'extreme';
  return { label, percentile };
}

function isRangeBound(closes, index, lookback) {
  const window = closes.slice(Math.max(0, index - lookback + 1), index + 1);
  if (window.length < 10) return { label: 'unknown', score: 0 };
  const max = Math.max(...window);
  const min = Math.min(...window);
  const span = max - min;
  if (span === 0) return { label: 'tight_range', score: 0 };
  const meanAbsStep = window.slice(1).reduce(
    (acc, value, i) => acc + Math.abs(value - window[i]),
    0
  ) / (window.length - 1);
  const ratio = meanAbsStep / span;
  if (ratio < 0.05) return { label: 'range', score: 1 };
  if (ratio < 0.12) return { label: 'mixed', score: 2 };
  return { label: 'trending', score: 3 };
}
