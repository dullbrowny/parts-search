#!/usr/bin/env bash
set -euo pipefail

echo "== parts-search: applying LLM exact-filter patch =="

# --- helpers ---------------------------------------------------------------
die(){ echo "ERROR: $*" >&2; exit 1; }

# detect files
ROOT="$(pwd)"
SERVER_FILE="server/ai-server.mjs"
SMOKE_FILE="scripts/ai-smoke.mjs"
SLOT_UTILS="scripts/slot-utils.mjs"

# Try common App.jsx locations
APP_FILE=""
for p in "src/App.jsx" "App.jsx"; do
  if [ -f "$p" ]; then APP_FILE="$p"; break; fi
done

[ -f "$SERVER_FILE" ] || die "Missing $SERVER_FILE"
[ -f "$SMOKE_FILE" ]  || echo "WARN: $SMOKE_FILE not found (ok—CLI smoke unchanged)."
[ -n "$APP_FILE" ]    || die "Could not find App.jsx (looked in src/App.jsx and App.jsx)."

# --- 0) create feature branch ------------------------------------------------
if git rev-parse --git-dir >/dev/null 2>&1; then
  git checkout -b feat/llm-exact-and-chat 2>/dev/null || true
else
  echo "Repo is not a git repository; continuing anyway (changes will be local only)."
fi

# --- 1) write scripts/slot-utils.mjs ----------------------------------------
mkdir -p scripts
if [ ! -f "$SLOT_UTILS" ]; then
  cat > "$SLOT_UTILS" <<'EOF'
// Shared helpers to prevent drift (indexer/CLI/server/UI).
export function toIntOrNull(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function normThread(t) {
  if (!t) return '';
  const s = String(t).trim();
  const m = s.match(/^m?\s*([0-9]+(?:\.[0-9]+)?)$/i);
  if (m) return `M${m[1]}`;
  return s.toUpperCase();
}

export function normHead(h) {
  if (!h) return '';
  const s = String(h).toLowerCase();
  if (/(hex(agon|agonal)?|allen|socket\s*cap|shcs)/i.test(s)) return 'hex';
  if (/(slotted|slot\s*hd?)/i.test(s)) return 'slotted';
  if (/(pozi(driv)?|pzd)/i.test(s)) return 'pozi';
  if (/(phillips|cross)/i.test(s)) return 'phillips';
  if (/torx|tx/i.test(s)) return 'torx';
  return s;
}

export function buildMeiliFilterFromSlots(slots = {}) {
  const parts = [];
  if (slots.thread) {
    const T = normThread(slots.thread);
    parts.push(`(thread = "${T}" OR thread = "${T.toLowerCase()}")`);
  }
  if (slots.length !== undefined && slots.length !== null && slots.length !== '') {
    const n = toIntOrNull(slots.length);
    if (n !== null) parts.push(`(length = ${n} OR length = "${n}")`);
    else parts.push(`(length = "${String(slots.length)}")`);
  }
  if (slots.head) parts.push(`head = "${normHead(slots.head)}"`);
  return parts.join(' AND ');
}
EOF
  echo "wrote $SLOT_UTILS"
else
  echo "exists $SLOT_UTILS (leaving as-is)"
fi

# --- 2) patch server/ai-server.mjs ------------------------------------------
node >/dev/null 2>&1 -e "process.exit(0)" || die "Node is required to run this patcher."

node <<'NODE'
const fs = require('fs');
const path = 'server/ai-server.mjs';
let s = fs.readFileSync(path, 'utf8');

function ensureImport(src, what, fromPath) {
  if (src.includes(what) && src.includes(fromPath)) return src;
  const line = `import { ${what} } from '../${fromPath}';\n`;
  // put after first import block
  const m = src.match(/(^import[^\n]*\n)+/);
  if (m) return src.replace(m[0], m[0] + line);
  return line + src;
}

// 2a) import shared helpers
s = ensureImport(s, 'normThread, normHead, toIntOrNull, buildMeiliFilterFromSlots', 'scripts/slot-utils.mjs');

// 2b) normalize LLM extract output
s = s.replace(
  /return\s*\{\s*thread:\s*parsed\.thread[^\}]+\};/s,
  `{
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
  }`
);

// 2c) /api/ai/extract should also return filter
s = s.replace(
  /app\.post\('\/api\/ai\/extract'[\s\S]*?res\.json\(\{\s*ok:\s*true,\s*slots\s*\}\);\s*\}\);\s*/m,
  `app.post('/api/ai/extract', async (req, res) => {
  const { query = '' } = req.body || {};
  const slots = await llmExtract(query);
  const filter = buildMeiliFilterFromSlots(slots);
  res.json({ ok: true, slots, filter });
});\n`
);

// 2d) add /api/ai/exact-search if missing
if (!/\/api\/ai\/exact-search/.test(s)) {
  s += `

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
`;
}

fs.writeFileSync(path, s, 'utf8');
console.log('patched server/ai-server.mjs');
NODE

# --- 3) patch App.jsx --------------------------------------------------------
node <<'NODE'
const fs = require('fs');

function patchApp(appPath) {
  let s = fs.readFileSync(appPath, 'utf8');
  let changed = false;

  // 3a) add AI_URL const after MEILI_* if missing
  if (!/const\s+AI_URL\s*=/.test(s)) {
    const meiliIdx = s.match(/const\s+MEILI_INDEX[^\n]*\n/);
    if (meiliIdx) {
      const insertAt = s.indexOf(meiliIdx[0]) + meiliIdx[0].length;
      s = s.slice(0, insertAt) + `const AI_URL      = import.meta.env.VITE_AI_URL || '';\n` + s.slice(insertAt);
      changed = true;
    }
  }

  // 3b) fix length_mm filter → length (number or string)
  // Replace any filter.push(`length_mm = ${Number(filters.length_mm)}`) with OR variant
  s = s.replace(
    /filter\.push\(\s*`[^`]*length_mm\s*=\s*\$\{[^}]+\}[^`]*`\s*\);/g,
    'filter.push(`(length = ${Number(filters.length_mm)} OR length = "${Number(filters.length_mm)}")`);'
  );

  // 3c) add aiExtractFilter helper if missing
  if (!/async function aiExtractFilter\(/.test(s)) {
    s = s.replace(/async function meiliSearch\([^\)]*\)\s*\{[\s\S]*?\}\s*\n/, (m) =>
      m + `
async function aiExtractFilter(q) {
  if (!AI_URL) return null;
  const res = await fetch(\`\${AI_URL}/api/ai/extract\`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: q })
  });
  if (!res.ok) return null;
  const j = await res.json();
  return j?.filter || null;
}
`
    );
    changed = true;
  }

  // 3d) in the main search flow, prefer exact path if exactOnly && AI_URL
  // Replace the common line: const r = await meiliSearch({ q: qtext, filters });
  if (s.includes('const r = await meiliSearch({ q: qtext, filters });') && !s.includes('Exact only') ) {
    s = s.replace(
      'const r = await meiliSearch({ q: qtext, filters });',
      `let r;
if (exactOnly && AI_URL) {
  const filter = await aiExtractFilter(query || qtext);
  const body = { q: '', limit: 20, filter };
  const res = await fetch(\`\${MEILI_URL}/indexes/\${MEILI_INDEX}/search\`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': \`Bearer \${MEILI_KEY}\` },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(\`Meili search failed: \${res.status}\`);
  r = await res.json();
} else {
  r = await meiliSearch({ q: qtext, filters });
}`
    );
    changed = true;
  }

  // 3e) read back length from hits when length_mm is missing
  // Replace "length_mm: <something>," with combined fallback expression.
  s = s.replace(
    /length_mm:\s*[^,]+,/,
    `length_mm: p.length_mm != null
                ? (typeof p.length_mm === "string" ? Number(p.length_mm) : p.length_mm)
                : (p.length != null ? (typeof p.length === "string" ? Number(p.length) : p.length) : undefined),`
  );

  fs.writeFileSync(appPath, s, 'utf8');
  console.log('patched', appPath);
}

const tries = ['src/App.jsx', 'App.jsx'];
for (const p of tries) {
  if (fs.existsSync(p)) {
    patchApp(p);
    process.exit(0);
  }
}
console.error('App.jsx not found (src/App.jsx or App.jsx)');
process.exit(1);
NODE

# --- 4) update env example ---------------------------------------------------
if [ -f ".env.local.example" ]; then
  grep -q '^VITE_AI_URL=' .env.local.example || echo 'VITE_AI_URL=http://127.0.0.1:8787' >> .env.local.example
  grep -q '^VITE_CHAT_ENABLED=' .env.local.example || echo 'VITE_CHAT_ENABLED=false' >> .env.local.example
  echo "updated .env.local.example"
fi

# --- 5) commit ---------------------------------------------------------------
if git rev-parse --git-dir >/dev/null 2>&1; then
  git add -A
  git commit -m "feat: exact-filter pipeline (server+ui) using shared slot-utils; align length; optional LLM path on Exact"
  echo "✅ committed on branch feat/llm-exact-and-chat"
else
  echo "NOTE: not a git repo—changes are local only."
fi

echo "== Done. =="
echo
echo "Next:"
echo "  1) Ensure .env.local has:"
echo "     VITE_MEILI_URL=http://127.0.0.1:7700"
echo "     VITE_MEILI_INDEX=parts"
echo "     VITE_MEILI_KEY=<SEARCH_KEY>"
echo "     VITE_AI_URL=http://127.0.0.1:8787"
echo "  2) Start Meili + reindex (if needed):"
echo "     FORCE_RECREATE=1 node scripts/index-meili.mjs /tmp/parts.ndjson"
echo "  3) Start server:  node server/ai-server.mjs"
echo "  4) Start UI:      npm run dev"
echo "  5) In the app: search 'M5 x 16 hex', tick 'Exact only' → should return the 29111311580_* family."

