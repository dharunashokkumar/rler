import { ActionSpaceV1, ActionSpaceV2 } from './actionSpace.js';

// Legacy 3-action constant retained for callers that still index by name.
export const ACTIONS = ['HOLD', 'BUY', 'SELL'];

export class TradingEnvironment {
  constructor(featureRows, config = {}, options = {}) {
    if (featureRows.length < 3) {
      throw new Error('TradingEnvironment requires at least 3 feature rows');
    }

    this.rows = featureRows;
    this.initialCash = config.portfolio?.initialCash ?? 100000;
    this.costRate = (config.portfolio?.transactionCostBps ?? 5) / 10000;
    this.overtradePenalty = config.reward?.overtradePenalty ?? 0.0002;
    this.invalidActionPenalty = config.reward?.invalidActionPenalty ?? 0.0005;
    this.drawdownPenalty = config.reward?.drawdownPenalty ?? 0.05;
    this.maxDrawdownPct = config.risk?.maxDrawdownPct ?? 0.15;

    this.actionSpace = options.actionSpace ?? new ActionSpaceV1();
    this.riskManager = options.riskManager ?? null;

    this.reset();
  }

  reset() {
    this.index = 0;
    this.cash = this.initialCash;
    this.shares = 0;
    this.tradeCount = 0;
    this.invalidActionCount = 0;
    this.peakValue = this.initialCash;
    this.equityCurve = [{
      time: this.rows[0].time,
      value: this.initialCash,
      cash: this.cash,
      shares: this.shares,
      price: this.rows[0].close
    }];
    this.trades = [];
    if (this.riskManager) {
      this.riskManager.reset();
      this.riskManager.rolloverIfNeeded(this.rows[0].timestamp ?? 0, this.initialCash);
    }
    return this.currentState();
  }

  currentState() {
    const position = this.shares > 0 ? 1 : 0;
    return `${this.rows[this.index].state}|p${position}`;
  }

  validActionIndexes() {
    return this.actionSpace.validMask({ shares: this.shares, cash: this.cash });
  }

  step(actionIndex) {
    const intent = this.actionSpace.intent(actionIndex);
    const row = this.rows[this.index];
    const nextRow = this.rows[this.index + 1];
    const beforeValue = this.valueAt(row.close);
    const atrValue = row.indicators?.atr14;

    let didTrade = false;
    let invalidAction = false;
    let riskEvent = null;
    let forcedExit = null;

    // 1. Pre-action stop check. The bar's low triggers stops before the agent acts.
    if (this.riskManager) {
      this.riskManager.rolloverIfNeeded(row.timestamp ?? 0, beforeValue);
      forcedExit = this.riskManager.shouldForceExit({ shares: this.shares, low: row.low });
      if (forcedExit && this.shares > 0) {
        const fillPrice = forcedExit.stopPrice ?? row.low;
        const gross = this.shares * fillPrice;
        const fee = gross * this.costRate;
        this.cash += gross - fee;
        this.recordTrade(row, 'SELL', this.shares, fillPrice, fee);
        this.shares = 0;
        this.tradeCount += 1;
        didTrade = true;
        riskEvent = forcedExit.reason;
        this.riskManager.onSell();
      }
    }

    // 2. Apply agent intent (if not pre-empted into HOLD by the stop).
    if (!forcedExit && intent.side === 'BUY') {
      if (this.cash > 0) {
        const baseShares = (this.cash * intent.fraction) / (row.close * (1 + this.costRate));
        let sharesToBuy = baseShares;
        let stopPrice = null;
        if (this.riskManager) {
          const evaluation = this.riskManager.evaluatePreTrade({
            intent,
            cash: this.cash,
            shares: this.shares,
            price: row.close,
            atrValue,
            equity: beforeValue
          });
          if (!evaluation.allow) {
            invalidAction = true;
            sharesToBuy = 0;
          } else if (Number.isFinite(evaluation.sizedShares)) {
            sharesToBuy = Math.min(baseShares, evaluation.sizedShares);
            stopPrice = evaluation.stopPrice ?? null;
          }
        }
        if (sharesToBuy > 0 && !invalidAction) {
          const gross = sharesToBuy * row.close;
          const fee = gross * this.costRate;
          this.cash -= gross + fee;
          this.shares += sharesToBuy;
          didTrade = true;
          this.recordTrade(row, 'BUY', sharesToBuy, row.close, fee);
          if (this.riskManager) {
            this.riskManager.onBuy({ price: row.close, shares: sharesToBuy, atrValue });
            if (stopPrice !== null) this.riskManager.stopPrice = stopPrice;
          }
        } else if (!invalidAction && intent.side === 'BUY') {
          invalidAction = true;
        }
      } else {
        invalidAction = true;
      }
    } else if (!forcedExit && intent.side === 'SELL') {
      if (this.shares > 0) {
        const sharesToSell = Math.min(this.shares, this.shares * intent.fraction);
        if (sharesToSell > 0) {
          const gross = sharesToSell * row.close;
          const fee = gross * this.costRate;
          this.cash += gross - fee;
          this.recordTrade(row, 'SELL', sharesToSell, row.close, fee);
          this.shares -= sharesToSell;
          didTrade = true;
          if (this.riskManager && this.shares === 0) {
            this.riskManager.onSell();
          }
        } else {
          invalidAction = true;
        }
      } else {
        invalidAction = true;
      }
    }

    if (didTrade && !forcedExit) {
      this.tradeCount += 1;
    }

    // 3. Compute reward and equity tracking on next bar's close.
    const afterValue = this.valueAt(nextRow.close);
    this.peakValue = Math.max(this.peakValue, afterValue);
    const drawdown = this.peakValue === 0 ? 0 : (this.peakValue - afterValue) / this.peakValue;

    let reward = beforeValue === 0 ? 0 : (afterValue - beforeValue) / beforeValue;
    if (didTrade) {
      reward -= this.overtradePenalty;
    }
    if (invalidAction) {
      reward -= this.invalidActionPenalty;
      this.invalidActionCount += 1;
    }
    if (drawdown > this.maxDrawdownPct) {
      reward -= (drawdown - this.maxDrawdownPct) * this.drawdownPenalty;
    }

    // 4. Hard breaker check (terminates the episode).
    let breaker = null;
    if (this.riskManager) {
      breaker = this.riskManager.checkBreaker({ equity: afterValue });
      if (breaker.breach) {
        riskEvent = breaker.reason;
      }
    }

    this.index += 1;
    const done = this.index >= this.rows.length - 1 || Boolean(breaker?.breach);
    const nextState = done ? null : this.currentState();

    this.equityCurve.push({
      time: nextRow.time,
      value: afterValue,
      cash: this.cash,
      shares: this.shares,
      price: nextRow.close,
      drawdown
    });

    return {
      state: row.state,
      action: intent.label,
      actionIndex,
      reward,
      nextState,
      done,
      row,
      nextRow,
      beforeValue,
      afterValue,
      didTrade,
      invalidAction,
      drawdown,
      riskEvent
    };
  }

  valueAt(price) {
    return this.cash + this.shares * price;
  }

  snapshot() {
    const row = this.rows[this.index];
    return {
      time: row.time,
      cash: this.cash,
      shares: this.shares,
      price: row.close,
      value: this.valueAt(row.close),
      tradeCount: this.tradeCount,
      invalidActionCount: this.invalidActionCount
    };
  }

  recordTrade(row, action, shares, price, fee) {
    this.trades.push({
      time: row.time,
      action,
      shares,
      price,
      fee
    });
  }
}

export { ActionSpaceV1, ActionSpaceV2 };
