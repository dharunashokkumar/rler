const handlers = [];
let installed = false;
let shuttingDown = false;

export function onShutdown(fn, name = 'handler') {
  handlers.push({ fn, name });
  ensureInstalled();
}

export async function runShutdown(reason = 'manual') {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;

  for (const { fn, name } of handlers.slice().reverse()) {
    try {
      await fn(reason);
    } catch (error) {
      process.stderr.write(`shutdown.${name}_failed ${error.message}\n`);
    }
  }
}

function ensureInstalled() {
  if (installed) {
    return;
  }
  installed = true;

  const onSignal = (signal) => async () => {
    await runShutdown(signal);
    process.exit(0);
  };

  process.once('SIGINT', onSignal('SIGINT'));
  process.once('SIGTERM', onSignal('SIGTERM'));
  process.once('beforeExit', async () => {
    await runShutdown('beforeExit');
  });
}
