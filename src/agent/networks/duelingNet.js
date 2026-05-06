// Dueling DQN backbone. Emits `value` (scalar) and `advantage` (per-action)
// heads as separate model outputs; the agent recombines them as
// Q(s, a) = V(s) + (A(s, a) - mean_a A(s, a)). Splitting the dueling math out
// of the layer graph keeps the saved model JSON portable across tfjs versions.

import * as tf from '@tensorflow/tfjs';

export function buildDuelingNet({ featureDim, numActions, hidden = 128 }) {
  const input = tf.input({ shape: [featureDim] });
  const trunk1 = tf.layers.dense({ units: hidden, activation: 'relu', name: 'trunk1' }).apply(input);
  const trunk2 = tf.layers.dense({ units: hidden, activation: 'relu', name: 'trunk2' }).apply(trunk1);
  const value = tf.layers.dense({ units: 1, name: 'value_head' }).apply(trunk2);
  const advantage = tf.layers.dense({ units: numActions, name: 'advantage_head' }).apply(trunk2);
  return tf.model({ inputs: input, outputs: [value, advantage] });
}

export function combineDueling(value, advantage) {
  return tf.tidy(() => {
    const mean = tf.mean(advantage, -1, true);
    return tf.add(value, tf.sub(advantage, mean));
  });
}

export function copyWeights(target, source) {
  const weights = source.getWeights().map((w) => w.clone());
  target.setWeights(weights);
}
