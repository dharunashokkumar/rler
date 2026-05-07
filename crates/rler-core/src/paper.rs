use crate::agent::{load_agent_by_kind, Agent, QLearningAgent};
use crate::backtest::write_json;
use crate::config::{model_path, report_path, Config};
use crate::data::Candle;
use crate::features::build_feature_rows;
use crate::metrics::{round, summarize_run, Summary};
use crate::trading::{EquityPoint, Trade, TradingEnvironment};
use anyhow::Result;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JournalEntry {
    pub time: String,
    pub price: f64,
    pub action: String,
    pub reward: f64,
    pub value: f64,
    pub cash: f64,
    pub shares: f64,
    pub did_trade: bool,
    pub invalid_action: bool,
    pub risk_event: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaperReport {
    pub symbol: String,
    pub timeframe: String,
    pub mode: String,
    pub online_learning: bool,
    pub agent_kind: String,
    pub summary: Summary,
    pub journal: Vec<JournalEntry>,
    pub trades: Vec<Trade>,
    pub equity_curve: Vec<EquityPoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaperResult {
    pub report_path: String,
    pub summary: Summary,
}

pub fn run_paper_replay(candles: &[Candle], config: &Config) -> Result<PaperResult> {
    let rows = build_feature_rows(candles)?;
    let (mut agent, action_space) = load_agent_by_kind(config, model_path(config))?;
    let previous_epsilon = agent.epsilon;
    agent.set_epsilon(config.paper.exploration_rate);
    let mut environment = TradingEnvironment::new(&rows, config, action_space)?;
    let first = environment.rows[environment.index].clone();
    let position = if environment.shares > 0.0 { 1 } else { 0 };
    let mut state = QLearningAgent::encode(&first, position);
    let mut done = false;
    let mut journal = Vec::new();

    while !done {
        let valid_actions = environment.valid_action_indexes();
        let action = agent.select_action(&state, agent.epsilon > 0.0, &valid_actions);
        let result = environment.step(action);
        let next_row = environment.rows[environment.index].clone();
        let next_position = if environment.shares > 0.0 { 1 } else { 0 };
        let next_state = if result.done {
            None
        } else {
            Some(QLearningAgent::encode(&next_row, next_position))
        };
        let next_valid = if result.done {
            Vec::new()
        } else {
            environment.valid_action_indexes()
        };
        if config.paper.online_learning {
            agent.observe(
                &state,
                action,
                result.reward,
                next_state.as_deref(),
                result.done,
                &next_valid,
            );
        }
        journal.push(JournalEntry {
            time: result.row.time.clone(),
            price: round(result.row.close, 2),
            action: result.action.clone(),
            reward: round(result.reward, 6),
            value: round(result.after_value, 2),
            cash: round(environment.cash, 2),
            shares: round(environment.shares, 6),
            did_trade: result.did_trade,
            invalid_action: result.invalid_action,
            risk_event: result.risk_event.clone(),
        });
        state = next_state.unwrap_or_default();
        done = result.done;
    }

    agent.set_epsilon(previous_epsilon);
    if config.paper.online_learning {
        agent.save(model_path(config))?;
    }
    let summary = summarize_run(&environment, &rows);
    let report = PaperReport {
        symbol: config.symbol.clone(),
        timeframe: config.timeframe.clone(),
        mode: "replay".to_string(),
        online_learning: config.paper.online_learning,
        agent_kind: agent.kind().to_string(),
        summary: summary.clone(),
        journal,
        trades: environment.trades,
        equity_curve: environment.equity_curve,
    };
    let destination = report_path(config, "paper_replay");
    write_json(&destination, &report)?;
    Ok(PaperResult {
        report_path: destination.display().to_string(),
        summary,
    })
}
