// Global state, API client, permissions, and lookups.
export const state = { meta: null, me: null };

export async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok) {
    const err = new Error(data?.error || `Request failed (${res.status})`);
    err.status = res.status;
    if (res.status === 401 && state.me) { state.me = null; window.dispatchEvent(new Event('rf:logout')); }
    throw err;
  }
  return data;
}

export async function loadMeta() {
  state.meta = await api('/meta');
  state.me = state.meta.me;
  return state.meta;
}

const RANK = { pending: 0, member: 1, raid_leader: 2, admin: 3, owner: 4 };
export const can = (role) => !!state.me && RANK[state.me.role] >= RANK[role];

export const classById = (id) => state.meta?.classes.find((c) => c.id === id);
export const specById = (id) => {
  for (const c of state.meta?.classes || []) { const s = c.specs.find((x) => x.id === id); if (s) return { ...s, class: c }; }
  return null;
};
