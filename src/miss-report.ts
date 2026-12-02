import fs from 'node:fs';
import path from 'node:path';
import { getConfigDir } from './config.js';
import { readMissLogLines, type MissEnvelope } from './miss-log.js';

export interface SubmitResult { submitted: number; status: number }

export async function submitMisses(submitUrl: string, maxBatch: number): Promise<SubmitResult> {
  const logPath = path.join(getConfigDir(), 'miss-log.jsonl');
  const lines = readMissLogLines(logPath);
  const batch = lines.slice(-maxBatch).map((l) => JSON.parse(l) as MissEnvelope);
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
    const appended = readMissLogLines(logPath).slice(lines.length);
    const remaining = lines.slice(0, Math.max(0, lines.length - batch.length)).concat(appended);
    fs.writeFileSync(logPath, remaining.join('\n') + (remaining.length ? '\n' : ''));
    try { fs.unlinkSync(logPath + '.1'); } catch { /* no rotated segment */ }
  }
  return { submitted: batch.length, status: res.status };
}
