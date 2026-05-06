import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { scoreHeadline, tokenize } from '../src/sentiment/lexiconScorer.js';
import { parseRss } from '../src/sentiment/rssClient.js';
import { SentimentAggregator } from '../src/sentiment/aggregator.js';
import { SentimentStore } from '../src/sentiment/sentimentStore.js';
import { openRunsRepo, closeRunsRepo } from '../src/db/runsRepo.js';
import { buildFeatureRows } from '../src/features/pipeline.js';
import { makeCandles } from './helpers.js';

test('lexicon scorer recognizes positive and negative headlines', () => {
  assert.ok(scoreHeadline('Reliance shares surge to record high on strong profit') > 0.2);
  assert.ok(scoreHeadline('TCS plunges after fraud probe; CEO resigns') < -0.2);
});

test('lexicon scorer is bounded and handles negation', () => {
  const positive = scoreHeadline('shares surge');
  const negated = scoreHeadline('shares not surge');
  assert.ok(positive > 0);
  assert.ok(negated < positive);
  assert.ok(scoreHeadline('') === 0);
  assert.ok(scoreHeadline('quarterly results released today') === 0);
});

test('lexicon scorer respects clamp', () => {
  const stacked = scoreHeadline('massive surge rally jumps soar profit profit profit');
  assert.ok(stacked >= -1 && stacked <= 1);
});

test('tokenize splits on non-alpha and lowercases', () => {
  assert.deepEqual(tokenize("Profit jumps 25% on strong demand!"), ['profit', 'jumps', '25', 'on', 'strong', 'demand']);
});

test('parseRss extracts items with title and pubDate', () => {
  const xml = `<?xml version="1.0"?>
    <rss><channel>
      <item>
        <title><![CDATA[Reliance shares jump on strong Q2 results]]></title>
        <link>https://example.com/a</link>
        <pubDate>Mon, 20 Jan 2026 10:30:00 GMT</pubDate>
      </item>
      <item>
        <title>TCS plunges 5% on weak guidance</title>
        <link>https://example.com/b</link>
        <pubDate>Mon, 20 Jan 2026 11:00:00 GMT</pubDate>
      </item>
    </channel></rss>`;
  const items = parseRss(xml, 'test');
  assert.equal(items.length, 2);
  assert.match(items[0].title, /Reliance/);
  assert.match(items[1].title, /TCS plunges/);
  assert.ok(items[0].publishedAt > 0);
});

test('aggregator decays older headlines toward zero', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rler-sent-'));
  try {
    const repo = await openRunsRepo({ dbPath: path.join(dir, 'rler.db') });
    const store = new SentimentStore(repo);
    const now = Date.parse('2026-01-20T10:00:00Z');
    store.upsertHeadlines([
      { source: 'a', symbol: 'TEST.NS', title: 'fresh positive', score: 1, link: 'l1', publishedAt: now - 5 * 60 * 1000 },
      { source: 'a', symbol: 'TEST.NS', title: 'old positive', score: 1, link: 'l2', publishedAt: now - 5 * 60 * 60 * 1000 }
    ]);
    const agg = new SentimentAggregator(store, { halfLifeMinutes: 30 });
    const result = agg.scoreAt('TEST.NS', now);
    assert.equal(result.count, 2);
    assert.ok(result.score > 0);
    // Fresh positive should dominate; older one should contribute much less.
    const freshOnly = agg.scoreAt('TEST.NS', now - 5 * 60 * 60 * 1000 - 60 * 1000);
    assert.ok(result.score > freshOnly.score);
  } finally {
    closeRunsRepo();
    await rm(dir, { recursive: true, force: true });
  }
});

test('feature pipeline still runs with sentiment.enabled=false (no provider)', () => {
  const candles = makeCandles(60);
  const rows = buildFeatureRows(candles, { warmup: 20 });
  for (const row of rows) {
    assert.equal(row.sentiment.score, 0);
    assert.equal(row.sentiment.count, 0);
  }
});

test('feature pipeline injects sentiment columns when a provider is given', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rler-sent-feat-'));
  try {
    const repo = await openRunsRepo({ dbPath: path.join(dir, 'rler.db') });
    const store = new SentimentStore(repo);
    const candles = makeCandles(60);
    const middle = candles[40].timestamp;
    store.upsertHeadlines([
      { source: 'rss', symbol: 'TEST.NS', title: 'shares surge', score: 0.7, link: 'l1', publishedAt: middle - 30 * 60 * 1000 }
    ]);
    const agg = new SentimentAggregator(store, { halfLifeMinutes: 60 });
    const rows = buildFeatureRows(candles, {
      warmup: 20,
      sentimentProvider: agg,
      symbol: 'TEST.NS'
    });
    const recent = rows.find((r) => r.timestamp >= middle && r.timestamp < middle + 60 * 60 * 1000);
    assert.ok(recent);
    assert.ok(recent.sentiment.count >= 1);
    assert.ok(recent.sentiment.score > 0);
  } finally {
    closeRunsRepo();
    await rm(dir, { recursive: true, force: true });
  }
});
