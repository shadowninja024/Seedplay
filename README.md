# SeedPlay v1.0.1

Your private torrent **download manager** (like webtor.io, but yours):
paste a magnet link → your VPS downloads it → you download the files
(or the whole torrent as ZIP) to your phone/PC. No streaming, no
torrent search — you bring your own magnet links, for files you have
the right to download.

- **Frontend** (`public/`): static site on Cloudflare Pages, no build step.
- **Backend** (`backend/`): lightweight Node.js + WebTorrent on your VPS,
  token-protected, exposed through a Cloudflare Tunnel.

## Setup (one time, ~10 minutes)

### 1. Website on Cloudflare Pages
1. Cloudflare dashboard → **Workers & Pages → Create → Pages → Connect to Git**.
2. Pick the **`shadowninja024/Seedplay`** repo.
3. Build settings: framework preset **None**, build command **empty**,
   build output directory **`public`**.
4. Deploy. You get a `*.pages.dev` URL — that's your SeedPlay site.

### 2. Backend on your VPS (one command)
SSH into the VPS and run (as root):

```bash
git clone https://github.com/shadowninja024/Seedplay.git /opt/seedplay && bash /opt/seedplay/backend/install.sh
```

This installs dependencies, generates your token, creates the
`seedplay` systemd service (port 8791, localhost only, 1.5 GB memory
cap) and, if `cloudflared` is installed, a `seedplay-tunnel` service.
It prints your **backend URL** and **token** at the end. It does not
touch any other service on the VPS.

Re-running `bash /opt/seedplay/backend/install.sh` later updates
SeedPlay in place (token, settings and downloads are preserved).

### 3. Connect them
Open your SeedPlay site → **Settings** → paste the backend URL and
token → **Test connection**. Done. Add a magnet link and watch it
download; then tap **Download** on any file, or **Download all (ZIP)**.

> Quick-tunnel URLs change whenever the tunnel restarts. If the site
> says "Offline", get the fresh URL with
> `journalctl -u seedplay-tunnel | grep trycloudflare` and paste it in
> Settings. (A named Cloudflare Tunnel with your own domain avoids
> this — optional upgrade later.)

## How it behaves
- Add by magnet link, 40-character infohash, or `.torrent` file
  (picker, drag-and-drop, or paste).
- Max **3 active** torrents, max **50 GB** per torrent, disk-space
  check before adding, torrents **auto-delete after 7 days**.
- Pause/resume/remove/delete-with-files; state survives restarts.
- File downloads use short-lived signed links (6 hours) with Range
  support, so browsers and download managers can resume. The main
  token never appears in a download link.
- Single user: one token, stored only in your browser and on the VPS.

## Tuning (optional environment variables in the systemd unit)
`MAX_TORRENT_GB` (50), `MAX_ACTIVE` (3), `EXPIRY_DAYS` (7),
`DOWNLOADS_DIR`, `DATA_DIR`, `PORT` (8791).

## Changelog
- **v1.0.1** — 2026-12-27: installer auto-installs Node.js 20 if missing.
- **v1.0.0** — 2026-12-27: first release (download manager, signed
  file/ZIP downloads, guards, auto-expiry, PWA shell).
