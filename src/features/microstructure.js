// Single-bar and short-window microstructure features.

export function microstructure(candles, index, atrValue) {
  const candle = candles[index];
  const previous = candles[index - 1];

  const range = candle.high - candle.low || 1e-9;
  const body = candle.close - candle.open;
  const bodyPct = body / candle.open;
  const upperWick = candle.high - Math.max(candle.open, candle.close);
  const lowerWick = Math.min(candle.open, candle.close) - candle.low;
  const wickImbalance = (upperWick - lowerWick) / range;
  const bodyToRange = Math.abs(body) / range;
  const gap = previous ? (candle.open - previous.close) / previous.close : 0;
  const rangePct = range / candle.open;
  const rangeExpansion = Number.isFinite(atrValue) && atrValue > 0 ? range / atrValue : 1;

  return {
    bodyPct,
    bodyToRange,
    wickImbalance,
    upperWickPct: upperWick / candle.open,
    lowerWickPct: lowerWick / candle.open,
    gap,
    rangePct,
    rangeExpansion
  };
}

export function volumeZScore(volumes, index, length = 20) {
  if (index + 1 < length) return 0;
  let mean = 0;
  for (let offset = 0; offset < length; offset += 1) mean += volumes[index - offset];
  mean /= length;
  let variance = 0;
  for (let offset = 0; offset < length; offset += 1) {
    const d = volumes[index - offset] - mean;
    variance += d * d;
  }
  const stdev = Math.sqrt(variance / length);
  return stdev === 0 ? 0 : (volumes[index] - mean) / stdev;
}
