const API_HOST = 'https://freebuff.com';
const id = 'abc';
// The path continues after a complete template expression. A matcher whose
// character class stops at a parenthesis records only a truncated fragment and
// loses the literal /history suffix, so the route is mis-keyed.
fetch(`${API_HOST}/api/ad/wave39/${encodeURIComponent(id)}/history`, { method: 'POST' });
fetch(`/healthz`, { method: 'GET' });
