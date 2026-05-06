// Hard risk management: ATR-based stops, fractional position sizing, daily
// loss cap, and a max-drawdown circuit breaker. Breaches terminate the episode
// (the env returns done=true with a populated `riskEvent`). Soft drawdown
// reward shaping in the env stays as a residual nudge but no longer carries
// the policy alone.

const SESSION_DAY_MS = 24 * 60 * 60 * 1000;

export class RiskManager {
  constructor({
    atrStopMultiple = 2,
    riskPerTradePct = 0.01,
    dailyLossPct = 0.03,
    maxDrawdownPct = 0.15
  } = {}) {
    this.atrStopMultiple = atrStopMultiple;
    this.riskPerTradePct = riskPerTradePct;
    this.dailyLossPct = dailyLossPct;
    this.maxDrawdownPct = maxDrawdownPct;
    this.reset();
  }

  reset() {
    this.entryPrice = null;
    this.entryShares = 0;
    this.stopPrice = null;
    this.peakEquity = null;
    this.dailyOpenEquity = null;
    this.currentSessionDay = null;
    this.tripped = null;
  }

  rolloverIfNeeded(timestampMs, equity) {
    if (this.peakEquity === null) this.peakEquity = equity;
    const day = Math.floor(timestampMs / SESSION_DAY_MS);
    if (this.currentSessionDay !== day) {
      this.currentSessionDay = day;
      this.dailyOpenEquity = equity;
    }
  }

  // Called before the env applies the agent's intent. May veto risky entries.
  evaluatePreTrade({ intent, cash, shares, price, atrValue, equity }) {
    if (intent.side !== 'BUY' || intent.fraction === 0) {
      return { allow: true };
    }
    if (cash <= 0) {
      return { allow: false, reason: 'NO_CASH' };
    }
    if (!Number.isFinite(atrValue) || atrValue <= 0) {
      return { allow: true };
    }
    const stopDistance = this.atrStopMultiple * atrValue;
    if (stopDistance <= 0) {
      return { allow: true };
    }
    const riskCapital = equity * this.riskPerTradePct;
    const sharesByRisk = riskCapital / stopDistance;
    const sharesByCash = (cash * intent.fraction) / price;
    const targetShares = Math.max(0, Math.min(sharesByCash, sharesByRisk));
    if (targetShares <= 0) {
      return { allow: false, reason: 'SIZE_ZERO' };
    }
    return {
      allow: true,
      sizedShares: targetShares,
      stopPrice: price - stopDistance
    };
  }

  // Called after a successful BUY so the manager can record entry context.
  onBuy({ price, shares, atrValue }) {
    this.entryPrice = price;
    this.entryShares = shares;
    if (Number.isFinite(atrValue) && atrValue > 0) {
      this.stopPrice = price - this.atrStopMultiple * atrValue;
    }
  }

  onSell() {
    this.entryPrice = null;
    this.entryShares = 0;
    this.stopPrice = null;
  }

  // Called every step to detect stop-outs based on the bar's low.
  shouldForceExit({ shares, low }) {
    if (shares <= 0 || this.stopPrice === null) return null;
    if (low <= this.stopPrice) {
      return { forceExit: true, reason: 'STOP', stopPrice: this.stopPrice };
    }
    return null;
  }

  // Called at the end of each step to detect breaker breaches.
  checkBreaker({ equity }) {
    this.peakEquity = Math.max(this.peakEquity ?? equity, equity);
    if (this.dailyOpenEquity !== null) {
      const dailyLoss = (this.dailyOpenEquity - equity) / this.dailyOpenEquity;
      if (dailyLoss >= this.dailyLossPct) {
        this.tripped = 'DAILY_LOSS';
        return { breach: true, reason: 'DAILY_LOSS', loss: dailyLoss };
      }
    }
    if (this.peakEquity > 0) {
      const drawdown = (this.peakEquity - equity) / this.peakEquity;
      if (drawdown >= this.maxDrawdownPct) {
        this.tripped = 'BREAKER';
        return { breach: true, reason: 'BREAKER', drawdown };
      }
    }
    return { breach: false };
  }
}
