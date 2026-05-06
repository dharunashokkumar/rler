import test from 'node:test';
import assert from 'node:assert/strict';
import { QLearningAgent } from '../src/agent/qLearningAgent.js';

test('q-learning update increases rewarded action value', () => {
  const agent = new QLearningAgent({
    learningRate: 0.5,
    discount: 0.9,
    epsilonStart: 0,
    seed: 1
  });

  agent.learn('state-a', 1, 1, 'state-b', false);

  assert.equal(agent.q.get('state-a')[1], 0.5);
  assert.equal(agent.selectAction('state-a', { explore: false }), 1);
});
