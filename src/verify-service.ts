/**
 * Loopback HTTP service exposing the RuntimeVerifier.
 *
 * Endpoints:
 *   GET  /health  -> { ok, version, appVersion }   (no auth)
 *   POST /verify  -> VerificationReport            (Bearer token)
 *   GET  /report  -> last VerificationReport      (Bearer token)
 *
 * Security: binds 127.0.0.1 only, rejects non-loopback Host headers (DNS
 * rebinding defense), requires a random bearer token written to
 * <config-dir>/verify.json (mode 0600). Default off via config.verify.enabled.
 */

import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Logger } from './logger.js';
import type { RuntimeVerifier } from './runtime-verifier.js';
import type { BlockLog } from './block-log.js';
import type { VerificationReport } from './runtime-verifier.js';

export interface VerifyServiceConfig {
  enabled: boolean;
  port: number;
  tokenPath: string;
}

export interface VerifyServiceHandle {
  port: number;
  token: string;
  close(): Promise<void>;
}

// writeFileSync's mode only applies when creating the file; chmod enforces the
// 0600 contract on restart when verify.json already exists with looser modes.
function writeTokenFile(filePath: string, token: string, port: number): void {
  fs.writeFileSync(filePath, JSON.stringify({ token, port }), { mode: 0o600 });
  fs.chmodSync(filePath, 0o600);
}

export async function startVerifyService(
  config: VerifyServiceConfig,
  verifier: RuntimeVerifier,
  logger: Logger,
  appVersion: string,
  blockLog?: BlockLog,
): Promise<VerifyServiceHandle | null> {
  if (!config.enabled) return null;

  const token = crypto.randomUUID();
  // Persist token for clients (verify-remover.mjs reads it).
  try {
    fs.mkdirSync(path.dirname(config.tokenPath), { recursive: true });
    writeTokenFile(config.tokenPath, token, 0);
  } catch (err) {
    logger.warn('VerifyService: could not persist token', err);
  }

  const server = http.createServer((req, res) => {
    // Query strings are ordinary cache-busters/tracing params: route on the
    // pathname only, and match it exactly so a path that merely starts with a
    // route name cannot borrow that route's response.
    const rawUrl = req.url ?? '';
    const pathname = rawUrl.split('?')[0] ?? '';
    const host = req.headers.host ?? '';
    // Fail closed: an absent Host (HTTP/1.0) must not bypass the rebinding
    // defense on the unauthenticated /health endpoint.
    if (!/^127\.0\.0\.1(:\d+)?$|^localhost(:\d+)?$/.test(host)) {
      res.statusCode = 403;
      res.end('forbidden');
      return;
    }

    if (pathname === '/health' && req.method === 'GET') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ok: true, version: appVersion, appVersion }));
      return;
    }

    const auth = req.headers.authorization ?? '';
    if (auth !== `Bearer ${token}`) {
      res.statusCode = 401;
      res.end('unauthorized');
      return;
    }

    if (pathname === '/verify' && req.method === 'POST') {
      void verifier
        .run()
        .then((report: VerificationReport) => {
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify(report));
        })
        .catch((err: unknown) => {
          res.statusCode = 500;
          res.end(JSON.stringify({ error: String(err) }));
        });
      return;
    }

    if (pathname === '/report' && req.method === 'GET') {
      const report = verifier.getLastReport();
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(report ?? { pass: false, reason: 'no-report-yet' }));
      return;
    }

    if (pathname === '/export' && req.method === 'GET') {
      const url = new URL(rawUrl, 'http://127.0.0.1');
      const format = url.searchParams.get('format') === 'csv' ? 'csv' : 'json';
      if (blockLog) {
        const body = format === 'csv' ? blockLog.toCsv() : blockLog.toJson();
        res.setHeader('content-type', format === 'csv' ? 'text/csv' : 'application/json');
        res.end(body);
      } else {
        res.statusCode = 503;
        res.end('no block log');
      }
      return;
    }

    res.statusCode = 404;
    res.end('not found');
  });

  return new Promise<VerifyServiceHandle | null>((resolve) => {
    server.listen(config.port, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : config.port;
      // Update token file with actual port.
      try {
        writeTokenFile(config.tokenPath, token, port);
      } catch {
        /* ignore */
      }
      logger.info('VerifyService listening', { port });
      resolve({
        port,
        token,
        close: () =>
          new Promise<void>((r) => {
            server.close(() => { r(); });
          }),
      });
    });
    server.on('error', (err) => {
      logger.warn('VerifyService failed to bind', err);
      resolve(null);
    });
  });
}
