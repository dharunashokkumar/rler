use crate::features::FeatureRow;
use crate::trading::{EquityPoint, TradingEnvironment};
use serde::{Deserialize, Serialize};

const PERIODS_PER_YEAR_15M: f64 = 25.0 * 252.0;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub initial_value: f64,
    pub final_value: f64,
    pub total_return_pct: f64,
    pub buy_hold_return_pct: f64,
    pub max_drawdown_pct: f64,
    pub trades: usize,
    pub invalid_actions: usize,
    pub candles_evaluated: usize,
}

pub fn summarize_run(environment: &TradingEnvironment, rows: &[FeatureRow]) -> Summary {
    let first_price = rows.first().map(|row| row.close).unwrap_or(0.0);
    let last_price = rows.last().map(|row| row.close).unwrap_or(0.0);
    let final_value = environment
        .equity_curve
        .last()
        .map(|p| p.value)
        .unwrap_or(environment.initial_cash);
    let initial = environment.initial_cash;
    Summary {
        initial_value: round(initial, 2),
        final_value: round(final_value, 2),
        total_return_pct: percentage((final_value - initial) / initial),
        buy_hold_return_pct: percentage(if first_price == 0.0 {
            0.0
        } else {
            (last_price - first_price) / first_price
        }),
        max_drawdown_pct: percentage(max_drawdown(
            &environment
                .equity_curve
                .iter()
                .map(|p| p.value)
                .collect::<Vec<_>>(),
        )),
        trades: environment.trade_count,
        invalid_actions: environment.invalid_action_count,
        candles_evaluated: rows.len(),
    }
}

pub fn max_drawdown(values: &[f64]) -> f64 {
    let mut peak = *values.first().unwrap_or(&0.0);
    let mut worst = 0.0;
    for value in values {
        peak = peak.max(*value);
        let drawdown = if peak == 0.0 {
            0.0
        } else {
            (peak - *value) / peak
        };
        if drawdown > worst {
            worst = drawdown;
        }
    }
    worst
}

pub fn period_returns(equity_curve: &[EquityPoint]) -> Vec<f64> {
    equity_curve
        .windows(2)
        .filter_map(|pair| {
            let prev = pair[0].value;
            let cur = pair[1].value;
            if prev > 0.0 {
                Some((cur - prev) / prev)
            } else {
                None
            }
        })
        .collect()
}

pub fn sharpe(returns: &[f64]) -> f64 {
    sharpe_with(returns, PERIODS_PER_YEAR_15M, 0.0)
}

pub fn sharpe_with(returns: &[f64], periods_per_year: f64, risk_free: f64) -> f64 {
    if returns.len() < 2 {
        return 0.0;
    }
    let excess: Vec<f64> = returns
        .iter()
        .map(|r| r - risk_free / periods_per_year)
        .collect();
    let mean = excess.iter().sum::<f64>() / excess.len() as f64;
    let variance = excess
        .iter()
        .map(|r| {
            let d = *r - mean;
            d * d
        })
        .sum::<f64>()
        / (excess.len() - 1) as f64;
    let stdev = variance.sqrt();
    if stdev == 0.0 {
        0.0
    } else {
        (mean / stdev) * periods_per_year.sqrt()
    }
}

pub fn sortino(returns: &[f64]) -> f64 {
    if returns.len() < 2 {
        return 0.0;
    }
    let mean = returns.iter().sum::<f64>() / returns.len() as f64;
    let downside: Vec<f64> = returns.iter().copied().filter(|r| *r < 0.0).collect();
    if downside.is_empty() {
        return 0.0;
    }
    let downside_stdev =
        (downside.iter().map(|r| r * r).sum::<f64>() / downside.len() as f64).sqrt();
    if downside_stdev == 0.0 {
        0.0
    } else {
        (mean / downside_stdev) * PERIODS_PER_YEAR_15M.sqrt()
    }
}

pub fn calmar(total_return_pct: f64, max_drawdown_pct: f64) -> f64 {
    if !max_drawdown_pct.is_finite() || max_drawdown_pct <= 0.0 {
        0.0
    } else {
        total_return_pct / max_drawdown_pct
    }
}

pub fn round(value: f64, decimals: u32) -> f64 {
    let factor = 10_f64.powi(decimals as i32);
    (value * factor).round() / factor
}

fn percentage(value: f64) -> f64 {
    round(value * 100.0, 3)
}
