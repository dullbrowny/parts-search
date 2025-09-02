#!/usr/bin/env bash
set -Eeuo pipefail

# demo-up.sh — one-command local demo (macOS)
# - Starts your API (npm run dev:server) and UI (npm run dev)
# - Auto-detects Vite port (5173/5174/5175)
# - Launches a Node reverse-proxy on a free port (default 8080):
#       /api/*   -> 127.0.0.1:8787
#       /meili/* -> 127.0.0.1:7700  (prefix stripped)
#       /        -> 127.0.0.1:<vitePort>
# - If cloudflared exists, also opens a public HTTPS link
# - Saves PIDs to .demo-logs/pids.env (for demo-down.sh)

REPO_ROOT="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"
LOG_DIR="${REPO_ROOT}/.demo-logs"; TMP_DIR="${REPO_ROOT}/.demo-tmp"
mkdir -p "$LOG_DIR" "$TMP_DIR"

need(){ command -v "$1" >/dev/null 2>&1; }
die(){ echo "❌ $*" >&2; exit 1; }
banner(){ echo "──────────────────────────────────────────────────────────────"; echo "$*"; echo "──────────────────────────────────────────────────────────────"; }
free_port(){ local p="${1:-8080}"; while lsof -iTCP:"$p" -sTCP:LISTEN >/dev/null 2>&1; do p=$((p+1)); done; echo "$p"; }

need node || die "Node.js required (brew install node)"
need npm  || die "npm required"
need curl || die "curl required"
need jq   || die "jq required (brew install jq)"

HAS_TUNNEL="cloudflared"; need cloudflared || HAS_TUNNEL="none"

echo "• Checking Meili at http://127.0.0.1:7700/health ..."
curl -fsS http://127.0.0.1:7700/health >/dev/null 2>&1 || echo "  ! Meili not responding. Ensure Docker meili is up if you need search."

banner "Starting API (server/ai-server.mjs)"
cd "$REPO_ROOT"
if npm run | grep -q "^ *dev:server"; then
  npm run dev:server > "$LOG_DIR/api.log" 2>&1 & API_PID=$!
else
  [[ -f server/.env ]] && export $(grep -v '^#' server/.env | xargs) || true
  node server/ai-server.mjs > "$LOG_DIR/api.log" 2>&1 & API_PID=$!
fi

printf "  waiting for API …"
for i in {1..60}; do
  curl -fsS http://127.0.0.1:8787/api/health >/dev/null 2>&1 && { echo " ok"; break; }
  printf "."; sleep 0.25
  [[ $i -eq 60 ]] && { echo; die "API did not start. See $LOG_DIR/api.log"; }
done

banner "Starting UI (Vite)"
(
  export VITE_AI_URL=
  export VITE_MEILI_URL=/meili
  export VITE_MEILI_HOST=/meili
  npm run dev
) > "$LOG_DIR/web.log" 2>&1 & WEB_PID=$!

detect_vite_port() {
  # 1) Try common ports (or DEMO_UI_PORT if provided)
  for p in ${DEMO_UI_PORT:-} 5173 5174 5175; do
    [[ -z "$p" ]] && continue
    if curl -fsS "http://127.0.0.1:$p/" >/dev/null 2>&1; then
      echo "$p"; return 0
    fi
  done
  # 2) Parse Vite log (don’t fail the script if grep/sed find nothing)
  local url
  url="$(grep -Eo 'https?://(127\.0\.0\.1|localhost):[0-9]+' "$LOG_DIR/web.log" | head -n1 || true)"
  if [[ -n "$url" ]]; then
    echo "$url" | sed -E 's#.*:([0-9]+).*#\1#'
    return 0
  fi
  # 3) No match → return empty but success (caller will default to 5173)
  echo ""
  return 0
}

printf "  detecting Vite port …"
VITE_PORT="$(detect_vite_port)"; [[ -z "$VITE_PORT" ]] && VITE_PORT=5173
echo " $VITE_PORT"

# Ensure proxy deps (dev)
if ! npm ls express http-proxy-middleware >/dev/null 2>&1; then
  echo "• Installing proxy deps (express, http-proxy-middleware)…"
  npm i -D express http-proxy-middleware >/dev/null
fi

PROXY_PORT="$(free_port 8080)"
PROXY_FILE="$TMP_DIR/dev-proxy.mjs"
cat > "$PROXY_FILE" <<EOF
import express from "express";
import { createProxyMiddleware as proxy } from "http-proxy-middleware";
const PORT = Number(process.env.DEMO_PORT || ${PROXY_PORT});
const vitePort = Number(process.env.VITE_PORT || ${VITE_PORT});
const app = express();
app.use("/api", proxy({ target:"http://127.0.0.1:8787", changeOrigin:true, ws:true, pathRewrite:{ "^/api":"/api" }, logLevel:"silent" }));
app.use("/meili", proxy({ target:"http://127.0.0.1:7700", changeOrigin:true, ws:true, pathRewrite:{ "^/meili":"" }, logLevel:"silent" }));
app.use("/", proxy({ target:\`http://127.0.0.1:\${vitePort}\`, changeOrigin:true, ws:true, logLevel:"silent" }));
app.listen(PORT, () => {
  console.log(\`✅ Dev proxy http://localhost:\${PORT}\`);
  console.log(\`• UI   → 127.0.0.1:\${vitePort}\`);
  console.log("• API  → 127.0.0.1:8787");
  console.log("• Meili→ 127.0.0.1:7700");
});
EOF

node "$PROXY_FILE" > "$LOG_DIR/proxy.log" 2>&1 & PROXY_PID=$!

printf "  waiting for proxy …"
for i in {1..60}; do
  curl -fsS "http://127.0.0.1:${PROXY_PORT}/api/health" >/dev/null 2>&1 && { echo " ok"; break; }
  printf "."; sleep 0.25
  [[ $i -eq 60 ]] && { echo; die "Proxy did not come up. See $LOG_DIR/proxy.log"; }
done

LOCAL_URL="http://localhost:${PROXY_PORT}"
echo
banner "Local demo is live"
echo "  UI:   ${LOCAL_URL}/"
echo "  API:  ${LOCAL_URL}/api/health  (expect ok:true, auth:true)"
echo "  Logs: ${LOG_DIR}/ (api.log, web.log, proxy.log)"
echo

# Save PIDs for teardown
cat > "$LOG_DIR/pids.env" <<PIDENV
API_PID=${API_PID}
WEB_PID=${WEB_PID}
PROXY_PID=${PROXY_PID}
PROXY_PORT=${PROXY_PORT}
VITE_PORT=${VITE_PORT}
PIDENV

if [[ "$HAS_TUNNEL" == "cloudflared" ]]; then
  banner "Starting Cloudflare Tunnel → public HTTPS"
  cloudflared tunnel --no-autoupdate --url "${LOCAL_URL}" 2> "${LOG_DIR}/tunnel.log" & TUNNEL_PID=$!
  echo "TUNNEL_PID=${TUNNEL_PID}" >> "$LOG_DIR/pids.env"
  echo -n "  waiting for public URL …"
  PUB=""
  for i in {1..60}; do
    PUB="$(grep -Eo 'https://[a-z0-9.-]+\.trycloudflare\.com' "${LOG_DIR}/tunnel.log" | head -n1 || true)"
    [[ -n "$PUB" ]] && { echo " ok"; break; }
    printf "."; sleep 0.3
  done
  echo
  if [[ -n "$PUB" ]]; then
    echo "🌐 Public link:  ${PUB}/"
    echo "🩺 Health:      ${PUB}/api/health"
    echo
    open "${PUB}/" >/dev/null 2>&1 || true
  else
    echo "⚠️  Could not detect the tunnel URL yet. See $LOG_DIR/tunnel.log"
  fi
else
  echo "ℹ️  No cloudflared found — sharing locally only. Install with: brew install cloudflared"
fi

banner "Press Ctrl+C when done — or run ./demo-down.sh"
tail -f /dev/null
