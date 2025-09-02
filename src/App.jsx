import React, { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";

/**
 * Parts Search – Deterministic UI + Meili + Exact-LLM + Chat (focus + length dropdown)
 * Keeps all existing behavior. Changes:
 *  - ChatWidget: autofocus + form submit + z-index/pointer-events/stopPropagation
 *  - Length control: dropdown with values derived from data, wired into filters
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

  // support "16mm" and "x 16"
  const lengthStr =
    (t.match(/\b(\d+)\s*mm\b/) || [])[1] ||
    (t.match(/\bx\s*([0-9]{1,3})\b/) || [])[1];
  const length_mm = lengthStr ? Number(lengthStr) : undefined;

  const headRaw =
    (t.match(/\b(hexagon|hex|pozi|pan|slot|slotted|countersunk|button|cap|allen|torx)\b/) || [])[1];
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
    __parsed: { name, item_text, words, ...slots },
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
  if (nq.thread && p.thread === nq.thread) s += 10;
  if (nq.length_mm && p.length_mm === nq.length_mm) s += 8;
  if (nq.head && p.head === nq.head) s += 6;
  if (filters?.group && rec.group === filters.group) s += 4;
  if (filters?.category && rec.category === filters.category) s += 3;
  const set = new Set(p.words || []);
  for (const tok of (nq.tokens || [])) if (set.has(tok)) s += 1;
  const txt = (p.item_text || p.name || "").toLowerCase();
  const q = (nq.raw || "").toLowerCase();
  if (/\bscrew|bolt|fastener\b/.test(txt) && /\bscrew|bolt\b/.test(q)) s += 2;
  return s;
}

function uniq(arr) {
  return Array.from(new Set(arr.filter(Boolean)));
}

// Accept { brand -> group -> category -> [parts] } OR { group -> category -> [parts] }
function flattenPartsFlexible(json) {
  const out = [];
  function walk(node, path) {
    if (Array.isArray(node)) {
      const group = path.length >= 2 ? path[path.length - 2]
        : path.length >= 1 ? path[0]
        : "Ungrouped";
      const category = path.length >= 1 ? path[path.length - 1] : "Uncategorized";
      for (const rec of node) out.push(enrichRecord(rec, String(group), String(category)));
      return;
    }
    if (node && typeof node === "object") {
      for (const [k, v] of Object.entries(node)) {
        walk(v, path.concat(String(k)));
      }
    }
  }
  walk(json, []);
  return out;
}

// ---------- Meili + AI helpers ----------
const MEILI_URL   = import.meta.env.VITE_MEILI_URL || "";
const MEILI_KEY   = import.meta.env.VITE_MEILI_KEY || "";
const MEILI_INDEX = import.meta.env.VITE_MEILI_INDEX || "parts";
const AI_URL      = import.meta.env.VITE_AI_URL || "";
const CHAT_ENABLED = (import.meta.env.VITE_CHAT_ENABLED === "true");
const USE_MEILI   = !!(MEILI_URL && MEILI_KEY);

function escapeVal(v) {
  return String(v).replace(/"/g, '\\"');
}

// Build a Meili filter clause from UI dropdowns (now includes length select)
function buildUiFilterClause(filters) {
  const clauses = [];
  if (filters.group)    clauses.push(`group = "${escapeVal(filters.group)}"`);
  if (filters.category) clauses.push(`category = "${escapeVal(filters.category)}"`);
  if (filters.thread)   clauses.push(`thread = "${filters.thread}"`);
  if (filters.head)     clauses.push(`head = "${filters.head}"`);
  if (filters.length_mm) {
    const n = Number(filters.length_mm);
    if (!Number.isNaN(n)) clauses.push(`(length = ${n} OR length = "${n}")`);
  }
  return clauses.join(" AND ");
}

async function meiliSearch({ q, filters, limit = 20 }) {
  const uiClause = buildUiFilterClause(filters);
  const body = { q, limit, filter: uiClause || undefined };
  const res = await fetch(`${MEILI_URL}/indexes/${MEILI_INDEX}/search`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": `Bearer ${MEILI_KEY}` },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Meili search failed: ${res.status}`);
  return res.json();
}

async function aiExtractFilter(q) {
  if (!AI_URL) return null;
  const res = await fetch(`${AI_URL}/api/ai/extract`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query: q }),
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

// ---------- Floating Chat Widget (single input, NL chat, 16 results, show more) ----------
function ChatWidget({ onUseQuery }) {
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [input, setInput] = React.useState("");
  const [messages, setMessages] = React.useState([
    { role: "system", text: "Ask for a part, e.g. 'M5 x 16 hex exact'." }
  ]);

  const [limit, setLimit] = React.useState(Number(import.meta.env.VITE_CHAT_LIMIT || 16));
  const [lastQuery, setLastQuery] = React.useState("");
  const [lastTotal, setLastTotal] = React.useState(null);

  const paneRef = React.useRef(null);
  const inputRef = React.useRef(null);

  const AI_URL   = import.meta.env.VITE_AI_URL || "";
  const API_CHAT = AI_URL ? `${AI_URL}/api/ai/chat` : "/api/ai/chat";
  const API_EXACT = AI_URL ? `${AI_URL}/api/ai/exact-search` : "/api/ai/exact-search";
  const online = !!AI_URL;

  React.useEffect(() => { if (open) setTimeout(() => inputRef.current?.focus(), 0); }, [open]);
  React.useEffect(() => { if (open && paneRef.current) paneRef.current.scrollTop = paneRef.current.scrollHeight; }, [open, messages]);

  async function runChat(q, lim) {
    // Try NL route first
    try {
      const r = await fetch(API_CHAT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ history: messages.filter(m => m.role !== "system"), user: q, limit: lim })
      });
      if (r.ok) {
        const j = await r.json();
        if (j.ok) return j;
      }
      throw new Error("chat not available");
    } catch {
      // Fallback: exact-search
      const r = await fetch(API_EXACT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: q, limit: lim })
      });
      const j = await r.json();
      return {
        ok: true,
        text: j.filter ? `I applied this filter:\n${j.filter}` : `I searched for: “${q}”`,
        filter: j.filter || "",
        results: j.results || [],
        estimatedTotalHits: j.estimatedTotalHits ?? (j.results ? j.results.length : 0),
      };
    }
  }

  async function runQuery(q, lim) {
    if (!q || !online) return;
    setBusy(true);
    setMessages(m => [...m, { role: "user", text: q }]);
    try {
      const j = await runChat(q, lim);

      const total = j.estimatedTotalHits ?? j.total ?? (j.results ? j.results.length : 0);
      const lines = [];
      if (j.text) lines.push(j.text);
      lines.push(
        `Top ${Math.min(lim, j.results?.length || 0)} result(s)` +
        (total && total > (j.results?.length || 0) ? ` of ${total}` : "") + ":"
      );
      (j.results || []).slice(0, lim).forEach((h, i) => {
        const name = h.name || h.item_text || h.model || h.id;
        const g = h.group ? ` — ${h.group}` : "";
        lines.push(`${i + 1}. ${name}${g}`);
      });

      setLastQuery(q);
      setLastTotal(total || null);
      setMessages(m => [...m, { role: "assistant", text: lines.join("\n"), raw: j }]);
    } catch (e) {
      setMessages(m => [...m, { role: "assistant", text: `Error: ${String(e.message || e)}` }]);
    } finally {
      setBusy(false);
      setTimeout(() => inputRef.current?.focus(), 0); // keep focus
    }
  }

  function onSubmit(e) {
    e.preventDefault();
    const q = input.trim();
    if (!q) return;
    setInput("");
    runQuery(q, limit);
  }
  function onKeyDown(e) {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); onSubmit(e); }
  }
  function showMore() {
    if (!lastQuery) return;
    const n = limit + 16;
    setLimit(n);
    runQuery(lastQuery, n);
  }

  const lastUserQuery = [...messages].reverse().find(m => m.role === "user")?.text || "";

  return (
    <>
      <button
        onClick={() => setOpen(v => !v)}
        className="fixed bottom-6 right-6 z-[1000] rounded-full px-4 py-3 shadow-lg border bg-neutral-900 hover:bg-neutral-800"
        title="Parts chat"
      >
        {open ? "Close chat" : "Chat"}
      </button>

      {open && (
        <div className="fixed bottom-20 right-6 z-[1000] w-[min(420px,calc(100vw-2rem))] max-h-[70vh] rounded-2xl border bg-neutral-950/95 backdrop-blur p-3 shadow-xl">
          <div className="flex items-center justify-between">
            <div className="font-semibold">Parts Assistant</div>
            <div className="text-xs opacity-60">{online ? "online" : "offline"}</div>
          </div>

          <div ref={paneRef} className="mt-2 space-y-2 text-sm max-h-[58vh] overflow-auto">
            {messages.map((m, i) => (
              <div key={i} className={m.role === "user" ? "text-right" : ""}>
                <pre className="whitespace-pre-wrap break-all font-mono rounded-xl border px-3 py-2 bg-neutral-900 max-h-48 overflow-auto">
                  {m.text}
                </pre>
                {m.role === "assistant" && m.raw?.results && (
                  <div className="mt-1 flex flex-wrap gap-2">
                    <button
                      className="text-xs rounded-lg border px-2 py-1 hover:bg-neutral-900"
                      onClick={() => onUseQuery?.(lastUserQuery)}
                    >
                      Use in search
                    </button>
                    <button
                      className="text-xs rounded-lg border px-2 py-1 hover:bg-neutral-900"
                      onClick={() => navigator.clipboard.writeText(m.raw?.filter || "")}
                    >
                      Copy filter
                    </button>
                    {(lastTotal && lastTotal > limit) && (
                      <button
                        className="text-xs rounded-lg border px-2 py-1 hover:bg-neutral-900"
                        onClick={showMore}
                        title={`Show more (currently ${limit}${lastTotal ? ` of ${lastTotal}` : ""})`}
                      >
                        Show more
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>

          <form onSubmit={onSubmit} className="mt-2 flex gap-2">
            <input
              id="parts-chat-input"
              ref={inputRef}
              type="text"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={onKeyDown}
              className="flex-1 rounded-xl bg-neutral-900 border border-neutral-700 px-3 py-2 text-sm
                         text-neutral-100 placeholder-neutral-500 caret-white selection:bg-blue-600 selection:text-white"
              placeholder="Type a query…"
            />
            <button
              type="submit"
              disabled={busy || !online}
              className="rounded-xl border px-3 py-2 text-sm hover:bg-neutral-900 disabled:opacity-50"
              title={online ? "Send" : "Server offline"}
            >
              Send
            </button>
          </form>
        </div>
      )}
    </>
  );
}

// ---------- Main App ----------
export default function App() {
  const [rawData, setRawData] = useState([]);
  const [query, setQuery] = useState("");
  const [exactOnly, setExactOnly] = useState(false);

  const [filters, setFilters] = useState({
    group: "", category: "", thread: "", head: "", length_mm: ""
  });
  const [isLoading, setIsLoading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [readyCount, setReadyCount] = useState(0);
  const [errorMsg, setErrorMsg] = useState("");
  const [remoteResults, setRemoteResults] = useState(null);
  const [usedExactLLM, setUsedExactLLM] = useState(false);

  const nq = useMemo(() => normalizeQuery(query), [query]);

  const groups = useMemo(() => uniq(rawData.map(d => d.group)), [rawData]);
  const categoriesForGroup = useMemo(() => {
    const cg = rawData
      .filter(d => !filters.group || d.group === filters.group)
      .map(d => d.category);
    return uniq(cg);
  }, [rawData, filters.group]);

  // NEW: unique length values from data (for dropdown)
  const lengthsSorted = useMemo(() => {
    const vals = [];
    for (const d of rawData) {
      const p = d.__parsed || d;
      let n = p?.length_mm;
      if (n == null && p?.length != null) n = p.length;
      const num = Number(n);
      if (!Number.isNaN(num)) vals.push(num);
    }
    return Array.from(new Set(vals)).sort((a, b) => a - b);
  }, [rawData]);

  async function loadJsonFile(file) {
    setErrorMsg(""); setIsLoading(true); setProgress(0); setRemoteResults(null);
    try {
      const text = await new Promise((resolve, reject) => {
        const fr = new FileReader();
        fr.onerror = () => reject(fr.error || new Error("Failed to read file"));
        fr.onprogress = (e) => {
          if (e.lengthComputable) setProgress(Math.min(99, Math.floor((e.loaded / e.total) * 100)));
        };
        fr.onload = () => resolve(String(fr.result || ""));
        fr.readAsText(file);
      });

      const json = JSON.parse(text);
      const flattened = flattenPartsFlexible(json); // robust loader
      setRawData(flattened); setReadyCount(flattened.length);
      setProgress(100); setIsLoading(false);
    } catch (err) {
      console.error(err); setErrorMsg(err?.message || "Could not parse JSON"); setIsLoading(false);
    }
  }

  function onFileInputChange(e) { const f = e.target.files?.[0]; if (f) loadJsonFile(f); }

  const localResults = useMemo(() => {
    if (rawData.length === 0) return [];
    if (!query && !filters.thread && !filters.head && !filters.length_mm && !filters.group && !filters.category) return [];
    const scored = rawData
      .filter(rec =>
        (!filters.group || rec.group === filters.group) &&
        (!filters.category || rec.category === filters.category)
      )
      .map(rec => ({ rec, score: scoreRecord(rec, nq, filters) }))
      .sort((a, b) => b.score - a.score);

    let arr = scored.slice(0, 50);
    if (exactOnly && (nq.thread || nq.head || nq.length_mm)) {
      arr = arr.filter(({ rec }) => exactSlotMatch(rec.__parsed, nq));
    }
    return arr;
  }, [rawData, nq, filters, exactOnly, query]);

  // Meili / Exact-LLM fetcher
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!USE_MEILI || rawData.length === 0) { setRemoteResults(null); return; }
      const anyFilter = filters.group || filters.category || filters.thread || filters.head || filters.length_mm;
      if (!query && !anyFilter) { setRemoteResults([]); return; }

      const qtext = [nq.thread, nq.length_mm ? `${nq.length_mm}mm` : '', nq.head, (nq.tokens || []).join(' ')]
        .filter(Boolean).join(' ');

      try {
        let r;
        if (exactOnly && AI_URL) {
          // LLM filter + UI filters (ANDed)
          setUsedExactLLM(true);
          const llm = await aiExtractFilter(query || qtext);
          const uiClause = buildUiFilterClause(filters);
          const merged = [llm, uiClause].filter(Boolean).map(s => `(${s})`).join(" AND ");

          if (!merged) {
            setUsedExactLLM(false);
            r = await meiliSearch({ q: qtext, filters });
          } else {
            const res = await fetch(`${MEILI_URL}/indexes/${MEILI_INDEX}/search`, {
              method: "POST",
              headers: { "Content-Type": "application/json", "Authorization": `Bearer ${MEILI_KEY}` },
              body: JSON.stringify({ q: "", limit: 20, filter: merged }),
            });
            if (!res.ok) throw new Error(`Meili search failed: ${res.status}`);
            r = await res.json();
          }
        } else {
          setUsedExactLLM(false);
          r = await meiliSearch({ q: qtext, filters });
        }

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
              length_mm: p.length_mm != null
                ? (typeof p.length_mm === "string" ? Number(p.length_mm) : p.length_mm)
                : (p.length != null ? (typeof p.length === "string" ? Number(p.length) : p.length) : undefined),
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

  // keep category list consistent with selected group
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
              <div className="text-xs opacity-70">
                Nested supported: {"{ brand: { group: { category: [parts] } } }"} or {"{ group: { category: [parts] } }"}
              </div>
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
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 mb-4">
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

          <div className="flex flex-wrap items-center gap-3">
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

            {/* NEW: Length dropdown (not greyed input) */}
            <select
              id="lengthSelect"
              className="w-36 shrink-0 rounded-xl bg-neutral-900 border border-neutral-700 px-3 py-2 text-sm"
              value={String(filters.length_mm || "")}
              onChange={(e) => setFilters(f => ({ ...f, length_mm: e.target.value }))}
            >
              <option value="">Length (mm)</option>
              {lengthsSorted.map(n => (
                <option key={n} value={String(n)}>{n} mm</option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-3 lg:col-span-2">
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
          {exactOnly && usedExactLLM ? <span className="ml-2 px-2 py-0.5 rounded-full border text-xs">exact-llm</span> : null}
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

      {/* Floating chat (flagged) */}
      {CHAT_ENABLED && (
        <ChatWidget
          onUseQuery={(q) => { if (q) { setQuery(q); setExactOnly(true); } }}
        />
      )}
    </div>
  );
}

