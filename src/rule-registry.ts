import crypto from 'node:crypto';
import { AD_ENDPOINTS, AD_CSS_SELECTORS } from './types.js';
import fs from 'node:fs';
import path from 'node:path';
import { loadGeneratedRules } from './generated-rules.js';

export interface RuleSet {
  version: number;
  endpoints: string[];
  hosts: string[];
  selectors: Record<string, string[]>;
  source: string;
  hash: string;
}

export interface RuleDelta {
  addEndpoints: string[];
  addHosts?: string[];
  addSelectors: Record<string, string[]>;
  source: string;
}

export function hashRuleSet(rs: { endpoints: string[]; hosts?: string[]; selectors: Record<string, string[]> }): string {
  const canonical = JSON.stringify({ endpoints: [...rs.endpoints].sort(), hosts: [...(rs.hosts ?? [])].sort(), selectors: rs.selectors });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export function baseRuleSet(): RuleSet {
  const endpoints = [...AD_ENDPOINTS];
  const selectors = { ...AD_CSS_SELECTORS } as Record<string, string[]>;
  const hosts: string[] = [];
  return { version: 1, endpoints, hosts, selectors, source: 'static', hash: hashRuleSet({ endpoints, hosts, selectors }) };
}

export class RuleRegistry {
  private currentSet: RuleSet;
  private history: RuleSet[] = [];

  constructor(initial?: RuleSet) {
    // Old rules.json files predate host rules; normalize so a missing field is an
    // empty list rather than a crash on first read.
    this.currentSet = initial
      ? { ...initial, hosts: Array.isArray(initial.hosts) ? [...initial.hosts] : [] }
      : baseRuleSet();
  }

  current(): RuleSet {
    return this.currentSet;
  }

  apply(delta: RuleDelta): RuleSet {
    const endpoints = [...this.currentSet.endpoints];
    for (const e of delta.addEndpoints) if (!endpoints.includes(e)) endpoints.push(e);
    const hosts = Array.isArray(this.currentSet.hosts) ? [...this.currentSet.hosts] : [];
    for (const h of delta.addHosts ?? []) if (!hosts.includes(h)) hosts.push(h);
    // The shipped delta is a structural no-op: bumping version/source and
    // pushing history for it corrupts trust attestation and rollback bookkeeping.
    const changed = endpoints.length !== this.currentSet.endpoints.length
      || hosts.length !== this.currentSet.hosts.length
      || Object.entries(delta.addSelectors).some(([k, values]) =>
        values.some((v) => !(this.currentSet.selectors[k] ?? []).includes(v)));
    if (!changed) return this.currentSet;
    const selectors: Record<string, string[]> = { ...this.currentSet.selectors };
    for (const [k, v] of Object.entries(delta.addSelectors)) {
      selectors[k] = [...(selectors[k] ?? []), ...v.filter((x) => !(selectors[k] ?? []).includes(x))];
    }
    const next: RuleSet = {
      version: this.currentSet.version + 1,
      endpoints,
      hosts,
      selectors,
      source: delta.source,
      hash: '',
    };
    next.hash = hashRuleSet(next);
    this.history.push(this.currentSet);
    this.currentSet = next;
    return next;
  }

  rollback(): RuleSet | null {
    const prev = this.history.pop();
    if (!prev) return null;
    this.currentSet = prev;
    return prev;
  }

  save(dir: string, rotatePrev = true): void {
    fs.mkdirSync(dir, { recursive: true });
    const currentPath = path.join(dir, 'rules.json');
    const prevPath = path.join(dir, 'rules.prev.json');
    const tmpPath = `${currentPath}.tmp`;
    if (rotatePrev && fs.existsSync(currentPath)) {
      try {
        // Copy through a temp file: a failed copy must not unlink the good
        // backup it is replacing, and a successful one is atomic.
        const prevTmpPath = `${prevPath}.tmp`;
        fs.copyFileSync(currentPath, prevTmpPath);
        fs.renameSync(prevTmpPath, prevPath);
      } catch { /* ignore */ }
    }
    try {
      fs.writeFileSync(tmpPath, JSON.stringify(this.currentSet, null, 2));
      fs.renameSync(tmpPath, currentPath);
    } catch (err) {
      try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
      throw err;
    }
  }

  rollbackFromDisk(dir: string): RuleSet | null {
    const prevPath = path.join(dir, 'rules.prev.json');
    if (!fs.existsSync(prevPath)) return null;
    try {
      const rs = JSON.parse(fs.readFileSync(prevPath, 'utf8')) as RuleSet;
      const normalized: RuleSet = { ...rs, hosts: Array.isArray(rs.hosts) ? [...rs.hosts] : [] };
      // Persist through a temp file and commit memory only after the rename:
      // a failed write (ENOSPC/quota) must leave the live set, the good
      // rules.json, and the caller's view untouched instead of switching
      // memory to a set that never reached disk. Do not call save() here — it
      // would overwrite rules.prev.json.
      const currentPath = path.join(dir, 'rules.json');
      const tmpPath = `${currentPath}.tmp`;
      try {
        fs.writeFileSync(tmpPath, JSON.stringify(normalized, null, 2));
        fs.renameSync(tmpPath, currentPath);
      } catch (err) {
        try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
        throw err;
      }
      this.currentSet = normalized;
      return normalized;
    } catch { return null; }
  }

  static load(dir: string): RuleRegistry | null {
    const p = path.join(dir, 'rules.json');
    if (!fs.existsSync(p)) return null;
    try {
      const rs = JSON.parse(fs.readFileSync(p, 'utf8')) as RuleSet;
      return new RuleRegistry(rs);
    } catch { return null; }
  }
}

/**
 * A promotion snapshots the whole effective registry into rules.json. That
 * snapshot freezes the selectors of the release that wrote it, so a later
 * release that tightens or adds a selector can never reach it: this function
 * starts from the file, not from baseRuleSet(). Rebase the surfaces the shipped
 * list knows on the current shipped selectors; extra surface keys and the saved
 * endpoint/host rules survive, and the deltas below are re-applied on top (a
 * feed that dropped a selector keeps it dropped).
 */
function rebaseShippedSelectors(rs: RuleSet): RuleSet {
  const selectors: Record<string, string[]> = { ...rs.selectors };
  for (const [surface, shipped] of Object.entries(AD_CSS_SELECTORS)) {
    selectors[surface] = [...shipped];
  }
  return { ...rs, selectors, hash: hashRuleSet({ endpoints: rs.endpoints, hosts: rs.hosts, selectors }) };
}

/**
 * The rule set production actually uses: saved rules plus shipped, user and
 * feed deltas. Both bootstrap and the replay gate must see the same set.
 */
export function loadEffectiveRegistry(configDir: string, shippedPath?: string): RuleRegistry {
  const saved = RuleRegistry.load(configDir);
  const registry = saved ? new RuleRegistry(rebaseShippedSelectors(saved.current())) : new RuleRegistry();
  const shipped = shippedPath ?? path.join(__dirname, '..', 'config', 'generated-rules.json');
  for (const file of [
    shipped,
    path.join(configDir, 'generated-rules.json'),
    path.join(configDir, 'feed-rules.json'),
  ]) {
    try {
      const delta = loadGeneratedRules(file);
      if (delta) registry.apply(delta);
    } catch { /* fail open on an unreadable delta */ }
  }
  return registry;
}
