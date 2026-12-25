const API_HOST = 'https://freebuff.com';
// A literal dollar sign is valid in a route path. A matcher that accepts a
// `${...}` group but forgets a standalone `$` stops at `/api/ad/`, which the
// audit ignores, so `/api/ad/$metadata` vanishes from the audit.
fetch('/api/ad/$metadata', { method: 'POST' });
fetch(`/healthz`, { method: 'GET' });
