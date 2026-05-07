use crate::config::Config;
use crate::features::FeatureRow;
use crate::trading::{ActionSpace, ACTIONS_V1};
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

pub const TABULAR_ACTION_SPACE_VERSION: u8 = 1;

pub trait Agent {
    fn kind(&self) -> &'static str;
    fn action_space_version(&self) -> u8;
}

#[derive(Debug, Clone)]
pub struct QLearningAgent {
    pub learning_rate: f64,
    pub discount: f64,
    pub epsilon: f64,
    pub epsilon_min: f64,
    pub epsilon_decay: f64,
    pub rng_state: u32,
    pub q: BTreeMap<String, Vec<f64>>,
    pub action_space_version: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct QLearningAgentJson {
    kind: String,
    version: u8,
    action_space_version: u8,
    actions: Vec<String>,
    learning_rate: f64,
    discount: f64,
    epsilon: f64,
    epsilon_min: f64,
    epsilon_decay: f64,
    q: BTreeMap<String, Vec<f64>>,
}

impl QLearningAgent {
    pub fn new(config: &Config) -> Self {
        Self {
            learning_rate: config.training.learning_rate,
            discount: config.training.discount,
            epsilon: config.training.epsilon_start,
            epsilon_min: config.training.epsilon_min,
            epsilon_decay: config.training.epsilon_decay,
            rng_state: config.training.seed,
            q: BTreeMap::new(),
            action_space_version: TABULAR_ACTION_SPACE_VERSION,
        }
    }

    pub fn select_action(&mut self, state: &str, explore: bool, valid_actions: &[usize]) -> usize {
        self.ensure_state(state);
        let candidates: Vec<usize> = if valid_actions.is_empty() {
            (0..ACTIONS_V1.len()).collect()
        } else {
            valid_actions.to_vec()
        };
        if explore && self.random() < self.epsilon {
            let index = (self.random() * candidates.len() as f64).floor() as usize;
            return candidates[index.min(candidates.len() - 1)];
        }
        let values = self.q.get(state).expect("state initialized");
        let mut best = candidates[0];
        for index in candidates.into_iter().skip(1) {
            if values[index] > values[best] {
                best = index;
            }
        }
        best
    }

    pub fn learn(
        &mut self,
        state: &str,
        action: usize,
        reward: f64,
        next_state: Option<&str>,
        done: bool,
        next_valid_actions: &[usize],
    ) {
        self.ensure_state(state);
        if let Some(next) = next_state {
            self.ensure_state(next);
        }
        let next_best = if done {
            0.0
        } else if let Some(next) = next_state {
            let next_values = self.q.get(next).expect("next state initialized");
            let candidates: Vec<usize> = if next_valid_actions.is_empty() {
                (0..ACTIONS_V1.len()).collect()
            } else {
                next_valid_actions.to_vec()
            };
            candidates
                .into_iter()
                .map(|idx| next_values[idx])
                .fold(f64::NEG_INFINITY, f64::max)
        } else {
            0.0
        };
        let values = self.q.get_mut(state).expect("state initialized");
        let current = values[action];
        values[action] =
            current + self.learning_rate * (reward + self.discount * next_best - current);
    }

    pub fn observe(
        &mut self,
        state: &str,
        action: usize,
        reward: f64,
        next_state: Option<&str>,
        done: bool,
        next_valid_actions: &[usize],
    ) {
        self.learn(state, action, reward, next_state, done, next_valid_actions);
    }

    pub fn decay_epsilon(&mut self) {
        self.epsilon = self.epsilon_min.max(self.epsilon * self.epsilon_decay);
    }

    pub fn set_epsilon(&mut self, value: f64) {
        self.epsilon = value;
    }

    pub fn encode(row: &FeatureRow, position: usize) -> String {
        format!("{}|p{}", row.state, position)
    }

    pub fn save(&self, path: impl AsRef<Path>) -> Result<()> {
        let path = path.as_ref();
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let payload = self.to_json();
        fs::write(
            path,
            format!("{}\n", serde_json::to_string_pretty(&payload)?),
        )?;
        Ok(())
    }

    pub fn load(path: impl AsRef<Path>, config: &Config) -> Result<Self> {
        let path = path.as_ref();
        let raw = fs::read_to_string(path)
            .with_context(|| format!("Could not read model {}", path.display()))?;
        let payload: QLearningAgentJson = serde_json::from_str(&raw)?;
        Self::from_json(payload, config)
    }

    fn ensure_state(&mut self, state: &str) {
        self.q
            .entry(state.to_string())
            .or_insert_with(|| vec![0.0; ACTIONS_V1.len()]);
    }

    fn to_json(&self) -> QLearningAgentJson {
        QLearningAgentJson {
            kind: "tabular-q-learning".to_string(),
            version: 1,
            action_space_version: self.action_space_version,
            actions: ACTIONS_V1.iter().map(|v| v.to_string()).collect(),
            learning_rate: self.learning_rate,
            discount: self.discount,
            epsilon: self.epsilon,
            epsilon_min: self.epsilon_min,
            epsilon_decay: self.epsilon_decay,
            q: self.q.clone(),
        }
    }

    fn from_json(payload: QLearningAgentJson, config: &Config) -> Result<Self> {
        let stored = if payload.action_space_version == 0 {
            TABULAR_ACTION_SPACE_VERSION
        } else {
            payload.action_space_version
        };
        if stored != TABULAR_ACTION_SPACE_VERSION {
            anyhow::bail!(
                "Saved tabular model uses action-space v{} but loader expected v{}. Re-train with `cargo run --bin rler -- train`.",
                stored,
                TABULAR_ACTION_SPACE_VERSION
            );
        }
        Ok(Self {
            learning_rate: payload.learning_rate,
            discount: payload.discount,
            epsilon: payload.epsilon,
            epsilon_min: payload.epsilon_min,
            epsilon_decay: payload.epsilon_decay,
            rng_state: config.training.seed,
            q: payload.q,
            action_space_version: stored,
        })
    }

    fn random(&mut self) -> f64 {
        self.rng_state = self.rng_state.wrapping_add(0x6D2B79F5);
        let mut value = self.rng_state;
        value = (value ^ (value >> 15)).wrapping_mul(value | 1);
        value ^= value.wrapping_add((value ^ (value >> 7)).wrapping_mul(value | 61));
        ((value ^ (value >> 14)) as f64) / 4_294_967_296.0
    }
}

impl Agent for QLearningAgent {
    fn kind(&self) -> &'static str {
        "tabular"
    }

    fn action_space_version(&self) -> u8 {
        self.action_space_version
    }
}

pub fn build_agent(config: &Config) -> Result<(QLearningAgent, ActionSpace)> {
    if config.agent.as_ref().map(|agent| agent.kind.as_str()) == Some("dqn") {
        anyhow::bail!("DQN is deferred in the Rust rewrite; use a tabular config or retrain without agent.kind=dqn");
    }
    Ok((QLearningAgent::new(config), ActionSpace::v1()))
}

pub fn load_agent_by_kind(
    config: &Config,
    path: impl AsRef<Path>,
) -> Result<(QLearningAgent, ActionSpace)> {
    if config.agent.as_ref().map(|agent| agent.kind.as_str()) == Some("dqn") {
        anyhow::bail!("DQN model loading is deferred in the Rust rewrite");
    }
    let agent = QLearningAgent::load(path, config)?;
    let action_space = ActionSpace::build(agent.action_space_version);
    Ok((agent, action_space))
}
