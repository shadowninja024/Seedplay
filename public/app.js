'use strict';
const $ = (id) => document.getElementById(id);
const store = {
  get url() { return (localStorage.getItem('seedplay.url') || '').replace(/\/+$/, ''); },
  get token() { return localStorage.getItem('seedplay.token') || ''; },
};
let torrents = [], expanded = new Set(), pollTimer = null;

const fmtBytes = (n) => { if (!n && n !== 0) return '—'; const u = ['B','KB','MB','GB','TB']; let i = 0;
  while (n >= 1024 && i < 4) { n /= 1024; i++; } return n.toFixed(n >= 100 || i === 0 ? 0 : 1) + ' ' + u[i]; };
const fmtSpeed = (n) => fmtBytes(n || 0) + '/s';
const fmtEta = (s) => { if (s == null) return '—'; if (s < 60) return s + 's';
  if (s < 3600) return Math.floor(s/60) + 'm ' + (s%60) + 's';
  return Math.floor(s/3600) + 'h ' + Math.floor(s%3600/60) + 'm'; };
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls;
  if (text != null) e.textContent = text; return e; }
function btn(label, cls, fn) { const b = el('button', 'btn small ' + (cls || ''), label); b.type = 'button';
  b.addEventListener('click', fn); return b; }

async function api(path, opts = {}) {
  if (!store.url) throw new Error('Set your backend URL in Settings first.');
  const r = await fetch(store.url + path, { ...opts,
    headers: { Authorization: 'Bearer ' + store.token, ...(opts.headers || {}) } });
  let data = null; try { data = await r.json(); } catch {}
  if (!r.ok) throw new Error((data && data.error) || ('Server error ' + r.status));
  return data;
}
function setStatus(on, text) { $('dot').className = 'dot ' + (on ? 'on' : 'off'); $('statusText').textContent = text; }

async function refresh() {
  if (!store.url || !store.token) { setStatus(false, 'Not connected'); $('setup').classList.remove('hidden'); return; }
  $('setup').classList.add('hidden');
  try {
    const data = await api('/api/torrents');
    torrents = data.torrents;
    setStatus(true, 'Connected');
    if (data.diskTotal) $('diskInfo').textContent =
      `Server disk: ${fmtBytes(data.diskTotal - data.diskFree)} used of ${fmtBytes(data.diskTotal)} (${fmtBytes(data.diskFree)} free)`;
    render();
  } catch (e) { setStatus(false, 'Offline'); }
}
function startPolling() { stopPolling(); pollTimer = setInterval(() => { if (!document.hidden) refresh(); }, 2000); }
function stopPolling() { if (pollTimer) clearInterval(pollTimer); }

async function signedLink(hash, i) {
  const d = await api(`/api/torrents/${hash}/files/${i}/link`);
  return { download: store.url + d.download };
}
async function copyText(t, msgEl) {
  try { await navigator.clipboard.writeText(t); if (msgEl) msgEl.textContent = 'Copied ✓ (link works 6 hours)'; }
  catch { prompt('Copy this link:', t); }
}

function render() {
  const q = $('filter').value.trim().toLowerCase();
  const box = $('library'); box.textContent = '';
  const list = torrents.filter((t) => !q || t.name.toLowerCase().includes(q));
  if (!list.length) { box.append(el('p', 'muted', torrents.length ? 'No match for that filter.' : 'Nothing here yet. Add a magnet link above.')); return; }
  for (const t of list) box.append(torrentCard(t));
}
function torrentCard(t) {
  const card = el('div', 'torrent');
  card.append(el('h3', null, t.name));
  if (t.error) card.append(el('p', 'error', t.error));
  const pct = Math.round((t.progress || 0) * 100);
  const meta = el('div', 'meta');
  [fmtBytes(t.size), pct + '%', '⬇ ' + fmtSpeed(t.down), '⬆ ' + fmtSpeed(t.up),
   t.peers + ' peers', 'ETA ' + fmtEta(t.eta), t.paused ? 'Paused' : (t.done ? 'Done' : 'Downloading')]
   .forEach((s) => meta.append(el('span', null, s)));
  card.append(meta);
  const bar = el('div', 'bar'); const fill = el('i'); fill.style.width = pct + '%'; bar.append(fill); card.append(bar);
  const actions = el('div', 'actions');
  if (t.files.length) actions.append(btn(expanded.has(t.hash) ? 'Hide files' : `Files (${t.files.length})`, '', () => {
    expanded.has(t.hash) ? expanded.delete(t.hash) : expanded.add(t.hash); render(); }));
  actions.append(btn(t.paused ? '▶ Resume' : '⏸ Pause', '', async () => {
    try { await api(`/api/torrents/${t.hash}/${t.paused ? 'resume' : 'pause'}`, { method: 'POST' }); refresh(); }
    catch (e) { alert(e.message); } }));
  if (t.files.length > 1) actions.append(btn('⬇ Download all (ZIP)', '', async () => {
    try { const d = await api(`/api/torrents/${t.hash}/zip-link`); location.href = store.url + d.zip; }
    catch (e) { alert(e.message); } }));
  actions.append(btn('Remove', '', async () => {
    if (!confirm('Remove from library? Downloaded files stay on the server.')) return;
    try { await api(`/api/torrents/${t.hash}`, { method: 'DELETE' }); refresh(); } catch (e) { alert(e.message); } }));
  actions.append(btn('Delete + files', 'danger', async () => {
    if (!confirm('Delete this torrent AND its downloaded files from the server?')) return;
    try { await api(`/api/torrents/${t.hash}?files=1`, { method: 'DELETE' }); refresh(); } catch (e) { alert(e.message); } }));
  card.append(actions);
  if (expanded.has(t.hash) && t.files.length) {
    const files = el('div', 'files');
    for (const f of t.files) files.append(fileRow(t, f));
    card.append(files);
  }
  return card;
}
function fileRow(t, f) {
  const row = el('div', 'file');
  const name = el('div', 'fname');
  name.append(el('div', null, f.path));
  name.append(el('div', 'muted small', fmtBytes(f.size) +
    (f.progress != null ? ' · ' + Math.round(f.progress * 100) + '%' : '')));
  row.append(name);
  const btns = el('div', 'fbtns');
  btns.append(btn('⬇ Download', 'primary', async () => {
    try { location.href = (await signedLink(t.hash, f.i)).download; } catch (err) { alert(err.message); } }));
  btns.append(btn('Copy download link', '', async (ev) => {
    try { await copyText((await signedLink(t.hash, f.i)).download, null); ev.target.textContent = 'Copied ✓';
      setTimeout(() => ev.target.textContent = 'Copy download link', 2000); } catch (err) { alert(err.message); } }));
  row.append(btns);
  return row;
}

// ---------- add ----------
async function addMagnet() {
  const v = $('magnet').value.trim(); if (!v) return;
  $('addMsg').textContent = 'Adding…';
  try {
    await api('/api/torrents', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ magnet: v }) });
    $('magnet').value = ''; $('addMsg').textContent = 'Added ✓ Metadata can take a moment.';
    refresh();
  } catch (e) { $('addMsg').textContent = '✗ ' + e.message; }
}
async function addTorrentFile(file) {
  if (!file) return;
  $('addMsg').textContent = 'Uploading ' + file.name + '…';
  try {
    await api('/api/torrents/file', { method: 'POST',
      headers: { 'Content-Type': 'application/x-bittorrent' }, body: await file.arrayBuffer() });
    $('addMsg').textContent = 'Added ✓'; refresh();
  } catch (e) { $('addMsg').textContent = '✗ ' + e.message; }
}
$('addBtn').addEventListener('click', addMagnet);
$('magnet').addEventListener('keydown', (e) => { if (e.key === 'Enter') addMagnet(); });
$('torrentFile').addEventListener('change', (e) => addTorrentFile(e.target.files[0]));
const drop = $('drop');
['dragover','dragenter'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave','drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', (e) => addTorrentFile(e.dataTransfer.files[0]));
document.addEventListener('paste', (e) => {
  const f = [...(e.clipboardData.files || [])].find((x) => /\.torrent$/i.test(x.name));
  if (f) addTorrentFile(f);
});
$('filter').addEventListener('input', render);

// ---------- settings ----------
$('settingsBtn').addEventListener('click', () => $('settings').classList.toggle('hidden'));
$('setupSettings').addEventListener('click', () => { $('settings').classList.remove('hidden'); $('backendUrl').focus(); });
$('saveSettings').addEventListener('click', () => {
  localStorage.setItem('seedplay.url', $('backendUrl').value.trim().replace(/\/+$/, ''));
  localStorage.setItem('seedplay.token', $('backendToken').value.trim());
  $('testResult').textContent = 'Saved ✓'; refresh();
});
$('testSettings').addEventListener('click', async () => {
  const url = $('backendUrl').value.trim().replace(/\/+$/, '');
  const token = $('backendToken').value.trim();
  $('testResult').textContent = 'Testing…';
  try {
    const h = await fetch(url + '/api/health').then((r) => r.json());
    if (!h.ok) throw new Error('health check failed');
    const r = await fetch(url + '/api/torrents', { headers: { Authorization: 'Bearer ' + token } });
    if (r.status === 401) throw new Error('server reached, but the token is wrong');
    if (!r.ok) throw new Error('server error ' + r.status);
    localStorage.setItem('seedplay.url', url); localStorage.setItem('seedplay.token', token);
    $('testResult').textContent = `✓ Connected (backend v${h.version})`;
    refresh();
  } catch (e) { $('testResult').textContent = '✗ ' + (e.message === 'Failed to fetch'
    ? 'could not reach that URL — check the tunnel is running and the URL is fresh' : e.message); }
});

// init
$('backendUrl').value = store.url; $('backendToken').value = store.token;
if (!store.url || !store.token) $('settings').classList.remove('hidden');
refresh(); startPolling();
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
