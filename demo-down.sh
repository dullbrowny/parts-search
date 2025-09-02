#!/usr/bin/env bash
set -Eeuo pipefail
REPO_ROOT="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"
LOG_DIR="${REPO_ROOT}/.demo-logs"
PIDS="${LOG_DIR}/pids.env"

kill_if(){ [[ -n "$1" ]] && kill "$1" 2>/dev/null || true; }

if [[ -f "$PIDS" ]]; then
  # shellcheck disable=SC1090
  source "$PIDS"
  echo "Stopping saved PIDs…"
  kill_if "${TUNNEL_PID:-}"
  kill_if "${PROXY_PID:-}"
  kill_if "${API_PID:-}"
  kill_if "${WEB_PID:-}"
  sleep 0.5
  [[ -n "${PROXY_PORT:-}" ]] && lsof -ti tcp:${PROXY_PORT} | xargs -r kill
  [[ -n "${VITE_PORT:-}"  ]] && lsof -ti tcp:${VITE_PORT}  | xargs -r kill
else
  echo "No pids.env found; best-effort shutdown by ports…"
  lsof -ti tcp:8787 | xargs -r kill
  lsof -ti tcp:5173,5174,5175 | xargs -r kill
  for p in $(seq 8080 8090); do lsof -ti tcp:$p | xargs -r kill; done
  pkill -f cloudflared >/dev/null 2>&1 || true
fi

echo "✅ Demo stopped. (You can remove .demo-logs/ if you like.)"
