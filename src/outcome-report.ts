import fs from 'node:fs';
import path from 'node:path';
import { getConfigDir } from './config.js';
import { readOutcomeLogLines } from './outcome-log.js';

export interface OutcomeEnvelope { v: number; at: number; healHash: string; route: string; suppressed: boolean }
export interface OutcomeSubmitResult { submitted: number; status: number }

export async function submitOutcomes(submitUrl: string, maxBatch: number): Promise<OutcomeSubmitResult> {
  const logPath = path.join(getConfigDir(), 'outcomes.jsonl');
  const lines = readOutcomeLogLines(logPath);
  const batch = lines.slice(-maxBatch).map((l) => JSON.parse(l) as OutcomeEnvelope);
  if (batch.length === 0) return { submitted: 0, status: 204 };
  const res = await fetch(submitUrl, {
    method: 'POST',
    // A 301/302 rewrites this POST into a bodiless GET, and `res.ok` then
    // reports the redirect target's 2xx as a delivery. Refuse to follow:
    // redirecting user telemetry is never the configured destination.
    redirect: 'error',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ v: 1, envelopes: batch }),
  });
  if (res.ok) {
    // The live interceptor can append while the POST is in flight. Keep every
    // line the snapshot did not contain, or the truncating write erases it
    // before it is ever submitted.
    const appended = readOutcomeLogLines(logPath).slice(lines.length);
    const remaining = lines.slice(0, Math.max(0, lines.length - batch.length)).concat(appended);
    fs.writeFileSync(logPath, remaining.join('\n') + (remaining.length ? '\n' : ''));
    try { fs.unlinkSync(logPath + '.1'); } catch { /* no rotated segment */ }
  }
  return { submitted: batch.length, status: res.status };
}
