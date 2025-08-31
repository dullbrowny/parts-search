import React, { useEffect, useMemo, useState } from "react";

/**
 * Parts Search – merged, stable drop‑in (with test-friendly IDs)
 * - Deterministic local search + optional MeiliSearch backend
 * - Large-file loader with progress + "Ready ✓ Loaded N"
 * - Query parsing with slots: thread (M5), length (16mm), head (hex|pozi|...)
 * - "Exact only" post-filter that never clears state
 * - Group & Category dropdowns (dependent)
 * - Hidden #fileInput for Playwright; label triggers click
 * - Adds [data-testid="result-card"] for robust e2e
 */

// ---------- Utilities ----------
function toWords(s) {
  return (s || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function parseSlotsFromText(s) {
  const t = (s || "").toLowerCase();
  const thread = (t.match(/\bm\d+\b/) || [])[0]?.toUpperCase();
  const lengthStr = (t.match(/\b(\d+)\s*mm\b/) || [])[1];
  const length_mm = lengthStr ? Number(lengthStr) : undefined;
  const headRaw = (t.match(/\b(hexagon|hex|pozi|pan|slot|slotted|countersunk|button|cap|allen|torx)\b/) || [])[1];
  const head = headRaw === "hexagon" ? "hex" : headRaw;
  const model = (t.match(/(\d{5,})\b/g) || []).pop();
  return { thread, length_mm, head, model };
}

function normalizeQuery(q) {
  let t = (q || "").toLowerCase();
  t = t.replace(/-/g, " ");
  t = t.replace(/\bhexagonal?\b/g, "hex");
  t = t.replace(/\bslotted\b/g, "slot");
  t = t.replace(/\bpozidriv\b/g, "pozi");
  t = t.replace(/\bcsk\b/g, "countersunk");
  t = t.replace(/\bx\b/g, " x ");

  const slots = parseSlotsFromText(t);
  const tokens = toWords(t);
  return { raw: q, tokens, ...slots };
}

function enrichRecord(rec, group, category) {
  const name = rec.name || rec.title || "";
  const item_text = rec.item || rec.item_text || rec.description || "";
  const joined = [name, item_text, group, category].join(" ");
  const words = toWords(joined);
  const slots = parseSlotsFromText(joined);
  return {
    ...rec,
    group,
    category,
    __parsed: {
      name,
      item_text,
      words,
      ...slots,
    },
  };
}

function exactSlotMatch(p, slots) {
  if (!p) return false;
  if (slots.thread && p.thread !== slots.thread) return false;
  if (slots.length_mm && p.length_mm !== slots.length_mm) return false;
  if (slots.head && p.head !== slots.head) return false;
  return true;
}

function scoreRecord(rec, nq, filters) {
  const p = rec.__parsed || {};
  let s = 0;

  // Exact slots first
  if (nq.thread && p.thread === nq.thread) s += 10;
  if (nq.length_mm && p.length_mm === nq.length_mm) s += 8;
  if (nq.head && p.head === nq.head) s += 6;

  // Filter matches
  if (filters?.group && rec.group === filters.group) s += 4;
  if (filters?.category && rec.category === filters.category) s += 3;

  // Token overlap
  const set = new Set(p.words || []);
  for (const tok of nq.tokens || []) if (set.has(tok)) s += 1;

  // Bonus if looks like a screw/bolt and query says so
  const txt = (p.item_text || p.name || "").toLowerCase();
  const q = (nq.raw || "").toLowerCase();
  if (/\bscrew|bolt|fastener\b/.test(txt) && /\bscrew|bolt\b/.test(q)) s += 2;

  return s;
}

function uniq(arr) {
  return Array.from(new Set(arr.filter(Boolean)));
}

// ---------- Meili helper (optional) ----------
const MEILI_URL   = import.meta.env.VITE_MEILI_URL || '';
const MEILI_KEY   = import.meta.env.VITE_MEILI_KEY || '';
const MEILI_INDEX = import.meta.env.VITE_MEILI_INDEX || 'parts';
const AI_URL      = import.meta.env.VITE_AI_URL || '';
const USE_MEILI   = !!(MEILI_URL && MEILI_KEY);

async function meiliSearch({ q, filters, limit = 20 }) {
  const filter = [];
  if (filters.group)    filter.push(`group = "${filters.group.replace(/"/g, '\\"')}"`);
  if (filters.category) filter.push(`category = "${filters.category.replace(/"/g, '\\"')}"`);
  if (filters.thread)   filter.push(`thread = "${filters.thread}"`);
  if (filters.head)     filter.push(`head = "${filters.head}"`);
  if (filters.length_mm) filter.push(`(length = ${Number(filters.length_mm)} OR length = "${Number(filters.length_mm)}")`);

  const body = { q, limit, filter: filter.length ? filter : undefined };
  const res = await fetch(`${MEILI_URL}/indexes/${MEILI_INDEX}/search`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${MEILI_KEY}`
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Meili search failed: ${res.status}`);
  return res.json();
}


async function aiExtractFilter(q) {
  if (!AI_URL) return null;
  const res = await fetch(`${AI_URL}/api/ai/extract`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: q })
  });
  if (!res.ok) return null;
  const j = await res.json();
  return j?.filter || null;
}
function Badge({ label, value }) {
  if (value === undefined || value === null || value === "") return null;
  return (
    <span className="inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium mr-1">
      <span className="opacity-70 mr-1">{label}:</span>
      <span className="font-semibold">{String(value)}</span>
    </span>
  );
}

function PrettyJSON({ value }) {
  return (
    <pre className="mt-2 max-h-64 overflow-auto text-xs bg-gray-950/40 p-3 rounded-xl border">
      {JSON.stringify(value, null, 2)}
    </pre>
  );
}

export default function App() {
  const [rawData, setRawData] = useState([]);
  const [query, setQuery] = useState("");
  const [exactOnly, setExactOnly] = useState(false);

  const [filters, setFilters] = useState({
    group: "",
    category: "",
    thread: "",
    head: "",
    length_mm: p.length_mm != null
                ? (typeof p.length_mm === "string" ? Number(p.length_mm) : p.length_mm)
                : (p.length != null ? (typeof p.length === "string" ? Number(p.length) : p.length) : undefined), setIsLoading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [readyCount, setReadyCount] = useState(0);
  const [errorMsg, setErrorMsg] = useState("");

  const [remoteResults, setRemoteResults] = useState(null);

  const nq = useMemo(() => normalizeQuery(query), [query]);

  const groups = useMemo(() => uniq(rawData.map(d => d.group)), [rawData]);
  const categoriesForGroup = useMemo(() => {
    const cg = rawData.filter(d => !filters.group || d.group === filters.group).map(d => d.category);
    return uniq(cg);
  }, [rawData, filters.group]);

  async function loadJsonFile(file) {
    setErrorMsg("");
    setIsLoading(true);
    setProgress(0);
    setRemoteResults(null);

    try {
      const text = await new Promise((resolve, reject) => {
        const fr = new FileReader();
        fr.onerror = () => reject(fr.error || new Error("Failed to read file"));
        fr.onprogress = (e) => {
          if (e.lengthComputable) {
            const pct = Math.floor((e.loaded / e.total) * 100);
            setProgress(Math.min(99, pct));
          }
        };
        fr.onload = () => resolve(String(fr.result || ""));
        fr.readAsText(file);
      });

      const json = JSON.parse(text);
      const flattened = [];

      for (const brandKey of Object.keys(json)) {
        const brandObj = json[brandKey];
        if (brandObj && typeof brandObj === "object") {
          for (const groupKey of Object.keys(brandObj)) {
            const catObj = brandObj[groupKey];
            if (catObj && typeof catObj === "object") {
              for (const catKey of Object.keys(catObj)) {
                const arr = Array.isArray(catObj[catKey]) ? catObj[catKey] : [];
                for (const rec of arr) flattened.push(enrichRecord(rec, groupKey, catKey));
              }
            }
          }
        }
      }

      setRawData(flattened);
      setReadyCount(flattened.length);
      setProgress(100);
      setIsLoading(false);
    } catch (err) {
      console.error(err);
      setErrorMsg((err && err.message) || "Could not parse JSON");
      setIsLoading(false);
    }
  }

  function onFileInputChange(e) {
    const f = e.target.files?.[0];
    if (f) loadJsonFile(f);
  }

  const localResults = useMemo(() => {
    if (rawData.length === 0) return [];
    if (!query && !filters.thread && !filters.head && !filters.length_mm && !filters.group && !filters.category) return [];

    const scored = rawData
      .filter(rec =>
        (!filters.group || rec.group === filters.group) &&
        (!filters.category || rec.category === filters.category)
      )
      .map(rec => ({ rec, score: scoreRecord(rec, nq, filters) }));

    scored.sort((a, b) => b.score - a.score);

    let arr = scored.slice(0, 50);
    if (exactOnly && (nq.thread || nq.head || nq.length_mm)) {
      arr = arr.filter(({ rec }) => exactSlotMatch(rec.__parsed, nq));
    }
    return arr;
  }, [rawData, nq, filters, exactOnly, query]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!USE_MEILI) { setRemoteResults(null); return; }
      if (rawData.length === 0) { setRemoteResults(null); return; }

      const anyFilter = filters.group || filters.category || filters.thread || filters.head || filters.length_mm;
      if (!query && !anyFilter) { setRemoteResults([]); return; }

      const qtext = [nq.thread, nq.length_mm ? `${nq.length_mm}mm` : '', nq.head, (nq.tokens || []).join(' ')]
        .filter(Boolean).join(' ');

      try {
        const r = await meiliSearch({ q: qtext, filters });
        if (cancelled) return;
        const hits = (r.hits || []).map(h => {
          const p = h.__parsed || h;
          const rec = {
            group: h.group || p.group,
            category: h.category || p.category,
            __parsed: {
              name: p.name || p.item_text || p.title || "",
              item_text: p.item_text || p.item || "",
              thread: p.thread,
              length_mm: typeof p.length_mm === "string" ? Number(p.length_mm) : p.length_mm,
              head: p.head,
              words: toWords([p.name, p.item_text, p.title, h.group, h.category].join(" ")),
              model: p.model || (p.name && (p.name.match(/(\d{5,})\b/g) || []).pop()) || undefined,
            }
          };
          return { rec, score: 999 };
        });

        let arr = hits;
        if (exactOnly && (nq.thread || nq.head || nq.length_mm)) {
          arr = arr.filter(({ rec }) => exactSlotMatch(rec.__parsed, nq));
        }
        setRemoteResults(arr);
      } catch (e) {
        console.warn("Meili failed; falling back to local:", e?.message || e);
        setRemoteResults(null);
      }
    })();
    return () => { cancelled = true; };
  }, [query, filters.group, filters.category, filters.thread, filters.head, filters.length_mm, exactOnly, rawData.length]);

  const display = remoteResults !== null ? remoteResults : localResults;

  useEffect(() => {
    if (!filters.group) return;
    if (filters.category && !categoriesForGroup.includes(filters.category)) {
      setFilters(f => ({ ...f, category: "" }));
    }
  }, [filters.group, categoriesForGroup]);

  return (
    <div className="min-h-screen w-full bg-neutral-950 text-neutral-100 p-6 sm:p-10">
      <div className="max-w-6xl mx-auto">
        <header className="mb-6">
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">Parts Search</h1>
          <p className="mt-2 text-sm opacity-80">
            Upload your JSON, then type e.g. <em>"M5 x 16 hex screw"</em>. Toggle <strong>Exact only</strong> to require exact slot matches.
          </p>
        </header>

        {/* Uploader */}
        <div className="border-2 border-dashed rounded-2xl p-6 sm:p-8 mb-6 bg-neutral-900/40 border-neutral-700">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div>
              <div className="font-semibold">Upload JSON</div>
              <div className="text-xs opacity-70">Nested format supported: {"{ brand: { group: { category: [parts] } } }"}</div>
            </div>

            <div className="flex items-center gap-2">
              <input id="fileInput" type="file" accept="application/json" className="hidden" onChange={onFileInputChange} />
              <label htmlFor="fileInput" className="cursor-pointer inline-flex items-center gap-2 rounded-2xl border px-3 py-2 text-sm hover:bg-neutral-900">
                Choose file
              </label>
            </div>
          </div>

          {/* Progress + Ready */}
          <div className="mt-4 space-y-2 text-sm">
            {isLoading && (
              <div className="w-full">
                <div className="flex justify-between mb-1"><span>Loading…</span><span>{progress}%</span></div>
                <div className="h-2 bg-neutral-800 rounded-full overflow-hidden">
                  <div className="h-full bg-blue-500 transition-all" style={{ width: `${progress}%` }} />
                </div>
              </div>
            )}
            {!isLoading && readyCount > 0 && (
              <div id="statusReady" data-testid="status-ready" className="text-green-400 font-medium">Ready ✓ Loaded {readyCount}</div>
            )}
            {errorMsg && <div className="text-red-400">{errorMsg}</div>}
          </div>
        </div>

        {/* Controls */}
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3 mb-4">
          <div className="col-span-1">
            <input
              id="searchInput"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Try: M5 x 16 hex screw"
              className="w-full rounded-2xl bg-neutral-900 border border-neutral-700 px-4 py-3 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            {query && (
              <div className="mt-2 text-xs opacity-70">
                Slots → <Badge label="thread" value={nq.thread} />
                <Badge label="length" value={nq.length_mm ? `${nq.length_mm}mm` : ""} />
                <Badge label="head" value={nq.head} />
                <span className="ml-2 opacity-60">tokens: {(nq.tokens || []).join(", ")}</span>
              </div>
            )}
          </div>

          <div className="flex items-center gap-3">
            <label className="inline-flex items-center gap-2 text-sm">
              <input
                id="exactOnly"
                type="checkbox"
                checked={exactOnly}
                onChange={(e) => setExactOnly(e.target.checked)}
              />
              Exact only
            </label>

            <select
              id="threadSelect"
              className="rounded-xl bg-neutral-900 border border-neutral-700 px-3 py-2 text-sm"
              value={filters.thread}
              onChange={(e) => setFilters(f => ({ ...f, thread: e.target.value }))}
            >
              <option value="">Any thread</option>
              {["M3","M4","M5","M6","M8","M10"].map(t => <option key={t} value={t}>{t}</option>)}
            </select>

            <select
              id="headSelect"
              className="rounded-xl bg-neutral-900 border border-neutral-700 px-3 py-2 text-sm"
              value={filters.head}
              onChange={(e) => setFilters(f => ({ ...f, head: e.target.value }))}
            >
              <option value="">Any head</option>
              {["hex","pozi","pan","slot","countersunk","button","cap","allen","torx"].map(h => <option key={h} value={h}>{h}</option>)}
            </select>

            <input
              id="lengthInput"
              type="number"
              min="0"
              placeholder="Length (mm)"
              value={filters.length_mm}
              onChange={(e) => setFilters(f => ({ ...f, length_mm: e.target.value }))}
              className="w-32 rounded-xl bg-neutral-900 border border-neutral-700 px-3 py-2 text-sm"
            />
          </div>

          <div className="flex items-center gap-3">
            <select
              id="groupSelect"
              className="flex-1 rounded-xl bg-neutral-900 border border-neutral-700 px-3 py-2 text-sm"
              value={filters.group}
              onChange={(e) => setFilters(f => ({ ...f, group: e.target.value }))}
            >
              <option value="">All groups</option>
              {groups.map(g => <option key={g} value={g}>{g}</option>)}
            </select>

            <select
              id="categorySelect"
              className="flex-1 rounded-xl bg-neutral-900 border border-neutral-700 px-3 py-2 text-sm"
              value={filters.category}
              onChange={(e) => setFilters(f => ({ ...f, category: e.target.value }))}
              disabled={!filters.group && categoriesForGroup.length === 0}
            >
              <option value="">{filters.group ? "All categories in group" : "All categories"}</option>
              {categoriesForGroup.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
        </div>

        {/* Results header */}
        <div className="mb-3 text-sm opacity-80">
          Showing <span className="font-semibold">{(Array.isArray(display) ? display.length : 0)}</span> results
          {readyCount ? <> (of {readyCount})</> : null}
          {exactOnly ? <span className="ml-2 px-2 py-0.5 rounded-full border text-xs">exact</span> : null}
          {USE_MEILI && remoteResults !== null ? <span className="ml-2 px-2 py-0.5 rounded-full border text-xs">meili</span> : null}
        </div>

        {/* Results grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {(Array.isArray(display) ? display : []).map(({ rec, score }, idx) => (
            <div data-testid="result-card" key={idx} className="rounded-2xl border bg-neutral-900/50 p-4 hover:border-neutral-500 transition">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs opacity-70">{rec.group} / {rec.category}</div>
                  <div className="font-semibold text-base break-words">{rec.__parsed?.name || rec.__parsed?.item_text}</div>
                  <div className="text-xs opacity-70 break-words mt-1">{rec.__parsed?.item_text}</div>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-xs opacity-70">score</div>
                  <div className="text-lg font-bold tabular-nums">{score}</div>
                </div>
              </div>
              <div className="mt-2">
                <Badge label="thread" value={rec.__parsed?.thread} />
                <Badge label="length" value={rec.__parsed?.length_mm ? `${rec.__parsed.length_mm}mm` : ""} />
                <Badge label="head" value={rec.__parsed?.head} />
                <Badge label="model" value={rec.__parsed?.model} />
              </div>
              <details className="mt-2">
                <summary className="text-xs opacity-80 cursor-pointer">Raw</summary>
                <PrettyJSON value={rec} />
              </details>
            </div>
          ))}
        </div>

        {Array.isArray(display) && display.length === 0 && (query || filters.group || filters.category || filters.thread || filters.head || filters.length_mm) && (
          <div className="mt-10 text-sm opacity-70">No matches. Try relaxing filters or unchecking <em>Exact only</em>.</div>
        )}

        <footer className="mt-10 text-xs opacity-60">Accuracy-first deterministic search · Meili optional</footer>
      </div>
    </div>
  );
}