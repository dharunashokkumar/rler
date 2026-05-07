use crate::backtest::{evaluate_agent, train_agent, write_json};
use crate::config::{report_path, Config};
use crate::data::Candle;
use crate::features::build_feature_rows;
use crate::metrics::{calmar, max_drawdown, period_returns, round, sharpe, sortino, Summary};
use anyhow::Result;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Window {
    pub fold: usize,
    pub train_start: usize,
    pub train_end: usize,
    pub test_start: usize,
    pub test_end: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FoldSummary {
    #[serde(flatten)]
    pub summary: Summary,
    pub sharpe: f64,
    pub sortino: f64,
    pub calmar: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FoldResult {
    pub fold: usize,
    pub train_start: String,
    pub train_end: String,
    pub test_start: String,
    pub test_end: String,
    pub summary: FoldSummary,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidationResult {
    pub report_path: String,
    pub folds: Vec<FoldResult>,
    pub aggregate: serde_json::Value,
    pub monte_carlo: serde_json::Value,
}

pub fn iterate_windows(
    row_count: usize,
    train_bars: usize,
    test_bars: usize,
    step_bars: usize,
    min_train_bars: usize,
) -> Vec<Window> {
    let mut fold = 0;
    let mut test_start = train_bars;
    let mut windows = Vec::new();
    while test_start + test_bars <= row_count {
        let train_end = test_start;
        let train_start = train_end.saturating_sub(train_bars);
        if train_end - train_start >= min_train_bars {
            windows.push(Window {
                fold,
                train_start,
                train_end,
                test_start,
                test_end: test_start + test_bars,
            });
            fold += 1;
        }
        test_start += step_bars;
    }
    windows
}

pub fn run_walkforward(
    candles: &[Candle],
    config: &Config,
    train_bars: Option<usize>,
    test_bars: Option<usize>,
    step_bars: Option<usize>,
    min_train_bars: Option<usize>,
    mc_samples: Option<usize>,
) -> Result<ValidationResult> {
    let features = build_feature_rows(candles)?;
    let train_bars = train_bars.unwrap_or(25 * 60);
    let test_bars = test_bars.unwrap_or(25 * 10);
    let step_bars = step_bars.unwrap_or(test_bars);
    let min_train_bars = min_train_bars.unwrap_or(25 * 30);
    let mut folds = Vec::new();
    let mut aggregate_equity = Vec::new();

    for window in iterate_windows(
        features.len(),
        train_bars,
        test_bars,
        step_bars,
        min_train_bars,
    ) {
        let train_slice = &features[window.train_start..window.train_end];
        let test_slice = &features[window.test_start..window.test_end];
        if train_slice.len() < 5 || test_slice.len() < 3 {
            continue;
        }
        let (mut agent, action_space) = train_agent(train_slice, config)?;
        let evaluation = evaluate_agent(test_slice, &mut agent, action_space, config)?;
        let returns = period_returns(&evaluation.equity_curve);
        let summary = FoldSummary {
            summary: evaluation.summary.clone(),
            sharpe: round(sharpe(&returns), 4),
            sortino: round(sortino(&returns), 4),
            calmar: round(
                calmar(
                    evaluation.summary.total_return_pct,
                    evaluation.summary.max_drawdown_pct,
                ),
                4,
            ),
        };
        aggregate_equity.extend(evaluation.equity_curve);
        folds.push(FoldResult {
            fold: window.fold,
            train_start: features[window.train_start].time.clone(),
            train_end: features[window.train_end - 1].time.clone(),
            test_start: features[window.test_start].time.clone(),
            test_end: features[window.test_end - 1].time.clone(),
            summary,
        });
    }
    if folds.is_empty() {
        anyhow::bail!(
            "Walk-forward produced zero folds. Provide more candles or shrink trainBars/testBars."
        );
    }
    let aggregate = aggregate_fold_summaries(&folds);
    let monte_carlo = monte_carlo_from_equity(
        &aggregate_equity,
        mc_samples.unwrap_or(200),
        config.training.seed,
    );
    let destination = report_path(config, "walkforward");
    let report = serde_json::json!({
        "symbol": config.symbol,
        "timeframe": config.timeframe,
        "folds": folds.len(),
        "aggregate": aggregate,
        "monteCarlo": monte_carlo,
        "foldDetails": folds
    });
    write_json(&destination, &report)?;
    Ok(ValidationResult {
        report_path: destination.display().to_string(),
        folds,
        aggregate,
        monte_carlo,
    })
}

fn aggregate_fold_summaries(folds: &[FoldResult]) -> serde_json::Value {
    let totals: Vec<f64> = folds
        .iter()
        .map(|f| f.summary.summary.total_return_pct)
        .collect();
    let drawdowns: Vec<f64> = folds
        .iter()
        .map(|f| f.summary.summary.max_drawdown_pct)
        .collect();
    serde_json::json!({
        "totalReturnPct": stats(&totals),
        "maxDrawdownPct": stats(&drawdowns),
        "trades": stats(&folds.iter().map(|f| f.summary.summary.trades as f64).collect::<Vec<_>>())
    })
}

fn stats(values: &[f64]) -> serde_json::Value {
    if values.is_empty() {
        return serde_json::json!({});
    }
    let mean = values.iter().sum::<f64>() / values.len() as f64;
    serde_json::json!({
        "mean": round(mean, 4),
        "min": round(values.iter().copied().fold(f64::INFINITY, f64::min), 4),
        "max": round(values.iter().copied().fold(f64::NEG_INFINITY, f64::max), 4)
    })
}

fn monte_carlo_from_equity(
    equity_curve: &[crate::trading::EquityPoint],
    samples: usize,
    seed: u32,
) -> serde_json::Value {
    let returns = period_returns(equity_curve);
    if returns.is_empty() {
        return serde_json::json!({
            "samples": 0,
            "sharpeCI": {"lower": 0, "upper": 0, "mean": 0},
            "totalReturnCI": {"lower": 0, "upper": 0, "mean": 0},
            "drawdownCI": {"lower": 0, "upper": 0, "mean": 0}
        });
    }
    let mut rng = Mulberry32::new(seed);
    let initial = equity_curve.first().map(|p| p.value).unwrap_or(1.0);
    let mut total_returns = Vec::new();
    let mut drawdowns = Vec::new();
    let mut sharpes = Vec::new();
    for _ in 0..samples {
        let mut path_returns = Vec::new();
        while path_returns.len() < returns.len() {
            let start = (rng.next() * returns.len() as f64).floor() as usize;
            for k in 0..5 {
                if path_returns.len() >= returns.len() {
                    break;
                }
                path_returns.push(returns[(start + k) % returns.len()]);
            }
        }
        sharpes.push(sharpe(&path_returns));
        let mut equity = initial;
        let mut curve = vec![equity];
        for r in path_returns {
            equity *= 1.0 + r;
            curve.push(equity);
        }
        total_returns.push((equity - initial) / initial);
        drawdowns.push(max_drawdown(&curve));
    }
    serde_json::json!({
        "samples": samples,
        "sharpeCI": ci(&sharpes),
        "totalReturnCI": ci(&total_returns),
        "drawdownCI": ci(&drawdowns)
    })
}

fn ci(values: &[f64]) -> serde_json::Value {
    let mut sorted = values.to_vec();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let lower = sorted[(sorted.len() as f64 * 0.025).floor() as usize];
    let upper = sorted[((sorted.len() - 1) as f64 * 0.975).floor() as usize];
    let mean = sorted.iter().sum::<f64>() / sorted.len() as f64;
    serde_json::json!({
        "lower": round(lower, 6),
        "upper": round(upper, 6),
        "mean": round(mean, 6)
    })
}

struct Mulberry32 {
    state: u32,
}

impl Mulberry32 {
    fn new(seed: u32) -> Self {
        Self { state: seed }
    }

    fn next(&mut self) -> f64 {
        self.state = self.state.wrapping_add(0x6D2B79F5);
        let mut value = self.state;
        value = (value ^ (value >> 15)).wrapping_mul(value | 1);
        value ^= value.wrapping_add((value ^ (value >> 7)).wrapping_mul(value | 61));
        ((value ^ (value >> 14)) as f64) / 4_294_967_296.0
    }
}
