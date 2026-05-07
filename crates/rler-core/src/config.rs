use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Config {
    pub symbol: String,
    pub exchange: String,
    pub timeframe: String,
    pub data: DataConfig,
    pub portfolio: PortfolioConfig,
    pub training: TrainingConfig,
    pub agent: Option<AgentConfig>,
    pub reward: RewardConfig,
    pub risk: RiskConfig,
    pub paper: PaperConfig,
    pub output_dir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct DataConfig {
    pub provider: String,
    pub csv_path: String,
    pub yahoo_range: String,
    pub cache_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PortfolioConfig {
    pub initial_cash: f64,
    pub transaction_cost_bps: f64,
    pub max_position: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TrainingConfig {
    pub episodes: usize,
    pub learning_rate: f64,
    pub discount: f64,
    pub epsilon_start: f64,
    pub epsilon_min: f64,
    pub epsilon_decay: f64,
    pub seed: u32,
    pub train_ratio: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AgentConfig {
    pub kind: String,
    pub hidden: Option<usize>,
    pub learning_rate: Option<f64>,
    pub min_buffer_to_learn: Option<usize>,
    pub batch_size: Option<usize>,
    pub target_sync_interval: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RewardConfig {
    pub overtrade_penalty: f64,
    pub invalid_action_penalty: f64,
    pub drawdown_penalty: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RiskConfig {
    pub max_drawdown_pct: f64,
    pub atr_stop_multiple: f64,
    pub risk_per_trade_pct: f64,
    pub daily_loss_pct: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PaperConfig {
    pub online_learning: bool,
    pub exploration_rate: f64,
    pub poll_seconds: u64,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            symbol: "RELIANCE.NS".to_string(),
            exchange: "NSE".to_string(),
            timeframe: "15m".to_string(),
            data: DataConfig::default(),
            portfolio: PortfolioConfig::default(),
            training: TrainingConfig::default(),
            agent: None,
            reward: RewardConfig::default(),
            risk: RiskConfig::default(),
            paper: PaperConfig::default(),
            output_dir: "runs".to_string(),
        }
    }
}

impl Default for DataConfig {
    fn default() -> Self {
        Self {
            provider: "csv".to_string(),
            csv_path: "data/sample_15m.csv".to_string(),
            yahoo_range: "60d".to_string(),
            cache_path: "data/latest_15m.csv".to_string(),
        }
    }
}

impl Default for PortfolioConfig {
    fn default() -> Self {
        Self {
            initial_cash: 100_000.0,
            transaction_cost_bps: 5.0,
            max_position: 1.0,
        }
    }
}

impl Default for TrainingConfig {
    fn default() -> Self {
        Self {
            episodes: 120,
            learning_rate: 0.12,
            discount: 0.95,
            epsilon_start: 0.35,
            epsilon_min: 0.03,
            epsilon_decay: 0.985,
            seed: 42,
            train_ratio: 0.7,
        }
    }
}

impl Default for AgentConfig {
    fn default() -> Self {
        Self {
            kind: "tabular".to_string(),
            hidden: None,
            learning_rate: None,
            min_buffer_to_learn: None,
            batch_size: None,
            target_sync_interval: None,
        }
    }
}

impl Default for RewardConfig {
    fn default() -> Self {
        Self {
            overtrade_penalty: 0.0002,
            invalid_action_penalty: 0.0005,
            drawdown_penalty: 0.05,
        }
    }
}

impl Default for RiskConfig {
    fn default() -> Self {
        Self {
            max_drawdown_pct: 0.15,
            atr_stop_multiple: 2.0,
            risk_per_trade_pct: 0.01,
            daily_loss_pct: 0.03,
        }
    }
}

impl Default for PaperConfig {
    fn default() -> Self {
        Self {
            online_learning: true,
            exploration_rate: 0.0,
            poll_seconds: 900,
        }
    }
}

pub fn load_config(path: impl AsRef<Path>, overrides: Value) -> Result<Config> {
    let mut value = serde_json::to_value(Config::default())?;
    let path = path.as_ref();
    if path.exists() {
        let raw = fs::read_to_string(path)
            .with_context(|| format!("Could not read config {}", path.display()))?;
        let file_value: Value = serde_json::from_str(&raw)
            .with_context(|| format!("Could not parse config {}", path.display()))?;
        deep_merge(&mut value, file_value);
    }
    deep_merge(&mut value, overrides);
    let config: Config = serde_json::from_value(value)?;
    validate_config(&config)?;
    Ok(config)
}

pub fn empty_overrides() -> Value {
    json!({})
}

pub fn model_path(config: &Config) -> PathBuf {
    let safe = safe_symbol(&config.symbol);
    Path::new(&config.output_dir)
        .join("models")
        .join(format!("{}_{}_qtable.json", safe, config.timeframe))
}

pub fn report_path(config: &Config, name: &str) -> PathBuf {
    let safe = safe_symbol(&config.symbol);
    Path::new(&config.output_dir).join(format!("{}_{}_{}.json", safe, config.timeframe, name))
}

pub fn resolve_workspace_path(path: impl AsRef<Path>) -> PathBuf {
    let path = path.as_ref();
    if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .join(path)
    }
}

fn validate_config(config: &Config) -> Result<()> {
    if config.symbol.trim().is_empty() {
        anyhow::bail!("config.symbol is required");
    }
    if config.timeframe.trim().is_empty() {
        anyhow::bail!("config.timeframe is required");
    }
    if config.data.provider != "csv" && config.data.provider != "yahoo" {
        anyhow::bail!("Unsupported data provider: {}", config.data.provider);
    }
    if config.training.episodes == 0 {
        anyhow::bail!("training.episodes must be greater than 0");
    }
    if !(0.0..=1.0).contains(&config.training.train_ratio) {
        anyhow::bail!("training.trainRatio must be between 0 and 1");
    }
    if config.portfolio.initial_cash <= 0.0 {
        anyhow::bail!("portfolio.initialCash must be greater than 0");
    }
    Ok(())
}

fn deep_merge(base: &mut Value, override_value: Value) {
    match (base, override_value) {
        (Value::Object(base_map), Value::Object(override_map)) => {
            for (key, value) in override_map {
                deep_merge(base_map.entry(key).or_insert(Value::Null), value);
            }
        }
        (base_slot, value) => *base_slot = value,
    }
}

fn safe_symbol(symbol: &str) -> String {
    symbol
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' || ch == '.' {
                ch
            } else {
                '_'
            }
        })
        .collect()
}
