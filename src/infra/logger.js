import { mkdir, appendFile } from 'node:fs/promises';
import path from 'node:path';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

let activeSink = null;
let writeChain = Promise.resolve();

export function configureLogger({ logDir = 'runs/logs', minLevel = 'info', stdout = true } = {}) {
  activeSink = {
    logDir,
    minThreshold: LEVELS[minLevel] ?? LEVELS.info,
    stdout,
    pendingDir: null
  };
  return activeSink;
}

export function getLogger(context = {}) {
  return {
    debug: (evt, data) => emit('debug', evt, data, context),
    info: (evt, data) => emit('info', evt, data, context),
    warn: (evt, data) => emit('warn', evt, data, context),
    error: (evt, data) => emit('error', evt, data, context),
    child: (extra) => getLogger({ ...context, ...extra })
  };
}

function emit(level, evt, data, context) {
  if (!activeSink) {
    configureLogger();
  }
  const threshold = LEVELS[level];
  if (threshold < activeSink.minThreshold) {
    return;
  }

  const record = {
    ts: new Date().toISOString(),
    level,
    evt: evt ?? 'event',
    ...context,
    ...(data ? { ctx: serialize(data) } : {})
  };

  const line = `${JSON.stringify(record)}\n`;

  if (activeSink.stdout) {
    process.stdout.write(line);
  }

  writeChain = writeChain.then(() => writeToFile(line)).catch((error) => {
    process.stderr.write(`logger.write_failed ${error.message}\n`);
  });
}

export function flushLogger() {
  return writeChain;
}

async function writeToFile(line) {
  if (!activeSink) {
    return;
  }
  const date = new Date().toISOString().slice(0, 10);
  const filePath = path.join(activeSink.logDir, `${date}.jsonl`);
  if (activeSink.pendingDir !== activeSink.logDir) {
    await mkdir(activeSink.logDir, { recursive: true });
    activeSink.pendingDir = activeSink.logDir;
  }
  await appendFile(filePath, line, 'utf8');
}

function serialize(data) {
  if (data instanceof Error) {
    return { message: data.message, name: data.name, stack: data.stack };
  }
  return data;
}

export const log = getLogger();
