const API_HOST = 'https://freebuff.com';
const flag = true;
// The outer template route is not an ad, but the request inside its
// interpolation is. Swallowing the complete `${...}` group must not make the
// inner `/api/ad/new` disappear from the audit.
fetch(`${API_HOST}/api/account/${await fetch('/api/ad/new').then((r) => r.text())}/profile`, { method: 'POST' });
// An interpolation may itself contain backtick-quoted segments; the complete
// group still has to be captured instead of truncating at the literal `$`.
fetch(`/api/ad/backtick/${flag ? `a` : `b`}`, { method: 'POST' });
fetch(`/healthz`, { method: 'GET' });
