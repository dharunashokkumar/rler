export const CONFIG_SCHEMA = {
  type: 'object',
  required: ['symbol', 'timeframe', 'data', 'portfolio', 'training', 'reward', 'risk', 'paper', 'outputDir'],
  shape: {
    symbol: { type: 'string', minLength: 1 },
    exchange: { type: 'string', minLength: 1, optional: true },
    timeframe: { type: 'string', enum: ['15m'] },
    data: {
      type: 'object',
      required: ['provider'],
      shape: {
        provider: { type: 'string', enum: ['csv', 'yahoo'] },
        csvPath: { type: 'string', minLength: 1, optional: true },
        yahooRange: { type: 'string', minLength: 1, optional: true },
        cachePath: { type: 'string', minLength: 1, optional: true }
      }
    },
    portfolio: {
      type: 'object',
      required: ['initialCash', 'transactionCostBps'],
      shape: {
        initialCash: { type: 'number', min: 0, exclusiveMin: true },
        transactionCostBps: { type: 'number', min: 0 },
        maxPosition: { type: 'number', min: 0, optional: true }
      }
    },
    training: {
      type: 'object',
      required: ['episodes', 'learningRate', 'discount', 'epsilonStart', 'epsilonMin', 'epsilonDecay', 'seed', 'trainRatio'],
      shape: {
        episodes: { type: 'number', integer: true, min: 1 },
        learningRate: { type: 'number', min: 0, max: 1 },
        discount: { type: 'number', min: 0, max: 1 },
        epsilonStart: { type: 'number', min: 0, max: 1 },
        epsilonMin: { type: 'number', min: 0, max: 1 },
        epsilonDecay: { type: 'number', min: 0, max: 1 },
        seed: { type: 'number', integer: true },
        trainRatio: { type: 'number', min: 0.1, max: 0.95 }
      }
    },
    reward: {
      type: 'object',
      required: ['overtradePenalty', 'invalidActionPenalty', 'drawdownPenalty'],
      shape: {
        overtradePenalty: { type: 'number', min: 0 },
        invalidActionPenalty: { type: 'number', min: 0 },
        drawdownPenalty: { type: 'number', min: 0 }
      }
    },
    risk: {
      type: 'object',
      required: ['maxDrawdownPct'],
      shape: {
        maxDrawdownPct: { type: 'number', min: 0, max: 1 },
        dailyLossPct: { type: 'number', min: 0, max: 1, optional: true },
        riskPerTradePct: { type: 'number', min: 0, max: 1, optional: true },
        atrStopMultiple: { type: 'number', min: 0.1, max: 20, optional: true }
      }
    },
    paper: {
      type: 'object',
      required: ['onlineLearning', 'explorationRate', 'pollSeconds'],
      shape: {
        onlineLearning: { type: 'boolean' },
        explorationRate: { type: 'number', min: 0, max: 1 },
        pollSeconds: { type: 'number', integer: true, min: 5 }
      }
    },
    outputDir: { type: 'string', minLength: 1 },
    agent: {
      type: 'object',
      optional: true,
      shape: {
        kind: { type: 'string', enum: ['tabular', 'dqn'], optional: true }
      }
    },
    features: {
      type: 'object',
      optional: true,
      shape: {
        legacyOnly: { type: 'boolean', optional: true },
        warmup: { type: 'number', integer: true, min: 5, optional: true }
      }
    },
    sentiment: {
      type: 'object',
      optional: true,
      shape: {
        enabled: { type: 'boolean', optional: true },
        halfLifeMinutes: { type: 'number', min: 1, optional: true },
        sources: { type: 'array', optional: true }
      }
    }
  }
};

export function validate(value, schema, path = '$') {
  const errors = [];
  walk(value, schema, path, errors);
  return { ok: errors.length === 0, errors };
}

function walk(value, schema, path, errors) {
  if (schema.optional && (value === undefined || value === null)) {
    return;
  }
  if (value === undefined || value === null) {
    if (!schema.optional) {
      errors.push(`${path} is required`);
    }
    return;
  }

  switch (schema.type) {
    case 'string':
      validateString(value, schema, path, errors);
      return;
    case 'number':
      validateNumber(value, schema, path, errors);
      return;
    case 'boolean':
      if (typeof value !== 'boolean') {
        errors.push(`${path} must be boolean (got ${typeof value})`);
      }
      return;
    case 'array':
      if (!Array.isArray(value)) {
        errors.push(`${path} must be an array`);
      }
      return;
    case 'object':
      validateObject(value, schema, path, errors);
      return;
    default:
      errors.push(`${path} unknown schema type "${schema.type}"`);
  }
}

function validateString(value, schema, path, errors) {
  if (typeof value !== 'string') {
    errors.push(`${path} must be string (got ${typeof value})`);
    return;
  }
  if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
    errors.push(`${path} must be at least ${schema.minLength} characters`);
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    errors.push(`${path} must be one of [${schema.enum.join(', ')}] (got "${value}")`);
  }
  if (schema.pattern instanceof RegExp && !schema.pattern.test(value)) {
    errors.push(`${path} did not match pattern ${schema.pattern}`);
  }
}

function validateNumber(value, schema, path, errors) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    errors.push(`${path} must be a finite number`);
    return;
  }
  if (schema.integer && !Number.isInteger(value)) {
    errors.push(`${path} must be an integer`);
  }
  if (typeof schema.min === 'number') {
    if (schema.exclusiveMin ? value <= schema.min : value < schema.min) {
      errors.push(`${path} must be ${schema.exclusiveMin ? '>' : '>='} ${schema.min}`);
    }
  }
  if (typeof schema.max === 'number' && value > schema.max) {
    errors.push(`${path} must be <= ${schema.max}`);
  }
}

function validateObject(value, schema, path, errors) {
  if (typeof value !== 'object' || Array.isArray(value)) {
    errors.push(`${path} must be an object`);
    return;
  }
  const required = schema.required ?? [];
  for (const key of required) {
    if (value[key] === undefined) {
      errors.push(`${path}.${key} is required`);
    }
  }
  if (schema.shape) {
    for (const [key, child] of Object.entries(schema.shape)) {
      if (value[key] !== undefined) {
        walk(value[key], child, `${path}.${key}`, errors);
      } else if (!child.optional && required.includes(key)) {
        // already reported above
      }
    }
  }
}

export function assertValid(value, schema = CONFIG_SCHEMA) {
  const { ok, errors } = validate(value, schema);
  if (!ok) {
    const error = new Error(`Config validation failed:\n  - ${errors.join('\n  - ')}`);
    error.errors = errors;
    throw error;
  }
  return value;
}

export function applyConditionalRules(config) {
  if (config.data?.provider === 'csv' && !config.data?.csvPath) {
    throw new Error('config.data.csvPath is required when provider is "csv"');
  }
}
