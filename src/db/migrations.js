export const MIGRATIONS = [
  {
    version: 1,
    name: 'p1_baseline',
    sql: `
      CREATE TABLE IF NOT EXISTS schema_version (
        version INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL,
        symbol TEXT NOT NULL,
        timeframe TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        status TEXT NOT NULL DEFAULT 'running',
        config_json TEXT NOT NULL,
        summary_json TEXT,
        error_message TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_runs_started_at ON runs (started_at DESC);
      CREATE INDEX IF NOT EXISTS idx_runs_kind ON runs (kind);
      CREATE INDEX IF NOT EXISTS idx_runs_symbol ON runs (symbol);

      CREATE TABLE IF NOT EXISTS episodes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id INTEGER NOT NULL,
        idx INTEGER NOT NULL,
        return_pct REAL,
        epsilon REAL,
        loss REAL,
        FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_episodes_run ON episodes (run_id, idx);

      CREATE TABLE IF NOT EXISTS steps (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id INTEGER NOT NULL,
        t TEXT NOT NULL,
        action TEXT NOT NULL,
        reward REAL NOT NULL,
        equity REAL NOT NULL,
        drawdown REAL,
        FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_steps_run ON steps (run_id, t);

      CREATE TABLE IF NOT EXISTS trades (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id INTEGER NOT NULL,
        t TEXT NOT NULL,
        side TEXT NOT NULL,
        shares REAL NOT NULL,
        price REAL NOT NULL,
        fee REAL NOT NULL,
        FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_trades_run ON trades (run_id, t);

      CREATE TABLE IF NOT EXISTS metrics (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id INTEGER NOT NULL,
        t TEXT NOT NULL,
        key TEXT NOT NULL,
        value REAL NOT NULL,
        FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_metrics_run_key ON metrics (run_id, key);

      CREATE TABLE IF NOT EXISTS models (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id INTEGER NOT NULL,
        path TEXT NOT NULL,
        kind TEXT NOT NULL,
        action_space_version INTEGER NOT NULL DEFAULT 1,
        sha TEXT,
        saved_at TEXT NOT NULL,
        FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_models_run ON models (run_id);

      CREATE TABLE IF NOT EXISTS journal (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id INTEGER NOT NULL,
        t TEXT NOT NULL,
        level TEXT NOT NULL,
        msg TEXT NOT NULL,
        data_json TEXT,
        FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_journal_run ON journal (run_id, t);

      CREATE TABLE IF NOT EXISTS alerts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id INTEGER,
        t TEXT NOT NULL,
        type TEXT NOT NULL,
        severity TEXT NOT NULL,
        payload_json TEXT,
        FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE SET NULL
      );
      CREATE INDEX IF NOT EXISTS idx_alerts_t ON alerts (t DESC);
    `
  },
  {
    version: 2,
    name: 'p5_validation',
    sql: `
      CREATE TABLE IF NOT EXISTS walkforward_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id INTEGER NOT NULL,
        fold INTEGER NOT NULL,
        train_start TEXT NOT NULL,
        train_end TEXT NOT NULL,
        test_start TEXT NOT NULL,
        test_end TEXT NOT NULL,
        summary_json TEXT NOT NULL,
        FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_walkforward_runs_run ON walkforward_runs (run_id, fold);

      CREATE TABLE IF NOT EXISTS mc_samples (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id INTEGER NOT NULL,
        sample_idx INTEGER NOT NULL,
        metric_json TEXT NOT NULL,
        FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_mc_samples_run ON mc_samples (run_id);
    `
  },
  {
    version: 3,
    name: 'p6_sentiment',
    sql: `
      CREATE TABLE IF NOT EXISTS headlines (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        t INTEGER NOT NULL,
        source TEXT NOT NULL,
        symbol TEXT,
        title TEXT NOT NULL,
        link TEXT,
        score REAL NOT NULL DEFAULT 0,
        fetched_at INTEGER NOT NULL,
        UNIQUE(source, link, title)
      );
      CREATE INDEX IF NOT EXISTS idx_headlines_t ON headlines (t DESC);
      CREATE INDEX IF NOT EXISTS idx_headlines_symbol ON headlines (symbol, t DESC);

      CREATE TABLE IF NOT EXISTS symbol_aliases (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        symbol TEXT NOT NULL,
        alias TEXT NOT NULL,
        UNIQUE(symbol, alias)
      );
      CREATE INDEX IF NOT EXISTS idx_symbol_aliases_alias ON symbol_aliases (alias);
    `
  }
];

export function applyMigrations(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_version (
    version INTEGER PRIMARY KEY,
    applied_at TEXT NOT NULL
  );`);

  const currentRow = db.prepare('SELECT MAX(version) as v FROM schema_version').get();
  const current = currentRow?.v ?? 0;

  for (const migration of MIGRATIONS) {
    if (migration.version <= current) {
      continue;
    }
    db.exec('BEGIN');
    try {
      db.exec(migration.sql);
      db.prepare('INSERT INTO schema_version (version, applied_at) VALUES (?, ?)')
        .run(migration.version, new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return MIGRATIONS[MIGRATIONS.length - 1].version;
}
