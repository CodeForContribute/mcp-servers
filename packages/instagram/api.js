/**
 * Thin Graph API client.
 *
 * Meta returns errors as 200-shaped JSON bodies as often as HTTP errors, and
 * the useful part is buried in error.message / error.error_user_msg. We surface
 * that verbatim rather than a generic "request failed", because the messages
 * are usually the fastest route to the missing permission.
 */
import { GRAPH, getToken } from './config.js';

async function request(method, path, { params = {}, body = null } = {}) {
  const url = new URL(`${GRAPH}/${String(path).replace(/^\/+/, '')}`);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
  }
  url.searchParams.set('access_token', getToken());

  const init = { method };
  if (body) {
    init.headers = { 'content-type': 'application/json' };
    init.body = JSON.stringify(body);
  }

  const res = await fetch(url, init);
  const raw = await res.text();

  let json;
  try {
    json = raw ? JSON.parse(raw) : {};
  } catch {
    throw new Error(`Graph API returned non-JSON (HTTP ${res.status}): ${raw.slice(0, 300)}`);
  }

  if (json.error) {
    const e = json.error;
    const detail = [e.error_user_msg, e.message].filter(Boolean).join(' — ');
    throw new Error(
      `Graph API error (${e.type || 'unknown'} ${e.code ?? '?'}): ${detail || 'no message'}`
    );
  }
  if (!res.ok) throw new Error(`Graph API HTTP ${res.status}: ${raw.slice(0, 300)}`);

  return json;
}

export const get = (path, params) => request('GET', path, { params });
export const post = (path, params, body) => request('POST', path, { params, body });

/** Follow `paging.next` until `limit` items are collected. */
export async function getAll(path, params, limit) {
  const out = [];
  let page = await get(path, { ...params, limit: Math.min(limit, 50) });

  while (true) {
    out.push(...(page.data || []));
    if (out.length >= limit) break;
    const next = page.paging?.next;
    if (!next) break;
    const res = await fetch(next);
    page = await res.json();
    if (page.error) break;
  }
  return out.slice(0, limit);
}
