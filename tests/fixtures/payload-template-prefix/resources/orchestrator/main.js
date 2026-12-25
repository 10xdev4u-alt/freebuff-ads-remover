const API_HOST = process.env.FREEBUFF_API_HOST || 'https://freebuff.com';
// The ad path lives inside a template literal directly after an expression.
// A scanner that only accepts a quote before `/api/` never sees this route.
fetch(`${API_HOST}/api/ad/wave39-template`, { method: 'POST' });
fetch(`/healthz`, { method: 'GET' });
