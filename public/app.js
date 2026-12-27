'use strict';
const $ = (id) => document.getElementById(id);
let torrents = [], expanded = new Set(), openMenu = null, pollTimer = null;
let chipFilter = 'all', diskFree = null, diskTotal = null;
const speedHist = new Map(); // hash -> [downSpeed,...]
const pinned = () => { try { return new Set(JSON.parse(localStorage.getItem('seedplay.library') || '[]')); } catch { return new Set(); } };
function setPinned(hash, on) {
  const s = pinned(); on ? s.add(hash) : s.delete(hash);
  localStorage.setItem('seedplay.library', JSON.stringify([...s]));
}

const fmtBytes = (n) => { if (n == null) return '—'; const u = ['B','KB','MB','GB','TB']; let i = 0;
  while (n >= 1024 && i < 4) { n /= 1024; i++; } return n.toFixed(n >= 100 || i === 0 ? 0 : 1) + ' ' + u[i]; };
const fmtSpeed = (n) => fmtBytes(n || 0) + '/s';
const fmtEta = (s) => { if (s == null) return '—'; if (s < 60) return s + 's';
  if (s < 3600) return Math.floor(s/60) + 'm ' + (s%60) + 's';
  if (s < 86400) return Math.floor(s/3600) + 'h ' + Math.floor(s%3600/60) + 'm';
  return Math.floor(s/86400) + 'd ' + Math.floor(s%86400/3600) + 'h'; };
const fmtDate = (ms) => ms ? new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '';
function expiryText(t) {
  if (t.keep) return 'Vault · kept forever';
  if (!t.expiresAt) return '';
  const left = t.expiresAt - Date.now();
  if (left <= 0) return 'Expiring…';
  return 'Expires in ' + fmtEta(Math.round(left / 1000));
}
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls;
  if (text != null) e.textContent = text; return e; }
function btn(label, cls, fn, title) { const b = el('button', 'btn small ' + (cls || ''), label); b.type = 'button';
  if (title) b.title = title; b.addEventListener('click', fn); return b; }

async function api(path, opts = {}) {
  const r = await fetch(path, { ...opts, headers: { ...(opts.headers || {}) } });
  let data = null; try { data = await r.json(); } catch {}
  if (!r.ok) { const e = new Error((data && data.error) || ('Server error ' + r.status));
    e.status = r.status; e.pinRequired = !!(data && data.pinRequired); throw e; }
  return data;
}
function setStatus(on, text) {
  const cls = 'dot ' + (on ? 'on' : 'off');
  if ($('dot').className !== cls) $('dot').className = cls;
  if ($('statusText').textContent !== text) $('statusText').textContent = text;
}

async function refresh() {
  try {
    const data = await api('/api/torrents');
    torrents = data.torrents;
    diskFree = data.diskFree; diskTotal = data.diskTotal;
    setStatus(true, 'Connected');
    for (const t of torrents) {
      const h = speedHist.get(t.hash) || [];
      h.push(t.down || 0); if (h.length > 40) h.shift();
      speedHist.set(t.hash, h);
    }
    render();
  } catch (e) { setStatus(false, 'Offline'); }
}
function startPolling() { stopPolling(); pollTimer = setInterval(() => { if (!document.hidden) refresh(); }, 1800); }
function stopPolling() { if (pollTimer) clearInterval(pollTimer); }


// ---------- PIN (asked to start a download, delete, or download files) ----------
let pinResolve = null, pinReject = null;
function askPin() {
  return new Promise((resolve, reject) => {
    pinResolve = resolve; pinReject = reject;
    $('pinError').textContent = ''; $('pinInput').value = '';
    $('pinModal').classList.remove('hidden');
    setTimeout(() => $('pinInput').focus(), 60);
  });
}
function closePin(err) {
  $('pinModal').classList.add('hidden');
  const res = pinResolve, rej = pinReject; pinResolve = pinReject = null;
  if (err) { if (rej) rej(err); } else if (res) res();
}
async function unlockPin() {
  const pin = $('pinInput').value.trim();
  if (!/^[0-9]{6}$/.test(pin)) { $('pinError').textContent = 'Enter 6 digits.'; return; }
  $('pinUnlock').disabled = true;
  try {
    const r = await fetch('/api/pin/verify', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || ('Server error ' + r.status));
    closePin(null); // unlock cookie set by the Worker (30 min)
  } catch (e) { $('pinError').textContent = e.message; $('pinInput').value = ''; $('pinInput').focus(); }
  finally { $('pinUnlock').disabled = false; }
}
$('pinUnlock').addEventListener('click', unlockPin);
$('pinCancel').addEventListener('click', () => closePin(new Error('cancelled')));
$('pinInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') unlockPin(); });
$('pinInput').addEventListener('input', (e) => {
  e.target.value = e.target.value.replace(/[^0-9]/g, '').slice(0, 6);
  if (e.target.value.length === 6) unlockPin();
});
async function ensureUnlocked() {
  try {
    const d = await fetch('/api/pin/status').then((r) => r.json());
    if (d.unlocked) return;
  } catch {}
  await askPin();
}
// PIN-gated API call: ask PIN first if locked, and if the Worker still
// answers 401 pinRequired (cookie expired mid-flow), ask and retry once.
async function gatedApi(path, opts = {}) {
  await ensureUnlocked();
  try { return await api(path, opts); }
  catch (e) {
    if (e.pinRequired || e.status === 401) { await askPin(); return api(path, opts); }
    throw e;
  }
}
async function downloadLink(hash, i) {
  await ensureUnlocked();
  return `${location.origin}/file/${hash}/${i}?download=1`;
}
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; }
  catch { prompt('Copy this:', t); return false; }
}

// ---------- library ----------
function visibleTorrents() {
  const q = $('filter').value.trim().toLowerCase();
  const pins = pinned();
  let list = torrents.filter((t) => {
    if (q && !t.name.toLowerCase().includes(q)) return false;
    if (chipFilter === 'library') return pins.has(t.hash);
    if (chipFilter === 'vault') return !!t.keep;
    if (chipFilter === 'downloading') return !t.done && !t.paused && !t.error;
    if (chipFilter === 'done') return !!t.done;
    return true;
  });
  list.sort((a, b) => (pins.has(b.hash) - pins.has(a.hash)) || ((b.addedAt || 0) - (a.addedAt || 0)));
  return list;
}
function render() {
  const box = $('library'); box.textContent = '';
  const list = visibleTorrents();
  if (!list.length) {
    const empty = el('div', 'empty');
    if (torrents.length) {
      empty.append(el('p', 'muted', 'No matches.'));
    } else {
      empty.append(el('p', 'muted', 'No torrents yet.'));
    }
    box.append(empty); return;
  }
  for (const t of list) box.append(torrentCard(t));
}

function posterFor(t) {
  const words = t.name.replace(/[^a-zA-Z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  const initials = (words.slice(0, 2).map((w) => w[0]).join('') || 'SP').toUpperCase();
  const hue = 205 + (parseInt((t.hash || '0').slice(0, 4), 16) % 26); // subtle blue-grey variation only
  const poster = el('div', 'poster');
  poster.style.background =
    `linear-gradient(155deg,hsl(${hue} 32% 30%),hsl(${hue + 8} 36% 20%) 65%,hsl(${hue + 14} 40% 15%))`;
  poster.append(el('span', null, initials));
  poster.append(el('small', null, t.done ? 'READY' : t.paused ? 'PAUSED' : ''));
  return poster;
}
function flowPill(cls, title, sub) {
  const p = el('div', 'fpill ' + cls);
  p.append(el('b', null, title), el('span', null, sub));
  return p;
}
function connector(cls, label, speed, active) {
  const c = el('div', 'conn ' + cls);
  c.append(el('span', 'clabel', label));
  const line = el('span', 'line');
  if (active && speed > 0) {
    const dur = Math.max(0.35, Math.min(2.2, 2.2 - Math.log10(speed + 1) * 0.26));
    line.style.setProperty('--flow-dur', dur.toFixed(2) + 's');
  }
  c.append(line);
  return c;
}
function drawSpark(canvas, hist) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || 600, h = 38;
  canvas.width = w * dpr; canvas.height = h * dpr;
  const ctx = canvas.getContext('2d'); ctx.scale(dpr, dpr);
  const max = Math.max(...hist, 1);
  const pts = hist.map((v, i) => [hist.length === 1 ? w : (i / (hist.length - 1)) * w,
                                  h - 3 - (v / max) * (h - 8)]);
  const grad = ctx.createLinearGradient(0, 0, w, 0);
  grad.addColorStop(0, '#4da3ff'); grad.addColorStop(1, '#2dd4bf');
  ctx.beginPath();
  pts.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
  ctx.strokeStyle = grad; ctx.lineWidth = 2.2; ctx.lineJoin = 'round'; ctx.stroke();
  ctx.lineTo(w, h); ctx.lineTo(0, h); ctx.closePath();
  const fill = ctx.createLinearGradient(0, 0, 0, h);
  fill.addColorStop(0, 'rgba(77,163,255,.28)'); fill.addColorStop(1, 'rgba(77,163,255,0)');
  ctx.fillStyle = fill; ctx.fill();
}

function torrentCard(t) {
  const pct = Math.round((t.progress || 0) * 100);
  const state = t.error ? 'error' : t.paused ? 'paused' : t.done ? 'done' : 'downloading';
  const card = el('article', 'torrent' +
    (state === 'done' ? ' isDone' : state === 'paused' ? ' isPaused' :
     (t.down || 0) === 0 ? ' isIdle' : ''));
  const head = el('div', 'tHead');
  head.append(posterFor(t));
  const main = el('div', 'tMain');
  main.append(el('h3', null, t.name));
  const meta = el('div', 'tMeta');
  const metaBits = [
    t.size ? fmtBytes(t.size) : 'Size unknown',
    `${fmtBytes(t.downloaded)} downloaded`,
    state === 'done' ? 'Done' : state === 'paused' ? 'Paused' :
      state === 'error' ? 'Error' : (t.ready ? 'Downloading' : 'Fetching metadata…'),
  ];
  if (!t.done && !t.paused && t.eta != null) metaBits.push('ETA ' + fmtEta(t.eta));
  if (t.addedAt) metaBits.push('Added ' + fmtDate(t.addedAt));
  metaBits.forEach((s) => meta.append(el('span', null, s)));
  const exp = expiryText(t);
  if (exp) meta.append(el('span', t.keep ? 'keepTag' : null, exp));
  main.append(meta);

  // live flow: Swarm -> VPS cache -> You
  const flow = el('div', 'flow');
  flow.append(flowPill('swarm', 'Swarm', `${t.peers || 0} peer${t.peers === 1 ? '' : 's'}`));
  flow.append(connector('c1',
    state === 'paused' ? 'paused' : state === 'done' ? 'complete' : '⬇ ' + fmtSpeed(t.down),
    t.down, state === 'downloading'));
  flow.append(flowPill('cache', 'VPS cache', pct + '%'));
  flow.append(connector('c2',
    state === 'done' ? 'ready ⬇' : '⬆ ' + fmtSpeed(t.up),
    Math.max(t.up || 0, state === 'done' ? 1e6 : 0), state !== 'paused'));
  flow.append(flowPill('you', 'You',
    state === 'done' ? 'download now' : state === 'paused' ? 'paused' : 'waiting…'));
  main.append(flow);

  const barRow = el('div', 'barRow');
  const bar = el('div', 'bar'); const fill = el('i'); fill.style.width = pct + '%';
  bar.append(fill);
  barRow.append(bar, el('span', 'barPct', pct + '%'));
  main.append(barRow);

  const hist = speedHist.get(t.hash) || [];
  if (state === 'downloading' && hist.length > 1) {
    const canvas = el('canvas', 'spark');
    canvas.title = 'Download speed history';
    main.append(canvas);
    requestAnimationFrame(() => drawSpark(canvas, hist));
  }

  if (t.error) main.append(el('p', 'banner err', '⚠ ' + t.error));
  else if (state === 'done') main.append(el('p', 'banner done',
    '✓ Ready' + (t.keep ? ' · Vault' : ' · Auto-deletes after download')));

  head.append(main);
  card.append(head);
  card.append(actionsFor(t, state));

  if (expanded.has(t.hash) && t.files.length) {
    const files = el('div', 'files');
    for (const f of t.files) files.append(fileRow(t, f));
    card.append(files);
  }
  return card;
}

function actionsFor(t, state) {
  const actions = el('div', 'actions');
  const pins = pinned();
  actions.append(btn(t.keep ? '✓ In Vault' : 'Save to Vault', t.keep ? 'toggleOn' : '', async () => {
    try { await api(`/api/torrents/${t.hash}/keep`, { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ keep: !t.keep }) }); refresh(); }
    catch (e) { alert(e.message); } },
    t.keep ? 'Remove from Vault (7-day expiry applies again)' : 'Keep forever — no auto-expiry'));
  actions.append(btn(pins.has(t.hash) ? '★ In library' : 'Add to library', pins.has(t.hash) ? 'toggleOn' : '', () => {
    setPinned(t.hash, !pins.has(t.hash)); render(); }, 'Pin to the top of your library (this browser)'));
  if (t.files.length) actions.append(btn(expanded.has(t.hash) ? 'Hide files' : `Files (${t.files.length})`, '', () => {
    expanded.has(t.hash) ? expanded.delete(t.hash) : expanded.add(t.hash); render(); }));
  if (t.files.length > 1) actions.append(btn('⬇ ZIP', '', async () => {
    try { await ensureUnlocked(); location.href = `/zip/${t.hash}`; }
    catch (e) { if (e.message !== 'cancelled') alert(e.message); } },
    'Download whole torrent as ZIP'));
  actions.append(btn(t.paused ? '▶ Resume' : '⏸ Pause', '', async () => {
    try { await api(`/api/torrents/${t.hash}/${t.paused ? 'resume' : 'pause'}`, { method: 'POST' }); refresh(); }
    catch (e) { alert(e.message); } }));
  actions.append(el('span', 'spacer'));
  actions.append(btn('⬇ .torrent', 'icon', async () => {
    try {
      await ensureUnlocked();
      let r = await fetch(`/api/torrents/${t.hash}/torrent-file`);
      if (r.status === 401) { await askPin(); r = await fetch(`/api/torrents/${t.hash}/torrent-file`); }
      if (!r.ok) { const d = await r.json().catch(() => ({}));
        throw new Error(d.error || 'Not available yet'); }
      const blob = await r.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = t.name.replace(/["\r\n/\\]/g, '_').slice(0, 120) + '.torrent';
      a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    } catch (e) { if (e.message !== 'cancelled') alert(e.message); } }, 'Download .torrent file'));
  const copyBtn = btn('🔗', 'icon', async (ev) => {
    if (!t.magnet) return;
    if (await copyText(t.magnet)) { ev.currentTarget.textContent = '✓';
      setTimeout(() => { ev.currentTarget.textContent = '🔗'; }, 1800); } }, 'Copy magnet link');
  if (!t.magnet) copyBtn.disabled = true;
  actions.append(copyBtn);

  const menu = el('details', 'menu');
  if (openMenu === t.hash) menu.open = true;
  const summary = el('summary', 'btn small icon', '⋯'); summary.title = 'More actions';
  summary.addEventListener('click', () => { openMenu = openMenu === t.hash ? null : t.hash; });
  const pop = el('div', 'menuPop');
  pop.append(btn('Remove from list', '', async () => {
    if (!confirm('Remove from library? Downloaded files stay on the server.')) return;
    try { await gatedApi(`/api/torrents/${t.hash}`, { method: 'DELETE' }); openMenu = null; refresh(); }
    catch (e) { if (e.message !== 'cancelled') alert(e.message); } }));
  pop.append(btn('Delete + files', 'danger', async () => {
    if (!confirm('Delete this torrent AND its downloaded files from the server?')) return;
    try { await gatedApi(`/api/torrents/${t.hash}?files=1`, { method: 'DELETE' }); openMenu = null; refresh(); }
    catch (e) { if (e.message !== 'cancelled') alert(e.message); } }));
  menu.append(summary, pop);
  actions.append(menu);
  return actions;
}

function fileRow(t, f) {
  const row = el('div', 'file');
  const name = el('div', 'fname');
  name.append(el('div', null, f.path));
  name.append(el('div', 'muted small', fmtBytes(f.size) +
    (f.progress != null ? ' · ' + Math.round(f.progress * 100) + '% on server' : '') +
    (f.downloaded ? ' · downloaded ✓' : '')));
  if (f.progress != null && f.progress < 1) {
    const fb = el('div', 'fbar'); const fi = el('i');
    fi.style.width = Math.round(f.progress * 100) + '%'; fb.append(fi); name.append(fb);
  }
  row.append(name);
  const btns = el('div', 'fbtns');
  btns.append(btn('⬇ Download', 'primary', async () => {
    try { location.href = await downloadLink(t.hash, f.i); }
    catch (err) { if (err.message !== 'cancelled') alert(err.message); } }));
  btns.append(btn('Copy link', '', async (ev) => {
    try { if (await copyText(await downloadLink(t.hash, f.i))) {
      ev.currentTarget.textContent = 'Copied ✓';
      setTimeout(() => { ev.currentTarget.textContent = 'Copy link'; }, 2200); } }
    catch (err) { if (err.message !== 'cancelled') alert(err.message); }
  }, 'Copy download link (PIN required)'));
  row.append(btns);
  return row;
}

// ---------- add ----------
async function addMagnet() {
  const v = $('magnet').value.trim(); if (!v) return;
  try {
    await ensureUnlocked(); // PIN first — nothing starts without it
    $('addMsg').textContent = 'Adding…';
    await gatedApi('/api/torrents', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ magnet: v }) });
    $('magnet').value = ''; $('addMsg').textContent = 'Added ✓';
    refresh();
  } catch (e) { $('addMsg').textContent = e.message === 'cancelled' ? '' : '✗ ' + e.message; }
}
async function addTorrentFile(file) {
  if (!file) return;
  try {
    await ensureUnlocked(); // PIN first — nothing starts without it
    $('addMsg').textContent = 'Uploading ' + file.name + '…';
    await gatedApi('/api/torrents/file', { method: 'POST',
      headers: { 'Content-Type': 'application/x-bittorrent' }, body: await file.arrayBuffer() });
    $('addMsg').textContent = 'Added ✓'; refresh();
  } catch (e) { $('addMsg').textContent = e.message === 'cancelled' ? '' : '✗ ' + e.message; }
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
$('chips').addEventListener('click', (e) => {
  const chip = e.target.closest('.chip'); if (!chip) return;
  chipFilter = chip.dataset.filter;
  document.querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', c === chip));
  render();
});

// init
refresh(); startPolling();
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
