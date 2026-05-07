use crate::config::{resolve_workspace_path, Config};
use anyhow::{Context, Result};
use chrono::{DateTime, NaiveDateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Candle {
    pub timestamp: i64,
    pub time: String,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub volume: f64,
}

pub async fn load_candles(config: &Config) -> Result<Vec<Candle>> {
    match config.data.provider.as_str() {
        "csv" => load_csv_candles(resolve_workspace_path(&config.data.csv_path)),
        "yahoo" => {
            let candles = fetch_yahoo_candles(config).await?;
            if !config.data.cache_path.trim().is_empty() {
                save_csv_candles(&candles, resolve_workspace_path(&config.data.cache_path))?;
            }
            Ok(candles)
        }
        other => anyhow::bail!("Unsupported data provider: {other}"),
    }
}

pub fn load_csv_candles(path: impl AsRef<Path>) -> Result<Vec<Candle>> {
    let path = path.as_ref();
    let mut reader = csv::ReaderBuilder::new()
        .flexible(true)
        .from_path(path)
        .with_context(|| format!("Could not open CSV {}", path.display()))?;
    let headers = reader.headers()?.clone();
    let normalized_headers: Vec<String> = headers.iter().map(|h| h.trim().to_lowercase()).collect();
    let mut raw = Vec::new();

    for row in reader.records() {
        let row = row?;
        if row.iter().all(|v| v.trim().is_empty()) {
            continue;
        }
        let mut object = serde_json::Map::new();
        for (idx, header) in normalized_headers.iter().enumerate() {
            object.insert(
                header.clone(),
                Value::String(row.get(idx).unwrap_or("").trim().to_string()),
            );
        }
        raw.push(Value::Object(object));
    }

    normalize_candles(raw)
}

pub fn save_csv_candles(path_candles: &[Candle], path: impl AsRef<Path>) -> Result<()> {
    let path = path.as_ref();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(path, candles_to_csv(path_candles))?;
    Ok(())
}

pub async fn fetch_yahoo_candles(config: &Config) -> Result<Vec<Candle>> {
    let symbol = config.symbol.replace('.', "%2E");
    let url = format!(
        "https://query1.finance.yahoo.com/v8/finance/chart/{}?range={}&interval={}&includePrePost=false",
        symbol, config.data.yahoo_range, config.timeframe
    );
    let payload: Value = reqwest::Client::new()
        .get(url)
        .header("User-Agent", "rler/0.3")
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;

    if let Some(error) = payload.pointer("/chart/error") {
        if !error.is_null() {
            anyhow::bail!("Yahoo error: {error}");
        }
    }

    let result = payload
        .pointer("/chart/result/0")
        .context("Yahoo response did not include candle data")?;
    let timestamps = result
        .get("timestamp")
        .and_then(Value::as_array)
        .context("Yahoo response did not include timestamps")?;
    let quote = result
        .pointer("/indicators/quote/0")
        .context("Yahoo response did not include quote data")?;

    let get_at = |name: &str, idx: usize| -> Value {
        quote
            .get(name)
            .and_then(Value::as_array)
            .and_then(|arr| arr.get(idx))
            .cloned()
            .unwrap_or(Value::Null)
    };

    let raw: Vec<Value> = timestamps
        .iter()
        .enumerate()
        .map(|(idx, timestamp)| {
            serde_json::json!({
                "timestamp": timestamp.as_i64().unwrap_or_default() * 1000,
                "open": get_at("open", idx),
                "high": get_at("high", idx),
                "low": get_at("low", idx),
                "close": get_at("close", idx),
                "volume": get_at("volume", idx)
            })
        })
        .collect();

    normalize_candles(raw)
}

pub fn normalize_candles(raw_candles: Vec<Value>) -> Result<Vec<Candle>> {
    let mut by_timestamp = BTreeMap::new();
    for raw in raw_candles {
        if let Some(candle) = normalize_candle(&raw) {
            by_timestamp.insert(candle.timestamp, candle);
        }
    }
    let candles: Vec<Candle> = by_timestamp.into_values().collect();
    if candles.len() < 30 {
        anyhow::bail!(
            "Need at least 30 candles for v1; received {}",
            candles.len()
        );
    }
    Ok(candles)
}

pub fn normalize_candle(raw: &Value) -> Option<Candle> {
    let timestamp = parse_timestamp(
        raw.get("timestamp")
            .or_else(|| raw.get("time"))
            .or_else(|| raw.get("datetime"))
            .or_else(|| raw.get("date"))?,
    )?;
    let open = number(raw.get("open")?)?;
    let high = number(raw.get("high")?)?;
    let low = number(raw.get("low")?)?;
    let close = number(raw.get("close")?)?;
    let volume = raw.get("volume").and_then(number).unwrap_or(0.0);
    if open <= 0.0 || high <= 0.0 || low <= 0.0 || close <= 0.0 || high < low {
        return None;
    }
    let time = DateTime::<Utc>::from_timestamp_millis(timestamp)?
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    Some(Candle {
        timestamp,
        time,
        open,
        high,
        low,
        close,
        volume,
    })
}

pub fn parse_timestamp(value: &Value) -> Option<i64> {
    if let Some(number) = value.as_i64() {
        return Some(if number < 10_000_000_000 {
            number * 1000
        } else {
            number
        });
    }
    if let Some(number) = value.as_f64() {
        let n = number as i64;
        return Some(if n < 10_000_000_000 { n * 1000 } else { n });
    }
    let text = value.as_str()?.trim();
    if text.chars().all(|ch| ch.is_ascii_digit()) {
        let n = text.parse::<i64>().ok()?;
        return Some(if n < 10_000_000_000 { n * 1000 } else { n });
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(text) {
        return Some(dt.timestamp_millis());
    }
    if let Ok(dt) = NaiveDateTime::parse_from_str(text, "%Y-%m-%d %H:%M:%S") {
        return Some(dt.and_utc().timestamp_millis());
    }
    None
}

pub fn candles_to_csv(candles: &[Candle]) -> String {
    let mut lines = vec!["timestamp,open,high,low,close,volume".to_string()];
    for candle in candles {
        lines.push(format!(
            "{},{},{},{},{},{}",
            candle.time,
            format_number(candle.open),
            format_number(candle.high),
            format_number(candle.low),
            format_number(candle.close),
            candle.volume.round() as i64
        ));
    }
    format!("{}\n", lines.join("\n"))
}

fn number(value: &Value) -> Option<f64> {
    if let Some(v) = value.as_f64() {
        Some(v)
    } else {
        value.as_str()?.trim().parse::<f64>().ok()
    }
}

fn format_number(value: f64) -> String {
    let mut text = format!("{value:.4}");
    while text.contains('.') && text.ends_with('0') {
        text.pop();
    }
    if text.ends_with('.') {
        text.pop();
    }
    text
}
