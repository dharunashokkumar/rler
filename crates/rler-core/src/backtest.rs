use crate::agent::{build_agent, Agent, QLearningAgent};
use crate::config::{model_path, report_path, Config};
use crate::data::Candle;
use crate::features::{build_feature_rows, FeatureRow};
use crate::metrics::{summarize_run, Summary};
use crate::trading::{ActionSpace, Decision, EquityPoint, Trade, TradingEnvironment};
use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::fs;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrainingResult {
    pub model_path: String,
    pub feature_rows: usize,
    pub q_states: usize,
    pub epsilon: f64,
    pub kind: String,
    pub action_space_version: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BacktestResult {
    pub report_path: String,
    pub model_path: String,
    pub summary: Summary,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Evaluation {
    pub summary: Summary,
    pub decisions: Vec<Decision>,
    pub trades: Vec<Trade>,
    pub equity_curve: Vec<EquityPoint>,
}

pub fn train_agent(
    feature_rows: &[FeatureRow],
    config: &Config,
) -> Result<(QLearningAgent, ActionSpace)> {
    let (mut agent, action_space) = build_agent(config)?;
    for _episode in 0..config.training.episodes {
        let mut environment = TradingEnvironment::new(feature_rows, config, action_space.clone())?;
        let mut row = environment.rows[environment.index].clone();
        let mut position = if environment.shares > 0.0 { 1 } else { 0 };
        let mut state = QLearningAgent::encode(&row, position);
        let mut done = false;

        while !done {
            let valid_actions = environment.valid_action_indexes();
            let action = agent.select_action(&state, true, &valid_actions);
            let result = environment.step(action);
            let next_row = environment.rows[environment.index].clone();
            position = if environment.shares > 0.0 { 1 } else { 0 };
            let next_state = if result.done {
                None
            } else {
                Some(QLearningAgent::encode(&next_row, position))
            };
            let next_valid = if result.done {
                Vec::new()
            } else {
                environment.valid_action_indexes()
            };
            agent.observe(
                &state,
                action,
                result.reward,
                next_state.as_deref(),
                result.done,
                &next_valid,
            );
            state = next_state.unwrap_or_default();
            row = next_row;
            done = result.done;
        }

        let _ = row;
        agent.decay_epsilon();
    }
    Ok((agent, action_space))
}

pub fn evaluate_agent(
    feature_rows: &[FeatureRow],
    agent: &mut QLearningAgent,
    action_space: ActionSpace,
    config: &Config,
) -> Result<Evaluation> {
    let previous_epsilon = agent.epsilon;
    agent.set_epsilon(0.0);
    let mut environment = TradingEnvironment::new(feature_rows, config, action_space)?;
    let row = environment.rows[environment.index].clone();
    let position = if environment.shares > 0.0 { 1 } else { 0 };
    let mut state = QLearningAgent::encode(&row, position);
    let mut done = false;
    let mut decisions = Vec::new();

    while !done {
        let valid_actions = environment.valid_action_indexes();
        let action = agent.select_action(&state, false, &valid_actions);
        let result = environment.step(action);
        decisions.push(Decision {
            time: result.row.time.clone(),
            price: result.row.close,
            action: result.action.clone(),
            reward: result.reward,
            value: result.after_value,
        });
        let next_row = environment.rows[environment.index].clone();
        let next_position = if environment.shares > 0.0 { 1 } else { 0 };
        state = if result.done {
            String::new()
        } else {
            QLearningAgent::encode(&next_row, next_position)
        };
        done = result.done;
    }

    agent.set_epsilon(previous_epsilon);
    Ok(Evaluation {
        summary: summarize_run(&environment, feature_rows),
        decisions,
        trades: environment.trades,
        equity_curve: environment.equity_curve,
    })
}

pub fn run_training(candles: &[Candle], config: &Config) -> Result<TrainingResult> {
    let features = build_feature_rows(candles)?;
    let (agent, _action_space) = train_agent(&features, config)?;
    let destination = model_path(config);
    agent.save(&destination)?;
    Ok(TrainingResult {
        model_path: destination.display().to_string(),
        feature_rows: features.len(),
        q_states: agent.q.len(),
        epsilon: agent.epsilon,
        kind: agent.kind().to_string(),
        action_space_version: agent.action_space_version(),
    })
}

pub fn run_backtest(candles: &[Candle], config: &Config) -> Result<BacktestResult> {
    let features = build_feature_rows(candles)?;
    let split_index = choose_split_index(features.len(), config.training.train_ratio);
    let train_rows = &features[..split_index];
    let test_rows = &features[split_index..];
    let (mut agent, action_space) = train_agent(train_rows, config)?;
    let evaluation = evaluate_agent(test_rows, &mut agent, action_space, config)?;
    let report_destination = report_path(config, "backtest");
    let model_destination = model_path(config);
    agent.save(&model_destination)?;

    let report = serde_json::json!({
        "symbol": config.symbol,
        "timeframe": config.timeframe,
        "trainedRows": train_rows.len(),
        "testedRows": test_rows.len(),
        "modelPath": model_destination.display().to_string(),
        "agentKind": agent.kind(),
        "summary": evaluation.summary,
        "decisions": evaluation.decisions,
        "trades": evaluation.trades,
        "equityCurve": evaluation.equity_curve
    });
    write_json(&report_destination, &report)?;
    Ok(BacktestResult {
        report_path: report_destination.display().to_string(),
        model_path: model_destination.display().to_string(),
        summary: evaluation.summary,
    })
}

pub fn write_json(path: impl AsRef<std::path::Path>, payload: &impl Serialize) -> Result<()> {
    let path = path.as_ref();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(
        path,
        format!("{}\n", serde_json::to_string_pretty(payload)?),
    )?;
    Ok(())
}

fn choose_split_index(length: usize, ratio: f64) -> usize {
    let split = (length as f64 * ratio).floor() as usize;
    let min_train = 10.min((length.saturating_sub(3)).max(3));
    (length.saturating_sub(3)).min(min_train.max(split))
}
