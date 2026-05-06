import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { CONFIG_SCHEMA, assertValid, applyConditionalRules } from './infra/configSchema.js';

export const DEFAULT_CONFIG = {
  symbol: 'RELIANCE.NS',
  exchange: 'NSE',
  timeframe: '15m',
  data: {
    provider: 'csv',
    csvPath: 'data/sample_15m.csv',
    yahooRange: '60d',
    cachePath: 'data/latest_15m.csv'
  },
  portfolio: {
    initialCash: 100000,
    transactionCostBps: 5,
    maxPosition: 1
  },
  training: {
    episodes: 120,
    learningRate: 0.12,
    discount: 0.95,
    epsilonStart: 0.35,
    epsilonMin: 0.03,
    epsilonDecay: 0.985,
    seed: 42,
    trainRatio: 0.7
  },
  reward: {
    overtradePenalty: 0.0002,
    invalidActionPenalty: 0.0005,
    drawdownPenalty: 0.05
  },
  risk: {
    maxDrawdownPct: 0.15
  },
  paper: {
    onlineLearning: true,
    explorationRate: 0,
    pollSeconds: 900
  },
  outputDir: 'runs'
};

export async function loadConfig(configPath = 'config.example.json', overrides = {}) {
  let fileConfig = {};
  try {
    const raw = await readFile(configPath, 'utf8');
    fileConfig = JSON.parse(raw);
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw new Error(`Could not read config ${configPath}: ${error.message}`);
    }
  }

  const config = deepMerge(DEFAULT_CONFIG, fileConfig);
  const merged = deepMerge(config, overrides);
  validateConfig(merged);
  return merged;
}

export function resolveWorkspacePath(filePath, cwd = process.cwd()) {
  return path.isAbsolute(filePath) ? filePath : path.join(cwd, filePath);
}

export function modelPath(config) {
  const safeSymbol = config.symbol.replace(/[^a-z0-9_.-]/gi, '_');
  return path.join(config.outputDir, 'models', `${safeSymbol}_${config.timeframe}_qtable.json`);
}

export function reportPath(config, name) {
  const safeSymbol = config.symbol.replace(/[^a-z0-9_.-]/gi, '_');
  return path.join(config.outputDir, `${safeSymbol}_${config.timeframe}_${name}.json`);
}

function validateConfig(config) {
  assertValid(config, CONFIG_SCHEMA);
  applyConditionalRules(config);
}

function deepMerge(base, override) {
  if (!isPlainObject(base) || !isPlainObject(override)) {
    return override === undefined ? base : override;
  }

  const merged = { ...base };
  for (const [key, value] of Object.entries(override)) {
    merged[key] = deepMerge(base[key], value);
  }
  return merged;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
