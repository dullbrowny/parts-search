#!/usr/bin/env node

/**
 * AI smoke test for parts-search:
 * - Extracts slots from a natural-language query (via OpenAI if available; regex fallback otherwise)
 * - Builds a robust Meilisearch filter (handles number vs string and head synonyms)
 * - Executes a Meilisearch query and prints top results
 *
 * Env:
 *   MEILI_HOST       (default: http://127.0.0.1:7700)
 *   MEILI_INDEX      (default: parts)
 *   MEILI_KEY        (preferred bearer key for Meili)
 *   MEILI_SEARCH_KEY (fallback bearer key for Meili)
 *   OPENAI_API_KEY   (optional; if missing, regex fallback is used)
 *   OPENAI_MODEL     (default: gpt-4o-mini)
 */

const host  = process.env.MEILI_HOST  || 'http://127.0.0.1:7700';
const index = process.env.MEILI_INDEX || 'parts';
const meiliKey = process.env.MEILI_KEY || process.env.MEILI_SEARCH_KEY || '';
const openaiKey = process.env.OPENAI_API_KEY || '';
const openaiModel = process.env.OPENAI_MODEL || 'gpt-4o-mini';

const argvQuery = process.argv.slice(2).join(' ').trim();

if (!argvQuery) {
  console.error('Usage: node scripts/ai-smoke.mjs "<query>"');
  console.error('Example: node scripts/ai-smoke.mjs "M5 x 16 hex exact"');
  process.exit(1);
}

/* ------------------------------- Utilities ------------------------------- */

function logJSON(label, obj) {
  // Pretty-ish log compatible with your prior messages
  const single = JSON.stringify(obj, (k, v) => v, 2)
    .replace(/\n/g, '\n')
    .replace(/\s+\n/g, '\n');
  console.log(`${label}: ${single}`);
}

function toIntOrNull(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/* ------------------------ Normalization & Filters ------------------------ */

function normThread(t) {
  if (!t) return '';
  const s = String(t).trim();
  const m = s.match(/^m?\s*(\d+(?:\.\d+)?)$/i);
  if (m) return `M${m[1]}`;
  // If already like "M5"
  if (/^m\d+(\.\d+)?$/i.test(s)) return s.toUpperCase();
  return s.toUpperCase();
}

function normHead(h) {
  if (!h) return '';
  const s = String(h).toLowerCase();

  // map common synonyms to canonical values we stored during indexing
  if (/(hex(agon|agonal)?|allen|socket\s*cap|shcs)/i.test(s)) return 'hex';
  if (/(slotted|slot\s*hd?)/i.test(s)) return 'slotted';
  if (/(pozi(driv)?|pzd)/i.test(s)) return 'pozi';
  if (/(phillips|cross)/i.test(s)) return 'phillips';
  if (/torx|tx/i.test(s)) return 'torx';
  return s; // already normalized or unknown -> pass through
}

/**
 * Build a robust Meili filter string for the slots.
 * - handles (length as number) OR (length as "string")
 * - thread case-insensitive
 * - head normalized to lowercase canonical form
 */
function buildMeiliFilterFromSlots(slots = {}) {
  const parts = [];

  if (slots.thread) {
    const T = normThread(slots.thread);
    parts.push(`(thread = "${T}" OR thread = "${T.toLowerCase()}")`);
  }

  if (slots.length !== undefined && slots.length !== null && slots.length !== '') {
    const n = toIntOrNull(slots.length);
    if (n !== null) {
      parts.push(`(length = ${n} OR length = "${n}")`);
    } else {
      parts.push(`(length = "${String(slots.length)}")`);
    }
  }

  if (slots.head) {
    const h = normHead(slots.head);
    parts.push(`head = "${h}"`);
  }

  return parts.length ? parts.join(' AND ') : '';
}

/* ------------------------------- Meili API ------------------------------- */

async function meiliHealth() {
  const res = await fetch(`${host}/health`);
  if (!res.ok) return { ok: false, status: res.status };
  const j = await res.json().catch(() => ({}));
  return { ok: j.status === 'available', status: j.status };
}

async function meiliSearch({ q = '', filter = '', limit = 5 } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (meiliKey) headers.Authorization = `Bearer ${meiliKey}`;

  const body = { q, limit };
  if (filter) body.filter = filter;

  const res = await fetch(`${host}/indexes/${index}/search`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const err = await res.text().catch(() => '');
    throw new Error(`Meili search failed ${res.status}: ${err}`);
  }
  return res.json();
}

/* ----------------------------- Slot Extraction --------------------------- */

function regexExtract(query) {
  const q = query.trim();

  // thread: look for M5, m6, etc or standalone number that looks like thread
  let thread = '';
  const mThread = q.match(/\b[Mm]\s*([0-9]+(?:\.[0-9]+)?)\b/);
  if (mThread) thread = `M${mThread[1]}`;

  // length: look for x 16, or 16mm, or explicit number after 'x'
  let length = null;
  const mLen1 = q.match(/\bx\s*([0-9]+(?:\.[0-9]+)?)\b/i);
  const mLen2 = q.match(/\b([0-9]+(?:\.[0-9]+)?)\s*mm\b/i);
  if (mLen1) length = toIntOrNull(mLen1[1]);
  if (length === null && mLen2) length = toIntOrNull(mLen2[1]);

  // head synonyms
  let head = '';
  if (/(hex(agon|agonal)?|allen|socket\s*cap|shcs)/i.test(q)) head = 'hex';
  else if (/(slotted|slot\s*hd?)/i.test(q)) head = 'slotted';
  else if (/(pozi(driv)?|pzd)/i.test(q)) head = 'pozi';
  else if (/(phillips|cross)/i.test(q)) head = 'phillips';
  else if (/torx|tx/i.test(q)) head = 'torx';

  const exact = /\bexact\b/i.test(q);

  return {
    thread: thread || '',
    length: length ?? '',
    head: head || '',
    exact,
  };
}

async function llmExtract(query) {
  if (!openaiKey) {
    return { ok: false, reason: 'OPENAI_API_KEY not set', slots: regexExtract(query) };
  }

  const prompt = [
    {
      role: 'system',
      content: `You extract structured slot values from hardware part queries.
Return only valid JSON with fields:
- thread (string like "M5" or empty)
- length (integer mm if present else empty string)
- head (lowercase canonical: "hex", "slotted", "pozi", "phillips", "torx", or empty)
- exact (boolean)

Normalize:
- "m 5" => "M5"
- head synonyms: allen/socket cap/shcs => "hex"; slotted => "slotted"; pozi/pozidriv/pzd => "pozi"; phillips/cross => "phillips"; torx/tx => "torx".
If not found, set empty string (or false for exact).`,
    },
    {
      role: 'user',
      content: `Query: ${query}\n\nReturn JSON only.`,
    },
  ];

  try {
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${openaiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: openaiModel,
        temperature: 0,
        max_tokens: 100,
        messages: prompt,
        response_format: { type: 'json_object' },
      }),
    });

    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      return { ok: false, reason: `OpenAI ${res.status}: ${txt}`, slots: regexExtract(query) };
    }

    const data = await res.json();
    const raw = data?.choices?.[0]?.message?.content || '{}';
    let slots;
    try {
      slots = JSON.parse(raw);
    } catch {
      slots = regexExtract(query);
    }

    // Final normalization pass
    slots.thread = normThread(slots.thread);
    const n = toIntOrNull(slots.length);
    slots.length = n ?? (slots.length === '' ? '' : String(slots.length));
    slots.head = normHead(slots.head);
    slots.exact = !!slots.exact;

    return { ok: true, slots };
  } catch (e) {
    return { ok: false, reason: String(e), slots: regexExtract(query) };
  }
}

/* --------------------------------- Main ---------------------------------- */

(async function main() {
  const health = await meiliHealth();
  const aiOk = !!openaiKey;

  logJSON('Health', {
    ok: health.ok,
    ai: aiOk,
    meili: health.ok,
    index,
    host,
  });

  // Extract slots (LLM preferred; fallback to regex)
  const ext = await llmExtract(argvQuery);
  const slots = ext.slots || {};
  logJSON('Extract', { ok: ext.ok, slots, ...(ext.ok ? {} : { note: ext.reason }) });

  // Build filter and search
  const filter = buildMeiliFilterFromSlots(slots);
  const useQueryText = slots.exact ? '' : argvQuery; // exact => filter-only
  try {
    const result = await meiliSearch({ q: useQueryText, filter, limit: 5 });
    console.log('Filter used:', filter || '(none)');
    console.log('Top ids:', (result.hits || []).map(h => h.id));
  } catch (err) {
    console.error('Meili search error:', String(err));
    process.exitCode = 1;
  }
})();

