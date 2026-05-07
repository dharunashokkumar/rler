use anyhow::Result;
use clap::{Parser, Subcommand};
use rler_core::backtest::{run_backtest, run_training};
use rler_core::config::{empty_overrides, load_config};
use rler_core::data::{fetch_yahoo_candles, load_candles, save_csv_candles};
use rler_core::db::{RunsRepo, StepInsert, TradeInsert};
use rler_core::paper::run_paper_replay;
use rler_core::validation::run_walkforward;
use serde_json::{json, Value};
use std::path::PathBuf;

#[derive(Debug, Parser)]
#[command(name = "rler")]
#[command(about = "Rust rewrite of the RLER paper-trading workbench")]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Debug, Subcommand)]
enum Command {
    Fetch {
        #[arg(long, default_value = "config.example.json")]
        config: PathBuf,
        #[arg(long, default_value = "yahoo")]
        provider: String,
        #[arg(long)]
        out: Option<PathBuf>,
        #[arg(long)]
        symbol: Option<String>,
    },
    Train {
        #[arg(long, default_value = "config.example.json")]
        config: PathBuf,
        #[arg(long)]
        episodes: Option<usize>,
        #[arg(long)]
        symbol: Option<String>,
    },
    Backtest {
        #[arg(long, default_value = "config.example.json")]
        config: PathBuf,
        #[arg(long)]
        provider: Option<String>,
        #[arg(long)]
        csv: Option<String>,
        #[arg(long)]
        episodes: Option<usize>,
        #[arg(long)]
        symbol: Option<String>,
    },
    Validate {
        #[arg(long, default_value = "config.example.json")]
        config: PathBuf,
        #[arg(long)]
        csv: Option<String>,
        #[arg(long, alias = "trainBars")]
        train_bars: Option<usize>,
        #[arg(long, alias = "testBars")]
        test_bars: Option<usize>,
        #[arg(long, alias = "stepBars")]
        step_bars: Option<usize>,
        #[arg(long, alias = "minTrainBars")]
        min_train_bars: Option<usize>,
        #[arg(long, alias = "mcSamples")]
        mc_samples: Option<usize>,
    },
    Paper {
        #[arg(long, default_value = "config.example.json")]
        config: PathBuf,
        #[arg(long, default_value = "replay")]
        mode: String,
        #[arg(long)]
        symbol: Option<String>,
    },
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt().with_env_filter("warn").init();
    let cli = Cli::parse();

    match cli.command {
        Command::Fetch {
            config,
            provider,
            out,
            symbol,
        } => {
            if provider != "yahoo" {
                anyhow::bail!("fetch currently supports --provider yahoo");
            }
            let mut overrides = json!({"data": {"provider": provider}});
            if let Some(symbol) = symbol {
                overrides["symbol"] = Value::String(symbol);
            }
            let config = load_config(config, overrides)?;
            let candles = fetch_yahoo_candles(&config).await?;
            let destination = out.unwrap_or_else(|| PathBuf::from(&config.data.cache_path));
            save_csv_candles(&candles, &destination)?;
            println!(
                "Saved {} candles to {}",
                candles.len(),
                destination.display()
            );
        }
        Command::Train {
            config,
            episodes,
            symbol,
        } => {
            let config = load_config(config, overrides(episodes, symbol, None, None))?;
            let candles = load_candles(&config).await?;
            let mut repo = open_repo()?;
            let result = with_run_record(&mut repo, "train", &config, || {
                let result = run_training(&candles, &config)?;
                Ok(serde_json::to_value(result)?)
            })?;
            println!("{}", serde_json::to_string_pretty(&result)?);
        }
        Command::Backtest {
            config,
            provider,
            csv,
            episodes,
            symbol,
        } => {
            let config = load_config(config, overrides(episodes, symbol, provider, csv))?;
            let candles = load_candles(&config).await?;
            let mut repo = open_repo()?;
            let result = with_run_record(&mut repo, "backtest", &config, || {
                let result = run_backtest(&candles, &config)?;
                Ok(serde_json::to_value(result)?)
            })?;
            println!("{}", serde_json::to_string_pretty(&result)?);
        }
        Command::Validate {
            config,
            csv,
            train_bars,
            test_bars,
            step_bars,
            min_train_bars,
            mc_samples,
        } => {
            let config = load_config(config, overrides(None, None, None, csv))?;
            let candles = load_candles(&config).await?;
            let mut repo = open_repo()?;
            let result = with_run_record(&mut repo, "validate", &config, || {
                let result = run_walkforward(
                    &candles,
                    &config,
                    train_bars,
                    test_bars,
                    step_bars,
                    min_train_bars,
                    mc_samples,
                )?;
                Ok(serde_json::to_value(result)?)
            })?;
            println!("{}", serde_json::to_string_pretty(&result)?);
        }
        Command::Paper {
            config,
            mode,
            symbol,
        } => {
            if mode == "live" {
                anyhow::bail!("paper live polling is not implemented in the first Rust rewrite; use --mode replay");
            }
            let config = load_config(config, overrides(None, symbol, None, None))?;
            let candles = load_candles(&config).await?;
            let mut repo = open_repo()?;
            let result = with_run_record(&mut repo, "paper_replay", &config, || {
                let result = run_paper_replay(&candles, &config)?;
                Ok(serde_json::to_value(result)?)
            })?;
            println!("{}", serde_json::to_string_pretty(&result)?);
        }
    }
    Ok(())
}

fn overrides(
    episodes: Option<usize>,
    symbol: Option<String>,
    provider: Option<String>,
    csv: Option<String>,
) -> Value {
    let mut value = empty_overrides();
    if let Some(episodes) = episodes {
        value["training"] = json!({"episodes": episodes});
    }
    if let Some(symbol) = symbol {
        value["symbol"] = Value::String(symbol);
    }
    if let Some(provider) = provider {
        value["data"] = json!({"provider": provider});
    }
    if let Some(csv) = csv {
        value["data"] = json!({"provider": "csv", "csvPath": csv});
    }
    value
}

fn open_repo() -> Result<Option<RunsRepo>> {
    match RunsRepo::open("runs/rler.db") {
        Ok(repo) => Ok(Some(repo)),
        Err(error) => {
            eprintln!("runs repo unavailable: {error}");
            Ok(None)
        }
    }
}

fn with_run_record<F>(
    repo: &mut Option<RunsRepo>,
    kind: &str,
    config: &rler_core::Config,
    fn_run: F,
) -> Result<Value>
where
    F: FnOnce() -> Result<Value>,
{
    let config_json = serde_json::to_value(config)?;
    let run_id = if let Some(repo) = repo.as_ref() {
        Some(repo.create_run(kind, &config.symbol, &config.timeframe, &config_json)?)
    } else {
        None
    };
    match fn_run() {
        Ok(result) => {
            if let (Some(repo), Some(run_id)) = (repo.as_mut(), run_id) {
                repo.finalize_run(run_id, "completed", result.get("summary"), None)?;
                persist_artifacts(repo, run_id, &result)?;
            }
            Ok(result)
        }
        Err(error) => {
            if let (Some(repo), Some(run_id)) = (repo.as_ref(), run_id) {
                repo.finalize_run(run_id, "failed", None, Some(&error.to_string()))?;
            }
            Err(error)
        }
    }
}

fn persist_artifacts(repo: &mut RunsRepo, run_id: i64, result: &Value) -> Result<()> {
    if let Some(curve) = result.get("equityCurve").and_then(Value::as_array) {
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
                action: result
                    .get("decisions")
                    .and_then(Value::as_array)
                    .and_then(|arr| arr.get(idx))
                    .and_then(|decision| decision.get("action"))
                    .and_then(Value::as_str)
                    .unwrap_or("HOLD")
                    .to_string(),
                reward: result
                    .get("decisions")
                    .and_then(Value::as_array)
                    .and_then(|arr| arr.get(idx))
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
        let trades: Vec<TradeInsert> = trades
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
        repo.record_trades(run_id, &trades)?;
    }
    Ok(())
}
