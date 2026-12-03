import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// A release exists to support one Freebuff payload, but the release page never
// said which. The body must name the payload the live receipt was captured
// against, resolved from the same source the artifact verification uses.
const workflow = readFileSync(join(process.cwd(), '.github', 'workflows', 'release.yml'), 'utf8');
const releaseJob = workflow.slice(workflow.indexOf('  release:'));

describe('release notes payload version', () => {
  it('resolves the payload version before publishing', () => {
    const resolved = releaseJob.indexOf('Resolve payload version');
    const published = releaseJob.indexOf('Create GitHub Release');
    expect(resolved).toBeGreaterThan(-1);
    expect(resolved).toBeLessThan(published);
    expect(releaseJob).toMatch(/id: payload/);
  });

  it('names the payload in the release body', () => {
    expect(releaseJob).toMatch(/Supports Freebuff `\$\{\{ steps\.payload\.outputs\.version \}\}`/);
  });
});
