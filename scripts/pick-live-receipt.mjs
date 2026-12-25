#!/usr/bin/env node
// Publish the newest passing live-e2e receipt to the live-proof page.
// Filename order is not chronological order, and an unverified receipt must
// never be published as proof.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isFreshReceipt, orderByReceiptTime } from './lib/live-receipt.mjs';

/**
 * Writes the live-proof page from the newest passing, fresh live-e2e receipt.
 * Exported so the heal-release assembler publishes the same page CI would,
 * instead of re-implementing the selection rules. Throws when no receipt
 * qualifies, so a caller cannot publish an unverified page by accident.
 */
export function pickLiveReceipt(root, options = {}) {
  const receiptsDir = path.resolve(root, options.receipts || 'receipts');
  const out = path.resolve(root, options.out || 'live-proof/index.html');

  const files = fs.existsSync(receiptsDir)
    ? fs.readdirSync(receiptsDir).filter((f) => f.startsWith('live-') && f.endsWith('.json'))
    : [];
  const receipts = files
    .map((f) => {
      try { return { file: f, ...JSON.parse(fs.readFileSync(path.join(receiptsDir, f), 'utf8')) }; }
      catch { return null; }
    })
    .filter((r) => r && r.pass === true && r.gate?.pass === true && r.provenance === 'live-e2e');
  // A corrupt timestamp on any candidate fails the whole set, matching
  // release-gate: publishing a valid sibling while a passing receipt is corrupt
  // would make the page green on a tree the next gate rejects.
  if (receipts.some((r) => !Number.isFinite(Date.parse(r.at)))) {
    throw new Error('no fresh passing live-e2e receipt (missing, invalid, or older than 7d)');
  }
  const [latestEntry] = orderByReceiptTime(receipts);
  const latest = latestEntry?.item;
  if (!latest) throw new Error('no passing live-e2e receipt');
  if (!isFreshReceipt(latest.at)) {
    throw new Error('no fresh passing live-e2e receipt (missing, invalid, or older than 7d)');
  }
  const { file, ...receipt } = latest;

  fs.mkdirSync(path.dirname(out), { recursive: true });
  // JSON.stringify escapes quotes but not <, > or &. A receipt field can carry
  // markup, and this page is published to GitHub Pages: neutralize those three
  // characters as JSON \u escapes so the <pre> body stays inert and still parses
  // as the original JSON for the ledger gate.
  const json = JSON.stringify(receipt, null, 2)
    .replace(/&/g, '\\u0026')
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e');
  // End the page with a newline: the committed copy has one, and writing
  // without it made proof-publish open whitespace-only PRs after every run.
  fs.writeFileSync(out, '<!doctype html><html><body><h1>Live proof</h1><pre>' + json + '</pre></body></html>\n');
  return { out, file, receipt };
}

function arg(name, fallback = '') {
  const flag = `--${name}`;
  const hit = process.argv.findIndex((value) => value === flag || value.startsWith(`${flag}=`));
  if (hit === -1) return fallback;
  const inline = process.argv[hit].slice(name.length + 3);
  return inline || process.argv[hit + 1] || fallback;
}

const invoked = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : '';
if (invoked === import.meta.url) {
  try {
    const picked = pickLiveReceipt(process.cwd(), {
      receipts: arg('receipts', 'receipts'),
      out: arg('out', 'live-proof/index.html'),
    });
    console.log(JSON.stringify({
      out: picked.out,
      file: picked.file,
      at: picked.receipt.at,
      pass: picked.receipt.pass,
    }));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
