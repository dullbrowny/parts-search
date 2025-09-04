#!/usr/bin/env bash
set -euo pipefail

# Usage: ./deploy.sh --domain parts.example.com --email you@example.com [--openai sk-...]
DOMAIN=""; ACME_EMAIL=""; OPENAI=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --domain) DOMAIN="$2"; shift 2;;
    --email)  ACME_EMAIL="$2"; shift 2;;
    --openai) OPENAI="$2"; shift 2;;
    *) echo "Unknown arg: $1"; exit 1;;
  esac
done

[[ -z "$DOMAIN" || -z "$ACME_EMAIL" ]] && { echo "Required: --domain <FQDN> --email <ACME>"; exit 1; }

echo ">> Preparing host (docker/jq)"
command -v docker >/dev/null || { curl -fsSL https://get.docker.com | sh; sudo usermod -aG docker "$USER" || true; }
command -v docker compose >/dev/null || {
  v=v2.27.0; sudo mkdir -p /usr/local/lib/docker/cli-plugins
  sudo curl -sSL -o /usr/local/lib/docker/cli-plugins/docker-compose \
    "https://github.com/docker/compose/releases/download/${v}/docker-compose-$(uname -s)-$(uname -m)"
  sudo chmod +x /usr/local/lib/docker/cli-plugins/docker-compose
}
command -v jq >/dev/null || { sudo apt-get update -y && sudo apt-get install -y jq; }

PUB_IP=$(curl -s https://api.ipify.org || echo "unknown")
echo ">> Public IP: $PUB_IP"
echo ">> Ensure DNS A-record ${DOMAIN} → ${PUB_IP}"

# Root runtime env (not committed)
if [[ ! -f .env.production ]]; then
  echo ">> Creating .env.production"
  MEILI_MASTER_KEY="$(openssl rand -hex 32)"
  cat > .env.production <<EOF
DOMAIN=${DOMAIN}
ACME_EMAIL=${ACME_EMAIL}

# Meili
MEILI_MASTER_KEY=${MEILI_MASTER_KEY}
MEILI_INDEX=parts
MEILI_SEARCH_KEY=

# Optional OpenAI
OPENAI_API_KEY=${OPENAI}
EOF
fi

# 1) Start only Meili so we can mint keys
echo ">> Starting Meili..."
docker compose up -d meili

echo -n ">> Waiting for Meili"
for i in {1..60}; do
  curl -fsS http://127.0.0.1:7700/health >/dev/null && { echo " — OK"; break; }
  echo -n "."; sleep 2
  [[ $i -eq 60 ]] && { echo " (timeout)"; exit 1; }
done

# 2) Create (or retrieve) search-only key
echo ">> Ensuring Meili search-only key"
MASTER_KEY=$(grep '^MEILI_MASTER_KEY=' .env.production | cut -d= -f2-)
EXISTING=$(curl -fsS -H "Authorization: Bearer ${MASTER_KEY}" http://127.0.0.1:7700/keys | jq -r '.results[]?.name' || true)
if ! grep -q "server-search-key" <<<"$EXISTING"; then
  KEY_JSON=$(curl -fsS -X POST http://127.0.0.1:7700/keys \
    -H "Authorization: Bearer ${MASTER_KEY}" -H "Content-Type: application/json" \
    -d '{"name":"server-search-key","description":"Search-only key (parts)","actions":["search","documents.get","indexes.get","stats.get"],"indexes":["*"],"expiresAt":null}')
  SEARCH_KEY=$(jq -r '.key' <<<"$KEY_JSON")
else
  SEARCH_KEY=$(curl -fsS -H "Authorization: Bearer ${MASTER_KEY}" http://127.0.0.1:7700/keys | \
    jq -r '.results[] | select(.name=="server-search-key") | .key')
fi
[[ -z "${SEARCH_KEY:-}" || "${SEARCH_KEY}" == "null" ]] && { echo "!! Failed to obtain search key"; exit 1; }

# Persist and export for builds
if grep -q '^MEILI_SEARCH_KEY=' .env.production; then
  sed -i.bak "s|^MEILI_SEARCH_KEY=.*|MEILI_SEARCH_KEY=${SEARCH_KEY}|" .env.production
else
  echo "MEILI_SEARCH_KEY=${SEARCH_KEY}" >> .env.production
fi
export $(grep -v '^#' .env.production | xargs)

# 3) Build server and web (web needs MEILI_SEARCH_KEY as VITE_MEILI_KEY)
echo ">> Building server and web…"
docker compose build server web

# 4) Start everything
echo ">> Starting stack…"
docker compose up -d

# Wait for TLS
echo ">> Waiting for TLS (Caddy)…"
for i in {1..30}; do
  code=$(curl -sk -o /dev/null -w "%{http_code}" "https://${DOMAIN}/")
  [[ "$code" -ge 200 && "$code" -lt 500 ]] && break
  sleep 2
done

echo
echo "✅ Deployed!"
echo "URL:     https://${DOMAIN}"
echo "Health:  https://${DOMAIN}/_/health"
echo "API:     https://${DOMAIN}/api/health"
echo
echo "To index your data:"
echo "  scp ./parts.ndjson <host>:~/parts-stack/data/parts.ndjson"
echo "  docker compose exec -e MEILI_HOST=http://meili:7700 -e MEILI_INDEX=parts -e MEILI_MASTER_KEY=${MEILI_MASTER_KEY} -e FORCE_RECREATE=1 server node scripts/index-meili.mjs /data/parts.ndjson"

