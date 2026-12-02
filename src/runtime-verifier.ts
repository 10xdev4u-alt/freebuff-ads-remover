/**
 * Runtime verification of ad blocking.
 *
 * The extension's own counters (AdInterceptor.getStats()) are not proof: they
 * only say we *tried* to block. This module observes the renderer's own network
 * stack through `webContents.debugger` (the main-process CDP API that the
 * upstream `--remote-debugging-port` fuse cannot disable) and confirms that
 * ad routes actually fail with `net::ERR_BLOCKED_BY_CLIENT` while control
 * routes actually reach the orchestrator (a 4xx answer still proves the
 * request was not blocked; a 5xx means the app itself is erroring).
 *
 * Fail-open: if attach/evaluate throws, the report records `pass:false` with a
 * reason; the host app is never crashed.
 */

import type { Logger } from './logger.js';
import { isInjectionTarget } from './web-contents-css.js';

export interface ProbeResult {
  route: string;
  kind: 'ad' | 'control';
  outcome: 'blocked' | 'reached' | 'failed-other' | 'timeout';
  detail?: string;
}

export interface VerificationReport {
  pass: boolean;
  reason?: string;
  targets: number;
  probes: ProbeResult[];
  at: number;
}

export interface RuntimeVerifierConfig {
  timeoutMs: number;
  probeRoutes: string[];
  controlRoutes: string[];
  concurrency: number;
  orchestratorOrigin: string;
}

export interface DebuggerLike {
  attach(protocolVersion: string): void;
  detach(): void;
  sendCommand(method: string, params?: Record<string, unknown>): Promise<unknown>;
  on(event: string, listener: (...args: unknown[]) => void): void;
  off(event: string, listener: (...args: unknown[]) => void): void;
}

export interface WebContentsLike {
  getType?(): string;
  getURL?(): string;
  isDestroyed?(): boolean;
  debugger?: DebuggerLike;
}

export interface AppLike {
  on(event: string, listener: (...args: unknown[]) => void): void;
  removeListener(event: string, listener: (...args: unknown[]) => void): void;
}

const DEFAULT_CONFIG: RuntimeVerifierConfig = {
  timeoutMs: 30_000,
  probeRoutes: ['/api/ad/policy', '/api/ad/break', '/api/ad/billboard', '/api/ad/intent', '/api/telemetry/ad-density'],
  controlRoutes: ['/healthz', '/api/account/usage'],
  concurrency: 8,
  orchestratorOrigin: 'http://127.0.0.1:5174',
};

export class RuntimeVerifier {
  private logger: Logger;
  private config: RuntimeVerifierConfig;
  private attached: Set<WebContentsLike>;
  private origins: Map<WebContentsLike, string>;
  private lastReport: VerificationReport | null;
  private getAll: (() => WebContentsLike[]) | null = null;
  private appRef: AppLike | null = null;
  private wcCreatedHandler: ((...a: unknown[]) => void) | null = null;

  constructor(logger: Logger, config?: Partial<RuntimeVerifierConfig>) {
    this.logger = logger;
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.attached = new Set();
    this.origins = new Map();
    this.lastReport = null;
  }

  /** Attach to eligible webContents. Safe: never throws. */
  attachAll(contentsList: WebContentsLike[]): void {
    for (const wc of contentsList) {
      this.attachOne(wc);
    }
  }

  watch(app: AppLike | null | undefined, getAll: (() => WebContentsLike[]) | null): void {
    this.appRef = app ?? null;
    this.getAll = getAll;
    if (app && typeof app.on === 'function') {
      this.wcCreatedHandler = (_e: unknown, wc: unknown) => { this.attachOne(wc as WebContentsLike); };
      app.on('web-contents-created', this.wcCreatedHandler);
    }
    if (getAll) this.attachAll(getAll());
  }

  dispose(): void {
    if (this.appRef && this.wcCreatedHandler) {
      try { this.appRef.removeListener('web-contents-created', this.wcCreatedHandler); } catch { /* ignore */ }
    }
    this.wcCreatedHandler = null;
  }

  attachOne(wc: WebContentsLike): boolean {
    if (wc.isDestroyed?.()) return false;
    if (wc.getType?.() !== 'window') return false;
    const url = wc.getURL?.() ?? '';
    if (!isInjectionTarget(url)) return false;
    const dbg = wc.debugger;
    if (!dbg) return false;
    try {
      dbg.attach('1.3');
      // A target can close between attach() and these commands; a voided
      // rejection escapes as an unhandled rejection and kills the host.
      void dbg.sendCommand('Network.enable').catch(() => {});
      void dbg.sendCommand('Runtime.enable').catch(() => {});
      this.attached.add(wc);
      const u = wc.getURL?.() ?? '';
      let origin = this.config.orchestratorOrigin.replace(/\/$/, '');
      try { if (u.startsWith('http')) origin = new URL(u).origin; } catch { /* keep */ }
      this.origins.set(wc, origin);
      this.logger.debug('RuntimeVerifier attached', { url });
      return true;
    } catch (err) {
      this.logger.warn('RuntimeVerifier attach failed', err);
      return false;
    }
  }

  detachAll(): void {
    for (const wc of this.attached) {
      try {
        wc.debugger?.detach();
      } catch (err) {
        this.logger.debug('RuntimeVerifier detach failed', err);
      }
    }
    this.attached.clear();
    this.origins.clear();
  }

  getAttachedCount(): number {
    return this.attached.size;
  }

  getLastReport(): VerificationReport | null {
    return this.lastReport;
  }

  /**
   * Run a full verification pass against the (already-attached) webContents.
   * Returns a report; never throws.
   */
  async run(extraProbeRoutes: string[] = []): Promise<VerificationReport> {
    if (this.getAll) { try { this.attachAll(this.getAll()); } catch { /* ignore */ } }
    // Windows can close after attach. Drop destroyed targets before probing so
    // dead CDP sessions cannot time out and fail every later verification.
    for (const wc of this.attached) {
      if (wc.isDestroyed?.()) {
        try { wc.debugger?.detach(); } catch { /* ignore */ }
        this.attached.delete(wc);
        this.origins.delete(wc);
      }
    }
    const adRoutes = [...new Set([...this.config.probeRoutes, ...extraProbeRoutes])];
    const allRoutes = [
      ...adRoutes.map((r) => ({ route: r, kind: 'ad' as const })),
      ...this.config.controlRoutes.map((r) => ({ route: r, kind: 'control' as const })),
    ];

    if (this.attached.size === 0) {
      const report: VerificationReport = {
        pass: false,
        reason: 'no-attached-targets',
        targets: 0,
        probes: [],
        at: Date.now(),
      };
      this.lastReport = report;
      return report;
    }

    const allProbes: ProbeResult[] = [];
    const targetResults: { url: string; pass: boolean }[] = [];
    for (const wc of this.attached) {
      const dbg = wc.debugger;
      if (!dbg) {
        targetResults.push({ url: wc.getURL?.() ?? '', pass: false });
        continue;
      }
      const origin = this.origins.get(wc) ?? this.config.orchestratorOrigin;
      const results = await this.runProbes(dbg, allRoutes, origin);
      allProbes.push(...results);
      const adP = results.filter((p) => p.kind === 'ad');
      const ctrlP = results.filter((p) => p.kind === 'control');
      const tPass = adP.length > 0 && ctrlP.length > 0 && adP.every((p) => p.outcome === 'blocked') && ctrlP.every((p) => p.outcome === 'reached');
      targetResults.push({ url: wc.getURL?.() ?? '', pass: tPass });
    }

    const adProbes = allProbes.filter((p) => p.kind === 'ad');
    const controlProbes = allProbes.filter((p) => p.kind === 'control');
    const adBlocked = adProbes.length > 0 && adProbes.every((p) => p.outcome === 'blocked');
    const controlReached = controlProbes.length > 0 && controlProbes.every((p) => p.outcome === 'reached');
    const pass = adBlocked && controlReached && targetResults.every((t) => t.pass);

    const report: VerificationReport = {
      pass,
      ...(pass ? {} : { reason: this.failureReason(adProbes, controlProbes) }),
      targets: this.attached.size,
      probes: allProbes,
      at: Date.now(),
    };
    this.lastReport = report;
    this.logger.info('Runtime verification complete', { pass, targets: report.targets, probes: allProbes.length });
    return report;
  }

  private failureReason(adProbes: ProbeResult[], controlProbes: ProbeResult[]): string {
    // A timeout is not evidence about the candidate. Reporting it as
    // 'ad-not-blocked'/'control-not-reached' quarantines the route forever
    // (promotion.ts) or rolls rules back at boot (bootstrap.ts), so a real
    // answer still wins and only an all-timeout run reports 'timeout'.
    const adHard = adProbes.filter((p) => p.outcome !== 'blocked' && p.outcome !== 'timeout');
    const ctrlHard = controlProbes.filter((p) => p.outcome !== 'reached' && p.outcome !== 'timeout');
    if (adHard.length > 0) return 'ad-not-blocked';
    if (ctrlHard.length > 0) return 'control-not-reached';
    if (adProbes.some((p) => p.outcome === 'timeout')) return 'timeout';
    if (controlProbes.some((p) => p.outcome === 'timeout')) return 'timeout';
    if (adProbes.length === 0) return 'no-ad-probes';
    if (controlProbes.length === 0) return 'no-control-probes';
    return 'unknown';
  }

  private async runProbes(
    dbg: DebuggerLike,
    routes: { route: string; kind: 'ad' | 'control' }[],
    origin: string,
  ): Promise<ProbeResult[]> {
    const results: ProbeResult[] = [];
    const concurrency = Math.max(1, this.config.concurrency);
    let i = 0;
    const worker = async (): Promise<void> => {
      while (i < routes.length) {
        const idx = i++;
        const entry = routes[idx];
        if (!entry) return;
        const { route, kind } = entry;
        results[idx] = await this.probeOne(dbg, route, kind, origin);
      }
    };
    const workers = Array.from({ length: Math.min(concurrency, routes.length) }, () => worker());
    await Promise.all(workers);
    return results;
  }

  private probeOne(dbg: DebuggerLike, route: string, kind: 'ad' | 'control', origin: string): Promise<ProbeResult> {
    return new Promise<ProbeResult>((resolve) => {
      const id = `__far_verify_${Math.random().toString(36).slice(2)}`;
      const o = origin.replace(/\/$/, '');
      const url = `${o}${route}${route.includes('?') ? '&' : '?'}${id}`;
      const requestIds = new Map<string, string>();
      const onEvent = (method: unknown, params: unknown): void => {
        const m = method as string;
        const p = params as Record<string, unknown>;
        if (m === 'Network.requestWillBeSent') {
          const req = p.request as { url?: string } | undefined;
          if (typeof req?.url === 'string' && req.url.includes(id)) {
            requestIds.set(p.requestId as string, req.url);
          }
        } else if (m === 'Network.loadingFailed') {
          const rid = p.requestId as string;
          if (requestIds.has(rid)) {
            const errorText = typeof p.errorText === 'string' ? p.errorText : '';
            if (errorText.includes('ERR_BLOCKED_BY_CLIENT')) {
              cleanup();
              resolve({ route, kind, outcome: 'blocked' });
            } else {
              cleanup();
              resolve({ route, kind, outcome: 'failed-other', detail: errorText });
            }
          }
        } else if (m === 'Network.responseReceived') {
          const rid = p.requestId as string;
          if (requestIds.has(rid)) {
            const status = (p.response as { status?: number } | undefined)?.status;
            // CDP reports every hop of a redirect chain on the same requestId;
            // wait for the final response instead of failing on the 3xx.
            if (typeof status === 'number' && status >= 300 && status < 400) return;
            cleanup();
            // A control proves the blocker did not swallow first-party traffic,
            // so any answer from the app's own server counts as reached. The
            // pinned controls are not 2xx on a packaged launch: `/healthz`
            // answers 401 (its launch-id cookie is scoped to /api) and
            // `/api/account/usage` is a hosted route the local orchestrator
            // answers 404. A 5xx is different — the server itself is erroring,
            // so the app is broken and promoted rules must roll back.
            if (typeof status === 'number' && status >= 200 && status < 500) {
              resolve({ route, kind, outcome: 'reached' });
            } else {
              resolve({ route, kind, outcome: 'failed-other', detail: `HTTP ${String(status ?? 'unknown')}` });
            }
          }
        }
      };

      // eslint-disable-next-line prefer-const
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cleanup = (): void => {
        if (timer) clearTimeout(timer);
        try {
          dbg.off('message', handler as (...args: unknown[]) => void);
        } catch {
          /* ignore */
        }
      };

      const handler = (_event: unknown, method: string, params: unknown): void => { onEvent(method, params); };

      dbg.on('message', handler as (...args: unknown[]) => void);

      // Trigger the fetch in the renderer.
      const evalExpr = `fetch(${JSON.stringify(url)}, { credentials: 'include', cache: 'no-store' }).catch(function(){})`;
      // A close mid-probe rejects the command; absorb it and let the timer
      // report the transient timeout instead of crashing the process.
      void dbg.sendCommand('Runtime.evaluate', { expression: evalExpr, awaitPromise: false }).catch(() => {});

      timer = setTimeout(() => {
        cleanup();
        resolve({ route, kind, outcome: 'timeout' });
      }, this.config.timeoutMs);
    });
  }

  updateConfig(patch: Partial<RuntimeVerifierConfig>): void {
    this.config = { ...this.config, ...patch };
  }
}
