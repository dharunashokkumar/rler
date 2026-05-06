// Rolling z-score normalizer. Maintains per-feature running statistics so the
// produced vector stays bounded and stationary across regime changes.

export class RollingScaler {
  constructor({ window = 200 } = {}) {
    this.window = window;
    this.history = new Map();
  }

  observe(name, value) {
    if (!Number.isFinite(value)) return;
    let arr = this.history.get(name);
    if (!arr) {
      arr = [];
      this.history.set(name, arr);
    }
    arr.push(value);
    if (arr.length > this.window) arr.shift();
  }

  scale(name, value) {
    if (!Number.isFinite(value)) return 0;
    const arr = this.history.get(name);
    if (!arr || arr.length < 5) return 0;
    let mean = 0;
    for (const v of arr) mean += v;
    mean /= arr.length;
    let variance = 0;
    for (const v of arr) {
      const d = v - mean;
      variance += d * d;
    }
    const stdev = Math.sqrt(variance / arr.length);
    if (stdev === 0) return 0;
    return clamp((value - mean) / stdev, -5, 5);
  }

  serialize() {
    return {
      window: this.window,
      history: Object.fromEntries(this.history)
    };
  }

  static deserialize(payload) {
    const scaler = new RollingScaler({ window: payload.window });
    scaler.history = new Map(Object.entries(payload.history ?? {}));
    return scaler;
  }
}

function clamp(value, min, max) {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}
