import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ACTIONS } from '../trading/environment.js';

export const TABULAR_ACTION_SPACE_VERSION = 1;

export class QLearningAgent {
  constructor(options = {}) {
    this.learningRate = options.learningRate ?? 0.12;
    this.discount = options.discount ?? 0.95;
    this.epsilon = options.epsilonStart ?? 0.35;
    this.epsilonMin = options.epsilonMin ?? 0.03;
    this.epsilonDecay = options.epsilonDecay ?? 0.985;
    this.random = seededRandom(options.seed ?? 42);
    this.q = new Map();
    this.actionSpaceVersion = options.actionSpaceVersion ?? TABULAR_ACTION_SPACE_VERSION;
  }

  getKind() {
    return 'tabular';
  }

  getActionSpaceVersion() {
    return this.actionSpaceVersion;
  }

  selectAction(state, { explore = true, validActions = null } = {}) {
    this.ensureState(state);
    const candidates = validActions?.length ? validActions : ACTIONS.map((_, index) => index);
    if (explore && this.random() < this.epsilon) {
      return candidates[Math.floor(this.random() * candidates.length)];
    }

    const values = this.q.get(state);
    let bestAction = candidates[0];
    for (const index of candidates.slice(1)) {
      if (values[index] > values[bestAction]) {
        bestAction = index;
      }
    }
    return bestAction;
  }

  learn(state, action, reward, nextState, done, { nextValidActions = null } = {}) {
    this.ensureState(state);
    if (nextState) {
      this.ensureState(nextState);
    }

    const values = this.q.get(state);
    const current = values[action];
    const nextValues = nextState ? this.q.get(nextState) : [];
    const candidates = nextValidActions?.length ? nextValidActions : ACTIONS.map((_, index) => index);
    const nextBest = done || !nextState ? 0 : Math.max(...candidates.map((index) => nextValues[index]));
    values[action] = current + this.learningRate * (reward + this.discount * nextBest - current);
  }

  decayEpsilon() {
    this.epsilon = Math.max(this.epsilonMin, this.epsilon * this.epsilonDecay);
  }

  getEpsilon() {
    return this.epsilon;
  }

  setEpsilon(value) {
    this.epsilon = value;
  }

  encode(row, position) {
    return `${row.state}|p${position}`;
  }

  observe(transition) {
    this.learn(transition.state, transition.action, transition.reward, transition.nextState, transition.done, {
      nextValidActions: transition.validNextActions ?? null
    });
  }

  learnStep() {
    return null;
  }

  ensureState(state) {
    if (!this.q.has(state)) {
      this.q.set(state, Array(ACTIONS.length).fill(0));
    }
  }

  toJSON() {
    return {
      kind: 'tabular-q-learning',
      version: 1,
      actionSpaceVersion: this.actionSpaceVersion,
      actions: ACTIONS,
      learningRate: this.learningRate,
      discount: this.discount,
      epsilon: this.epsilon,
      epsilonMin: this.epsilonMin,
      epsilonDecay: this.epsilonDecay,
      q: Object.fromEntries(this.q)
    };
  }

  static fromJSON(payload, options = {}) {
    const expected = options.actionSpaceVersion ?? TABULAR_ACTION_SPACE_VERSION;
    const stored = payload.actionSpaceVersion ?? TABULAR_ACTION_SPACE_VERSION;
    if (stored !== expected) {
      throw new Error(
        `Saved tabular model uses action-space v${stored} but loader expected v${expected}. ` +
        'Re-train with `npm run train` (no silent migration).'
      );
    }
    const agent = new QLearningAgent({
      learningRate: payload.learningRate,
      discount: payload.discount,
      epsilonStart: payload.epsilon ?? options.epsilonStart,
      epsilonMin: payload.epsilonMin,
      epsilonDecay: payload.epsilonDecay,
      seed: options.seed,
      actionSpaceVersion: stored
    });
    agent.q = new Map(Object.entries(payload.q ?? {}));
    return agent;
  }
}

export async function saveAgent(agent, filePath) {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(agent.toJSON(), null, 2)}\n`, 'utf8');
}

export async function loadAgent(filePath, options = {}) {
  const raw = await readFile(filePath, 'utf8');
  return QLearningAgent.fromJSON(JSON.parse(raw), options);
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
