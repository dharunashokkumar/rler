// Action space abstraction. v1 keeps the legacy 3-action space (HOLD/BUY/SELL)
// for backward compatibility with saved tabular Q-tables. v2 adds fractional
// sizing for richer agents (DQN). The version number is recorded with every
// saved model — loaders refuse cross-version loads to prevent silent corruption.

export const ACTIONS_V1 = ['HOLD', 'BUY', 'SELL'];
export const ACTIONS_V2 = ['HOLD', 'BUY_25', 'BUY_50', 'BUY_100', 'SELL_25', 'SELL_50', 'SELL_100'];

export class ActionSpaceV1 {
  constructor() {
    this.version = 1;
    this.actions = ACTIONS_V1;
  }

  size() {
    return this.actions.length;
  }

  intent(actionIndex) {
    const action = this.actions[actionIndex] ?? 'HOLD';
    if (action === 'BUY') return { side: 'BUY', fraction: 1, label: 'BUY' };
    if (action === 'SELL') return { side: 'SELL', fraction: 1, label: 'SELL' };
    return { side: 'HOLD', fraction: 0, label: 'HOLD' };
  }

  indexOf(label) {
    return this.actions.indexOf(label);
  }

  validMask({ shares, cash }) {
    const mask = [this.indexOf('HOLD')];
    if (shares === 0 && cash > 0) mask.push(this.indexOf('BUY'));
    if (shares > 0) mask.push(this.indexOf('SELL'));
    return mask;
  }
}

export class ActionSpaceV2 {
  constructor() {
    this.version = 2;
    this.actions = ACTIONS_V2;
  }

  size() {
    return this.actions.length;
  }

  intent(actionIndex) {
    const label = this.actions[actionIndex] ?? 'HOLD';
    if (label === 'HOLD') return { side: 'HOLD', fraction: 0, label };
    const [side, pctText] = label.split('_');
    const fraction = Number(pctText) / 100;
    return { side, fraction, label };
  }

  indexOf(label) {
    return this.actions.indexOf(label);
  }

  validMask({ shares, cash }) {
    const mask = [this.indexOf('HOLD')];
    if (cash > 0) {
      mask.push(this.indexOf('BUY_25'));
      mask.push(this.indexOf('BUY_50'));
      mask.push(this.indexOf('BUY_100'));
    }
    if (shares > 0) {
      mask.push(this.indexOf('SELL_25'));
      mask.push(this.indexOf('SELL_50'));
      mask.push(this.indexOf('SELL_100'));
    }
    return mask;
  }
}

export function buildActionSpace(version = 1) {
  if (version === 2 || version === 'v2') return new ActionSpaceV2();
  return new ActionSpaceV1();
}
