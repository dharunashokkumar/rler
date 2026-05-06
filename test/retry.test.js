import test from 'node:test';
import assert from 'node:assert/strict';
import { withRetry, defaultRetryPredicate } from '../src/infra/retry.js';

test('withRetry succeeds on first try without delay', async () => {
  let calls = 0;
  const result = await withRetry(async () => {
    calls += 1;
    return 'ok';
  });
  assert.equal(result, 'ok');
  assert.equal(calls, 1);
});

test('withRetry retries on retryable error then succeeds', async () => {
  let calls = 0;
  const result = await withRetry(async () => {
    calls += 1;
    if (calls < 3) {
      const error = new Error('HTTP 503');
      error.status = 503;
      throw error;
    }
    return 'recovered';
  }, { baseDelayMs: 1, jitter: 0 });

  assert.equal(result, 'recovered');
  assert.equal(calls, 3);
});

test('withRetry stops retrying when predicate returns false', async () => {
  let calls = 0;
  await assert.rejects(
    withRetry(async () => {
      calls += 1;
      const error = new Error('client error');
      error.status = 400;
      throw error;
    }, { baseDelayMs: 1 }),
    /client error/
  );
  assert.equal(calls, 1);
});

test('defaultRetryPredicate distinguishes 5xx from 4xx', () => {
  assert.equal(defaultRetryPredicate({ status: 503 }), true);
  assert.equal(defaultRetryPredicate({ status: 429 }), true);
  assert.equal(defaultRetryPredicate({ status: 400 }), false);
  assert.equal(defaultRetryPredicate({ code: 'ECONNRESET' }), true);
  assert.equal(defaultRetryPredicate({ code: 'EACCES' }), false);
});
