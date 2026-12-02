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
  private readonly onCreated: (...args: unknown[]) => void;
  private nextId = 0;
  private disposed = false;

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
      this.execute(contents, code);
    }
    return id;
  }

  postScript(code: string): void {
    if (this.disposed) return;
    for (const contents of this.currentContents()) {
      this.execute(contents, code);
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
      this.execute(contents, code);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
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
        this.execute(contents, code);
      }
    });
  }

  private execute(contents: ScriptWebContentsLike, code: string): void {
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
        this.logger.debug('executeJavaScript failed', { url, type, err });
      });
  }
}
