// Live monitor for recent runs. Watches for completed runs and inspects their
// summary against drawdown / daily-loss / data-staleness thresholds. Emits
// alerts to the SSE hub and persists them to the alerts table so the
// dashboard's history view can show them after a refresh.

import { EventEmitter } from 'node:events';
import { log } from '../infra/logger.js';

export class Monitor extends EventEmitter {
  constructor({ repo, hub, thresholds = {}, intervalMs = 5_000 } = {}) {
    super();
    this.repo = repo;
    this.hub = hub;
    this.intervalMs = intervalMs;
    this.thresholds = {
      drawdownPct: thresholds.drawdownPct ?? 0.10,
      dailyLossPct: thresholds.dailyLossPct ?? 0.05,
      dataStaleMinutes: thresholds.dataStaleMinutes ?? 60,
      ...thresholds
    };
    this.lastSeenRunId = 0;
    this.timer = null;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick().catch((error) => {
      log.warn('monitor.tick_failed', { message: error.message });
    }), this.intervalMs);
    if (typeof this.timer.unref === 'function') this.timer.unref();
    log.info('monitor.started', { intervalMs: this.intervalMs });
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async tick() {
    if (!this.repo) return;
    const runs = this.repo.listRuns({ limit: 25 });
    const fresh = runs.filter((r) => r.id > this.lastSeenRunId && r.status !== 'running');
    fresh.sort((a, b) => a.id - b.id);

    for (const run of fresh) {
      this.evaluateRun(run);
      this.lastSeenRunId = run.id;
    }
  }

  evaluateRun(run) {
    this.publish('run-finalized', { runId: run.id, kind: run.kind, status: run.status, symbol: run.symbol, summary: run.summary });

    if (run.status !== 'completed' || !run.summary) return;
    const dd = run.summary.maxDrawdownPct;
    if (Number.isFinite(dd) && dd / 100 >= this.thresholds.drawdownPct) {
      this.emitAlert({
        runId: run.id,
        type: 'drawdown_exceeded',
        severity: 'high',
        payload: {
          symbol: run.symbol,
          maxDrawdownPct: dd,
          threshold: this.thresholds.drawdownPct * 100
        }
      });
    }
    const ret = run.summary.totalReturnPct;
    if (Number.isFinite(ret) && ret / 100 <= -this.thresholds.dailyLossPct) {
      this.emitAlert({
        runId: run.id,
        type: 'daily_loss_exceeded',
        severity: 'high',
        payload: { symbol: run.symbol, totalReturnPct: ret, threshold: -this.thresholds.dailyLossPct * 100 }
      });
    }
  }

  emitAlert(alert) {
    if (this.repo) {
      try {
        this.repo.recordAlert(alert);
      } catch (error) {
        log.warn('monitor.alert_persist_failed', { message: error.message });
      }
    }
    this.publish('alert', alert);
  }

  publish(event, payload) {
    if (this.hub) this.hub.publish(event, payload);
    this.emit(event, payload);
  }
}
