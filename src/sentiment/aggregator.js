// Aggregates per-symbol headline scores around a target timestamp. Each
// headline's contribution decays exponentially with age, so a positive
// headline 30 minutes old still influences the next bar but a positive
// headline from yesterday barely does. Velocity = (recent half) - (older half)
// captures the *change* in sentiment, which often leads price moves more
// reliably than the raw level.

export const DEFAULT_HALF_LIFE_MINUTES = 90;
export const MAX_LOOKBACK_MS = 6 * 60 * 60 * 1000; // 6 hours

export class SentimentAggregator {
  constructor(store, { halfLifeMinutes = DEFAULT_HALF_LIFE_MINUTES, lookbackMs = MAX_LOOKBACK_MS } = {}) {
    this.store = store;
    this.halfLifeMs = halfLifeMinutes * 60 * 1000;
    this.lookbackMs = lookbackMs;
  }

  scoreAt(symbol, timestamp) {
    const from = timestamp - this.lookbackMs;
    const to = timestamp;
    const headlines = this.store?.selectHeadlines(symbol, { from, to }) ?? [];
    if (headlines.length === 0) {
      return { score: 0, velocity: 0, count: 0 };
    }

    const lambda = Math.LN2 / this.halfLifeMs;
    const halfWindow = timestamp - this.lookbackMs / 2;
    let weighted = 0;
    let recent = 0;
    let older = 0;
    let recentCount = 0;
    let olderCount = 0;

    for (const h of headlines) {
      const age = Math.max(0, timestamp - h.t);
      const w = Math.exp(-lambda * age);
      weighted += h.score * w;
      if (h.t >= halfWindow) {
        recent += h.score;
        recentCount += 1;
      } else {
        older += h.score;
        olderCount += 1;
      }
    }

    const meanRecent = recentCount === 0 ? 0 : recent / recentCount;
    const meanOlder = olderCount === 0 ? 0 : older / olderCount;
    return {
      score: weighted,
      velocity: meanRecent - meanOlder,
      count: headlines.length
    };
  }
}
