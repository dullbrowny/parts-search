# Phase 3 – Scale & Speed (Meilisearch)

## 1) Start Meilisearch
docker compose -f docker-compose.meili.yml up -d
curl http://127.0.0.1:7700/health   # {"status":"available"}

## 2) Install client lib
npm i -D meilisearch

## 3) Index your JSON
export MEILI_URL=http://127.0.0.1:7700
export MEILI_KEY=dev_master_key_please_change
node ./scripts/index-meili.mjs /absolute/path/to/WORCESTER_structured_data_ranga.json

## 4) Frontend env (Vite)
Create `.env.local` in the project root:
VITE_MEILI_URL=http://127.0.0.1:7700
VITE_MEILI_KEY=dev_master_key_please_change
VITE_MEILI_INDEX=parts

## 5) App.jsx wiring
Use the Phase-3 App.jsx we added earlier (Meili preferred, local fallback).

## 6) Demo
npm run dev
