#!/usr/bin/env bash
set -euo pipefail
: "${MEILI_URL:=http://127.0.0.1:7700}"
: "${MEILI_KEY:=dev_master_key_please_change}"
: "${MEILI_INDEX:=parts}"

echo "Deleting index $MEILI_INDEX at $MEILI_URL"
curl -s -X DELETE -H "Authorization: Bearer $MEILI_KEY" "$MEILI_URL/indexes/$MEILI_INDEX" | jq . || true
echo "Recreating with primaryKey=pk"
curl -s -X POST -H "Content-Type: application/json" -H "Authorization: Bearer $MEILI_KEY" "$MEILI_URL/indexes" -d "{\"uid\":\"$MEILI_INDEX\",\"primaryKey\":\"pk\"}" | jq .
echo "Done."
