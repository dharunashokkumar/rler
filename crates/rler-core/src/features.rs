use crate::data::Candle;
use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

const RETURN_BUCKETS: [f64; 4] = [-0.012, -0.004, 0.004, 0.012];
const MA_DISTANCE_BUCKETS: [f64; 4] = [-0.018, -0.006, 0.006, 0.018];
const RSI_BUCKETS: [f64; 4] = [30.0, 45.0, 55.0, 70.0];
const VOLATILITY_BUCKETS: [f64; 4] = [0.003, 0.008, 0.015, 0.03];
const VOLUME_BUCKETS: [f64; 4] = [0.75, 1.1, 1.6, 2.2];
const CANDLE_BODY_BUCKETS: [f64; 4] = [-0.01, -0.003, 0.003, 0.01];
const HOURLY_BARS: usize = 4;
const DAILY_BARS: usize = 25;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeatureRow {
    pub index: usize,
    pub timestamp: i64,
    pub time: String,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub volume: f64,
    pub features: LegacyFeatures,
    pub state: String,
    pub indicators: Indicators,
    pub regime: Regime,
    pub micro: Microstructure,
    pub sentiment: Sentiment,
    pub vector: Vec<f64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyFeatures {
    pub ret1: f64,
    pub ret3: f64,
    pub ret8: f64,
    pub fast_ma: f64,
    pub slow_ma: f64,
    pub rsi14: f64,
    pub volatility: f64,
    pub volume_ratio: f64,
    pub candle_body: f64,
    pub upper_wick: f64,
    pub lower_wick: f64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Indicators {
    pub ret1: f64,
    pub ret3: f64,
    pub ret8: f64,
    pub sma_fast: f64,
    pub sma_slow: f64,
    pub rsi14: f64,
    pub atr14: f64,
    pub adx14: f64,
    pub plus_di: f64,
    pub minus_di: f64,
    pub macd_line: f64,
    pub macd_signal: f64,
    pub macd_hist: f64,
    pub bb_upper: f64,
    pub bb_lower: f64,
    pub bb_width: f64,
    pub bb_percent_b: f64,
    pub vwap20: f64,
    pub stoch_k: f64,
    pub stoch_d: f64,
    pub cci20: f64,
    pub donchian_position: f64,
    pub mfi14: f64,
    pub roc10: f64,
    pub williams_r14: f64,
    pub volume_ratio: f64,
    pub volume_z: f64,
    pub hourly_return3: f64,
    pub daily_return2: f64,
    pub vwap_distance: f64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Microstructure {
    pub body_pct: f64,
    pub body_to_range: f64,
    pub wick_imbalance: f64,
    pub upper_wick_pct: f64,
    pub lower_wick_pct: f64,
    pub gap: f64,
    pub range_pct: f64,
    pub range_expansion: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Regime {
    pub trend_strength: String,
    pub trend_score: f64,
    pub volatility: String,
    pub volatility_percentile: f64,
    pub range_bound: String,
    pub range_score: f64,
}

impl Default for Regime {
    fn default() -> Self {
        Self {
            trend_strength: "unknown".to_string(),
            trend_score: 0.0,
            volatility: "unknown".to_string(),
            volatility_percentile: 0.5,
            range_bound: "unknown".to_string(),
            range_score: 0.0,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sentiment {
    pub score: f64,
    pub velocity: f64,
    pub count: f64,
}

pub fn bucket(value: f64, thresholds: &[f64]) -> usize {
    for (index, threshold) in thresholds.iter().enumerate() {
        if value < *threshold {
            return index;
        }
    }
    thresholds.len()
}

pub fn build_feature_rows(candles: &[Candle]) -> Result<Vec<FeatureRow>> {
    build_feature_rows_with_options(candles, 20, false)
}

pub fn build_feature_rows_with_options(
    candles: &[Candle],
    warmup: usize,
    legacy_only: bool,
) -> Result<Vec<FeatureRow>> {
    if candles.len() <= warmup + 2 {
        anyhow::bail!(
            "Need more candles: {} provided, warmup is {}",
            candles.len(),
            warmup
        );
    }
    let closes: Vec<f64> = candles.iter().map(|c| c.close).collect();
    let highs: Vec<f64> = candles.iter().map(|c| c.high).collect();
    let lows: Vec<f64> = candles.iter().map(|c| c.low).collect();
    let volumes: Vec<f64> = candles.iter().map(|c| c.volume).collect();
    let atr_series: Vec<f64> = (0..closes.len())
        .map(|i| atr(&highs, &lows, &closes, i, 14))
        .collect();
    let aggregates = if legacy_only {
        None
    } else {
        Some(build_higher_timeframes(candles))
    };
    let mut scaler = RollingScaler::new(200);
    let mut rows = Vec::new();

    for index in warmup..candles.len() {
        let candle = &candles[index];
        let previous = &candles[index - 1];
        let ret1 = pct(candle.close, previous.close);
        let ret3 = pct(candle.close, candles[index - 3].close);
        let ret8 = pct(candle.close, candles[index - 8].close);
        let fast_ma = sma(&closes, index, 5);
        let slow_ma = sma(&closes, index, 20);
        let volume_ma = sma(&volumes, index, 20);
        let rsi14 = rsi(&closes, index, 14);
        let volatility = mean_absolute_return(&closes, index, 12);
        let candle_body = (candle.close - candle.open) / candle.open;
        let upper_wick = (candle.high - candle.open.max(candle.close)) / candle.open;
        let lower_wick = (candle.open.min(candle.close) - candle.low) / candle.open;
        let volume_ratio = if volume_ma == 0.0 {
            1.0
        } else {
            candle.volume / volume_ma
        };

        let state_parts = [
            bucket(ret1, &RETURN_BUCKETS),
            bucket(ret3, &RETURN_BUCKETS),
            bucket(ret8, &RETURN_BUCKETS),
            bucket((candle.close - fast_ma) / fast_ma, &MA_DISTANCE_BUCKETS),
            bucket((fast_ma - slow_ma) / slow_ma, &MA_DISTANCE_BUCKETS),
            bucket(rsi14, &RSI_BUCKETS),
            bucket(volatility, &VOLATILITY_BUCKETS),
            bucket(volume_ratio, &VOLUME_BUCKETS),
            bucket(candle_body, &CANDLE_BODY_BUCKETS),
            if upper_wick > lower_wick { 1 } else { 0 },
        ];
        let legacy = LegacyFeatures {
            ret1,
            ret3,
            ret8,
            fast_ma,
            slow_ma,
            rsi14,
            volatility,
            volume_ratio,
            candle_body,
            upper_wick,
            lower_wick,
        };

        let mut indicators = Indicators {
            ret1,
            ret3,
            ret8,
            sma_fast: fast_ma,
            sma_slow: slow_ma,
            rsi14,
            volume_ratio,
            ..Indicators::default()
        };
        let mut regime = Regime::default();
        let mut micro = Microstructure::default();
        let sentiment = Sentiment::default();
        let mut vector = Vec::new();

        if !legacy_only {
            let atr_value = atr_series[index];
            let macd_value = macd(&closes, index, 12, 26, 9);
            let bb = bollinger(&closes, index, 20, 2.0);
            let vwap_value = vwap(&highs, &lows, &closes, &volumes, index, 20);
            let stoch = stochastic(&highs, &lows, &closes, index, 14, 3, 3);
            let cci_value = cci(&highs, &lows, &closes, index, 20);
            let dc = donchian(&highs, &lows, index, 20);
            let mfi_value = mfi(&highs, &lows, &closes, &volumes, index, 14);
            let roc_value = roc(&closes, index, 10);
            let williams_value = williams_r(&highs, &lows, &closes, index, 14);
            let adx_value = adx(&highs, &lows, &closes, index, 14);
            micro = microstructure(candles, index, atr_value);
            let vol_z = volume_z_score(&volumes, index, 20);

            let (hourly_return3, daily_return2) = if let Some(aggregates) = &aggregates {
                let hourly_idx = find_completed_agg_index(&aggregates.hourly, index, HOURLY_BARS);
                let daily_idx = find_completed_agg_index(&aggregates.daily, index, DAILY_BARS);
                let hourly = hourly_idx
                    .map(|i| higher_timeframe_momentum(&aggregates.hourly, i, 3).0)
                    .unwrap_or(0.0);
                let daily = daily_idx
                    .map(|i| higher_timeframe_momentum(&aggregates.daily, i, 2).0)
                    .unwrap_or(0.0);
                (hourly, daily)
            } else {
                (0.0, 0.0)
            };

            indicators = Indicators {
                ret1,
                ret3,
                ret8,
                sma_fast: fast_ma,
                sma_slow: slow_ma,
                rsi14,
                atr14: atr_value,
                adx14: adx_value.adx,
                plus_di: adx_value.plus_di,
                minus_di: adx_value.minus_di,
                macd_line: macd_value.line,
                macd_signal: macd_value.signal,
                macd_hist: macd_value.histogram,
                bb_upper: bb.upper,
                bb_lower: bb.lower,
                bb_width: bb.width,
                bb_percent_b: bb.percent_b,
                vwap20: vwap_value,
                stoch_k: stoch.k,
                stoch_d: stoch.d,
                cci20: cci_value,
                donchian_position: dc.position,
                mfi14: mfi_value,
                roc10: roc_value,
                williams_r14: williams_value,
                volume_ratio,
                volume_z: vol_z,
                hourly_return3,
                daily_return2,
                vwap_distance: if !vwap_value.is_finite() || vwap_value == 0.0 {
                    0.0
                } else {
                    (candle.close - vwap_value) / vwap_value
                },
            };
            regime = detect_regime(adx_value.adx, atr_value, &atr_series, &closes, index, 60);

            for (name, value) in indicator_entries(&indicators) {
                scaler.observe(name, value);
            }
            for (name, value) in micro_entries(&micro) {
                scaler.observe(name, value);
            }
            scaler.observe("sentiment.score", sentiment.score);
            scaler.observe("sentiment.velocity", sentiment.velocity);
            scaler.observe("sentiment.count", 0.0);

            for (name, value) in indicator_entries(&indicators) {
                vector.push(scaler.scale(name, value));
            }
            for (name, value) in micro_entries(&micro) {
                vector.push(scaler.scale(name, value));
            }
            vector.push(regime.trend_score);
            vector.push(regime.range_score);
            vector.push(regime.volatility_percentile);
            vector.push(scaler.scale("sentiment.score", sentiment.score));
            vector.push(scaler.scale("sentiment.velocity", sentiment.velocity));
            vector.push(scaler.scale("sentiment.count", 0.0));
        }

        rows.push(FeatureRow {
            index,
            timestamp: candle.timestamp,
            time: candle.time.clone(),
            open: candle.open,
            high: candle.high,
            low: candle.low,
            close: candle.close,
            volume: candle.volume,
            features: legacy,
            state: state_parts.map(|part| part.to_string()).join("|"),
            indicators,
            regime,
            micro,
            sentiment,
            vector,
        });
    }
    Ok(rows)
}

pub fn sma(values: &[f64], index: usize, length: usize) -> f64 {
    if index + 1 < length {
        return f64::NAN;
    }
    (0..length)
        .map(|offset| values[index - offset])
        .sum::<f64>()
        / length as f64
}

pub fn ema_series(values: &[f64], length: usize) -> Vec<f64> {
    let mut result = vec![f64::NAN; values.len()];
    if values.len() < length {
        return result;
    }
    let seed = values.iter().take(length).sum::<f64>() / length as f64;
    result[length - 1] = seed;
    let k = 2.0 / (length as f64 + 1.0);
    for i in length..values.len() {
        result[i] = values[i] * k + result[i - 1] * (1.0 - k);
    }
    result
}

pub fn rsi(closes: &[f64], index: usize, length: usize) -> f64 {
    if index < length {
        return f64::NAN;
    }
    let mut gains = 0.0;
    let mut losses = 0.0;
    for offset in 0..length {
        let change = closes[index - offset] - closes[index - offset - 1];
        if change >= 0.0 {
            gains += change;
        } else {
            losses += -change;
        }
    }
    if losses == 0.0 {
        100.0
    } else {
        let rs = gains / losses;
        100.0 - 100.0 / (1.0 + rs)
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Macd {
    pub line: f64,
    pub signal: f64,
    pub histogram: f64,
}

pub fn macd(closes: &[f64], index: usize, fast: usize, slow: usize, signal_len: usize) -> Macd {
    if index + 1 < slow + signal_len {
        return Macd {
            line: f64::NAN,
            signal: f64::NAN,
            histogram: f64::NAN,
        };
    }
    let slice = &closes[..=index];
    let fast_ema = ema_series(slice, fast);
    let slow_ema = ema_series(slice, slow);
    let macd_series: Vec<f64> = fast_ema
        .iter()
        .zip(slow_ema.iter())
        .map(|(fast, slow)| fast - slow)
        .collect();
    let Some(valid_from) = macd_series.iter().position(|v| v.is_finite()) else {
        return Macd {
            line: f64::NAN,
            signal: f64::NAN,
            histogram: f64::NAN,
        };
    };
    let signal_series = ema_series(&macd_series[valid_from..], signal_len);
    let line = macd_series[index];
    let signal = *signal_series.last().unwrap_or(&f64::NAN);
    Macd {
        line,
        signal,
        histogram: line - signal,
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Bollinger {
    pub upper: f64,
    pub lower: f64,
    pub width: f64,
    pub percent_b: f64,
}

pub fn bollinger(closes: &[f64], index: usize, length: usize, mult: f64) -> Bollinger {
    let mean = sma(closes, index, length);
    if !mean.is_finite() {
        return Bollinger {
            upper: f64::NAN,
            lower: f64::NAN,
            width: f64::NAN,
            percent_b: f64::NAN,
        };
    }
    let sum_sq = (0..length)
        .map(|offset| {
            let diff = closes[index - offset] - mean;
            diff * diff
        })
        .sum::<f64>();
    let stdev = (sum_sq / length as f64).sqrt();
    let upper = mean + mult * stdev;
    let lower = mean - mult * stdev;
    let width = if mean == 0.0 {
        0.0
    } else {
        (upper - lower) / mean
    };
    let percent_b = if upper == lower {
        0.5
    } else {
        (closes[index] - lower) / (upper - lower)
    };
    Bollinger {
        upper,
        lower,
        width,
        percent_b,
    }
}

pub fn atr(highs: &[f64], lows: &[f64], closes: &[f64], index: usize, length: usize) -> f64 {
    if index < length {
        return f64::NAN;
    }
    let mut total = 0.0;
    for offset in 0..length {
        let i = index - offset;
        let tr = (highs[i] - lows[i])
            .max((highs[i] - closes[i - 1]).abs())
            .max((lows[i] - closes[i - 1]).abs());
        total += tr;
    }
    total / length as f64
}

#[derive(Debug, Clone, Copy)]
pub struct Adx {
    pub adx: f64,
    pub plus_di: f64,
    pub minus_di: f64,
}

pub fn adx(highs: &[f64], lows: &[f64], closes: &[f64], index: usize, length: usize) -> Adx {
    if index < length * 2 {
        return Adx {
            adx: f64::NAN,
            plus_di: f64::NAN,
            minus_di: f64::NAN,
        };
    }
    let mut tr_sum = 0.0;
    let mut plus_dm_sum = 0.0;
    let mut minus_dm_sum = 0.0;
    let mut dxs = Vec::new();
    for offset in (0..=(length * 2 - 1)).rev() {
        let i = index - offset;
        let up_move = highs[i] - highs[i - 1];
        let down_move = lows[i - 1] - lows[i];
        let plus_dm = if up_move > down_move && up_move > 0.0 {
            up_move
        } else {
            0.0
        };
        let minus_dm = if down_move > up_move && down_move > 0.0 {
            down_move
        } else {
            0.0
        };
        let tr = (highs[i] - lows[i])
            .max((highs[i] - closes[i - 1]).abs())
            .max((lows[i] - closes[i - 1]).abs());
        tr_sum = tr_sum - tr_sum / length as f64 + tr;
        plus_dm_sum = plus_dm_sum - plus_dm_sum / length as f64 + plus_dm;
        minus_dm_sum = minus_dm_sum - minus_dm_sum / length as f64 + minus_dm;
        if offset < length {
            let plus_di = if tr_sum == 0.0 {
                0.0
            } else {
                (plus_dm_sum / tr_sum) * 100.0
            };
            let minus_di = if tr_sum == 0.0 {
                0.0
            } else {
                (minus_dm_sum / tr_sum) * 100.0
            };
            let sum = plus_di + minus_di;
            let dx = if sum == 0.0 {
                0.0
            } else {
                ((plus_di - minus_di).abs() / sum) * 100.0
            };
            dxs.push((dx, plus_di, minus_di));
        }
    }
    let adx = dxs.iter().map(|v| v.0).sum::<f64>() / dxs.len() as f64;
    let last = dxs
        .last()
        .copied()
        .unwrap_or((f64::NAN, f64::NAN, f64::NAN));
    Adx {
        adx,
        plus_di: last.1,
        minus_di: last.2,
    }
}

pub fn vwap(
    highs: &[f64],
    lows: &[f64],
    closes: &[f64],
    volumes: &[f64],
    index: usize,
    length: usize,
) -> f64 {
    if index + 1 < length {
        return f64::NAN;
    }
    let mut pv_sum = 0.0;
    let mut v_sum = 0.0;
    for offset in 0..length {
        let i = index - offset;
        let typical = (highs[i] + lows[i] + closes[i]) / 3.0;
        pv_sum += typical * volumes[i];
        v_sum += volumes[i];
    }
    if v_sum == 0.0 {
        closes[index]
    } else {
        pv_sum / v_sum
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Stochastic {
    pub k: f64,
    pub d: f64,
}

pub fn stochastic(
    highs: &[f64],
    lows: &[f64],
    closes: &[f64],
    index: usize,
    length: usize,
    smooth_k: usize,
    smooth_d: usize,
) -> Stochastic {
    if index + 1 < length + smooth_k + smooth_d {
        return Stochastic {
            k: f64::NAN,
            d: f64::NAN,
        };
    }
    let mut raw_ks = Vec::new();
    for s in 0..(smooth_k + smooth_d - 1) {
        let i = index - s;
        let mut highest = f64::NEG_INFINITY;
        let mut lowest = f64::INFINITY;
        for offset in 0..length {
            highest = highest.max(highs[i - offset]);
            lowest = lowest.min(lows[i - offset]);
        }
        let range = highest - lowest;
        raw_ks.insert(
            0,
            if range == 0.0 {
                50.0
            } else {
                ((closes[i] - lowest) / range) * 100.0
            },
        );
    }
    let mut ks = Vec::new();
    for i in (smooth_k - 1)..raw_ks.len() {
        let total = (0..smooth_k).map(|j| raw_ks[i - j]).sum::<f64>();
        ks.push(total / smooth_k as f64);
    }
    let d = ks.iter().rev().take(smooth_d).sum::<f64>() / smooth_d as f64;
    Stochastic {
        k: *ks.last().unwrap_or(&f64::NAN),
        d,
    }
}

pub fn cci(highs: &[f64], lows: &[f64], closes: &[f64], index: usize, length: usize) -> f64 {
    if index + 1 < length {
        return f64::NAN;
    }
    let typicals: Vec<f64> = (0..length)
        .map(|offset| {
            let i = index - offset;
            (highs[i] + lows[i] + closes[i]) / 3.0
        })
        .collect();
    let mean = typicals.iter().sum::<f64>() / typicals.len() as f64;
    let mean_dev = typicals.iter().map(|v| (v - mean).abs()).sum::<f64>() / typicals.len() as f64;
    if mean_dev == 0.0 {
        0.0
    } else {
        (typicals[0] - mean) / (0.015 * mean_dev)
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Donchian {
    pub position: f64,
}

pub fn donchian(highs: &[f64], lows: &[f64], index: usize, length: usize) -> Donchian {
    if index + 1 < length {
        return Donchian { position: f64::NAN };
    }
    let mut upper = f64::NEG_INFINITY;
    let mut lower = f64::INFINITY;
    for offset in 0..length {
        upper = upper.max(highs[index - offset]);
        lower = lower.min(lows[index - offset]);
    }
    let range = upper - lower;
    Donchian {
        position: if range == 0.0 {
            0.5
        } else {
            (highs[index] - lower) / range
        },
    }
}

pub fn mfi(
    highs: &[f64],
    lows: &[f64],
    closes: &[f64],
    volumes: &[f64],
    index: usize,
    length: usize,
) -> f64 {
    if index < length {
        return f64::NAN;
    }
    let mut positive = 0.0;
    let mut negative = 0.0;
    for offset in 0..length {
        let i = index - offset;
        let typical = (highs[i] + lows[i] + closes[i]) / 3.0;
        let prev = (highs[i - 1] + lows[i - 1] + closes[i - 1]) / 3.0;
        let money_flow = typical * volumes[i];
        if typical > prev {
            positive += money_flow;
        } else if typical < prev {
            negative += money_flow;
        }
    }
    if negative == 0.0 {
        100.0
    } else {
        let ratio = positive / negative;
        100.0 - 100.0 / (1.0 + ratio)
    }
}

pub fn roc(closes: &[f64], index: usize, length: usize) -> f64 {
    if index < length {
        return f64::NAN;
    }
    let past = closes[index - length];
    if past == 0.0 {
        0.0
    } else {
        ((closes[index] - past) / past) * 100.0
    }
}

pub fn williams_r(highs: &[f64], lows: &[f64], closes: &[f64], index: usize, length: usize) -> f64 {
    if index + 1 < length {
        return f64::NAN;
    }
    let mut highest = f64::NEG_INFINITY;
    let mut lowest = f64::INFINITY;
    for offset in 0..length {
        highest = highest.max(highs[index - offset]);
        lowest = lowest.min(lows[index - offset]);
    }
    let range = highest - lowest;
    if range == 0.0 {
        -50.0
    } else {
        ((highest - closes[index]) / range) * -100.0
    }
}

pub fn microstructure(candles: &[Candle], index: usize, atr_value: f64) -> Microstructure {
    let candle = &candles[index];
    let previous = candles.get(index.wrapping_sub(1));
    let range = (candle.high - candle.low).max(1e-9);
    let body = candle.close - candle.open;
    let upper_wick = candle.high - candle.open.max(candle.close);
    let lower_wick = candle.open.min(candle.close) - candle.low;
    Microstructure {
        body_pct: body / candle.open,
        body_to_range: body.abs() / range,
        wick_imbalance: (upper_wick - lower_wick) / range,
        upper_wick_pct: upper_wick / candle.open,
        lower_wick_pct: lower_wick / candle.open,
        gap: previous
            .map(|p| (candle.open - p.close) / p.close)
            .unwrap_or(0.0),
        range_pct: range / candle.open,
        range_expansion: if atr_value.is_finite() && atr_value > 0.0 {
            range / atr_value
        } else {
            1.0
        },
    }
}

pub fn volume_z_score(volumes: &[f64], index: usize, length: usize) -> f64 {
    if index + 1 < length {
        return 0.0;
    }
    let mean = (0..length)
        .map(|offset| volumes[index - offset])
        .sum::<f64>()
        / length as f64;
    let variance = (0..length)
        .map(|offset| {
            let d = volumes[index - offset] - mean;
            d * d
        })
        .sum::<f64>()
        / length as f64;
    let stdev = variance.sqrt();
    if stdev == 0.0 {
        0.0
    } else {
        (volumes[index] - mean) / stdev
    }
}

#[derive(Debug, Clone)]
struct HigherTimeframes {
    hourly: Vec<Candle>,
    daily: Vec<Candle>,
}

fn build_higher_timeframes(candles: &[Candle]) -> HigherTimeframes {
    HigherTimeframes {
        hourly: aggregate(candles, HOURLY_BARS),
        daily: aggregate(candles, DAILY_BARS),
    }
}

fn aggregate(candles: &[Candle], bar_count: usize) -> Vec<Candle> {
    let mut aggregated = Vec::new();
    let mut start = 0;
    while start + bar_count <= candles.len() {
        let slice = &candles[start..start + bar_count];
        let last = slice.last().expect("non-empty aggregate slice");
        aggregated.push(Candle {
            timestamp: last.timestamp,
            time: last.time.clone(),
            open: slice[0].open,
            high: slice
                .iter()
                .map(|c| c.high)
                .fold(f64::NEG_INFINITY, f64::max),
            low: slice.iter().map(|c| c.low).fold(f64::INFINITY, f64::min),
            close: last.close,
            volume: slice.iter().map(|c| c.volume).sum(),
        });
        start += bar_count;
    }
    aggregated
}

fn find_completed_agg_index(
    aggregated: &[Candle],
    base_index: usize,
    bars_per_agg: usize,
) -> Option<usize> {
    if aggregated.is_empty() {
        return None;
    }
    let completed = (base_index + 1) / bars_per_agg;
    if completed == 0 {
        None
    } else {
        Some(aggregated.len().min(completed) - 1)
    }
}

fn higher_timeframe_momentum(
    aggregated: &[Candle],
    agg_index: usize,
    lookback: usize,
) -> (f64, f64) {
    if agg_index < lookback {
        return (0.0, 0.0);
    }
    let past = aggregated[agg_index - lookback].close;
    let now = aggregated[agg_index].close;
    if past == 0.0 {
        (0.0, 0.0)
    } else {
        let ret = (now - past) / past;
        (ret, ret.signum())
    }
}

fn detect_regime(
    adx_value: f64,
    atr_value: f64,
    atr_series: &[f64],
    closes: &[f64],
    index: usize,
    lookback: usize,
) -> Regime {
    let (trend_strength, trend_score) = if !adx_value.is_finite() {
        ("unknown", 0.0)
    } else if adx_value < 15.0 {
        ("no_trend", 0.0)
    } else if adx_value < 25.0 {
        ("weak", 1.0)
    } else if adx_value < 40.0 {
        ("strong", 2.0)
    } else {
        ("very_strong", 3.0)
    };
    let (volatility, volatility_percentile) =
        volatility_percentile(atr_value, atr_series, index, lookback);
    let (range_bound, range_score) = range_bound(closes, index, lookback);
    Regime {
        trend_strength: trend_strength.to_string(),
        trend_score,
        volatility: volatility.to_string(),
        volatility_percentile,
        range_bound: range_bound.to_string(),
        range_score,
    }
}

fn volatility_percentile(
    atr_value: f64,
    atr_series: &[f64],
    index: usize,
    lookback: usize,
) -> (&'static str, f64) {
    if !atr_value.is_finite() {
        return ("unknown", 0.5);
    }
    let mut window = Vec::new();
    for offset in 0..lookback {
        if let Some(v) = index.checked_sub(offset).and_then(|i| atr_series.get(i)) {
            if v.is_finite() {
                window.push(*v);
            }
        }
    }
    if window.len() < 5 {
        return ("unknown", 0.5);
    }
    window.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let rank = window.iter().take_while(|v| **v <= atr_value).count();
    let percentile = rank as f64 / window.len() as f64;
    let label = if percentile < 0.25 {
        "low"
    } else if percentile < 0.6 {
        "medium"
    } else if percentile < 0.85 {
        "high"
    } else {
        "extreme"
    };
    (label, percentile)
}

fn range_bound(closes: &[f64], index: usize, lookback: usize) -> (&'static str, f64) {
    let start = (index + 1).saturating_sub(lookback);
    let window = &closes[start..=index];
    if window.len() < 10 {
        return ("unknown", 0.0);
    }
    let max = window.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let min = window.iter().copied().fold(f64::INFINITY, f64::min);
    let span = max - min;
    if span == 0.0 {
        return ("tight_range", 0.0);
    }
    let mean_abs_step = window
        .windows(2)
        .map(|pair| (pair[1] - pair[0]).abs())
        .sum::<f64>()
        / (window.len() - 1) as f64;
    let ratio = mean_abs_step / span;
    if ratio < 0.05 {
        ("range", 1.0)
    } else if ratio < 0.12 {
        ("mixed", 2.0)
    } else {
        ("trending", 3.0)
    }
}

#[derive(Debug, Clone)]
struct RollingScaler {
    window: usize,
    history: BTreeMap<&'static str, Vec<f64>>,
}

impl RollingScaler {
    fn new(window: usize) -> Self {
        Self {
            window,
            history: BTreeMap::new(),
        }
    }

    fn observe(&mut self, name: &'static str, value: f64) {
        if !value.is_finite() {
            return;
        }
        let arr = self.history.entry(name).or_default();
        arr.push(value);
        if arr.len() > self.window {
            arr.remove(0);
        }
    }

    fn scale(&self, name: &'static str, value: f64) -> f64 {
        if !value.is_finite() {
            return 0.0;
        }
        let Some(arr) = self.history.get(name) else {
            return 0.0;
        };
        if arr.len() < 5 {
            return 0.0;
        }
        let mean = arr.iter().sum::<f64>() / arr.len() as f64;
        let variance = arr
            .iter()
            .map(|v| {
                let d = *v - mean;
                d * d
            })
            .sum::<f64>()
            / arr.len() as f64;
        let stdev = variance.sqrt();
        if stdev == 0.0 {
            0.0
        } else {
            ((value - mean) / stdev).clamp(-5.0, 5.0)
        }
    }
}

fn indicator_entries(indicators: &Indicators) -> [(&'static str, f64); 30] {
    [
        ("ret1", indicators.ret1),
        ("ret3", indicators.ret3),
        ("ret8", indicators.ret8),
        ("smaFast", indicators.sma_fast),
        ("smaSlow", indicators.sma_slow),
        ("rsi14", indicators.rsi14),
        ("atr14", indicators.atr14),
        ("adx14", indicators.adx14),
        ("plusDi", indicators.plus_di),
        ("minusDi", indicators.minus_di),
        ("macdLine", indicators.macd_line),
        ("macdSignal", indicators.macd_signal),
        ("macdHist", indicators.macd_hist),
        ("bbUpper", indicators.bb_upper),
        ("bbLower", indicators.bb_lower),
        ("bbWidth", indicators.bb_width),
        ("bbPercentB", indicators.bb_percent_b),
        ("vwap20", indicators.vwap20),
        ("stochK", indicators.stoch_k),
        ("stochD", indicators.stoch_d),
        ("cci20", indicators.cci20),
        ("donchianPosition", indicators.donchian_position),
        ("mfi14", indicators.mfi14),
        ("roc10", indicators.roc10),
        ("williamsR14", indicators.williams_r14),
        ("volumeRatio", indicators.volume_ratio),
        ("volumeZ", indicators.volume_z),
        ("hourlyReturn3", indicators.hourly_return3),
        ("dailyReturn2", indicators.daily_return2),
        ("vwapDistance", indicators.vwap_distance),
    ]
}

fn micro_entries(micro: &Microstructure) -> [(&'static str, f64); 8] {
    [
        ("micro.bodyPct", micro.body_pct),
        ("micro.bodyToRange", micro.body_to_range),
        ("micro.wickImbalance", micro.wick_imbalance),
        ("micro.upperWickPct", micro.upper_wick_pct),
        ("micro.lowerWickPct", micro.lower_wick_pct),
        ("micro.gap", micro.gap),
        ("micro.rangePct", micro.range_pct),
        ("micro.rangeExpansion", micro.range_expansion),
    ]
}

fn mean_absolute_return(closes: &[f64], index: usize, length: usize) -> f64 {
    (0..length)
        .map(|offset| pct(closes[index - offset], closes[index - offset - 1]).abs())
        .sum::<f64>()
        / length as f64
}

fn pct(current: f64, previous: f64) -> f64 {
    if previous == 0.0 {
        0.0
    } else {
        (current - previous) / previous
    }
}
