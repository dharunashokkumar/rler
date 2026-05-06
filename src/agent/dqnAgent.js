// Double + Dueling DQN with a uniform replay buffer. Uses the @tensorflow/tfjs
// pure-JS runtime so it runs anywhere Node 22+ runs without a native build.
// All forward/learn passes run inside tf.tidy() so intermediate tensors are
// freed deterministically.

import * as tf from '@tensorflow/tfjs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Agent } from './agent.js';
import { ReplayBuffer } from './replayBuffer.js';
import { buildDuelingNet, combineDueling, copyWeights } from './networks/duelingNet.js';

export const DQN_ACTION_SPACE_VERSION = 2;

export class DqnAgent extends Agent {
  constructor({
    featureDim,
    numActions,
    hidden = 128,
    learningRate = 2.5e-4,
    discount = 0.97,
    epsilonStart = 1,
    epsilonMin = 0.05,
    epsilonDecay = 0.995,
    bufferCapacity = 50_000,
    batchSize = 64,
    targetSyncInterval = 1000,
    minBufferToLearn = 256,
    seed = 7,
    actionSpaceVersion = DQN_ACTION_SPACE_VERSION
  } = {}) {
    super();
    this.featureDim = featureDim;
    this.numActions = numActions;
    this.hidden = hidden;
    this.learningRate = learningRate;
    this.discount = discount;
    this.epsilon = epsilonStart;
    this.epsilonMin = epsilonMin;
    this.epsilonDecay = epsilonDecay;
    this.batchSize = batchSize;
    this.targetSyncInterval = targetSyncInterval;
    this.minBufferToLearn = minBufferToLearn;
    this.actionSpaceVersion = actionSpaceVersion;
    this.steps = 0;
    this.random = seededRandom(seed);

    this.online = buildDuelingNet({ featureDim, numActions, hidden });
    this.target = buildDuelingNet({ featureDim, numActions, hidden });
    copyWeights(this.target, this.online);
    this.optimizer = tf.train.adam(learningRate);

    this.replay = new ReplayBuffer({
      capacity: bufferCapacity,
      featureDim,
      numActions,
      seed
    });
  }

  getKind() {
    return 'dqn';
  }

  getActionSpaceVersion() {
    return this.actionSpaceVersion;
  }

  getEpsilon() {
    return this.epsilon;
  }

  setEpsilon(value) {
    this.epsilon = value;
  }

  decayEpsilon() {
    this.epsilon = Math.max(this.epsilonMin, this.epsilon * this.epsilonDecay);
  }

  encode(row, position) {
    const out = new Float32Array(this.featureDim);
    if (row.vector instanceof Float32Array) {
      const len = Math.min(row.vector.length, this.featureDim - 1);
      out.set(row.vector.subarray(0, len), 0);
    }
    out[this.featureDim - 1] = position;
    return out;
  }

  selectAction(state, { explore = true, validActions = null } = {}) {
    const candidates = validActions?.length
      ? validActions
      : Array.from({ length: this.numActions }, (_, i) => i);

    if (explore && this.random() < this.epsilon) {
      return candidates[Math.floor(this.random() * candidates.length)];
    }

    const qValues = tf.tidy(() => {
      const input = tf.tensor2d(state, [1, this.featureDim]);
      const [value, advantage] = this.online.apply(input);
      const q = combineDueling(value, advantage);
      return q.arraySync()[0];
    });

    let best = candidates[0];
    for (const idx of candidates) {
      if (qValues[idx] > qValues[best]) best = idx;
    }
    return best;
  }

  observe(transition) {
    this.replay.push(transition);
  }

  learnStep() {
    if (this.replay.size < this.minBufferToLearn) return null;
    const batch = this.replay.sample(this.batchSize);
    if (!batch) return null;
    const lossValue = this.trainOnBatch(batch);
    this.steps += 1;
    if (this.steps % this.targetSyncInterval === 0) {
      copyWeights(this.target, this.online);
    }
    return { loss: lossValue };
  }

  trainOnBatch(batch) {
    const featureDim = this.featureDim;
    const numActions = this.numActions;
    const batchSize = this.batchSize;
    const NEG_INF = -1e9;

    return tf.tidy(() => {
      const states = tf.tensor2d(batch.states, [batchSize, featureDim]);
      const nextStates = tf.tensor2d(batch.nextStates, [batchSize, featureDim]);
      const actions = tf.tensor1d(batch.actions, 'int32');
      const rewards = tf.tensor1d(batch.rewards);
      const dones = tf.tensor1d(Array.from(batch.dones, (v) => Number(v)));
      const masks = tf.tensor2d(batch.masks, [batchSize, numActions]);

      // Double-DQN target: action choice from online, value from target.
      const [onlineNextValue, onlineNextAdv] = this.online.apply(nextStates);
      const onlineNextQ = combineDueling(onlineNextValue, onlineNextAdv);
      const NEG = tf.scalar(NEG_INF);
      const maskedOnlineNextQ = tf.add(onlineNextQ, tf.mul(NEG, tf.sub(tf.scalar(1), masks)));
      const nextActions = tf.argMax(maskedOnlineNextQ, 1);

      const [targetNextValue, targetNextAdv] = this.target.apply(nextStates);
      const targetNextQ = combineDueling(targetNextValue, targetNextAdv);
      const oneHotNext = tf.oneHot(nextActions, numActions);
      const selectedTargetQ = tf.sum(tf.mul(targetNextQ, oneHotNext), 1);

      const targets = tf.add(rewards, tf.mul(tf.scalar(this.discount),
        tf.mul(selectedTargetQ, tf.sub(tf.scalar(1), dones))));

      const lossTensor = this.optimizer.minimize(() => {
        const [onlineValue, onlineAdv] = this.online.apply(states);
        const onlineQ = combineDueling(onlineValue, onlineAdv);
        const oneHot = tf.oneHot(actions, numActions);
        const selectedQ = tf.sum(tf.mul(onlineQ, oneHot), 1);
        const tdError = tf.sub(targets, selectedQ);
        // Huber loss
        const absErr = tf.abs(tdError);
        const quadratic = tf.minimum(absErr, tf.scalar(1));
        const linear = tf.sub(absErr, quadratic);
        const loss = tf.mean(tf.add(tf.mul(tf.scalar(0.5), tf.square(quadratic)), linear));
        return loss;
      }, true);

      const value = lossTensor ? lossTensor.dataSync()[0] : 0;
      lossTensor?.dispose();
      return value;
    });
  }

  async save(filePath) {
    await mkdir(path.dirname(filePath), { recursive: true });
    const handler = makeJsonIoHandler(filePath);
    await this.online.save(handler);
    const meta = {
      kind: 'dqn',
      version: 1,
      actionSpaceVersion: this.actionSpaceVersion,
      featureDim: this.featureDim,
      numActions: this.numActions,
      hidden: this.hidden,
      epsilon: this.epsilon,
      epsilonMin: this.epsilonMin,
      epsilonDecay: this.epsilonDecay,
      discount: this.discount,
      learningRate: this.learningRate,
      steps: this.steps
    };
    await writeFile(`${filePath}.meta.json`, JSON.stringify(meta, null, 2), 'utf8');
    return { path: filePath };
  }

  static async load(filePath, options = {}) {
    const meta = JSON.parse(await readFile(`${filePath}.meta.json`, 'utf8'));
    const expected = options.actionSpaceVersion ?? DQN_ACTION_SPACE_VERSION;
    if (meta.actionSpaceVersion !== expected) {
      throw new Error(
        `Saved DQN uses action-space v${meta.actionSpaceVersion} but loader expected v${expected}. ` +
        'Re-train with `npm run train` (no silent migration).'
      );
    }
    const agent = new DqnAgent({
      featureDim: meta.featureDim,
      numActions: meta.numActions,
      hidden: meta.hidden,
      learningRate: meta.learningRate,
      discount: meta.discount,
      epsilonStart: meta.epsilon,
      epsilonMin: meta.epsilonMin,
      epsilonDecay: meta.epsilonDecay,
      actionSpaceVersion: meta.actionSpaceVersion,
      seed: options.seed ?? 7
    });
    const handler = makeJsonIoHandler(filePath);
    const loaded = await tf.loadLayersModel(handler);
    agent.online.dispose();
    agent.online = loaded;
    agent.target = buildDuelingNet({
      featureDim: meta.featureDim,
      numActions: meta.numActions,
      hidden: meta.hidden
    });
    copyWeights(agent.target, agent.online);
    agent.optimizer = tf.train.adam(meta.learningRate);
    agent.steps = meta.steps ?? 0;
    return agent;
  }
}

function makeJsonIoHandler(filePath) {
  return {
    async save(modelArtifacts) {
      await mkdir(path.dirname(filePath), { recursive: true });
      const weightsBase64 = Buffer.from(modelArtifacts.weightData).toString('base64');
      const payload = {
        modelTopology: modelArtifacts.modelTopology,
        weightSpecs: modelArtifacts.weightSpecs,
        weightDataBase64: weightsBase64,
        format: modelArtifacts.format,
        generatedBy: modelArtifacts.generatedBy,
        convertedBy: modelArtifacts.convertedBy
      };
      await writeFile(filePath, JSON.stringify(payload), 'utf8');
      return {
        modelArtifactsInfo: {
          dateSaved: new Date(),
          modelTopologyType: 'JSON'
        }
      };
    },
    async load() {
      const raw = await readFile(filePath, 'utf8');
      const payload = JSON.parse(raw);
      const buf = Buffer.from(payload.weightDataBase64, 'base64');
      const weightData = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
      return {
        modelTopology: payload.modelTopology,
        weightSpecs: payload.weightSpecs,
        weightData,
        format: payload.format,
        generatedBy: payload.generatedBy,
        convertedBy: payload.convertedBy
      };
    }
  };
}

function seededRandom(seed) {
  let state = seed >>> 0;
  return function random() {
    state += 0x6D2B79F5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}
