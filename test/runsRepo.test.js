import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openRunsRepo, closeRunsRepo } from '../src/db/runsRepo.js';

test('runs repo records lifecycle', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rler-db-'));
  const dbPath = path.join(dir, 'rler.db');
  try {
    const repo = await openRunsRepo({ dbPath });
    const id = repo.createRun({
      kind: 'backtest',
      symbol: 'TEST.NS',
      timeframe: '15m',
      config: { foo: 1 }
    });
    assert.ok(typeof id === 'number' || typeof id === 'bigint');

    repo.recordEpisode(id, { idx: 0, returnPct: 1.5, epsilon: 0.3, loss: null });
    repo.recordSteps(id, [
      { t: '2026-01-01T00:00:00Z', action: 'BUY', reward: 0.01, equity: 100100, drawdown: 0 },
      { t: '2026-01-01T00:15:00Z', action: 'HOLD', reward: 0, equity: 100150, drawdown: 0 }
    ]);
    repo.recordTrades(id, [
      { time: '2026-01-01T00:00:00Z', action: 'BUY', shares: 10, price: 100, fee: 0.5 }
    ]);
    repo.recordMetric(id, 'sharpe', 1.42);
    repo.recordModel(id, { path: '/tmp/model.json', kind: 'tabular', actionSpaceVersion: 1 });
    repo.finalizeRun(id, { status: 'completed', summary: { totalReturnPct: 1.5 } });

    const runs = repo.listRuns({ limit: 10 });
    assert.equal(runs.length, 1);
    assert.equal(runs[0].kind, 'backtest');
    assert.equal(runs[0].status, 'completed');
    assert.equal(runs[0].summary.totalReturnPct, 1.5);

    const fetched = repo.getRun(id);
    assert.equal(fetched.symbol, 'TEST.NS');

    const equity = repo.getEquityCurve(id);
    assert.equal(equity.length, 2);
    assert.equal(equity[0].equity, 100100);

    assert.equal(repo.countRuns(), 1);
  } finally {
    closeRunsRepo();
    await rm(dir, { recursive: true, force: true });
  }
});

test('finalizeRun marks failed runs with error', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rler-db-'));
  try {
    const repo = await openRunsRepo({ dbPath: path.join(dir, 'rler.db') });
    const id = repo.createRun({ kind: 'train', symbol: 'X.NS', timeframe: '15m', config: {} });
    repo.finalizeRun(id, { status: 'failed', error: 'boom' });
    const run = repo.getRun(id);
    assert.equal(run.status, 'failed');
    assert.equal(run.error, 'boom');
  } finally {
    closeRunsRepo();
    await rm(dir, { recursive: true, force: true });
  }
});
