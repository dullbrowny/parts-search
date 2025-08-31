# Phase 3 – Meilisearch + Accuracy Harness

## 0) Prereqs
- Node 18+
- Docker
- Your dataset at `./data/WORCESTER_structured_data_ranga.json`

## 1) Bring up Meilisearch
```bash
cp .env.local.example .env.local
docker compose -f docker-compose.meili.yml up -d
```

## 2) Index your data
```bash
export MEILI_URL=http://127.0.0.1:7700
export MEILI_KEY=dev_master_key_please_change
export MEILI_INDEX=parts
node scripts/index-meili.mjs ./data/WORCESTER_structured_data_ranga.json
```

The indexer sets:
- `filterableAttributes`: thread, head, length_mm, group, category
- `searchableAttributes`: model, name, item_text, category, group
- `synonyms`: head-style synonyms (hex ↔ hexagon/allen/etc)

## 3) Wire the frontend
Ensure Vite gets these (via `.env.local`):
```
VITE_MEILI_URL=http://127.0.0.1:7700
VITE_MEILI_KEY=dev_master_key_please_change
VITE_MEILI_INDEX=parts
```

## 4) Goldset generation
```bash
node scripts/generate-goldset.mjs ./data/WORCESTER_structured_data_ranga.json
# writes tests/goldset.strict.json, tests/goldset.ambiguous.json, tests/goldset.json
```

## 5) Offline evaluation (CLI)
```bash
# against Meili (env present) or local fallback
REQ_TOP1=0.95 REQ_MRR=0.90 node scripts/evaluate-goldset.mjs tests/goldset.strict.json ./data/WORCESTER_structured_data_ranga.json
```

## 6) UI tests (Playwright)
Add to `package.json`:
```json
{
  "scripts": {
    "goldset:gen": "node scripts/generate-goldset.mjs ./data/WORCESTER_structured_data_ranga.json",
    "eval:run": "node scripts/evaluate-goldset.mjs tests/goldset.strict.json ./data/WORCESTER_structured_data_ranga.json",
    "test:ui": "playwright test"
  },
  "devDependencies": {
    "@playwright/test": "^1.46.0"
  }
}
```
Install and run:
```bash
npm i -D @playwright/test
npx playwright install --with-deps
npm run test:ui
```

## 7) Troubleshooting
- If you see `waitForTask is not a function`, this indexer uses REST `/tasks/:id`, no SDK needed.
- If Meili filters seem ignored, confirm index settings:
```bash
curl -s -H "Authorization: Bearer $MEILI_KEY" $MEILI_URL/indexes/$MEILI_INDEX/settings | jq .filterableAttributes
```
You should see `["thread","head","length_mm","group","category"]`.
