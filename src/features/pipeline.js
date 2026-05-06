// Canonical feature pipeline. Produces FeatureRow objects that contain both the
// legacy `state` string (for tabular Q-learning) and a normalized `vector`
// (Float32Array) suitable for neural agents. Multi-timeframe, regime, and
// microstructure features are layered on top of the v1 indicator stack.

import {
  sma,
  rsi,
  atr,
  adx,
  macd,
  bollinger,
  vwap,
  stochastic,
  cci,
  donchian,
  mfi,
  roc,
  williamsR
} from './indicators.js';
import { microstructure, volumeZScore } from './microstructure.js';
import { detectRegime } from './regime.js';
import {
  buildHigherTimeframes,
  findCompletedAggIndex,
  higherTimeframeMomentum
} from './multiTimeframe.js';
import { RollingScaler } from './normalize.js';

// Legacy bucket thresholds (must remain identical for tabular state parity).
const RETURN_BUCKETS = [-0.012, -0.004, 0.004, 0.012];
const MA_DISTANCE_BUCKETS = [-0.018, -0.006, 0.006, 0.018];
const RSI_BUCKETS = [30, 45, 55, 70];
const VOLATILITY_BUCKETS = [0.003, 0.008, 0.015, 0.03];
const VOLUME_BUCKETS = [0.75, 1.1, 1.6, 2.2];
const CANDLE_BODY_BUCKETS = [-0.01, -0.003, 0.003, 0.01];

const HOURLY_BARS = 4;
const DAILY_BARS = 25;

export function bucket(value, thresholds) {
  for (let index = 0; index < thresholds.length; index += 1) {
    if (value < thresholds[index]) return index;
  }
  return thresholds.length;
}

export function buildFeatureRows(candles, options = {}) {
  const warmup = options.warmup ?? 20;
  const legacyOnly = options.legacyOnly === true;
  if (candles.length <= warmup + 2) {
    throw new Error(`Need more candles: ${candles.length} provided, warmup is ${warmup}`);
  }

  const closes = candles.map((c) => c.close);
  const highs = candles.map((c) => c.high);
  const lows = candles.map((c) => c.low);
  const volumes = candles.map((c) => c.volume);

  const atrSeries = closes.map((_, i) => atr(highs, lows, closes, i, 14));
  const aggregates = legacyOnly ? null : buildHigherTimeframes(candles, { hourlyBars: HOURLY_BARS, dailyBars: DAILY_BARS });
  const scaler = legacyOnly ? null : new RollingScaler({ window: 200 });

  const rows = [];

  for (let index = warmup; index < candles.length; index += 1) {
    const candle = candles[index];
    const previous = candles[index - 1];

    const ret1 = pct(candle.close, previous.close);
    const ret3 = pct(candle.close, candles[index - 3].close);
    const ret8 = pct(candle.close, candles[index - 8].close);
    const fastMa = sma(closes, index, 5);
    const slowMa = sma(closes, index, 20);
    const volumeMa = sma(volumes, index, 20);
    const rsi14 = rsi(closes, index, 14);
    const volatility = meanAbsoluteReturn(closes, index, 12);
    const candleBody = (candle.close - candle.open) / candle.open;
    const upperWick = (candle.high - Math.max(candle.open, candle.close)) / candle.open;
    const lowerWick = (Math.min(candle.open, candle.close) - candle.low) / candle.open;

    const stateParts = [
      bucket(ret1, RETURN_BUCKETS),
      bucket(ret3, RETURN_BUCKETS),
      bucket(ret8, RETURN_BUCKETS),
      bucket((candle.close - fastMa) / fastMa, MA_DISTANCE_BUCKETS),
      bucket((fastMa - slowMa) / slowMa, MA_DISTANCE_BUCKETS),
      bucket(rsi14, RSI_BUCKETS),
      bucket(volatility, VOLATILITY_BUCKETS),
      bucket(volumeMa === 0 ? 1 : candle.volume / volumeMa, VOLUME_BUCKETS),
      bucket(candleBody, CANDLE_BODY_BUCKETS),
      upperWick > lowerWick ? 1 : 0
    ];

    const legacyRow = {
      index,
      timestamp: candle.timestamp,
      time: candle.time,
      open: candle.open,
      high: candle.high,
      low: candle.low,
      close: candle.close,
      volume: candle.volume,
      features: {
        ret1,
        ret3,
        ret8,
        fastMa,
        slowMa,
        rsi14,
        volatility,
        volumeRatio: volumeMa === 0 ? 1 : candle.volume / volumeMa,
        candleBody,
        upperWick,
        lowerWick
      },
      state: stateParts.join('|')
    };

    if (legacyOnly) {
      rows.push(legacyRow);
      continue;
    }

    const atrValue = atrSeries[index];
    const macdValue = macd(closes, index);
    const bb = bollinger(closes, index, 20, 2);
    const vwapValue = vwap(highs, lows, closes, volumes, index, 20);
    const stoch = stochastic(highs, lows, closes, index, 14, 3, 3);
    const cciValue = cci(highs, lows, closes, index, 20);
    const dc = donchian(highs, lows, index, 20);
    const mfiValue = mfi(highs, lows, closes, volumes, index, 14);
    const rocValue = roc(closes, index, 10);
    const williamsValue = williamsR(highs, lows, closes, index, 14);
    const adxValue = adx(highs, lows, closes, index, 14);

    const micro = microstructure(candles, index, atrValue);
    const volZ = volumeZScore(volumes, index, 20);

    const hourlyAggIdx = findCompletedAggIndex(aggregates.hourly, index, HOURLY_BARS);
    const dailyAggIdx = findCompletedAggIndex(aggregates.daily, index, DAILY_BARS);
    const hourlyMomentum = hourlyAggIdx >= 0
      ? higherTimeframeMomentum(aggregates.hourly, hourlyAggIdx, 3)
      : { return: 0, direction: 0 };
    const dailyMomentum = dailyAggIdx >= 0
      ? higherTimeframeMomentum(aggregates.daily, dailyAggIdx, 2)
      : { return: 0, direction: 0 };

    const indicators = {
      ret1,
      ret3,
      ret8,
      smaFast: fastMa,
      smaSlow: slowMa,
      rsi14,
      atr14: atrValue,
      adx14: adxValue.adx,
      plusDi: adxValue.plusDi,
      minusDi: adxValue.minusDi,
      macdLine: macdValue.line,
      macdSignal: macdValue.signal,
      macdHist: macdValue.histogram,
      bbUpper: bb.upper,
      bbLower: bb.lower,
      bbWidth: bb.width,
      bbPercentB: bb.percentB,
      vwap20: vwapValue,
      stochK: stoch.k,
      stochD: stoch.d,
      cci20: cciValue,
      donchianPosition: dc.position,
      mfi14: mfiValue,
      roc10: rocValue,
      williamsR14: williamsValue,
      volumeRatio: volumeMa === 0 ? 1 : candle.volume / volumeMa,
      volumeZ: volZ,
      hourlyReturn3: hourlyMomentum.return,
      dailyReturn2: dailyMomentum.return,
      vwapDistance: !Number.isFinite(vwapValue) || vwapValue === 0
        ? 0
        : (candle.close - vwapValue) / vwapValue
    };

    const regime = detectRegime({
      adxValue: adxValue.adx,
      atrValue,
      atrSeries,
      closes,
      index,
      lookback: 60
    });

    const sentiment = options.sentimentProvider
      ? options.sentimentProvider.scoreAt(options.symbol ?? '', candle.timestamp)
      : { score: 0, velocity: 0, count: 0 };
    const sentimentLog = sentiment.count > 0 ? Math.log1p(sentiment.count) : 0;

    const featureNames = Object.keys(indicators);
    for (const name of featureNames) scaler.observe(name, indicators[name]);
    for (const name of Object.keys(micro)) scaler.observe(`micro.${name}`, micro[name]);
    scaler.observe('sentiment.score', sentiment.score);
    scaler.observe('sentiment.velocity', sentiment.velocity);
    scaler.observe('sentiment.count', sentimentLog);

    const vectorEntries = [];
    for (const name of featureNames) vectorEntries.push(scaler.scale(name, indicators[name]));
    for (const name of Object.keys(micro)) vectorEntries.push(scaler.scale(`micro.${name}`, micro[name]));
    vectorEntries.push(regime.trendScore);
    vectorEntries.push(regime.rangeScore);
    vectorEntries.push(regime.volatilityPercentile);
    vectorEntries.push(scaler.scale('sentiment.score', sentiment.score));
    vectorEntries.push(scaler.scale('sentiment.velocity', sentiment.velocity));
    vectorEntries.push(scaler.scale('sentiment.count', sentimentLog));
    const vector = Float32Array.from(vectorEntries);

    rows.push({
      ...legacyRow,
      indicators,
      regime,
      micro,
      sentiment,
      vector
    });
  }

  return rows;
}

function meanAbsoluteReturn(closes, index, length) {
  let total = 0;
  for (let offset = 0; offset < length; offset += 1) {
    total += Math.abs(pct(closes[index - offset], closes[index - offset - 1]));
  }
  return total / length;
}

function pct(current, previous) {
  return previous === 0 ? 0 : (current - previous) / previous;
}

export const FEATURE_VECTOR_NAMES = [
  'ret1', 'ret3', 'ret8', 'smaFast', 'smaSlow', 'rsi14', 'atr14',
  'adx14', 'plusDi', 'minusDi', 'macdLine', 'macdSignal', 'macdHist',
  'bbUpper', 'bbLower', 'bbWidth', 'bbPercentB', 'vwap20', 'stochK',
  'stochD', 'cci20', 'donchianPosition', 'mfi14', 'roc10', 'williamsR14',
  'volumeRatio', 'volumeZ', 'hourlyReturn3', 'dailyReturn2', 'vwapDistance',
  'micro.bodyPct', 'micro.bodyToRange', 'micro.wickImbalance',
  'micro.upperWickPct', 'micro.lowerWickPct', 'micro.gap', 'micro.rangePct',
  'micro.rangeExpansion',
  'regime.trendScore', 'regime.rangeScore', 'regime.volatilityPercentile',
  'sentiment.score', 'sentiment.velocity', 'sentiment.count'
];
