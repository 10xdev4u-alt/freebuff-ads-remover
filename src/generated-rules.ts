import fs from 'node:fs';
import type { RuleDelta } from './rule-registry.js';

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

function isRuleDelta(value: unknown): value is RuleDelta {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const delta = value as Record<string, unknown>;
  if (!isStringArray(delta.addEndpoints)) return false;
  if ('addHosts' in delta && !isStringArray(delta.addHosts)) return false;
  if (!delta.addSelectors || typeof delta.addSelectors !== 'object' || Array.isArray(delta.addSelectors)) return false;
  if (!Object.values(delta.addSelectors as Record<string, unknown>).every(isStringArray)) return false;
  return typeof delta.source === 'string';
}

export function loadGeneratedRules(path?: string): RuleDelta | null {
  const p = path ?? (process.env.FREEBUFF_GENERATED_RULES_PATH || '');
  if (!p) return null;
  try {
    if (!fs.existsSync(p)) return null;
    const raw = fs.readFileSync(p, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    // Runtime config dirs are a second trust boundary: the CI gate validates
    // the shipped delta, but a hand-edit or bad merge here could otherwise
    // corrupt the effective registry (a string addEndpoints iterates per char).
    if (!isRuleDelta(parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

