import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { candlesToCsv, normalizeCandles } from './candles.js';

export async function loadCsvCandles(filePath) {
  const text = await readFile(filePath, 'utf8');
  const rows = parseCsv(text);
  if (rows.length === 0) {
    throw new Error(`CSV file ${filePath} is empty`);
  }

  const headers = rows[0].map((header) => header.trim().toLowerCase());
  const candles = rows.slice(1).filter((row) => row.some(Boolean)).map((row) => {
    const object = {};
    headers.forEach((header, index) => {
      object[header] = row[index];
    });
    return object;
  });

  return normalizeCandles(candles);
}

export async function saveCsvCandles(candles, filePath) {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, candlesToCsv(candles), 'utf8');
}

export function parseCsv(text) {
  return text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map(parseCsvLine);
}

function parseCsvLine(line) {
  const values = [];
  let value = '';
  let inQuotes = false;

  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    const next = line[index + 1];

    if (character === '"' && inQuotes && next === '"') {
      value += '"';
      index += 1;
      continue;
    }

    if (character === '"') {
      inQuotes = !inQuotes;
      continue;
    }

    if (character === ',' && !inQuotes) {
      values.push(value.trim());
      value = '';
      continue;
    }

    value += character;
  }

  values.push(value.trim());
  return values;
}
