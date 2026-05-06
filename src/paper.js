import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { loadAgentByKind } from './agent/agentRegistry.js';
import { persistAgent } from './backtest.js';
import { modelPath, reportPath } from './config.js';
import { buildFeatureRows } from './features.js';
import { summarizeRun } from './metrics.js';
import { TradingEnvironment } from './trading/environment.js';

export async function runPaperReplay(candles, config) {
  const rows = buildFeatureRows(candles);
  const featureDim = inferFeatureDim(rows);
  const { agent, actionSpace } = await loadAgentByKind({
    config,
    modelPath: modelPath(config),
    featureDim
  });
  const previousEpsilon = agent.getEpsilon();
  agent.setEpsilon(config.paper.explorationRate ?? 0);

  const environment = new TradingEnvironment(rows, config, { actionSpace });
  let row = environment.rows[environment.index];
  let position = environment.shares > 0 ? 1 : 0;
  let state = agent.encode(row, position);
  let done = false;
  const journal = [];

  while (!done) {
    const validActions = environment.validActionIndexes();
    const action = agent.selectAction(state, {
      explore: agent.getEpsilon() > 0,
      validActions
    });
    const result = environment.step(action);
    const nextRow = environment.rows[environment.index];
    const nextPosition = environment.shares > 0 ? 1 : 0;
    const nextState = result.done ? null : agent.encode(nextRow, nextPosition);
    const nextValid = result.done ? [] : environment.validActionIndexes();

    if (config.paper.onlineLearning) {
      agent.observe({
        state,
        action,
        reward: result.reward,
        nextState,
        done: result.done,
        validNextActions: nextValid
      });
      agent.learnStep();
    }

    journal.push({
      time: result.row.time,
      price: round(result.row.close),
      action: result.action,
      reward: round(result.reward, 6),
      value: round(result.afterValue),
      cash: round(environment.cash),
      shares: round(environment.shares, 6),
      didTrade: result.didTrade,
      invalidAction: result.invalidAction,
      riskEvent: result.riskEvent ?? null
    });

    state = nextState;
    done = result.done;
  }

  agent.setEpsilon(previousEpsilon);
  if (config.paper.onlineLearning) {
    await persistAgent(agent, modelPath(config));
  }

  const report = {
    symbol: config.symbol,
    timeframe: config.timeframe,
    mode: 'replay',
    onlineLearning: Boolean(config.paper.onlineLearning),
    agentKind: agent.getKind(),
    summary: summarizeRun(environment, rows),
    journal,
    trades: environment.trades,
    equityCurve: environment.equityCurve
  };

  const destination = reportPath(config, 'paper_replay');
  await writeJson(destination, report);

  return {
    reportPath: destination,
    summary: report.summary
  };
}

export async function runPaperLive({ config, loadCandles, stopAfterCycles = Infinity }) {
  let { agent, actionSpace } = await loadAgentByKind({
    config,
    modelPath: modelPath(config),
    featureDim: 1
  });
  const statePath = reportPath(config, 'paper_live_state');
  let lastProcessedTimestamp = 0;
  let cycles = 0;

  while (cycles < stopAfterCycles) {
    const candles = await loadCandles(config);
    const rows = buildFeatureRows(candles);
    const firstNewIndex = findFirstNewIndex(rows, lastProcessedTimestamp);

    if (firstNewIndex >= 0) {
      const replayStart = Math.max(0, firstNewIndex - 1);
      const replayRows = rows.slice(replayStart);
      const environment = new TradingEnvironment(replayRows, config, { actionSpace });
      let row = environment.rows[environment.index];
      let position = environment.shares > 0 ? 1 : 0;
      let state = agent.encode(row, position);
      let done = false;
      const signals = [];

      while (!done) {
        const validActions = environment.validActionIndexes();
        const action = agent.selectAction(state, { explore: false, validActions });
        const result = environment.step(action);
        const nextRow = environment.rows[environment.index];
        const nextPosition = environment.shares > 0 ? 1 : 0;
        const nextState = result.done ? null : agent.encode(nextRow, nextPosition);
        const nextValid = result.done ? [] : environment.validActionIndexes();

        if (config.paper.onlineLearning) {
          agent.observe({
            state,
            action,
            reward: result.reward,
            nextState,
            done: result.done,
            validNextActions: nextValid
          });
          agent.learnStep();
        }
        signals.push({
          time: result.row.time,
          price: round(result.row.close),
          action: result.action,
          reward: round(result.reward, 6),
          value: round(result.afterValue),
          riskEvent: result.riskEvent ?? null
        });
        lastProcessedTimestamp = result.row.timestamp;
        state = nextState;
        done = result.done;
      }

      await persistAgent(agent, modelPath(config));
      await writeJson(statePath, {
        symbol: config.symbol,
        timeframe: config.timeframe,
        agentKind: agent.getKind(),
        lastProcessedTimestamp,
        lastProcessedTime: new Date(lastProcessedTimestamp).toISOString(),
        signals
      });
    }

    cycles += 1;
    if (cycles < stopAfterCycles) {
      await sleep((config.paper.pollSeconds ?? 900) * 1000);
    }
  }

  return {
    statePath,
    lastProcessedTimestamp
  };
}

function findFirstNewIndex(rows, lastProcessedTimestamp) {
  for (let i = 0; i < rows.length - 1; i += 1) {
    if (rows[i].timestamp > lastProcessedTimestamp) return i;
  }
  return -1;
}

function inferFeatureDim(featureRows) {
  for (const row of featureRows) {
    if (row.vector instanceof Float32Array) return row.vector.length + 1;
  }
  return 1;
}

async function writeJson(filePath, payload) {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function round(value, decimals = 2) {
  return Number(value.toFixed(decimals));
}
