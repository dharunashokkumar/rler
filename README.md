# RLER

RLER is a single-symbol reinforcement-learning paper trading workbench for NSE equities on 15-minute candles. v2 keeps the paper-only contract from v1 and adds a deep-RL agent, real risk management, walk-forward + Monte Carlo validation, persistent run history, RSS-driven sentiment, and a live dashboard with alerts.

The default agent is still tabular Q-learning (no install needed). The DQN agent runs on `@tensorflow/tfjs` (pure JavaScript — works on any Node 22+). Run history persists to SQLite via `node:sqlite` (built into Node 22+, no native compilation).

## Quick Start

```powershell
npm.cmd install
npm.cmd test
npm.cmd run dash
npm.cmd run backtest -- --config config.example.json
npm.cmd run backtest -- --config config.dqn.example.json
npm.cmd run train -- --config config.example.json
npm.cmd run paper -- --config config.example.json --mode replay
npm.cmd run validate -- --csv data/your_data.csv --trainBars 200 --testBars 60
```

Dashboard URL:

```text
http://localhost:4173
```

The default config uses `data/sample_15m.csv` so you can run the system offline. To try a free online source:

```powershell
npm.cmd run fetch -- --config config.example.json --provider yahoo --out data/latest_15m.csv
```

Then change `data.provider` to `csv` and `data.csvPath` to `data/latest_15m.csv`, or run:

```powershell
npm.cmd run backtest -- --config config.example.json --provider yahoo
```

If your PowerShell execution policy allows `npm`, you can use `npm` instead of `npm.cmd`.

Yahoo chart data is a free unofficial source and can change limits or availability. For serious use, import broker-exported 15-minute candles through CSV or add a provider adapter.

## CSV Format

CSV files need these columns:

```csv
timestamp,open,high,low,close,volume
2026-01-05T03:45:00.000Z,2800,2812,2795,2808,120000
```

`timestamp`, `time`, `datetime`, or `date` are accepted for the time column.

## Commands

- `dash`: browser dashboard with company search, controls, equity chart, run history sidebar, live event ticker, and alerts (port 4173).
- `fetch`: fetch candles from a free provider and save CSV.
- `train`: train one model for the configured symbol and save it under `runs/models`.
- `backtest`: train on the first part of history and evaluate on the later part.
- `paper`: run paper mode over replayed candles, update the model from observed rewards, and save a paper journal.
- `validate`: rolling walk-forward + Monte Carlo block-bootstrap evaluation. Args: `--trainBars N --testBars N --stepBars N --minTrainBars N --mcSamples N`.

## Architecture

| Layer | Where |
|---|---|
| Agents | `src/agent/` — `qLearningAgent.js` (tabular), `dqnAgent.js` (Dueling Double DQN), `agentRegistry.js` (dispatch by `config.agent.kind`). |
| Trading env | `src/trading/environment.js` — long-only, 7-bin sized actions when paired with `actionSpace.js` v2; falls back to legacy 3-action space when no `actionSpace` is supplied. |
| Risk | `src/trading/riskManager.js` — ATR stop, fractional sizing, daily-loss cap, hard drawdown breaker. |
| Features | `src/features/` — pipeline produces both legacy `state` strings and a 41-dim `Float32Array` vector with multi-timeframe, regime, microstructure, and sentiment columns. |
| Validation | `src/validation/` + `src/orchestrators/walkforwardOrchestrator.js`. |
| Sentiment | `src/sentiment/` — Moneycontrol + ET RSS, lexicon scoring, half-life decay. Off by default. |
| Persistence | `src/db/runsRepo.js` (`node:sqlite`) — runs, episodes, steps, trades, metrics, models, journal, alerts, walkforward_runs, mc_samples, headlines, symbol_aliases. |
| Live ops | `src/services/monitor.js` + `src/services/sseHub.js` — SSE-backed live event stream, threshold-driven alerts. |

## Configuration

`config.example.json` — tabular Q-learning, identical defaults to v1.
`config.dqn.example.json` — DQN agent, smaller layers and a longer epsilon decay.

Optional config blocks added in v2:

```jsonc
{
  "agent": { "kind": "dqn", "hidden": 128, "learningRate": 0.00025 },
  "features": { "legacyOnly": false },
  "sentiment": { "enabled": false, "halfLifeMinutes": 90 },
  "risk": { "maxDrawdownPct": 0.15, "dailyLossPct": 0.05, "riskPerTradePct": 0.02, "atrStopMultiple": 2 }
}
```

## Dashboard

The dashboard reads `data/nse_equity_list.csv` and uses the `yahoo_symbol` column when you click a company. The run controls stay paper-only:

- `Run backtest`: trains on earlier candles and tests the last assumed number of intraday days.
- `Train model`: saves one Q-learning model for the selected company.
- `Paper replay`: replays candles with the saved model and can keep learning from paper rewards.

Use `Sample candles` for offline demo runs, `Free Yahoo 15m` for a selected NSE company when internet is available, or `Custom CSV path` for broker/exported candles.

## What v2 Does Not Do

- It does not place real broker orders. Paper-only is a hard contract.
- It does not pretend limited free 15-minute history is the same as paid multi-year intraday data.
- It does not guarantee profit.

## Open Source

RLER is released under the MIT License. See `LICENSE` for the license text.

Before contributing, read:

- `CONTRIBUTING.md` for setup, tests, and contribution flow.
- `CODE_OF_CONDUCT.md` for community expectations.
- `SECURITY.md` for vulnerability reporting.
- `SUPPORT.md` for support boundaries.
- `GOVERNANCE.md` for maintainer and decision-making notes.

This project is for paper-trading research and software experimentation. It is
not financial advice and does not provide investment recommendations.

## Migrating v1 Q-tables

Saved tabular models from v1 still load — they're tagged `actionSpaceVersion: 1`. If you switch to the v2 sized action space (used automatically by the DQN agent and any `ActionSpaceV2` env), the loader will refuse to mix versions and ask you to re-train. There is no silent migration.

## Project Layout

- `src/data`: CSV and free Yahoo candle providers (Yahoo wrapped in retry/backoff).
- `src/features/` + `src/features.js`: 41-feature pipeline (multi-TF, indicators, regime, microstructure, sentiment) with byte-identical legacy `state` strings.
- `src/agent`: tabular Q-learning + Dueling Double DQN behind a unified Agent interface; model registry handles dispatch.
- `src/trading`: trading simulator, ATR risk manager, sized action space.
- `src/backtest.js`: train/evaluate workflow.
- `src/paper.js`: replay and live-style paper trading.
- `src/validation`: walk-forward windows, block bootstrap, Sharpe/Sortino/Calmar.
- `src/orchestrators`: walk-forward orchestrator (extends here for future workflows).
- `src/sentiment`: RSS client, lexicon scorer, store, decaying aggregator.
- `src/db`: `node:sqlite`-backed runs repo + migrations.
- `src/infra`: JSON-line logger, retry, shutdown, config schema.
- `src/services`: SSE hub + live monitor.
- `public/`: dashboard UI (vanilla JS) — equity chart + runs sidebar + live ticker + alerts.
- `test/`: 66 unit tests covering features parity, indicators, risk manager, action space, DQN convergence, walk-forward, monte carlo, sentiment, monitor, retry, logger, runs repo, and config schema.
