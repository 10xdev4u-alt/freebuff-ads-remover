import type { CssInjectionTarget } from './css-injector.js';
import type { ElectronAppLike, ElectronSessionLike } from './electron-bridge.js';
import type { Logger } from './logger.js';

interface WebContentsLike {
  session?: ElectronSessionLike | null;
  getType(): string;
  getURL(): string;
  isDestroyed(): boolean;
  insertCSS(css: string): Promise<string>;
  removeInsertedCSS(key: string): Promise<void>;
  on(event: string, listener: () => void): unknown;
}

interface WcState {
  generation: number;
  keys: Map<string, string>;
}

// The app's own UI is served two ways: locally by the orchestrator (shown at
// home), and as the hosted workspace on freebuff.com, which the desktop app
// opens for threads. Both are first-party Freebuff surfaces. Previewed
// third-party sites are neither, and must never receive these rules.
export const APP_URL_PATTERN = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?([/?#]|$)/;
export const HOSTED_URL_PATTERN = /^https:\/\/(?:[a-z0-9-]+\.)*freebuff\.com(:\d+)?([/?#]|$)/i;

export function isInjectionTarget(url: string, allowHosted = false): boolean {
  if (APP_URL_PATTERN.test(url)) return true;
  if (allowHosted && HOSTED_URL_PATTERN.test(url)) return true;
  return false;
}

/**
 * CssInjectionTarget backed by webContents.insertCSS — `session` has no
 * insertCSS API. Rules are re-injected on every main-frame load because
 * inserted CSS does not survive navigation.
 */
export class WebContentsCssTarget implements CssInjectionTarget {
  private readonly rules = new Map<string, string>();
  private readonly states = new WeakMap<WebContentsLike, WcState>();
  private readonly watched = new Set<WebContentsLike>();
  private readonly onCreated: (...args: unknown[]) => void;
  private nextId = 0;
  private disposed = false;

  constructor(
    private readonly app: ElectronAppLike,
    private readonly getAllWebContents: (() => unknown[]) | null,
    private readonly logger: Logger,
    private allowHosted = false,
    private readonly appSession: ElectronSessionLike | null = null,
  ) {
    this.onCreated = (_event: unknown, contents: unknown): void => {
      this.watch(contents);
    };
    this.app.on('web-contents-created', this.onCreated);
    this.adoptAll();
  }

  /** Rescope hosted-workspace eligibility for the next injection pass. */
  setAllowHosted(allowHosted: boolean): void {
    this.allowHosted = allowHosted;
  }

  insertCSS(css: string): Promise<string> {
    this.nextId += 1;
    const id = `far-css-${String(this.nextId)}`;
    this.rules.set(id, css);
    for (const contents of this.currentContents()) {
      this.injectInto(contents, id, css);
    }
    return Promise.resolve(id);
  }

  async removeCSS(id: string): Promise<void> {
    this.rules.delete(id);
    for (const contents of this.currentContents()) {
      const state = this.states.get(contents);
      const key = state?.keys.get(id);
      if (!state || !key) continue;
      state.keys.delete(id);
      try {
        await contents.removeInsertedCSS(key);
      } catch (err) {
        this.logger.debug('removeInsertedCSS failed', err);
      }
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

  private currentContents(): WebContentsLike[] {
    this.adoptAll();
    return [...this.watched].filter((contents) => !contents.isDestroyed());
  }

  private watch(raw: unknown): void {
    if (this.disposed) return;
    if (typeof raw !== 'object' || raw === null) return;
    const contents = raw as WebContentsLike;
    if (this.watched.has(contents)) return;
    this.watched.add(contents);
    this.states.set(contents, { generation: 0, keys: new Map() });

    contents.on('destroyed', () => {
      this.watched.delete(contents);
      this.states.delete(contents);
    });
    contents.on('did-finish-load', () => {
      if (this.disposed || contents.isDestroyed()) return;
      const state = this.states.get(contents);
      if (!state) return;
      state.generation += 1;
      // A sheet whose insert resolved before this load landed in the document
      // that just finished. Clearing the map alone would forget its key and
      // leave it live alongside the re-injected copy until the next reload.
      for (const key of state.keys.values()) {
        void contents.removeInsertedCSS(key).catch(() => {});
      }
      state.keys.clear();
      for (const [id, css] of this.rules) {
        this.injectInto(contents, id, css);
      }
    });
  }

  /**
   * Previewed sites (dev servers and the HTML preview server) are served on
   * localhost too, but they run in their own `freebuff-browser-*` partition.
   * Only the default session's localhost document is the app's own UI, so a
   * localhost document in another session must never receive these rules.
   */
  private isPreview(contents: WebContentsLike, url: string): boolean {
    return (
      this.appSession !== null &&
      APP_URL_PATTERN.test(url) &&
      contents.session !== undefined &&
      contents.session !== null &&
      contents.session !== this.appSession
    );
  }

  private injectInto(contents: WebContentsLike, id: string, css: string): void {
    if (this.disposed || contents.isDestroyed()) return;
    if (contents.getType() === 'devtools') return;
    const url = contents.getURL();
    if (!isInjectionTarget(url, this.allowHosted)) return;
    if (this.isPreview(contents, url)) return;
    const state = this.states.get(contents);
    if (!state) return;
    const generation = state.generation;
    void contents
      .insertCSS(css)
      .then((key) => {
        this.logger.debug('CSS injected', { url: contents.getURL(), id });
        const current = this.disposed ? undefined : this.states.get(contents);
        // A rule retired while inserting (no key yet, so removeCSS could not
        // withdraw it) and a duplicate arriving after a newer key owns the
        // same generation both leave an unowned sheet behind. Drop it.
        if (!current || current.generation !== generation || !this.rules.has(id) || current.keys.has(id)) {
          void contents.removeInsertedCSS(key).catch(() => {});
          return;
        }
        current.keys.set(id, key);
      })
      .catch((err: unknown) => {
        this.logger.debug('insertCSS failed', err);
      });
  }
}
