// scripts/index-meili.mjs
// Node 18+ (global fetch). ESM.
// Usage:
//   node scripts/index-meili.mjs /path/to/parts.ndjson
//   FORCE_RECREATE=1 node scripts/index-meili.mjs /path/to/parts.ndjson

import fs from 'node:fs';
import readline from 'node:readline';
import crypto from 'node:crypto';
import path from 'node:path';

const MEILI_HOST = process.env.MEILI_HOST || process.env.MEILI_URL || 'http://127.0.0.1:7700';
const MEILI_INDEX = process.env.MEILI_INDEX || 'parts';
const API_KEY = process.env.MEILI_KEY || process.env.MEILI_MASTER_KEY || '';
const FORCE_RECREATE = process.env.FORCE_RECREATE === '1';

function slug(s = '') {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

function shortHash(s = '') {
  return crypto.createHash('sha1').update(s).digest('hex').slice(0, 8);
}

// Extract trailing token after hyphen, e.g. "WORCESTER - 29111311580" -> "29111311580"
function extractModel(name = '') {
  const m = String(name).match(/-\s*([A-Z0-9][A-Z0-9\-\/]*)\s*$/i);
  if (!m) return '';
  // favor digits-only if present
  const digits = m[1].match(/\d{5,}/)?.[0];
  return (digits || m[1]).replace(/\s+/g, '');
}

function normHead(text = '') {
  const t = String(text).toLowerCase();

  // detect tokens
  const hasHex =
    /\bhex(agon(al)?)?\b/.test(t) ||       // hex, hexagon, hexagonal
    /\ballen\b/.test(t) ||                 // allen
    /\bsocket\s+cap\b/.test(t) ||          // socket cap (SHCS)
    /\bshcs\b/.test(t) ||                  // SHCS acronym
    /\bhex\s*hd\b/.test(t) ||              // "hex hd"
    /\bhex\s*head\b/.test(t);              // "hex head"

  const hasPozi = /\bpozi(driv|drive)?\b/.test(t);
  const hasPhillips = /\bphil(lips)?\b|\bcross\b/.test(t);
  const hasSlot = /\bslot(ted)?\b/.test(t);
  const hasPan = /\bpan\b/.test(t);
  const hasCap = /\bcap\b/.test(t);

  // Prefer hex if both hex & slotted are present (e.g., "hexagon slotted head")
  if (hasHex) return 'hex';
  if (hasPozi) return 'pozi';
  if (hasPhillips) return 'phillips';
  if (hasSlot) return 'slotted';
  if (hasPan) return 'pan';
  if (hasCap) return 'cap';
  return '';
}


function parseSlots(itemText = '') {
  const t = String(itemText || '').replace(/\s+/g, ' ');
  const up = t.toUpperCase();

  // Thread: "M5", "M4.5", sometimes "NO.4" -> map to "No4"
  let thread = '';
  const mMetric = up.match(/\bM\s*([0-9]+(?:\.[0-9]+)?)\b/);
  if (mMetric) thread = `M${mMetric[1].replace(/^0+/, '')}`;

  // Length (mm): "X 16MM" or "16 MM"
  let length = undefined;
  const mLen1 = up.match(/\bX\s*([0-9]+(?:\.[0-9]+)?)\s*MM\b/);
  const mLen2 = up.match(/\b([0-9]+(?:\.[0-9]+)?)\s*MM\b/);
  const lenStr = (mLen1?.[1] || mLen2?.[1]);
  if (lenStr != null) {
    const num = Number(lenStr);
    if (!Number.isNaN(num)) length = num;
  }

  // Head type
  const head = normHead(up);

  return { thread, length, head };
}

function toItemText(obj) {
  // your leaf objects have { name, item, price }
  // keep a clean searchable text field from "item"
  const raw = obj.item ?? obj.item_text ?? '';
  return String(raw).replace(/\s+/g, ' ').trim();
}

function mapDoc(raw, i) {
  const group = raw.group ?? '';
  const category = raw.category ?? '';
  const name = raw.name ?? '';
  const item_text = toItemText(raw);
  const model = extractModel(name);

  const { thread, length, head } = parseSlots(item_text);

  // Stable pk: prefer model; fall back to group/category/name hash + index
  const base = (model ? model : `no_model_${slug(group)}_${slug(category)}_${shortHash(name)}`);
  const pk = `${base}_${i}`;

  const doc = {
    pk,
    id: pk,
    name,
    group,
    category,
    model: model || undefined,
    item_text: item_text || undefined,
    thread: thread || undefined,
    head: head || undefined,
  };
  if (length !== undefined) doc.length = length;
  // keep a raw copy for debugging (not searchable)
  doc._raw = { ...raw };

  return doc;
}

async function ensureIndex(indexName, desiredPrimaryKey = 'pk') {
  // check if exists
  const res = await fetch(`${MEILI_HOST}/indexes/${encodeURIComponent(indexName)}`, {
    headers: { Authorization: API_KEY ? `Bearer ${API_KEY}` : undefined }
  });
  if (res.ok) {
    const meta = await res.json();
    if (FORCE_RECREATE || meta.primaryKey !== desiredPrimaryKey) {
      console.log(`Index ${indexName} exists with primaryKey="${meta.primaryKey}"${FORCE_RECREATE ? ' — recreating because FORCE_RECREATE=1' : ''}`);
      console.log(`Creating index ${indexName} with primaryKey="${desiredPrimaryKey}" at ${MEILI_HOST}`);
      await fetch(`${MEILI_HOST}/indexes/${encodeURIComponent(indexName)}`, {
        method: 'DELETE',
        headers: { Authorization: API_KEY ? `Bearer ${API_KEY}` : undefined }
      });
      const created = await fetch(`${MEILI_HOST}/indexes`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: API_KEY ? `Bearer ${API_KEY}` : undefined
        },
        body: JSON.stringify({ uid: indexName, primaryKey: desiredPrimaryKey })
      });
      if (!created.ok) throw new Error(`Failed to create index: ${await created.text()}`);
    } else {
      console.log(`Index ${indexName} exists with primaryKey="${meta.primaryKey}"`);
    }
  } else if (res.status === 404) {
    console.log(`Creating index ${indexName} with primaryKey="${desiredPrimaryKey}" at ${MEILI_HOST}`);
    const created = await fetch(`${MEILI_HOST}/indexes`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: API_KEY ? `Bearer ${API_KEY}` : undefined
      },
      body: JSON.stringify({ uid: indexName, primaryKey: desiredPrimaryKey })
    });
    if (!created.ok) throw new Error(`Failed to create index: ${await created.text()}`);
  } else {
    throw new Error(`Failed to get index metadata: ${res.status} ${await res.text()}`);
  }

  // settings
  const settings = {
    searchableAttributes: ['name', 'item_text', 'model', 'group', 'category'],
    filterableAttributes: ['thread', 'length', 'head', 'group', 'category', 'model'],
    sortableAttributes: [],
    distinctAttribute: undefined
  };
  const sres = await fetch(`${MEILI_HOST}/indexes/${encodeURIComponent(indexName)}/settings`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: API_KEY ? `Bearer ${API_KEY}` : undefined
    },
    body: JSON.stringify(settings)
  });
  if (!sres.ok) throw new Error(`Failed to set settings: ${await sres.text()}`);
}

async function addBatch(indexName, docs) {
  const res = await fetch(`${MEILI_HOST}/indexes/${encodeURIComponent(indexName)}/documents`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: API_KEY ? `Bearer ${API_KEY}` : undefined
    },
    body: JSON.stringify(docs)
  });
  if (!res.ok) throw new Error(`Add documents failed: ${await res.text()}`);
  const task = await res.json();
  await waitTask(indexName, task.taskUid);
}

async function waitTask(indexName, taskUid, timeoutMs = 120_000) {
  const start = Date.now();
  for (;;) {
    const r = await fetch(`${MEILI_HOST}/tasks/${taskUid}`, {
      headers: { Authorization: API_KEY ? `Bearer ${API_KEY}` : undefined }
    });
    const j = await r.json();
    if (j.status === 'succeeded') return;
    if (j.status === 'failed') throw new Error(`Task ${taskUid} failed: ${j.error?.message || JSON.stringify(j)}`);
    if (Date.now() - start > timeoutMs) throw new Error(`Task ${taskUid} timed out`);
    await new Promise(res => setTimeout(res, 300));
  }
}

async function readNdjson(filePath) {
  const stream = fs.createReadStream(filePath, 'utf8');
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  const out = [];
  for await (const line of rl) {
    const l = line.trim();
    if (!l) continue;
    out.push(JSON.parse(l));
  }
  return out;
}

async function main() {
  const input = process.argv[2];
  if (!input) {
    console.error('Usage: node scripts/index-meili.mjs /path/to/parts.ndjson');
    process.exit(1);
  }
  const abs = path.resolve(process.cwd(), input);
  console.log(`Reading ${abs}`);

  // Expect NDJSON produced by jq step
  const raw = await readNdjson(abs);
  console.log(`Parsed ${raw.length} raw record(s). Ensuring index ${MEILI_INDEX} at ${MEILI_HOST}`);

  await ensureIndex(MEILI_INDEX, 'pk');

  // Map & index in batches
  const mapped = raw.map((r, i) => mapDoc(r, i));
  // show one example
  console.log('Mapped example:', JSON.stringify(mapped.find(d => d), null, 2));

  const BATCH = 1000;
  for (let i = 0; i < mapped.length; i += BATCH) {
    const chunk = mapped.slice(i, i + BATCH);
    await addBatch(MEILI_INDEX, chunk);
    console.log(`Indexed ${Math.min(i + BATCH, mapped.length)}/${mapped.length}...`);
  }

  // Stats
  const stats = await fetch(`${MEILI_HOST}/indexes/${encodeURIComponent(MEILI_INDEX)}/stats`, {
    headers: { Authorization: API_KEY ? `Bearer ${API_KEY}` : undefined }
  }).then(r => r.json());
  console.log('Done. Index stats:', stats);
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});

