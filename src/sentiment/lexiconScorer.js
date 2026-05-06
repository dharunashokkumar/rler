// Headline-only lexicon scorer with negation and intensifier handling. Returns
// a score in [-1, 1] regardless of headline length, so a long headline with a
// single charged word can't overwhelm a short, very negative one.

import { POSITIVE_TERMS, NEGATIVE_TERMS, INTENSIFIERS, NEGATIONS } from './lexicon.js';

const NEGATION_WINDOW = 3;
const INTENSIFIER_WEIGHT = 1.5;

export function scoreHeadline(text) {
  if (!text || typeof text !== 'string') return 0;
  const tokens = tokenize(text);
  if (tokens.length === 0) return 0;

  let totalScore = 0;
  let chargedTokens = 0;

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    let weight = POSITIVE_TERMS[token] ?? NEGATIVE_TERMS[token] ?? 0;
    if (weight === 0) continue;

    let multiplier = 1;
    let negated = false;
    for (let back = 1; back <= NEGATION_WINDOW && i - back >= 0; back += 1) {
      const prev = tokens[i - back];
      if (NEGATIONS.has(prev)) {
        negated = !negated;
      }
      if (INTENSIFIERS.has(prev)) {
        multiplier *= INTENSIFIER_WEIGHT;
      }
    }
    if (negated) multiplier *= -1;
    totalScore += weight * multiplier;
    chargedTokens += 1;
  }

  if (chargedTokens === 0) return 0;
  const normalized = totalScore / Math.sqrt(chargedTokens);
  return clamp(normalized / 2, -1, 1);
}

export function tokenize(text) {
  return text
    .toLowerCase()
    .replace(/[’]/g, "'")
    .split(/[^a-z0-9']+/)
    .filter(Boolean);
}

function clamp(value, min, max) {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}
