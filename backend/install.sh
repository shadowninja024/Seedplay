#!/usr/bin/env bash
# SeedPlay VPS installer — idempotent. Safe to re-run for updates.
# Preserves token, config and downloads. Touches only seedplay services.
set -euo pipefail

REPO="${SEEDPLAY_REPO:-https://github.com/shadowninja024/Seedplay.git}"
DIR="${SEEDPLAY_DIR:-/opt/seedplay}"
PORT="${SEEDPLAY_PORT:-8791}"

echo "== SeedPlay install/update in $DIR =="
[ "$(id -u)" = "0" ] || { echo "Run as root: sudo bash backend/install.sh"; exit 1; }

# Base tools on a fresh Debian/Ubuntu VPS.
if command -v apt-get >/dev/null; then
  NEED=""
  for c in git curl; do command -v "$c" >/dev/null || NEED="$NEED $c"; done
  if [ -n "$NEED" ]; then
    echo "Installing base tools:$NEED ca-certificates gnupg"
    apt-get update -qq
    apt-get install -y -qq $NEED ca-certificates gnupg >/dev/null
  fi
fi
command -v git  >/dev/null || { echo "git is required."; exit 1; }
command -v curl >/dev/null || { echo "curl is required."; exit 1; }

# Node.js 18+ required — install Node 20 LTS automatically on Debian/Ubuntu.
node_major() { node -v 2>/dev/null | sed -E 's/^v([0-9]+).*/\1/'; }
if ! command -v node >/dev/null || [ "$(node_major)" -lt 18 ] 2>/dev/null; then
  if command -v apt-get >/dev/null; then
    echo "Installing Node.js 20 LTS..."
    apt-get update -qq
    apt-get install -y -qq curl ca-certificates gnupg >/dev/null
    curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
    apt-get install -y nodejs
  else
    echo "Node.js 18+ is required and apt-get was not found. Install Node first: https://nodejs.org"; exit 1
  fi
fi
echo "Node $(node -v), npm $(npm -v)"

if [ ! -d "$DIR/.git" ]; then
  git clone "$REPO" "$DIR"
fi

mkdir -p "$DIR/backend/data" "$DIR/backend/downloads"
cd "$DIR/backend"
npm install --omit=dev --no-audit --no-fund

# token: generate once, keep forever
if [ ! -s "$DIR/backend/data/token.txt" ]; then
  node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))" > "$DIR/backend/data/token.txt"
  chmod 600 "$DIR/backend/data/token.txt"
fi
TOKEN="$(cat "$DIR/backend/data/token.txt")"

NODE_BIN="$(command -v node)"
cat > /etc/systemd/system/seedplay.service <<EOF
[Unit]
Description=SeedPlay torrent download manager
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=$DIR/backend
ExecStart=$NODE_BIN $DIR/backend/server.js
Environment=PORT=$PORT
Environment=HOST=127.0.0.1
Restart=on-failure
RestartSec=5
MemoryMax=1536M
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now seedplay.service
systemctl restart seedplay.service
sleep 2
curl -fs "http://127.0.0.1:$PORT/api/health" && echo

# Cloudflare Tunnel client — install automatically if missing.
if ! command -v cloudflared >/dev/null; then
  case "$(uname -m)" in
    x86_64)        CF_ARCH=amd64 ;;
    aarch64|arm64) CF_ARCH=arm64 ;;
    armv7l)        CF_ARCH=arm ;;
    *) echo "Unsupported CPU $(uname -m) for cloudflared auto-install."; CF_ARCH="" ;;
  esac
  if [ -n "$CF_ARCH" ]; then
    echo "Installing cloudflared ($CF_ARCH)..."
    curl -fsSL -o /usr/local/bin/cloudflared \
      "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-$CF_ARCH"
    chmod +x /usr/local/bin/cloudflared
    cloudflared --version || true
  fi
fi

URL=""
if command -v cloudflared >/dev/null; then
  cat > /etc/systemd/system/seedplay-tunnel.service <<EOF
[Unit]
Description=SeedPlay Cloudflare quick tunnel
After=network-online.target seedplay.service
Wants=network-online.target

[Service]
Type=simple
ExecStart=$(command -v cloudflared) tunnel --no-autoupdate --url http://127.0.0.1:$PORT
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable --now seedplay-tunnel.service
  systemctl restart seedplay-tunnel.service
  echo "Waiting for tunnel URL..."
  for i in $(seq 1 15); do
    sleep 2
    URL="$(journalctl -u seedplay-tunnel --no-pager -n 100 | grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' | tail -1 || true)"
    [ -n "$URL" ] && break
  done
else
  echo "cloudflared could not be installed. Backend still runs locally on port $PORT."
  echo "Install manually: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/"
  echo "Then re-run: bash $DIR/backend/install.sh"
fi

echo
echo "================ SeedPlay ready ================"
echo "Backend URL : ${URL:-'(get it: journalctl -u seedplay-tunnel | grep trycloudflare)'}"
echo "Token       : $TOKEN"
echo "Paste both into the website Settings, then tap Test connection."
echo "Note: quick-tunnel URLs change when the tunnel restarts."
echo "Logs: journalctl -u seedplay -f"
