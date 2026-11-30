import { describe, it, expect, vi } from 'vitest';
import { hasPendingRun } from '../scripts/auto-merge-bot.mjs';

describe('hasPendingRun', () => {
  it('ignores a queued run pinned to an older head sha', () => {
    const fetchJson = vi.fn((_args: string[]) => ({
      workflow_runs: [{ status: 'queued', head_sha: 'old-sha' }],
      total_count: 1,
    }));
    expect(hasPendingRun('ci.yml', 'ci/feed-publish', 'current-sha', fetchJson)).toBe(false);
    expect(String(fetchJson.mock.calls[0]?.[0])).toContain('per_page=100');
  });

  it('detects a queued run pinned to the current head sha', () => {
    const fetchJson = vi.fn((_args: string[]) => ({
      workflow_runs: [{ status: 'queued', head_sha: 'current-sha' }],
      total_count: 1,
    }));
    expect(hasPendingRun('ci.yml', 'ci/feed-publish', 'current-sha', fetchJson)).toBe(true);
  });
});
