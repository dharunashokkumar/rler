import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Monitor } from '../src/services/monitor.js';
import { openRunsRepo, closeRunsRepo } from '../src/db/runsRepo.js';

test('monitor emits drawdown alert when threshold breached', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rler-mon-'));
  try {
    const repo = await openRunsRepo({ dbPath: path.join(dir, 'rler.db') });
    const monitor = new Monitor({ repo, hub: null, intervalMs: 100, thresholds: { drawdownPct: 0.05, dailyLossPct: 0.5 } });

    const id = repo.createRun({ kind: 'backtest', symbol: 'TEST.NS', timeframe: '15m', config: {} });
    repo.finalizeRun(id, {
      status: 'completed',
      summary: { totalReturnPct: -2, maxDrawdownPct: 8 }
    });

    const alerts = [];
    monitor.on('alert', (a) => alerts.push(a));
    await monitor.tick();

    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].type, 'drawdown_exceeded');
    assert.equal(alerts[0].severity, 'high');

    const persisted = repo.db.prepare('SELECT type FROM alerts').all();
    assert.equal(persisted.length, 1);
    assert.equal(persisted[0].type, 'drawdown_exceeded');
  } finally {
    closeRunsRepo();
    await rm(dir, { recursive: true, force: true });
  }
});

test('monitor stays quiet for completed runs under thresholds', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rler-mon-'));
  try {
    const repo = await openRunsRepo({ dbPath: path.join(dir, 'rler.db') });
    const monitor = new Monitor({ repo, hub: null, intervalMs: 100, thresholds: { drawdownPct: 0.5, dailyLossPct: 0.5 } });

    const id = repo.createRun({ kind: 'backtest', symbol: 'OK.NS', timeframe: '15m', config: {} });
    repo.finalizeRun(id, {
      status: 'completed',
      summary: { totalReturnPct: 1.5, maxDrawdownPct: 0.8 }
    });

    const alerts = [];
    monitor.on('alert', (a) => alerts.push(a));
    await monitor.tick();
    assert.equal(alerts.length, 0);
  } finally {
    closeRunsRepo();
    await rm(dir, { recursive: true, force: true });
  }
});
