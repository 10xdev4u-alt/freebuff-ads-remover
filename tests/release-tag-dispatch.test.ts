import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// release-tag.yml pushes the version tag with the repository GITHUB_TOKEN.
// GitHub suppresses workflow runs caused by that token, so release.yml never
// fires from the tag push and the tag exists with no GitHub release. The tag
// workflow must dispatch release.yml explicitly after a real push.
const tagWorkflow = readFileSync(
  join(process.cwd(), '.github', 'workflows', 'release-tag.yml'),
  'utf8',
);

describe('release tag dispatch', () => {
  it('can start another workflow with the repository token', () => {
    expect(tagWorkflow).toMatch(/permissions:\s*\n(?:.*\n)*?\s+actions:\s*write/);
  });

  it('dispatches release.yml when the tag needs a release', () => {
    expect(tagWorkflow).toMatch(/gh workflow run release\.yml/);
    expect(tagWorkflow).toMatch(/needs_release == 'true'/);
  });

  it('passes the tag it just created to the release run', () => {
    expect(tagWorkflow).toMatch(/tag="v\$\{\{ steps\.tag\.outputs\.version \}\}"/);
  });

  it('runs the release at the tagged commit, not whatever main points at', () => {
    expect(tagWorkflow).toMatch(/--ref "v\$\{\{ steps\.tag\.outputs\.version \}\}"/);
    expect(tagWorkflow).not.toMatch(/gh workflow run release\.yml --ref main/);
  });

  it('retries when the tag exists but the release does not', () => {
    expect(tagWorkflow).toMatch(/gh release view "v\$VERSION"/);
    expect(tagWorkflow).toMatch(/needs_release=true/);
  });
});
