use crate::config::Config;
use crate::features::FeatureRow;
use serde::{Deserialize, Serialize};

pub const ACTIONS_V1: [&str; 3] = ["HOLD", "BUY", "SELL"];
pub const ACTIONS_V2: [&str; 7] = [
    "HOLD", "BUY_25", "BUY_50", "BUY_100", "SELL_25", "SELL_50", "SELL_100",
];

#[derive(Debug, Clone)]
pub struct ActionSpace {
    pub version: u8,
    pub actions: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct Intent {
    pub side: String,
    pub fraction: f64,
    pub label: String,
}

impl ActionSpace {
    pub fn v1() -> Self {
        Self {
            version: 1,
            actions: ACTIONS_V1.iter().map(|v| v.to_string()).collect(),
        }
    }

    pub fn v2() -> Self {
        Self {
            version: 2,
            actions: ACTIONS_V2.iter().map(|v| v.to_string()).collect(),
        }
    }

    pub fn build(version: u8) -> Self {
        if version == 2 {
            Self::v2()
        } else {
            Self::v1()
        }
    }

    pub fn intent(&self, action_index: usize) -> Intent {
        let label = self
            .actions
            .get(action_index)
            .cloned()
            .unwrap_or_else(|| "HOLD".to_string());
        match label.as_str() {
            "BUY" => Intent {
                side: "BUY".to_string(),
                fraction: 1.0,
                label,
            },
            "SELL" => Intent {
                side: "SELL".to_string(),
                fraction: 1.0,
                label,
            },
            "HOLD" => Intent {
                side: "HOLD".to_string(),
                fraction: 0.0,
                label,
            },
            _ => {
                let mut parts = label.split('_');
                let side = parts.next().unwrap_or("HOLD").to_string();
                let fraction = parts
                    .next()
                    .and_then(|v| v.parse::<f64>().ok())
                    .unwrap_or(0.0)
                    / 100.0;
                Intent {
                    side,
                    fraction,
                    label,
                }
            }
        }
    }

    pub fn index_of(&self, label: &str) -> Option<usize> {
        self.actions.iter().position(|v| v == label)
    }

    pub fn valid_mask(&self, shares: f64, cash: f64) -> Vec<usize> {
        if self.version == 2 {
            let mut mask = vec![self.index_of("HOLD").unwrap_or(0)];
            if cash > 0.0 {
                for label in ["BUY_25", "BUY_50", "BUY_100"] {
                    if let Some(index) = self.index_of(label) {
                        mask.push(index);
                    }
                }
            }
            if shares > 0.0 {
                for label in ["SELL_25", "SELL_50", "SELL_100"] {
                    if let Some(index) = self.index_of(label) {
                        mask.push(index);
                    }
                }
            }
            mask
        } else {
            let mut mask = vec![self.index_of("HOLD").unwrap_or(0)];
            if shares == 0.0 && cash > 0.0 {
                mask.push(self.index_of("BUY").unwrap_or(1));
            }
            if shares > 0.0 {
                mask.push(self.index_of("SELL").unwrap_or(2));
            }
            mask
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EquityPoint {
    pub time: String,
    pub value: f64,
    pub cash: f64,
    pub shares: f64,
    pub price: f64,
    pub drawdown: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Trade {
    pub time: String,
    pub action: String,
    pub shares: f64,
    pub price: f64,
    pub fee: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Decision {
    pub time: String,
    pub price: f64,
    pub action: String,
    pub reward: f64,
    pub value: f64,
}

#[derive(Debug, Clone)]
pub struct StepResult {
    pub state: String,
    pub action: String,
    pub action_index: usize,
    pub reward: f64,
    pub next_state: Option<String>,
    pub done: bool,
    pub row: FeatureRow,
    pub after_value: f64,
    pub did_trade: bool,
    pub invalid_action: bool,
    pub drawdown: f64,
    pub risk_event: Option<String>,
}

#[derive(Debug, Clone)]
pub struct TradingEnvironment {
    pub rows: Vec<FeatureRow>,
    pub initial_cash: f64,
    pub cost_rate: f64,
    pub overtrade_penalty: f64,
    pub invalid_action_penalty: f64,
    pub drawdown_penalty: f64,
    pub max_drawdown_pct: f64,
    pub action_space: ActionSpace,
    pub index: usize,
    pub cash: f64,
    pub shares: f64,
    pub trade_count: usize,
    pub invalid_action_count: usize,
    pub peak_value: f64,
    pub equity_curve: Vec<EquityPoint>,
    pub trades: Vec<Trade>,
}

impl TradingEnvironment {
    pub fn new(
        rows: &[FeatureRow],
        config: &Config,
        action_space: ActionSpace,
    ) -> anyhow::Result<Self> {
        if rows.len() < 3 {
            anyhow::bail!("TradingEnvironment requires at least 3 feature rows");
        }
        let mut env = Self {
            rows: rows.to_vec(),
            initial_cash: config.portfolio.initial_cash,
            cost_rate: config.portfolio.transaction_cost_bps / 10_000.0,
            overtrade_penalty: config.reward.overtrade_penalty,
            invalid_action_penalty: config.reward.invalid_action_penalty,
            drawdown_penalty: config.reward.drawdown_penalty,
            max_drawdown_pct: config.risk.max_drawdown_pct,
            action_space,
            index: 0,
            cash: config.portfolio.initial_cash,
            shares: 0.0,
            trade_count: 0,
            invalid_action_count: 0,
            peak_value: config.portfolio.initial_cash,
            equity_curve: Vec::new(),
            trades: Vec::new(),
        };
        env.reset();
        Ok(env)
    }

    pub fn reset(&mut self) -> String {
        self.index = 0;
        self.cash = self.initial_cash;
        self.shares = 0.0;
        self.trade_count = 0;
        self.invalid_action_count = 0;
        self.peak_value = self.initial_cash;
        self.equity_curve = vec![EquityPoint {
            time: self.rows[0].time.clone(),
            value: self.initial_cash,
            cash: self.cash,
            shares: self.shares,
            price: self.rows[0].close,
            drawdown: None,
        }];
        self.trades.clear();
        self.current_state()
    }

    pub fn current_state(&self) -> String {
        let position = if self.shares > 0.0 { 1 } else { 0 };
        format!("{}|p{}", self.rows[self.index].state, position)
    }

    pub fn valid_action_indexes(&self) -> Vec<usize> {
        self.action_space.valid_mask(self.shares, self.cash)
    }

    pub fn step(&mut self, action_index: usize) -> StepResult {
        let intent = self.action_space.intent(action_index);
        let row = self.rows[self.index].clone();
        let next_row = self.rows[self.index + 1].clone();
        let before_value = self.value_at(row.close);
        let mut did_trade = false;
        let mut invalid_action = false;

        if intent.side == "BUY" {
            if self.cash > 0.0 {
                let shares_to_buy =
                    (self.cash * intent.fraction) / (row.close * (1.0 + self.cost_rate));
                if shares_to_buy > 0.0 {
                    let gross = shares_to_buy * row.close;
                    let fee = gross * self.cost_rate;
                    self.cash -= gross + fee;
                    self.shares += shares_to_buy;
                    did_trade = true;
                    self.record_trade(&row, "BUY", shares_to_buy, row.close, fee);
                } else {
                    invalid_action = true;
                }
            } else {
                invalid_action = true;
            }
        } else if intent.side == "SELL" {
            if self.shares > 0.0 {
                let shares_to_sell = self.shares.min(self.shares * intent.fraction);
                if shares_to_sell > 0.0 {
                    let gross = shares_to_sell * row.close;
                    let fee = gross * self.cost_rate;
                    self.cash += gross - fee;
                    self.shares -= shares_to_sell;
                    did_trade = true;
                    self.record_trade(&row, "SELL", shares_to_sell, row.close, fee);
                } else {
                    invalid_action = true;
                }
            } else {
                invalid_action = true;
            }
        }

        if did_trade {
            self.trade_count += 1;
        }
        let after_value = self.value_at(next_row.close);
        self.peak_value = self.peak_value.max(after_value);
        let drawdown = if self.peak_value == 0.0 {
            0.0
        } else {
            (self.peak_value - after_value) / self.peak_value
        };
        let mut reward = if before_value == 0.0 {
            0.0
        } else {
            (after_value - before_value) / before_value
        };
        if did_trade {
            reward -= self.overtrade_penalty;
        }
        if invalid_action {
            reward -= self.invalid_action_penalty;
            self.invalid_action_count += 1;
        }
        if drawdown > self.max_drawdown_pct {
            reward -= (drawdown - self.max_drawdown_pct) * self.drawdown_penalty;
        }

        self.index += 1;
        let done = self.index >= self.rows.len() - 1;
        let next_state = if done {
            None
        } else {
            Some(self.current_state())
        };
        self.equity_curve.push(EquityPoint {
            time: next_row.time.clone(),
            value: after_value,
            cash: self.cash,
            shares: self.shares,
            price: next_row.close,
            drawdown: Some(drawdown),
        });

        StepResult {
            state: row.state.clone(),
            action: intent.label,
            action_index,
            reward,
            next_state,
            done,
            row,
            after_value,
            did_trade,
            invalid_action,
            drawdown,
            risk_event: None,
        }
    }

    pub fn value_at(&self, price: f64) -> f64 {
        self.cash + self.shares * price
    }

    fn record_trade(&mut self, row: &FeatureRow, action: &str, shares: f64, price: f64, fee: f64) {
        self.trades.push(Trade {
            time: row.time.clone(),
            action: action.to_string(),
            shares,
            price,
            fee,
        });
    }
}

#[derive(Debug, Clone)]
pub struct RiskManager {
    pub atr_stop_multiple: f64,
    pub risk_per_trade_pct: f64,
    pub daily_loss_pct: f64,
    pub max_drawdown_pct: f64,
}

impl RiskManager {
    pub fn from_config(config: &Config) -> Self {
        Self {
            atr_stop_multiple: config.risk.atr_stop_multiple,
            risk_per_trade_pct: config.risk.risk_per_trade_pct,
            daily_loss_pct: config.risk.daily_loss_pct,
            max_drawdown_pct: config.risk.max_drawdown_pct,
        }
    }
}
