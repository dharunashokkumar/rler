import http from 'node:http';
import path from 'node:path';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { QLearningAgent, saveAgent } from './agent/qLearningAgent.js';
import { evaluateAgent, trainAgent, runTraining, persistAgent } from './backtest.js';
import { loadConfig, modelPath, reportPath, resolveWorkspacePath } from './config.js';
import { loadCandles, pathExists } from './data/index.js';
import { saveCsvCandles } from './data/csv.js';
import { fetchYahooCandles } from './data/yahoo.js';
import { parseCsv } from './data/csv.js';
import { buildFeatureRows } from './features.js';
import { runPaperReplay } from './paper.js';
import { configureLogger, getLogger } from './infra/logger.js';
import { onShutdown, runShutdown } from './infra/shutdown.js';
import { openRunsRepo, closeRunsRepo } from './db/runsRepo.js';
import { SseHub } from './services/sseHub.js';
import { Monitor } from './services/monitor.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT ?? 4173);
const CANDLES_PER_DAY = 25;

configureLogger({ logDir: 'runs/logs', minLevel: process.env.LOG_LEVEL ?? 'info', stdout: false });
const log = getLogger({ component: 'server' });

let runsRepo = null;
const sseHub = new SseHub();
let monitor = null;
openRunsRepo()
  .then((repo) => {
    runsRepo = repo;
    log.info('runs_repo.opened');
    monitor = new Monitor({ repo, hub: sseHub, intervalMs: 5_000 });
    monitor.start();
  })
  .catch((error) => {
    log.warn('runs_repo.unavailable', { message: error.message });
  });

onShutdown(() => {
  if (monitor) monitor.stop();
  sseHub.close();
  closeRunsRepo();
}, 'runs_repo');
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml'
};

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://${request.headers.host}`);

    if (url.pathname.startsWith('/api/')) {
      await handleApi(request, response, url);
      return;
    }

    await serveStatic(url.pathname, response);
  } catch (error) {
    sendJson(response, 500, {
      error: error.message
    });
  }
});

const keepAlive = setInterval(() => {}, 60 * 60 * 1000);
server.on('close', () => clearInterval(keepAlive));

onShutdown(() => new Promise((resolve) => server.close(() => resolve())), 'http_server');

server.listen(PORT, () => {
  log.info('server.listening', { port: PORT });
  process.stdout.write(`RLER dashboard running at http://localhost:${PORT}\n`);
});

async function recordRun(kind, config, fn) {
  if (!runsRepo) {
    return fn(null);
  }
  const runId = runsRepo.createRun({
    kind,
    symbol: config.symbol,
    timeframe: config.timeframe,
    config
  });
  try {
    const result = await fn(runId);
    runsRepo.finalizeRun(runId, {
      status: 'completed',
      summary: result?.summary ?? null
    });
    persistRunArtifacts(runId, result);
    return result;
  } catch (error) {
    runsRepo.finalizeRun(runId, {
      status: 'failed',
      error: error.message
    });
    throw error;
  }
}

function persistRunArtifacts(runId, result) {
  if (!runsRepo || !result) return;
  try {
    if (Array.isArray(result.equityCurve)) {
      const steps = [];
      for (let i = 0; i < result.equityCurve.length && i < 5_000; i += 1) {
        const point = result.equityCurve[i];
        const decision = result.decisions?.[i];
        steps.push({
          t: point.time,
          action: decision?.action ?? 'HOLD',
          reward: decision?.reward ?? 0,
          equity: point.value,
          drawdown: point.drawdown ?? null
        });
      }
      runsRepo.recordSteps(runId, steps);
    }
    if (Array.isArray(result.trades) && result.trades.length > 0) {
      runsRepo.recordTrades(runId, result.trades);
    }
  } catch (error) {
    log.warn('persist_run_artifacts.failed', { runId, message: error.message });
  }
}

async function handleApi(request, response, url) {
  if (request.method === 'GET' && url.pathname === '/api/companies') {
    const query = url.searchParams.get('q') ?? '';
    const companies = await searchCompanies(query);
    sendJson(response, 200, { companies });
    return;
  }

  if (request.method === 'GET' && url.pathname === '/api/status') {
    sendJson(response, 200, {
      ok: true,
      port: PORT,
      sampleData: 'data/sample_15m.csv',
      companyList: 'data/nse_equity_list.csv'
    });
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/fetch') {
    const body = await readJsonBody(request);
    const config = await buildDashboardConfig(body);
    const candles = await fetchYahooCandles(config);
    const destination = resolveWorkspacePath(body.outPath || config.data.cachePath);
    await saveCsvCandles(candles, destination);
    sendJson(response, 200, {
      candles: candles.length,
      path: destination,
      first: candles[0]?.time,
      last: candles.at(-1)?.time
    });
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/train') {
    const body = await readJsonBody(request);
    const config = await buildDashboardConfig(body);
    const result = await recordRun('train', config, async () => {
      const candles = await loadCandles(config);
      const trained = await runTraining(candles, config);
      return { ...trained, symbol: config.symbol, candles: candles.length };
    });
    sendJson(response, 200, result);
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/backtest') {
    const body = await readJsonBody(request);
    const config = await buildDashboardConfig(body);
    const result = await recordRun('backtest', config, async () => {
      const candles = await loadCandles(config);
      return runDashboardBacktest(candles, config, body);
    });
    sendJson(response, 200, result);
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/paper') {
    const body = await readJsonBody(request);
    const config = await buildDashboardConfig(body);
    const result = await recordRun('paper_replay', config, async () => {
      const candles = await loadCandles(config);
      const currentModelPath = modelPath(config);

      if (!(await pathExists(currentModelPath)) || body.retrainBeforePaper) {
        await runTraining(candles, config);
      }

      const paper = await runPaperReplay(candles, config);
      const report = await readReport(paper.reportPath);
      return {
        symbol: config.symbol,
        candles: candles.length,
        reportPath: paper.reportPath,
        summary: paper.summary,
        equityCurve: report.equityCurve,
        trades: report.trades,
        tradePairs: pairTrades(report.trades),
        journal: report.journal.slice(-120)
      };
    });
    sendJson(response, 200, result);
    return;
  }

  if (request.method === 'GET' && url.pathname === '/api/runs') {
    if (!runsRepo) {
      sendJson(response, 503, { error: 'Runs database unavailable' });
      return;
    }
    const limit = Number(url.searchParams.get('limit') ?? 50);
    const kind = url.searchParams.get('kind');
    const symbol = url.searchParams.get('symbol');
    const runs = runsRepo.listRuns({ limit, kind, symbol });
    sendJson(response, 200, { runs });
    return;
  }

  if (request.method === 'GET' && url.pathname === '/api/events') {
    sseHub.attach(request, response);
    return;
  }

  if (request.method === 'GET' && url.pathname === '/api/alerts') {
    if (!runsRepo?.db) {
      sendJson(response, 200, { alerts: [] });
      return;
    }
    const limit = Number(url.searchParams.get('limit') ?? 50);
    const alerts = runsRepo.db.prepare(`
      SELECT id, run_id, t, type, severity, payload_json
      FROM alerts ORDER BY t DESC LIMIT ?
    `).all(limit).map((row) => ({
      id: Number(row.id),
      runId: row.run_id ? Number(row.run_id) : null,
      t: row.t,
      type: row.type,
      severity: row.severity,
      payload: row.payload_json ? JSON.parse(row.payload_json) : null
    }));
    sendJson(response, 200, { alerts });
    return;
  }

  const equityMatch = /^\/api\/runs\/(\d+)\/equity$/.exec(url.pathname);
  if (request.method === 'GET' && equityMatch) {
    if (!runsRepo) {
      sendJson(response, 503, { error: 'Runs database unavailable' });
      return;
    }
    const id = Number(equityMatch[1]);
    const equity = runsRepo.getEquityCurve(id);
    sendJson(response, 200, { runId: id, equity });
    return;
  }

  if (request.method === 'GET' && url.pathname.startsWith('/api/runs/')) {
    if (!runsRepo) {
      sendJson(response, 503, { error: 'Runs database unavailable' });
      return;
    }
    const id = Number(url.pathname.split('/')[3]);
    const run = runsRepo.getRun(id);
    if (!run) {
      sendJson(response, 404, { error: 'Run not found' });
      return;
    }
    sendJson(response, 200, { run });
    return;
  }

  sendJson(response, 404, { error: 'Unknown API route' });
}

async function runDashboardBacktest(candles, config, body) {
  const rows = buildFeatureRows(candles);
  const testRows = chooseTestRows(rows, Number(body.testDays ?? 1));
  const trainRows = rows.slice(0, rows.length - testRows);
  const holdoutRows = rows.slice(rows.length - testRows);
  const { agent, actionSpace } = await trainAgent(trainRows, config);
  const evaluation = await evaluateAgent(holdoutRows, agent, actionSpace, config);
  const modelDestination = modelPath(config);
  const destination = reportPath(config, 'dashboard_backtest');

  const report = {
    symbol: config.symbol,
    timeframe: config.timeframe,
    candles: candles.length,
    trainedRows: trainRows.length,
    testedRows: holdoutRows.length,
    assumedDays: Number(body.testDays ?? 1),
    agentKind: agent.getKind(),
    summary: evaluation.summary,
    decisions: evaluation.decisions,
    equityCurve: evaluation.equityCurve,
    trades: evaluation.trades,
    tradePairs: pairTrades(evaluation.trades)
  };

  await persistAgent(agent, modelDestination);
  await writeJson(destination, report);

  return {
    ...report,
    modelPath: modelDestination,
    reportPath: destination
  };
}

async function buildDashboardConfig(body) {
  const source = body.dataSource ?? 'sample';
  const data = {};

  if (source === 'yahoo') {
    data.provider = 'yahoo';
    data.yahooRange = body.yahooRange ?? '60d';
    data.cachePath = `data/cache_${safeFilePart(body.symbol ?? 'symbol')}_15m.csv`;
  } else if (source === 'csv') {
    data.provider = 'csv';
    data.csvPath = body.csvPath || 'data/sample_15m.csv';
  } else {
    data.provider = 'csv';
    data.csvPath = 'data/sample_15m.csv';
  }

  return loadConfig('config.example.json', {
    symbol: body.yahooSymbol || body.symbol || 'RELIANCE.NS',
    data,
    portfolio: {
      initialCash: numberWithDefault(body.initialCash, 100000),
      transactionCostBps: numberWithDefault(body.transactionCostBps, 5),
      maxPosition: 1
    },
    training: {
      episodes: numberWithDefault(body.episodes, 120),
      learningRate: numberWithDefault(body.learningRate, 0.12),
      discount: numberWithDefault(body.discount, 0.95),
      epsilonStart: numberWithDefault(body.epsilonStart, 0.35),
      epsilonMin: 0.03,
      epsilonDecay: 0.985,
      seed: numberWithDefault(body.seed, 42),
      trainRatio: 0.7
    },
    reward: {
      overtradePenalty: numberWithDefault(body.overtradePenalty, 0.0002),
      invalidActionPenalty: 0.0005,
      drawdownPenalty: 0.05
    },
    risk: {
      maxDrawdownPct: numberWithDefault(body.maxDrawdownPct, 0.15)
    },
    paper: {
      onlineLearning: body.onlineLearning !== false,
      explorationRate: numberWithDefault(body.paperExplorationRate, 0),
      pollSeconds: 900
    }
  });
}

async function searchCompanies(query) {
  const csvPath = path.join(ROOT, 'data', 'nse_equity_list.csv');
  const text = await readFile(csvPath, 'utf8');
  const rows = parseCsv(text);
  const headers = rows[0].map((header) => header.toLowerCase());
  const normalizedQuery = query.trim().toLowerCase();

  return rows
    .slice(1)
    .map((row) => Object.fromEntries(headers.map((header, index) => [header, row[index] ?? ''])))
    .filter((company) => company.series === 'EQ')
    .filter((company) => {
      if (!normalizedQuery) {
        return true;
      }
      return `${company.symbol} ${company.yahoo_symbol} ${company.name}`.toLowerCase().includes(normalizedQuery);
    })
    .slice(0, 80)
    .map((company) => ({
      symbol: company.symbol,
      yahooSymbol: company.yahoo_symbol,
      name: company.name,
      series: company.series,
      isin: company.isin,
      listedOn: company.listed_on
    }));
}

function chooseTestRows(rows, testDays) {
  const requested = Math.max(1, Math.round(testDays)) * CANDLES_PER_DAY;
  const maxTest = Math.max(3, rows.length - 12);
  return Math.min(requested, maxTest);
}

function pairTrades(trades) {
  const pairs = [];
  let open = null;

  for (const trade of trades) {
    if (trade.action === 'BUY') {
      open = trade;
      continue;
    }

    if (trade.action === 'SELL' && open) {
      const pnl = (trade.price - open.price) * trade.shares - open.fee - trade.fee;
      const returnPct = ((trade.price - open.price) / open.price) * 100;
      pairs.push({
        entryTime: open.time,
        exitTime: trade.time,
        entryPrice: round(open.price),
        exitPrice: round(trade.price),
        shares: round(trade.shares, 4),
        pnl: round(pnl),
        returnPct: round(returnPct, 3)
      });
      open = null;
    }
  }

  if (open) {
    pairs.push({
      entryTime: open.time,
      exitTime: 'OPEN',
      entryPrice: round(open.price),
      exitPrice: null,
      shares: round(open.shares, 4),
      pnl: null,
      returnPct: null
    });
  }

  return pairs;
}

async function serveStatic(urlPath, response) {
  const requestedPath = urlPath === '/' ? '/index.html' : urlPath;
  const safePath = path.normalize(requestedPath).replace(/^(\.\.[/\\])+/, '');
  const filePath = path.join(PUBLIC_DIR, safePath);

  if (!filePath.startsWith(PUBLIC_DIR)) {
    sendText(response, 403, 'Forbidden');
    return;
  }

  if (!(await pathExists(filePath))) {
    sendText(response, 404, 'Not found');
    return;
  }

  const extension = path.extname(filePath);
  response.writeHead(200, {
    'Content-Type': MIME_TYPES[extension] ?? 'application/octet-stream'
  });
  createReadStream(filePath).pipe(response);
}

async function readJsonBody(request) {
  const chunks = [];
  for await (const chunk of request) {
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

async function readReport(filePath) {
  const raw = await readFile(resolveWorkspacePath(filePath), 'utf8');
  return JSON.parse(raw);
}

async function writeJson(filePath, payload) {
  const absolutePath = resolveWorkspacePath(filePath);
  await mkdir(path.dirname(absolutePath), { recursive: true });
  await writeFile(absolutePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}

function sendJson(response, status, payload) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8'
  });
  response.end(JSON.stringify(payload));
}

function sendText(response, status, text) {
  response.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8'
  });
  response.end(text);
}

function numberWithDefault(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function safeFilePart(value) {
  return String(value).replace(/[^a-z0-9_.-]/gi, '_');
}

function round(value, decimals = 2) {
  return Number(value.toFixed(decimals));
}
