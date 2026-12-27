#!/usr/bin/env bash
# SeedPlay VPS installer — idempotent. Safe to re-run for updates.
# Installs ALL required tools in one go (git, curl, Node 20, cloudflared,
# Tailscale) — never assumes the VPS already has anything.
# Preserves config and downloads. Touches only seedplay/tailscale services.
set -euo pipefail

REPO="${SEEDPLAY_REPO:-https://github.com/shadowninja024/Seedplay.git}"
DIR="${SEEDPLAY_DIR:-/opt/seedplay}"
PORT="${SEEDPLAY_PORT:-8791}"

echo "== SeedPlay install/update in $DIR =="
[ "$(id -u)" = "0" ] || { echo "Run as root: sudo bash backend/install.sh"; exit 1; }

# Base tools on a fresh Debian/Ubuntu VPS — install everything up front,
# in one go, so there are no missing-tool errors later.
if command -v apt-get >/dev/null; then
  echo "Installing base tools: git curl ca-certificates gnupg"
  apt-get update -qq
  apt-get install -y -qq git curl ca-certificates gnupg >/dev/null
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
    if curl -fsSL -o /usr/local/bin/cloudflared \
      "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-$CF_ARCH"; then
      chmod +x /usr/local/bin/cloudflared
      cloudflared --version || true
    else
      echo "WARNING: cloudflared download failed. Continuing (Tailscale URL may still work)."
      rm -f /usr/local/bin/cloudflared
    fi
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
  systemctl enable seedplay-tunnel.service || true
  systemctl restart seedplay-tunnel.service || echo "WARNING: quick tunnel failed to start."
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


# Tailscale — permanent backend URL via Funnel. Optional: any failure here
# warns and continues; the quick-tunnel URL above still works as fallback.
# Userspace networking is always used: many VPSes have no /dev/net/tun,
# and userspace mode works with or without it.
PERM_URL=""
TS_LOGIN_NEEDED=""
setup_tailscale() {
  if ! command -v tailscale >/dev/null; then
    echo "Installing Tailscale..."
    if ! curl -fsSL https://tailscale.com/install.sh | sh; then
      echo "WARNING: Tailscale install failed. Continuing with quick tunnel only."
      return 0
    fi
  fi
  # Always write the userspace-networking override (no TUN device needed).
  mkdir -p /etc/systemd/system/tailscaled.service.d
  cat > /etc/systemd/system/tailscaled.service.d/override.conf <<'OVERRIDE'
[Service]
ExecStart=
ExecStart=/usr/sbin/tailscaled --tun=userspace-networking --state=/var/lib/tailscale/tailscaled.state --socket=/run/tailscale/tailscaled.sock --port=41641
OVERRIDE
  systemctl daemon-reload || true
  systemctl reset-failed tailscaled 2>/dev/null || true
  systemctl enable tailscaled >/dev/null 2>&1 || true
  # Restart (not just start) so the userspace override always applies.
  if ! systemctl restart tailscaled; then
    echo "WARNING: tailscaled failed to start. Continuing with quick tunnel only."
    echo "Check: journalctl -u tailscaled --no-pager -n 30 -l"
    return 0
  fi
  # Wait up to ~10s for the daemon socket/status to answer.
  for i in $(seq 1 10); do
    # Any BackendState answer (Running or NeedsLogin) means daemon is up.
    tailscale status --json 2>/dev/null | grep -q '"BackendState"' && break
    sleep 1
  done
  STATUS_JSON="$(tailscale status --json 2>/dev/null || true)"
  if ! printf '%s' "$STATUS_JSON" | grep -q '"BackendState": *"Running"'; then
    TS_LOGIN_NEEDED=1
    return 0
  fi
  # Logged in: turn on Funnel for the backend port (permanent HTTPS URL).
  FUNNEL_OUT="$(tailscale funnel --bg "$PORT" 2>&1)" && FUNNEL_OK=1 || FUNNEL_OK=""
  if [ -z "$FUNNEL_OK" ]; then
    echo "WARNING: could not enable Tailscale Funnel yet. Tailscale said:"
    printf '%s\n' "$FUNNEL_OUT"
    echo "If it printed an enable-Funnel link, open it, approve, then re-run:"
    echo "  bash $DIR/backend/install.sh"
    return 0
  fi
  PERM_URL="$(printf '%s' "$FUNNEL_OUT" | grep -oE 'https://[A-Za-z0-9.-]+\.ts\.net' | head -1 || true)"
  if [ -z "$PERM_URL" ]; then
    FUNNEL_STATUS="$(tailscale funnel status 2>&1 || true)"
    PERM_URL="$(printf '%s' "$FUNNEL_STATUS" | grep -oE 'https://[A-Za-z0-9.-]+\.ts\.net' | head -1 || true)"
  fi
  if [ -z "$PERM_URL" ]; then
    DNS_NAME="$(printf '%s' "$STATUS_JSON" | sed -n 's/.*"DNSName": *"\([^"]*\)".*/\1/p' | head -1)"
    DNS_NAME="${DNS_NAME%.}"
    [ -n "$DNS_NAME" ] && PERM_URL="https://$DNS_NAME"
  fi
  return 0
}
setup_tailscale || true

echo
echo "================ SeedPlay ready ================"
if [ -n "$PERM_URL" ]; then
  echo "PERMANENT Backend URL (recommended): $PERM_URL"
  echo "  -> Use this as the BACKEND_URL secret in Cloudflare. It never changes."
fi
echo "Temporary Backend URL (fallback)   : ${URL:-'(get it: journalctl -u seedplay-tunnel | grep trycloudflare)'}"
echo "  -> Quick-tunnel URL; changes when the tunnel/VPS restarts."
if [ -n "$TS_LOGIN_NEEDED" ]; then
  echo
  echo "ONE MANUAL STEP for the permanent URL: log in to Tailscale once:"
  echo "  tailscale up"
  echo "Open the login link it prints, sign in, then re-run this installer:"
  echo "  bash $DIR/backend/install.sh"
  echo "It will finish the permanent-URL (Funnel) setup automatically."
fi
echo
echo "Cloudflare secrets (Workers & Pages -> seedplay -> Settings ->"
echo "Variables and Secrets), set once:"
echo "  DOWNLOAD_PIN = your 6-digit PIN"
echo "  BACKEND_URL  = ${PERM_URL:-the Backend URL above}"
echo "Keep the backend URL private: anyone who knows it can bypass the PIN."
echo "Logs: journalctl -u seedplay -f"
