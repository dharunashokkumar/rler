import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { configureLogger, getLogger, flushLogger } from '../src/infra/logger.js';

test('logger writes JSON-line records to dated file', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rler-log-'));
  try {
    configureLogger({ logDir: dir, minLevel: 'debug', stdout: false });
    const log = getLogger({ scope: 'test' });
    log.info('test.event', { foo: 'bar' });
    log.warn('test.warn');
    await flushLogger();

    const files = await readdir(dir);
    assert.equal(files.length, 1);
    const content = await readFile(path.join(dir, files[0]), 'utf8');
    const lines = content.trim().split('\n');
    assert.equal(lines.length, 2);
    const first = JSON.parse(lines[0]);
    assert.equal(first.evt, 'test.event');
    assert.equal(first.level, 'info');
    assert.equal(first.scope, 'test');
    assert.equal(first.ctx.foo, 'bar');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('logger respects minLevel threshold', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rler-log-'));
  try {
    configureLogger({ logDir: dir, minLevel: 'warn', stdout: false });
    const log = getLogger();
    log.info('skipped');
    log.warn('captured');
    await flushLogger();

    const files = await readdir(dir);
    const content = await readFile(path.join(dir, files[0]), 'utf8');
    const lines = content.trim().split('\n');
    assert.equal(lines.length, 1);
    assert.match(lines[0], /captured/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
