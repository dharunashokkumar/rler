use anyhow::Result;
use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunRecord {
    pub id: i64,
    pub kind: String,
    pub symbol: String,
    pub timeframe: String,
    pub started_at: String,
    pub finished_at: Option<String>,
    pub status: String,
    pub config: Value,
    pub summary: Option<Value>,
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlertRecord {
    pub id: i64,
    pub run_id: Option<i64>,
    pub t: String,
    pub alert_type: String,
    pub severity: String,
    pub payload: Option<Value>,
}

pub struct RunsRepo {
    db: Connection,
}

impl RunsRepo {
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        let path = path.as_ref();
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let db = Connection::open(path)?;
        db.pragma_update(None, "journal_mode", "WAL")?;
        db.pragma_update(None, "foreign_keys", "ON")?;
        let repo = Self { db };
        repo.apply_migrations()?;
        Ok(repo)
    }

    pub fn create_run(
        &self,
        kind: &str,
        symbol: &str,
        timeframe: &str,
        config: &Value,
    ) -> Result<i64> {
        self.db.execute(
            "INSERT INTO runs (kind, symbol, timeframe, started_at, status, config_json) VALUES (?1, ?2, ?3, ?4, 'running', ?5)",
            params![kind, symbol, timeframe, now(), serde_json::to_string(config)?],
        )?;
        Ok(self.db.last_insert_rowid())
    }

    pub fn finalize_run(
        &self,
        run_id: i64,
        status: &str,
        summary: Option<&Value>,
        error: Option<&str>,
    ) -> Result<()> {
        self.db.execute(
            "UPDATE runs SET finished_at = ?1, status = ?2, summary_json = ?3, error_message = ?4 WHERE id = ?5",
            params![
                now(),
                status,
                summary.map(serde_json::to_string).transpose()?,
                error,
                run_id
            ],
        )?;
        Ok(())
    }

    pub fn record_steps(&mut self, run_id: i64, steps: &[StepInsert]) -> Result<()> {
        let tx = self.db.transaction()?;
        {
            let mut stmt = tx.prepare("INSERT INTO steps (run_id, t, action, reward, equity, drawdown) VALUES (?1, ?2, ?3, ?4, ?5, ?6)")?;
            for step in steps {
                stmt.execute(params![
                    run_id,
                    step.t,
                    step.action,
                    step.reward,
                    step.equity,
                    step.drawdown
                ])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    pub fn record_trades(&mut self, run_id: i64, trades: &[TradeInsert]) -> Result<()> {
        let tx = self.db.transaction()?;
        {
            let mut stmt = tx.prepare("INSERT INTO trades (run_id, t, side, shares, price, fee) VALUES (?1, ?2, ?3, ?4, ?5, ?6)")?;
            for trade in trades {
                stmt.execute(params![
                    run_id,
                    trade.t,
                    trade.side,
                    trade.shares,
                    trade.price,
                    trade.fee
                ])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    pub fn record_walkforward_fold(
        &self,
        run_id: i64,
        fold: usize,
        train_start: &str,
        train_end: &str,
        test_start: &str,
        test_end: &str,
        summary: &Value,
    ) -> Result<()> {
        self.db.execute(
            "INSERT INTO walkforward_runs (run_id, fold, train_start, train_end, test_start, test_end, summary_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![run_id, fold as i64, train_start, train_end, test_start, test_end, serde_json::to_string(summary)?],
        )?;
        Ok(())
    }

    pub fn list_runs(
        &self,
        limit: usize,
        kind: Option<&str>,
        symbol: Option<&str>,
    ) -> Result<Vec<RunRecord>> {
        let mut sql = "SELECT id, kind, symbol, timeframe, started_at, finished_at, status, config_json, summary_json, error_message FROM runs WHERE 1=1".to_string();
        if kind.is_some() {
            sql.push_str(" AND kind = :kind");
        }
        if symbol.is_some() {
            sql.push_str(" AND symbol = :symbol");
        }
        sql.push_str(" ORDER BY started_at DESC LIMIT :limit");
        let mut stmt = self.db.prepare(&sql)?;
        let rows = stmt.query_map(
            rusqlite::named_params! {
                ":kind": kind,
                ":symbol": symbol,
                ":limit": limit as i64
            },
            run_from_row,
        )?;
        rows.collect::<std::result::Result<Vec<_>, _>>()
            .map_err(Into::into)
    }

    pub fn get_run(&self, run_id: i64) -> Result<Option<RunRecord>> {
        self.db
            .query_row(
                "SELECT id, kind, symbol, timeframe, started_at, finished_at, status, config_json, summary_json, error_message FROM runs WHERE id = ?1",
                params![run_id],
                run_from_row,
            )
            .optional()
            .map_err(Into::into)
    }

    pub fn get_equity_curve(&self, run_id: i64) -> Result<Vec<Value>> {
        let mut stmt = self
            .db
            .prepare("SELECT t, equity, drawdown FROM steps WHERE run_id = ?1 ORDER BY t ASC")?;
        let rows = stmt.query_map(params![run_id], |row| {
            Ok(serde_json::json!({
                "time": row.get::<_, String>(0)?,
                "value": row.get::<_, f64>(1)?,
                "drawdown": row.get::<_, Option<f64>>(2)?
            }))
        })?;
        rows.collect::<std::result::Result<Vec<_>, _>>()
            .map_err(Into::into)
    }

    pub fn list_alerts(&self, limit: usize) -> Result<Vec<AlertRecord>> {
        let mut stmt = self.db.prepare("SELECT id, run_id, t, type, severity, payload_json FROM alerts ORDER BY t DESC LIMIT ?1")?;
        let rows = stmt.query_map(params![limit as i64], |row| {
            let payload_text: Option<String> = row.get(5)?;
            Ok(AlertRecord {
                id: row.get(0)?,
                run_id: row.get(1)?,
                t: row.get(2)?,
                alert_type: row.get(3)?,
                severity: row.get(4)?,
                payload: payload_text.and_then(|text| serde_json::from_str(&text).ok()),
            })
        })?;
        rows.collect::<std::result::Result<Vec<_>, _>>()
            .map_err(Into::into)
    }

    fn apply_migrations(&self) -> Result<()> {
        self.db.execute_batch(BASELINE_SQL)?;
        let current: i64 = self
            .db
            .query_row(
                "SELECT COALESCE(MAX(version), 0) FROM schema_version",
                [],
                |row| row.get(0),
            )
            .unwrap_or(0);
        for (version, sql) in [(1, ""), (2, VALIDATION_SQL), (3, SENTIMENT_SQL)] {
            if version <= current {
                continue;
            }
            let tx = self.db.unchecked_transaction()?;
            if !sql.trim().is_empty() {
                tx.execute_batch(sql)?;
            }
            tx.execute(
                "INSERT OR IGNORE INTO schema_version (version, applied_at) VALUES (?1, ?2)",
                params![version, now()],
            )?;
            tx.commit()?;
        }
        Ok(())
    }
}

#[derive(Debug, Clone)]
pub struct StepInsert {
    pub t: String,
    pub action: String,
    pub reward: f64,
    pub equity: f64,
    pub drawdown: Option<f64>,
}

#[derive(Debug, Clone)]
pub struct TradeInsert {
    pub t: String,
    pub side: String,
    pub shares: f64,
    pub price: f64,
    pub fee: f64,
}

fn run_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<RunRecord> {
    let config_text: String = row.get(7)?;
    let summary_text: Option<String> = row.get(8)?;
    Ok(RunRecord {
        id: row.get(0)?,
        kind: row.get(1)?,
        symbol: row.get(2)?,
        timeframe: row.get(3)?,
        started_at: row.get(4)?,
        finished_at: row.get(5)?,
        status: row.get(6)?,
        config: serde_json::from_str(&config_text).unwrap_or(Value::Null),
        summary: summary_text.and_then(|text| serde_json::from_str(&text).ok()),
        error_message: row.get(9)?,
    })
}

fn now() -> String {
    Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

const BASELINE_SQL: &str = r#"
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
"#;

const VALIDATION_SQL: &str = r#"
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
"#;

const SENTIMENT_SQL: &str = r#"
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
"#;
