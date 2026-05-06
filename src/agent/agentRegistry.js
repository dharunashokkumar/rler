// Selects the agent implementation based on `config.agent.kind`. Falls back
// to tabular Q-learning if the DQN runtime fails to import (so the CLI never
// dies just because @tensorflow/tfjs is missing).

import { QLearningAgent, TABULAR_ACTION_SPACE_VERSION, loadAgent as loadTabularAgent } from './qLearningAgent.js';
import { ActionSpaceV1, ActionSpaceV2, buildActionSpace } from '../trading/actionSpace.js';
import { log } from '../infra/logger.js';

let dqnModule = null;

async function getDqnModule() {
  if (dqnModule) return dqnModule;
  try {
    dqnModule = await import('./dqnAgent.js');
    return dqnModule;
  } catch (error) {
    log.warn('agent_registry.dqn_unavailable', { message: error.message });
    return null;
  }
}

export async function buildAgent({ config, featureDim }) {
  const kind = config.agent?.kind ?? 'tabular';

  if (kind === 'dqn') {
    const mod = await getDqnModule();
    if (!mod) {
      log.warn('agent_registry.fallback_to_tabular');
      return tabularPair(config);
    }
    const actionSpace = new ActionSpaceV2();
    const agent = new mod.DqnAgent({
      featureDim,
      numActions: actionSpace.size(),
      hidden: config.agent?.hidden ?? 128,
      learningRate: config.agent?.learningRate ?? 2.5e-4,
      discount: config.agent?.discount ?? config.training.discount ?? 0.97,
      epsilonStart: config.agent?.epsilonStart ?? 1,
      epsilonMin: config.agent?.epsilonMin ?? 0.05,
      epsilonDecay: config.agent?.epsilonDecay ?? 0.995,
      bufferCapacity: config.agent?.bufferCapacity ?? 50_000,
      batchSize: config.agent?.batchSize ?? 64,
      targetSyncInterval: config.agent?.targetSyncInterval ?? 1000,
      minBufferToLearn: config.agent?.minBufferToLearn ?? 256,
      seed: config.training.seed ?? 7,
      actionSpaceVersion: actionSpace.version
    });
    return { agent, actionSpace };
  }

  return tabularPair(config);
}

function tabularPair(config) {
  const actionSpace = new ActionSpaceV1();
  const agent = new QLearningAgent({
    ...config.training,
    actionSpaceVersion: TABULAR_ACTION_SPACE_VERSION
  });
  return { agent, actionSpace };
}

export async function loadAgentByKind({ config, modelPath: filePath, featureDim }) {
  const kind = config.agent?.kind ?? 'tabular';
  if (kind === 'dqn') {
    const mod = await getDqnModule();
    if (!mod) {
      throw new Error('DQN runtime unavailable; cannot load DQN model');
    }
    const agent = await mod.DqnAgent.load(filePath, { seed: config.training.seed });
    const actionSpace = buildActionSpace(agent.getActionSpaceVersion());
    return { agent, actionSpace };
  }
  const agent = await loadTabularAgent(filePath, { ...config.training });
  const actionSpace = buildActionSpace(agent.getActionSpaceVersion());
  return { agent, actionSpace };
}
