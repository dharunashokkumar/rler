import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DqnAgent, DQN_ACTION_SPACE_VERSION } from '../src/agent/dqnAgent.js';

const FEATURE_DIM = 6;
const NUM_ACTIONS = 7;

function makeState(value) {
  return Float32Array.from(Array.from({ length: FEATURE_DIM }, (_, i) => value + i * 0.01));
}

test('DQN selects greedy action after enough learning steps on a deterministic toy task', async () => {
  const agent = new DqnAgent({
    featureDim: FEATURE_DIM,
    numActions: NUM_ACTIONS,
    hidden: 16,
    epsilonStart: 0,
    minBufferToLearn: 16,
    batchSize: 16,
    targetSyncInterval: 50,
    seed: 11
  });

  // Reward action 3 only.
  for (let i = 0; i < 800; i += 1) {
    const state = makeState(Math.sin(i / 4));
    const reward = (i % NUM_ACTIONS) === 3 ? 1 : -1;
    const next = makeState(Math.sin((i + 1) / 4));
    agent.observe({
      state,
      action: i % NUM_ACTIONS,
      reward,
      nextState: next,
      done: false,
      validNextActions: Array.from({ length: NUM_ACTIONS }, (_, k) => k)
    });
    agent.learnStep();
  }

  const probe = makeState(0.4);
  const action = agent.selectAction(probe, { explore: false });
  assert.equal(action, 3, 'agent should learn that action 3 is best');
});

test('DQN save and load round-trips weights and predicts identical actions', async () => {
  const agent = new DqnAgent({
    featureDim: FEATURE_DIM,
    numActions: NUM_ACTIONS,
    hidden: 8,
    epsilonStart: 0,
    minBufferToLearn: 8,
    batchSize: 8,
    seed: 42
  });

  for (let i = 0; i < 200; i += 1) {
    const state = makeState(i * 0.001);
    agent.observe({
      state,
      action: i % NUM_ACTIONS,
      reward: ((i % NUM_ACTIONS) === 2 ? 1 : 0),
      nextState: makeState((i + 1) * 0.001),
      done: false,
      validNextActions: Array.from({ length: NUM_ACTIONS }, (_, k) => k)
    });
    agent.learnStep();
  }

  const dir = await mkdtemp(path.join(os.tmpdir(), 'rler-dqn-'));
  try {
    const filePath = path.join(dir, 'model.json');
    await agent.save(filePath);
    const loaded = await DqnAgent.load(filePath);

    const probe = makeState(0.3);
    const original = agent.selectAction(probe, { explore: false });
    const reloaded = loaded.selectAction(probe, { explore: false });
    assert.equal(reloaded, original);
    assert.equal(loaded.getActionSpaceVersion(), DQN_ACTION_SPACE_VERSION);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('DQN refuses to load a model with mismatched action-space version', async () => {
  const agent = new DqnAgent({ featureDim: FEATURE_DIM, numActions: NUM_ACTIONS, hidden: 4, seed: 1 });
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rler-dqn-'));
  try {
    const filePath = path.join(dir, 'model.json');
    await agent.save(filePath);
    await assert.rejects(
      DqnAgent.load(filePath, { actionSpaceVersion: 99 }),
      /action-space v\d/
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
