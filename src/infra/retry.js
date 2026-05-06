export async function withRetry(fn, options = {}) {
  const {
    attempts = 4,
    baseDelayMs = 200,
    maxDelayMs = 4000,
    factor = 2,
    jitter = 0.3,
    retryOn = defaultRetryPredicate,
    onRetry
  } = options;

  let lastError;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await fn(attempt);
    } catch (error) {
      lastError = error;
      if (attempt === attempts || !retryOn(error, attempt)) {
        throw error;
      }
      const delay = nextDelay({ attempt, baseDelayMs, maxDelayMs, factor, jitter });
      if (typeof onRetry === 'function') {
        onRetry({ error, attempt, delay });
      }
      await sleep(delay);
    }
  }

  throw lastError;
}

export function defaultRetryPredicate(error) {
  if (!error) return false;
  if (error.name === 'AbortError') return false;
  if (typeof error.status === 'number') {
    return error.status >= 500 || error.status === 429;
  }
  if (typeof error.code === 'string') {
    return ['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ENOTFOUND', 'ECONNREFUSED'].includes(error.code);
  }
  if (error.message && /HTTP\s+(5\d\d|429)/i.test(error.message)) {
    return true;
  }
  return false;
}

function nextDelay({ attempt, baseDelayMs, maxDelayMs, factor, jitter }) {
  const exponential = Math.min(maxDelayMs, baseDelayMs * factor ** (attempt - 1));
  const jitterRange = exponential * jitter;
  const offset = (Math.random() * 2 - 1) * jitterRange;
  return Math.max(0, Math.round(exponential + offset));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
