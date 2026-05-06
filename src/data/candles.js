export function normalizeCandles(rawCandles) {
  const byTimestamp = new Map();

  for (const raw of rawCandles) {
    const candle = normalizeCandle(raw);
    if (!candle) {
      continue;
    }
    byTimestamp.set(candle.timestamp, candle);
  }

  const candles = [...byTimestamp.values()].sort((a, b) => a.timestamp - b.timestamp);
  if (candles.length < 30) {
    throw new Error(`Need at least 30 candles for v1; received ${candles.length}`);
  }
  return candles;
}

export function normalizeCandle(raw) {
  const timestamp = parseTimestamp(raw.timestamp ?? raw.time ?? raw.datetime ?? raw.date);
  const open = numberOrNull(raw.open);
  const high = numberOrNull(raw.high);
  const low = numberOrNull(raw.low);
  const close = numberOrNull(raw.close);
  const volume = numberOrNull(raw.volume ?? 0);

  if (![timestamp, open, high, low, close, volume].every(Number.isFinite)) {
    return null;
  }

  if (open <= 0 || high <= 0 || low <= 0 || close <= 0 || high < low) {
    return null;
  }

  return {
    timestamp,
    time: new Date(timestamp).toISOString(),
    open,
    high,
    low,
    close,
    volume
  };
}

export function parseTimestamp(value) {
  if (value instanceof Date) {
    return value.getTime();
  }

  if (typeof value === 'number') {
    return value < 10_000_000_000 ? value * 1000 : value;
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) {
      return parseTimestamp(Number(trimmed));
    }
    return Date.parse(trimmed);
  }

  return NaN;
}

export function candlesToCsv(candles) {
  const lines = ['timestamp,open,high,low,close,volume'];
  for (const candle of candles) {
    lines.push([
      candle.time,
      formatNumber(candle.open),
      formatNumber(candle.high),
      formatNumber(candle.low),
      formatNumber(candle.close),
      Math.round(candle.volume)
    ].join(','));
  }
  return `${lines.join('\n')}\n`;
}

function numberOrNull(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function formatNumber(value) {
  return Number(value).toFixed(4).replace(/\.?0+$/, '');
}
