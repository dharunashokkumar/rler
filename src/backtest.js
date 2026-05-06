import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { saveAgent as saveTabularAgent, QLearningAgent } from './agent/qLearningAgent.js';
import { buildAgent } from './agent/agentRegistry.js';
import { modelPath, reportPath } from './config.js';
import { buildFeatureRows } from './features.js';
import { summarizeRun } from './metrics.js';
import { TradingEnvironment } from './trading/environment.js';

export async function trainAgent(featureRows, config) {
  const featureDim = inferFeatureDim(featureRows);
  const { agent, actionSpace } = await buildAgent({ config, featureDim });

  for (let episode = 0; episode < config.training.episodes; episode += 1) {
    const environment = new TradingEnvironment(featureRows, config, { actionSpace });
    let row = environment.rows[environment.index];
    let position = environment.shares > 0 ? 1 : 0;
    let state = agent.encode(row, position);
    let done = false;

    while (!done) {
      const validActions = environment.validActionIndexes();
      const action = agent.selectAction(state, { explore: true, validActions });
      const result = environment.step(action);

      const nextRow = environment.rows[environment.index];
      const nextPosition = environment.shares > 0 ? 1 : 0;
      const nextState = result.done ? null : agent.encode(nextRow, nextPosition);
      const nextValid = result.done ? [] : environment.validActionIndexes();

      agent.observe({
        state,
        action,
        reward: result.reward,
        nextState,
        done: result.done,
        validNextActions: nextValid
      });
      agent.learnStep();

      state = nextState;
      done = result.done;
    }

    agent.decayEpsilon();
  }

  return { agent, actionSpace };
}

export async function evaluateAgent(featureRows, agent, actionSpace, config) {
  const previousEpsilon = agent.getEpsilon();
  agent.setEpsilon(0);

  const environment = new TradingEnvironment(featureRows, config, { actionSpace });
  let row = environment.rows[environment.index];
  let position = environment.shares > 0 ? 1 : 0;
  let state = agent.encode(row, position);
  let done = false;
  const decisions = [];

  while (!done) {
    const validActions = environment.validActionIndexes();
    const action = agent.selectAction(state, { explore: false, validActions });
    const result = environment.step(action);
    decisions.push({
      time: result.row.time,
      price: result.row.close,
      action: result.action,
      reward: result.reward,
      value: result.afterValue
    });
    const nextRow = environment.rows[environment.index];
    const nextPosition = environment.shares > 0 ? 1 : 0;
    state = result.done ? null : agent.encode(nextRow, nextPosition);
    done = result.done;
  }

  agent.setEpsilon(previousEpsilon);
  return {
    summary: summarizeRun(environment, featureRows),
    decisions,
    trades: environment.trades,
    equityCurve: environment.equityCurve
  };
}

export async function runTraining(candles, config) {
  const features = buildFeatureRows(candles);
  const { agent, actionSpace } = await trainAgent(features, config);
  const destination = modelPath(config);
  await persistAgent(agent, destination);

  return {
    modelPath: destination,
    featureRows: features.length,
    qStates: agent instanceof QLearningAgent ? agent.q.size : null,
    epsilon: agent.getEpsilon(),
    kind: agent.getKind(),
    actionSpaceVersion: agent.getActionSpaceVersion()
  };
}

export async function runBacktest(candles, config) {
  const features = buildFeatureRows(candles);
  const splitIndex = chooseSplitIndex(features.length, config.training.trainRatio);
  const trainRows = features.slice(0, splitIndex);
  const testRows = features.slice(splitIndex);
  const { agent, actionSpace } = await trainAgent(trainRows, config);
  const evaluation = await evaluateAgent(testRows, agent, actionSpace, config);
  const destination = reportPath(config, 'backtest');
  const modelDestination = modelPath(config);

  const report = {
    symbol: config.symbol,
    timeframe: config.timeframe,
    trainedRows: trainRows.length,
    testedRows: testRows.length,
    modelPath: modelDestination,
    agentKind: agent.getKind(),
    ...evaluation
  };

  await persistAgent(agent, modelDestination);
  await writeJson(destination, report);
  return {
    reportPath: destination,
    modelPath: modelDestination,
    summary: evaluation.summary
  };
}

export async function persistAgent(agent, destination) {
  if (agent instanceof QLearningAgent) {
    await saveTabularAgent(agent, destination);
    return;
  }
  await agent.save(destination);
}

function inferFeatureDim(featureRows) {
  for (const row of featureRows) {
    if (row.vector instanceof Float32Array) return row.vector.length + 1;
  }
  return 1;
}

function chooseSplitIndex(length, ratio) {
  const split = Math.floor(length * ratio);
  const minTrain = Math.min(10, Math.max(3, length - 3));
  return Math.min(length - 3, Math.max(minTrain, split));
}

async function writeJson(filePath, payload) {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}
