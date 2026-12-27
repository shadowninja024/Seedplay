// SeedPlay Worker v1.3.3 — serves the static site, proxies the VPS backend,
// and gates starting downloads, deleting, and file downloads behind a
// 6-digit PIN stored as a Cloudflare secret. Viewing the list stays open.
//
// Secrets (Cloudflare dashboard -> Workers & Pages -> seedplay -> Settings
// -> Variables and Secrets): DOWNLOAD_PIN (6 digits), BACKEND_URL (tunnel URL).

const COOKIE = 'seedplay_pin';
const UNLOCK_MS = 30 * 60e3;
const attempts = new Map(); // ip -> { fails, lockedUntil } (best effort, per isolate)

const json = (obj, status = 200, extra = {}) =>
  new Response(JSON.stringify(obj), {
    status, headers: { 'Content-Type': 'application/json', ...extra },
  });

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

async function hmacHex(key, msg) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(key),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(msg)));
}

function cookieValue(request) {
  const raw = request.headers.get('Cookie') || '';
  for (const part of raw.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === COOKIE) return rest.join('=');
  }
  return null;
}

async function unlocked(request, env) {
  if (!/^[0-9]{6}$/.test(env.DOWNLOAD_PIN || '')) return false;
  const v = cookieValue(request);
  if (!v) return false;
  const [exp, sig] = v.split('.');
  if (!exp || !sig || Number(exp) <= Date.now()) return false;
  const expected = await hmacHex(env.DOWNLOAD_PIN, String(exp));
  if (sig.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < sig.length; i++) diff |= sig.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

async function verifyPin(request, env) {
  if (!/^[0-9]{6}$/.test(env.DOWNLOAD_PIN || ''))
    return json({ error: 'DOWNLOAD_PIN secret not set in Cloudflare (must be 6 digits)' }, 500);
  const ip = request.headers.get('CF-Connecting-IP') ||
             request.headers.get('X-Forwarded-For') || 'unknown';
  const rec = attempts.get(ip) || { fails: 0, lockedUntil: 0 };
  if (Date.now() < rec.lockedUntil)
    return json({ error: 'Too many wrong PINs. Try again in a few minutes.' }, 429);
  let pin;
  try { pin = (await request.json()).pin; } catch {}
  if (String(pin || '') !== env.DOWNLOAD_PIN) {
    rec.fails++;
    if (rec.fails >= 5) {
      rec.lockedUntil = Date.now() + 5 * 60e3; rec.fails = 0;
      attempts.set(ip, rec);
      return json({ error: 'Too many wrong PINs. Locked for 5 minutes.' }, 429);
    }
    attempts.set(ip, rec);
    return json({ error: 'Wrong PIN' }, 401);
  }
  attempts.delete(ip);
  const exp = Date.now() + UNLOCK_MS;
  const sig = await hmacHex(env.DOWNLOAD_PIN, String(exp));
  return json({ ok: true, expiresInMinutes: 30 }, 200, {
    'Set-Cookie': `${COOKIE}=${exp}.${sig}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=1800`,
  });
}

async function proxy(request, env, url) {
  if (!env.BACKEND_URL)
    return json({ error: 'BACKEND_URL secret not set in Cloudflare' }, 500);
  const target = env.BACKEND_URL.replace(/\/+$/, '') + url.pathname + url.search;
  const headers = new Headers(request.headers);
  headers.delete('Cookie');
  headers.delete('Host');
  const init = { method: request.method, headers, redirect: 'manual' };
  if (!['GET', 'HEAD'].includes(request.method)) {
    init.body = request.body;
    init.duplex = 'half'; // required by Node fetch for stream bodies; ignored by Workers
  }
  let resp;
  try { resp = await fetch(target, init); }
  catch { return json({ error: 'Backend unreachable - check BACKEND_URL secret / tunnel' }, 502); }
  return new Response(resp.body, { status: resp.status, headers: resp.headers });
}

const isDownload = (p) =>
  p.startsWith('/file/') || p.startsWith('/zip/') ||
  /^\/api\/torrents\/[a-f0-9]{40}\/torrent-file$/.test(p);

// PIN required to START a download (magnet add / .torrent upload), to
// delete/remove a torrent, and to download files. Read-only GET list /
// health / PIN status stay open; pause/resume/keep stay open.
const isGated = (p, method) =>
  isDownload(p) ||
  (method === 'POST' && (p === '/api/torrents' || p === '/api/torrents/file')) ||
  (method === 'DELETE' && /^\/api\/torrents\/[a-f0-9]{40}$/.test(p));

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const p = url.pathname;

    if (p === '/api/pin/verify' && request.method === 'POST')
      return verifyPin(request, env);
    if (p === '/api/pin/status' && request.method === 'GET')
      return json({ unlocked: await unlocked(request, env) });

    if (isGated(p, request.method)) {
      if (!(await unlocked(request, env)))
        return json({ error: 'PIN required', pinRequired: true }, 401);
      return proxy(request, env, url);
    }
    if (p.startsWith('/api/')) return proxy(request, env, url);
    return env.ASSETS.fetch(request);
  },
};
