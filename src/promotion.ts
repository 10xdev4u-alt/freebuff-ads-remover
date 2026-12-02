import type { RuleRegistry, RuleDelta } from './rule-registry.js';
import type { AdInterceptor } from './interceptor.js';
import type { RuntimeVerifier, VerificationReport } from './runtime-verifier.js';
import { ShieldStateStore } from './shield-state.js';
import { matchableRoute, synthesizeDelta } from './rule-synthesis.js';
import { classifyRoute } from './candidates.js';
import { verifyDelta } from './delta-gate.js';

export interface PromotionCandidate { id: string; observations: number; delta: RuleDelta }

export type PromotionStatus = 'promoted' | 'quarantined' | 'rolled-back' | 'skipped';

// A verifier that has no target yet, threw, or timed out says nothing about
// the candidate. Quarantining on these would permanently lock out a good rule
// after a transient startup failure; keep it eligible for the next tick.
const TRANSIENT_LIVE_FAILURES = new Set(['no-attached-targets', 'verifier-error', 'timeout']);

export interface PromotionResult {
  id: string;
  status: PromotionStatus;
  reason?: string;
}

export class PromotionEngine {
  private state: ShieldStateStore;
  private promoteAfter: number;
  private maxPromotedRules: number;
  private enabled: boolean;
  private registry: RuleRegistry;
  private rollbackOnFailure: boolean;
  private corpusDir: string;
  private configDir: string;
  private interceptor: AdInterceptor | null;
  private runtimeVerifier: RuntimeVerifier | null;
  private liveGate: ((verifier: RuntimeVerifier, route: string) => Promise<VerificationReport>) | null = null;
  private tickPromise: Promise<PromotionResult[]> | null = null;

  constructor(opts: {
    promoteAfter: number;
    enabled: boolean;
    registry: RuleRegistry;
    statePath: string;
    maxPromotedRules?: number;
    rollbackOnFailure?: boolean;
    corpusDir: string;
    configDir: string;
    interceptor?: AdInterceptor | null;
    runtimeVerifier?: RuntimeVerifier | null;
  }) {
    this.promoteAfter = opts.promoteAfter;
    this.enabled = opts.enabled;
    this.registry = opts.registry;
    this.maxPromotedRules = opts.maxPromotedRules ?? 25;
    this.rollbackOnFailure = opts.rollbackOnFailure ?? true;
    this.corpusDir = opts.corpusDir;
    this.configDir = opts.configDir;
    this.interceptor = opts.interceptor ?? null;
    this.runtimeVerifier = opts.runtimeVerifier ?? null;
    this.state = new ShieldStateStore(opts.statePath);
  }

  setInterceptor(interceptor: AdInterceptor | null): void { this.interceptor = interceptor; }
  setRuntimeVerifier(verifier: RuntimeVerifier | null): void { this.runtimeVerifier = verifier; }
  setLiveGate(fn: ((verifier: RuntimeVerifier, route: string) => Promise<VerificationReport>) | null): void { this.liveGate = fn; }

  updateConfig(patch: {
    enabled?: boolean;
    promoteAfter?: number;
    maxPromotedRules?: number;
    rollbackOnFailure?: boolean;
  }): void {
    if (typeof patch.enabled === 'boolean') this.enabled = patch.enabled;
    if (typeof patch.promoteAfter === 'number') this.promoteAfter = patch.promoteAfter;
    if (typeof patch.maxPromotedRules === 'number') this.maxPromotedRules = patch.maxPromotedRules;
    if (typeof patch.rollbackOnFailure === 'boolean') this.rollbackOnFailure = patch.rollbackOnFailure;
  }

  beginLaunch(): string { return this.state.beginLaunch(); }

  observe(id: string): void {
    this.state.observe(id, this.state.launchId);
  }

  eligible(): string[] {
    if (!this.enabled) return [];
    return this.state.eligible(this.promoteAfter);
  }

  canPromote(): boolean {
    return this.state.promotedCount() < this.maxPromotedRules;
  }

  async tick(): Promise<PromotionResult[]> {
    if (!this.enabled) return [];
    if (this.tickPromise) return this.tickPromise;
    this.tickPromise = (async () => {
      const live = new Set(this.registry.current().endpoints);
      this.state.reconcilePromotions((route) => live.has(matchableRoute(route)));
      const results: PromotionResult[] = [];
      for (const id of this.eligible()) {
      if (this.state.isPromoted(id)) continue; // already promoted: never re-apply or spend quota twice
      if (!this.canPromote()) break;
      const route = id.replace(/^route:/, '');
      const cls = classifyRoute(route);
      if (cls.confidence < 0.7) {
        this.state.quarantine(id, 'low-confidence');
        results.push({ id, status: 'quarantined', reason: 'low-confidence' });
        continue;
      }
      const delta = synthesizeDelta([{ route }], 'runtime-promoted');
      if (!delta) { results.push({ id, status: 'skipped', reason: 'no-delta' }); continue; }

      const gate = verifyDelta(delta, this.registry, this.corpusDir);
      if (!gate.pass) {
        this.state.quarantine(id, gate.reason ?? 'static-gate');
        if (gate.reason) results.push({ id, status: 'quarantined', reason: gate.reason });
        else results.push({ id, status: 'quarantined' });
        continue;
      }

      // apply() returns the identical object without pushing history for a
      // structural no-op (wave 183), so remember the set to know whether a
      // failed live gate actually has something to undo.
      const before = this.registry.current();
      // Persist the known-good pre-promotion set before touching memory. A quit
      // or crash while the live gate is in flight then leaves that safe set on
      // disk, never the unverified candidate; reconcile and quarantine can
      // never clean up a rule that reached disk without passing the gate.
      try { this.registry.save(this.configDir); } catch { /* fail open */ }
      this.registry.apply(delta);
      const applied = this.registry.current() !== before;
      this.interceptor?.syncPatterns();

      let livePass = true;
      let liveReason: string | undefined;
      if (this.runtimeVerifier) {
        try {
          const report: VerificationReport = this.liveGate
            ? await this.liveGate(this.runtimeVerifier, route)
            : await this.runtimeVerifier.run([route]);
          livePass = report.pass;
          liveReason = report.reason;
        } catch {
          livePass = false;
          liveReason = 'verifier-error';
        }
      }

      // A reload can disable autoHeal while the awaited live gate is in
      // flight. Promoting now would keep blocking (and persist the rule) after
      // the user opted out, so undo the provisional apply. This is an opt-out,
      // not evidence the rule is bad, so the candidate is not quarantined.
      if (!this.enabled) {
        if (applied) {
          // Opt-out, not a bad rule: undo the provisional apply in memory. Disk
          // still holds the pre-promotion set from before the gate.
          this.registry.rollback();
          this.interceptor?.syncPatterns();
        }
        results.push({ id, status: 'skipped', reason: 'disabled' });
        continue;
      }

      if (livePass) {
        try { this.registry.save(this.configDir); } catch { /* fail open */ }
        this.state.promote(id, this.registry.current().hash);
        results.push({ id, status: 'promoted' });
      } else {
        if (this.rollbackOnFailure && applied) {
          // Disk already holds the pre-promotion known-good set, so undoing in
          // memory is enough; no write is needed and rules.prev.json stays the
          // older good set for the next boot's heal.
          this.registry.rollback();
          this.interceptor?.syncPatterns();
        } else if (applied && !this.rollbackOnFailure) {
          // Deliberately keeping a rule that failed the live gate: nothing was
          // written before the gate, so persist the kept set now.
          try { this.registry.save(this.configDir, false); } catch { /* fail open */ }
        }
        if (!liveReason || !TRANSIENT_LIVE_FAILURES.has(liveReason)) {
          this.state.quarantine(id, liveReason ?? 'live-gate');
        }
        if (liveReason) results.push({ id, status: 'rolled-back', reason: liveReason });
        else results.push({ id, status: 'rolled-back' });
      }
    }
      return results;
    })().finally(() => { this.tickPromise = null; });
    return this.tickPromise;
  }

  promote(id: string, delta: RuleDelta): boolean {
    if (!this.enabled) return false;
    if (this.state.isQuarantined(id)) return false;
    if (!this.canPromote()) return false;
    this.registry.apply(delta);
    this.state.promote(id, delta.source);
    return true;
  }

  quarantine(id: string, reason: string): void {
    this.state.quarantine(id, reason);
  }

  isQuarantined(id: string): boolean { return this.state.isQuarantined(id); }

  rollback(): void {
    if (!this.rollbackOnFailure) return;
    this.registry.rollback();
  }

  stateStore(): ShieldStateStore { return this.state; }
}
