// SeedPlay backend v1.3.4 — single-user torrent download manager for a small VPS.
// Light by design: no transcoding, no database, state in one JSON file.
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebTorrent from 'webtorrent';
import archiver from 'archiver';

const VERSION = '1.3.4';
const __dir = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8791);
const HOST = process.env.HOST || '127.0.0.1';
const DATA_DIR = process.env.DATA_DIR || path.join(__dir, 'data');
const DOWNLOADS_DIR = process.env.DOWNLOADS_DIR || path.join(__dir, 'downloads');
const MAX_BYTES = Number(process.env.MAX_TORRENT_GB || 50) * 1024 ** 3;
const MAX_ACTIVE = Number(process.env.MAX_ACTIVE || 3);
const EXPIRY_MS = Number(process.env.EXPIRY_DAYS || 7) * 86400e3;

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(path.join(DATA_DIR, 'torrents'), { recursive: true });
fs.mkdirSync(DOWNLOADS_DIR, { recursive: true });

const startedAt = Date.now();

// ---------- state ----------
const stateFile = path.join(DATA_DIR, 'state.json');
let state = { torrents: [] }; // {hash, magnet, addedAt, paused, keep, downloadedFiles?, error?, name?}
try { state = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch {}
if (!Array.isArray(state.torrents)) state = { torrents: [] };
for (const e of state.torrents) { // indexes of files fully downloaded to the user's device
  e.downloadedFiles = Array.isArray(e.downloadedFiles)
    ? [...new Set(e.downloadedFiles.filter((i) => Number.isInteger(i) && i >= 0))].sort((a, b) => a - b)
    : [];
}
let saveTimer = null;
function saveState() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const tmp = stateFile + '.tmp';
    fs.writeFile(tmp, JSON.stringify(state, null, 2), () => fs.rename(tmp, stateFile, () => {}));
  }, 250);
}
function flushState() { // synchronous: shutdown must not lose keep/paused flags
  clearTimeout(saveTimer);
  try { fs.writeFileSync(stateFile + '.tmp', JSON.stringify(state, null, 2));
        fs.renameSync(stateFile + '.tmp', stateFile); } catch {}
}
const entry = (hash) => state.torrents.find((t) => t.hash === hash);

const client = new WebTorrent({ maxConns: 55, utp: process.env.SEEDPLAY_UTP !== '0' });
const live = new Map(); // hash -> torrent (webtorrent v3 lookup is async; track our own)
client.on('error', (e) => console.error('[webtorrent]', e.message));

// ---------- helpers ----------
function disk() {
  try {
    const s = fs.statfsSync(DOWNLOADS_DIR);
    return { free: s.bavail * s.bsize, total: s.blocks * s.bsize };
  } catch { return { free: null, total: null }; }
}
const MIME = {
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska',
  avi: 'video/x-msvideo', mov: 'video/quicktime', ts: 'video/mp2t',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg',
  opus: 'audio/opus', flac: 'audio/flac', wav: 'audio/wav',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
  webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml',
  srt: 'text/plain; charset=utf-8', vtt: 'text/vtt; charset=utf-8',
  txt: 'text/plain; charset=utf-8', pdf: 'application/pdf',
};
const mimeOf = (name) => MIME[path.extname(name).slice(1).toLowerCase()] || 'application/octet-stream';
const safeName = (name) => String(name).replace(/["\r\n/\\]/g, '_').slice(0, 180) || 'file';

function hashFromMagnet(magnet) {
  const m = String(magnet).match(/xt=urn:btih:([a-zA-Z0-9]+)/);
  if (!m) return null;
  const v = m[1];
  if (/^[a-fA-F0-9]{40}$/.test(v)) return v.toLowerCase();
  if (/^[A-Z2-7]{32}$/i.test(v)) { // base32 infohash
    const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    let bits = 0, val = 0; const bytes = [];
    for (const c of v.toUpperCase()) { val = (val << 5) | alpha.indexOf(c); bits += 5;
      if (bits >= 8) { bytes.push((val >>> (bits - 8)) & 255); bits -= 8; } }
    return Buffer.from(bytes).toString('hex');
  }
  return null;
}
function normalizeInput(input) {
  const s = String(input || '').trim();
  if (/^[a-fA-F0-9]{40}$/.test(s))
    return { magnet: `magnet:?xt=urn:btih:${s.toLowerCase()}`, hash: s.toLowerCase() };
  if (s.startsWith('magnet:?')) {
    const hash = hashFromMagnet(s);
    if (hash) return { magnet: s, hash };
  }
  return null;
}

function torrentJson(t) {
  const e = entry(t._seedplayHash || t.infoHash) || {};
  return {
    hash: t._seedplayHash || t.infoHash, name: t.name || e.name || 'Fetching metadata…',
    size: t.length || 0, downloaded: t.downloaded || 0,
    progress: t.progress || 0,
    eta: Number.isFinite(t.timeRemaining) && t.timeRemaining > 0 ? Math.round(t.timeRemaining / 1000) : null,
    peers: t.numPeers || 0, down: t.downloadSpeed || 0, up: t.uploadSpeed || 0,
    paused: !!e.paused, addedAt: e.addedAt || null, error: e.error || null,
    keep: !!e.keep, magnet: e.magnet || t.magnetURI || null,
    downloadedFiles: Array.isArray(e.downloadedFiles) ? e.downloadedFiles : [],
    expiresAt: e.keep ? null : (e.addedAt ? e.addedAt + EXPIRY_MS : null),
    ready: !!t.ready, done: !!t.done,
    files: (t.files || []).map((f, i) => ({
      i, name: f.name, path: f.path, size: f.length,
      progress: typeof f.progress === 'number' ? f.progress : null,
      downloaded: Array.isArray(e.downloadedFiles) && e.downloadedFiles.includes(i),
    })),
  };
}
function listJson() {
  const liveList = [...live.values()].map(torrentJson);
  const liveHashes = new Set(liveList.map((t) => t.hash));
  for (const e of state.torrents) {
    if (!liveHashes.has(e.hash)) liveList.push({
      hash: e.hash, name: e.name || 'Unavailable', size: 0, downloaded: 0, progress: 0,
      eta: null, peers: 0, down: 0, up: 0, paused: !!e.paused, addedAt: e.addedAt,
      keep: !!e.keep, magnet: e.magnet || null,
      downloadedFiles: Array.isArray(e.downloadedFiles) ? e.downloadedFiles : [],
      expiresAt: e.keep ? null : (e.addedAt ? e.addedAt + EXPIRY_MS : null),
      error: e.error || 'Not loaded', ready: false, done: false, files: [],
    });
  }
  return liveList.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
}

// ---------- torrent lifecycle ----------
function activeCount() {
  return [...live.values()].filter((t) => !(entry(t._seedplayHash) || {}).paused).length;
}
function destroyTorrent(hash, deleteFiles) {
  const t = live.get(hash); live.delete(hash);
  if (t) return new Promise((res) => {
    const timer = setTimeout(res, 10000); // never hang removal on a stuck destroy
    t.destroy({ destroyStore: !!deleteFiles }, () => { clearTimeout(timer); res(); });
  });
  return Promise.resolve();
}
function addTorrent(source, hash, opts = {}) {
  if (live.has(hash)) return live.get(hash);
  const torrent = client.add(source, { path: DOWNLOADS_DIR, destroyStoreOnDestroy: false });
  torrent._seedplayHash = hash;
  live.set(hash, torrent);
  torrent.on('close', () => { if (live.get(hash) === torrent) live.delete(hash); });
  torrent.on('metadata', () => {
    const e = entry(hash); if (!e) return;
    e.name = torrent.name;
    if (!e.magnet && torrent.magnetURI) e.magnet = torrent.magnetURI;
    try { fs.writeFileSync(path.join(DATA_DIR, 'torrents', hash + '.torrent'), torrent.torrentFile); } catch {}
    if (torrent.length > MAX_BYTES) {
      e.error = `Too large: ${(torrent.length / 1024 ** 3).toFixed(1)} GB exceeds the ${(MAX_BYTES / 1024 ** 3)} GB limit. Removed.`;
      saveState();
      destroyTorrent(hash, true);
      return;
    }
    const { free } = disk();
    if (free !== null && torrent.length - torrent.downloaded > free) {
      e.error = 'Not enough free disk space on the server for this torrent. Removed.';
      saveState();
      destroyTorrent(hash, true);
      return;
    }
    saveState();
  });
  torrent.on('ready', () => { if (opts.paused) torrent.pause(); });
  torrent.on('error', (err) => {
    const e = entry(hash);
    if (e && !e.error) { e.error = String(err.message || err); saveState(); }
  });
  if (opts.paused) torrent.pause();
  return torrent;
}
async function removeTorrent(hash, deleteFiles) {
  const name = (live.get(hash) || {}).name || (entry(hash) || {}).name;
  // Delete files first, then drop the entry: when a torrent disappears from
  // the list its files are already gone from disk (auto-delete promise).
  await destroyTorrent(hash, deleteFiles);
  if (deleteFiles && name) { // remove leftover empty folders too
    try { await fsp.rm(path.join(DOWNLOADS_DIR, path.basename(name)), { recursive: true, force: true }); } catch {}
  }
  state.torrents = state.torrents.filter((t) => t.hash !== hash);
  flushState(); // synchronous: a restart must not resurrect a deleted torrent
  try { await fsp.unlink(path.join(DATA_DIR, 'torrents', hash + '.torrent')); } catch {}
}
// ---------- auto-delete after download (VPS disk is tight) ----------
// Once the user has fully downloaded a torrent to their device (whole ZIP,
// the only file, or every file one by one) it is deleted from the VPS right
// away. Vault (keep) torrents are exempt; the 7-day expiry stays as backstop.
const activeTransfers = new Map(); // hash -> in-flight file/ZIP downloads
const pendingAutoDelete = new Map(); // hash -> reason (waiting for transfers to end)
const deleting = new Set(); // hashes being auto-deleted right now
function transferStarted(hash) {
  activeTransfers.set(hash, (activeTransfers.get(hash) || 0) + 1);
}
function transferEnded(hash) {
  const n = (activeTransfers.get(hash) || 1) - 1;
  if (n > 0) { activeTransfers.set(hash, n); return; }
  activeTransfers.delete(hash);
  const reason = pendingAutoDelete.get(hash);
  if (reason) maybeAutoDelete(hash, reason);
}
async function maybeAutoDelete(hash, reason) {
  const e = entry(hash);
  if (!e || e.keep) { pendingAutoDelete.delete(hash); return; } // Vault = exempt
  if ((activeTransfers.get(hash) || 0) > 0) { // never yank files mid-transfer
    pendingAutoDelete.set(hash, reason);
    console.log('[seedplay] auto-delete deferred (transfer in progress)', hash, '-', reason);
    return;
  }
  if (deleting.has(hash)) return;
  deleting.add(hash);
  pendingAutoDelete.delete(hash);
  console.log('[seedplay] auto-deleting', hash, '-', reason);
  try { await removeTorrent(hash, true); }
  catch (err) { console.error('[seedplay] auto-delete failed', hash, err.message); }
  finally { deleting.delete(hash); }
}
function noteFileDownloaded(hash, idx, fileCount) {
  const e = entry(hash);
  if (!e || e.keep) return; // Vault torrents are never auto-deleted
  if (!Array.isArray(e.downloadedFiles)) e.downloadedFiles = [];
  if (!e.downloadedFiles.includes(idx)) {
    e.downloadedFiles.push(idx);
    e.downloadedFiles.sort((a, b) => a - b);
    flushState(); // synchronous: tracking must survive an immediate restart
  }
  console.log('[seedplay] file fully downloaded', hash, `file ${idx + 1}/${fileCount}`,
    `(${e.downloadedFiles.length}/${fileCount} files downloaded)`);
  if (fileCount > 0 && e.downloadedFiles.length >= fileCount)
    maybeAutoDelete(hash, fileCount === 1
      ? 'only file fully downloaded to device'
      : 'all files fully downloaded to device');
}
function noteZipDownloaded(hash) {
  const e = entry(hash);
  if (!e || e.keep) return;
  maybeAutoDelete(hash, 'ZIP fully downloaded to device');
}
async function expireOld() {
  const now = Date.now();
  for (const e of [...state.torrents]) {
    if (!e.keep && e.addedAt && now - e.addedAt > EXPIRY_MS) {
      console.log('[seedplay] expiring', e.hash);
      await removeTorrent(e.hash, true);
    }
  }
}
// restore on startup (saved .torrent preferred: metadata without waiting for peers)
for (const e of state.torrents) {
  if (e.error && !e.magnet) continue;
  const tf = path.join(DATA_DIR, 'torrents', e.hash + '.torrent');
  try {
    if (fs.existsSync(tf)) addTorrent(fs.readFileSync(tf), e.hash, { paused: e.paused });
    else if (e.magnet) addTorrent(e.magnet, e.hash, { paused: e.paused });
  } catch (err) { console.error('[seedplay] restore failed', e.hash, err.message); }
}
expireOld();
setInterval(expireOld, 3600e3).unref();

// ---------- HTTP ----------
function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,HEAD,POST,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Range');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Range,Content-Length,Accept-Ranges,Content-Disposition');
  res.setHeader('X-Content-Type-Options', 'nosniff');
}
function json(res, code, obj) {
  const body = JSON.stringify(obj);
  cors(res);
  res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > limit) { reject(new Error('Body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function handleAdd(req, res, source, hash) {
  if (deleting.has(hash))
    return json(res, 409, { error: 'This torrent is being deleted. Wait a few seconds and add it again.' });
  if (entry(hash) && live.has(hash)) return json(res, 200, { ok: true, hash, duplicate: true });
  const { free } = disk();
  if (free !== null && free < 500 * 1024 ** 2)
    return json(res, 507, { error: 'Server disk is almost full. Delete a torrent first.' });
  if (activeCount() >= MAX_ACTIVE)
    return json(res, 409, { error: `Already ${MAX_ACTIVE} active torrents (server limit). Pause or delete one first.` });
  // clear a previous error entry for the same hash so it can be retried
  const prev = entry(hash);
  state.torrents = state.torrents.filter((t) => t.hash !== hash);
  state.torrents.push({ hash, magnet: typeof source === 'string' ? source : (prev && prev.magnet) || null,
    addedAt: Date.now(), paused: false, keep: !!(prev && prev.keep),
    downloadedFiles: prev && Array.isArray(prev.downloadedFiles) ? prev.downloadedFiles : [] });
  saveState();
  addTorrent(source, hash);
  return json(res, 201, { ok: true, hash });
}

function streamFile(req, res, torrent, file, download, hash, idx) {
  // Prioritise the pieces of the file being downloaded, when the API allows.
  try {
    const pieceLength = torrent.pieceLength;
    if (pieceLength && typeof torrent.select === 'function') {
      const start = Math.floor((file.offset || 0) / pieceLength);
      const end = Math.floor(((file.offset || 0) + file.length - 1) / pieceLength);
      torrent.select(start, end, 10);
    }
    if (typeof file.select === 'function') file.select();
  } catch {}
  const size = file.length;
  const headers = {
    'Content-Type': mimeOf(file.name), 'Accept-Ranges': 'bytes',
    'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${safeName(file.name)}"`,
    'Cache-Control': 'private, no-store',
  };
  cors(res);
  let start = 0, end = size - 1, code = 200;
  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!m || (m[1] === '' && m[2] === '')) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end();
    }
    if (m[1] === '') { start = Math.max(0, size - Number(m[2])); }
    else { start = Number(m[1]); if (m[2] !== '') end = Math.min(Number(m[2]), size - 1); }
    if (start > end || start >= size) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end();
    }
    code = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  headers['Content-Length'] = Math.max(0, end - start + 1);
  res.writeHead(code, headers);
  if (req.method === 'HEAD') return res.end(); // HEAD never counts as downloaded
  // Auto-delete counts only a download (attachment) whose response runs
  // through the end of the file and finishes without the client aborting.
  // A resume tail (Range to EOF) counts; a partial/aborted transfer doesn't.
  const countsAsDownloaded = download && end === size - 1;
  const expected = Math.max(0, end - start + 1);
  let sent = 0, failed = false, settled = false;
  transferStarted(hash);
  const settle = (complete) => {
    if (settled) return;
    settled = true;
    transferEnded(hash);
    if (complete && countsAsDownloaded) noteFileDownloaded(hash, idx, torrent.files.length);
  };
  if (size === 0) { // empty file: nothing to stream
    res.on('finish', () => settle(!failed));
    res.on('close', () => settle(false));
    return res.end();
  }
  const stream = file.createReadStream({ start, end });
  stream.on('data', (chunk) => { sent += chunk.length; });
  stream.on('error', () => { failed = true; res.destroy(); settle(false); });
  req.on('close', () => { if (!res.writableFinished) { failed = true; stream.destroy(); } });
  res.on('finish', () => settle(!failed && sent === expected));
  res.on('close', () => settle(false)); // aborted before finish
  stream.pipe(res);
}

function streamZip(req, res, torrent, hash) {
  cors(res);
  res.writeHead(200, {
    'Content-Type': 'application/zip',
    'Content-Disposition': `attachment; filename="${safeName(torrent.name || 'torrent')}.zip"`,
    'Cache-Control': 'private, no-store',
  });
  if (req.method === 'HEAD') return res.end(); // HEAD never counts as downloaded
  const archive = archiver('zip', { store: true }); // store: media doesn't compress; saves VPS CPU
  // Auto-delete only when the whole archive was produced AND the response
  // finished without the client aborting mid-download.
  let archiveEnded = false, failed = false, settled = false;
  transferStarted(hash);
  const settle = (complete) => {
    if (settled) return;
    settled = true;
    transferEnded(hash);
    if (complete) noteZipDownloaded(hash);
  };
  archive.on('end', () => { archiveEnded = true; });
  archive.on('error', () => { failed = true; res.destroy(); settle(false); });
  archive.on('warning', (err) => { if (err.code !== 'ENOENT') console.error('[seedplay] zip warning', err.message); });
  req.on('close', () => { if (!res.writableFinished) { failed = true; archive.destroy(); } });
  res.on('finish', () => settle(!failed && archiveEnded));
  res.on('close', () => settle(false)); // aborted before finish
  archive.pipe(res);
  for (const f of torrent.files) archive.append(f.createReadStream(), { name: f.path });
  archive.finalize();
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    if (req.method === 'OPTIONS') { cors(res); res.writeHead(204); return res.end(); }

    if (p === '/api/health' && req.method === 'GET') {
      const d = disk();
      return json(res, 200, { ok: true, version: VERSION, uptime: Math.round((Date.now() - startedAt) / 1000),
        torrents: live.size, diskFree: d.free, diskTotal: d.total });
    }

    // downloads (PIN gate lives in the Cloudflare Worker in front)
    let m;
    if ((m = /^\/file\/([a-f0-9]{40})\/(\d+)$/.exec(p)) && ['GET', 'HEAD'].includes(req.method)) {
      const [, hash, idx] = m;
      const t = live.get(hash);
      if (!t || !t.files[Number(idx)] || deleting.has(hash)) return json(res, 404, { error: 'File not found (metadata may still be loading)' });
      return streamFile(req, res, t, t.files[Number(idx)], url.searchParams.get('download') === '1', hash, Number(idx));
    }
    if ((m = /^\/zip\/([a-f0-9]{40})$/.exec(p)) && ['GET', 'HEAD'].includes(req.method)) {
      const hash = m[1];
      const t = live.get(hash);
      if (!t || !t.files.length || deleting.has(hash)) return json(res, 404, { error: 'Torrent not found or metadata not ready' });
      return streamZip(req, res, t, hash);
    }

    if (p === '/api/torrents' && req.method === 'GET') {
      const d = disk();
      return json(res, 200, { torrents: listJson(), diskFree: d.free, diskTotal: d.total });
    }
    if (p === '/api/torrents' && req.method === 'POST') {
      const body = await readBody(req, 64 * 1024);
      let magnet;
      try { magnet = JSON.parse(body.toString()).magnet; } catch {}
      const norm = normalizeInput(magnet);
      if (!norm) return json(res, 400, { error: 'Paste a valid magnet link or 40-character infohash.' });
      return handleAdd(req, res, norm.magnet, norm.hash);
    }
    if (p === '/api/torrents/file' && req.method === 'POST') {
      const body = await readBody(req, 10 * 1024 * 1024);
      if (!body.length) return json(res, 400, { error: 'Empty .torrent file.' });
      let hash;
      try {
        const { default: parseTorrent } = await import('parse-torrent').catch(() => ({ default: null }));
        if (parseTorrent) hash = (await parseTorrent(body)).infoHash;
      } catch {}
      if (!hash) return json(res, 400, { error: 'Could not parse that .torrent file.' });
      // keep the .torrent bytes so restart does not need peers for metadata
      fs.writeFileSync(path.join(DATA_DIR, 'torrents', hash + '.torrent'), body);
      return handleAdd(req, res, body, hash.toLowerCase());
    }
    if ((m = /^\/api\/torrents\/([a-f0-9]{40})$/.exec(p)) && req.method === 'DELETE') {
      await removeTorrent(m[1], url.searchParams.get('files') === '1');
      return json(res, 200, { ok: true });
    }
    if ((m = /^\/api\/torrents\/([a-f0-9]{40})\/(pause|resume)$/.exec(p)) && req.method === 'POST') {
      const e = entry(m[1]);
      if (!e) return json(res, 404, { error: 'Torrent not found' });
      e.paused = m[2] === 'pause';
      saveState();
      const t = live.get(m[1]);
      if (t) { if (e.paused) t.pause(); else t.resume(); }
      return json(res, 200, { ok: true, paused: e.paused });
    }
    if ((m = /^\/api\/torrents\/([a-f0-9]{40})\/keep$/.exec(p)) && req.method === 'POST') {
      const e = entry(m[1]);
      if (!e) return json(res, 404, { error: 'Torrent not found' });
      let keep = !e.keep;
      try { const b = JSON.parse((await readBody(req, 4096)).toString() || '{}');
        if (typeof b.keep === 'boolean') keep = b.keep; } catch {}
      e.keep = keep;
      saveState();
      return json(res, 200, { ok: true, keep: e.keep,
        expiresAt: e.keep ? null : (e.addedAt ? e.addedAt + EXPIRY_MS : null) });
    }
    if ((m = /^\/api\/torrents\/([a-f0-9]{40})\/torrent-file$/.exec(p)) && req.method === 'GET') {
      const e = entry(m[1]);
      const tf = path.join(DATA_DIR, 'torrents', m[1] + '.torrent');
      if (!fs.existsSync(tf)) return json(res, 404, { error: '.torrent file not saved yet (metadata still loading)' });
      const bytes = fs.readFileSync(tf);
      cors(res);
      res.writeHead(200, { 'Content-Type': 'application/x-bittorrent',
        'Content-Disposition': `attachment; filename="${safeName((e && e.name) || m[1])}.torrent"`,
        'Content-Length': bytes.length, 'Cache-Control': 'private, no-store' });
      return res.end(bytes);
    }
    return json(res, 404, { error: 'Not found' });
  } catch (err) {
    console.error('[seedplay]', err);
    if (!res.headersSent) json(res, 500, { error: String(err.message || err) });
    else res.destroy();
  }
});
server.listen(PORT, HOST, () => console.log(`[seedplay] v${VERSION} on http://${HOST}:${PORT}`));
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { flushState(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref(); });
