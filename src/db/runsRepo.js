import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { applyMigrations } from './migrations.js';

let cachedDb = null;
let cachedPath = null;

export async function openRunsRepo({ dbPath = 'runs/rler.db' } = {}) {
  const absolute = path.resolve(dbPath);
  if (cachedDb && cachedPath === absolute) {
    return new RunsRepo(cachedDb);
  }

  mkdirSync(path.dirname(absolute), { recursive: true });

  const db = new DatabaseSync(absolute);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  applyMigrations(db);

  cachedDb = db;
  cachedPath = absolute;
  return new RunsRepo(db);
}

export function closeRunsRepo() {
  if (cachedDb) {
    try {
      cachedDb.close();
    } catch {
      // ignore
    }
    cachedDb = null;
    cachedPath = null;
  }
}

export class RunsRepo {
  constructor(db) {
    this.db = db;
  }

  createRun({ kind, symbol, timeframe, config }) {
    const stmt = this.db.prepare(`
      INSERT INTO runs (kind, symbol, timeframe, started_at, status, config_json)
      VALUES (?, ?, ?, ?, 'running', ?)
    `);
    const result = stmt.run(kind, symbol, timeframe, new Date().toISOString(), JSON.stringify(config ?? {}));
    return Number(result.lastInsertRowid);
  }

  finalizeRun(runId, { status = 'completed', summary = null, error = null } = {}) {
    this.db.prepare(`
      UPDATE runs
      SET finished_at = ?, status = ?, summary_json = ?, error_message = ?
      WHERE id = ?
    `).run(
      new Date().toISOString(),
      status,
      summary ? JSON.stringify(summary) : null,
      error ?? null,
      runId
    );
  }

  recordEpisode(runId, { idx, returnPct, epsilon, loss }) {
    this.db.prepare(`
      INSERT INTO episodes (run_id, idx, return_pct, epsilon, loss)
      VALUES (?, ?, ?, ?, ?)
    `).run(runId, idx, returnPct ?? null, epsilon ?? null, loss ?? null);
  }

  recordSteps(runId, steps) {
    if (!steps || steps.length === 0) {
      return;
    }
    const stmt = this.db.prepare(`
      INSERT INTO steps (run_id, t, action, reward, equity, drawdown)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    this.db.exec('BEGIN');
    try {
      for (const row of steps) {
        stmt.run(runId, row.t, row.action, row.reward, row.equity, row.drawdown ?? null);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  recordTrades(runId, trades) {
    if (!trades || trades.length === 0) {
      return;
    }
    const stmt = this.db.prepare(`
      INSERT INTO trades (run_id, t, side, shares, price, fee)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    this.db.exec('BEGIN');
    try {
      for (const row of trades) {
        stmt.run(runId, row.time, row.action, row.shares, row.price, row.fee);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  recordMetric(runId, key, value, t = new Date().toISOString()) {
    this.db.prepare(`
      INSERT INTO metrics (run_id, t, key, value)
      VALUES (?, ?, ?, ?)
    `).run(runId, t, key, value);
  }

  recordModel(runId, { path: modelPath, kind, actionSpaceVersion = 1, sha = null }) {
    this.db.prepare(`
      INSERT INTO models (run_id, path, kind, action_space_version, sha, saved_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(runId, modelPath, kind, actionSpaceVersion, sha, new Date().toISOString());
  }

  recordJournal(runId, { level = 'info', msg, data = null, t = new Date().toISOString() }) {
    this.db.prepare(`
      INSERT INTO journal (run_id, t, level, msg, data_json)
      VALUES (?, ?, ?, ?, ?)
    `).run(runId, t, level, msg, data ? JSON.stringify(data) : null);
  }

  recordAlert({ runId = null, type, severity, payload = null, t = new Date().toISOString() }) {
    this.db.prepare(`
      INSERT INTO alerts (run_id, t, type, severity, payload_json)
      VALUES (?, ?, ?, ?, ?)
    `).run(runId, t, type, severity, payload ? JSON.stringify(payload) : null);
  }

  listRuns({ limit = 50, kind = null, symbol = null } = {}) {
    let sql = 'SELECT * FROM runs';
    const where = [];
    const params = [];
    if (kind) {
      where.push('kind = ?');
      params.push(kind);
    }
    if (symbol) {
      where.push('symbol = ?');
      params.push(symbol);
    }
    if (where.length > 0) {
      sql += ` WHERE ${where.join(' AND ')}`;
    }
    sql += ' ORDER BY started_at DESC LIMIT ?';
    params.push(limit);
    return this.db.prepare(sql).all(...params).map(deserializeRun);
  }

  getRun(runId) {
    const row = this.db.prepare('SELECT * FROM runs WHERE id = ?').get(runId);
    return row ? deserializeRun(row) : null;
  }

  getEquityCurve(runId) {
    return this.db.prepare(`
      SELECT t, equity, drawdown FROM steps WHERE run_id = ? ORDER BY t ASC
    `).all(runId);
  }

  countRuns() {
    return Number(this.db.prepare('SELECT COUNT(*) as c FROM runs').get().c);
  }

  recordWalkforwardFold(runId, { fold, trainStart, trainEnd, testStart, testEnd, summary }) {
    this.db.prepare(`
      INSERT INTO walkforward_runs (run_id, fold, train_start, train_end, test_start, test_end, summary_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(runId, fold, trainStart, trainEnd, testStart, testEnd, JSON.stringify(summary));
  }

  recordMcSample(runId, sampleIdx, metric) {
    this.db.prepare(`
      INSERT INTO mc_samples (run_id, sample_idx, metric_json)
      VALUES (?, ?, ?)
    `).run(runId, sampleIdx, JSON.stringify(metric));
  }

  listWalkforwardFolds(runId) {
    return this.db.prepare(`
      SELECT fold, train_start, train_end, test_start, test_end, summary_json
      FROM walkforward_runs WHERE run_id = ? ORDER BY fold
    `).all(runId).map((row) => ({
      fold: row.fold,
      trainStart: row.train_start,
      trainEnd: row.train_end,
      testStart: row.test_start,
      testEnd: row.test_end,
      summary: safeParse(row.summary_json)
    }));
  }
}

function deserializeRun(row) {
  return {
    id: Number(row.id),
    kind: row.kind,
    symbol: row.symbol,
    timeframe: row.timeframe,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    status: row.status,
    config: safeParse(row.config_json),
    summary: safeParse(row.summary_json),
    error: row.error_message
  };
}

function safeParse(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
