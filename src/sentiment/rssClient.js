// Lightweight RSS fetcher for a small whitelist of Indian financial-news
// sources. Parses XML with a regex-based pull (no DOM/XML dependency), since
// the feeds are well-formed and we only need title + pubDate.

import { withRetry } from '../infra/retry.js';
import { log } from '../infra/logger.js';

export const DEFAULT_SOURCES = [
  { name: 'moneycontrol_business', url: 'https://www.moneycontrol.com/rss/business.xml' },
  { name: 'moneycontrol_buzzing', url: 'https://www.moneycontrol.com/rss/buzzingstocks.xml' },
  { name: 'et_markets', url: 'https://economictimes.indiatimes.com/markets/rssfeeds/1977021501.cms' }
];

export async function fetchHeadlines(source, options = {}) {
  const xml = await withRetry(async () => {
    const response = await fetch(source.url, {
      headers: { 'User-Agent': options.userAgent ?? 'rler/0.2' }
    });
    if (!response.ok) {
      const error = new Error(`RSS ${source.name} HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return response.text();
  }, {
    attempts: options.attempts ?? 3,
    baseDelayMs: 250,
    onRetry: ({ error, attempt }) => log.warn('rss.retry', { source: source.name, attempt, message: error.message })
  });
  return parseRss(xml, source.name);
}

export function parseRss(xml, sourceName = 'rss') {
  const items = [];
  const itemRegex = /<item[\s\S]*?<\/item>/gi;
  let match;
  while ((match = itemRegex.exec(xml)) !== null) {
    const block = match[0];
    const title = extractTag(block, 'title');
    const link = extractTag(block, 'link');
    const pubDate = extractTag(block, 'pubDate') ?? extractTag(block, 'dc:date');
    const description = extractTag(block, 'description');
    if (!title) continue;
    items.push({
      source: sourceName,
      title: stripCdata(title).trim(),
      link: stripCdata(link ?? '').trim(),
      description: stripCdata(description ?? '').trim(),
      publishedAt: pubDate ? new Date(stripCdata(pubDate).trim()).getTime() : Date.now()
    });
  }
  return items;
}

export async function fetchAllHeadlines(sources = DEFAULT_SOURCES, options = {}) {
  const all = [];
  for (const source of sources) {
    try {
      const items = await fetchHeadlines(source, options);
      all.push(...items);
    } catch (error) {
      log.warn('rss.fetch_failed', { source: source.name, message: error.message });
    }
  }
  return all;
}

function extractTag(block, tag) {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = re.exec(block);
  return m ? m[1] : null;
}

function stripCdata(value) {
  if (!value) return '';
  return value.replace(/^<!\[CDATA\[/, '').replace(/\]\]>$/, '');
}
