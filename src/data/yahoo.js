import { normalizeCandles } from './candles.js';
import { withRetry } from '../infra/retry.js';
import { log } from '../infra/logger.js';

export async function fetchYahooCandles(config) {
  const symbol = encodeURIComponent(config.symbol);
  const interval = encodeURIComponent(config.timeframe);
  const range = encodeURIComponent(config.data.yahooRange ?? '60d');
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?range=${range}&interval=${interval}&includePrePost=false`;

  const payload = await withRetry(async () => {
    const response = await fetch(url, {
      headers: { 'User-Agent': 'rler/0.1' }
    });

    if (!response.ok) {
      const error = new Error(`Yahoo request failed with HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }

    return response.json();
  }, {
    attempts: 4,
    onRetry: ({ error, attempt, delay }) => {
      log.warn('yahoo.retry', { attempt, delay, error: error.message, symbol: config.symbol });
    }
  });
  const chart = payload.chart;
  if (chart?.error) {
    throw new Error(`Yahoo error: ${chart.error.description ?? chart.error.code}`);
  }

  const result = chart?.result?.[0];
  const timestamps = result?.timestamp;
  const quote = result?.indicators?.quote?.[0];

  if (!Array.isArray(timestamps) || !quote) {
    throw new Error('Yahoo response did not include candle data');
  }

  const candles = timestamps.map((timestampSeconds, index) => ({
    timestamp: timestampSeconds * 1000,
    open: quote.open?.[index],
    high: quote.high?.[index],
    low: quote.low?.[index],
    close: quote.close?.[index],
    volume: quote.volume?.[index] ?? 0
  }));

  return normalizeCandles(candles);
}
