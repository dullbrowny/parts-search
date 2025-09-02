# Health 
curl -s http://127.0.0.1:8787/api/health | jq .

# LLM extractor → should return slots + a Meili filter
curl -s http://127.0.0.1:8787/api/ai/extract \
  -H 'content-type: application/json' \
  -d '{"query":"M5 x 16 hex exact"}' | jq .

# Exact search path (filter-only, q:'')
curl -s http://127.0.0.1:8787/api/ai/exact-search \
  -H 'content-type: application/json' \
  -d '{"query":"M5 x 16 hex exact","limit":5}' | jq .

