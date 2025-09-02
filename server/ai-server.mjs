// server/ai-server.mjs

import { normThread, normHead, toIntOrNull, buildMeiliFilterFromSlots } from '../scripts/slot-utils.mjs';
import fetch from "node-fetch";

import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { MeiliSearch } from 'meilisearch';

// OpenAI is optional — server works without a key (falls back to lexical scoring)
let openai = null;
let openaiModel = process.env.OPENAI_MODEL || 'gpt-4o-mini';
try {
  const { default: OpenAI } = await import('openai');
  if (process.env.OPENAI_API_KEY) {
    openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  }
} catch (e) {
  // package not installed — that's okay, we run without LLM
}

const PORT = Number(process.env.PORT || 8787);
const MEILI_HOST = process.env.MEILI_HOST || 'http://127.0.0.1:7700';
const MEILI_API_KEY = process.env.MEILI_API_KEY || '';
const MEILI_INDEX = process.env.MEILI_INDEX || 'parts';

const app = express();
app.use(cors());
app.use(express.json({ limit: '50mb' }));

// ---- Meili client ----
const meili = new MeiliSearch({ host: MEILI_HOST, apiKey: MEILI_API_KEY });
const idx = () => meili.index(MEILI_INDEX);

// ---- helpers ----
function tokenize(s = '') {
  return (s || '')
    .toLowerCase()
    .replace(/[^a-z0-9\.\- ]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function simpleExtract(query = '') {
  const q = query.toLowerCase();
  const thread = (q.match(/m[0-9]+/) || [null])[0];
  const length = (q.match(/\b([0-9]{1,3})\b(?!\s*x)/) || [null, null])[1] // standalone number
               || (q.match(/x\s*([0-9]{1,3})/) || [null, null])[1];
  const head = (q.match(/\b(hex|pozi|pan|slot|allen|torx|phillips)\b/) || [null])[0];
  const exact = /\bexact\b|["“”]/.test(q);
  return { thread, length: length ? Number(length) : null, head, exact };
}

async function llmExtract(query) {
  if (!openai) return simpleExtract(query);
  try {
    const sys = `You extract slots from hardware-like queries. 
Return JSON with keys: thread (string or null), length (number or null, mm), head (string or null), exact (boolean).
Only return JSON.`;
    const user = `Query: "${query}"`;
    const resp = await openai.chat.completions.create({
      model: openaiModel,
      temperature: 0.1,
      messages: [{ role: 'system', content: sys }, { role: 'user', content: user }],
      response_format: { type: 'json_object' }
    });
    const txt = resp.choices?.[0]?.message?.content || '{}';
    const parsed = JSON.parse(txt);
    // ensure shape
    {
    const slots = {
      thread: parsed.thread ?? null,
      length: parsed.length ?? null,
      head: parsed.head ?? null,
      exact: !!parsed.exact,
    };
    slots.thread = slots.thread ? normThread(slots.thread) : null;
    const n = toIntOrNull(slots.length);
    slots.length = n ?? (slots.length === '' ? null : slots.length);
    slots.head = normHead(slots.head);
    return slots;
  }
  } catch {
    return simpleExtract(query);
  }
}

function scoreCandidate(query, slots, c) {
  // c may be a Meili doc, try common fields
  const hay = [
    c.model,
    c.name,
    c.title,
    c.text,
    c.description,
    c.category,
    c.group,
    JSON.stringify(c)
  ].filter(Boolean).join(' ').toLowerCase();

  const qTokens = tokenize(query);
  let score = 0;

  // token overlap
  for (const t of qTokens) if (hay.includes(t)) score += 1;

  // slot boosts
  if (slots.thread && hay.includes(slots.thread.toLowerCase())) score += 3;
  if (slots.head && hay.includes(slots.head.toLowerCase())) score += 2;
  if (slots.length && new RegExp(`\\b${slots.length}\\b`).test(hay)) score += 1.5;

  // explicit model token like 29111311520, etc.
  const modelLike = query.match(/\b[0-9]{8,}\b/);
  if (modelLike && hay.includes(modelLike[0])) score += 10;

  return score;
}

async function rerankWithLLM(query, candidates) {
  if (!openai) {
    // fallback: lexical + slot heuristic
    const slots = simpleExtract(query);
    return candidates
      .map(c => ({ c, s: scoreCandidate(query, slots, c) }))
      .sort((a,b) => b.s - a.s)
      .map(x => x.c);
  }
  // LLM scoring in batch: keep it simple to avoid long prompts
  const slots = await llmExtract(query);
  const scored = candidates.map(c => ({ c, s: scoreCandidate(query, slots, c) }));
  scored.sort((a,b) => b.s - a.s);
  return scored.map(x => x.c);
}

async function meiliSearch({ query, group, category, limit = 20 }) {
  const filter = [];
  if (group) filter.push(`group = "${group.replace(/"/g, '\\"')}"`);
  if (category) filter.push(`category = "${category.replace(/"/g, '\\"')}"`);

  const params = {
    q: query || '',
    limit,
  };
  if (filter.length) params.filter = filter;

  const res = await idx().search(query || '', params);
  return res.hits || [];
}

// ---- routes ----

// /api/health — shows Meili + OpenAI + key presence
app.get('/api/health', async (_req, res) => {
  try {
    const host  = process.env.MEILI_HOST || 'http://127.0.0.1:7700';
    const index = process.env.MEILI_INDEX || 'parts';

    // ping Meili directly (no auth required for /health)
    const ping = await fetch(`${host}/health`).then(r => r.json()).catch(() => ({}));
    const meiliOk = ping?.status === 'available' || ping?.status === 'ok';

    const authPresent = !!(
      process.env.MEILI_API_KEY ||
      process.env.MEILI_SEARCH_KEY ||
      process.env.MEILI_KEY ||
      process.env.MEILI_MASTER_KEY
    );

    res.json({
      ok: meiliOk,
      ai: !!process.env.OPENAI_API_KEY,
      meili: meiliOk,
      index,
      host,
      auth: authPresent,   // <- this is the new field you asked for
    });
  } catch (e) {
    res.json({
      ok: false,
      ai: !!process.env.OPENAI_API_KEY,
      meili: false,
      index: process.env.MEILI_INDEX,
      host: process.env.MEILI_HOST,
      auth: !!(process.env.MEILI_API_KEY || process.env.MEILI_SEARCH_KEY || process.env.MEILI_KEY || process.env.MEILI_MASTER_KEY),
      error: String(e),
    });
  }
});

app.post('/api/ai/extract', async (req, res) => {
  const { query = '' } = req.body || {};
  const slots = await llmExtract(query);
  const filter = buildMeiliFilterFromSlots(slots);
  res.json({ ok: true, slots, filter });
});
app.post('/api/ai/rerank', async (req, res) => {
  const { query = '', candidates = [] } = req.body || {};
  const ranked = await rerankWithLLM(query, candidates);
  res.json({ ok: true, results: ranked });
});

app.post('/api/ai/search', async (req, res) => {
  const { query = '', group = '', category = '', limit = 20 } = req.body || {};
  try {
    const hits = await meiliSearch({ query, group, category, limit: limit || 20 });
    const ranked = await rerankWithLLM(query, hits);
    res.json({ ok: true, results: ranked });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e) });
  }
});

app.listen(PORT, () => {
  console.log(`[ai-server] listening on http://localhost:${PORT}`);
  console.log(`[ai-server] Meili index="${MEILI_INDEX}" host=${MEILI_HOST} | OpenAI=${!!openai}`);
});


// Natural-language chat → returns text + applied filter + top hits
app.post('/api/ai/chat', async (req, res) => {
  try {
    const { history = [], user = "", limit = 12 } = req.body || {};
    const q = String(user || "").trim();
    if (!q) return res.status(400).json({ ok: false, error: "empty" });

    // 1) Extract slots just like /api/ai/exact-search
    const slots = await llmExtract(q);
    const filter = buildMeiliFilterFromSlots(slots);

    // 2) Decide search mode (pure filter when "exact" or when we have useful slots)
    const wantsExact = /\b(exact|strict|equals?)\b/i.test(q);
    const queryForMeili = (wantsExact || filter) ? "" : q;

    // 3) Run Meili using the SAME client/index you already use (carries API key)
    const r = await idx().search(queryForMeili, {
      filter: filter || undefined,
      limit: limit || 12,
    });

    const hits = r.hits || [];
    const total = r.estimatedTotalHits ?? hits.length;

    // 4) Friendly, auditable text
    const lines = [];
    if (wantsExact || filter) lines.push(`I applied this filter:\n${filter || "(none)"}`);
    else lines.push(`I searched for: “${q}”`);
    lines.push(`Top ${Math.min(limit, hits.length)} result(s):`);
    hits.slice(0, limit).forEach((h, i) => {
      const name = h.name || h.item_text || h.model || h.id;
      const g = h.group ? ` — ${h.group}` : "";
      lines.push(`${i + 1}. ${name}${g}`);
    });

    return res.json({
      ok: true,
      text: lines.join("\n"),
      filter,
      slots,
      results: hits.slice(0, limit),
      estimatedTotalHits: total,
    });
  } catch (e) {
    return res.status(200).json({ ok: false, error: String(e.message || e) });
  }
});

app.post('/api/ai/exact-search', async (req, res) => {
  const { query = '', limit = 20 } = req.body || {};
  try {
    const slots = await llmExtract(query);
    const filter = buildMeiliFilterFromSlots(slots);
    const q = slots.exact ? '' : query;
    const r = await idx().search(q, { filter, limit: limit || 20 });
    res.json({ ok: true, filter, slots, results: r.hits || [] });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e) });
  }
});
