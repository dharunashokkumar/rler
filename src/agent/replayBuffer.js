// Uniform replay buffer with a circular write pointer. Stores transitions as
// flat typed arrays to minimize per-sample allocation.

export class ReplayBuffer {
  constructor({ capacity = 50_000, featureDim, numActions, seed = 7 }) {
    this.capacity = capacity;
    this.featureDim = featureDim;
    this.numActions = numActions;
    this.size = 0;
    this.cursor = 0;
    this.states = new Float32Array(capacity * featureDim);
    this.nextStates = new Float32Array(capacity * featureDim);
    this.actions = new Int32Array(capacity);
    this.rewards = new Float32Array(capacity);
    this.dones = new Uint8Array(capacity);
    this.validNextMask = new Uint8Array(capacity * numActions);
    this.random = seededRandom(seed);
  }

  push(transition) {
    const slot = this.cursor;
    const offset = slot * this.featureDim;
    this.states.set(transition.state, offset);
    if (transition.nextState) {
      this.nextStates.set(transition.nextState, offset);
    } else {
      this.nextStates.fill(0, offset, offset + this.featureDim);
    }
    this.actions[slot] = transition.action;
    this.rewards[slot] = transition.reward;
    this.dones[slot] = transition.done ? 1 : 0;

    const maskOffset = slot * this.numActions;
    this.validNextMask.fill(0, maskOffset, maskOffset + this.numActions);
    if (transition.validNextActions) {
      for (const idx of transition.validNextActions) {
        if (idx >= 0 && idx < this.numActions) this.validNextMask[maskOffset + idx] = 1;
      }
    }

    this.cursor = (this.cursor + 1) % this.capacity;
    this.size = Math.min(this.size + 1, this.capacity);
  }

  sample(batchSize) {
    if (this.size === 0) return null;
    const states = new Float32Array(batchSize * this.featureDim);
    const nextStates = new Float32Array(batchSize * this.featureDim);
    const actions = new Int32Array(batchSize);
    const rewards = new Float32Array(batchSize);
    const dones = new Uint8Array(batchSize);
    const masks = new Float32Array(batchSize * this.numActions);

    for (let i = 0; i < batchSize; i += 1) {
      const idx = Math.floor(this.random() * this.size);
      states.set(
        this.states.subarray(idx * this.featureDim, (idx + 1) * this.featureDim),
        i * this.featureDim
      );
      nextStates.set(
        this.nextStates.subarray(idx * this.featureDim, (idx + 1) * this.featureDim),
        i * this.featureDim
      );
      actions[i] = this.actions[idx];
      rewards[i] = this.rewards[idx];
      dones[i] = this.dones[idx];
      const maskOffset = idx * this.numActions;
      for (let a = 0; a < this.numActions; a += 1) {
        masks[i * this.numActions + a] = this.validNextMask[maskOffset + a];
      }
    }

    return { states, nextStates, actions, rewards, dones, masks };
  }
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
