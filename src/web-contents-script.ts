import type { ElectronAppLike, ElectronSessionLike } from './electron-bridge.js';
import type { Logger } from './logger.js';
import { APP_URL_PATTERN, isInjectionTarget } from './web-contents-css.js';

interface ScriptWebContentsLike {
  session?: ElectronSessionLike | null;
  getType(): string;
  getURL(): string;
  isDestroyed(): boolean;
  executeJavaScript(code: string): Promise<unknown>;
  on(event: string, listener: () => void): unknown;
}

/**
 * Fires scripts into app-origin webContents via executeJavaScript (which
 * bypasses page CSP). Stored rules re-run on every main-frame load because
 * page JS state does not survive navigation; posts are one-shot.
 */
export class WebContentsScriptTarget {
  private readonly rules = new Map<string, string>();
  private readonly watched = new Set<ScriptWebContentsLike>();
  private readonly retryTimers = new Set<ReturnType<typeof setTimeout>>();
  private readonly onCreated: (...args: unknown[]) => void;
  private nextId = 0;
  private disposed = false;

  /** Total attempts per execution: the first try plus two retries. */
  private static readonly MAX_ATTEMPTS = 3;
  /** Backoff base; attempt N waits N * this before retrying. */
  private static readonly RETRY_BASE_MS = 150;

  constructor(
    private readonly app: ElectronAppLike,
    private readonly getAllWebContents: (() => unknown[]) | null,
    private readonly logger: Logger,
    private readonly appSession: ElectronSessionLike | null = null,
  ) {
    this.onCreated = (_event: unknown, contents: unknown): void => {
      this.watch(contents);
    };
    this.app.on('web-contents-created', this.onCreated);
    this.adoptAll();
  }

  injectScript(code: string): string {
    this.nextId += 1;
    const id = `far-script-${String(this.nextId)}`;
    this.rules.set(id, code);
    for (const contents of this.currentContents()) {
      this.execute(contents, code, 1, true);
    }
    return id;
  }

  postScript(code: string): void {
    if (this.disposed) return;
    // One-shot posts are re-sent by the next dashboard tick, so a rejection
    // here is not worth a retry (or a warn line every second).
    for (const contents of this.currentContents()) {
      this.execute(contents, code, 1, false);
    }
  }

  /** Replace or delete a stored rule so later navigations cannot re-run it. */
  replaceScript(id: string, code: string | null): void {
    if (this.disposed) return;
    if (code === null) {
      this.rules.delete(id);
      return;
    }
    this.rules.set(id, code);
    for (const contents of this.currentContents()) {
      this.execute(contents, code, 1, true);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const timer of this.retryTimers) clearTimeout(timer);
    this.retryTimers.clear();
    try {
      this.app.removeListener('web-contents-created', this.onCreated);
    } catch (err) {
      this.logger.debug('removeListener failed', err);
    }
    this.watched.clear();
    this.rules.clear();
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  private adoptAll(): void {
    if (!this.getAllWebContents) return;
    for (const raw of this.getAllWebContents()) {
      this.watch(raw);
    }
  }

  private currentContents(): ScriptWebContentsLike[] {
    this.adoptAll();
    return [...this.watched].filter((contents) => !contents.isDestroyed());
  }

  private watch(raw: unknown): void {
    if (this.disposed) return;
    if (typeof raw !== 'object' || raw === null) return;
    const contents = raw as ScriptWebContentsLike;
    if (this.watched.has(contents)) return;
    this.watched.add(contents);

    contents.on('destroyed', () => {
      this.watched.delete(contents);
    });
    contents.on('did-finish-load', () => {
      if (this.disposed || contents.isDestroyed()) return;
      for (const code of this.rules.values()) {
        this.execute(contents, code, 1, true);
      }
    });
  }

  private execute(
    contents: ScriptWebContentsLike,
    code: string,
    attempt = 1,
    retryable = false,
  ): void {
    if (this.disposed) return;
    if (typeof contents.isDestroyed !== 'function' || contents.isDestroyed()) return;
    if (typeof contents.getURL !== 'function' || typeof contents.executeJavaScript !== 'function') return;
    const url = contents.getURL();
    const type = contents.getType();
    if (type === 'devtools') return;
    if (!isInjectionTarget(url, true)) return;
    // Previewed sites share the localhost origin but run in their own
    // `freebuff-browser-*` partition; only the default session is the app UI.
    if (
      this.appSession !== null &&
      APP_URL_PATTERN.test(url) &&
      contents.session !== undefined &&
      contents.session !== null &&
      contents.session !== this.appSession
    ) {
      return;
    }
    void contents
      .executeJavaScript(code)
      .then(() => {
        this.logger.debug('Script target executed', { url, type, bytes: code.length });
      })
      .catch((err: unknown) => {
        // A stored rule that rejects used to be one debug line and nothing
        // else: a transient "render frame was disposed" or a load race left
        // the shield missing until the next navigation. Retry a bounded
        // number of times, then say so at warn level so the gap is
        // diagnosable. One-shot posts opt out: the next tick re-sends them.
        if (this.disposed) return;
        if (!retryable) {
          this.logger.debug('Script target post failed', { url, type, err });
          return;
        }
        if (attempt >= WebContentsScriptTarget.MAX_ATTEMPTS) {
          this.logger.warn('Script target failed after retries', {
            url,
            type,
            attempts: attempt,
            err,
          });
          return;
        }
        this.logger.debug('Script target failed; retrying', { url, type, attempt, err });
        const timer = setTimeout(() => {
          this.retryTimers.delete(timer);
          this.execute(contents, code, attempt + 1, true);
        }, WebContentsScriptTarget.RETRY_BASE_MS * attempt);
        // Never keep the process alive just to retry a UI script.
        (timer as unknown as { unref?: () => void }).unref?.();
        this.retryTimers.add(timer);
      });
  }
}
