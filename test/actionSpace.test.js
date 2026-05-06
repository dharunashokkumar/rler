import test from 'node:test';
import assert from 'node:assert/strict';
import { ActionSpaceV1, ActionSpaceV2, buildActionSpace } from '../src/trading/actionSpace.js';

test('v1 decodes legacy actions to full-size intents', () => {
  const space = new ActionSpaceV1();
  assert.equal(space.size(), 3);
  assert.deepEqual(space.intent(space.indexOf('BUY')), { side: 'BUY', fraction: 1, label: 'BUY' });
  assert.deepEqual(space.intent(space.indexOf('SELL')), { side: 'SELL', fraction: 1, label: 'SELL' });
  assert.deepEqual(space.intent(space.indexOf('HOLD')), { side: 'HOLD', fraction: 0, label: 'HOLD' });
});

test('v2 decodes sized actions to fractional intents', () => {
  const space = new ActionSpaceV2();
  assert.equal(space.size(), 7);
  assert.deepEqual(space.intent(space.indexOf('BUY_25')).fraction, 0.25);
  assert.deepEqual(space.intent(space.indexOf('SELL_50')).side, 'SELL');
  assert.deepEqual(space.intent(space.indexOf('BUY_100')).fraction, 1);
});

test('v1 valid mask reflects flat / long state', () => {
  const space = new ActionSpaceV1();
  assert.deepEqual(space.validMask({ shares: 0, cash: 100 }).sort(), [0, 1].sort());
  assert.deepEqual(space.validMask({ shares: 1, cash: 0 }).sort(), [0, 2].sort());
});

test('v2 valid mask exposes all sizes when capable', () => {
  const space = new ActionSpaceV2();
  const flat = space.validMask({ shares: 0, cash: 100 }).sort((a, b) => a - b);
  assert.deepEqual(flat, [0, 1, 2, 3]);
  const long = space.validMask({ shares: 5, cash: 100 }).sort((a, b) => a - b);
  assert.deepEqual(long, [0, 1, 2, 3, 4, 5, 6]);
});

test('buildActionSpace returns the right version', () => {
  assert.equal(buildActionSpace(1).version, 1);
  assert.equal(buildActionSpace(2).version, 2);
  assert.equal(buildActionSpace('v2').version, 2);
});
