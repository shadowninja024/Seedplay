# SeedPlay v1.2.1

Your private torrent **download manager** — like webtor.io, but yours,
with no ads, no speed cap and no subscription:

> Paste a magnet link on the website → your VPS downloads the torrent →
> you download the files (or the whole torrent as ZIP) to your phone/PC.

No streaming, no torrent search. You bring your own magnet links, for
files you have the right to download.

## How it works

```
┌─────────────────────────┐      ┌──────────────────────────────┐
│  Website (frontend)     │      │  Your VPS (backend)          │
│  Cloudflare Pages       │ ───▶ │  Node.js + WebTorrent        │
│  static files in public/│ HTTPS│  joins the torrent swarm,    │
│  you open this in       │ via  │  downloads to disk, serves   │
│  your browser           │Tunnel│  files back to you           │
└─────────────────────────┘      └──────────────────────────────┘
        GitHub repo = source for both parts
```

- **Frontend** (`public/`): static site on Cloudflare Pages, no build step.
- **Backend** (`backend/`): lightweight Node.js app on your VPS, protected
  by a private token, reachable only through a Cloudflare Tunnel
  (no open ports on the VPS).
- **GitHub** holds the code. Cloudflare Pages deploys the website from
  GitHub automatically on every push; the VPS pulls updates with `git pull`.

## What you need

| Thing | Notes |
|---|---|
| GitHub account | This repo: `shadowninja024/Seedplay` |
| Cloudflare account | Free plan is enough |
| A VPS | Ubuntu or Debian, 1 CPU / 2 GB RAM is enough. Disk space = how much you can download at once |
| SSH access to the VPS | Root login (or a user with `sudo`) |

Everything else — **git, curl, Node.js 20, cloudflared** — the installer
downloads and installs automatically on a fresh VPS. You do **not** need
to install anything by hand except `git` + `curl` for the very first
clone (Step B2 below, one command).

Total setup time: about 10 minutes.

---

## Step A — Website on Cloudflare Pages (one time)

1. Open [dash.cloudflare.com](https://dash.cloudflare.com) and log in.
2. In the left menu click **Workers & Pages**.
3. Click **Create** → **Pages** tab → **Connect to Git**.
4. Choose **GitHub**, authorize Cloudflare if asked, and select the
   **`shadowninja024/Seedplay`** repository.
5. On the build settings screen enter exactly:

   | Setting | Value |
   |---|---|
   | Project name | `seedplay` (or anything you like) |
   | Production branch | `main` |
   | Framework preset | **None** |
   | Build command | *(leave empty)* |
   | Build output directory | `public` |

6. Click **Save and Deploy** and wait ~1 minute.
7. Cloudflare gives you a URL like `https://seedplay.pages.dev`.
   **That is your SeedPlay website.** Open it — you should see the
   SeedPlay page with a version badge (e.g. `v1.1.0`) and a setup notice.
   It will say "Not connected" until Step C. That's normal.

> From now on, every push to the GitHub repo redeploys the website
> automatically. You never upload website files by hand.

## Step B — Backend on a brand-new VPS (one time)

### B1. Log in to the VPS with SSH

From your PC terminal / phone SSH app, using the IP and password (or key)
your VPS provider gave you:

```bash
ssh root@YOUR_VPS_IP
```

Replace `YOUR_VPS_IP` with the real IP, e.g. `ssh root@203.0.113.10`.
Type `yes` if it asks about the host key, then enter your password.
You should land at a prompt like `root@vps:~#`.

### B2. Install the two base tools and download SeedPlay

Copy-paste this whole block (it updates the package list, installs
`git` + `curl` if missing, clones this repo to `/opt/seedplay`, and runs
the installer):

```bash
apt-get update && apt-get install -y git curl
git clone https://github.com/shadowninja024/Seedplay.git /opt/seedplay
bash /opt/seedplay/backend/install.sh
```

### B3. What the installer does for you

You don't need to do any of this manually — the script:

1. Installs **Node.js 20 LTS** (via NodeSource) if Node is missing or older than 18.
2. Installs SeedPlay's Node dependencies (`npm install` in `backend/`).
3. Generates your private **token** once and saves it to
   `/opt/seedplay/backend/data/token.txt` (kept forever, even on updates).
4. Creates the **`seedplay`** systemd service: runs the backend on
   `127.0.0.1:8791` (localhost only — not reachable from the internet
   directly), starts on boot, restarts on failure, max 1.5 GB RAM.
5. Downloads and installs **cloudflared** (Cloudflare Tunnel client)
   if missing, matching your CPU type automatically.
6. Creates the **`seedplay-tunnel`** systemd service: a free Cloudflare
   quick tunnel giving your backend a public `https://….trycloudflare.com`
   URL with HTTPS, no ports to open, no domain needed.
7. Waits for the tunnel URL and prints the final result.

### B4. Copy the result

At the end you will see something like:

```
================ SeedPlay ready ================
Backend URL : https://random-words-here.trycloudflare.com
Token       : AbC123...your-private-token...XyZ
Paste both into the website Settings, then tap Test connection.
```

**Copy the Backend URL and the Token.** Keep the token private — anyone
with the URL + token can use your VPS to download torrents.

### B5. Verify the backend (optional but recommended)

```bash
systemctl status seedplay seedplay-tunnel --no-pager
curl http://127.0.0.1:8791/api/health
```

Both services should say `active (running)`, and the health check should
print JSON like `{"ok":true,"version":"1.1.0",...}`.

## Step C — Connect the website to the VPS (one time per browser)

1. Open your SeedPlay website (`https://seedplay.pages.dev`).
2. Tap **Settings**.
3. Paste the **Backend URL** and **Token** from Step B4.
4. Tap **Test connection**.
   - ✅ "Connected" → done, go to Step D.
   - ❌ Error → see Troubleshooting below. The message tells you whether
     the server was unreachable or the token was wrong.

The URL + token are saved only in that browser's local storage.
On a second phone/PC, repeat Step C there once.

## Step D — Use it

1. **Add a torrent:** paste a magnet link (or 40-character infohash) and
   tap **Add**, or tap the file picker / drag-and-drop / paste a
   `.torrent` file.
2. **Watch it download on the VPS:** each card shows a live
   **Swarm → VPS cache → You** flow (peers, speeds, cache %), a speed
   sparkline, progress and ETA, updating every ~2 seconds. Filter with
   the **All / Library / Vault / Downloading / Done** chips or search.
3. **Download to your device:** expand the torrent's file list and tap
   **Download** on any file, **Copy link** to paste into a download
   manager, or **ZIP** for the whole torrent. Icon buttons download the
   **.torrent** file and copy the **magnet link**.
   Downloads support resume (Range requests), so a dropped connection
   doesn't restart a big file from zero.
4. **Pause / Resume / Remove / Delete:** buttons on each card.
   *Remove* keeps the downloaded files on the VPS; *Delete + files*
   erases them and frees the disk.
5. **Vault & Library:** **Save to Vault** keeps a torrent forever (no
   auto-expiry; stored on the server). **Add to library** pins it to the
   top in this browser.
6. **Automatic cleanup:** torrents not in the Vault are auto-deleted
   (with files) after **7 days**, so the VPS disk never silently fills
   up. Download what you need before then, or save it to the Vault.

### Built-in limits (protect your small VPS)

| Limit | Default |
|---|---|
| Active torrents at once | 3 (extra adds are rejected with a message) |
| Max size per torrent | 50 GB |
| Disk check | Refuses adds that won't fit in free disk space |
| Auto-expiry | 7 days (Vault torrents never expire) |
| Download link lifetime | 6 hours (signed links; your token never appears in them) |
| Backend RAM cap | 1.5 GB (systemd `MemoryMax`) |

---

## Updating SeedPlay later

When a new version is pushed to GitHub:

1. **Website:** updates itself (Cloudflare Pages auto-deploys from GitHub).
   Hard-refresh the page if you still see the old version badge.
2. **VPS backend:** SSH in and run:

   ```bash
   cd /opt/seedplay && git pull && bash backend/install.sh
   ```

   Your token, settings, torrent list and downloaded files are preserved.
   The installer prints the (possibly new) tunnel URL + token again —
   if the URL changed, paste the new one in the website Settings.

## Everyday VPS commands

| Task | Command |
|---|---|
| Backend status | `systemctl status seedplay --no-pager` |
| Tunnel status | `systemctl status seedplay-tunnel --no-pager` |
| Backend logs (live) | `journalctl -u seedplay -f` |
| Tunnel logs (live) | `journalctl -u seedplay-tunnel -f` |
| Get current backend URL | `journalctl -u seedplay-tunnel \| grep trycloudflare \| tail -1` |
| Get your token | `cat /opt/seedplay/backend/data/token.txt` |
| Restart backend | `systemctl restart seedplay` |
| Restart tunnel (new URL!) | `systemctl restart seedplay-tunnel` |
| Stop everything | `systemctl stop seedplay seedplay-tunnel` |
| Start everything | `systemctl start seedplay seedplay-tunnel` |
| Health check | `curl http://127.0.0.1:8791/api/health` |
| Disk space | `df -h /` and `du -sh /opt/seedplay/backend/downloads` |
| Downloaded files live in | `/opt/seedplay/backend/downloads/` |

Both services start automatically on VPS reboot.

## Troubleshooting

**Website says "Offline" / "Not connected"**
The quick-tunnel URL changes every time the tunnel service restarts
(including VPS reboots). Get the fresh URL and paste it in Settings:
```bash
journalctl -u seedplay-tunnel | grep trycloudflare | tail -1
```
The token does **not** change. (Want a permanent URL? Add your own domain
to Cloudflare and switch to a named tunnel — optional upgrade.)

**"Server reached, but the token is wrong"**
Re-copy the token exactly (no spaces):
```bash
cat /opt/seedplay/backend/data/token.txt
```

**Installer says Node.js is required / apt errors**
The auto-install needs Debian/Ubuntu with `apt-get` and internet access.
Check `cat /etc/os-release` and `node -v`. On other distros install
Node.js 18+ manually from <https://nodejs.org>, then re-run
`bash /opt/seedplay/backend/install.sh`.

**`git: command not found` / `curl: command not found`**
Run Step B2's first line again: `apt-get update && apt-get install -y git curl`

**Torrent stuck at 0 peers / 0%**
The VPS joins the real torrent swarm, so this means the torrent itself
has no (reachable) seeders right now, or the magnet is wrong/dead.
Try another magnet to confirm SeedPlay works. Nothing to fix in SeedPlay.

**Download to phone is slow**
Speed = slowest of: seeders → VPS download, VPS upload bandwidth,
Cloudflare tunnel, your phone connection. The website sets no speed cap.

**"Not enough disk space" / torrent rejected**
Check `df -h /`. Delete old torrents with *Delete + files*, or wait for
the 7-day auto-expiry. Torrents over 50 GB are rejected by design.

**Website shows an old version after an update**
Hard-refresh: `Ctrl+Shift+R` on PC; on phone, close and reopen the tab
(the service worker caches the app shell).

**Backend won't start**
```bash
journalctl -u seedplay -n 50 --no-pager
```
Common causes: port 8791 already used by something else, or a broken
update — re-run `cd /opt/seedplay && git pull && bash backend/install.sh`.

## Security notes

- The backend listens on **localhost only**; the only way in is the
  Cloudflare Tunnel, and every API call needs your **token**
  (constant-time checked). Knowing the website URL alone is useless.
- File/ZIP download links are **signed and expire in 6 hours**; your
  token never appears in a link you might share or log.
- Never share your token or commit it to GitHub. It lives only in
  `/opt/seedplay/backend/data/token.txt` on the VPS and in your browser.
- Your VPS's IP address is what joins the torrent swarm (like any
  torrent client). Only download content you have the right to download.

## Tuning (optional)

Edit the service (`systemctl edit seedplay`) and add environment
variables under `[Service]`, then `systemctl restart seedplay`:

| Variable | Default | Meaning |
|---|---|---|
| `MAX_TORRENT_GB` | `50` | Reject torrents larger than this |
| `MAX_ACTIVE` | `3` | Max torrents downloading at once |
| `EXPIRY_DAYS` | `7` | Auto-delete torrents after this many days |
| `PORT` | `8791` | Backend port (tunnel must match) |
| `DOWNLOADS_DIR` | `backend/downloads` | Where torrent data is stored |
| `DATA_DIR` | `backend/data` | Token, state and `.torrent` metadata |

## Uninstall

```bash
systemctl disable --now seedplay seedplay-tunnel
rm /etc/systemd/system/seedplay.service /etc/systemd/system/seedplay-tunnel.service
systemctl daemon-reload
rm -rf /opt/seedplay        # also deletes downloaded files + token
```
Then delete the Pages project in Cloudflare if you want the site gone too.

## Changelog

- **v1.2.1** — 2026-12-27: clean navy/blue colour palette.
- **v1.2.0** — 2026-12-27: dynamic Webtor-style minimal UI (live
  Swarm → VPS cache → You flow, speed sparklines, filter chips),
  Vault (keep forever, no auto-expiry), Library pins, download
  .torrent, copy magnet; setup card removed, settings behind gear only.
- **v1.1.0** — 2026-12-27: fresh-VPS installer auto-installs git/curl,
  Node.js 20 and cloudflared; full step-by-step README.
- **v1.0.1** — 2026-12-27: installer auto-installs Node.js 20 if missing.
- **v1.0.0** — 2026-12-27: first release (download manager, signed
  file/ZIP downloads, guards, auto-expiry, PWA shell).
