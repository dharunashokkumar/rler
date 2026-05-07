use anyhow::Result;
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use rler_core::agent::Agent;
use rler_core::backtest::{evaluate_agent, run_training, train_agent, write_json};
use rler_core::config::{load_config, model_path, report_path, Config};
use rler_core::data::{fetch_yahoo_candles, load_candles, save_csv_candles};
use rler_core::db::{RunsRepo, StepInsert, TradeInsert};
use rler_core::features::build_feature_rows;
use rler_core::metrics::round;
use rler_core::paper::run_paper_replay;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use tower_http::services::ServeDir;

const CANDLES_PER_DAY: usize = 25;

#[derive(Clone)]
struct AppState {
    repo: Arc<Mutex<Option<RunsRepo>>>,
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt().with_env_filter("info").init();
    let port = std::env::var("PORT")
        .ok()
        .and_then(|v| v.parse::<u16>().ok())
        .unwrap_or(4173);
    let repo = RunsRepo::open("runs/rler.db").ok();
    let state = AppState {
        repo: Arc::new(Mutex::new(repo)),
    };
    let app = Router::new()
        .route("/api/status", get(status))
        .route("/api/companies", get(companies))
        .route("/api/fetch", post(fetch_candles))
        .route("/api/train", post(train))
        .route("/api/backtest", post(backtest))
        .route("/api/paper", post(paper))
        .route("/api/runs", get(runs))
        .route("/api/events", get(events))
        .route("/api/alerts", get(alerts))
        .route("/api/runs/:id/equity", get(run_equity))
        .route("/api/runs/:id", get(run_detail))
        .with_state(state)
        .fallback_service(ServeDir::new("crates/rler-web/dist"));

    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    println!("RLER dashboard running at http://localhost:{port}");
    let listener = tokio::net::TcpListener::bind(addr).await?;
    axum::serve(listener, app).await?;
    Ok(())
}

async fn status() -> Json<Value> {
    Json(json!({
        "ok": true,
        "port": std::env::var("PORT").ok().and_then(|v| v.parse::<u16>().ok()).unwrap_or(4173),
        "sampleData": "data/sample_15m.csv",
        "companyList": "data/nse_equity_list.csv"
    }))
}

async fn companies(Query(params): Query<HashMap<String, String>>) -> Result<Json<Value>, ApiError> {
    let query = params.get("q").cloned().unwrap_or_default().to_lowercase();
    let mut reader = csv::Reader::from_path("data/nse_equity_list.csv")?;
    let headers: Vec<String> = reader.headers()?.iter().map(|h| h.to_lowercase()).collect();
    let mut companies = Vec::new();
    for record in reader.records() {
        let record = record?;
        let mut row = HashMap::new();
        for (idx, header) in headers.iter().enumerate() {
            row.insert(header.as_str(), record.get(idx).unwrap_or(""));
        }
        if row.get("series").copied().unwrap_or("") != "EQ" {
            continue;
        }
        let haystack = format!(
            "{} {} {}",
            row.get("symbol").copied().unwrap_or(""),
            row.get("yahoo_symbol").copied().unwrap_or(""),
            row.get("name").copied().unwrap_or("")
        )
        .to_lowercase();
        if !query.is_empty() && !haystack.contains(&query) {
            continue;
        }
        companies.push(json!({
            "symbol": row.get("symbol").copied().unwrap_or(""),
            "yahooSymbol": row.get("yahoo_symbol").copied().unwrap_or(""),
            "name": row.get("name").copied().unwrap_or(""),
            "series": row.get("series").copied().unwrap_or(""),
            "isin": row.get("isin").copied().unwrap_or(""),
            "listedOn": row.get("listed_on").copied().unwrap_or("")
        }));
        if companies.len() >= 80 {
            break;
        }
    }
    Ok(Json(json!({ "companies": companies })))
}

async fn fetch_candles(Json(body): Json<DashboardRequest>) -> Result<Json<Value>, ApiError> {
    let config = build_dashboard_config(&body)?;
    let candles = fetch_yahoo_candles(&config).await?;
    let destination = body
        .out_path
        .clone()
        .unwrap_or_else(|| config.data.cache_path.clone());
    save_csv_candles(&candles, &destination)?;
    Ok(Json(json!({
        "candles": candles.len(),
        "path": destination,
        "first": candles.first().map(|c| c.time.clone()),
        "last": candles.last().map(|c| c.time.clone())
    })))
}

async fn train(
    State(state): State<AppState>,
    Json(body): Json<DashboardRequest>,
) -> Result<Json<Value>, ApiError> {
    let config = build_dashboard_config(&body)?;
    let candles = load_candles(&config).await?;
    let result = record_run(state, "train", &config, || {
        let trained = run_training(&candles, &config)?;
        Ok(json!({
            "symbol": config.symbol,
            "candles": candles.len(),
            "modelPath": trained.model_path,
            "featureRows": trained.feature_rows,
            "qStates": trained.q_states,
            "epsilon": trained.epsilon,
            "kind": trained.kind,
            "actionSpaceVersion": trained.action_space_version
        }))
    })?;
    Ok(Json(result))
}

async fn backtest(
    State(state): State<AppState>,
    Json(body): Json<DashboardRequest>,
) -> Result<Json<Value>, ApiError> {
    let config = build_dashboard_config(&body)?;
    let candles = load_candles(&config).await?;
    let result = record_run(state, "backtest", &config, || {
        run_dashboard_backtest(&candles, &config, &body)
    })?;
    Ok(Json(result))
}

async fn paper(
    State(state): State<AppState>,
    Json(body): Json<DashboardRequest>,
) -> Result<Json<Value>, ApiError> {
    let config = build_dashboard_config(&body)?;
    let candles = load_candles(&config).await?;
    let result = record_run(state, "paper_replay", &config, || {
        if !model_path(&config).exists() || body.retrain_before_paper {
            run_training(&candles, &config)?;
        }
        let paper = run_paper_replay(&candles, &config)?;
        let report: Value = serde_json::from_str(&std::fs::read_to_string(&paper.report_path)?)?;
        Ok(json!({
            "symbol": config.symbol,
            "candles": candles.len(),
            "reportPath": paper.report_path,
            "summary": paper.summary,
            "equityCurve": report.get("equityCurve").cloned().unwrap_or(Value::Array(vec![])),
            "trades": report.get("trades").cloned().unwrap_or(Value::Array(vec![])),
            "tradePairs": pair_trades(report.get("trades").and_then(Value::as_array).cloned().unwrap_or_default()),
            "journal": report.get("journal").and_then(Value::as_array).map(|v| {
                Value::Array(v.iter().rev().take(120).cloned().collect::<Vec<_>>().into_iter().rev().collect())
            }).unwrap_or(Value::Array(vec![]))
        }))
    })?;
    Ok(Json(result))
}

async fn runs(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let limit = params
        .get("limit")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(50);
    let kind = params.get("kind").map(String::as_str);
    let symbol = params.get("symbol").map(String::as_str);
    let guard = state.repo.lock().expect("repo mutex poisoned");
    let Some(repo) = guard.as_ref() else {
        return Err(ApiError::status(
            StatusCode::SERVICE_UNAVAILABLE,
            "Runs database unavailable",
        ));
    };
    Ok(Json(
        json!({ "runs": repo.list_runs(limit, kind, symbol)? }),
    ))
}

async fn events() -> impl IntoResponse {
    (
        [("content-type", "text/event-stream; charset=utf-8")],
        "event: connected\ndata: {\"ok\":true}\n\n",
    )
}

async fn alerts(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let limit = params
        .get("limit")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(50);
    let guard = state.repo.lock().expect("repo mutex poisoned");
    let Some(repo) = guard.as_ref() else {
        return Ok(Json(json!({ "alerts": [] })));
    };
    Ok(Json(json!({ "alerts": repo.list_alerts(limit)? })))
}

async fn run_equity(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<i64>,
) -> Result<Json<Value>, ApiError> {
    let guard = state.repo.lock().expect("repo mutex poisoned");
    let Some(repo) = guard.as_ref() else {
        return Err(ApiError::status(
            StatusCode::SERVICE_UNAVAILABLE,
            "Runs database unavailable",
        ));
    };
    Ok(Json(
        json!({ "runId": id, "equity": repo.get_equity_curve(id)? }),
    ))
}

async fn run_detail(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<i64>,
) -> Result<Json<Value>, ApiError> {
    let guard = state.repo.lock().expect("repo mutex poisoned");
    let Some(repo) = guard.as_ref() else {
        return Err(ApiError::status(
            StatusCode::SERVICE_UNAVAILABLE,
            "Runs database unavailable",
        ));
    };
    let Some(run) = repo.get_run(id)? else {
        return Err(ApiError::status(StatusCode::NOT_FOUND, "Run not found"));
    };
    Ok(Json(json!({ "run": run })))
}

fn run_dashboard_backtest(
    candles: &[rler_core::data::Candle],
    config: &Config,
    body: &DashboardRequest,
) -> Result<Value> {
    let rows = build_feature_rows(candles)?;
    let test_rows = choose_test_rows(rows.len(), body.test_days.unwrap_or(1.0));
    let train_end = rows.len().saturating_sub(test_rows);
    let train_rows = &rows[..train_end];
    let holdout_rows = &rows[train_end..];
    let (mut agent, action_space) = train_agent(train_rows, config)?;
    let evaluation = evaluate_agent(holdout_rows, &mut agent, action_space, config)?;
    let model_destination = model_path(config);
    let report_destination = report_path(config, "dashboard_backtest");
    agent.save(&model_destination)?;

    let report = json!({
        "symbol": config.symbol,
        "timeframe": config.timeframe,
        "candles": candles.len(),
        "trainedRows": train_rows.len(),
        "testedRows": holdout_rows.len(),
        "assumedDays": body.test_days.unwrap_or(1.0),
        "agentKind": agent.kind(),
        "summary": evaluation.summary,
        "decisions": evaluation.decisions,
        "equityCurve": evaluation.equity_curve,
        "trades": evaluation.trades,
        "tradePairs": pair_trades(serde_json::to_value(&evaluation.trades)?.as_array().cloned().unwrap_or_default()),
        "modelPath": model_destination.display().to_string(),
        "reportPath": report_destination.display().to_string()
    });
    write_json(&report_destination, &report)?;
    Ok(report)
}

fn record_run<F>(state: AppState, kind: &str, config: &Config, run: F) -> Result<Value>
where
    F: FnOnce() -> Result<Value>,
{
    let config_json = serde_json::to_value(config)?;
    let run_id = {
        let guard = state.repo.lock().expect("repo mutex poisoned");
        if let Some(repo) = guard.as_ref() {
            Some(repo.create_run(kind, &config.symbol, &config.timeframe, &config_json)?)
        } else {
            None
        }
    };
    match run() {
        Ok(result) => {
            if let Some(run_id) = run_id {
                let mut guard = state.repo.lock().expect("repo mutex poisoned");
                if let Some(repo) = guard.as_mut() {
                    repo.finalize_run(run_id, "completed", result.get("summary"), None)?;
                    persist_run_artifacts(repo, run_id, &result)?;
                }
            }
            Ok(result)
        }
        Err(error) => {
            if let Some(run_id) = run_id {
                let guard = state.repo.lock().expect("repo mutex poisoned");
                if let Some(repo) = guard.as_ref() {
                    repo.finalize_run(run_id, "failed", None, Some(&error.to_string()))?;
                }
            }
            Err(error)
        }
    }
}

fn persist_run_artifacts(repo: &mut RunsRepo, run_id: i64, result: &Value) -> Result<()> {
    if let Some(curve) = result.get("equityCurve").and_then(Value::as_array) {
        let decisions = result.get("decisions").and_then(Value::as_array);
        let steps: Vec<StepInsert> = curve
            .iter()
            .take(5_000)
            .enumerate()
            .map(|(idx, point)| StepInsert {
                t: point
                    .get("time")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                action: decisions
                    .and_then(|items| items.get(idx))
                    .and_then(|decision| decision.get("action"))
                    .and_then(Value::as_str)
                    .unwrap_or("HOLD")
                    .to_string(),
                reward: decisions
                    .and_then(|items| items.get(idx))
                    .and_then(|decision| decision.get("reward"))
                    .and_then(Value::as_f64)
                    .unwrap_or(0.0),
                equity: point
                    .get("value")
                    .and_then(Value::as_f64)
                    .unwrap_or_default(),
                drawdown: point.get("drawdown").and_then(Value::as_f64),
            })
            .collect();
        repo.record_steps(run_id, &steps)?;
    }
    if let Some(trades) = result.get("trades").and_then(Value::as_array) {
        let rows: Vec<TradeInsert> = trades
            .iter()
            .map(|trade| TradeInsert {
                t: trade
                    .get("time")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                side: trade
                    .get("action")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                shares: trade
                    .get("shares")
                    .and_then(Value::as_f64)
                    .unwrap_or_default(),
                price: trade
                    .get("price")
                    .and_then(Value::as_f64)
                    .unwrap_or_default(),
                fee: trade.get("fee").and_then(Value::as_f64).unwrap_or_default(),
            })
            .collect();
        repo.record_trades(run_id, &rows)?;
    }
    Ok(())
}

fn build_dashboard_config(body: &DashboardRequest) -> Result<Config> {
    let source = body.data_source.as_deref().unwrap_or("sample");
    let data = if source == "yahoo" {
        json!({
            "provider": "yahoo",
            "yahooRange": body.yahoo_range.clone().unwrap_or_else(|| "60d".to_string()),
            "cachePath": format!("data/cache_{}_15m.csv", safe_file_part(body.symbol.as_deref().unwrap_or("symbol")))
        })
    } else if source == "csv" {
        json!({
            "provider": "csv",
            "csvPath": body.csv_path.clone().unwrap_or_else(|| "data/sample_15m.csv".to_string())
        })
    } else {
        json!({
            "provider": "csv",
            "csvPath": "data/sample_15m.csv"
        })
    };
    load_config(
        "config.example.json",
        json!({
            "symbol": body.yahoo_symbol.clone().or_else(|| body.symbol.clone()).unwrap_or_else(|| "RELIANCE.NS".to_string()),
            "data": data,
            "portfolio": {
                "initialCash": body.initial_cash.unwrap_or(100000.0),
                "transactionCostBps": body.transaction_cost_bps.unwrap_or(5.0),
                "maxPosition": 1
            },
            "training": {
                "episodes": body.episodes.unwrap_or(120),
                "learningRate": body.learning_rate.unwrap_or(0.12),
                "discount": body.discount.unwrap_or(0.95),
                "epsilonStart": body.epsilon_start.unwrap_or(0.35),
                "epsilonMin": 0.03,
                "epsilonDecay": 0.985,
                "seed": body.seed.unwrap_or(42),
                "trainRatio": 0.7
            },
            "reward": {
                "overtradePenalty": body.overtrade_penalty.unwrap_or(0.0002),
                "invalidActionPenalty": 0.0005,
                "drawdownPenalty": 0.05
            },
            "risk": {
                "maxDrawdownPct": body.max_drawdown_pct.unwrap_or(0.15)
            },
            "paper": {
                "onlineLearning": body.online_learning.unwrap_or(true),
                "explorationRate": body.paper_exploration_rate.unwrap_or(0.0),
                "pollSeconds": 900
            }
        }),
    )
}

fn choose_test_rows(row_count: usize, test_days: f64) -> usize {
    let requested = test_days.round().max(1.0) as usize * CANDLES_PER_DAY;
    let max_test = row_count.saturating_sub(12).max(3);
    requested.min(max_test)
}

fn pair_trades(trades: Vec<Value>) -> Value {
    let mut pairs = Vec::new();
    let mut open: Option<Value> = None;
    for trade in trades {
        let action = trade
            .get("action")
            .and_then(Value::as_str)
            .unwrap_or_default();
        if action == "BUY" {
            open = Some(trade);
        } else if action == "SELL" {
            if let Some(entry) = open.take() {
                let entry_price = entry
                    .get("price")
                    .and_then(Value::as_f64)
                    .unwrap_or_default();
                let exit_price = trade
                    .get("price")
                    .and_then(Value::as_f64)
                    .unwrap_or_default();
                let shares = trade
                    .get("shares")
                    .and_then(Value::as_f64)
                    .unwrap_or_default();
                let pnl = (exit_price - entry_price) * shares
                    - entry.get("fee").and_then(Value::as_f64).unwrap_or_default()
                    - trade.get("fee").and_then(Value::as_f64).unwrap_or_default();
                pairs.push(json!({
                    "entryTime": entry.get("time").cloned().unwrap_or(Value::Null),
                    "exitTime": trade.get("time").cloned().unwrap_or(Value::Null),
                    "entryPrice": round(entry_price, 2),
                    "exitPrice": round(exit_price, 2),
                    "shares": round(shares, 4),
                    "pnl": round(pnl, 2),
                    "returnPct": if entry_price == 0.0 { 0.0 } else { round(((exit_price - entry_price) / entry_price) * 100.0, 3) }
                }));
            }
        }
    }
    Value::Array(pairs)
}

fn safe_file_part(value: &str) -> String {
    value
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || ch == '.' || ch == '_' || ch == '-' {
                ch
            } else {
                '_'
            }
        })
        .collect()
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct DashboardRequest {
    symbol: Option<String>,
    yahoo_symbol: Option<String>,
    raw_symbol: Option<String>,
    data_source: Option<String>,
    csv_path: Option<String>,
    yahoo_range: Option<String>,
    out_path: Option<String>,
    test_days: Option<f64>,
    initial_cash: Option<f64>,
    transaction_cost_bps: Option<f64>,
    episodes: Option<usize>,
    max_drawdown_pct: Option<f64>,
    online_learning: Option<bool>,
    retrain_before_paper: bool,
    learning_rate: Option<f64>,
    discount: Option<f64>,
    epsilon_start: Option<f64>,
    seed: Option<u32>,
    overtrade_penalty: Option<f64>,
    paper_exploration_rate: Option<f64>,
}

#[derive(Debug)]
struct ApiError {
    status: StatusCode,
    message: String,
}

impl ApiError {
    fn status(status: StatusCode, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
        }
    }
}

impl<E> From<E> for ApiError
where
    E: Into<anyhow::Error>,
{
    fn from(error: E) -> Self {
        Self {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            message: error.into().to_string(),
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.status, Json(json!({ "error": self.message }))).into_response()
    }
}
