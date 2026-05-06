#!/usr/bin/env node
import { loadConfig, resolveWorkspacePath } from './config.js';
import { loadCandles } from './data/index.js';
import { saveCsvCandles } from './data/csv.js';
import { fetchYahooCandles } from './data/yahoo.js';
import { runBacktest, runTraining } from './backtest.js';
import { runPaperLive, runPaperReplay } from './paper.js';
import { runWalkforward } from './orchestrators/walkforwardOrchestrator.js';
import { configureLogger, getLogger } from './infra/logger.js';
import { onShutdown, runShutdown } from './infra/shutdown.js';
import { openRunsRepo, closeRunsRepo } from './db/runsRepo.js';

async function main() {
  const { command, options } = parseArgs(process.argv.slice(2));
  const overrides = buildOverrides(options);
  const config = await loadConfig(options.config ?? 'config.example.json', overrides);

  configureLogger({ logDir: `${config.outputDir}/logs`, minLevel: options.logLevel ?? 'info', stdout: false });
  const log = getLogger({ command });

  const repo = await openRepo(log);
  onShutdown(() => closeRunsRepo(), 'runs_repo');

  if (command === 'fetch') {
    const provider = options.provider ?? 'yahoo';
    if (provider !== 'yahoo') {
      throw new Error('fetch currently supports --provider yahoo');
    }
    const candles = await fetchYahooCandles(config);
    const out = resolveWorkspacePath(options.out ?? config.data.cachePath);
    await saveCsvCandles(candles, out);
    log.info('fetch.complete', { count: candles.length, path: out });
    process.stdout.write(`Saved ${candles.length} candles to ${out}\n`);
    return;
  }

  if (command === 'train') {
    await withRunRecord(repo, { kind: 'train', config }, async (runId) => {
      const candles = await loadCandles(config);
      const result = await runTraining(candles, config);
      log.info('train.complete', { runId, ...result });
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return result;
    });
    return;
  }

  if (command === 'backtest') {
    await withRunRecord(repo, { kind: 'backtest', config }, async (runId) => {
      const candles = await loadCandles(config);
      const result = await runBacktest(candles, config);
      log.info('backtest.complete', { runId, summary: result.summary });
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return result;
    });
    return;
  }

  if (command === 'validate') {
    await withRunRecord(repo, { kind: 'validate', config }, async (runId) => {
      const candles = await loadCandles(config);
      const result = await runWalkforward(candles, config, {
        trainBars: numberOption(options.trainBars),
        testBars: numberOption(options.testBars),
        stepBars: numberOption(options.stepBars),
        minTrainBars: numberOption(options.minTrainBars),
        mcSamples: numberOption(options.mcSamples)
      });
      if (repo && runId) {
        for (const fold of result.folds) {
          repo.recordWalkforwardFold(runId, {
            fold: fold.fold,
            trainStart: fold.trainStart,
            trainEnd: fold.trainEnd,
            testStart: fold.testStart,
            testEnd: fold.testEnd,
            summary: fold.summary
          });
        }
      }
      log.info('validate.complete', { runId, folds: result.folds.length });
      process.stdout.write(`${JSON.stringify({
        reportPath: result.reportPath,
        folds: result.folds.length,
        aggregate: result.aggregate,
        monteCarlo: result.monteCarlo
      }, null, 2)}\n`);
      return result;
    });
    return;
  }

  if (command === 'paper') {
    if ((options.mode ?? 'replay') === 'live') {
      await withRunRecord(repo, { kind: 'paper_live', config }, async (runId) => {
        const result = await runPaperLive({ config, loadCandles });
        log.info('paper_live.complete', { runId });
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        return result;
      });
      return;
    }

    await withRunRecord(repo, { kind: 'paper_replay', config }, async (runId) => {
      const candles = await loadCandles(config);
      const result = await runPaperReplay(candles, config);
      log.info('paper_replay.complete', { runId, summary: result.summary });
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return result;
    });
    return;
  }

  printHelp();
}

async function openRepo(log) {
  try {
    return await openRunsRepo();
  } catch (error) {
    log.warn('runs_repo.unavailable', { message: error.message });
    return null;
  }
}

async function withRunRecord(repo, { kind, config }, fn) {
  if (!repo) {
    return fn(null);
  }
  const runId = repo.createRun({
    kind,
    symbol: config.symbol,
    timeframe: config.timeframe,
    config
  });
  try {
    const result = await fn(runId);
    repo.finalizeRun(runId, {
      status: 'completed',
      summary: result?.summary ?? null
    });
    return result;
  } catch (error) {
    repo.finalizeRun(runId, {
      status: 'failed',
      error: error.message
    });
    throw error;
  }
}

function parseArgs(args) {
  const command = args[0] && !args[0].startsWith('--') ? args[0] : 'help';
  const rest = command === 'help' ? args : args.slice(1);
  const options = {};

  for (let index = 0; index < rest.length; index += 1) {
    const item = rest[index];
    if (!item.startsWith('--')) {
      continue;
    }

    const [key, inlineValue] = item.slice(2).split('=');
    const next = rest[index + 1];
    if (inlineValue !== undefined) {
      options[key] = inlineValue;
    } else if (next && !next.startsWith('--')) {
      options[key] = next;
      index += 1;
    } else {
      options[key] = true;
    }
  }

  return { command, options };
}

function numberOption(value) {
  if (value === undefined) return undefined;
  const num = Number(value);
  return Number.isFinite(num) ? num : undefined;
}

function buildOverrides(options) {
  const overrides = {};

  if (options.provider) {
    overrides.data = { ...(overrides.data ?? {}), provider: options.provider };
  }

  if (options.csv) {
    overrides.data = { ...(overrides.data ?? {}), provider: 'csv', csvPath: options.csv };
  }

  if (options.symbol) {
    overrides.symbol = options.symbol;
  }

  if (options.episodes) {
    overrides.training = { episodes: Number(options.episodes) };
  }

  return overrides;
}

function printHelp() {
  process.stdout.write(`Usage:
  node src/cli.js fetch --config config.example.json --provider yahoo --out data/latest_15m.csv
  node src/cli.js train --config config.example.json
  node src/cli.js backtest --config config.example.json
  node src/cli.js validate --config config.example.json --trainBars 200 --testBars 60
  node src/cli.js paper --config config.example.json --mode replay
  node src/cli.js paper --config config.example.json --mode live\n`);
}

main()
  .then(async () => {
    await runShutdown('main_done');
  })
  .catch(async (error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
    await runShutdown('main_error');
  });
