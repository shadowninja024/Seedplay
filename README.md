# SeedPlay v1.3.4

Your private torrent **download manager** — like webtor.io, but yours,
with no ads, no speed cap and no subscription:

> Paste a magnet link on the website → enter your 6-digit PIN → your
> VPS downloads the torrent → download the files (or the whole torrent
> as ZIP) to your phone/PC.

No streaming, no torrent search. You bring your own magnet links, for
files you have the right to download.

## How it works

```
┌──────────────────────────────┐      ┌──────────────────────────────┐
│  Cloudflare Worker           │      │  Your VPS (backend)          │
│  seedplay.shadowninja.       │ ───▶ │  Node.js + WebTorrent        │
│  workers.dev                 │ HTTPS│  joins the torrent swarm,    │
│  - serves the website        │ via  │  downloads to disk, serves   │
│  - proxies /api, /file, /zip │Tunnel│  files back                  │
│  - PIN gate: add/delete/files│      │  (127.0.0.1 only, no ports)  │
└──────────────────────────────┘      └──────────────────────────────┘
        GitHub repo = source for both parts
```

- **Website = PIN only.** There is no URL system on the website: no
  setup screen, no backend URL field, nothing to paste. The only thing
  the site ever asks for is your **6-digit PIN** — to **start a
  download** (magnet or `.torrent`), to **delete** a torrent, and to
  **download files**. A Cloudflare Worker (`public/` + `worker/`) serves
  the site and proxies API/download requests to your VPS; viewing the
  list, pause/resume and Vault need no PIN.
- **Backend** (`backend/`): lightweight Node.js app on your VPS,
  reachable only through a Cloudflare Tunnel. Its URL is hidden inside
  a Cloudflare secret — the website never shows it, and there is no
  setup screen on the site.
- **GitHub** holds the code. Cloudflare redeploys the Worker from
  GitHub automatically on every push; the VPS pulls updates with
  `git pull`.

## What you need

| Thing | Notes |
|---|---|
| GitHub account | This repo: `shadowninja024/Seedplay` |
| Cloudflare account | Free plan is enough (Workers) |
| A VPS | Ubuntu or Debian, 1 CPU / 2 GB RAM is enough. Disk space = how much you can download at once |
| SSH access to the VPS | Root login (or a user with `sudo`) |

Everything else — **git, curl, ca-certificates, gnupg, Node.js 22,
cloudflared and Tailscale** — the installer downloads and installs
automatically, in one go, on a fresh VPS. It never assumes any tool is
already there. The only manual step in the whole setup is logging in to
Tailscale once (Step B4).

Total setup time: about 10 minutes.

---

## Step A — Website on Cloudflare Workers (one time)

The repo already contains `wrangler.toml` (Worker name `seedplay`,
static site from `public/`, Worker handles `/api/*`, `/file/*`,
`/zip/*`). Connect the repo once:

1. Open [dash.cloudflare.com](https://dash.cloudflare.com) → **Workers
   & Pages** → **Create** → **Import a repository** (Workers Builds).
2. Select **`shadowninja024/Seedplay`**, branch `main`, deploy command
   `npx wrangler deploy`. Deploy.
3. Your site is `https://seedplay.shadowninja.workers.dev` (your own
   workers.dev subdomain). It shows the SeedPlay page with a `v1.3.4`
   badge. It says "Offline" until Steps B + C are done — normal.

> Every push to GitHub redeploys the Worker + website automatically.

## Step B — Backend on a brand-new VPS (one time)

### B1. Log in to the VPS with SSH

```bash
ssh root@YOUR_VPS_IP
```

Replace `YOUR_VPS_IP` with the real IP, e.g. `ssh root@203.0.113.10`.
Type `yes` if it asks about the host key, then enter your password.

### B2. One command — installs everything

```bash
apt-get update && apt-get install -y git curl && git clone https://github.com/shadowninja024/Seedplay.git /opt/seedplay && bash /opt/seedplay/backend/install.sh
```

That single command installs **all** required tools and sets up
SeedPlay. Nothing needs to pre-exist on the VPS except apt itself.

### B3. What the installer does for you (all in one run)

1. `apt-get update` + installs **git, curl, ca-certificates, gnupg**.
2. Installs/upgrades **Node.js 22 LTS** if Node is missing or older than 22 (WebTorrent 3 requires Node ≥22).
3. Installs SeedPlay's Node dependencies (`npm install` in `backend/`).
4. Creates the **`seedplay`** systemd service: backend on
   `127.0.0.1:8791` (localhost only), starts on boot, restarts on
   failure, max 1.5 GB RAM.
5. Downloads and installs **cloudflared** if missing.
6. Creates the **`seedplay-tunnel`** systemd service: a free Cloudflare
   quick tunnel giving the backend a public
   `https://….trycloudflare.com` URL with HTTPS, no ports to open.
7. Installs **Tailscale** if missing, configures it in
   **userspace-networking mode** (works even on VPSes with no
   `/dev/net/tun` device), starts it, and — once you're logged in —
   enables **Tailscale Funnel**, giving a **permanent**
   `https://….ts.net` backend URL that never changes.
8. Prints the **permanent Backend URL** (recommended) and the temporary
   quick-tunnel URL (fallback) at the end.

If Tailscale isn't logged in yet, the installer does **not** hang: it
finishes everything else and tells you the one manual step (B4).
Tailscale/Funnel problems never fail the whole install — you get a clear
warning and the quick-tunnel URL still works.

### B4. Log in to Tailscale (only manual step, one time)

If the installer says Tailscale login is needed:

```bash
tailscale up
```

Open the login link it prints and sign in (free account). If Tailscale
asks, enable **HTTPS** and **Funnel** for your tailnet (one-time
toggles; the installer also prints the enable-Funnel link if Funnel
isn't enabled yet). Then re-run the installer — it finishes the
permanent-URL setup automatically:

```bash
bash /opt/seedplay/backend/install.sh
```

### B5. Copy the permanent Backend URL

```
================ SeedPlay ready ================
PERMANENT Backend URL (recommended): https://your-vps.your-tailnet.ts.net
Temporary Backend URL (fallback)   : https://random-words.trycloudflare.com
```

Use the **permanent** `….ts.net` URL as the `BACKEND_URL` secret in
Step C — it survives reboots and never needs editing again. **Keep it
private** — anyone who knows it can talk to the backend directly and
bypass the PIN (see Security notes).

### B6. Verify the backend (optional)

```bash
systemctl status seedplay seedplay-tunnel --no-pager
curl http://127.0.0.1:8791/api/health
```

Both services `active (running)`, health prints
`{"ok":true,"version":"1.3.4",...}`.

## Step C — Add the two Cloudflare secrets (one time)

This is the **only** URL setup, and it happens once in the Cloudflare
dashboard — never on the website. Your PIN and the backend URL live as
Cloudflare secrets, never in GitHub, never shown on the site.

1. Cloudflare dashboard → **Workers & Pages** → **seedplay** →
   **Settings** → **Variables and Secrets** → **Add**.
2. Type: **Secret**. Name: `DOWNLOAD_PIN`. Value: your own 6 digits,
   e.g. `246810` (pick yours). **Save**.
3. **Add** again. Type: **Secret**. Name: `BACKEND_URL`. Value: the
   permanent Backend URL from Step B5 (`https://….ts.net`). **Save**.
4. **Deploy** / retry the latest deployment so the Worker picks up the
   secrets (Deployments tab → ⋯ → Retry deployment), if Cloudflare
   doesn't apply them automatically.
5. Open your site and refresh — status should turn **Connected**
   (green dot). No setup screen, nothing to paste on the website.

> **Using the temporary trycloudflare URL instead?** It changes
> whenever the tunnel/VPS restarts; get the fresh one with
> `journalctl -u seedplay-tunnel | grep trycloudflare | tail -1` and
> edit the **`BACKEND_URL` secret**. The permanent Tailscale URL
> (Step B4/B5) avoids this entirely — recommended.

> **Change your PIN?** Edit the **`DOWNLOAD_PIN` secret** in Cloudflare
> and save/deploy. Done.

## Step D — Use it

1. **Add a torrent:** paste a magnet link (or 40-character infohash)
   and tap **Add**, or drop / choose / paste a `.torrent` file. The
   site asks for your **6-digit PIN** first — nothing starts without
   it (unlock lasts 30 minutes, so repeat adds in that window don't
   re-ask).
2. **Watch it download on the VPS:** each card shows a live
   **Swarm → VPS cache → You** flow (peers, speeds, cache %), a speed
   sparkline, progress and ETA. Filter with the
   **All / Library / Vault / Downloading / Done** chips or search.
3. **Download to your device:** tap **Download** on any file, **Copy
   link**, **ZIP** for the whole torrent, or the **.torrent** icon.
   Downloading files also asks for the PIN if the 30-minute unlock
   has expired. Viewing the list and pause/resume never ask for the
   PIN; deleting does. Downloads support resume (Range).
4. **Pause / Resume / Remove / Delete:** buttons on each card.
   *Remove* keeps files on the VPS; *Delete + files* erases them.
5. **Vault & Library:** **Save to Vault** keeps a torrent forever (no
   auto-expiry, no auto-delete after download). **Add to library**
   pins it to the top in this browser.
6. **Automatic cleanup (saves VPS space):** as soon as you have fully
   downloaded a torrent to your device — the whole **ZIP**, its only
   file, or **every file** one by one — it is deleted from the VPS
   immediately (torrent + files). Partial or aborted downloads never
   delete anything, and downloading the `.torrent` file doesn't count.
   Vault torrents are exempt. Anything never downloaded still
   auto-deletes (with files) after **7 days** as a backstop.

### Built-in limits (protect your small VPS)

| Limit | Default |
|---|---|
| Active torrents at once | 3 |
| Max size per torrent | 50 GB |
| Disk check | Refuses adds that won't fit in free disk space |
| Auto-delete | Immediately after full download to your device (Vault exempt) |
| Auto-expiry | 7 days if never downloaded (Vault torrents never expire) |
| PIN unlock | 30 minutes; 5 wrong PINs → locked 5 minutes |
| Backend RAM cap | 1.5 GB (systemd `MemoryMax`) |

---

## Updating SeedPlay later

1. **Website + Worker:** update themselves (Cloudflare auto-deploys
   from GitHub). Hard-refresh if you still see the old version badge.
   Secrets (`DOWNLOAD_PIN`, `BACKEND_URL`) are kept across deploys.
2. **VPS backend:** SSH in and run:

   ```bash
   cd /opt/seedplay && git pull && bash backend/install.sh
   ```

   Settings, torrent list and downloaded files are preserved. The
   permanent Tailscale URL stays the same, so `BACKEND_URL` in
   Cloudflare needs no change. (Only if you use the temporary
   trycloudflare URL and it changed, update that secret — Step C.)

## Everyday VPS commands

| Task | Command |
|---|---|
| Backend status | `systemctl status seedplay --no-pager` |
| Tunnel status | `systemctl status seedplay-tunnel --no-pager` |
| Backend logs (live) | `journalctl -u seedplay -f` |
| Tunnel logs (live) | `journalctl -u seedplay-tunnel -f` |
| Permanent backend URL | `tailscale funnel status` |
| Temporary tunnel URL | `journalctl -u seedplay-tunnel \| grep trycloudflare \| tail -1` |
| Tailscale status | `tailscale status` |
| Restart backend | `systemctl restart seedplay` |
| Restart tunnel (new URL!) | `systemctl restart seedplay-tunnel` |
| Stop everything | `systemctl stop seedplay seedplay-tunnel` |
| Start everything | `systemctl start seedplay seedplay-tunnel` |
| Health check | `curl http://127.0.0.1:8791/api/health` |
| Disk space | `df -h /` and `du -sh /opt/seedplay/backend/downloads` |
| Downloaded files live in | `/opt/seedplay/backend/downloads/` |

All services start automatically on VPS reboot. The permanent
Tailscale URL is unchanged by reboots; only the temporary
trycloudflare URL changes.

## Troubleshooting

**Website says "Offline"**
Check the backend and permanent URL on the VPS:
```bash
curl http://127.0.0.1:8791/api/health
tailscale status
tailscale funnel status
```
If you used the temporary trycloudflare URL, it probably changed —
get the fresh one (`journalctl -u seedplay-tunnel | grep trycloudflare
| tail -1`) and put it in the **`BACKEND_URL` secret** in Cloudflare,
save/deploy, refresh. Better: finish Step B4 for the permanent URL.

**Tailscale / Funnel problems**
The installer configures userspace networking automatically (no
`/dev/net/tun` needed) and warns instead of failing. If Funnel says it
isn't enabled, open the link it prints, approve, and re-run
`bash /opt/seedplay/backend/install.sh`. Logs:
`journalctl -u tailscaled --no-pager -n 30 -l`.

**PIN modal says "DOWNLOAD_PIN secret not set in Cloudflare"**
Add the secret (Step C): name exactly `DOWNLOAD_PIN`, value exactly
6 digits, type **Secret**, then deploy/retry deployment.

**"Backend unreachable" / "BACKEND_URL secret not set"**
Add/fix the `BACKEND_URL` secret (Step C) — value is the full
`https://….trycloudflare.com` URL, no trailing path.

**Wrong PIN / "Too many wrong PINs"**
Wait 5 minutes after a lockout, or check/change the `DOWNLOAD_PIN`
secret value in Cloudflare.

**Installer / apt errors**
The installer installs git, curl, ca-certificates, gnupg, Node.js 22,
cloudflared and Tailscale itself; it needs Debian/Ubuntu with
`apt-get` and internet access. On other distros, install those tools
manually first, then re-run `bash /opt/seedplay/backend/install.sh`.

**Torrent stuck at 0 peers / 0%**
The VPS joins the real swarm, so the torrent itself has no reachable
seeders, or the magnet is dead. Try another magnet to confirm.

**Download to phone is slow**
Speed = slowest of seeders → VPS, VPS upload, tunnel, your connection.
The website sets no speed cap.

**"Not enough disk space" / torrent rejected**
Check `df -h /`. Delete old torrents (*Delete + files*) or wait for
7-day expiry. Torrents over 50 GB are rejected by design.

**Website shows an old version**
Hard-refresh: `Ctrl+Shift+R` on PC; close/reopen the tab on phone.

**Backend won't start**
```bash
journalctl -u seedplay -n 50 --no-pager
```
Common: port 8791 taken, or a broken update — re-run
`cd /opt/seedplay && git pull && bash backend/install.sh`.

## Security notes

- **Starting downloads, deleting, and downloading files are PIN-gated
  at Cloudflare.** The PIN lives only as the
  `DOWNLOAD_PIN` secret; unlock is a 30-minute HttpOnly cookie; 5 wrong
  tries locks PIN entry for 5 minutes (best effort per Cloudflare
  location).
- The **backend URL is hidden** in the `BACKEND_URL` secret and never
  shown on the website. The backend itself has no login: **anyone who
  learns the backend URL directly could bypass the PIN** and use the
  backend. Keep it private, never post it. If it leaks, restart the
  tunnel for a fresh URL and update the secret.
- Viewing the torrent list and pause/resume through the website need
  no PIN — anyone with the website URL can see the list. Adding,
  deleting and downloading files all need the PIN. Don't share the
  site URL publicly if that matters to you.
- Your VPS's IP joins the torrent swarm (like any torrent client).
  Only download content you have the right to download.

## Tuning (optional)

Edit the service (`systemctl edit seedplay`), add environment variables
under `[Service]`, then `systemctl restart seedplay`:

| Variable | Default | Meaning |
|---|---|---|
| `MAX_TORRENT_GB` | `50` | Reject torrents larger than this |
| `MAX_ACTIVE` | `3` | Max torrents downloading at once |
| `EXPIRY_DAYS` | `7` | Auto-delete torrents after this many days |
| `PORT` | `8791` | Backend port (tunnel must match) |
| `DOWNLOADS_DIR` | `backend/downloads` | Where torrent data is stored |
| `DATA_DIR` | `backend/data` | State and `.torrent` metadata |

## Uninstall

```bash
systemctl disable --now seedplay seedplay-tunnel
tailscale funnel --bg off 2>/dev/null || true
rm /etc/systemd/system/seedplay.service /etc/systemd/system/seedplay-tunnel.service
systemctl daemon-reload
rm -rf /opt/seedplay        # also deletes downloaded files
```
Then delete the `seedplay` Worker in Cloudflare if you want the site
gone too.

## Changelog

- **v1.3.4** — 2026-12-27: auto-delete after download — once a ZIP,
  a single-file torrent's file, or every file of a multi-file torrent
  has been fully downloaded to your device, the torrent and its files
  are deleted from the VPS immediately (space is tight). Vault
  torrents are exempt; partial/aborted/Range-partial downloads and
  `.torrent` downloads never trigger deletion; 7-day expiry remains
  as backstop. Downloaded-file tracking persists across restarts.
  Backend changed — VPS update needed (`git pull` + installer).
- **v1.3.3** — 2026-12-27: PIN now required to start a download
  (magnet/`.torrent` add) and to delete/remove, not only to download
  files; viewing the list stays open. Removed blinking animations
  (pulsing status dot, card fade-in restarting on every poll, progress
  shimmer). Worker/frontend only — no VPS update needed.
- **v1.3.2** — 2026-12-27: Node 22 (WebTorrent 3 requirement) +
  Tailscale login detection fix (no restart of a running tailscaled,
  30s wait for Running, diagnostic state printed).
- **v1.3.1** — 2026-12-27: installer installs ALL tools in one go
  (git/curl/ca-certificates/gnupg/Node 22/cloudflared/Tailscale),
  Tailscale in userspace-networking mode (no TUN needed) with Funnel
  for a permanent backend URL; only manual step is Tailscale login.
- **v1.3.0** — 2026-12-27: Cloudflare Worker serves site + proxies
  backend; downloads gated by 6-digit PIN from the `DOWNLOAD_PIN`
  secret, backend URL hidden in the `BACKEND_URL` secret; no setup
  screen on the website.
- **v1.2.1** — 2026-12-27: clean navy/blue colour palette.
- **v1.2.0** — 2026-12-27: dynamic Webtor-style minimal UI (live
  Swarm → VPS cache → You flow, speed sparklines, filter chips),
  Vault (keep forever, no auto-expiry), Library pins, download
  .torrent, copy magnet.
- **v1.1.0** — 2026-12-27: fresh-VPS installer auto-installs git/curl,
  Node.js 20 and cloudflared; full step-by-step README.
- **v1.0.1** — 2026-12-27: installer auto-installs Node.js 20 if missing.
- **v1.0.0** — 2026-12-27: first release (download manager, file/ZIP
  downloads, guards, auto-expiry, PWA shell).
