# SeedPlay v1.3.0

Your private torrent **download manager** — like webtor.io, but yours,
with no ads, no speed cap and no subscription:

> Paste a magnet link on the website → your VPS downloads the torrent →
> enter your 6-digit PIN → download the files (or the whole torrent as
> ZIP) to your phone/PC.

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
│  - PIN gate on downloads     │      │  (127.0.0.1 only, no ports)  │
└──────────────────────────────┘      └──────────────────────────────┘
        GitHub repo = source for both parts
```

- **Website = PIN only.** There is no URL system on the website: no
  setup screen, no backend URL field, nothing to paste. The only thing
  the site ever asks for is your **6-digit PIN**, and only when you
  download. A Cloudflare Worker (`public/` + `worker/`) serves the site
  and proxies API/download requests to your VPS; browsing, adding,
  pause/resume and delete need no PIN.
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

Everything else — **git, curl, Node.js 20, cloudflared** — the installer
downloads and installs automatically on a fresh VPS.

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
   workers.dev subdomain). It shows the SeedPlay page with a `v1.3.0`
   badge. It says "Offline" until Steps B + C are done — normal.

> Every push to GitHub redeploys the Worker + website automatically.

## Step B — Backend on a brand-new VPS (one time)

### B1. Log in to the VPS with SSH

```bash
ssh root@YOUR_VPS_IP
```

Replace `YOUR_VPS_IP` with the real IP, e.g. `ssh root@203.0.113.10`.
Type `yes` if it asks about the host key, then enter your password.

### B2. Install the two base tools and download SeedPlay

```bash
apt-get update && apt-get install -y git curl
git clone https://github.com/shadowninja024/Seedplay.git /opt/seedplay
bash /opt/seedplay/backend/install.sh
```

### B3. What the installer does for you

1. Installs **Node.js 20 LTS** if Node is missing or older than 18.
2. Installs SeedPlay's Node dependencies (`npm install` in `backend/`).
3. Creates the **`seedplay`** systemd service: backend on
   `127.0.0.1:8791` (localhost only), starts on boot, restarts on
   failure, max 1.5 GB RAM.
4. Downloads and installs **cloudflared** if missing.
5. Creates the **`seedplay-tunnel`** systemd service: a free Cloudflare
   quick tunnel giving the backend a public
   `https://….trycloudflare.com` URL with HTTPS, no ports to open.
6. Prints the **Backend URL** at the end.

### B4. Copy the Backend URL

```
================ SeedPlay ready ================
Backend URL : https://random-words-here.trycloudflare.com
Add this URL as the BACKEND_URL secret in Cloudflare ...
```

**Keep this URL private** — anyone who knows it can talk to the backend
directly and bypass the PIN (see Security notes).

### B5. Verify the backend (optional)

```bash
systemctl status seedplay seedplay-tunnel --no-pager
curl http://127.0.0.1:8791/api/health
```

Both services `active (running)`, health prints
`{"ok":true,"version":"1.3.0",...}`.

## Step C — Add the two Cloudflare secrets (one time)

This is the **only** URL setup, and it happens once in the Cloudflare
dashboard — never on the website. Your PIN and the backend URL live as
Cloudflare secrets, never in GitHub, never shown on the site.

1. Cloudflare dashboard → **Workers & Pages** → **seedplay** →
   **Settings** → **Variables and Secrets** → **Add**.
2. Type: **Secret**. Name: `DOWNLOAD_PIN`. Value: your own 6 digits,
   e.g. `246810` (pick yours). **Save**.
3. **Add** again. Type: **Secret**. Name: `BACKEND_URL`. Value: the
   Backend URL from Step B4 (`https://….trycloudflare.com`). **Save**.
4. **Deploy** / retry the latest deployment so the Worker picks up the
   secrets (Deployments tab → ⋯ → Retry deployment), if Cloudflare
   doesn't apply them automatically.
5. Open your site and refresh — status should turn **Connected**
   (green dot). No setup screen, nothing to paste on the website.

> **Tunnel URL changed?** (It changes whenever the tunnel/VPS restarts.)
> Get the fresh URL on the VPS:
> `journalctl -u seedplay-tunnel | grep trycloudflare | tail -1`
> then edit the **`BACKEND_URL` secret** in Cloudflare (same screen as
> above) and save/deploy. That's the only place it needs updating.
> Want a permanent backend URL? Add your own domain to Cloudflare and
> switch to a named tunnel — optional upgrade.

> **Change your PIN?** Edit the **`DOWNLOAD_PIN` secret** in Cloudflare
> and save/deploy. Done.

### Permanent backend URL (optional, recommended)

The free trycloudflare URL changes when the tunnel restarts, so you'd
have to edit the `BACKEND_URL` secret each time. With **Tailscale
Funnel** you get a permanent URL and never touch it again:

1. On the VPS, install Tailscale and log in (free account):
   ```bash
   curl -fsSL https://tailscale.com/install.sh | sh
   tailscale up
   ```
   Open the login link it prints and approve the machine. In the
   Tailscale admin console, enable **HTTPS** and **Funnel** for your
   tailnet if it asks (one-time toggles).
2. Expose SeedPlay permanently:
   ```bash
   tailscale funnel --bg 8791
   tailscale funnel status
   ```
   It shows a permanent URL like
   `https://your-vps.your-tailnet.ts.net`.
3. Put that URL as the **`BACKEND_URL` secret** in Cloudflare (Step C)
   instead of the trycloudflare one. Save/deploy.

Done — that URL survives reboots and tunnel restarts, so `BACKEND_URL`
never needs editing again. (You can then stop the quick tunnel:
`systemctl disable --now seedplay-tunnel` — optional. Keep the
`seedplay` service itself running.)

## Step D — Use it

1. **Add a torrent:** paste a magnet link (or 40-character infohash)
   and tap **Add**, or drop / choose / paste a `.torrent` file.
2. **Watch it download on the VPS:** each card shows a live
   **Swarm → VPS cache → You** flow (peers, speeds, cache %), a speed
   sparkline, progress and ETA. Filter with the
   **All / Library / Vault / Downloading / Done** chips or search.
3. **Download to your device:** tap **Download** on any file, **Copy
   link**, **ZIP** for the whole torrent, or the **.torrent** icon.
   The first download asks for your **6-digit PIN**; unlock lasts
   **30 minutes** in that browser. Browsing, adding, pause/resume and
   delete never ask for the PIN. Downloads support resume (Range).
4. **Pause / Resume / Remove / Delete:** buttons on each card.
   *Remove* keeps files on the VPS; *Delete + files* erases them.
5. **Vault & Library:** **Save to Vault** keeps a torrent forever (no
   auto-expiry). **Add to library** pins it to the top in this browser.
6. **Automatic cleanup:** torrents not in the Vault auto-delete (with
   files) after **7 days**.

### Built-in limits (protect your small VPS)

| Limit | Default |
|---|---|
| Active torrents at once | 3 |
| Max size per torrent | 50 GB |
| Disk check | Refuses adds that won't fit in free disk space |
| Auto-expiry | 7 days (Vault torrents never expire) |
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

   Settings, torrent list and downloaded files are preserved. If the
   installer prints a **new Backend URL**, update the `BACKEND_URL`
   secret in Cloudflare (Step C).

## Everyday VPS commands

| Task | Command |
|---|---|
| Backend status | `systemctl status seedplay --no-pager` |
| Tunnel status | `systemctl status seedplay-tunnel --no-pager` |
| Backend logs (live) | `journalctl -u seedplay -f` |
| Tunnel logs (live) | `journalctl -u seedplay-tunnel -f` |
| Get current backend URL | `journalctl -u seedplay-tunnel \| grep trycloudflare \| tail -1` |
| Restart backend | `systemctl restart seedplay` |
| Restart tunnel (new URL!) | `systemctl restart seedplay-tunnel` |
| Stop everything | `systemctl stop seedplay seedplay-tunnel` |
| Start everything | `systemctl start seedplay seedplay-tunnel` |
| Health check | `curl http://127.0.0.1:8791/api/health` |
| Disk space | `df -h /` and `du -sh /opt/seedplay/backend/downloads` |
| Downloaded files live in | `/opt/seedplay/backend/downloads/` |

Both services start automatically on VPS reboot (but the tunnel URL
changes on reboot — update the `BACKEND_URL` secret, Step C).

## Troubleshooting

**Website says "Offline"**
Almost always the tunnel URL changed. On the VPS:
```bash
journalctl -u seedplay-tunnel | grep trycloudflare | tail -1
curl http://127.0.0.1:8791/api/health
```
Put the fresh URL in the **`BACKEND_URL` secret** in Cloudflare
(Workers & Pages → seedplay → Settings → Variables and Secrets),
save/deploy, refresh the site.

**PIN modal says "DOWNLOAD_PIN secret not set in Cloudflare"**
Add the secret (Step C): name exactly `DOWNLOAD_PIN`, value exactly
6 digits, type **Secret**, then deploy/retry deployment.

**"Backend unreachable" / "BACKEND_URL secret not set"**
Add/fix the `BACKEND_URL` secret (Step C) — value is the full
`https://….trycloudflare.com` URL, no trailing path.

**Wrong PIN / "Too many wrong PINs"**
Wait 5 minutes after a lockout, or check/change the `DOWNLOAD_PIN`
secret value in Cloudflare.

**Installer says Node.js is required / apt errors**
Auto-install needs Debian/Ubuntu with `apt-get` and internet. On other
distros install Node.js 18+ from <https://nodejs.org>, re-run
`bash /opt/seedplay/backend/install.sh`.

**`git: command not found` / `curl: command not found`**
`apt-get update && apt-get install -y git curl`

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

- **Downloads are PIN-gated at Cloudflare.** The PIN lives only as the
  `DOWNLOAD_PIN` secret; unlock is a 30-minute HttpOnly cookie; 5 wrong
  tries locks PIN entry for 5 minutes (best effort per Cloudflare
  location).
- The **backend URL is hidden** in the `BACKEND_URL` secret and never
  shown on the website. The backend itself has no login: **anyone who
  learns the backend URL directly could bypass the PIN** and use the
  backend. Keep it private, never post it. If it leaks, restart the
  tunnel for a fresh URL and update the secret.
- Browsing/adding/pause/delete through the website need no PIN — anyone
  with the website URL can do those. Don't share the site URL publicly
  if that matters to you.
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
rm /etc/systemd/system/seedplay.service /etc/systemd/system/seedplay-tunnel.service
systemctl daemon-reload
rm -rf /opt/seedplay        # also deletes downloaded files
```
Then delete the `seedplay` Worker in Cloudflare if you want the site
gone too.

## Changelog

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
