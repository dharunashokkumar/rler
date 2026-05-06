// Shared Agent contract. Both QLearningAgent and DqnAgent implement these
// methods so backtest/paper loops can be agnostic about the underlying
// algorithm. selectAction and learnStep are hot-path; observe is called once
// per environment step.

export class Agent {
  selectAction(/* state, { explore, validActions } */) {
    throw new Error('selectAction not implemented');
  }

  observe(/* transition */) {
    throw new Error('observe not implemented');
  }

  learnStep() {
    return null;
  }

  decayEpsilon() {}

  getEpsilon() {
    return 0;
  }

  setEpsilon() {}

  getKind() {
    return 'unknown';
  }

  getActionSpaceVersion() {
    return 1;
  }

  encode(/* row, position */) {
    throw new Error('encode not implemented');
  }

  async save(/* path */) {
    throw new Error('save not implemented');
  }
}

/**
 * @typedef {Object} Transition
 * @property {string|Float32Array} state
 * @property {number} action
 * @property {number} reward
 * @property {string|Float32Array|null} nextState
 * @property {boolean} done
 * @property {number[]} [validNextActions]
 */
