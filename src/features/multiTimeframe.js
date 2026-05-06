// Aggregate base 15-minute candles into higher timeframes. Aggregation always
// uses *completed* higher-TF bars only (lookback-only, no future leakage).

export function buildHigherTimeframes(candles, { hourlyBars = 4, dailyBars = 25 } = {}) {
  return {
    hourly: aggregate(candles, hourlyBars),
    daily: aggregate(candles, dailyBars)
  };
}

export function aggregate(candles, barCount) {
  const aggregated = [];
  for (let start = 0; start + barCount <= candles.length; start += barCount) {
    const slice = candles.slice(start, start + barCount);
    aggregated.push({
      timestamp: slice[slice.length - 1].timestamp,
      time: slice[slice.length - 1].time,
      open: slice[0].open,
      high: Math.max(...slice.map((c) => c.high)),
      low: Math.min(...slice.map((c) => c.low)),
      close: slice[slice.length - 1].close,
      volume: slice.reduce((acc, c) => acc + c.volume, 0)
    });
  }
  return aggregated;
}

export function findCompletedAggIndex(aggregated, baseIndex, barsPerAgg) {
  if (aggregated.length === 0) return -1;
  const completedAggs = Math.floor((baseIndex + 1) / barsPerAgg);
  if (completedAggs <= 0) return -1;
  return Math.min(aggregated.length, completedAggs) - 1;
}

export function higherTimeframeMomentum(aggregated, aggIndex, lookback = 3) {
  if (aggIndex < lookback) return { return: 0, direction: 0 };
  const past = aggregated[aggIndex - lookback].close;
  const now = aggregated[aggIndex].close;
  if (past === 0) return { return: 0, direction: 0 };
  const ret = (now - past) / past;
  return { return: ret, direction: Math.sign(ret) };
}
