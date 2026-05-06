import { access } from 'node:fs/promises';
import { resolveWorkspacePath } from '../config.js';
import { loadCsvCandles, saveCsvCandles } from './csv.js';
import { fetchYahooCandles } from './yahoo.js';

export async function loadCandles(config) {
  if (config.data.provider === 'csv') {
    return loadCsvCandles(resolveWorkspacePath(config.data.csvPath));
  }

  if (config.data.provider === 'yahoo') {
    const candles = await fetchYahooCandles(config);
    if (config.data.cachePath) {
      await saveCsvCandles(candles, resolveWorkspacePath(config.data.cachePath));
    }
    return candles;
  }

  throw new Error(`Unsupported data provider: ${config.data.provider}`);
}

export async function pathExists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}
