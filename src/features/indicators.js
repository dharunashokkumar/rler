// Pure-function technical indicators. Each operates on full series + an index,
// looking only at past data (no lookahead). Out-of-bounds windows return NaN.

export function sma(values, index, length) {
  if (index + 1 < length) return NaN;
  let total = 0;
  for (let offset = 0; offset < length; offset += 1) {
    total += values[index - offset];
  }
  return total / length;
}

export function ema(values, index, length, prevEma = null) {
  if (index + 1 < length) return NaN;
  if (prevEma === null || Number.isNaN(prevEma)) {
    return sma(values, index, length);
  }
  const k = 2 / (length + 1);
  return values[index] * k + prevEma * (1 - k);
}

export function emaSeries(values, length) {
  const result = new Array(values.length).fill(NaN);
  if (values.length < length) return result;
  let seed = 0;
  for (let i = 0; i < length; i += 1) seed += values[i];
  result[length - 1] = seed / length;
  const k = 2 / (length + 1);
  for (let i = length; i < values.length; i += 1) {
    result[i] = values[i] * k + result[i - 1] * (1 - k);
  }
  return result;
}

export function rsi(closes, index, length) {
  if (index < length) return NaN;
  let gains = 0;
  let losses = 0;
  for (let offset = 0; offset < length; offset += 1) {
    const change = closes[index - offset] - closes[index - offset - 1];
    if (change >= 0) gains += change;
    else losses += -change;
  }
  if (losses === 0) return 100;
  const rs = gains / losses;
  return 100 - 100 / (1 + rs);
}

export function macd(closes, index, fast = 12, slow = 26, signal = 9) {
  if (index + 1 < slow + signal) {
    return { line: NaN, signal: NaN, histogram: NaN };
  }
  const fastEma = emaSeries(closes.slice(0, index + 1), fast);
  const slowEma = emaSeries(closes.slice(0, index + 1), slow);
  const macdSeries = fastEma.map((value, i) => value - slowEma[i]);
  const validFrom = macdSeries.findIndex((v) => Number.isFinite(v));
  if (validFrom < 0) return { line: NaN, signal: NaN, histogram: NaN };
  const signalSeries = emaSeries(macdSeries.slice(validFrom), signal);
  const line = macdSeries[index];
  const sig = signalSeries[signalSeries.length - 1];
  return { line, signal: sig, histogram: line - sig };
}

export function bollinger(closes, index, length = 20, mult = 2) {
  const mean = sma(closes, index, length);
  if (!Number.isFinite(mean)) return { mean: NaN, upper: NaN, lower: NaN, width: NaN, percentB: NaN };
  let sumSq = 0;
  for (let offset = 0; offset < length; offset += 1) {
    const diff = closes[index - offset] - mean;
    sumSq += diff * diff;
  }
  const stdev = Math.sqrt(sumSq / length);
  const upper = mean + mult * stdev;
  const lower = mean - mult * stdev;
  const width = mean === 0 ? 0 : (upper - lower) / mean;
  const percentB = upper === lower ? 0.5 : (closes[index] - lower) / (upper - lower);
  return { mean, upper, lower, width, percentB };
}

export function atr(highs, lows, closes, index, length = 14) {
  if (index < length) return NaN;
  let total = 0;
  for (let offset = 0; offset < length; offset += 1) {
    const i = index - offset;
    const tr = Math.max(
      highs[i] - lows[i],
      Math.abs(highs[i] - closes[i - 1]),
      Math.abs(lows[i] - closes[i - 1])
    );
    total += tr;
  }
  return total / length;
}

export function adx(highs, lows, closes, index, length = 14) {
  if (index < length * 2) return { adx: NaN, plusDi: NaN, minusDi: NaN };
  let trSum = 0;
  let plusDmSum = 0;
  let minusDmSum = 0;
  const dxs = [];

  for (let offset = length * 2 - 1; offset >= 0; offset -= 1) {
    const i = index - offset;
    const upMove = highs[i] - highs[i - 1];
    const downMove = lows[i - 1] - lows[i];
    const plusDm = upMove > downMove && upMove > 0 ? upMove : 0;
    const minusDm = downMove > upMove && downMove > 0 ? downMove : 0;
    const tr = Math.max(
      highs[i] - lows[i],
      Math.abs(highs[i] - closes[i - 1]),
      Math.abs(lows[i] - closes[i - 1])
    );
    trSum = trSum - trSum / length + tr;
    plusDmSum = plusDmSum - plusDmSum / length + plusDm;
    minusDmSum = minusDmSum - minusDmSum / length + minusDm;
    if (offset < length) {
      const plusDi = trSum === 0 ? 0 : (plusDmSum / trSum) * 100;
      const minusDi = trSum === 0 ? 0 : (minusDmSum / trSum) * 100;
      const sum = plusDi + minusDi;
      const dx = sum === 0 ? 0 : (Math.abs(plusDi - minusDi) / sum) * 100;
      dxs.push({ dx, plusDi, minusDi });
    }
  }

  const adxValue = dxs.reduce((acc, v) => acc + v.dx, 0) / dxs.length;
  const last = dxs[dxs.length - 1];
  return { adx: adxValue, plusDi: last.plusDi, minusDi: last.minusDi };
}

export function obv(closes, volumes, index) {
  if (index < 1) return 0;
  let total = 0;
  for (let i = 1; i <= index; i += 1) {
    if (closes[i] > closes[i - 1]) total += volumes[i];
    else if (closes[i] < closes[i - 1]) total -= volumes[i];
  }
  return total;
}

export function vwap(highs, lows, closes, volumes, index, length = 20) {
  if (index + 1 < length) return NaN;
  let pvSum = 0;
  let vSum = 0;
  for (let offset = 0; offset < length; offset += 1) {
    const i = index - offset;
    const typical = (highs[i] + lows[i] + closes[i]) / 3;
    pvSum += typical * volumes[i];
    vSum += volumes[i];
  }
  return vSum === 0 ? closes[index] : pvSum / vSum;
}

export function stochastic(highs, lows, closes, index, length = 14, smoothK = 3, smoothD = 3) {
  if (index + 1 < length + smoothK + smoothD) return { k: NaN, d: NaN };
  const rawKs = [];
  for (let s = 0; s < smoothK + smoothD - 1; s += 1) {
    const i = index - s;
    let highest = -Infinity;
    let lowest = Infinity;
    for (let offset = 0; offset < length; offset += 1) {
      highest = Math.max(highest, highs[i - offset]);
      lowest = Math.min(lowest, lows[i - offset]);
    }
    const range = highest - lowest;
    rawKs.unshift(range === 0 ? 50 : ((closes[i] - lowest) / range) * 100);
  }
  const ks = [];
  for (let i = smoothK - 1; i < rawKs.length; i += 1) {
    let total = 0;
    for (let j = 0; j < smoothK; j += 1) total += rawKs[i - j];
    ks.push(total / smoothK);
  }
  let dTotal = 0;
  for (const v of ks.slice(-smoothD)) dTotal += v;
  return { k: ks[ks.length - 1], d: dTotal / smoothD };
}

export function cci(highs, lows, closes, index, length = 20) {
  if (index + 1 < length) return NaN;
  const typicals = [];
  for (let offset = 0; offset < length; offset += 1) {
    const i = index - offset;
    typicals.push((highs[i] + lows[i] + closes[i]) / 3);
  }
  const mean = typicals.reduce((a, b) => a + b, 0) / typicals.length;
  const meanDev = typicals.reduce((a, b) => a + Math.abs(b - mean), 0) / typicals.length;
  if (meanDev === 0) return 0;
  return (typicals[0] - mean) / (0.015 * meanDev);
}

export function donchian(highs, lows, index, length = 20) {
  if (index + 1 < length) return { upper: NaN, lower: NaN, mid: NaN, position: NaN };
  let upper = -Infinity;
  let lower = Infinity;
  for (let offset = 0; offset < length; offset += 1) {
    upper = Math.max(upper, highs[index - offset]);
    lower = Math.min(lower, lows[index - offset]);
  }
  const mid = (upper + lower) / 2;
  const range = upper - lower;
  const position = range === 0 ? 0.5 : (highs[index] - lower) / range;
  return { upper, lower, mid, position };
}

export function mfi(highs, lows, closes, volumes, index, length = 14) {
  if (index < length) return NaN;
  let positive = 0;
  let negative = 0;
  for (let offset = 0; offset < length; offset += 1) {
    const i = index - offset;
    const typical = (highs[i] + lows[i] + closes[i]) / 3;
    const prevTypical = (highs[i - 1] + lows[i - 1] + closes[i - 1]) / 3;
    const moneyFlow = typical * volumes[i];
    if (typical > prevTypical) positive += moneyFlow;
    else if (typical < prevTypical) negative += moneyFlow;
  }
  if (negative === 0) return 100;
  const ratio = positive / negative;
  return 100 - 100 / (1 + ratio);
}

export function roc(closes, index, length = 10) {
  if (index < length) return NaN;
  const past = closes[index - length];
  return past === 0 ? 0 : ((closes[index] - past) / past) * 100;
}

export function williamsR(highs, lows, closes, index, length = 14) {
  if (index + 1 < length) return NaN;
  let highest = -Infinity;
  let lowest = Infinity;
  for (let offset = 0; offset < length; offset += 1) {
    highest = Math.max(highest, highs[index - offset]);
    lowest = Math.min(lows[index - offset], lowest);
  }
  const range = highest - lowest;
  return range === 0 ? -50 : ((highest - closes[index]) / range) * -100;
}
