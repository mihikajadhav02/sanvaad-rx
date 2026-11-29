// Thin fetch wrapper for the local API.

async function request(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `${method} ${url} failed (${res.status})`);
  return data;
}

export const api = {
  health: () => request('GET', '/api/health'),
  state: () => request('GET', '/api/state'),
  patient: (id) => request('GET', `/api/patients/${encodeURIComponent(id)}`),
  openPatient: (id) => request('POST', `/api/queue/${encodeURIComponent(id)}/open`),
  accessLog: () => request('GET', '/api/access-log?limit=200'),
  reset: () => request('POST', '/api/reset'),
  parse: (body) => request('POST', '/api/parse', body),
  safety: (body) => request('POST', '/api/safety', body),
};
