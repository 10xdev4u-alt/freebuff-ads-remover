import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The release bundle is packed flat: `tar -cf - .` from the staging directory
// yields entries such as `./package.json`, so extracting the tarball puts the
// files in the current directory, never in a `release/` child. The install
// snippet embedded in the GitHub release body must therefore create and enter
// a directory it actually made; `cd release` after extraction cannot work.
const workflow = readFileSync(join(process.cwd(), '.github', 'workflows', 'release.yml'), 'utf8');

function releaseBody(): string {
  const marker = 'body: |';
  const start = workflow.indexOf(marker);
  expect(start, 'release.yml has no body: block').toBeGreaterThan(-1);
  return workflow.slice(start + marker.length);
}

function installBlock(): string {
  const body = releaseBody();
  const open = body.indexOf('```');
  const close = body.indexOf('```', open + 3);
  expect(open, 'release body has no code block').toBeGreaterThan(-1);
  expect(close, 'release body code block is not closed').toBeGreaterThan(open);
  return body.slice(open + 3, close).trim();
}

describe('release install instructions', () => {
  it('do not cd into a directory the tarball never creates', () => {
    const install = installBlock();
    expect(install).not.toMatch(/^cd release\b/m);
    expect(install).not.toMatch(/\bcd release &&/);
  });

  it('extract into a directory they create and enter', () => {
    const install = installBlock();
    const dir = 'freebuff-ads-remover';
    expect(install).toContain(`mkdir ${dir}`);
    expect(install).toMatch(new RegExp(`tar -xzf .* -C ${dir}`));
    expect(install).toMatch(new RegExp(`cd ${dir} && npm ci`));
  });
});
