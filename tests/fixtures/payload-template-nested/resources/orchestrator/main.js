const API_HOST = 'https://freebuff.com';
// The outer template route is not an ad, but the request inside its
// interpolation is. Swallowing the complete `${...}` group must not make the
// inner `/api/ad/new` disappear from the audit.
fetch(`${API_HOST}/api/account/${await fetch('/api/ad/new').then((r) => r.text())}/profile`, { method: 'POST' });
fetch(`/healthz`, { method: 'GET' });
