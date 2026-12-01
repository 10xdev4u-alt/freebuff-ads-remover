import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const GITHUB_REPO = '10xdev4u-alt/freebuff-ads-remover';
const GITHUB_API_BASE = `https://api.github.com/repos/${GITHUB_REPO}`;

export interface UpdateInfo {
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  releaseUrl: string;
  checkedAt: string;
}

export async function checkForUpdates(currentVersion: string): Promise<UpdateInfo | null> {
  try {
    const response = await fetch(`${GITHUB_API_BASE}/releases/latest`, {
      headers: { Accept: 'application/vnd.github.v3+json' },
    });

    if (!response.ok) {
      return null;
    }

    const data = (await response.json()) as { tag_name: string; html_url: string };
    const latestVersion = data.tag_name.replace(/^v/, '');

    return {
      currentVersion,
      latestVersion,
      updateAvailable: isNewer(latestVersion, currentVersion),
      releaseUrl: data.html_url,
      checkedAt: new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function getCurrentVersion(): string {
  try {
    const pkgPath = join(process.cwd(), 'package.json');
    if (!existsSync(pkgPath)) {
      return '0.0.0';
    }
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

interface ParsedVersion { core: number[]; prerelease: string[] }

function parseVersion(version: string): ParsedVersion {
  const withoutBuild = version.split('+')[0] ?? '';
  const [corePart = '', ...pre] = withoutBuild.split('-');
  return {
    core: corePart.split('.').map(Number),
    prerelease: pre.length === 0 ? [] : pre.join('-').split('.'),
  };
}

function compareCore(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const l = a[i] ?? 0;
    const c = b[i] ?? 0;
    if (l > c) return 1;
    if (l < c) return -1;
  }
  return 0;
}

// Semver precedence: a release outranks its prereleases, numeric identifiers
// compare numerically and rank below alphanumeric ones, and a shorter
// prerelease ranks below a longer one that extends it.
function comparePrerelease(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) {
    if (a.length === b.length) return 0;
    return a.length === 0 ? 1 : -1;
  }
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const l = a[i];
    const c = b[i];
    if (l === undefined) return -1;
    if (c === undefined) return 1;
    const ln = Number(l);
    const cn = Number(c);
    const lNumeric = !Number.isNaN(ln);
    const cNumeric = !Number.isNaN(cn);
    if (lNumeric && cNumeric) {
      if (ln !== cn) return ln > cn ? 1 : -1;
    } else if (lNumeric !== cNumeric) {
      return lNumeric ? -1 : 1;
    } else if (l !== c) {
      return l > c ? 1 : -1;
    }
  }
  return 0;
}

function isNewer(latest: string, current: string): boolean {
  const l = parseVersion(latest);
  const c = parseVersion(current);
  const core = compareCore(l.core, c.core);
  if (core !== 0) return core > 0;
  return comparePrerelease(l.prerelease, c.prerelease) > 0;
}
