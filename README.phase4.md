# Phase 4 — LLM layer (drop‑in)

This adds an optional AI server that can extract slots from free‑text, rerank Meili results, and expose a single `/api/ai/search` endpoint. Your existing UI can keep its current behavior; you can toggle into AI mode when desired.

## Files
- `server/ai-server.mjs` — Express server with `/api/ai/extract`, `/api/ai/rerank`, `/api/ai/search`, `/api/health`
- `scripts/ai-smoke.mjs` — quick CLI to verify extraction + hybrid search

## Setup
```bash
npm i express cors dotenv openai meilisearch node-fetch
```

Create `.env.local` (or export env vars):
```ini
MEILI_HOST=http://127.0.0.1:7700
MEILI_API_KEY=
MEILI_INDEX=parts

# Optional for LLM; if missing we fall back to lexical scoring
OPENAI_API_KEY=sk-...
OPENAI_MODEL=gpt-4o-mini

PORT=8787
```

Run:
```bash
node server/ai-server.mjs
# -> [ai-server] listening on http://localhost:8787
```

Smoke test:
```bash
node scripts/ai-smoke.mjs "M5 x 16 hex exact"
```

## UI wiring (opt‑in)
Add a toggle and when ON call:
```ts
const API = import.meta.env.VITE_API_BASE || 'http://localhost:8787';
const res = await fetch(`${API}/api/ai/search`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ query, group, category, limit: 20 }),
});
const { ok, results, error } = await res.json();
if (ok) {
  setResults(results);
} else {
  console.error(error);
}
```

## Notes
- If `OPENAI_API_KEY` is absent or the `openai` package is not installed, the server still works and uses a deterministic lexical+slot heuristic scorer.
- Meili filtering uses `group` and `category` when provided.
- Endpoints are idempotent and CORS-enabled for local dev.
