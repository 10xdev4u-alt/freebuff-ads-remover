# Roadmap — freebuff-ads-remover

Vision: a self-healing, auditable, multi-surface ad blocker for Freebuff Desktop that
survives near-daily upstream releases, never breaks the host app, and stays honest via
automated verification. Scaled for 100+ issues, 1000+ commits, 1000s of PRs.

Last updated: 2026-12-05 (Wave 304; Freebuff 0.0.209).

## Guiding principles

- **Never trust upstream.** Every release is hostile-by-default until audited.
- **Block by endpoint first, DOM second, CSS third.** Network blocking is authoritative;
  DOM/CSS are fallbacks for what slips through.
- **Fail open for the host, fail closed for ads.** The extension must never crash Freebuff;
  a missed ad is acceptable, a broken app is not.
- **Verify, don't assert.** `audit-endpoints.mjs` + `verify-remover.mjs` + tests are the
  source of truth, not code review.
- **Small, reviewable units.** Each PR changes one surface or one behavior.

## Status legend

- [ ] planned  [~] in progress  [x] done

---

## 0. Foundations (done)

- [x] AppImage extract → patch app.asar → repack flow
- [x] Idempotent loader injection into `electron/main.cjs`
- [x] Pristine archive kept as `app.asar.orig` (restorable)
- [x] Updater survival via `adopt_live_payload`
- [x] Config schema (Zod) + hot reload
- [x] Endpoint + tracking block lists
- [x] Per-surface toggles
- [x] CSS fallback injector
- [x] Electron session hook (default + partitions)
- [x] Dashboard (stats store + shield UI)
- [x] `audit-endpoints.mjs` regression guard
- [x] `verify-remover.mjs` CDP smoke test
- [x] CI (lint/typecheck/test)
- [x] Issue/PR templates, CODEOWNERS

## 1. Robustness & self-healing (high priority)

Verified 2026-11-19 against the real code. Done items are marked; rejected items moved to
the Deprecated section.

- [x] Launcher injection-integrity check: `scripts/launch-freebuff.sh:294-299` +
      `scripts/check-injection.mjs`.
- [x] Launcher audit-at-patch-time: `scripts/launch-freebuff.sh:301-306`.
- [x] Launcher `--repair` flag: `scripts/launch-freebuff.sh:193-202`.
- [x] Extension load confirmation: `activate()` writes `load-receipt.json`
      (status/pid/version/at) and `scripts/check-runtime-load.mjs` rejects a
      missing/stale/dead/corrupt or version-mismatched receipt; headless E2E fails
      when a boot never reached the success path (`scripts/e2e-headless.mjs:259-267`).
      → Wave 60
- [x] Graceful degradation: fail open to an unpatched launch
      (`scripts/launch-freebuff.sh:176-180,298`).
- [x] Atomic patch writes: `scripts/patch-freebuff-app.mjs:130,144` (temp + same-dir rename).
- [x] Detect Freebuff self-update mid-session: `adopt_live_payload`
      (`scripts/launch-freebuff.sh:136-188`) stages the live payload and verifies the
      copied version and `app.asar` before committing it. → Wave 56
- [x] Handle AppImage FUSE mount expiry: the launcher never execs from a FUSE mount; it
      extracts to disk (`scripts/launch-freebuff.sh:250-261,311`).
- [x] Drop hostile Electron/node env before launch: `sanitize_env` unsets 15 vars
      (`ELECTRON_RUN_AS_NODE`, `ELECTRON_NO_ASAR`, runtime/log overrides,
      `NODE_OPTIONS`/`NODE_PATH`/`LD_PRELOAD`) before any helper or `exec`
      (`scripts/launch-freebuff.sh:234-257,262`). → Wave 60
- [x] stdout/stderr EPIPE guard: `src/logger.ts:14-31,95-106` plus child fds redirected;
      the launcher's own `echo` is still exposed → Wave 56.
- [x] Crash-loop protection: `src/crash-guard.ts` consumes the sentinel exactly once
      and resets the counter on a clean exit (`:55,65,78`). → Wave 55
- [x] Validate `app.asar.orig` before restore: the legacy migration reads the backup's
      main entry first, so a truncated archive aborts instead of becoming the live
      payload (`scripts/patch-freebuff-app.mjs:87-95`). → Wave 56

## 2. Coverage — network layer

- [x] Block `https://freebuff.com/api/desktop/updates/` behind opt-in `blockUpdates` toggle
      (`src/config.ts:12`, `src/interceptor.ts:150-165`); off by default and never
      enabled by presets. → Wave 63
- [x] Intercept SSE (EventSource) ad streams — the wildcard
      `onBeforeRequest({urls:['*://*/*']})` cancels any HTTP GET in a hooked
      session, including EventSource-style streams; renderer monkey-patching is
      deliberately not used (`src/electron-hook.ts:270,282`). → Wave 72 truth pass
- [ ] Intercept WebSocket ad channels — no WebSockets are intercepted; the
      0.0.201 audit found no ad usage (`ROADMAP.md` Deprecated). Revisit only with
      real evidence.
- [x] Intercept `navigator.sendBeacon` ad calls — beacon POSTs are ordinary
      requests through the same wildcard listener, with the real method forwarded
      (`src/electron-hook.ts:244`). No preload patch needed. → Wave 72 truth pass
- [x] Block ad requests issued from service workers (session-level) — any
      `session-created` session gets the same wildcard listener
      (`src/electron-hook.ts:92-96`); real-app routing remains an E2E claim.
      → Wave 72 truth pass
- [x] Block ad requests from `webview` tags — guest sessions arrive via
      `web-contents-created` and are hooked/re-armed (`src/electron-hook.ts:95-100,228-231`).
      → Wave 72 truth pass
- [x] Cover `persist:freebuff-hosted-v1-*` partitions — regex discovery at
      startup (`src/partition-scanner.ts:4-12`, `src/electron-hook.ts:103-116`).
      → Wave 72 truth pass
- [x] Cover new partition naming schemes without code changes —
      `network.partitionPattern` is compiled at activation
      (`src/electron-hook.ts:108`). → Wave 72 truth pass
- [x] Handle ad requests with query-string variants (`?placement=...`) —
      query sorting and prefix matching (`src/url-match.ts:10-12,33`).
      → Wave 72 truth pass
- [x] Handle ad requests with trailing slashes / case differences —
      lowercasing and slash collapse (`src/url-match.ts:5,9,25-28,32-33`).
      → Wave 72 truth pass
- [x] Normalize duplicate slashes in paths — `src/url-match.ts:5,9` for absolute
      URLs and `:20-22` for the path-only branch used in production. Regression
      tests in `tests/url-match-canonicalization.test.ts`. → Wave 59, verified Wave 62
- [x] Block by host in addition to path (allowlist of ad hosts). → Wave 59
- [ ] Block by request body content (sponsored task payloads).
- [x] Block redirect chains that land on ad endpoints — `createChainTracker`
      (`src/redirect-chain.ts:8-31`) preserves an ad flag across re-record, and
      `tests/redirect-chain-canonicalization.test.ts` covers re-arm duplicates
      and duplicate-slash ad hops. → Wave 59, hardened Wave 62
- [x] Block prefetch/preload of ad assets — all resource types hit the same
      wildcard `onBeforeRequest` (`src/electron-hook.ts:270,282`). No
      `resourceType` filter is needed. → Wave 72 truth pass
- [x] Guard malformed URLs in matching: `decodeURIComponent` failures fall back to the
      raw path (`src/url-match.ts:22`). → Wave 59
- [x] Never skip `callback()` when `intercept()` throws: the shared handler logs and
      calls back (`src/electron-hook.ts:209-218`). → Wave 59
- [x] Audit absolute ad URLs: host-based literals are classified and reported under
      `routes.missing`/`hostCandidates` (`scripts/audit-endpoints.mjs:106-148`). → Wave 59

## 3. Coverage — DOM & CSS layer

- [x] MutationObserver-based node removal for `!important` overrides: nodes are
      physically removed and re-scans are raf-scheduled on childList/subtree
      changes (`src/dom-remover.ts:55,81-86`). → Wave 64 truth pass
- [x] Shadow DOM piercing for ad containers in shadow roots: recursive sweep,
      root observation and an `attachShadow` hook (`src/dom-remover.ts:59-67,93-97,118`).
      → Wave 64 truth pass
- [x] iframe ad removal (same-origin only; cross-origin via URL blocking):
      recursive `contentDocument` sweep, per-iframe MutationObserver and a
      capture-phase `load` handler for late/navigated frames
      (`src/dom-remover.ts:64-72,98-102,129-130`). → Wave 64
- [x] Re-inject CSS on SPA navigation without full reload: CSS is re-injected on
      `did-finish-load` (`src/web-contents-css.ts:123-132`), and `pushState`,
      `replaceState` and `popstate` re-scan the DOM (`src/dom-remover.ts:125-127`).
      → Wave 64 truth pass
- [x] Handle dynamically added ad surfaces after initial render: observer +
      history hooks (`src/dom-remover.ts:81-96,125-127`). → Wave 64 truth pass
- [x] Cover every registered CSS selector (`src/types.ts:333` `AD_CSS_SELECTORS`)
      and keep the audit green on every release.
- [x] Per-surface CSS/DOM scoping avoids over-hiding: injected CSS is combined
      only when every surface is enabled and the registry still matches the
      default selector set (`src/css-injector.ts:65-79`); DOM-removal selectors
      are derived from `config.surfaces` (`src/dom-remover.ts:175-190`) and
      re-armed on config change (`src/electron-hook.ts:updateConfig`).
      `tests/per-surface-scoping.test.ts`. → Wave 64
- [ ] Dark/light theme-aware hiding (avoid layout shift).
- [ ] Prevent ad placeholder skeleton flicker (reserve space collapse).
- [x] Derive DOM selectors from the registry: `src/dom-remover.ts` hardcoded 5 while
      `src/types.ts` registers 56; the remover now flattens `AD_CSS_SELECTORS`. → Wave 59

## 4. Coverage — script layer

- [x] Inject a robust `farBuffShield` with retry — `executeJavaScript`
      already bypasses page CSP, so the gap was transient rejections: stored
      rules now retry twice with backoff and warn when the budget is spent,
      while one-shot posts opt out because the next tick re-sends them.
      → Wave 296
- [x] Observe `ads:context` IPC and neutralize client context (privacy) —
      the existing `wrapIpcMain` guard is now wired from the Electron bridge
      through `bootstrap.activate()` and re-armed on preset changes; active
      only with opt-in Ghost Mode aggressive/paranoid
      (`src/bootstrap.ts:161,207-222,232-255`).
      `tests/ghost-ipc-bootstrap.test.ts`. → Wave 73
- [x] Block `ad-context` reads at IPC boundary — same guard redacts
      configured signature/field payloads for both `on` and `handle`
      (`src/ghost/ipc-guard.ts:9-59`). → Wave 73
- [ ] Neutralize placement-alias resolution so retired IDs stay retired.
- [ ] Hook `window.fetch` / `XMLHttpRequest` in renderer as belt-and-suspenders.
- [ ] Hook `EventSource` in renderer.
- [ ] Disable ad-related feature flags in `localStorage`/`IndexedDB`.
- [ ] Spoof ad-density telemetry to zero.

## 5. Placement aliases & sponsored commands

- [ ] Resolve retired↔canonical placement IDs in client-side logic — no map
      exists yet; `PLACEMENT_IDS` is a flat canonical list
      (`src/types.ts:122-129`).
- [ ] Block sponsored-command refusals bypass (new v0.0.201 module).
- [ ] Track placement-alias usage in dashboard.
- [ ] Auto-update alias map from upstream bundle on each release.

## 6. Dashboard & observability

- [ ] Per-surface, per-stage time-series charts.
- [x] Top blocked endpoints list — the page client derives a top-six list from
      `snapshot.byEndpoint` (`src/stats-store.ts:48,67`) using `endpointLabel`
      and inert `textContent` rendering (`src/dashboard-client.ts:renderEndpoints`).
      Session-only data; no `AD_ENDPOINTS` or page-API change.
      `tests/dashboard-endpoints.test.ts`. → Wave 68
- [x] Block-rate sparkline — `renderSpark` uses the 30-minute `perMinute`
      series (`src/dashboard-client.ts:760-785`). Marked done (was stale `[ ]`).
- [x] Export block log (JSON/CSV) from dashboard — shadow-DOM
      `exportJson`/`exportCsv` buttons download `exportLog.json`/`.csv` byte-for-byte
      through browser-only Blob + object URL; `BlockLog.toJson()/toCsv()` remain
      the single serializer and the page API stays four-key
      (`tests/dashboard-export.test.ts`). → Wave 65
- [ ] Desktop notification on new ad surface detected.
- [ ] Local-only telemetry (opt-in) for aggregate effectiveness stats.
- [ ] Health panel: injection status, audit status, last update.
- [x] Keyboard shortcuts for toggle/pause: panel-only `Alt+Shift+D` toggle via
      the existing `setOpen()`, ignoring repeats and editable targets and
      detaching on unmount (`src/dashboard-client.ts:wire/unmount`). No pause,
      no new page API key. `tests/dashboard-client-shortcut.test.ts`. → Wave 70
- [x] OS `prefers-color-scheme: light` follow for token-driven panel chrome
      (`src/dashboard-client.ts` CSS media block). Canvas/inline literal colors
      stay dark by design (`docs/SHIELD.md:170-179`); no page-API change.
      `tests/dashboard-client-light-theme.test.ts`. → Wave 77
- [ ] Dark/light theme sync with Freebuff (in-app theme signal, not the OS
      preference) — still open; no theme data reaches the page.

## 7. Configuration & UX

- [x] Per-profile config (multiple Freebuff profiles) — `getConfigDir(profileId)`
      and `FREEBUFF_PROFILE` (`src/config.ts:119-128`); only profile rename/recreate
      events are still unwatched.
- [~] Import/export config — export-only `farbuff config-export --out FILE
      [--profile ID]` is implemented, omitting the signed-feed keys; import is
      deliberately rejected because it would let untrusted JSON replace the
      feed trust root (`scripts/launch-freebuff.sh:357-366`). → Wave 71
- [x] Preset profiles: strict / balanced / minimal — `configSchema.preset` and
      `PRESETS` applied in `loadConfig` (`src/config.ts:10,130-177`). In-app UI
      is still missing.
- [ ] First-run wizard.
- [ ] In-app settings panel (not just JSON).
- [x] Hot-reload all settings without restart — the watcher honors the active
      profile and ignores rename/recreate events (`src/config.ts:192-207`).
- [x] Remote block-list feed (signed; enabled by default with a kill switch).
- [x] Scheduled updates of block lists — daily `0 6 * * *` self-heal/feed jobs
      (`upstream-proof.yml:4-5,96-150`, `feed-publish.yml:5-6,35-58`). → Wave 67 truth pass

## 8. Testing & quality

- [x] Property-based tests for `stageForEndpoint` and `intercept`: seeded
      generator with 250 deterministic inputs plus per-endpoint normalization
      transforms, asserting totality, stage↔intercept agreement and no false
      positives (`tests/url-intercept-properties.test.ts`). → Wave 66
- [x] Fuzz tests for URL matching (unicode, encoding, malformed percent, query
      order, duplicate slashes) in the same seeded file. → Wave 66
- [x] Snapshot tests for `HIDE_ALL_ADS_CSS` — the generated rule and the
      per-surface map are pinned, and six non-ad control classes prove the rule
      never widens onto real UI. → Wave 295
- [ ] Visual regression for dashboard (Playwright).
- [x] E2E against a real Freebuff instance in CI (headless): `scripts/e2e-headless.mjs`,
      `heal-proof.yml`, `release.yml`.
- [ ] Mutation testing (stryker) for interceptor.
- [x] Coverage ratchet: never drop below 85% — thresholds are pinned at 85 for
      lines/functions/branches/statements, and the suite holds 97.9/94.6/91.5/96.1.
      → Wave 59
- [ ] Contract tests for config schema migrations.
- [x] Golden-file tests for audit output — `tests/audit-golden.test.ts` pins the
      full `--json` summary for two fixtures, including the heal-consumed
      `freebuffVersion`, routes, DOM gaps and classifications. → Wave 79
- [x] Self-test the ledger gate with negative fixtures. → Wave 57

## 9. CI / automation / scale

- [x] Cron job: fetch latest Freebuff AppImage, run audit, open PR with deltas
      (`upstream-proof.yml:4-5,41-105`).
- [x] Release cut from a verified live receipt: `scripts/release-gate.mjs` dedupes on
      `(payloadVersion, artifactHash)`, `scripts/bump-version.mjs` writes every version
      surface atomically, `release-cut.yml` opens a reviewed bump PR, and
      `release-tag.yml` asserts the marker before pushing the tag. → Wave 61
- [x] Matrix testing across Node versions: the dev toolchain needs >=22.19 (Vitest resolves
      `undici` 8), so `ci.yml`'s `node-matrix` runs typecheck + tests on 22 and 24. The
      user-facing runtime floor stays >=20 and is exercised by `upstream-proof.yml`
      (build + audit + headless E2E). → Wave 60
- [x] Dependabot for all deps: npm only (`.github/dependabot.yml`); the `github-actions`
      ecosystem is now tracked too. → Wave 60
- [x] Signed releases (cosign) for the extension bundle: keyless signing of the tarball,
      with the signature and certificate attached to the GitHub release. → Wave 60
- [x] SBOM generation: `scripts/gen-sbom.mjs` emits an SPDX 2.3 document; `npm run sbom`.
      → Wave 60
- [x] Reproducible builds: the release tarball pins entry order, mtime and ownership and
      uses a timestamp-free gzip header (`release.yml`). → Wave 60
- [x] Release artifacts attached to GitHub releases (`release.yml:52-84`).

## 10. Anti-detection & privacy

- [ ] Rename extension entry file to avoid trivial detection.
- [ ] Randomize loader marker comment.
- [ ] Minify/obfuscate injected require block.
- [ ] Strip ad-context client data (window state, GPU vendor, editors).
- [ ] Block telemetry beacons entirely (opt-in aggressive mode).
- [ ] Prevent Freebuff from reporting extension presence.
- [ ] Detect and neutralize anti-adblock checks.

## 11. Documentation

- [x] Auto-generate API docs from types (`scripts/gen-api-docs.mjs`).
- [ ] Keep ARCHITECTURE.md in sync via CI check.
- [ ] Video walkthrough of install + verify.
- [x] Troubleshooting guide with common failures — `docs/INSTALLATION.md:68-99`,
      `docs/SHIELD.md:220-237`, linked from `README.md:208`. → Wave 67 truth pass
- [x] Security policy (SECURITY.md).
- [x] Contributing guide with PR checklist — `CONTRIBUTING.md` now spells out
      the required boxes, including `npm run audit:deltas`. → Wave 67

## 12. Community & scale

- [x] Issue template for new ad surfaces: `.github/ISSUE_TEMPLATE/ad-surface.md` asks
      for payload version, surface kind, location, evidence and expected
      classification. → Wave 60
- [x] PRs gated on audit truth: `ci.yml`'s required `audit-delta-gate` reproduces
      every baseline classification, and the PR template now carries an audit
      checkbox (`scripts/docs-check.mjs` fails when it disappears). → Wave 67
- [x] Release notes automation (`release.yml:81`, `proof-publish.yml`).

---

## 13. Wave backlog (locked 2026-11-19)

Sequenced from the five-audit research pass: coverage gaps, ROADMAP truth, patch/launcher
integrity, testing/ledger honesty, and loop automation. Each bullet is one atomic PR.

### Wave 54 — Hygiene & truth
- [x] Triage noise bot PRs (#189 timestamp-only receipt, #190 re-signed manifest closed).
- [x] Remove untracked drill receipts from the worktree (root fix lands in Wave 57).
- [x] ROADMAP truth pass (this PR).
- [x] Cut v1.27.0 for the #191 EPIPE / e2e-isolation / payload-version fixes.

### Wave 55 — Stop breaking the install (P0 runtime)
- [x] `fix(update): restore dist when the marker check fails` — `scripts/update.mjs:28-36`
      moves `dist` away, then throws before the restore; every updater run leaves no `dist/`.
- [x] `fix(crash-guard): clear the sentinel on clean exit` — no `before-quit`/`exit` hook
      exists, so the product self-disables after three ordinary quits.
- [x] `fix(crash-guard): count before the threshold check` — off-by-one at
      `src/crash-guard.ts:35-46`; a surviving sentinel is also double-counted.
- [x] `fix(launcher): serialize extract/patch with flock` — concurrent launchers
      `rm -rf` the shared extract and can exec a half-patched host.

### Wave 56 — Trust the payload you patch
- [x] `fix(launcher): stamp the extract only when complete` — extraction exit status is
      discarded at `scripts/launch-freebuff.sh:67`; a partial tree becomes permanent.
- [x] `fix(patch): verify the asar backup before restore` — bare rename at
      `scripts/patch-freebuff-app.mjs:87-90` promotes a truncated archive to live.
- [x] `fix(launcher): verify the adopted payload after copy` — `.adopted-version` is
      written from the source version and the copy is never checked.
- [x] `fix(launcher): redirect launcher output to the log` — the launcher's own `echo`
      can SIGPIPE before `exec` when stdout is a closed pipe.
- [x] `fix(feed): atomic feed writes` — plain `writeFileSync` in
      `scripts/feed-sync.mjs:66-68` can strand a truncated rules file forever.

### Wave 57 — Make the gates tell the truth
- [x] `fix(ledger): require passing live evidence` — `ledger-check.mjs` fails on a missing
      live receipt, a non-passing one, or one with no probes; `check-ledger.mjs` is a thin
      CLI over the importable gate.
- [x] `fix(feed): bind healHash to the published artifact` — `feed-build.mjs` refuses a
      manifest unless a receipt matches the artifact bytes and records a passing gate.
- [x] `fix(e2e): fail on empty promotion` — `e2e-headless.mjs --promote` exits 1 when no rule
      is promoted; `heal-proof.yml`/`release.yml` pass the flag only for a non-empty artifact.
- [x] `test(ledger): self-test the gate` — `tests/check-ledger.test.ts` covers the happy path
      and eleven negative fixtures.
- [x] `fix(proof): publish the newest verified receipt` — `scripts/pick-live-receipt.mjs`
      selects by `at`, requires `pass` and `provenance`, and fails without one.
- [x] `test(drill): assert a real heal delta and write to temp` — `loop-drill.mjs` fails on an
      empty delta and writes its receipt under the temp work dir.
- [x] `fix(verifier): stop over-claiming control health` — a control answers 401 (`/healthz`,
      launch-id cookie scoped to /api) or 404 (`/api/account/usage`, a hosted route) on a
      packaged launch, so requiring 2xx turned `heal-proof` red on `main`. Accept any
      non-5xx answer as reached; a 5xx still fails and rolls back promoted rules.
- [x] `fix(e2e): actually apply the signed feed` — `--feed` only set a config field nothing
      reads, so `heal-proof`'s "feed was applied" guard could never pass. `scripts/feed-apply.mjs`
      runs the launcher's `feed-sync.mjs` invocation, requires the delivery receipt, and the
      harness probes the routes the feed delivered.
- [x] `fix(ledger): bind live evidence to the shipped artifact` — a missing or unparseable
      receipt timestamp skipped the freshness check, and a live `artifactHash` was never
      compared to `config/generated-rules.json`, so a passing run for artifact A could
      green-light artifact B. Both now fail; the feed manifest's `generatedAt` gets the same
      finite-age check.

### Wave 58 — Make truth apply to shipped code
- [x] `ci: require real E2E on source PRs` — branch protection requires `heal-proof`, so its
      `paths` filter left any PR that did not touch a proof path blocked on a status that
      never reported. The filter is gone: every PR now runs the real E2E.
- [x] `fix(verify): require a real block reason` — any fetch rejection is labelled BLOCKED.
- [x] `ci: close the fail-open paths` — `release.yml` no longer swallows a missing
      corpus/receipts/docs/LICENSE/CHANGELOG, `inbound-triage.yml` no longer swallows a
      failed issue creation, and `upstream-proof.yml` fails when the audit emits no readable
      report instead of only recording the exit code.
- [x] `test(verifier): cover negative paths` — happy-path mocks only.
- [x] `fix(e2e): exercise the signed feed` — `--feed` is wired to an empty url/key.
- [x] `fix(ci): pin the E2E payload version` — a `||` fallback can test a different binary
      than the receipt claims.
- [x] `fix(corpus): preserve controls and stage writes` — `update-corpus.mjs:53` resets
      controls to the hardcoded pair.
- [x] `fix(heal): stop daily receipt churn` — `generatedAt` bumps every run, opening a
      no-op PR daily.
- [x] `ci: serialize the loop workflows` — four crons race on release day.
- [x] `ci: alert when the heal gate fails` — a rejected heal leaks ads silently.
- [x] `fix(loop): connect inbound candidates to heal` — `inbound-triage.yml` uploads
      `inbound/candidates.json` as an artifact, `upstream-proof.yml` downloads the latest
      successful run's artifact and passes it to `self-heal`, and `self-heal` now fails on a
      missing or unreadable `--candidates` file instead of silently healing without it.

### Wave 59 — Coverage & registry
- [x] `fix(match): guard malformed URLs` — `decodeURIComponent` threw on `/api/ad/%ZZ`;
      a malformed encoding now falls back to matching the raw path instead of
      escaping `matchRoute`.
- [x] `fix(hook): never skip callback on intercept throw` — `electron-hook.ts` let an
      `intercept` throw skip the Electron callback, hanging the request; both the
      first-arm and re-arm listeners now share a handler that always calls back.
- [x] `feat(audit): audit absolute ad URLs` — the scan only matched literals beginning
      with `/api/`, so a host-based call such as `https://ads.example.com/api/ad/break`
      was invisible; absolute URLs are now classified by pathname plus host and join
      `routes.missing` so the loop can heal them.
- [x] `feat(dom): derive selectors from the registry` — the remover flattened 5
      hardcoded selectors while `src/types.ts` registers 56; selectors are now
      derived from the registry.
- [x] `feat(block): block third-party ad hosts` — a configured `adHosts` entry is
      blocked regardless of path, so ad assets whose URLs are not ad-shaped are
      stopped too. First-party hosts are exempt, so the app's own remote auction
      cannot be swallowed; the audit reports non-first-party hosts serving
      ad-shaped routes under `routes.hostCandidates`, and self-heal promotes one
      into a host rule (`addHosts`) rather than a bogus origin endpoint. Empty by
      default: 0.0.204 serves every ad from first-party hosts.
- [x] `test(corpus): assert surface classifications` — every ad was labelled
      `sponsorBreak`; `classifyEndpoint` is now shared and the corpus carries the
      classified surface, with a test asserting each entry.
- [x] `test(proof): cover the zero-coverage proof modules` — `autopilot`, `dom-probe`,
      `install-id`, `miss-report`, `outcome-report` and `trust-report` now have tests.
- [x] `test: ratchet coverage toward 85%` — the vitest thresholds are raised to 85
      for all four metrics, backed by new branch-focused suites; the landing page,
      README and this roadmap now state the measured figures.
- [x] `fix(proof): verify the landing-page claims` — the ledger now checks the
      version pill and eyebrow against `package.json` and the live receipt, the
      hero test count, the `N/N ad routes blocked` figure against the corpus ad
      count, and both coverage figures against the vitest run; the live-proof page
      must embed a committed passing live-e2e receipt.
- [x] `test: de-flake the timing benchmarks` — wall-clock budgets now warm up and take
      the best of several batches, so one descheduled CI sample cannot fail them.

### Wave 60 — Release trust & contribution gates
- [x] `ci: SBOM in release` — `scripts/gen-sbom.mjs` writes an SPDX 2.3 document into the
      bundle and attaches it to the GitHub release.
- [x] `ci: cosign the release tarball` — keyless sign + verify steps in `release.yml`.
- [x] `ci: reproducible release tarball` — sorted entries, pinned mtime/owner, `gzip -n`.
- [x] `ci: dependabot for GitHub Actions` — `.github/dependabot.yml`.
- [x] `ci: Node 22/24 test matrix` — `node-matrix` job in `ci.yml`; Node 20 stays covered by `upstream-proof`.
- [x] `docs: ad-surface issue template` — `.github/ISSUE_TEMPLATE/ad-surface.md` asks for
      payload version, surface kind, location, evidence, and expected classification.
- [x] `ci: gate PRs on audit deltas` — `scripts/audit-delta-check.mjs` (+ `npm run audit:deltas`,
      `ci.yml`'s `audit-delta-gate` job) runs the shipped delta through `verifyDelta` and
      reproduces every baseline classification from `classifyRoute`, so a hand-edited
      `config/endpoint-baseline.json` or `config/generated-rules.json` fails CI.
- [x] `fix(launcher): sanitize Electron env vars` — `sanitize_env` in `scripts/launch-freebuff.sh`
      drops `ELECTRON_RUN_AS_NODE`/`ELECTRON_NO_ASAR`, runtime/log overrides, and
      `NODE_OPTIONS`/`NODE_PATH`/`LD_PRELOAD` before any helper or `exec`; the headless
      E2E launcher mirrors the same deny list, and `tests/launcher-env.test.ts` proves
      neither leaks.
- [x] `feat(bootstrap): confirm extension load on boot` — `activate()` writes
      `load-receipt.json` (status/pid/version/at) in the profile-aware config dir,
      `deactivate()` and a refused activation clear it, and `scripts/check-runtime-load.mjs`
      fails on a missing/stale/dead/corrupt receipt. The headless E2E asserts it and
      records `loadConfirmed`/`loaded`.
- [x] `fix(config): honor profile in the watcher` — `watchConfig` reloads `loadConfig(profileId)`
      (`src/config.ts:199`); `tests/config-profile-watch.test.ts`.
- [x] `build: harden the page-client sanitizer guard` — `scripts/page-client-guard.mjs`
      parses `dist/dashboard-client.js` with the TypeScript AST, removes only tsc's
      `Object.defineProperty(exports, "__esModule", ...)` marker (whole line when it
      stands alone), and rejects surviving `exports`/`module`/`require`/Node-global
      references, `globalThis.<forbidden>` access, dynamic `import()`, `import.meta`,
      and import/export declarations, while tolerating names the script binds itself.
      The smoke test drains microtasks with an `unhandledRejection` hook and an
      `importModuleDynamically` callback, so an async throw or dynamic import fails
      the build instead of escaping as an unhandled rejection;
      `finalize-dist.mjs` publishes `dist/package.json` only after validation and
      fails when tsc does not emit the client at all, and `npm run dist:test`
      enforces the built artifact in CI (`FAR_REQUIRE_DIST=1`).

### Wave 61 — Zero manual landing (policy-gated)
- [x] `ci: auto-merge the bot PR train` — policy decided, gate implemented and
      proven live: PR #238 (`ci/feed-publish`) landed via `--auto --merge` at
      2026-11-26T16:13:35Z (merge commit `5411bdc`) after a fresh approval and
      five green checks. Only same-repo
      `github-actions[bot]` PRs on `ci/feed-publish`, `ci/live-receipt`,
      `ci/proof-publish` or `ci/upstream-heal-*` carrying the `bot-train` label.
      `scripts/auto-merge-gate.mjs` requires the reviewer's latest substantive
      state to be an approval pinned to `commit_id` (else newer than the latest
      commit), so a later `CHANGES_REQUESTED` vetoes; it also requires the latest
      run of all five required checks to be SUCCESS on the current head SHA,
      clean or behind merge state, conventional subjects of at most 6 words
      authored by `10xdev4u-alt` (read from `commit.author.name`, as the REST
      API does), and no co-author trailer. `auto-merge-bot.yml` checks out
      `main` and enables `gh pr merge --auto --merge`; already-enabled PRs are
      re-evaluated and auto-merge is disabled again on a hold label or bad
      commit. Dependabot, human PRs and release-cut PRs are excluded. Bot PRs opened by `GITHUB_TOKEN` get
      `action_required` CI runs with zero jobs, so the runner dispatches
      `ci.yml` and `heal-proof.yml` (in `checks_only` mode, so no receipt PR is
      mutated) on the PR branch when checks are the only blocker. The four bot
      PR steps pin `author` to `10xdev4u-alt` to match the gate's identity
      rule. Existing bot PRs can be opted in with the `bot-train` label and a
      fresh approval; the gate revokes auto-merge on a hold label, stale
      approval or bad commit.
- [x] `ci: auto-cut a release from a verified live receipt` — policy decided:
      cut when the newest live-e2e receipt's `(payloadVersion, artifactHash)` differs
      from `release/last-cut.json`, MINOR on a payload change and PATCH otherwise; a
      newer timestamp alone never mints a version. `scripts/release-gate.mjs`
      re-verifies freshness (≤7d), pass, provenance, probes, and both hashes before
      computing a strictly increasing version, failing closed on stale, ambiguous,
      regressed or malformed input. `scripts/bump-version.mjs` validates every
      surface token before writing atomically to `package.json`, the README badge,
      the top CHANGELOG entry, all landing version/hash claims and the marker.
      `release-cut.yml` opens a reviewed `ci/release-vX.Y.Z` PR; `release-tag.yml`
      asserts the marker against the committed receipt and only then pushes the tag;
      the ledger checks marker ↔ package ↔ receipt freshness/probes/hashes/newest
      receipt. `release.yml`'s verify-artifact
      E2E now pins `FREEBUFF_PAYLOAD_VERSION`.

### Wave 62 — Network matching truth
- [x] `fix(match): collapse duplicate slashes on the path-only branch` —
      `matchRoute` lowercased and percent-decoded URLs but only `canonicalize`
      collapsed runs of `/`, so a production `/api//ad/break` bypassed blocking.
      `tests/url-match-canonicalization.test.ts` covers absolute and path-only
      URLs, query/case variants, pattern-side slashes and the already-passing
      guards. No endpoint or AD_ENDPOINTS change.
- [x] `fix(redirect): preserve ad flag across re-record` — a re-armed request
      event could overwrite an in-flight chain and clear a previously detected
      ad hop. `tests/redirect-chain-canonicalization.test.ts` covers re-record,
      duplicate-slash redirect hops and the clean-chain/completion guards.

### Wave 63 — Opt-in update blocking
- [x] `feat(config): opt-in blockUpdates` — `blockUpdates` is a Zod/default-false
      config field and an `ExtensionConfig` member; `DESKTOP_UPDATES_PATH` lives
      outside `AD_ENDPOINTS` and is evaluated as an origin-scoped path rule in
      `AdInterceptor`, including percent-encoded and query/subpath variants.
      `isAdUrl` reflects the toggle so redirect chains also cancel. Tests in
      `tests/block-updates.test.ts` cover defaults, disk load/save, runtime
      toggling, master switch, sibling-path safety and malformed URLs.

### Wave 64 — DOM resilience truth
- [x] `fix(dom): observe late and navigated same-origin iframes` — the generated
      remover now observes iframe documents during the recursive sweep and on a
      capture-phase document `load` handler, re-arms the guard version so an
      already-injected document picks up the change, and removes the listener on
      teardown. `tests/dom-remover-iframe.test.ts` asserts the emitted script.
- [x] `fix(dom): make teardown complete and sweeps hostile-DOM safe` — the
      generated script now uses named popstate/window-load handlers removed on
      teardown, cancels its pending animation frame, and guards recursive
      shadow-root enumeration. `tests/dom-remover-runtime.test.ts` executes the
      script under jsdom to prove no stale instance acts after teardown and a
      throwing shadowRoot query cannot abort removal.
- [x] Section 3 truth pass: MutationObserver removal, shadow piercing, SPA
      re-scan and dynamic-surface coverage were already implemented and are now
      marked done with file:line evidence. Theme-aware hiding and
      skeleton-flicker work remain open.
- [x] `feat(dom): scope hiding to enabled surfaces` — DOM-removal selectors are
      derived from `config.surfaces`, the injected script is re-armed through
      `WebContentsScriptTarget.replaceScript` plus a teardown post on config
      change, and CSS no longer uses the static all-surface fast path when a
      surface is disabled or the registry changed. `tests/per-surface-scoping.test.ts`.

### Wave 65 — Dashboard export truth
- [x] `feat(dashboard): export block log JSON/CSV from the in-app panel` —
      the page client renders `exportJson`/`exportCsv` buttons in its shadow DOM
      and downloads `farblock-*.json`/`.csv` byte-for-byte via browser-only
      `Blob` + object URL. `StatsSnapshot.exportLog` is produced in the main
      process from `BlockLog.toJson()/toCsv()` (capped at 200 recent entries),
      so CSV escaping is never reimplemented in the page. The API stays exactly
      `install`/`update`/`unmount`/`isOpen`, keeping the page-client guard and
      `FAR_REQUIRE_DIST=1` dist test green. `tests/dashboard-export.test.ts`.
- [x] Section 6/7 truth pass — marked the already-shipped sparkline, per-profile
      config and presets done with code evidence, corrected the hot-reload and
      feed-default wording, and removed the unsupported "placement alias map
      done" claim. No deprecated renderer hook was introduced.

### Wave 66 — Test quality
- [x] `test(url): seeded properties for matching, stages and interception` —
      a deterministic mulberry32 generator drives 250 mixed-case/unicode/
      percent-encoded/duplicate-slash inputs through `canonicalize`, `matchRoute`,
      `stageForEndpoint` and `AdInterceptor`, plus per-endpoint normalization
      transforms that pin stage↔intercept agreement. The added equivalence and
      invariance properties exposed two real bugs: an ad token inside a query
      value blocked a path-only control request (`src/url-match.ts:18-24`) and
      `stageForEndpoint` was not invariant under the normalization matching
      applies (`src/types.ts:36-46`); both are fixed. `tests/url-intercept-properties.test.ts`;
      no new dependency and no `AD_ENDPOINTS` change. Snapshot/mutation/visual-regression bullets stay
      open by design (redundant or would add heavy tooling).

### Wave 67 — Docs truth
- [x] `docs: gate human-facing claims against code` — `scripts/docs-check.mjs`
      exports a pure `checkDocs()` with injectable sources of truth and is wired
      into `docs:check` (already required by `release:check`). It fails on stale
      CONFIGURATION shield defaults, a stale ROADMAP Deprecated payload version,
      a missing PR-template audit checkbox and missing ARCHITECTURE surfaces.
      All five live drifts are corrected; `tests/docs-consistency.test.ts` self-tests
      each gate with negative fixtures.
- [x] Section 11 PR-template bullet is no longer `[~]`. The Deprecated section
      records its 0.0.201 verification as historical and names the current
      0.0.205 payload without claiming an unaudited re-verification. Scheduled
      block-list updates and the troubleshooting guide are marked done with
      code evidence; ARCHITECTURE CI-sync remains open (no full sync check).

### Wave 68 — Dashboard top endpoints
- [x] `feat(dashboard): rank top blocked endpoints` — the page client renders a
      top-six list from `snapshot.byEndpoint`, which already crosses the process
      boundary via `Dashboard.push()`. No main-process, IPC, page-API or
      `AD_ENDPOINTS` change; labels use the existing `endpointLabel()` and
      `textContent` so hostile endpoint strings stay inert. `tests/dashboard-endpoints.test.ts`
      covers empty state, zero filtering, descending order with stable ties,
      the cap, HTML-ish labels and re-binding across updates. Four phase agents
      independently confirmed this as the best value/risk ratio among the
      remaining open items.

### Wave 69 — Bot-train REST shape
- [x] `fix(ci): normalize REST PR shape before auto-merge gate` — the list
      endpoint returns `author: null` with `user.login`, so the runner's
      `isBotTrainPr` rejected every real bot PR; `mergeable_state` was also
      unresolved until the per-PR detail call. `scripts/auto-merge-shape.mjs`
      adapts that boundary without changing any gate predicate, and
      `tests/auto-merge-shape.test.ts` pins the live shape. A live runner probe
      now selects both `ci/feed-publish` and `ci/live-receipt` and reports only
      the genuine blockers (missing approval and required checks).
- [x] `ci: auto-merge the bot PR train` — live landing achieved: PR #238
      (`ci/feed-publish`) was approved on its final head, received all five
      required checks, and merged via `gh pr merge --auto --merge` at
      2026-11-26T16:13:35Z (commit `5411bdc`). Config import/export (trust-root
      risk), golden-file audit output, ARCHITECTURE full sync and desktop
      notifications were evaluated by the phase agents and deferred.

### Wave 70 — Dashboard shortcut
- [x] `feat(dashboard): toggle panel with Alt+Shift+D` — a document-level
      keydown handler in the page client calls the existing `setOpen()`; it
      ignores repeats, extra modifiers, non-matching keys and editable targets,
      and is detached on unmount and re-install. The four-key page API, dist
      guard and `AD_ENDPOINTS` are unchanged. `tests/dashboard-client-shortcut.test.ts`
      pins toggle behavior, ignored events, cleanup and guard safety.
- [x] `ci: auto-merge live proof` — PR #238 landed via the bot's
      `--auto --merge` after the branch was rewritten to a conventional
      `10xdev4u-alt` commit, re-approved on the final SHA, and all five checks
      went green. Wave 61's last policy-gated item is now closed.

### Wave 71 — Safe config export
- [x] `feat(cli): export effective config without feed keys` — `config-export
      --out FILE [--profile ID]` validates the profile, refuses to clobber the
      live config (direct or aliased path), serializes the resolved config with
      `feed.publicKey`/`feed.previousPublicKey` removed, and never imports or
      writes back. Unknown commands now return 2 while empty argv still shows
      help. `tests/cli-config-export.test.ts`; no `AD_ENDPOINTS`, page-API or
      launcher change.
- [x] Section 7 import/export bullet is `[~]`: export shipped, import rejected
      with code evidence (trust-root replacement). Health panel, theme sync,
      anti-detection rewrites, alias tracking and golden-file audit output were
      evaluated by five phase agents and deferred as non-atomic or redundant.

### Wave 72 — Network truth pass
- [x] `test(hook): prove transport-agnostic session blocking` — a new test file
      exercises the wildcard `onBeforeRequest` listener with EventSource-style
      GETs, beacon-style POSTs with the real method, `session-created` worker
      sessions, webview guest sessions with `did-finish-load` re-arm, and
      query/case/duplicate-slash variants on both the default session and a
      discovered partition. A config-aware fix makes `network.partitionPattern`
      come from the injected config instead of a fresh `loadConfig()`
      (`src/electron-hook.ts:108`). `tests/section2-network-truth.test.ts`.
- [x] Section 2 transport bullets are closed with code evidence; renderer
      monkey-patching and WebSocket interception remain intentionally out of
      scope (Deprecated section). Request-body blocking stays open.

### Wave 73 — Ghost IPC live
- [x] `feat(ghost): wire the IPC guard into Electron bootstrap` — the bridge
      now carries `ipcMain` when it has callable `on`/`handle`, `ElectronApi`
      accepts it, and `bootstrap.activate()` passes it to `GhostRuntime`.
      Deactivate uninstalls the guard and the config watcher re-arms it on
      preset changes. Behavior is opt-in: default Ghost Mode stays off and
      `standard` has no postMessage signatures.
      `tests/ghost-ipc-bootstrap.test.ts` covers scrubbing on `on`/`handle`,
      pass-through of unrelated payloads, disabled mode, uninstall and hot
      reload. No `AD_ENDPOINTS`, page-API or new bootstrap export.
- [ ] Phase E found a separate real gap for the next wave: `isAdUrl()` ignores
      `enabled`/`blockTracking`, so redirect chains can cancel requests that
      `intercept()` deliberately allows. OS-theme follow, request-body blocking
      and notifications remain deferred with code evidence.

### Wave 74 — Config gates across surfaces
- [x] `fix(interceptor): make isAdUrl honor config gates` — the predicate used
      by redirect-chain tracking and 3xx `Location` cancellation now mirrors
      `intercept()`: master `enabled` off → false, `blockTracking` off plus a
      tracking route → false. Hot-reload via `updateConfig()` takes effect
      immediately. `tests/is-ad-url-gate.test.ts` pins the gate matrix and the
      hook-level redirect cases; no `AD_ENDPOINTS` change.
- [x] Shadow `dryRun` gap (found in Wave 74, closed in Wave 76): `intercept()`
      returns `{blocked:false}` in dry-run, so `isAdUrl()` must agree to keep
      redirect chains and 3xx redirects from cancelling. `tests/is-ad-url-dry-run.test.ts`.

### Wave 76 — Dry-run gate parity
- [x] `fix(interceptor): make isAdUrl respect shadow dryRun` — the shared
      blocking predicate now mirrors `intercept()`'s dry-run short-circuit,
      so passive capture never cancels traffic it deliberately allows.
      `tests/is-ad-url-dry-run.test.ts` pins the gate matrix, live config
      toggle, redirect-chain and 3xx `Location` behavior, plus regression
      guards for normal capture. No `AD_ENDPOINTS`, page-API or launcher change.

### Wave 75 — Outbound config fidelity
- [x] `fix(config): keep outbound through loadConfig and export` — added the
      missing `outbound` Zod schema mirroring `ExtensionConfig`/`DEFAULT_CONFIG`,
      so `loadConfig()` no longer strips it and `config-export` includes it while
      still omitting the feed verification keys. `tests/config-outbound.test.ts`
      pins stored values, defaults, export content and invalid-value fallback.
      No `AD_ENDPOINTS`, page-API or launcher change.

### Wave 77 — OS light scheme
- [x] `feat(dashboard): follow OS prefers-color-scheme` — a CSS-only
      `@media (prefers-color-scheme: light)` block overrides the token-driven
      panel chrome (surfaces, lines, text, shadow); canvas and inline literal
      colors remain dark by design and are documented in `docs/SHIELD.md`.
      No `matchMedia`, markup, page-API or `AD_ENDPOINTS` change.
      `tests/dashboard-client-light-theme.test.ts` asserts the media block,
      token values, computed panel tokens, no `matchMedia` dependency, the
      four-key API and guard/smoke validity.

### Wave 78 — Coverage claim truth
- [x] `docs: gate the ROADMAP coverage claim against index pins` — `docs-check`
      now fails when section 8's quoted lines/branches disagree with the
      ledger-verified pins in `index.html`, and all four figures were corrected
      to the measured 97.5/94.0/91.3/95.7. `tests/docs-coverage-claim.test.ts`
      pins the invariant; no `AD_ENDPOINTS` or source change.

### Wave 79 — Audit JSON contract
- [x] `fix(audit): emit the payload version self-heal consumes` — the audit
      summary now includes `freebuffVersion` (payload `package.json`, `app.asar`
      or baseline fallback), closing the gap where `self-heal.mjs` read a field
      the audit never produced. `tests/audit-golden.test.ts` pins the full
      `--json` output for two fixtures plus the heal-consumed route/DOM fields.
      No `AD_ENDPOINTS`, page-API or launcher change.

### Wave 80 — Launcher config reads
- [x] `fix(cli): make launcher config reads work` — `config-get` now resolves
      dotted keys and accepts `--dir` as either the config file path the
      launcher passes or a directory; an explicit source is authoritative and
      never falls back to the ambient profile. The launcher now invokes
      `bin/farbuff.mjs`, the real CLI entry point, instead of `dist/cli.js`,
      which never self-executed. `tests/cli-config-get.test.ts` pins the
      launcher call shapes, legacy output and the entry point. No
      `AD_ENDPOINTS` or page-API change.

### Wave 81 — CLI entry point
- [x] `fix(cli): let the CLI entry point finish async work` — `bin/farbuff.mjs`
      now sets `process.exitCode` instead of calling `process.exit()` outright,
      so relay submissions can POST and trim their logs before Node tears down.
      It also resolves its path with `fileURLToPath`, so installs under a path
      containing spaces load `dist/cli.js` correctly. `tests/cli-entrypoint.test.ts`
      pins delivery, spaced paths and command exit codes. No `AD_ENDPOINTS`,
      page-API or launcher change.

### Wave 82 — Self-heal install paths
- [x] `fix(scripts): resolve self-heal paths as file URLs` — `scripts/self-heal.mjs`
      now derives its repo root with `fileURLToPath` and imports dist modules
      through `pathToFileURL`, so installs under paths containing spaces or a
      literal `%20` segment no longer fail with `ENOENT`/`ERR_MODULE_NOT_FOUND`.
      `tests/self-heal-path.test.ts` pins plain, spaced and encoded installs
      against a copied fixture tree. No `AD_ENDPOINTS`, page-API or launcher
      change.

### Wave 83 — AppImage self-execution guard
- [x] `fix(scripts): match CLI self-exec paths` —
      `scripts/fetch-latest-appimage.mjs` now uses an exported `isMain` helper
      built on `pathToFileURL(resolve(argv1))`, so the CLI actually runs when
      installed under a path with spaces or a literal `%20` segment; library
      imports still do not execute `main()`. `tests/fetch-latest-appimage-main-guard.test.ts`
      pins plain, spaced, encoded, other-runner and missing-argv paths plus
      import safety. The three workflows that invoke the CLI now pass
      `GITHUB_TOKEN`, since the repaired guard makes their previously-dead
      API calls live. No `AD_ENDPOINTS`, page-API or launcher change.

### Wave 84 — Tracking exception vs host rules
- [x] `fix(interceptor): host rules beat tracking` — with
      `blockTracking: false` (the `minimal` preset), tracking-shaped paths on
      configured or healed ad hosts are now blocked; the tracking exception
      still applies to unconfigured and first-party hosts. Both `intercept()`
      and `isAdUrl()` agree. `tests/tracking-host-rules.test.ts` pins configured,
      healed, unconfigured and first-party hosts. No `AD_ENDPOINTS` or page-API
      change.

### Wave 85 — Export reads the writer config dir
- [x] `fix(cli): export the active profile log` — `cmdExport` now builds
      its `block-log.jsonl` path with `getConfigDir()` (as the writer does),
      so profiles and the homedir fallback export the real entries instead of
      an empty list or a decoy. `tests/cli-export.test.ts` pins profile, HOME
      fallback and explicit-dir cases in JSON and CSV. No `AD_ENDPOINTS` or
      page-API change.

### Wave 86 — Release version claims
- [x] `fix(release): refresh every verified-against claim` —
      `scripts/bump-version.mjs` now updates the receipt panel's
      `✓ verified against Freebuff` line (both the `data-l` attribute and text)
      as well as the eyebrow and embedded metadata, so a payload bump can no
      longer ship a page claiming two versions. `tests/bump-version.test.ts`
      pins the changed-payload and unchanged-payload cases. No `AD_ENDPOINTS`,
      page-API or launcher change.

### Wave 87 — Ghost config toggles
- [x] `fix(ghost): re-arm IPC on config toggle` — `GhostRuntime` now stores
      the IPC binding even while disabled and re-wraps it whenever config
      enables Ghost Mode, so disable→re-enable and off-at-boot→enable both
      restore the guard instead of leaving it silently unwrapped until restart.
      `tests/ghost-extra.test.ts` pins both toggles. No `AD_ENDPOINTS` or
      page-API change.

### Wave 88 — Queued check ordering
- [x] `fix(auto-merge): block queued checks outright` — GitHub check-run
      objects have no top-level `created_at` and queued runs have no start or
      completion time, so timestamp ordering could not see them. The gate now
      fails closed whenever a required check has an untimed queued run, instead
      of accepting an older success. `tests/auto-merge-gate.test.ts` pins the
      queued case in the real API response shape. No `AD_ENDPOINTS` or page-API
      change.

### Wave 89 — Trust report corpus count
- [x] `fix(cli): trust report real corpus count` — `farbuff trust` no longer
      hardcodes `corpusEntries: 0`; it loads the verified corpus (default repo
      path or `--dir`) and hashes the real entry count, so the report hash is
      no longer bound to a nonexistent corpus. `tests/cli-trust.test.ts` pins
      the default and explicit-dir counts plus hash consistency. No
      `AD_ENDPOINTS` or page-API change.

### Wave 90 — Doctor install check
- [x] `fix(cli): doctor checks package-root dist` — `farbuff doctor` now
      resolves `dist/bootstrap.js` from the package root (like `cmdUpdate`)
      instead of the caller's cwd, so a healthy global install no longer
      reports a false negative when invoked outside the repo.
      `tests/cli-doctor.test.ts` pins cwd-invariant output. No `AD_ENDPOINTS` or
      page-API change.

### Wave 91 — Iframe observer dedupe
- [x] `fix(dom): dedupe iframe observers per root` — the generated DOM remover
      now tracks observed roots in a `WeakSet`, so repeated sweeps and iframe
      load events no longer stack a new `MutationObserver` on the same document
      (a mutation → observer → sweep feedback loop). `tests/dom-remover-observers.test.ts`
      pins one observation per root across three sweeps. No `AD_ENDPOINTS` or
      page-API change.

### Wave 92 — Self-heal child arguments
- [x] `fix(self-heal): pass child args without shell` — the audit and corpus
      refresh subprocesses now use `execFileSync` with argument arrays instead
      of shell-interpolated strings, so resource paths containing quotes are
      passed verbatim. Previously the corpus refresh silently scanned a
      truncated path and the heal gate could pass against a stale corpus.
      `tests/self-heal-path.test.ts` pins a quote-bearing install path and a
      real route in the refreshed corpus. No `AD_ENDPOINTS` or page-API change.

### Wave 93 — Self-heal temp cleanup
- [x] `fix(self-heal): clean temp rules on exit` — `.heal-tmp` is cleared at
      startup (so a killed run cannot seed stale rules) and removed via a
      registered `exit` handler, so control-route, host, gate and other failure
      exits no longer leave seeded `rules.json` behind for the next heal.
      `tests/self-heal-path.test.ts` pins cleanup after an aborted control-route
      heal. No `AD_ENDPOINTS` or page-API change.

### Wave 94 — Profile config creation
- [x] `fix(config): write defaults to requested profile` — `loadConfig(profileId)`
      now passes the profile through to `saveConfig`, so a missing profile
      creates `<base>/profiles/<id>/config.json` instead of silently overwriting
      the live base config with defaults. `tests/config-defaults.test.ts` pins
      both the profile file and the untouched base config. No `AD_ENDPOINTS` or
      page-API change.

### Wave 95 — Feed rollback replay
- [x] `fix(feed): keep rollback guard monotonic` — `feed-sync.mjs` no longer
      exempts `rollbackTo` manifests from the version high-water check, so a
      replayed old signed rollback cannot reset `feed-state.json` and unlock
      every previously rejected older manifest. Genuinely newer rollbacks still
      apply. `tests/feed.test.ts` pins both the replay rejection and a valid
      fresh rollback. No `AD_ENDPOINTS` or page-API change.

### Wave 96 — README version surfaces
- [x] `fix(release): update README version surfaces` — `bump-version.mjs` now
      refreshes the badge alt text (`Version: x.y.z`) and the docs-table
      `current:` version alongside the shields.io URL, so a cut no longer ships
      a README claiming two versions. `tests/bump-version.test.ts` pins all
      three surfaces. No `AD_ENDPOINTS` or page-API change.

### Wave 97 — Lockfile version coupling
- [x] `fix(release): couple lockfile version to bump` — `bump-version.mjs` now
      updates both `package-lock.json` version surfaces in the same atomic cut
      and validates them before writing. The shipped lockfile was two patches
      behind `package.json`; it is now 1.27.0. `tests/bump-version.test.ts` pins
      the lockfile surfaces and the written-file list. No `AD_ENDPOINTS` or
      page-API change.

### Wave 98 — Load receipt freshness
- [x] `fix(proof): harden load receipt freshness` — `check-runtime-load.mjs` now
      rejects future-dated receipts (5-minute clock skew, matching
      `release-gate.mjs`) and fails closed on a non-finite or negative
      `--max-age-ms`, closing two ways a stale receipt could certify a live
      load. `tests/boot-load-receipt.test.ts` pins both cases. No `AD_ENDPOINTS`
      or page-API change.

### Wave 99 — Rotated block-log reads
- [x] `fix(logs): read rotated block log segments` — `BlockLog.read()` now
      merges the rotated `<file>.1` segment with the active file before applying
      `since`/`limit`, so dashboard exports, the verify service and
      `farbuff export` no longer report zero blocks after the 1 MB rotation.
      `tests/log-stores.test.ts` pins the rotated and merged cases. The four-key
      page API and `AD_ENDPOINTS` are unchanged.

### Wave 100 — Docs gate fail-closed
- [x] `fix(docs): fail closed on missing payload` — `docs-check.mjs` now reports
      a finding when the payload version cannot be resolved, instead of letting
      `''.includes(...)` silently satisfy the ROADMAP header check. This makes
      the existing fail-closed comment true and matches the sibling defaults
      guards. `tests/docs-consistency.test.ts` pins the empty-version case. No
      `AD_ENDPOINTS` or page-API change.

### Wave 101 — AppImage cache cleanup
- [x] `fix(ci): keep cached AppImage through cleanup` — `upstream-proof.yml` no
      longer deletes `freebuff-*.AppImage` before `actions/cache` performs its
      post-job save, so a cache miss can finally populate the entry instead of
      re-downloading on every scheduled run. `tests/workflow-cache.test.ts`
      applies the workflow's cleanup commands to a temp workspace and asserts
      the cached file survives. No `AD_ENDPOINTS` or page-API change.

### Wave 102 — Promotion dedupe
- [x] `fix(promo): skip already-promoted routes on ticks` — `PromotionEngine`
      now skips ids already in `ShieldStateStore.promoted`, so repeated miss
      observations no longer re-apply the same rule and fill the
      `maxPromotedRules` quota with duplicate receipts. Genuinely new ad routes
      get promoted again. `tests/promotion.test.ts` pins the two-tick sequence.
      Coverage pins refreshed to 94.2 functions / 91.4 branches. No
      `AD_ENDPOINTS` or page-API change.

### Wave 103 — Query-safe route classification
- [x] `fix(candidates): ignore query tokens in classifyRoute` — `classifyRoute`
      now strips query/hash before scoring, so ordinary URLs like
      `/healthz?x=ad` and `?utm_campaign=promo` are no longer classified as
      high-confidence ad candidates. This aligns the classifier with
      `matchRoute`'s existing query stripping. `tests/candidates-extra.test.ts`
      pins five control routes with ad-shaped query values. Coverage pins
      refreshed to 91.3 branches. No `AD_ENDPOINTS` or page-API change.

### Wave 104 — Root marker neutralization
- [x] `fix(ghost): neutralize markers on root container` — the stem/attribute
      pass in `neutralizeMarkers` now includes the context element itself, so
      ad markers on the removed container are stripped instead of surviving on
      a node that `querySelectorAll` never visits. `tests/dom-marker-neutralizer.test.ts`
      pins the root case alongside the descendant cases. No `AD_ENDPOINTS` or
      page-API change.

### Wave 105 — Gate verifies effective rules
- [x] `fix(gate): verify the effective production rules` — the replay gate now
      builds its interceptor from the same effective rule set bootstrap applies
      (saved rules + shipped + user + feed deltas) via a shared
      `loadEffectiveRegistry` helper, instead of the static baseline alone.
      This removes both false failures and false passes when a healed rule
      exists. `tests/gate-registry.test.ts` pins saved endpoints and hosts plus
      the no/corrupt-registry fallback. No `AD_ENDPOINTS` or page-API change.

### Wave 106 — Dry-run fail-open
- [x] `fix(interceptor): gate dryRun on capture` — dry-run now counts only when
      shadow capture is enabled, so a config with `shadow.dryRun: true` but
      `shadow.enabled: false` no longer allows every ad while recording
      nothing. Both `intercept()` and `isAdUrl()` agree. `tests/is-ad-url-dry-run.test.ts`
      pins the disabled-capture case and a live toggle back to blocking.
      Coverage pins refreshed to 91.2 branches. No `AD_ENDPOINTS` or page-API
      change.

### Wave 107 — Dry-run proof pollution
- [x] `fix(interceptor): dry-run blocks stay observational` — `recordBlock()`
      now writes the shadow capture decision and returns before incrementing
      counters, writing `block-log.jsonl` or emitting `suppressed: true`
      outcomes. Dry-run no longer claims real blocks in exported proofs or
      upstream heal metrics. `tests/interceptor-extra.test.ts` pins all four
      side effects. No `AD_ENDPOINTS` or page-API change.

### Wave 108 — Durable Electron deactivation
- [x] `fix(electron): deactivate stays durable across reloads` — the
      `did-finish-load` listener now checks `hookActive` before re-arming, so a
      navigation after `deactivate()` cannot silently reinstall the webRequest
      hook while `isActive()` reports false. `tests/electron-hook-extra.test.ts`
      pins the post-deactivation page load. Coverage pins refreshed to 91.3
      branches. No `AD_ENDPOINTS` or page-API change.

### Wave 109 — Verify token permissions
- [x] `fix(verify): enforce 0600 on token rewrite` — `verify-service.ts` now
      chmods `verify.json` to 0600 after every token write, so a restart over a
      pre-existing world-readable file no longer publishes a fresh bearer
      token to local readers. `tests/verify-service-extra.test.ts` pins the
      mode on a pre-created 0644 file. No `AD_ENDPOINTS` or page-API change.

### Wave 110 — Injection proof check
- [x] `fix(inject): verify live loader block` — `check-injection.mjs` now
      parses `main.cjs` with acorn and accepts only a real `require("<entry>")`
      call node inside the marker block, so comments, strings, regex literals
      and template text cannot impersonate the loader. `acorn` is a runtime
      dependency (`package.json`, lockfile). `tests/check-injection.test.ts`
      pins all false-positive shapes. No `AD_ENDPOINTS` or page-API change.

### Wave 111 — Launcher SIGPIPE guard
- [x] `fix(launcher): redirect own output before echo` — the launcher now calls
      `redirect_own_output` at the start of `main()`, sending its own stdout
      and stderr to the writable launch log before any informational `echo`.
      The previous `say()`/`|| true` guard could not catch SIGPIPE from a
      builtin echo on a closed pipe, killing the launcher before `exec`.
      `tests/launcher-env.test.ts` pins survival with a readerless stdout pipe.
      No `AD_ENDPOINTS` or page-API change.

### Wave 112 — Live CSS re-scoping
- [x] `fix(css): re-scope CSS on config change` — `CssInjector.updateConfig()`
      now removes the current CSS keys and re-injects against the active target
      when the injector is running, so live toggles of `surfaces` or
      `cssFallback` take effect. The config watcher awaits via `void`.
      `tests/css-injector.test.ts` pins the surface-toggle refresh; benchmark
      callers were adapted to the async API. No `AD_ENDPOINTS` or page-API
      change.

### Wave 113 — Untimed merge checks
- [x] `fix(auto-merge): block all untimed non-terminal runs` — Wave 88's guard
      only covered `queued`; `in_progress`/`waiting` runs without timestamps
      were still ignored while an older success on the same head existed. The
      gate now fails closed for any non-completed run it cannot order.
      `tests/auto-merge-gate.test.ts` pins both statuses alongside the queued
      case. No `AD_ENDPOINTS` or page-API change.

### Wave 114 — Feed kill switch wiring
- [x] `fix(feed): honour configured kill switch` — `feed.killSwitch: true` was
      inert: neither the launcher nor `farbuff feed-sync` passed
      `FREEBUFF_FEED_KILL_SWITCH`, so a signed feed was still fetched and
      materialized. Both callers now read the config value and export it to
      `feed-sync.mjs`. `tests/cli.test.ts` pins the two-way behavior with a
      locally signed manifest; `tests/launcher-env.test.ts` pins the launcher
      wiring. No `AD_ENDPOINTS` or page-API change.

### Wave 115 — Landing hash fail-closed
- [x] `fix(ledger): fail closed on missing landing hash` — `ledger-check.mjs`
      now reports a finding when the embedded receipt hash is absent instead of
      silently skipping the claim; `bump-version.mjs` likewise aborts the cut
      when the token is missing instead of writing a hashless page.
      `tests/check-ledger.test.ts` and `tests/bump-version.test.ts` pin the
      missing-token and mismatch paths. No `AD_ENDPOINTS` or page-API change.

### Wave 116 — Rotated relay logs
- [x] `fix(relays): read rotated log segments` — `MissLog`/`OutcomeLog` and
      their submit paths now merge the `.1` rotation segment with the active
      file, so a long session no longer reports zero submissions and leaves
      envelopes undrained. After a successful post the rotation is removed.
      `tests/log-stores.test.ts` and `tests/outcome-report-extra.test.ts` pin
      merged reads and submissions. Coverage claim refreshed to 94.3/95.8.
      No `AD_ENDPOINTS` or page-API change.

### Wave 117 — Protected route parity
- [x] `fix(delta): match protected routes like runtime` — `verifyDelta` used
      exact string equality for core routes while the interceptor matches
      normalized substrings, so `/api/conf`, `/API/CONFIG` and `/api//config`
      passed the gate and then blocked the app's own `/api/config`. The guard
      now reuses `matchRoute`. `tests/delta-gate-extra.test.ts` and
      `tests/audit-delta-check.test.ts` pin the variants. Coverage claim
      refreshed to 91.2 branches. No `AD_ENDPOINTS` or page-API change.

### Wave 118 — Durable disk rollback
- [x] `fix(registry): persist recovered rules on rollback` — `rollbackFromDisk()`
      now writes the normalized recovered ruleset back to `rules.json`, so a
      boot-time safety rollback survives the next launch instead of restoring
      the bad rule. It deliberately avoids `save()` to keep `rules.prev.json`
      intact. `tests/rule-registry.test.ts` pins persistence across a fresh
      load. No `AD_ENDPOINTS` or page-API change.

### Wave 119 — Verifier target pruning
- [x] `fix(verify): prune destroyed webContents before probing` — `run()` now
      detaches and removes webContents destroyed after attach, so a closed
      window can no longer time out every probe and permanently fail the live
      gate (which would roll back rules and block promotions). A duplicate
      dead size check was removed. `tests/runtime-verifier-extra.test.ts` pins
      the prune. Coverage claim refreshed to 97.6/95.8. No `AD_ENDPOINTS` or
      page-API change.

### Wave 120 — Audit delta baseline cross-check
- [x] `fix(audit): reject deltas blocking baseline non-ads` — `checkAuditDeltas`
      now cross-checks the shipped delta against the baseline classifications:
      an endpoint the baseline says is not an ad can no longer be hand-edited
      into `generated-rules.json` and silently block a core app route like
      `/api/chat`. `tests/audit-delta-check.test.ts` pins the finding. No
      `AD_ENDPOINTS` or page-API change.

### Wave 121 — Landing wave-count truth
- [x] `fix(ledger): gate landing wave count` — the landing claim was frozen at
      38 while ROADMAP had 67, inside the block promising ledger-enforced
      facts. `checkLedger` now counts unique ROADMAP wave headings and fails on
      a missing or mismatched landing claim. `tests/check-ledger.test.ts` pins
      the drift. No `AD_ENDPOINTS` or page-API change.

### Wave 122 — Release-cut marker drift
- [x] `fix(release): reject marker package version drift` — `evaluateReleaseCut`
      now validates `package.json` before the idempotent `none` return and fails
      closed when the release marker version disagrees. The tag gate already
      rejects that state, so returning `none` deadlocked the release train (no
      cut PR and no tag). `tests/release-gate.test.ts` pins the case. No
      `AD_ENDPOINTS` or page-API change.

### Wave 123 — Feed freshness at apply time
- [x] `fix(feed): enforce manifest freshness on apply` — `feed-sync.mjs` now
      rejects signed manifests with a missing, invalid or >7-day-old
      `generatedAt`, mirroring the ledger gate instead of applying stale rules
      to a fresh config. Existing signed fixtures now carry fresh timestamps.
      `tests/feed.test.ts` pins stale and missing cases. No `AD_ENDPOINTS` or
      page-API change.

### Wave 124 — Live-proof artifact binding
- [x] `fix(ledger): bind live proof to shipped artifact` — the live-proof page
      could certify any committed passing receipt while the repo shipped
      different rules. The ledger now fails when the page's `artifactHash`
      differs from `config/generated-rules.json`, just as it already does for
      live receipts and the release marker. `tests/check-ledger.test.ts` pins
      the mismatch. No `AD_ENDPOINTS` or page-API change.

### Wave 125 — Preset override precedence
- [x] `fix(config): let user overrides beat presets` — `loadConfig` previously
      applied the preset after the stored config, silently discarding explicit
      values like `blockTracking: false` or `surfaces.billboard: false` on every
      load/watch. Precedence is now DEFAULT < preset < user, with surfaces
      deep-merged in the same order. `tests/config-extra.test.ts` pins strict
      and minimal overrides. `tests/activation.test.ts` now honours `TMPDIR`.
      No `AD_ENDPOINTS` or page-API change.

### Wave 126 — Live-proof HTML escaping
- [x] `fix(proof): escape HTML in published receipt JSON` — `pick-live-receipt.mjs`
      concatenated raw `JSON.stringify` output into `<pre>`, so a crafted
      receipt field containing `</pre><script>` injected executable markup into
      the GitHub Pages proof and broke the ledger's embedded-receipt parse.
      HTML-significant characters are now JSON `\u` escapes, preserving parsing.
      `tests/pick-live-receipt.test.ts` pins the inert output. No `AD_ENDPOINTS`
      or page-API change.

### Wave 127 — README verified-live truth
- [x] `fix(ledger): gate README verified-live versions` — the FAQ named
      0.0.169/170/186 while receipts prove 0.0.201/204/205, and no gate read
      the claim. `checkLedger` now fails when the current live payload version
      is absent from the README list; the claim was updated to the
      receipt-backed versions. `tests/check-ledger.test.ts` pins the drift. No
      `AD_ENDPOINTS` or page-API change.

### Wave 128 — Ad base-path normalization
- [x] `fix(candidates): normalize ad base-path exemption` — only `/api/ad/`
      was exempt from synthesis, so bare `/api/ad` (and case/slash variants)
      scored high enough to be promoted; its substring match then blocked
      `/api/admission/...`. The exemption now normalizes case, duplicate
      slashes and trailing slashes. `tests/candidates-extra.test.ts` pins five
      variants. No `AD_ENDPOINTS` or page-API change.

### Wave 129 — Sparkline quiet minutes
- [x] `fix(dashboard): render gap minutes in sparkline` — `renderSpark` plotted
      sparse `perMinute` buckets at even x positions, collapsing quiet minutes
      into a flat line. It now rebuilds a contiguous minute axis (capped at 30
      cells) with missing minutes at zero, matching the documented contract and
      the heat row. `tests/dashboard-client-extra.test.ts` pins the gap.
      Coverage claim refreshed to 95.9 statements. No `AD_ENDPOINTS` or
      page-API change.

### Wave 130 — Auto-merge opt-out
- [x] `fix(auto-merge): let opted-out PRs reach revocation` — removing the
      `bot-train` label skipped the PR before the runner's `ghDisableAuto`
      path, leaving auto-merge enabled. `isBotTrainPr` now also admits PRs with
      an existing `auto_merge`, mirroring the hold-label exception; the gate
      still blocks them. `tests/auto-merge-gate.test.ts` pins the case. No
      `AD_ENDPOINTS` or page-API change.

### Wave 131 — Audit base-path parity
- [x] `fix(audit): align legacy heuristic with normalized base path` — the
      audit ORed raw `isAdRoute` with the normalized classifier, so `/api//ad/`
      appeared in `missing`/`hostCandidates` while its own classification said
      "not an ad". A local wrapper applies Wave 128's normalized exemption to
      both call sites. `tests/audit-absolute-urls.test.ts` pins a fixture with
      base-path variants. No `AD_ENDPOINTS` or page-API change.

### Wave 132 — Nested shadow-root observers
- [x] `fix(dom): observe nested shadow roots` — `removeRoot()` cleaned nested
      shadow roots once but never observed them, so ads added later inside
      nested web components or iframe shadow roots survived indefinitely. The
      recursive sweep now calls `observeRoot` before `removeRoot`; the WeakSet
      dedupe from Wave 91 prevents double observation. `tests/dom-remover-observers.test.ts`
      pins the nested case. No `AD_ENDPOINTS` or page-API change.

### Wave 133 — Feed-sync cwd independence
- [x] `fix(cli): resolve feed-sync from package root` — `cmdFeedSync` spawned
      `<cwd>/scripts/feed-sync.mjs`, so `farbuff feed-sync` failed with
      `MODULE_NOT_FOUND` outside the package root and applied no rules. It now
      uses `__dirname`-based resolution like `cmdUpdate`/`cmdDoctor`.
      `tests/cli.test.ts` pins invocation from another cwd. No `AD_ENDPOINTS`
      or page-API change.

### Wave 134 — Launcher profile config path
- [x] `fix(launcher): resolve config dir with profile` — the launcher read feed,
      inbound and outbound settings from the base config and wrote feed rules
      there, while the extension loads `<base>/profiles/<id>` for a non-default
      `FREEBUFF_PROFILE`. A new `user_config_dir` helper mirrors `src/config.ts`;
      config-get and feed-sync now use the resolved dir. `tests/launcher-env.test.ts`
      pins profile/default/unset cases. No `AD_ENDPOINTS` or page-API change.

### Wave 135 — Self-heal existing artifact guard
- [x] `fix(self-heal): fail closed on corrupt existing artifact` — a corrupt
      `--existing` file was swallowed as "no prior rules", so self-heal wrote a
      cumulative artifact that silently dropped every previously promoted
      rule while reporting a green receipt. It now exits 1 with a clear error,
      mirroring the `--candidates` guard. `tests/self-heal-path.test.ts` pins
      the failure. No `AD_ENDPOINTS` or page-API change.

### Wave 136 — Dispatch version normalization
- [x] `fix(ci): normalize dispatched upstream-proof version` — manual dispatch
      wrote a raw `v0.0.205` into `$GITHUB_OUTPUT` while the scheduled path
      stripped the `v`; the raw value poisoned heal/live receipts and made the
      strict semver release gate reject every cut. The manual path now strips a
      leading `v`. `tests/workflow-cache.test.ts` executes the line against a
      temp `$GITHUB_OUTPUT`. No `AD_ENDPOINTS` or page-API change.

### Wave 137 — Installation path truth
- [x] `docs(install): use the launcher extract root expression` — INSTALLATION.md
      hardcoded `/tmp/freebuff-ads-remover-extract`, which the launcher has not
      used since wave 58; its manual-launch and uninstall commands therefore
      failed on every default install. Both blocks now use the launcher's own
      `FREEBUFF_EXTRACT_DIR`/`XDG_RUNTIME_DIR`/`$UID` expression, and the override
      is named in prose. `tests/launcher-extract.test.ts` pins the match. No
      `AD_ENDPOINTS` or page-API change.

### Wave 138 — Config-get schema defaults
- [x] `fix(cli): apply schema defaults to explicit config reads` — `config-get
      --dir` raw-parsed the file, so a stock config reported `feed.enabled` as
      `undefined` and the launcher's default-on feed sync never ran. Explicit
      files now pass through `configSchema.parse` before dotted lookup; missing
      sources still yield `undefined`. `tests/cli-config-get.test.ts` pins
      defaults and non-regression cases. Coverage claim refreshed after the
      shared resolver refactor. No `AD_ENDPOINTS` or page-API change.

### Wave 139 — Sparkline snapshot anchor
- [x] `fix(dashboard): anchor sparkline to snapshot clock` — `renderSpark()`
      ended its minute axis at the newest bucket, so trailing quiet minutes
      were never drawn and a recent block was pinned to "now", disagreeing
      with the heat grid and `docs/SHIELD.md`. The axis now ends at
      `Math.floor(snapshot.at / 60_000)`, clamped past any forward bucket, so
      quiet minutes render as zero points. `tests/dashboard-client-extra.test.ts`
      and `tests/dashboard-client.test.ts` pin the 30-minute window. No
      `AD_ENDPOINTS` or page-API change.

### Wave 140 — Distinct probe-set guard
- [x] `fix(e2e): verify distinct probed corpus routes` — the truncated-set
      guard compared raw probe counts against the corpus, but the verifier emits
      one probe per (webContents × route), so duplicates from two windows could
      make a half-probed corpus pass. `scripts/lib/probe-set.mjs` now checks set
      membership and returns the missing routes; `e2e-headless.mjs` uses it and
      reaps the process tree before exiting. `tests/probe-set.test.ts` pins the
      duplicate-probe case and the script wiring. No `AD_ENDPOINTS` or page-API
      change.

### Wave 141 — Fresh live proof only
- [x] `fix(docs): reject stale live-proof receipts` — `pick-live-receipt.mjs`
      published any `pass:true` receipt regardless of age, while `ledger-check.mjs`
      rejected the same receipt as stale, so the live-proof page could claim a
      passing run the gate would not trust. `scripts/lib/live-receipt.mjs` now
      holds the shared 7-day threshold and timestamp-validity rule; the publisher
      refuses stale or invalid receipts before writing HTML, and the ledger uses
      the same constant. `tests/pick-live-receipt.test.ts` pins both cases and the
      shared-rule wiring. No `AD_ENDPOINTS` or page-API change.

### Wave 142 — Relay rejection exit code
- [x] `fix(cli): exit non-zero on rejected relay batches` — `submit-misses` and
      `submit-outcomes` printed `{submitted:N,status:500}` and still exited 0,
      so the launcher's fail-open "submit failed" warning never fired and a
      rejected batch read as a success. Both async completions now set
      `process.exitCode = 1` on a 4xx/5xx response; log retention and the
      library result shape are unchanged. `tests/cli-entrypoint.test.ts` pins
      rejection for both commands and keeps the 200 control case green. No
      `AD_ENDPOINTS` or page-API change.

### Wave 143 — Trust report effective rules
- [x] `fix(cli): attest effective rules in trust` — `farbuff trust`
      hashed a fresh `new RuleRegistry()`, so its `ruleVersion`/`ruleHash`
      always attested to the static v1 baseline even when saved, shipped or
      feed deltas were live; a self-consistent `reportHash` made the false
      attestation look valid. The command now uses
      `loadEffectiveRegistry(getConfigDir())`, matching bootstrap and the
      replay gate. `tests/cli-trust.test.ts` pins the effective hash against a
      feed delta. No `AD_ENDPOINTS` or page-API change.

### Wave 144 — Per-line block log reads
- [x] `fix(dashboard): skip only corrupt block-log lines` — one truncated line
      (a realistic crash mid-append) made `BlockLog.read()` discard every valid
      entry in the segment, so JSON/CSV export and `/export` reported zero
      blocks while the in-memory badge showed the real total. Parsing is now
      per line: malformed entries are skipped while the rest survive, in both
      the rotated and active segments. `tests/log-stores.test.ts` pins both
      cases. Coverage claim refreshed to 97.6/94.3/91.2/95.8. No `AD_ENDPOINTS`
      or page-API change.

### Wave 145 — Deterministic replay gate
- [x] `fix(gate): replay with a deterministic baseline config` — `runGate()`
      built its interceptor from the user's on-disk config, so the legitimate
      `minimal` preset (or `enabled:false`) made the gate report
      `missed-golden-ads` for shipped rules, and reading config also wrote one
      when absent. The gate now uses `DEFAULT_CONFIG` for interception while
      still loading the effective rule registry from the profile.
      `tests/gate-registry.test.ts` pins a minimal-preset config that no longer
      changes the verdict. No `AD_ENDPOINTS` or page-API change.

### Wave 146 — Feed kill switch first
- [x] `fix(feed): check kill switch before rollback` — `feed-sync.mjs` handled a
      signed `rollbackTo` manifest before the kill switch, so a validly signed
      rollback overwrote rules and advanced the version high-water mark even
      when the user had frozen the feed; later fix manifests were then skipped
      as `up-to-date`. The kill switch now exits before any manifest is read or
      config file touched. `tests/feed.test.ts` pins unchanged rules and state
      under a signed rollback with the switch on. No `AD_ENDPOINTS` or page-API
      change.

### Wave 147 — Observe ad-class changes
- [x] `fix(dom): observe late ad class changes` — `observeRoot()`
      watched only `childList`, so a node inserted as neutral and later given
      an ad class never triggered another sweep; on the hosted workspace,
      where CSS fallback is off, the ad stayed visible. The observer now also
      watches `class` and `data-ad-surface` attribute changes, with `schedule()`
      still batching passes. `tests/dom-remover-runtime.test.ts` pins the
      post-insertion class update. No `AD_ENDPOINTS` or page-API change.

### Wave 148 — Complete dashboard exports
- [x] `fix(dashboard): export the full block log` — the dashboard capped
      `snapshot.exportLog` at the last 200 entries, so JSON/CSV downloads were
      silently incomplete while the badge and `/export` showed all rows. The
      snapshot now builds exports from the full log. `tests/dashboard.test.ts`
      pins a 250-row log whose download matches `snapshot.total`. Coverage
      claim refreshed to 97.7/94.3/91.3/95.9. No `AD_ENDPOINTS` or page-API
      change.

### Wave 149 — Audit script package path
- [x] `fix(cli): resolve audit helper from package` — `cmdAudit()` built
      the helper path from `process.cwd()`, so an installed `farbuff audit`
      failed with `Cannot find module` from any directory other than the repo
      root. It now resolves from `__dirname` and spawns `process.execPath`,
      matching `update` and `feed-sync`. `tests/cli-entrypoint.test.ts` pins
      the command from an unrelated cwd. No `AD_ENDPOINTS` or page-API change.

### Wave 150 — Drainable relay logs
- [x] `fix(relay): skip corrupt lines in miss/outcome logs` — one truncated
      JSONL line made `MissLog`/`OutcomeLog` readers return `[]` and made both
      submit paths throw before the POST, so valid envelopes could never drain
      and the logs were never truncated. The shared readers now filter to
      well-formed JSON objects, fixing `read()` and both submit paths together;
      truncation uses the same filtered list, so no valid line is re-sent.
      `tests/log-stores.test.ts`, `tests/proof-modules.test.ts` and
      `tests/outcome-report-extra.test.ts` pin the behavior. Coverage claim
      refreshed to 97.6/94.3/91.3/95.9. No `AD_ENDPOINTS` or page-API change.

### Wave 151 — Clean rollback snapshot
- [x] `fix(rules): keep prev snapshot clean on rollback` — a promotion that
      failed the live gate rolled back in memory but then called `save()`,
      which rotated the rejected ruleset into `rules.prev.json`; the next
      boot's `control-not-reached` heal restored that rejected rule into
      production, flip-flopping forever. `save()` now takes a `rotatePrev`
      opt-out used only on the rollback path, preserving the pre-promotion
      known-good snapshot. `tests/promotion-extra.test.ts` pins that the heal
      no longer restores the rejected route. No `AD_ENDPOINTS` or page-API
      change.

### Wave 152 — AST-aware re-patch
- [x] `fix(patch): AST-check the live loader` — the patcher
      treated "begin marker and entry substring anywhere" as already patched,
      so a mangled loader that `check-injection.mjs` rejected was never
      re-patched; the app relaunched unpatched every boot. `scripts/lib/injection-check.mjs`
      now shares `requireOffsets`/`hasLiveLoader` with both scripts, and the
      patcher's fast path only returns for a real in-block `require("<entry>")`
      call. `tests/patch-freebuff-app.test.ts` pins the comment-only fixture.
      No `AD_ENDPOINTS` or page-API change.

### Wave 153 — Shortcut focus return
- [x] `fix(client): return focus on shortcut close` — the close
      button returned focus to the badge, but Alt+Shift+D left the active
      element inside the now-hidden panel, breaking keyboard and screen-reader
      navigation. The shortcut now mirrors the button on the closing branch.
      `tests/dashboard-client-shortcut.test.ts` pins the focus transition. No
      `AD_ENDPOINTS` or page-API change.

### Wave 154 — Watch atomic config writes
- [x] `fix(config): reload config.json after atomic rename` — `watchConfig()`
      only handled `'change'`, so editors and atomic savers that replace
      `config.json` by rename emitted `'rename'` and were silently ignored;
      settings stayed stale until restart. The watcher now accepts both event
      types, guarded by `existsSync` so deleting the file does not materialize
      a default config. `tests/config-profile-watch.test.ts` pins both cases.
      No `AD_ENDPOINTS` or page-API change.

### Wave 155 — Append-only block log
- [x] `fix(log): stop rotation from discarding older blocks` — `BlockLog.append()`
      renamed the active file over `<file>.1` on every size overflow, so the
      second rotation destroyed the previous segment and the Paper Trail export
      permanently lost older blocks while the badge still counted them.
      Appends are now unbounded; `read()` still merges a legacy `.1` from older
      installs but never overwrites it. `tests/log-stores.test.ts` pins repeated
      overflows. Coverage claim refreshed to 97.6/94.3/91.3/95.9. No
      `AD_ENDPOINTS` or page-API change.

### Wave 156 — Normalized delta cross-check
- [x] `fix(ci): reject normalized baseline non-ad deltas` — `audit-delta-check.mjs`
      compared generated endpoints to the baseline by exact string, but the
      runtime matcher lowercases and collapses duplicate slashes, so
      `/API/CHAT` and `/api//chat` passed the gate while blocking the real
      first-party route. Both sides are now normalized before lookup.
      `tests/audit-delta-check.test.ts` pins both variants. No `AD_ENDPOINTS` or
      page-API change.

### Wave 157 — Fail-closed Host guard
- [x] `fix(verify): reject requests with no Host header` — the loopback guard
      short-circuited when Host was absent, so an HTTP/1.0 request could reach
      the unauthenticated `/health` endpoint with 200, violating the documented
      DNS-rebinding defense. An empty Host now fails the regex and gets 403.
      `tests/verify-service-extra.test.ts` pins the raw-socket case. Coverage
      claim refreshed to 97.6/94.3/91.4/95.9. No `AD_ENDPOINTS` or page-API
      change.

### Wave 158 — Hash corpus bytes
- [x] `fix(corpus): verify the raw golden.jsonl bytes` — `loadCorpus()` hashed a
      normalized line-join, so blank-line/whitespace tampering passed
      `farbuff corpus` while a manifest hashed with the repo's own raw-bytes
      convention (generator, CI ledger, `sha256sum`) was rejected. Both
      verifiers now agree on raw bytes. `tests/corpus.test.ts` pins both
      directions. No `AD_ENDPOINTS` or page-API change.

### Wave 159 — Protect hyphenated segments
- [x] `fix(delta): reject hyphenated protected route segments` — the delta
      gate split endpoints on non-alphanumerics, so `survey-events` (the only
      hyphenated `NOT_AD_SEGMENTS` entry) could never match; a rule blocking
      `/api/ad/survey-events` passed the gate even though the classifier and
      baseline call it first-party. The gate now also checks raw path segments,
      agreeing with `classifyRoute()`. `tests/delta-gate-extra.test.ts` pins
      both forms. No `AD_ENDPOINTS` or page-API change.

### Wave 160 — Cleared capture dir
- [x] `fix(capture): recompute dir when captureDir is cleared` —
      `ShadowCapture.updateConfig()` only assigned the directory when
      `captureDir` was truthy, so clearing it kept writing captures to the old
      custom directory while replay/read commands looked at the default. The
      merged config now recomputes the directory exactly as at construction.
      `tests/shadow-capture.test.ts` pins the transition. No `AD_ENDPOINTS` or
      page-API change.

### Wave 161 — Honest install corroboration
- [x] `fix(inbound): skip envelopes without an install id` — the aggregator
      folded hashless envelopes into a synthetic `"unknown"` install, so a
      route seen by two installs plus one unidentified envelope reported three
      installs and could pass `minInstalls`, inflating the triage issue and
      self-heal candidates. Envelopes without an install hash are now skipped;
      only identifiable installs corroborate. `tests/inbound-aggregate.test.ts`
      pins the case. No `AD_ENDPOINTS` or page-API change.

### Wave 162 — Attribute feed suppressions
- [x] `fix(intercept): attribute outcomes to the matched rule` — `recordBlock()`
      credited every real block to the active registry source, so config
      `adHosts` and `blockUpdates` blocks emitted `suppressed:true` outcomes
      carrying a feed `healHash` and inflated outbound heal reports. The
      matched rule's provenance is now passed through: host and pattern blocks
      are attributed only when the rule came from the feed, update blocks never
      are. `tests/interceptor-extra.test.ts` pins the negative case while the
      genuine feed-pattern case stays green. No `AD_ENDPOINTS` or page-API
      change.

### Wave 163 — Decode before classifying
- [x] `fix(candidates): percent-decode routes before scoring` — `matchRoute()`
      decoded paths before matching but `classifyRoute()` did not, so an
      encoded ad route was blocked while being reported as a non-ad; the
      miss-log/promotion and audit loops could not see it. The classifier now
      applies the same guarded decode, leaving malformed escapes on the raw
      path. `tests/candidates-extra.test.ts` pins the encoded route and the
      malformed case. No `AD_ENDPOINTS` or page-API change.

### Wave 164 — Sync after boot rollback
- [x] `fix(bootstrap): refresh patterns after boot rollback` — on
      `control-not-reached`, `rollbackFromDisk()` restored the good ruleset on
      disk and in the registry but never refreshed the interceptor's cached
      patterns, so the rolled-back rules kept blocking for the rest of the
      session. The boot rollback now calls `syncPatterns()`, matching the
      promotion rollback path. `tests/bootstrap-extra.test.ts` pins live
      unblocking. No `AD_ENDPOINTS` or page-API change.

### Wave 165 — Window snapshot buckets
- [x] `fix(stats): window minute buckets at snapshot time` — buckets were
      pruned only when a surface recorded a new block, so after 30 idle minutes
      the surface sparks showed stale counts while the ledger heat grid and
      global `perMinute` treated them as out of window. `snapshot()` now filters
      both series against the same clock-derived cutoff. `tests/stats-store.test.ts`
      pins the idle-surface case. No `AD_ENDPOINTS` or page-API change.

### Wave 166 — Ship the bumped lockfile
- [x] `fix(ci): include lockfile in release-cut paths` — `bump-version.mjs`
      wrote the new version to `package-lock.json`, but `release-cut.yml`'s
      `add-paths` omitted it, so the auto-cut PR discarded that change and the
      published tarball paired a new tag/SBOM with the previous lockfile
      version. The path list now includes `package-lock.json`, and a test pins
      it against every file the bump writes. No `AD_ENDPOINTS` or page-API
      change.

### Wave 167 — Private keys at 0600
- [x] `fix(keys): write ceremony private keys owner-only` — `key-ceremony.mjs`
      created the root and intermediate signing private keys with the default
      `0644`, exposing the threat model's top-value asset to every local
      process and enabling forged signed feed manifests. Both writes now use
      mode `0600`; public halves are unchanged. `tests/key-ceremony.test.ts`
      pins the modes. No `AD_ENDPOINTS` or page-API change.

### Wave 168 — Live ghost preset rules
- [x] `fix(ghost): resolve preset rules per call` — the IPC wrapper
      captured signatures/fields when a listener was registered, so switching
      Ghost Mode presets at runtime left already-registered listeners applying
      the old preset; downgrading to `standard` kept redacting fields. The
      wrapper now resolves rules from the current config on each invocation,
      while the static-array API used by tests is preserved.
      `tests/ghost-extra.test.ts` pins a pre-registered listener after a
      downgrade. No `AD_ENDPOINTS` or page-API change.

### Wave 169 — Retry transient live failures
- [x] `fix(promotion): retry transient verifier failures` —
      any non-pass live report quarantined a route permanently, so a startup
      `no-attached-targets` (or a thrown/timeout verifier) locked out a
      legitimate rule forever with no UI/CLI recovery. Transient reasons no
      longer quarantine; deterministic failures still do.
      `tests/promotion-extra.test.ts` pins a retry that promotes after the
      verifier recovers. No `AD_ENDPOINTS` or page-API change.

### Wave 170 — Honor captureControls
- [x] `fix(intercept): skip control captures when opted out` — the validated
      `shadow.captureControls` flag was never read, so allowed/control requests
      were still written to the shadow ring even when the user set it to false,
      inflating replay control counts and rotating out real ad evidence. Only
      the allowed/control record sites are gated; block records (including
      dry-run would-blocks) still capture. `tests/interceptor-extra.test.ts`
      pins the opt-out. No `AD_ENDPOINTS` or page-API change.

### Wave 171 — Validate runtime deltas
- [x] `fix(rules): validate deltas at load time` —
      `loadGeneratedRules()` cast arbitrary JSON to `RuleDelta`, so a mistyped
      `addEndpoints` string iterated per character and could block every route
      including first-party APIs. The loader now applies the same shape rules
      as the CI gate and returns `null` for malformed deltas.
      `tests/rule-registry.test.ts` pins both the rejection and the effective
      registry staying at baseline. Coverage claim refreshed to 97.7/94.3/91.3/95.9.
      No `AD_ENDPOINTS` or page-API change.

### Wave 172 — Normalize autopilot audit hosts
- [x] `fix(cli): normalize audit hostCandidates for autopilot` —
      `farbuff autopilot --audit` forwarded raw audit JSON, but `runAutopilot`
      consumed bare hostnames in `routes.hosts` while the audit emits origin
      URLs in `routes.hostCandidates`. Host-only gaps produced `delta: null`
      with `gate.pass: true` and exit 0 — a false all-clear. The CLI now maps
      candidates to hostnames and merges them into `routes.hosts`.
      `tests/cli.test.ts` pins the emitted `addHosts` delta. No `AD_ENDPOINTS`
      or page-API change.

### Wave 173 — Hide raw surface sparks
- [x] `fix(dashboard): hide unstyled surface spark text` — each Top Surfaces
      row appended a fourth `.surface-spark` child into a three-column grid;
      with no CSS rule it displayed raw comma-separated counts and narrowed the
      bar. The data is still exposed via `data-spark`, but the text is hidden.
      `tests/dashboard-client-extra.test.ts` pins both the attribute and the
      computed display. No `AD_ENDPOINTS` or page-API change.

### Wave 174 — Protect every profile config
- [x] `fix(cli): refuse cross-profile config-export targets` — the export guard
      compared `--out` only against the selected profile's own config, so a
      backup path pointing at another profile silently replaced its settings
      and stripped its feed trust-root keys with exit 0. The destination is now
      checked against the default config and every enumerable profile config.
      `tests/cli-config-export.test.ts` pins the cross-profile case. No
      `AD_ENDPOINTS` or page-API change.

### Wave 175 — Append-only miss log
- [x] `fix(misslog): stop rotation discarding older misses` — `MissLog.append()`
      renamed the active file over `<file>.1` on each overflow, so the inbound
      relay permanently lost all misses before the latest rotation. Appends are
      now unbounded; existing `.1` files from older installs are still merged
      by `read()`. `tests/log-stores.test.ts` pins repeated overflows. No
      `AD_ENDPOINTS` or page-API change.

### Wave 176 — Verify without tracking probes
- [x] `fix(verify): do not require tracking routes to be blocked` — the default
      ad-probe set included `/api/ad/impression`, which the interceptor
      deliberately allows under `blockTracking:false` (`minimal`), so verify
      permanently reported `ad-not-blocked` while blocking worked as configured.
      All four default arrays now use `/api/ad/intent`.
      `tests/runtime-verifier-extra.test.ts` pins the default set. No
      `AD_ENDPOINTS` or page-API change.

### Wave 177 — Stage v1 delivery routes
- [x] `fix(intercept): stage v1 bookkeeping as delivery` — the broad
      `/api/v1/ads` pattern was staged as inventory, so all v1 impression/click/
      engagement blocks were reported as inventory while their canonical twins
      were delivery, skewing the stage radar and Paper Trail export. Explicit
      v1 tracking patterns now carry their canonical stage and outrank the
      prefix. `tests/interceptor.test.ts` pins the stage and stats counts. No
      `AD_ENDPOINTS` or page-API change.

### Wave 178 — Replay host blocks
- [x] `fix(replay): reconstruct host-rule blocks from captured endpoint` —
      replay rebuilt every request as `https://x<path>`, so a host-based block
      was reported as a missed ad against the very rule set that produced the
      capture. The matcher now receives `decision.endpoint` and uses it as the
      host when it is not a path. `tests/replay.test.ts` pins the fixed-point
      case. No `AD_ENDPOINTS` or page-API change.

### Wave 179 — Scope auto-merge runs by SHA
- [x] `fix(automerge): scope pending runs by sha` — the
      dispatcher's pending-run guard keyed only on branch and `total_count`, so
      a queued run from an older commit suppressed the check dispatch on the
      current head and stalled the bot release train. It now matches
      `head_sha` and pages through up to 100 runs. `tests/auto-merge-bot.test.ts`
      pins both stale and current cases. No `AD_ENDPOINTS` or page-API change.

### Wave 180 — Route verify by pathname
- [x] `fix(verify): route by pathname only` — the loopback
      service matched `req.url` exactly, so `/health?probe=1` returned 401 and
      `/report?x=1` 404 with a valid token, while `/export` already parsed its
      query. Routing now uses the pathname for health/verify/report.
      `tests/verify-service-extra.test.ts` pins the query cases. Coverage claim
      refreshed to 97.7/94.3/91.2/95.9. No `AD_ENDPOINTS` or page-API change.

### Wave 181 — Protect discovery segments
- [x] `fix(discover): skip classifier-protected first-party segments` — the
      token regex matched "ad" inside "threads", so `farbuff discover` proposed
      `/api/threads/*` and `/api/profile/*` as sponsorBreak candidates even
      though the classifier treats them as definitively non-ad. Discovery now
      reuses `NOT_AD_SEGMENTS`. `tests/discovery-extra.test.ts` pins both cases.
      No `AD_ENDPOINTS` or page-API change.

### Wave 182 — Bind artifact despite stale corpus
- [x] `fix(ledger): bind artifact despite stale corpus` — the
      shipped-artifact check was an `else if` after the stale-corpus warning, so
      a live-proof page with an old corpus hash could bind to any artifact and
      still pass `ledger:check`. The binding now runs independently whenever the
      page matches a committed receipt. `tests/check-ledger.test.ts` pins the
      stale-corpus + wrong-artifact case. No `AD_ENDPOINTS` or page-API change.

### Wave 183 — Ignore no-op rule deltas
- [x] `fix(rules): skip version bump for no-ops` — `RuleRegistry.apply()`
      always incremented version, rewrote source and pushed rollback history,
      even for the shipped empty delta, so a clean install reported a rule
      version that never existed and trust attestation drifted. Empty deltas
      now return the current set unchanged. `tests/rule-registry.test.ts` pins
      the no-op; the feed-outcome test now adds a real feed rule. Coverage
      claim refreshed to 97.7/94.3/91.2/95.9. No `AD_ENDPOINTS` or page-API change.

### Wave 184 — Update failures exit non-zero
- [x] `fix(cli): fail update on signal-killed child` — `cmdUpdate()` defaulted a
      null child status to 0, so a signal-killed or spawn-failed self-update
      (potentially half-applied) reported success. The default is now 1.
      `tests/cli-entrypoint.test.ts` runs a fixture whose update child
      self-terminates. No `AD_ENDPOINTS` or page-API change.

### Wave 185 — Flush shield state on quit
- [x] `fix(bootstrap): flush promotion state before deactivate` — observations
      were persisted on a 200 ms debounce with no production flush, so the final
      hits before quit were lost and auto-heal needed an extra launch to reach
      `promoteAfter`. `deactivate()` now flushes the engine's state store.
      `tests/bootstrap-extra.test.ts` pins the immediate on-disk write. Coverage
      claim refreshed to 97.7/94.3/91.3/95.9. No `AD_ENDPOINTS` or page-API change.

### Wave 186 — Scrub nested ad identifiers
- [x] `fix(ghost): redact nested ad identifiers` — Ghost Mode detected
      ad context deeply but redacted only top-level properties, so nested
      `slotId`/`impressionId` values were forwarded to the ad script unchanged.
      `scrubPayload()` now walks nested objects and arrays with cycle-safe
      cloning. `tests/ghost-extra.test.ts` pins nested redaction, immutability
      and circular payloads. No `AD_ENDPOINTS` or page-API change.

### Wave 187 — Stamp feed publish time
- [x] `fix(ci): stamp feed publish time` — `feed-publish.yml`
      omitted `--generated-at`, so `feed-build.mjs` stamped the manifest with
      the matching receipt's old `at`; after 7 days every client and the ledger
      rejected the freshly published, correctly signed manifest. The workflow
      now passes the publish timestamp. `tests/pick-live-receipt.test.ts` pins
      the flag. No `AD_ENDPOINTS` or page-API change.

### Wave 188 — Scope the sponsored catch-all
- [x] `fix(css): scope the sponsored catch-all` — the
      `sponsoredCard` selector `[class*="sponsored-"]` also matched
      `sponsored-task`/`sponsored-run` ads after those surfaces were disabled,
      so per-surface opt-outs were ignored across hiding layers. The catch-all
      now excludes both dedicated prefixes. `tests/per-surface-scoping.test.ts`
      pins the disabled/enabled cases. No `AD_ENDPOINTS` or page-API change.

### Wave 189 — Dispose verifier on quit
- [x] `fix(bootstrap): dispose runtime verifier on deactivate` — `detachAll()`
      detached debuggers but left the `web-contents-created` listener installed,
      so new windows kept re-attaching CDP after deactivation. `deactivate()`
      now also calls `dispose()`, removing that listener.
      `tests/bootstrap-extra.test.ts` pins the call. No `AD_ENDPOINTS` or
      page-API change.

### Wave 190 — Corroborate by route
- [x] `fix(inbound): group corroboration by route only` — the aggregator keyed
      installs by `route|host|method`, so three installs that saw the same ad
      via mixed methods or hosts were split into smaller groups and the route
      never reached `minInstalls`, suppressing triage and self-heal. Grouping
      is now per route. `tests/inbound-aggregate.test.ts` pins the mixed-method
      case. No `AD_ENDPOINTS` or page-API change.

### Wave 191 — Profile-aware log paths
- [x] `fix(logger): use the resolved config dir` — `Logger` hardcoded
      `~/.config/freebuff-ads-remover/extension.log`, so `FREEBUFF_CONFIG_DIR`
      and `FREEBUFF_PROFILE` redirected every other artifact but the log,
      merging all profiles into the real home directory. It now uses
      `getConfigDir()`. `tests/logger-extra.test.ts` pins profile isolation.
      No `AD_ENDPOINTS` or page-API change.

### Wave 192 — Pin E2E to base profile
- [x] `fix(e2e): clear inherited profile env` — the harness
      wrote config to the base dir while the launched app and
      `check-runtime-load` resolved `<base>/profiles/<profile>`, causing false
      verify timeouts and a load receipt checked in the wrong directory. It now
      deletes the inherited profile. `tests/launcher-env.test.ts` pins the
      harness source. No `AD_ENDPOINTS` or page-API change.

### Wave 194 — Feed-sync failures exit non-zero
- [x] `fix(cli): fail feed-sync on signal-killed child` — `cmdFeedSync()`
      defaulted a null child status to 0, so a signal-killed or spawn-failed
      feed sync reported success while no rules were applied. The default is
      now 1, matching `cmdUpdate`. `tests/cli-entrypoint.test.ts` runs a fixture
      whose feed-sync child self-terminates. No `AD_ENDPOINTS` or page-API change.

### Wave 195 — Certify only active loads
- [x] `fix(boot): certify only active hooks` — `activate()`
      wrote `status: "loaded"` even when `ElectronHook.activate()` early-returned
      for a session without `webRequest`, so E2E certified an extension with no
      interception listeners. It now checks `isActive()` and returns false before
      writing the receipt. `tests/boot-load-receipt.test.ts` pins the case. No
      `AD_ENDPOINTS` or page-API change.

### Wave 196 — Label dry-run ads in replay
- [x] `fix(replay): label dry-run ads correctly` — dry-run
      captures deliberately store `blocked:false`, so replay scored correct
      ad-blocking rules as false positives and failed precision. Ads are now
      identified by `decision.endpoint`, which controls never carry.
      `tests/replay.test.ts` pins a dry-run ad plus control. No `AD_ENDPOINTS`
      or page-API change.

### Wave 197 — Remove all webRequest listeners
- [x] `fix(hook): detach all webRequest listeners` — only
      `onBeforeRequest` was cleared, so a 3xx redirect to an ad was still
      cancelled after deactivation. The other four events are now cleared and
      `chainTrackers` is emptied. `tests/electron-hook-extra.test.ts` pins all
      five listener arrays empty. No `AD_ENDPOINTS` or page-API change.

### Wave 198 — Parse inline CLI flags
- [x] `fix(cli): accept --flag=value syntax` — `parseArgs()` treated
      `--dir=<file>` as a flag named `dir=<file>`, consuming the config key and
      printing `undefined` with exit 0; `export --format=csv` likewise emitted
      JSON. The parser now splits on `=`. `tests/cli-config-get.test.ts` pins
      the inline form. No `AD_ENDPOINTS` or page-API change.

### Wave 199 — Forward the previous feed key
- [x] `fix(cli): pass previousPublicKey to feed-sync` — the CLI forwarded only
      the current key and kill switch to the child, so a validly signed
      rollover manifest was rejected with "signature invalid" while the
      launcher accepted the same manifest. `tests/cli.test.ts` pins the
      rollover-signed CLI path. No `AD_ENDPOINTS` or page-API change.

### Wave 200 — Protect routes in the replay gate
- [x] `fix(gate): share the protected-route guard` — `runGate()`
      passed a saved rule set that `verifyDelta()` rejected, because the golden
      corpus carries fewer first-party controls than the known set. The guard
      is now a shared helper used by both gates. `tests/gate.test.ts` pins the
      saved-rule collision. No `AD_ENDPOINTS` or page-API change.

### Wave 202 — Preserve state across re-mount
- [x] `fix(dashboard): preserve session state on re-mount` — when the host
      was removed, `update()` re-mounted a fresh state that zeroed the "hidden
      in page" counter and closed the panel. Recovery now carries counters and
      open state; ordinary installs still start clean.
      `tests/dashboard-client.test.ts` pins both. Coverage claim refreshed to
      97.7/94.3/91.2/95.9. No `AD_ENDPOINTS` or page-API change.

### Wave 203 — Fail closed without a classifier
- [x] `fix(inbound): fail when the classifier build is missing` — the aggregator
      stubbed `classifyRoute` to reject every route when `dist/candidates.js`
      was absent, then wrote a plausible empty artifact and exited 0; upstream
      proof read that as "no ads observed". It now exits non-zero without
      writing. `tests/inbound-aggregate.test.ts` pins the missing-build case.
      No `AD_ENDPOINTS` or page-API change.

### Wave 204 — Bump verified-live versions
- [x] `fix(release): bump verified-live list too` — `bump-version.mjs`
      updated the badge, docs table, index and marker but not the README FAQ's
      "Verified live on" list, so the next payload cut produced a release PR that
      failed the repo's own ledger gate. The bump now appends the new payload
      idempotently. `tests/bump-version.test.ts` pins both cases. No
      `AD_ENDPOINTS` or page-API change.

### Wave 205 — Relay URLs from config
- [x] `fix(launcher): submit relays to configured submitUrl` — the launcher
      gated submission on `FREEBUFF_INBOUND_URL`/`FREEBUFF_OUTBOUND_URL`, which
      nothing sets, so documented `inbound.submitUrl`/`outbound.submitUrl`
      config never relayed anything. Env vars remain as overrides.
      `tests/launcher-env.test.ts` pins both keys. No `AD_ENDPOINTS` or page-API
      change.

### Wave 206 — Pin the README audit example
- [x] `fix(docs): align README audit example with corpus` — the README's
      "15/15 ad routes blocked" example contradicted the 40-route corpus and
      the ledger-gated landing page, and no gate checked the README copy. The
      example now says 40/40 and `ledger-check` pins it to the corpus count.
      `tests/check-ledger.test.ts` covers the stale case. No `AD_ENDPOINTS` or
      page-API change.

### Wave 207 — Gate the receipt gate flag
- [x] `fix(receipts): gate live receipts on gate.pass` — a live receipt with
      `pass: true` but `gate: {pass: false}` was still published as proof and
      passed the ledger, while `feed-build` rejected the same artifact. The
      publisher, ledger and release-cut gate now all require `gate.pass === true`.
      Three RED cases pin the divergence. No `AD_ENDPOINTS` or page-API change.

### Wave 208 — Host-block decision labels
- [x] `fix(interceptor): label host blocks by canonical stage` — host-rule
      blocks hardcoded `stage: 'inventory'` and `surface: 'sponsorBreak'`, so a
      host-blocked `/api/ad/proposal` was logged as Inventory while the same
      path blocked by a pattern rule was logged as Bid. Both the
      result and the recorded stats/screen/shadow decision now use
      `stageForEndpoint()` / `classifyEndpoint()`. `classifyEndpoint()`
      now reads only the decoded pathname, so `?x=/api/ad/billboard` no
      longer outranks an impression and `%70roposal` matches the proposal
      route. `tests/tracking-host-rules.test.ts` and
      `tests/surface-classification.test.ts` pin the delivery, bid and
      encoded cases. No `AD_ENDPOINTS` or page-API change.

### Wave 209 — Audit only claims CSS it ships
- [x] `fix(audit): mirror CSS coverage case` — `coveredClass()` lowercased
      both sides and matched in both directions, so the audit certified
      `.Sponsor-Break` and `sponsored` as hidden when every shipped selector is
      case-sensitive or a whole class token. Coverage now mirrors the CSS:
      `[class*="X"]` is a case-sensitive substring and `.X` needs the exact
      class token. `tests/audit-golden.test.ts` pins a payload whose classes
      only that looser matcher would cover. No `AD_ENDPOINTS` or page-API
      change.

### Wave 210 — Future dates are not fresh
- [x] `fix(feed): reject future-dated manifests` — the 7-day feed rule only
      checked `generatedAt` for being too old, so a manifest stamped ahead
      passed forever in both `ledger-check` and `feed-sync`, defeating the one
      wall-clock claim in the signed feed. Both paths now reject a future stamp
      with the same 5-minute skew budget the release-gate and marker checks
      already use, and `feed-publish` no longer stamps `--generated-at now`,
      so the manifest's age is the age of the evidence it ships.
      `tests/check-ledger.test.ts` and `tests/feed.test.ts` pin the future
      cases. No `AD_ENDPOINTS` or page-API change.

### Wave 211 — Truncated tails keep the next block
- [x] `fix(block-log): keep record after truncated tail` — a crash mid-append
      left the block log ending in a partial line. `read()` skips that line
      (Wave 144), but `append()` wrote at EOF, so the next real block fused
      onto the fragment and was dropped by every read/export: the badge
      counted it, the Paper Trail did not. The writer now re-establishes the
      line boundary before appending. `tests/log-stores.test.ts` pins the
      truncated-first-append case. No `AD_ENDPOINTS` or page-API change.

### Wave 212 — Relay batch cap comes from config
- [x] `fix(cli): honour configured relay batch` — `inbound.maxBatch` and
      `outbound.maxBatch` were documented and validated but never read: both
      relays used the `--max-batch` flag or a hardcoded 100, so a user who set
      `maxBatch: 1` to bound what leaves the machine still uploaded up to 100
      envelopes per POST. A non-numeric or `0` flag was worse: `slice(-NaN)` /
      `slice(-0)` sent the whole log. The CLI now reads the cap from config and
      treats a bad flag as "use the configured cap". `tests/cli-entrypoint.test.ts`
      pins both relays and the fallback. No `AD_ENDPOINTS` or page-API change.

### Wave 213 — Replay reproduces update blocks
- [x] `fix(replay): keep absolute endpoint origins` — the replay matcher
      assumed every endpoint that did not start with `/` was a bare hostname
      and prefixed `https://` to it. `blockUpdates` records
      `https://freebuff.com/api/desktop/updates`, so the rebuild was
      `https://https://…` and every opt-in update block replayed as a missed
      ad (`pass:false`, exit 1) while the live interceptor blocked the same
      request. Path rules keep the synthetic host, bare hosts and absolute
      URLs now each contribute the right origin. `tests/replay.test.ts` pins
      the update-block case. No `AD_ENDPOINTS` or page-API change.

### Wave 214 — Bound the rules a feed may inject
- [x] `fix(feed): enforce configured maxRules cap` — `feed.maxRules` was in
      the schema, defaults and changelog but no code read it, so a signed
      manifest could install an unbounded number of endpoint/host/selector
      rules no matter what the user configured. `feed-sync` now spends one
      positive-integer budget across the three lists, keeps the newest status
      honest with `truncated`, and the CLI plus launcher forward the configured
      value (default 25). `tests/feed.test.ts`, `tests/cli.test.ts` and
      `tests/launcher-env.test.ts` pin the cap. No `AD_ENDPOINTS` or page-API
      change.

### Wave 215 — Ghost IPC redacts nested identifiers
- [x] `fix(ghost): redact nested IPC identifiers` — the live `ipcMain`
      guard detected ad context by stringifying the whole payload but redacted
      only top-level keys, so `ctx.slotId` / `ctx.impressionId` / `ctx.clientId`
      still crossed the IPC boundary under an aggressive or paranoid preset.
      The deep scrubber Wave 186 fixed was never wired to a runtime caller;
      the guard now delegates to it instead of its local shallow copy.
      `tests/ghost-ipc.test.ts` pins the nested payload and input immutability.
      No `AD_ENDPOINTS` or page-API change.

### Wave 216 — Check docs against the shipped shield defaults
- [x] `fix(docs-check): pin shield defaults to DEFAULT_CONFIG` — the docs gate
      read `shield.promoteAfter` and `shield.maxPromotedRules` from the zod
      field defaults in `src/config.ts`, but the default a real install applies
      is the `DEFAULT_CONFIG` literal in `src/types.ts`; a fresh install's
      config is written from it. A doc that disagreed with the shipped value
      could pass as long as the zod copy matched. The gate now reads the
      `DEFAULT_CONFIG` block and fails on drift between it and the zod field
      default, which is still what a partial `shield` block falls back to.
      `tests/docs-consistency.test.ts` exercises the resolver with no injected
      deps. No `AD_ENDPOINTS` or page-API change.

### Wave 217 — Outcome log stops destroying rotated records
- [x] `fix(outcome-log): make the log append-only` — `append()` renamed the
      active `outcomes.jsonl` over `outcomes.jsonl.1` on every 1 MB overflow,
      so the second overflow replaced the only rotated segment and deleted up
      to a megabyte of outcomes that `read()`, `submit-outcomes` and
      `export-outcomes` could never see. `BlockLog` (Wave 155) and `MissLog`
      (Wave 175) were already made append-only for this reason; `OutcomeLog`
      was the remaining instance. The reader still merges a legacy `.1`
      segment. `tests/log-stores.test.ts` pins the second-overflow case and the
      legacy merge. No `AD_ENDPOINTS` or page-API change.

### Wave 218 — Outcome export uses the shared reader
- [x] `fix(cli): merge rotated outcomes on export` — `farbuff export-outcomes`
      read only the active `outcomes.jsonl` and parsed every line, while the
      relay path used `readOutcomeLogLines()` to merge the rotated segment and
      skip malformed lines. The export therefore under-reported after a
      rotation and exited 1 with no file when a crash left a partial tail.
      It now goes through the shared reader, so `.1` rows are included and a
      truncated tail is skipped. `tests/cli-export-outcomes.test.ts` pins both.
      No `AD_ENDPOINTS` or page-API change.

### Wave 219 — v1 tracking twins honour blockTracking
- [x] `fix(tracking): list the v1 report and break-event twins` —
      `TRACKING_ENDPOINTS` carried `/api/ad/report` and `/api/ad/break-event`
      but not their `/api/v1/ads` twins, while `CONFIGURATION.md` promises the
      v1 equivalents. With `blockTracking: false` (the `minimal` preset) those
      two calls stayed blocked, and under default config they were staged
      `inventory` through the generic v1 prefix instead of `delivery`. Adding
      the two literals fixes the exemption and the stage, because
      `buildPatterns()` derives v1 stages from the legacy path.
      `tests/interceptor.test.ts` and `tests/is-ad-url-gate.test.ts` pin both.
      No `AD_ENDPOINTS` or page-API change.

### Wave 220 — Boolean flags honour explicit false
- [x] `fix(cli): treat --dry-run=false as apply` — `parseArgs` stored every
      flag value as a string, and `Boolean('false')` and `Boolean('0')` are
      both `true`, so `farbuff autopilot --dry-run=false` (or `=0`, or the
      next-token form) silently previewed while reporting exit 0 and
      `gate.pass: true`; the caller's explicit "do apply" was discarded. A
      value parameterizing the switch could therefore never promote. Boolean
      flags now coerce `false`/`0`/`no`/`off`/empty to `false`; string flags
      keep their raw value. `tests/cli.test.ts` pins both spellings and the
      written `rules.json`. No `AD_ENDPOINTS` or page-API change.

### Wave 221 — Verify service routes `/export` exactly
- [x] `fix(verify): match the export route by pathname` — Wave 180 converted
      `/health`, `/verify` and `/report` to exact pathname matches and added a
      comment claiming `/export` already did the same, but its branch still
      used `req.url.startsWith('/export')`. Any authenticated `GET` whose raw
      path began with `/export` — `/exportextra`, `/exports`,
      `/export/../report` — returned the whole Paper Trail with `200` instead
      of `404`, so a path-addressed client could receive the wrong resource.
      The branch now matches `pathname === '/export'` and the comment is
      accurate. `tests/verify-service-extra.test.ts` pins the prefix and the
      literal traversal path. No `AD_ENDPOINTS` or page-API change.

### Wave 222 — Shadow capture rotates at maxFiles 1
- [x] `fix(shadow): cap the capture file when maxFiles is 1` —
      `ShadowCapture.rotate()` shifted segments in a loop that starts at
      `maxFiles - 1`, so at the schema's legal minimum of 1 the loop never ran
      and nothing was removed; the active `capture.jsonl` grew without bound
      past `maxFileBytes`. The class promises a bounded ring buffer, and
      `farbuff captures`/`replay` would eventually load the whole file. At
      `maxFiles <= 1` the capture now drops the only file instead of keeping
      an unbounded one; `maxFiles >= 2` behavior is unchanged.
      `tests/shadow-capture.test.ts` pins the cap. No `AD_ENDPOINTS` or
      page-API change.

### Wave 223 — Update checker orders semver suffixes
- [x] `fix(update): compare versions as semver` — `isNewer()` split on dots
      and called `Number()`, so any suffix became `NaN`: `1.28.0` did not
      supersede its own `1.28.0-rc.1`, a newer `1.28.1+build` was invisible,
      and a republished `1.27.0+build.9` read as an update. The comparison now
      strips build metadata, compares the numeric core, then applies semver
      prerelease precedence (release > prerelease, numeric < alphanumeric,
      shorter prefix < longer). `tests/update-checker-extra.test.ts` pins the
      suffix table. No `AD_ENDPOINTS` or page-API change.

### Wave 224 — Promotion rollback only undoes its own apply
- [x] `fix(promotion): do not pop history for a no-op apply` — Wave 183 made
      `RuleRegistry.apply()` return the same set without pushing history when a
      delta adds nothing new. `PromotionEngine.tick()` still called
      `rollback()` unconditionally when the live gate failed, so a rejected
      candidate that was never applied deleted the *previous* promotion (or the
      boot-loaded feed rules) from memory and from `rules.json`, while
      `shield-state.json` kept reporting it promoted. `tick()` now snapshots
      `current()` before applying and rolls back only when the object identity
      changed. `tests/promotion.test.ts` pins the seeded-promotion case.
      No `AD_ENDPOINTS` or page-API change.

### Wave 225 — Replay matches the rule set that wrote the capture
- [x] `fix(cli): replay against the effective registry` — `cmdReplay` built its
      `AdInterceptor` without a registry, so the matcher used only the static
      baseline. Production uses `loadEffectiveRegistry` (saved + shipped + user
      + feed deltas), and the launcher syncs a feed delta on every start, so a
      capture holding `blocked:true` entries from that delta replayed as
      `missedAds`, `recall:0`, `pass:false`, exit 1 — the tool contradicting the
      evidence it just read. Replay now builds the same registry production
      does; `tests/replay.test.ts` pins a feed-healed block. No `AD_ENDPOINTS`
      or page-API change.

### Wave 226 — Runtime verifier reports a timeout as a timeout
- [x] `fix(verify): stop folding timeouts into hard failures` —
      `failureReason()` mapped any non-`blocked` ad probe to `ad-not-blocked`
      and any non-`reached` control probe to `control-not-reached`, so a probe
      that never answered was indistinguishable from a real failure.
      `PromotionEngine` keeps `timeout` in `TRANSIENT_LIVE_FAILURES` to retry
      later, but the verifier could never emit that reason — one hung probe
      permanently quarantined a good rule, and a control timeout rolled
      promoted rules back at boot. The verifier now reports `timeout` when
      nothing hard failed, while a real answer still wins.
      `tests/runtime-verifier-extra.test.ts` pins both directions. No
      `AD_ENDPOINTS` or page-API change.

### Wave 227 — Protected-route guard catches ad-token prefixes
- [x] `fix(gate): reject endpoints that substring a protected route` — the
      guard compared ad-shaped endpoints to `NOT_AD_SEGMENTS` and `CORE_ROUTES`
      by exact token/segment and by matching the rule against the route. The
      interceptor matches a rule by substring, so a shorter endpoint like
      `/api/survey`, `/api/thr` or `/api/pro` blocks `/api/survey-events`,
      `/api/threads` or `/api/profile-survey` while passing every check: it is
      not an exact segment and is shorter than the route. `PROTECTED_ROUTES`
      now lists the first-party routes that carry a protected segment, and the
      guard substring-checks them the same way the interceptor does.
      `tests/delta-gate-extra.test.ts` pins the prefixes. No `AD_ENDPOINTS` or
      page-API change.

### Wave 228 — Classifier shares the admin/address/adapter exclusions
- [x] `fix(candidates): treat admin, address and adapter as non-ad` — the
      shared classifier and the protected-route gate both read
      `NOT_AD_SEGMENTS`, which omitted `admin`, `address` and `adapter` even
      though `isAdRoute()` and `discovery` protect them. A first-party route
      like `/api/admin/ad-panel` therefore scored as a 0.7 candidate, passed
      the gate, and would be promoted and blocked. The three segments are now
      excluded, so `classifyRoute` rejects the route and the gate rejects the
      endpoint. `tests/candidates-extra.test.ts` and
      `tests/delta-gate-extra.test.ts` pin both sides. No `AD_ENDPOINTS` or
      page-API change.

### Wave 229 — Discovery uses the shared classifier
- [x] `fix(discovery): delegate candidate detection to classifyRoute` —
      `discover()` kept a private `/ad|ads|sponsor|.../` token regex, so
      `read` (contains `ad`) and `telemetry` looked ad-shaped and
      `farbuff discover` proposed `/api/desktop-notifications/read` and
      `/api/telemetry/funnel`. `autopilot` then passed them through the gate
      and promoted them, blocking first-party routes. Discovery now asks
      `classifyRoute` — the same source of truth the live observer and audit
      use — and the private token and NOT_AD regexes are gone.
      `tests/discovery-extra.test.ts` pins both routes. No `AD_ENDPOINTS` or
      page-API change.

### Wave 230 — Report submitters keep concurrent appends
- [x] `fix(report): keep log lines appended during the POST` — `submitMisses`
      and `submitOutcomes` snapshot the log, POST it, then rewrote the file
      from that pre-POST snapshot on success. The live interceptor keeps
      appending the whole time, so every envelope written during the request
      was deleted from disk and never delivered. Both now re-read the log after
      the POST and keep everything the snapshot did not contain before
      truncating. `tests/proof-modules.test.ts` pins both modules with a fetch
      stub that appends during the call. No `AD_ENDPOINTS` or page-API change.

### Wave 231 — Disabled surfaces stop reporting misses
- [x] `fix(interceptor): skip misses for disabled surfaces` — the miss
      observer classified any ad-shaped route as a miss, but `buildPatterns()`
      only installs rules for surfaces the user enabled. A route on a disabled
      surface (the shipped `minimal` preset turns several off) therefore filled
      `miss-log.jsonl`, drove `autoHeal`, and was reported `promoted` while
      blocking nothing — and each dead rule spent a `maxPromotedRules` slot.
      The miss now requires the surface to be enabled, the same check pattern
      installation uses. `tests/interceptor-extra.test.ts` pins the disabled
      and enabled cases. No `AD_ENDPOINTS` or page-API change.
- [x] `fix(interceptor): tick on ad-shaped traffic` — `onMiss` was the only
      caller of `engine.tick()`, so gating misses would have starved the retry
      path for a rolled-back rule. A new optional `onActivity` callback fires on
      any ad-shaped route, enabled or not; only enabled surfaces are logged and
      observed. Retry cadence is unchanged.

### Wave 232 — First-run config stops muting presets
- [x] `fix(config): keep presets live on materialized config` — `loadConfig()`
      wrote the fully resolved `DEFAULT_CONFIG` on first run, so every default
      was stored as if the user chose it. `resolveConfigValues()` then
      re-applied the parsed file over the preset, making `"preset"` a label
      with no effect on the app's own `config.json` (a sparse hand-written
      file worked). First run now persists only `{"preset": null}`; schema
      defaults still resolve through `farbuff config-get` and the launcher.
      `tests/config-defaults.test.ts` pins first-run → add `minimal` → sparse
      values. No `AD_ENDPOINTS` or page-API change.

### Wave 233 — Shield settings survive a live reload
- [x] `fix(promotion): forward shield settings on reload` — the config watcher
      reloaded the interceptor, CSS injector, hook, ghost runtime and verifier
      but not `PromotionEngine`, whose `enabled`, `promoteAfter`,
      `maxPromotedRules` and `rollbackOnFailure` were captured at construction.
      Editing `shield.autoHeal` logged "Config changed, reloading..." and
      silently kept the old value until restart. The engine now exposes
      `updateConfig()` and the watcher forwards all four settings.
      `tests/promotion-extra.test.ts` pins the engine semantics and
      `tests/bootstrap-extra.test.ts` pins the reload wiring. No
      `AD_ENDPOINTS` or page-API change.

### Wave 234 — Stats series survive a backward clock
- [x] `fix(stats): clamp the clock to a high-water mark` — `StatsStore.record()`
      stamped every event with raw `Date.now()`, and `bucketMinute()` compared
      only against the last bucket. A backward step (NTP correction after
      suspend, VM restore) pushed an out-of-order duplicate minute, and the
      dashboard's minute-keyed `Map` collapsed it: badge total 5, heat series 3,
      `recent` no longer newest-first. Events and snapshots now use
      `Math.max(now, lastAt)`; monotonic clocks are unchanged.
      `tests/stats-store.test.ts` pins the minute and per-surface series and
      recent ordering. No `AD_ENDPOINTS` or page-API change.

### Wave 235 — Master toggle retires the CSS and DOM layers
- [x] `fix(hook): honor the master toggle in cosmetic layers` — `enabled:
      false` was honored by the network interceptor only. `CssInjector`
      injected ad-hiding CSS whenever `cssFallback` was on, and
      `ElectronHook` armed the DOM remover whenever `domRemoval` was on, so the
      extension still hid and deleted ads with the documented master toggle
      off. Live toggling off even re-injected CSS and kept the DOM rule armed.
      Both layers now require `config.enabled`, matching the interceptor and
      the documented contract. `tests/css-injector-extra.test.ts` and
      `tests/per-surface-scoping.test.ts` pin boot and hot-reload retirement.
      No `AD_ENDPOINTS` or page-API change.

### Wave 236 — Config export guard survives ambient profiles
- [x] `fix(cli): enumerate profiles from the base dir` — `config-export`'s
      cross-profile guard (Wave 174) enumerated `getConfigDir()/profiles`, but
      `getConfigDir()` follows `FREEBUFF_PROFILE`. With an ambient profile it
      resolved `<base>/profiles/<ambient>/profiles`, `readdirSync` threw, and
      the empty catch left every sibling profile unprotected. Exporting to
      another profile's `config.json` exited 0 and replaced its settings and
      feed trust-root keys. The guard now enumerates
      `getConfigDir('default')`. `tests/cli-config-export.test.ts` pins the
      ambient-profile case. No `AD_ENDPOINTS` or page-API change.

### Wave 237 — Synthesized rules decode before matching
- [x] `fix(rules): decode synthesized endpoint patterns` — the miss path
      stores `URL.pathname` percent-encoded, and `synthesizeDelta` copied it
      verbatim into `addEndpoints`. `matchRoute` decodes only the request side,
      so a promoted rule like `/api/ad/creative%20banner` could never match the
      request that created it — yet `delta-gate` approved it (`recall 1`,
      `precision 1`) and `shield-state` marked the route promoted forever,
      spending a `maxPromotedRules` slot. Path gaps are now decoded the way
      `matchRoute` decodes the URL; absolute URLs stay verbatim because
      `canonicalize()` handles both sides. `tests/rule-registry.test.ts` pins
      the decoded match, malformed escapes and absolute URLs. No
      `AD_ENDPOINTS` or page-API change.

### Wave 238 — Radar canvas keeps its face in light mode
- [x] `fix(dashboard): paint the radar dial face` — the canvas clears to
      transparent and draws white rings, spokes and sweep for a dark backdrop
      it never painted. The OS light theme turns the panel white, so those
      strokes composited to 1.00:1 and the default Radar view showed only the
      dark hub and coloured wedges. `drawRadar` now fills the instrument face
      with the dark panel surface (`#1b1e25`) right after `clearRect`; dark
      mode is pixel-identical. `tests/dashboard-client-extra.test.ts` pins the
      face arc and fill. No `AD_ENDPOINTS` or page-API change.

### Wave 239 — Registry writes survive a full disk
- [x] `fix(rules): write the registry atomically` — `RuleRegistry.save()`
      truncated `rules.json` in place and rotated `rules.prev.json` with a
      direct `copyFileSync`. A failed write (ENOSPC, quota, EFBIG) left a
      partial `rules.json` **and deleted the good backup**, because libuv
      unlinks the copy target when the copy fails. The next boot then loaded
      only the static base while `shield-state.json` still marked those routes
      promoted, so auto-heal skipped them forever and each one spent a
      `maxPromotedRules` slot. The live file is now written to `rules.json.tmp`
      and renamed, and the rotation copies through `rules.prev.json.tmp` before
      renaming; a failure unlinks the temp and rethrows, leaving both good
      files untouched. `tests/rule-registry.test.ts` stubs the first
      `writeFileSync` to truncate and throw `ENOSPC` and pins both files plus
      the reload. No `AD_ENDPOINTS` or page-API change.

### Wave 240 — Discovery ignores dry-run would-blocks
- [x] `fix(discovery): skip already-covered dry-run captures` — a dry-run
      capture records `blocked:false` for a matched ad but keeps the matched
      rule in `decision.endpoint`; `replay.ts` already treats that marker as
      "was an ad". `discover()` only looked at `blocked`, so it proposed the
      shipped `/api/ad/break` and `/api/ad/impression` rules as new candidates
      and counted every would-block toward them (2,757 of 3,859 and 1,653 of
      3,857 in a mixed capture). It now skips entries with an endpoint marker
      too, so only genuine misses become candidates.
      `tests/discovery-extra.test.ts` pins the dry-run shape. No
      `AD_ENDPOINTS` or page-API change.

### Wave 241 — Feed rollback retires snapshot rules
- [x] `fix(feed): retire rolled-back rules from the snapshot` — a promotion
      saves the whole effective registry (saved + shipped + generated + feed)
      into `rules.json`. `feed-sync`'s rollback only rewrote
      `feed-rules.json`, so a rule the signed feed retired stayed in the
      snapshot and kept blocking after every reboot, even though the script
      reported `rolled-back`. The feed applier now drops the outgoing feed's
      endpoints, hosts and selectors from `rules.json` and `rules.prev.json`,
      recomputes the hash, and does the same before a corrective feed replaces
      the delta. Promoted and shipped rules are untouched. `tests/feed.test.ts`
      pins rollback plus snapshot, keeping the promoted rule. No
      `AD_ENDPOINTS` or page-API change.

### Wave 242 — CSS withdrawal wins the insert race
- [x] `fix(css): discard sheets that no live rule owns` — `injectInto`
      recorded the returned sheet key whenever the document generation still
      matched. A rule retired while its `insertCSS` was in flight was already
      gone from `this.rules`, but the key arrived later and was stored under a
      dead id, so `removeCSS` had nothing to withdraw and the
      `display:none!important` sheet stayed live for the document's life. A
      `did-finish-load` re-inject in the same generation had the same hole: the
      stale key could overwrite the new one, leaving one unowned sheet.
      Resolve now discards and removes the sheet when the rule is gone,
      disposed, generation-stale, or when a newer key already owns the id.
      `tests/web-contents-css.test.ts` pins both races with a deferred insert.
      No `AD_ENDPOINTS` or page-API change.

### Wave 243 — Outcome receipts carry the normalized route
- [x] `fix(interceptor): normalize the outcome route` — the outbound outcome
      envelope wrote the raw request URL, query string included, while the
      inbound miss envelope writes a normalized pathname. Route-keyed joins
      could not match a suppression to its miss, and arbitrary query data
      (session ids, emails) reached `outcomes.jsonl` unconditionally and the
      outbound relay when enabled. The writer now stores
      `normalizeRoute(new URL(url).pathname)` and keeps the raw value only if
      the URL cannot be parsed. `tests/interceptor-extra.test.ts` pins the
      path with a secret query. No `AD_ENDPOINTS` or page-API change.

### Wave 244 — Feed sync reads the profile it writes to
- [x] `fix(cli): read feed settings from --dir` — `feed-sync` built the child
      environment from `loadConfig()` (the ambient profile) even when `--dir`
      named another config, and never forwarded `feed.publicKey` at all. On a
      stock install with the production trust root already in `config.json`,
      the command exited 2 without reading the manifest; a non-ambient profile
      silently ran with the ambient `killSwitch`, `previousPublicKey` and
      `maxRules` (observed: target cap 5 truncated to 1, target
      `killSwitch:false` reported `kill-switch` and applied nothing). Settings
      now resolve from `<dir>/config.json`, falling back to the ambient
      profile only when it is absent; precedence stays
      `--key` > `FEED_PUBLIC_KEY` > config. `tests/cli.test.ts` pins the
      config-only key and the divergent maxRules. No `AD_ENDPOINTS` or
      page-API change.

### Wave 245 — Verify service follows live config
- [x] `fix(bootstrap): start and stop verify on reload` — `verify.enabled` was
      read once when the service was constructed. Disabling it left the
      loopback server and its token serving `/report` and `/export` until
      quit; enabling it started nothing until restart, even though the same
      watcher already hot-reloads the verifier's timeouts and routes. Boot and
      reload now share an idempotent sync: disable closes the handle, enable
      starts it, and a bind that resolves after the user disabled it closes
      itself. `tests/verify-service-reload.test.ts` mocks the service and pins
      both directions. No `AD_ENDPOINTS` or page-API change.

### Wave 246 — Feed credits only the rules it added
- [x] `fix(interceptor): exclude static rules from feed attribution` — the
      provenance test was `source.startsWith('feed') && endpoints.includes(
      pattern)`. The registry is always seeded with the shipped endpoints, so
      that was true for every static rule once any feed delta was active:
      every shipped `/api/ad/*` block was written as a `suppressed:true`
      outcome for the feed heal, saturating `suppressionRate` and crowding the
      relay batch with blocks the feed never added. Static
      `AD_ENDPOINTS`/`TRACKING_ENDPOINTS` patterns are now excluded; a
      feed-added route still reports. `tests/interceptor-extra.test.ts` pins a
      shipped block (no envelope) followed by a feed-only block (one).
      No `AD_ENDPOINTS` or page-API change.

### Wave 247 — Relay logs survive a torn tail
- [x] `fix(logs): re-establish the line before appending` — `MissLog.append`
      and `OutcomeLog.append` wrote at EOF without checking for a crash-torn
      tail, so the first miss or outcome after an unclean exit fused into the
      corrupt fragment. Every reader skips that fused line, and the relay's
      positional reslice then removed it from disk, so one corroboration
      envelope per crash vanished from both the POST and the file. Wave 211
      fixed exactly this for `block-log.jsonl` and left these two logs behind.
      Both now use the same `truncatedTail()` boundary guard, so appends stay
      parseable without rotating or rewriting valid history.
      `tests/log-stores.test.ts` pins a miss and an outcome appended after a
      truncated line. No `AD_ENDPOINTS` or page-API change.

### Wave 248 — DOM probe can actually pass
- [x] `fix(dom): match the probe canary` — `buildDomProbeScript()` tags its
      light and shadow canaries `data-ad-surface="far-canary"` and reports
      `pass` only when both disappear. Wave 59 replaced the generic
      `[data-ad-surface]` selector with exact surface values from
      `AD_CSS_SELECTORS`, so no shipped selector matched the canary and the
      published self-check returned `pass:false` against a healthy armor
      forever. The remover now appends the canary selector to its match list,
      leaving `var selectors` (and per-surface scoping) untouched. New
      `tests/dom-probe.test.ts` executes the real remover and probe in jsdom
      for the full surface set and a single-surface subset, and pins that a
      missing armor still fails. No `AD_ENDPOINTS` or page-API change.

### Wave 249 — Counter sees late ad attributes
- [x] `fix(dashboard): observe late attribute changes` — the panel's
      "hidden in page" counter watched only `childList`, so a node inserted
      neutral and then given `data-ad-surface` or an ad class was never
      counted: the footer reported `0 hidden in page` while the shield was
      hiding that node. The DOM remover fixed the same case for its own
      observer in Wave 147; the counter kept `observer.observe(...,
      { childList: true, subtree: true })`. It now also observes
      `class`/`data-ad-surface` attribute changes and counts the mutated
      target, with the existing `WeakSet` keeping re-tags and re-adds
      single-count. `tests/dashboard-client.test.ts` pins a late
      `data-ad-surface` and a late class. No `AD_ENDPOINTS` or page-API change.

### Wave 250 — Promotions follow the live registry
- [x] `fix(promotion): prune promotions the registry lost` — `shield-state.json`
      kept a `promoted` entry forever. When the boot heal rolled a promoted
      endpoint out of `rules.json` after `control-not-reached`, or feed
      retirement removed it, `tick()` still skipped it at `isPromoted`,
      `promotedCount()` kept charging it against `maxPromotedRules`, and the
      route could never be auto-healed again; only deleting the state file
      recovered it. Each stale entry also permanently consumed a quota slot,
      so enough drift stopped promotion for unrelated candidates too.
      `ShieldStateStore.reconcilePromotions()` now drops entries whose route is
      absent from the live registry at the start of every tick; a still-live
      promotion is kept. Candidates are minted from raw miss paths, so the
      membership check runs the same `matchableRoute` decode that
      `synthesizeDelta` applies, or an encoded id such as
      `route:/api/ad/%41lpha` would be pruned from `/api/ad/Alpha` and
      re-promoted (or quarantined) on the next tick.
      `tests/promotion.test.ts` pins both directions and the encoded-id case.
      No `AD_ENDPOINTS` or page-API change.

### Wave 251 — CSS reloads cannot overlap
- [x] `fix(css): serialize live config reloads` — `updateConfig` removed the
      current sheet keys and then re-inserted its own set with no guard
      against a second reload starting mid-flight. Two `fs.watch` events for
      one save were enough: both passes removed the old key, cleared the map,
      and inserted a full set, so the document kept one unowned
      `display:none!important` sheet per surface while the map only tracked
      the other set. A user disabling a surface kept it hidden until the next
      page load. Reloads now run through a promise queue, each pass using the
      latest config, and `deactivate` waits for an in-flight pass before
      withdrawing. `tests/css-injector-extra.test.ts` overlaps two reloads and
      asserts the live-sheet count equals the enabled surface count (RED:
      16 sheets for 8 surfaces). No `AD_ENDPOINTS` or page-API change.

### Wave 252 — Identical republishes keep last-good
- [x] `fix(feed): keep last-good snapshot on no-op apply` — the sync rotated
      `feed-rules.last-good.json` on every apply, but the daily publisher
      re-emits byte-identical rules under a fresh run number. One bad publish
      plus its next-day republish left last-good holding the bad rules, so the
      operator's `rollbackTo` restored them and reported `rolled-back`. The
      snapshot now rotates only when the rules themselves change (endpoints,
      hosts, selectors), while `feed-state.json` still advances its version.
      `tests/feed.test.ts` replays good → bad → identical republish → rollback
      and asserts last-good and the restored rules stay on the good feed (RED:
      last-good became `['/api/ad/bad']`). No `AD_ENDPOINTS` or page-API change.

### Wave 253 — Hosted CSS fallback follows live config
- [x] `fix(css): apply hosted fallback on reload` — `WebContentsCssTarget`
      captured `cssFallbackHosted` in a readonly constructor field and the
      reload handler never re-scoped it, so the hosted workspace kept — or
      kept lacking — the CSS fallback until the app restarted, contradicting
      the documented live-reload behavior in both directions. The gate is now
      mutable behind `setAllowHosted()`, `ElectronHook.updateConfig` applies
      the reloaded value before the queued CSS reapply runs, and construction
      uses the injected config instead of a second disk read.
      `tests/bootstrap-extra.test.ts` saves the flag through the real watcher
      against a hosted `webContents` and asserts sheets go from zero to one
      (RED: `expected 0 to be greater than 0`). No `AD_ENDPOINTS` or page-API
      change.

### Wave 254 — Healed misses are not replay false positives
- [x] `fix(replay): skip unblocked ad-shaped captures` — `replay()` bucketed
      every entry with `blocked:false` and no `endpoint` as a control, but the
      interceptor writes exactly that shape to `miss-log.jsonl` for an
      ad-shaped request the rules missed, and discovery proposes it as a
      candidate. A capture older than a feed heal or promotion was therefore
      scored against the healed registry: the now-blocked route became a
      `falsePositives` entry and a working shield reported
      `precision:0.5, pass:false, exit 1`. Replay now skips those entries
      using the same `classifyRoute().candidate || isAdRoute()` predicate the
      interceptor used. `tests/replay.test.ts` pins the healed-miss capture and
      a real control (RED: `controls: 2` vs `1`). No `AD_ENDPOINTS` or
      page-API change.

### Wave 255 — Empty install ids cannot collide
- [x] `fix(install): regenerate an empty install id` — `getInstallId()` returned
      the trimmed contents of `install-id` whenever the file existed, so a
      zero-byte file left by a crash or a failed first write yielded `''`, and
      `hashedInstallId()` then hashed the same `:salt` for every affected
      machine. Their miss-log cohorts collapsed together and the file was
      never repaired. An empty or whitespace-only file now falls through to
      generation and is rewritten. `tests/proof-modules.test.ts` covers both
      shapes (RED: `expected '' to match /^[0-9a-f]{32}$/`). No `AD_ENDPOINTS`
      or page-API change.

### Wave 256 — Capture cap prunes every out-of-range segment
- [x] `fix(capture): prune segments by directory scan` — `enforceCap()` removed
      `${base}.${maxFiles+1}` through `${base}.${maxFiles+5}`, a fixed window
      that never touched the boundary segment at exactly `maxFiles`. A `.1`
      inherited from an earlier `maxFiles >= 2` run therefore survived every
      rotation at `maxFiles: 1` (2 segments kept for a cap of 1), and lowering
      20 → 5 left `.11`–`.19` forever — up to ~112 MB retained against a 40 MB
      cap, contradicting the setting a user changed to stop retaining traffic.
      Pruning now scans the capture directory and removes every numeric
      segment index `>= maxFiles`, keeping the valid `1..maxFiles-1` ring.
      `tests/shadow-capture.test.ts` pins the inherited `.1` and the 20 → 5
      case (RED: `['capture.jsonl.1']` and `[11..19]` retained), plus a
      non-segment guard: only decimal suffixes are pruned, so `1e2`, `0x10`
      and `+7` files in a user-chosen capture dir survive (RED: three foreign
      files deleted). No `AD_ENDPOINTS` or page-API change.

### Wave 257 — Baseline ad nodes are counted on install
- [x] `fix(dashboard): count existing ad nodes on install` — the shield footer
      counter started at `0` on a fresh install and only counted nodes the
      `MutationObserver` reported afterwards. The client is injected on
      `did-finish-load` into an already-loaded document, so ads present before
      the observer existed were never counted: pages whose ads all pre-date
      injection showed `0 hidden in page` for the session. A fresh install now
      scans the document once after wiring the observer; a preserve re-mount
      keeps its carried total and does not rescan, so nothing double-counts.
      `tests/dashboard-client-extra.test.ts` seeds an ad node before install
      and asserts the footer reads `1` (RED: `expected '0 hidden in page' to
      contain '1'`). No `AD_ENDPOINTS` or page-API change.

### Wave 258 — Only the sentinel owner clears crash state
- [x] `fix(crash): only the owner clears the sentinel` — `markCleanExit()`
      deleted the sentinel and zeroed the crash counter unconditionally, but
      the sentinel is pid-owned: the read path only consumes it after proving
      its pid is dead. `deactivate()` runs from `will-quit` in every process
      that ever activated, so a second instance or a slow-quitting previous
      launch erased a live launch's record. The crash that followed was never
      counted and the crash-loop guard never tripped. The clear now requires
      the sentinel's pid to equal `process.pid`; a launch that never wrote a
      sentinel no longer zeroes the counter, since it cannot prove ownership.
      `tests/crash-guard.test.ts` writes a live child's pid as the sentinel
      with `crash-count` 2 and asserts both survive a foreign clean exit (RED:
      `expected false to be true`). No `AD_ENDPOINTS` or page-API change.

### Wave 259 — Preview documents never receive the ads CSS
- [x] `fix(css): skip localhost previews outside the app session` — the CSS
      target selected documents by URL alone, and `localhost`/`127.0.0.1` is
      both the app UI origin and the origin of agent dev-server and HTML
      previews. With the default `cssFallback: true`, every previewed page in
      its own `freebuff-browser-*` partition received `HIDE_ALL_ADS_CSS`, whose
      substring selectors (`[class*="showcase"]`, `[class*="spotlight"]`, …)
      hide a previewed app's own sections and stop them receiving clicks. The
      target now takes the app's `defaultSession` and skips `APP_URL_PATTERN`
      documents whose session is a different one; no session means no guess,
      so the old behavior survives for callers that pass nothing.
      `tests/web-contents-css.test.ts` gives a UI tab the default session and a
      preview tab a separate one, then asserts only the UI tab is injected
      (RED: `expected "vi.fn()" to not be called at all, but actually been
      called 1 times`). No `AD_ENDPOINTS` or page-API change.

### Wave 260 — Script injection is session-scoped too
- [x] `fix(dom): keep the script target inside the app session` — the opt-in
      `domRemoval` rule and the dashboard client reach pages through
      `executeJavaScript`, which also selected by URL alone. A previewed dev
      server on localhost therefore received the DOM remover (rewriting the
      preview's own nodes) and the shield client. `WebContentsScriptTarget` now
      takes the app's `defaultSession` and skips `APP_URL_PATTERN` documents
      whose session is a different one; the hook passes the session to both the
      script target and `Dashboard.activate`. A caller that passes no session
      keeps the old behavior, so nothing is guessed.
      `tests/web-contents-script.test.ts` and `tests/dashboard.test.ts` give a
      UI tab the default session and a preview tab a separate one, then assert
      only the UI tab executes (RED: `expected "vi.fn()" to not be called at
      all, but actually been called 1 times`, both files). No `AD_ENDPOINTS` or
      page-API change.

### Wave 261 — A torn capture tail no longer breaks replay
- [x] `fix(capture): keep replay working after a torn tail` — `capture.jsonl`
      was the last JSONL writer without the crash-tail guard from Waves 211 and
      247: `record()` appended at EOF, so a crash mid-append fused the next
      record into the torn line. Both readers (`farbuff replay` and
      `farbuff discover`) then parsed the whole file up front, so one torn byte
      made the entire capture abort with `SyntaxError` and exit 1 — the exact
      artifact Shadow Replay exists to read after a crash. `record()` now
      re-establishes the line boundary first, and `readCaptureLines()` skips
      only malformed lines instead of throwing. `tests/shadow-capture.test.ts`
      seeds a torn tail and asserts the next record starts a parseable line
      (RED: `expected [ Array(1) ] to have a length of 2 but got 1`);
      `tests/cli-export.test.ts` replays a valid record followed by a torn tail
      (RED: `SyntaxError: Expected ',' or '}' after property value`). No
      `AD_ENDPOINTS` or page-API change.

### Wave 262 — Disabling autoHeal cancels an in-flight promotion
- [x] `fix(promotion): honour disable during the live gate` — `tick()` checked
      `enabled` only at entry, then applied the candidate, saved it, and awaited
      the live gate. A config reload that set `shield.autoHeal: false` while
      that await was pending was ignored: the rule was still promoted, synced
      into the live interceptor, persisted to `rules.json`, and marked promoted
      in `shield-state.json`, so it survived restarts with autoHeal off and
      consumed a `maxPromotedRules` slot. The post-gate path now re-checks
      `enabled`, rolls back the provisional apply, re-saves the known-good set,
      and reports `skipped` without quarantining (an opt-out is not evidence the
      rule is bad). `tests/promotion.test.ts` holds the live gate open, disables
      autoHeal, then releases it and asserts the rule is neither promoted nor
      persisted (RED: `expected 'promoted' not to be 'promoted'`). No
      `AD_ENDPOINTS` or page-API change.

### Wave 263 — v1 content routes keep their canonical surface
- [x] `fix(interceptor): resolve v1 content routes to their canonical twin` —
      the single `/api/v1/ads` prefix rule was classified from the prefix, so
      every v1 content call (`proposal`, `prefs`, `partner`, `invitation`,
      `intermission`, `billboard`) was reported and gated as `sponsorBreak` /
      `inventory` instead of its `/api/ad/*` twin's surface and stage. The
      default dashboard attributed every v1 block to the wrong bucket; the
      `minimal` preset still canceled the v1 twins of surfaces the user had
      disabled; and `showcase:false` let canonical proposal through only to
      block the v1 form. The broad prefix is now installed whenever any surface
      is on, and each v1 match resolves its surface, stage, miss gate, stats
      record and `isAdUrl` answer through the canonical path (`prefs` maps to
      `proposal-prefs`). `tests/v1-content-routes.test.ts` asserts the
      showcase/bid bucket, both gate directions, encoded paths, tracking
      parity, and the invitation twin (RED: `expected 'sponsorBreak' to be
      'showcase'`, `expected true to be false`, `expected false to be true`).
      No `AD_ENDPOINTS` or page-API change.

### Wave 264 — Config-dir failures no longer abort activation
- [x] `fix(config): fail open when the config dir is unusable` — `loadConfig()`
      materialized the first-run `config.json` and `watchConfig()` created the
      dir plus `fs.watch` outside any `try`, both inside `activate()`'s try. On
      the documented reset (`docs/INSTALLATION.md` deletes the config dir), a
      new profile, or `sudo farbuff` leaving a root-owned dir, an unwritable
      parent (`EACCES`/`EROFS`/`ENOSPC`) made `loadConfig` throw; on every boot,
      an exhausted Linux inotify limit made `fs.watch` throw. Either throw made
      `activate()` return `false`: no `webRequest` listener was installed, so
      ad blocking was off entirely, and `writeLoadReceipt()` never ran, so
      `check-runtime-load` reported `LOAD NOT CONFIRMED` despite a host launch.
      Both sites now fall back to the schema defaults (and a no-op unwatch),
      matching the read path's existing fail-open catch and the "never fail
      activation over a receipt" doctrine. `tests/config-defaults.test.ts`
      points the config dir at a regular-file parent and asserts `loadConfig`
      returns defaults and `watchConfig` returns a callable no-op (RED:
      `EEXIST: file already exists, mkdir`, `ENOTDIR: not a directory, mkdir`).
      No `AD_ENDPOINTS` or page-API change.

### Wave 265 — A failed disk rollback no longer swaps live rules
- [x] `fix(registry): persist a disk rollback before committing it` —
      `rollbackFromDisk()` assigned the recovered `rules.prev.json` set to
      `this.currentSet` and then wrote `rules.json` in place. If that write
      failed (`ENOSPC`/quota) or the process died mid-write, the method returned
      `null`, so its only caller (`verify.runOnBoot` on `control-not-reached`)
      skipped `syncPatterns()` and believed nothing had changed — while memory
      had already switched to the recovered set and `rules.json` was truncated.
      The session then kept blocking the rule the heal meant to remove, and the
      next boot's `load()` could not parse the file and silently dropped every
      saved rule instead of using the intact `rules.prev.json`; a later
      promotion would rotate the truncated file over the only good backup.
      The write now goes through `rules.json.tmp` + rename, memory commits
      only after it, and a failure cleans the temp file and leaves everything
      untouched. This is the unfinished half of the Wave 239 atomic `save()`.
      `tests/rule-registry.test.ts` fails the write mid-rollback and asserts
      the call returns `null`, memory and `rules.json` are unchanged, the next
      load still sees the newer rule, and no `.tmp` is left (RED: memory
      endpoint list lost the newer rule). No `AD_ENDPOINTS` or page-API change.

### Wave 266 — v1 blocks keep their real endpoint in reports
- [x] `fix(interceptor): record the resolved v1 endpoint` — Wave 263 resolved
      the `surface` and `stage` of a v1 content block through its canonical
      twin, but left `endpoint: pattern.pattern`, so every `/api/v1/ads/…`
      content block was recorded under the generic matcher key `/api/v1/ads`.
      The dashboard's Top endpoints then showed one `ads` row for `proposal`,
      `prefs`, `partner`, `policy`, and every other content route, and the
      Paper Trail JSON/CSV repeated `/api/v1/ads` in the endpoint column, so an
      export could not say which route was blocked. The resolved canonical path
      is now used for the result and for `recordBlock`; the bare `/api/v1/ads`
      prefix keeps its own key because there is no content route to resolve.
      `tests/v1-content-routes.test.ts` asserts the three canonical endpoint
      keys and `byEndpoint` counts plus the bare-prefix case (RED: received
      `['/api/v1/ads', '/api/v1/ads', '/api/v1/ads']`). No `AD_ENDPOINTS` or
      page-API change.

### Wave 267 — Redirect-cancelled ads are counted and logged
- [x] `fix(hook): record redirect blocks through the interceptor` — the
      redirect layer cancelled ad requests without ever calling
      `AdInterceptor.intercept`: `onHeadersReceived` cancelled a 3xx whose
      `Location` is an ad, and `onBeforeRedirect` only flagged the chain for the
      next hop, which `handleBeforeRequest` cancels before `intercept` runs.
      The ad was blocked, but the badge/header total, `blockedRequests`
      telemetry, `stats`, `block-log.jsonl`, the Paper Trail JSON/CSV, shadow
      capture, and outcome receipts all omitted it — and the promotion engine
      never saw the activity signal. Both redirect sites now call `intercept`
      on the resolved ad URL, so the block flows through the normal recording
      path (surface/stage/endpoint, stats, log, capture). The chain flag still
      suppresses the next hop, so it is recorded exactly once.
      `tests/electron-hook-extra.test.ts` asserts cancel + `blockCount`,
      `snapshot().total`, and one block-log entry for a 3xx, and asserts the
      `onBeforeRedirect` path records once while the next hop is cancelled
      (RED: `expected +0 to be 1` on both). No `AD_ENDPOINTS` or page-API
      change.

### Wave 268 — Saved rule snapshots receive shipped selector fixes
- [x] `fix(registry): rebase shipped selectors over a saved snapshot` —
      `loadEffectiveRegistry()` started from `rules.json` when it existed. A
      promotion writes a snapshot of the whole effective registry there, so the
      saved set froze the selectors of the release that wrote it. `apply()` only
      unions selectors, and `config/generated-rules.json` is an empty delta, so
      every later correction or addition in `AD_CSS_SELECTORS` was invisible to
      any install with a promotion snapshot: the pre-Wave-188 bare
      `[class*="sponsored-"]` kept hiding sponsored-task/run cards even when
      those surfaces were disabled, and new ad classes were never hidden.
      Loading now rebases the surfaces the shipped list knows onto the current
      shipped selectors (recomputing the hash) before the shipped/user/feed
      deltas are applied; saved endpoints, hosts, and extra surface keys are
      preserved, and a feed that dropped a selector stays dropped.
      `tests/per-surface-scoping.test.ts` loads a pre-scoping `rules.json`
      through `loadEffectiveRegistry` and asserts a disabled sponsored-task card
      is no longer matched while a proposal card still is (RED: `expected true
      to be false`). No `AD_ENDPOINTS` or page-API change.

### Wave 269 — Signed feeds cannot block first-party routes
- [x] `fix(feed): reject signed rules that collide with control routes` — the
      client verified the Ed25519 signature and the freshness/version/budget
      checks, then installed whatever the manifest contained. The publisher's
      `verifyDelta` rejects control-route and first-party-host rules, but
      `scripts/feed-sync.mjs` never applied that policy, so a compromised
      signing key (the threat model's explicit adversary) could make every
      client block `/api/config` and other `CORE_ROUTES`/`PROTECTED_ROUTES`, or
      install a first-party host rule. `feed-sync` now mirrors the publisher
      gate with `hasProtectedCollision()` and rejects first-party or
      path-bearing host rules before any file is written, so a refused manifest
      leaves `feed-rules.json`, `feed-state.json`, and the receipt untouched.
      `tests/feed.test.ts` signs a manifest carrying `/api/config` and one
      carrying `freebuff.com`, expects exit 1 with the specific reason, and
      asserts no rule/state file was materialized (RED: `expected +0 to be 1`).
      No `AD_ENDPOINTS` or page-API change.

### Wave 270 — Config export refuses linked aliases of the live config
- [x] `fix(cli): protect the live config from linked export destinations` —
      `config-export` guarded the live config with a set of resolved path
      strings, then wrote the destination in place. A destination that is a
      symlink or hard link to the live `config.json` resolves to a different
      name, so `protectedPaths.has(path.resolve(destination))` missed it and
      the export truncated the live file and stripped its `feed.publicKey` /
      `feed.previousPublicKey` while exiting 0 — the user's feed trust roots
      were silently destroyed by a backup path they thought was separate. The
      guard now also compares device/inode identity (`sameFile`) against every
      protected config, which catches symlinks and hard links. A missing
      destination (a fresh export path) still exports normally.
      `tests/cli-config-export.test.ts` points the live config at an external
      file through both a symlink and a hard link, expects exit 2, and asserts
      the external file is byte-identical afterward (RED: `expected +0 to be
      2`). No `AD_ENDPOINTS` or page-API change.

### Wave 271 — Redirected relays keep their queued envelopes
- [x] `fix(relay): refuse to follow submit redirects` — `submitMisses()` and
      `submitOutcomes()` POSTed the batch with the platform default redirect
      policy. Node rewrites a 301/302 POST into a bodiless GET, the redirect
      target answers 2xx, `res.ok` becomes true, and the client truncates the
      local `miss-log.jsonl`/`outcomes.jsonl` (and unlinks `.1`) as if the
      batch had been delivered. The queue was destroyed on every launch while
      the server received an empty GET, and the CLI printed
      `{"submitted":N,"status":200}` with exit 0, so the launcher's fail-open
      warning never fired. Triggers are ordinary endpoint hygiene (`http` to
      `https`, a moved domain, a CDN normalization); a 307/308 additionally
      re-POSTed the payload to the redirect host. Both fetches now set
      `redirect: 'error'`, so a redirect rejects, the CLI exits 1, and the log
      is left intact for the next run.
      `tests/outcome-report-extra.test.ts` and `tests/proof-modules.test.ts`
      start a real 127.0.0.1 server that 302s and assert the call rejects and
      the queue survives (RED: both promises resolved `{status:200}` instead of
      rejecting). No `AD_ENDPOINTS` or page-API change.

### Wave 272 — Replay reads the retained capture ring, not just the active file
- [x] `fix(capture): merge rotated segments when reading a capture` —
      `readCaptureLines()` read only `capture.jsonl`, while `ShadowCapture`
      rotates the live file into `capture.jsonl.1..N` (default 8 MiB per file,
      five files). Any ad or control older than the newest segment vanished
      from `farbuff replay` and `farbuff discover`. Replay then scored the
      remaining sliver: a rotated-out ad contributed nothing to `ads`, zero ads
      forces `recall = 1`, and the report returned `pass: true` with exit 0
      even though the only evidence of the regression was sitting in
      `capture.jsonl.1`. The retained ring (up to ~40 MB) was mostly unread,
      and discovery could never propose candidates whose hits were older than
      the active file. The reader now enumerates numeric segments, reads them
      oldest-first (highest index is oldest), then the active file, skipping
      malformed lines per segment as before. Legacy `miss-log`/`outcome-log`
      readers already merge their rotated segment; capture now matches them.
      `tests/shadow-capture.test.ts` seeds `.2`, `.1`, and the active file and
      asserts oldest-first order; `tests/replay.test.ts` seeds a rotated ad for
      an unblocked route and asserts replay exits 1 with the miss (RED: reader
      returned `[3]` instead of `[1,2,3]`, replay exited 0). No `AD_ENDPOINTS`
      or page-API change.

### Wave 273 — Logs drop query strings before they hit disk
- [x] `fix(logger): redact URL query and fragment from log lines` — `Logger`
      wrote the fully formatted line to the console and to `extension.log`
      verbatim, so every ad/tracking URL kept its query string. At debug level
      `AdInterceptor` logs `Blocked ad request: <url>` and `Allowed tracking
      request: <url>`, and the Electron hook logs the raw `url` on an
      interception failure; request-scoped session ids, visitor/email
      parameters, and tokens therefore persisted to
      `~/.config/freebuff-ads-remover/extension.log` and to `launch.log`
      (`scripts/launch-freebuff.sh` tees console output). The issue template
      asks users to attach `extension.log`, and the PR template forbids
      sensitive data in logs. The line is now redacted through `new URL()` to
      `origin + pathname` for every `http(s)` URL, matching
      `ShadowCapture.scrubPath` and the outcome envelope. Non-URL text and
      unparseable strings are untouched.
      `tests/logger-extra.test.ts` logs URL-bearing messages at debug level and
      asserts the file keeps the origin/path but contains neither the session
      value nor the email query parameter (RED: the file contained `SECRET`).
      No `AD_ENDPOINTS` or page-API change.

### Wave 274 — Delta gate rejects prefixes of baseline non-ad routes
- [x] `fix(audit): reject delta prefixes of baseline non-ad routes` — the
      `generated-rules` cross-check compared each delta endpoint to baseline
      non-ad routes by normalized equality, while the runtime matcher blocks
      by substring (`cu.includes(cp)`). A hand-edited delta of
      `/api/v1/cloud` therefore passed `audit:deltas` — and `farbuff gate` —
      and then blocked `/api/v1/cloud/skills`, `/history`, `/projects`, and the
      credentials route, all of which the baseline classifies as non-ads.
      Wave 156 added case/duplicate-slash normalization but still used
      equality, and the shared protected-route guard only knows
      `CORE_ROUTES`/`PROTECTED_ROUTES`, not the baseline. The cross-check now
      flags an endpoint when it is a substring of a baseline non-ad route,
      mirroring the runtime. Exact and normalized variants still match.
      `tests/audit-delta-check.test.ts` seeds a baseline with
      `/api/v1/cloud/skills` and a delta of `/api/v1/cloud` (RED:
      `expected [] to include '…'`). No `AD_ENDPOINTS` or page-API change.

### Wave 275 — Ghost Mode arms its IPC guard before the host registers handlers
- [x] `fix(ghost): prearm the IPC guard at module load` — the packaged loader
      requires `dist/bootstrap.js` at the top of `electron/main.cjs`, but the
      Ghost runtime was constructed and activated inside `app.whenReady()`.
      The rest of `main.cjs` finishes first, registering every `ipcMain.on` /
      `ipcMain.handle` handler on the original object; `wrapIpcMain` only
      patches methods for future registrations and cannot reach listeners
      Electron already holds. Every host IPC payload therefore crossed
      unscrubbed while Ghost Mode reported `active: true` — a silent privacy
      failure, not a crash. `GhostRuntime.prearm(ipc)` now installs the guard
      synchronously at module tail, before `main.cjs` resumes. The rule
      resolver returns an empty rule set while disabled, so an opt-out install
      is a pass-through, and `updateConfig` no longer uninstalls on disable:
      a later enable reaches handlers registered while Ghost was off. A new
      `tests/ghost-ipc-arming.test.ts` loads the real `bootstrap.js` with a
      non-resolving `whenReady`, registers a host handler, and asserts the
      nested `ctx.slotId` is redacted; a second case prearms disabled, enables,
      disables, and checks the payload at each step (RED: `rt.prearm is not a
      function`, payload arrived as `SECRET`). `tests/ghost-extra.test.ts`
      updates the disable assertion from "uninstalled" to "installed but
      pass-through", which is the new contract.

### Wave 276 — Launch lock moves out of the predictable /tmp name
- [x] `fix(launcher): keep the launch lock in a per-user directory` — the
      launcher serialized extract/patch through
      `exec 9>"${TMPDIR:-/tmp}/freebuff-ads-remover-$UID.lock"`. That name is
      predictable and lives directly in world-writable `/tmp`, so another
      local user could pre-create it as a directory — `exec 9>` then fails,
      and `set -e` kills every launch before extraction — or as a symlink, in
      which case the truncating open destroys whatever victim-owned file it
      points at. The launcher already documents this exact threat for its
      extract root, but reintroduced it for the lock. The lock now lives at
      `${XDG_RUNTIME_DIR:-$HOME/.cache}/freebuff-ads-remover/launch.lock`,
      a per-user directory the attacker cannot write to, created with
      `mkdir -p` before the open. `flock -w 120` behavior and the
      120-second contention message are unchanged.
      `tests/launcher-env.test.ts` pre-creates the old predictable name as a
      directory, sets `TMPDIR` to that directory like the old fallback, runs
      the real `main`, and asserts the launch log does not contain
      `Is a directory` and does reach the app-discovery failure (RED: the log
      contained `Is a directory`). No `AD_ENDPOINTS` or page-API change.

### Wave 277 — Live proof rejects future-dated receipts
- [x] `fix(proof): bound the live-receipt age on both ends` — the publisher
      and the ledger gate share `isFreshReceipt()`, which checked only
      `age <= RECEIPT_MAX_AGE_MS`. A future `at` produces a negative age, so
      it satisfied the upper bound forever: `pick-live-receipt` published a
      receipt dated 2099 to the public live-proof page and exited 0, while
      `release-gate` rejected the same file with "live receipt timestamp is in
      the future". Publishing a forever-fresh proof defeats the page's whole
      purpose, and the existing XSS test had been relying on a 2099 fixture and
      quietly documenting the bug. `isFreshReceipt` now also requires
      `age >= -RECEIPT_MAX_FUTURE_MS`, a 5-minute skew allowance matching
      `release-gate` and `check-runtime-load`.
      `tests/pick-live-receipt.test.ts` publishes a receipt dated 30 days ahead
      and expects exit 1 with no output file (RED: exit 0 and a published
      page); the XSS fixture now uses a current timestamp so it still exercises
      HTML escaping. No `AD_ENDPOINTS` or page-API change.

### Wave 278 — Dashboard groups proposal ids under one route
- [x] `fix(dashboard): roll proposal resource ids into one endpoint row` — the
      v1 prefix matcher records the resolved route, so
      `/api/v1/ads/proposal/<opaque-id>` becomes a `byEndpoint` key of its own.
      The dashboard's Top endpoints panel then rendered one row per proposal
      with the opaque id as the name (the label is the last path segment), and
      six proposal hits could fill the top-six list and hide the routes that
      actually repeat. `endpointRoute()` now collapses
      `/api/ad/proposal/<rest>` onto `/api/ad/proposal`; `renderEndpoints`
      sums counts per collapsed route before sorting and truncating, and
      `endpointLabel` labels the collapsed route. Recording, block logs, and
      outcome receipts are unchanged. `tests/dashboard-endpoints.test.ts`
      feeds one bare proposal count plus two ids (1 + 1 + 2) and expects a
      single `proposal` row with `4` (RED: three rows). No `AD_ENDPOINTS` or
      page-API change.

### Wave 279 — Verifier absorbs debugger rejections instead of crashing
- [x] `fix(verify): catch rejected debugger commands` — `RuntimeVerifier`
      documents "the host app is never crashed", but all three CDP calls were
      fire-and-forget: `void dbg.sendCommand('Network.enable')`,
      `'Runtime.enable'`, and the probe's `'Runtime.evaluate'`. Electron's
      `sendCommand()` returns a promise that rejects when the target closes or
      DevTools detaches the debugger after `attach()`, and the surrounding
      `try/catch` only covers the synchronous `attach` call. Node 22 terminates
      on an unhandled rejection, so a window closing mid-probe killed the
      Electron main process before `deactivate()`; the crash guard then left
      `running.sentinel`, and three such exits disabled ad blocking entirely.
      With a host-installed handler the probe still never resolved and burned
      the full 30 s timeout. Each command now ends in `.catch(() => {})`, so a
      mid-probe close lands in the existing transient `timeout` path that
      `PromotionEngine` already treats as retryable.
      `tests/runtime-verifier-extra.test.ts` uses a debugger whose every
      `sendCommand` rejects, collects `unhandledRejection` events, and asserts
      the run resolves `pass:false`, `reason:'timeout'` with zero escaped
      rejections (RED: three rejections observed). No `AD_ENDPOINTS` or
      page-API change.

### Wave 280 — Promotion persists only after the live gate passes
- [x] `fix(promote): persist the pre-gate snapshot, not the candidate` —
      `PromotionEngine.tick()` applied the candidate to the registry and called
      `registry.save(configDir)` **before** awaiting the live verification
      gate. A quit or crash while that gate was in flight therefore left the
      unverified rule in `rules.json`, and it was loaded on the next launch as
      a normal promoted rule: `reconcile`/`quarantine` only see in-memory
      candidates, so nothing could ever clean it up, and it kept blocking
      (or breaking) routes on evidence that never passed. The pre-gate write
      now saves the **current, pre-promotion** set — the known-good snapshot —
      and the promoted set is written only after `livePass`. The rollback
      branch drops its redundant write (disk already holds the pre-promotion
      set), the disable-mid-gate branch drops its write for the same reason,
      and the `rollbackOnFailure: false` path now persists the deliberately
      kept rule, since nothing is written before the gate. On a passing gate
      the normal save rotates the known-good set into `rules.prev.json`.
      `tests/promotion.test.ts` holds the live gate open, asserts
      `RuleRegistry.load(tmp)` has no unverified endpoint, then releases the
      gate and asserts the promotion is persisted (RED: the endpoint was
      already on disk). No `AD_ENDPOINTS` or page-API change.

### Wave 281 — A retired DOM remover cannot arm from a pending DOMContentLoaded
- [x] `fix(dom): drop the deferred start when a remover is torn down` —
      `buildDomRemoverScript()` injects its guard while the page may still be
      parsing. In that case it defers arming to a one-shot `DOMContentLoaded`
      listener. That listener was registered outside `start()` and never pushed
      into `teardownFns`, so `teardown()` could not remove it. One config save
      produces two `fs.watch` events (Wave 251): pass 1 injects a remover
      mid-parse, pass 2 tears the pending instance down and re-injects. When
      parsing then finished, the retired instance still called `start()`,
      installed untracked observers, listeners, and history patches, and kept
      removing nodes with the **old** selector set after the config reload or
      disable — a stale instance acting against the user's newer choice. The
      deferred listener is now pushed into `teardownFns` (the same cleanup list
      already used for the load/popstate handlers), so `teardown()` removes it
      before `start()` ever runs.
      `tests/dom-remover-runtime.test.ts` forces `readyState:'loading'`, arms
      an old-selector instance, tears it down, arms a new one, then dispatches
      `DOMContentLoaded`; it asserts the retired instance never ran and that
      only the new selector is removed (RED: `first.stats.passes` was 2). It
      also tears the new instance down and asserts the old selector is left
      alone. No `AD_ENDPOINTS` or page-API change.

### Wave 282 — Config hot reload follows a symlinked config.json
- [x] `fix(config): watch the symlink target's directory too` — `watchConfig()`
      watched only `getConfigDir(profileId)` and accepted only the literal
      filename `config.json`. When `config.json` is a symlink to a file in
      another directory (the normal dotfiles-manager layout), writing through
      the link lands on the target inode in the target's directory. Inotify
      reports the event there, so the watch on the config dir never fired and
      live reload silently stopped working while the README and dashboard both
      promise it. The watcher now resolves `realpathSync(configPath)`, watches
      the real target directory as well, and accepts either the link name or
      the target basename; both watchers close together. A missing link target
      leaves the original single-directory watch, which is still where
      `loadConfig` materializes a default file.
      `tests/config-profile-watch.test.ts` points `config.json` at a file in a
      separate temp dir, edits it through the link, and expects the callback to
      see the new `logLevel` (RED: `expected [] to include 'debug'`). No
      `AD_ENDPOINTS` or page-API change.

### Wave 283 — A CSS insert that lands before load is withdrawn, not orphaned
- [x] `fix(css): withdraw tracked sheets before a load re-inject` —
      `WebContentsCssTarget` re-injects its stored rules on `did-finish-load`
      after bumping the document generation and calling `state.keys.clear()`.
      When `insertCSS()` resolved *before* the load event, the key was already
      in `state.keys`, so clearing the map forgot it without calling
      `removeInsertedCSS`. The finished document then held the original sheet
      and the freshly re-injected copy. `CssInjector.reapply` (master toggle,
      `cssFallback`, per-surface disable) only withdraws tracked keys, so the
      orphan kept hiding ads until the next navigation, contradicting the
      documented behavior that disabling the shield or one surface takes effect
      live. The adjacent ordering (load first, insert later) was already
      handled by Wave 242; this is the reverse race. Each tracked key is now
      withdrawn before the map clears; a rejection from a navigated-away
      document is already swallowed by the same pattern used elsewhere.
      `tests/web-contents-css.test.ts` keeps a real live-key set, injects,
      lets the insert settle, emits `did-finish-load`, and asserts one live
      sheet that `removeCSS` can still withdraw (RED: two live sheets, one
      tracked). No `AD_ENDPOINTS` or page-API change.

### Wave 284 — shield-state.json survives a failed write
- [x] `fix(state): commit shield-state through a temp file` —
      `ShieldStateStore.writeNow()` wrote `shield-state.json` in place with
      `writeFileSync`, which opens the target with `'w'` and truncates before
      writing. On a full disk (`ENOSPC`), a quota error, or process death
      between truncate and write, the only copy of the promotion, quarantine,
      and launch-observation state was left empty; `load()` silently treats
      that as a fresh install. The result: promoted routes vanished from the
      counter while still blocking, quarantines that had failed the live gate
      could be re-verified and re-promoted, and `maxPromotedRules` reset,
      bypassing the cap. `writeNow()` now writes a sibling `.tmp` and renames
      it over the target, unlinking the temp file on failure. Wave 239/Wave 265
      made `rules.json` atomic; this is the other persisted file in the same
      subsystem and was never converted.
      `tests/shield-state-extra.test.ts` seeds a promotion and a quarantine,
      simulates Node's failed truncate-then-write (`ENOSPC`), and reloads from
      disk; it expects both records to survive and no `.tmp` left behind (RED:
      `promotedCount()` was 0). No `AD_ENDPOINTS` or page-API change.

### Wave 285 — session-created reads the session Electron actually passes
- [x] `fix(hook): take the session-created Session as the first argument` —
      `ElectronHook` registered `app.on('session-created', (_event, session) =>
      hookSession(session))`. Electron emits that event with **only** the
      `Session` — the docs and `EmitWithoutEvent` in the main process source
      show no event argument, unlike `web-contents-created`. The handler
      therefore called `hookSession(undefined)`, which returns immediately, so
      every session created after activation was silently dropped. Sessions
      reachable only through this event (service-worker, `net.request`,
      utility-process, or a dynamically created partition with no webContents)
      never received the wildcard `onBeforeRequest` listener, and their ad
      requests went through unblocked. This also made the ROADMAP claim that
      `session-created` sessions are hooked false. The handler now reads the
      Session as its first parameter. Three tests encoded the stale
      two-argument shape (`section2-network-truth`, `electron-hook`,
      `electron-hook-extra`); they now emit the real one-argument contract, and
      `section2-network-truth` is the RED before the source change (`Number of
      calls: 0`). No new test file; the corrected contract test is the
      regression. No `AD_ENDPOINTS` or page-API change.

### Wave 286 — A re-injected dashboard keeps exporting live data
- [x] `fix(dashboard): share the newest snapshot across page closures` — the
      page client stores the snapshot in a closure-local `let latest`, and
      `install()` adopts an existing host without re-wiring its export
      listeners. A config hot-reload or `did-finish-load` re-runs the stored
      injection in the same document: the new closure adopts the host, but the
      Export buttons still call the first closure's `downloadLog`, which reads
      its own `latest`, frozen at the pre-re-injection snapshot (or `null`).
      The badge and panel keep updating because the new closure's `update()`
      drives them, so the defect is silent: the Paper Trail export omits every
      block after the re-injection, and produces no download at all if no push
      landed before it. `latest` now lives on the shared `ShieldState`, so
      `update()` in any closure feeds whichever listener fires, and `unmount()`
      clears it with the state. `tests/dashboard-export.test.ts` evaluates the
      client a second time in the same document, updates both closures, and
      clicks Export; it expects `B`, not `A` (RED: `expected 'A' to be 'B'`).
      No `AD_ENDPOINTS` or page-API change.

### Wave 287 — The launcher finds the AppImages Freebuff actually ships
- [x] `feat(launcher): find versioned Freebuff AppImages` — Freebuff 0.0.208
      ships `Freebuff-0.0.208-linux-x86_64.AppImage`, while the download site
      also hands out cache-busted names such as `Freebuff-b56atg.AppImage`.
      `find_appimage` only knew four fixed paths, so both new files produced
      "Freebuff Desktop not found" unless the user renamed them by hand. It now
      also scans `~/Applications`, `~/Downloads` and `~/.local/bin` for
      `Freebuff*.AppImage`, keeps the highest filename version (falling back to
      mtime when a name carries no version), and honors an explicit
      `FREEBUFF_APPIMAGE` override. A non-ELF file with the right name is still
      rejected. `tests/launcher-find-appimage.test.ts` is the RED: the versioned,
      hashed, newest-version and override cases all fail before the change.
      No `AD_ENDPOINTS` or page-API change.

### Wave 288 — The downloader picks the AppImage this machine can run
- [x] `fix(fetch): select the arch-matched AppImage` — 0.0.208 is the first
      release with both `x86_64` and `arm64` Linux AppImages, but
      `resolveRelease` always preferred the `x86_64` asset and always read the
      `-linux-x64.yml` sha512 manifest. On an arm64 host that downloaded a
      binary the machine cannot run and then failed the hash check against the
      wrong manifest. Asset and manifest selection now follow `process.arch`:
      a host with no matching AppImage fails with a clear error instead of
      downloading the other architecture, while an unlabelled AppImage remains
      eligible. `tests/fetch-latest-appimage.test.ts` is the RED for the x64,
      arm64, wrong-arch-only, unlabelled and manifest cases.
      No `AD_ENDPOINTS` or page-API change.

### Wave 289 — 1.28.0 ships Freebuff 0.0.208 support
- [x] `release: 1.28.0 for Freebuff 0.0.208` — 0.0.208 adds two non-ad
      control routes (`/api/hosted-workspace/`,
      `/api/v1/cloud/account-instructions`); the baseline tracks both and the
      corpus manifest moves to 0.0.208 without changing the 40 ad entries. A
      fresh live-e2e run boots the new AppImage with all 42 probes passing and
      `loadConfirmed: true`, so the cut is minor: the payload changed while the
      artifact hash stayed the same. Waves 287 and 288 carry the discovery and
      architecture fixes. No `AD_ENDPOINTS` change.

### Wave 290 — The release page tells you where the files actually are
- [x] `fix(release): point install steps at the extracted tree` — the tarball
      is packed flat (`tar -cf - .` from the staging dir), so extracting it
      writes `package.json` and friends into the current directory. The
      release body still said `cd release`, which fails on a clean machine.
      The published v1.28.0 notes are corrected, and the workflow template now
      creates and enters `freebuff-ads-remover` explicitly.
      `tests/release-install-instructions.test.ts` is the RED guard against a
      `cd` target the install block never creates.

### Wave 291 — Merging a release bump publishes it
- [x] `fix(release): dispatch release after pushing the tag` — `release-tag.yml`
      creates the version tag with `GITHUB_TOKEN`, and GitHub suppresses
      workflow runs caused by that token, so `release.yml` never fired and the
      tag landed with no GitHub release. v1.28.0 needed a manual
      `workflow_dispatch`. The tag job now starts `release.yml` at the tag ref
      with the tag input; the token gains `actions: write`. A rerun also
      dispatches when the tag exists but the release does not, so a failed
      first dispatch is recoverable. `tests/release-tag-dispatch.test.ts` is
      the RED for the permission, the release-gated dispatch, the tag
      argument and the tag ref.

### Wave 292 — The release proves what it actually serves
- [x] `fix(release): verify the published assets` — the publish job verified
      the local tarball before upload, but nothing checked the bytes a user
      downloads; an upload can drop or truncate an asset after the local gate
      passed. The job now downloads its own release by tag, asserts all five
      assets exist and are non-empty, checks `SHA256SUMS`, and re-runs
      `cosign verify-blob` against the downloaded certificate and signature.
      `tests/release-published-assets.test.ts` is the RED for the ordering,
      the download, and both checks.

### Wave 293 — The release page names the payload it supports
- [x] `feat(release): show the supported Freebuff version` — a release exists
      to serve one Freebuff payload, but the page never said which. The release
      job resolves the payload from the same `scripts/payload-version.mjs`
      source the artifact check uses and prints
      `Supports Freebuff <version>` in the body. The tag, package version and
      payload can now be read from the release page alone.
      `tests/release-payload-version.test.ts` is the RED for the resolution
      order and the body reference.

### Wave 294 — The CSS fallback hides every ad class 0.0.208 ships
- [x] `fix(css): hide remaining 0.0.208 ad classes` — the endpoint audit read
      `47/58` CSS ad classes on 0.0.208. The eleven misses were real ad chrome:
      the `.ad-cta` / `.ad-cta-button` / `.ad-cta-primary` CTA rows,
      `.ad-favicon-initial`, `.ad-no-mark`, and the whole `.inline-link-ad*`
      unit. They are now covered with exact class names plus
      `[class*="inline-link-ad"]`. The CTA rules stay exact because
      `download-cta` contains the substring `ad-cta`; a substring rule would
      hide the download button. `tests/css-coverage-208.test.ts` is the RED for
      all eleven classes plus that control. Audit on the real 0.0.208 payload:
      `58/58 CSS ad classes covered`.

### Wave 295 — The CSS fallback is pinned in both directions
- [x] `test(css): snapshot the fallback and its controls` — a CSS fallback
      fails by leaking ads or by hiding real UI, and only the first direction
      had tests. `tests/hide-all-ads-css.test.ts` pins `HIDE_ALL_ADS_CSS` and
      the per-surface selector map as reviewed snapshots, so any selector edit
      shows in the diff, then proves six non-ad classes stay visible:
      `download-cta` (ends in `ad-cta`), `inline-link`, `cta-button`,
      `advertiser-name`, `sponsor-tier`, `thread-inline-link`.

### Wave 296 — Stored scripts survive a transient injection failure
- [x] `fix(shield): retry stored script injection` — a rejected
      `executeJavaScript` was one debug line and a silent loss: a "render
      frame was disposed" during a load race left the dashboard shield missing
      until the next navigation. Stored rules (initial install, preset swap,
      re-run after `did-finish-load`) now retry twice with linear backoff
      (150ms, 300ms) and log a warn naming the URL once the budget is spent.
      One-shot stats posts do not retry: the next dashboard tick re-sends them,
      so retrying would only add a warn line per second. Pending retry timers
      are `unref`'d and cleared on dispose. `tests/web-contents-script-retry.test.ts`
      is the RED for the transient, exhausted, dispose, and post cases.

### Wave 297 — Freebuff 0.0.209 ships with zero gaps
- [x] `release: 1.29.0 for Freebuff 0.0.209` — the audit on the new payload
      reports 15/15 ad routes blocked, 1/1 app selector, and 58/58 CSS ad
      classes, so no rule or selector changed. The baseline absorbs the three
      control routes the payload now declares
      (`/api/v1/cloud/account-instructions`, `/api/hosted-workspace/`,
      `/api/desktop-notifications/:param`). The corpus hash and
      `config/generated-rules.json` are unchanged, and
      `receipts/live-0.0.209.json` records 42 probes under the patched build.

### Wave 298 — The upstream heal guard stops failing on small deltas
- [x] `fix(ci): guard large files without breaking heals` — the inline
      Large-file guard ended every `while` iteration on
      `[ -f ] && [ size ] && echo`; under `set -e -o pipefail` a single small
      changed file made the loop return 1, so the step failed silently on
      every heal that actually produced a delta (three consecutive daily
      `upstream-proof` runs). It is now `scripts/check-large-files.mjs`, which
      walks porcelain paths, returns 0 for small files, and fails only on a
      file over 10 MiB. It reads `--porcelain=v1 -z --untracked-files=all`, so
      arrows, tabs and non-ASCII names survive and a file inside a brand-new
      untracked directory is still measured. `tests/large-file-guard.test.ts`
      is the RED: clean tree, small edit, untracked oversize, tracked oversize,
      nested untracked directory, arrow-named file, rename, and a check that
      the workflow runs the tested script.

### Wave 299 — ARCHITECTURE.md cannot drift from src/
- [x] `docs: keep architecture module map in sync` — the architecture doc still
      called `src/index.ts` the entry point and listed 9 of the 49 modules.
      The map now names every `src/*.ts` grouped by role, with the real entry
      (`src/bootstrap.ts`, `main` = `dist/bootstrap.js`). `docs-check.mjs` gains
      `architectureModuleFindings()`, which fails when a module is missing from
      the map or the map names a file that no longer exists.
      `tests/architecture-sync.test.ts` proves both directions and that the
      current checkout is clean.

### Wave 300 — A zero-delta heal no longer re-hashes the artifact
- [x] `fix(ci): stop heal churn on zero-delta runs` — the daily
      `upstream-proof` run rewrote `config/generated-rules.json`
      (`source: ci-healed:unknown` → `ci-healed:<version>`) and the baseline's
      `generatedAt` even when no rule changed. That moved the shipped
      artifact's sha256 and opened heal PRs that invalidated
      `release/last-cut.json`, the live receipt, and `live-proof/index.html`
      (the 0.0.209 run opened such a PR; it was closed). `scripts/lib/artifact-identity.mjs`
      now compares rule content and baseline routes/classifications while
      ignoring metadata, so the artifact and baseline stay byte-identical when
      only the clock or the source breadcrumb moved. `tests/artifact-identity.test.ts`
      covers the comparisons; `tests/self-heal-path.test.ts` proves a second
      heal is a no-op, an `unknown` source is not restamped, and `--existing`
      without `--out` still writes the artifact the receipt hashes. → Wave 300

### Wave 301 — A heal receipt also binds the corpus it verified
- [x] `fix(self-heal): rebind receipts when the corpus moves` — the receipt
      repair from Wave 300 compared only `artifactHash`, so a corpus refresh
      that left the rules byte-identical was treated as bound. The ledger
      requires every heal receipt matching the shipped artifact to carry the
      current `corpusHash`, so that stale receipt would fail after merge.
      `sameHealReceipt()` now compares the evidence a receipt binds
      (`payloadVersion`, `corpusHash`, `artifactHash`, `gate`, `domGaps`,
      `provenance`) and ignores the clock, build version and this run's delta;
      a no-op still leaves the receipt byte-identical.
      `tests/artifact-identity.test.ts` and `tests/self-heal-path.test.ts` pin
      the contract, including a corpus-only repair that is RED on the old
      artifact-only check.

### Wave 302 — Parallel tests stop poisoning the shared corpus
- [x] `fix(tests): give every heal its own corpus` — six test files healed
      fixtures against the committed `corpus/` and backed it up/restored it in
      `afterAll`. As parallel files, one file could restore another file's
      mutation, so a full `npm test` intermittently left `corpus/golden.jsonl`
      carrying a fixture route and `corpus/manifest.json` carrying a stale
      `freebuffVersion`. The next `runGate` then read that poisoned corpus and
      ~29 unrelated tests failed. `self-heal.mjs` and `loop-drill.mjs` now take
      `--corpus-dir` (and pass `--out`/`--manifest` to `update-corpus.mjs`) so
      each heal owns its baseline; the backup/restore scheme is deleted.
      `tests/self-heal-corpus-isolation.test.ts` pins it: a heal into a temp
      dir leaves the repo corpus byte-identical and still refreshes its own.

### Wave 303 — A genuine heal delta lands as one heal+release commit
- [x] `fix(upstream): assemble the heal release in one commit` — the daily
      upstream proof could heal a real delta into `config/generated-rules.json`
      and then open a heal-only PR. That PR could never merge: the ledger pins
      the live receipt, the release marker and the live-proof page to the
      shipped artifact hash, and a new artifact has no matching proof. The delta
      also changes the corpus ad count the landing page and README claim.
      `scripts/heal-release.mjs` now takes the live-e2e receipt produced
      against the healed artifact and writes the receipt, version bump,
      `release/last-cut.json`, live-proof page and corpus claims together, then
      asserts `evaluateReleaseCut` converges to a no-op so `release-cut` cannot
      bump twice. `upstream-proof.yml` uploads the healed tree, proves it in
      E2E, and opens one combined PR. `tests/heal-release.test.ts` builds a
      ledger-valid tree, shows the plain heal PR fails the ledger, and proves
      the assembler makes it pass.

### Wave 304 — A no-op heal run never opens a PR
- [x] `fix(upstream): gate the heal PR on the assembler status` — the
      `release` job ran whenever drift was detected, but `healRelease` returns
      `status: 'none'` once the `(payload, artifactHash)` pair is already
      recorded. The assembler exited 0, so the next step composed a body and
      `create-pull-request` opened a PR that shipped nothing while claiming a
      heal that never happened. The assembly step now parses
      `/tmp/heal-release.json`, rejects any status other than `cut`/`none`, and
      writes `status=<status>` to `$GITHUB_OUTPUT`; `Compose PR body` and
      `Open heal release PR` carry `if: steps.assemble.outputs.status == 'cut'`.
      A zero-delta run therefore succeeds without publishing. Covered by
      `opens a heal PR only when the assembler cut a release`, which slices
      both steps, asserts the gate, and pins that the assembler writes
      `status=<status>` to `$GITHUB_OUTPUT` and rejects anything outside
      `cut`/`none`.

### Wave 305 — A no-op heal proves the recorded tree and rewrites nothing
- [x] `fix(upstream): prove the recorded tree on a no-op heal` — `healRelease`
      returned `status: 'none'` as soon as the `(payloadVersion, artifactHash)`
      pair matched, before the `marker.version == package.json` check and before
      the tag-readiness proof the cut path runs. It also rewrote the README and
      landing ad-route claims for a corpus-only move, and Wave 304's status gate
      then skipped publishing, so those rewrites were discarded while the daily
      run stayed green. The `none` path now proves the recorded tree is
      tag-ready instead: `assertTagReady` pins the marker version to
      `package.json`, the marker's receipt to the newest verified live receipt,
      and the receipt's fields to the recorded pair, and a converged run touches
      nothing. A corpus-only refresh -- an audited route that existing rules
      already cover, moving `corpus/golden.jsonl` without moving the artifact
      hash -- has no proof of its own to publish, so it is refused with an
      explicit error rather than half-applied; the claim reads are shared with
      the claim writer as `readClaimSurfaces`, and every claim occurrence is
      checked (the landing page carries the check twice, so a first-match check
      would let the visible copy go stale). `tests/heal-release.test.ts` pins a
      converged `none` run that writes nothing, the corpus-only refusal with the
      claims left intact, a stale claim on each of the three surfaces including
      a lone stale second landing copy, a marker that disagrees with
      `package.json`, a marker that no longer names the newest live receipt, and
      the production shape where E2E refreshed the marker's receipt in place.
      Two follow-ups remain: publishing a corpus-only refresh as its own repair
      PR needs that proof, and a corpus change that keeps the ad count still
      returns a green `none` (the pair check ignores `corpusHash`), which
      recording the corpus hash in the marker would make provable.

### Wave 306 — The ledger rejects a future-dated live receipt
- [x] `fix(ledger): bound the live receipt against the clock` — `check-ledger.mjs`
      picked the newest live receipt by `at` and rejected only a *stale* one, so
      a receipt dated ahead of the clock became "newest" and its negative age
      satisfied the stale check forever; the landing and README claims then
      trusted an unbounded proof. The bound mirrors the feed manifest and release
      marker checks, using the shared `RECEIPT_MAX_FUTURE_MS` five-minute skew
      budget the publisher and `release-gate` already allow, so a receipt a few
      minutes ahead still passes. `tests/check-ledger.test.ts` pins both sides: a
      48-hour-future newest receipt fails with
      `live receipt timestamp is in the future`, and a two-minute-ahead receipt
      keeps the ledger clean. Mutation-checked: deleting the bound fails the
      first test, and narrowing the budget to one minute fails the second.

### Wave 307 — One shared newest-receipt selector, one clock-skew budget
- [x] `fix(receipts): order every receipt by parsed time` — the gates answered
      "which receipt is newest?" by sorting the `at` string: `ledger-check.mjs`
      (baseline version, live receipt, marker target), `pick-live-receipt.mjs`,
      `release-gate.mjs`, `payload-version.mjs`, `feed-build.mjs` and the cut
      path's newest-proof check in `heal-release.mjs`. ISO-8601
      strings do not compare lexically once a
      file carries a UTC offset (`10:00+02:00` is 08:00Z) or a different
      fractional-second precision (`…00Z` sorts after `…00.500Z`), so a valid
      but older receipt could be selected as newest. The ledger then failed a
      marker that pointed at the true newest, and the publisher could publish an
      older receipt as proof. `scripts/lib/live-receipt.mjs` now exports
      `orderByReceiptTime`, which orders by `Date.parse(at)` and sorts an
      unparseable timestamp last so it cannot win; every selection site uses it.
      Sorting invalid last is not permission to skip it: the ledger and the
      publisher now fail the whole set when any live receipt has an unparseable
      `at`, and the heal cut path refuses a corrupt sibling, matching
      `release-gate`, so a valid receipt sorting first cannot hide a tree the
      next gate rejects. The two remaining `-5 * 60 * 1000` literals (feed
      manifest, release marker) and the copies in `release-gate.mjs`,
      `feed-sync.mjs` and `check-runtime-load.mjs` now import
      `RECEIPT_MAX_FUTURE_MS`, so the five-minute skew budget has one
      definition. `tests/live-receipt.test.ts` pins offset and
      fractional-second ordering, invalid-last ordering, and the shared
      constant; `tests/check-ledger.test.ts`,
      `tests/pick-live-receipt.test.ts`, `tests/payload-version.test.ts`,
      `tests/feed-build.test.ts` and `tests/heal-release.test.ts` pin that the
      marker check, the published page, the resolved payload version, the signed
      manifest and the cut path's newest-proof check follow the parsed instant,
      and that a corrupt sibling fails closed. Mutation-checked: restoring the
      lexical sort in the ledger fails the marker test, doing it in the publisher
      fails the page test, doing it in the heal cut path fails the cut test,
      skipping a corrupt sibling in either gate fails its fail-closed test,
      dropping the invalid-last branch fails the ordering test, and re-spelling
      the budget in `feed-sync.mjs` fails the constant test.

### Wave 308 — The audit sees ad routes built from a template prefix
- [x] `fix(audit): scan template-prefixed routes` — the endpoint scan only
      accepted `/api/…` immediately after a quote or backtick, so a route built
      from a template expression — `` `${API_HOST}/api/v1/ads/policy` `` or the
      bundled PostHog call `` `${this.host}/api/surveys/` `` — was invisible.
      Matching after `}` as well makes the scanner see those paths. On the real
      0.0.209 payload the audit now discovers both: `/api/v1/ads/policy` is
      already blocked by the `/api/v1/ads` prefix, and `/api/surveys/` is
      PostHog product-survey traffic, not an ad. The classifier flagged it only
      because `surveys` is an ad token, so `/api/surveys` is now a control route
      (sponsored surveys keep their explicit `/api/sponsored-survey` rule) and
      control lookup ignores query, hash, case and a trailing slash.
      A complete `${…}` group can contain parentheses, and the literal suffix
      after it is part of the route. The first matcher stopped at `(` inside
      `${encodeURIComponent(id)}`, so it recorded `/api/v1/cloud/projects/${encodeURIComponent`
      and dropped `/history`. Capturing the whole group (single line, no
      backtick) and normalizing it to `:param` keeps the suffix. That is not
      cosmetic on the real 0.0.209 payload: the audit went from 16 to 26 ad
      routes because 11 `/api/v1/ads/proposal/:param/*` paths and
      `/api/v1/ads/policy` were previously truncated. All 26 are blocked by the
      `/api/v1/ads` prefix. The refreshed baseline carries 128 routes instead
      of 66, with no classification drift.
      The corpus refresher follows the same matcher, so the 12 newly visible ad
      routes are now replay sentinels: `corpus/golden.jsonl` grows from 42 to 54
      entries (52 ads, 2 controls) and `receipts/live-0.0.209.json` is re-minted
      by a real headless e2e run against the 0.0.209 AppImage — 54/54 probes
      pass, artifact hash unchanged.
      `tests/fixtures/payload-template-prefix` plus a new case in
      `tests/audit-golden.test.ts` pin the discovery; `tests/candidates.test.ts`
      pins that generic surveys are controls while sponsored surveys remain
      ad-shaped, that the control is exact (a subpath is still a candidate), and
      that trailing-slash/case variants still match; `tests/interceptor.test.ts`
      pins that `/api/surveys/` stays unblocked. The corpus refresher
      (`scripts/update-corpus.mjs`) had its own older quote-anchored scan, so a
      healed template route would have entered the audit delta but never the
      corpus sentinel; it now uses the audit's shape, pinned by
      `tests/update-corpus.test.ts`. `isControlRoute` matches the classifier
      through query, hash, case and a trailing slash.
      `tests/interceptor-extra.test.ts` pins that a product-survey control
      produces no miss-log entry and wakes neither `onMiss` nor `onActivity`.
      Mutation-checked: reverting the `}` anchor fails the audit case, reverting
      the corpus scan fails the corpus case, removing the control entry fails
      the classifier case, and dropping the query strip fails the heuristic
      case.
      Rebased onto 1.30.0 (0.0.212): #491's heal audit shows no route drift, so
      the 128-route baseline and 54-entry corpus keep their measured contents
      with the payload version moved to 0.0.212. Both matchers also keep a
      literal `$` path (`/api/ad/$metadata`) and a request nested inside a
      `${...}` interpolation (`fetch("/api/ad/new")`) discoverable, pinned by
      their own fixtures and tests.

---

## Milestones

- **M1 (v1.5.x):** Robustness + integrity (section 1). Target: 20 issues.
- **M2 (v1.6.x):** Coverage expansion network+DOM (sections 2-3). Target: 25 issues.
- **M3 (v1.7.x):** Script layer + placement aliases (sections 4-5). Target: 15 issues.
- **M4 (v1.8.x):** Dashboard v2 + config UX (sections 6-7). Target: 20 issues.
- **M5 (v1.9.x):** Testing & CI scale (sections 8-9). Target: 25 issues.
- **M6 (v2.0.x):** Anti-detection + privacy + docs (sections 10-12). Target: 20 issues.

Total tracked items: 100+. Each item = one issue/PR. Target: 1000+ commits over the program.

## Deprecated (verified against 0.0.201 bundle; current payload 0.0.212)
- SSE/WebSocket renderer hooks — 0 ad usage (only LLM streaming libs).
- Service-worker ad blocking — no service worker present.
- Renderer fetch/XHR monkey-patching — session.webRequest already covers it.

## Rejected (reviewed 2026-11-19)
- Backup rotation (last 3 asars) — the AppImage is the authoritative pristine source;
  rotation adds state and recovery ambiguity with no user benefit.
- mtime watch on `freebuff-app` — sha256-at-launch is strictly stronger.
- Semantic-release / auto-generated CHANGELOG — fights the curated wave versioning and
  the `check-ledger.mjs` drift guard; the CHANGELOG is prose, not commit logs.
- CODEOWNERS per module / stale-issue bot / Discord — single maintainer, no community yet.
- "Repacking breaks asar integrity" — the installed 0.0.204 asar has no `integrity` header
  and `package.json` has no `asarIntegrity` (verified directly).
