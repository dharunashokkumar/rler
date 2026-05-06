export function makeCandles(count) {
  const candles = [];
  const start = Date.parse('2026-01-05T03:45:00.000Z');
  let close = 100;

  for (let index = 0; index < count; index += 1) {
    const drift = index % 9 < 5 ? 0.6 : -0.35;
    close += drift + Math.sin(index / 3) * 0.2;
    const open = close - drift * 0.5;
    const high = Math.max(open, close) + 0.8;
    const low = Math.min(open, close) - 0.8;

    candles.push({
      timestamp: start + index * 15 * 60 * 1000,
      time: new Date(start + index * 15 * 60 * 1000).toISOString(),
      open,
      high,
      low,
      close,
      volume: 100000 + index * 1000
    });
  }

  return candles;
}
