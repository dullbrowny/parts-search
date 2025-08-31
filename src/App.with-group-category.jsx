import React, { useEffect, useMemo, useRef, useState } from "react";

/**
 * Parts Search – Phase 3: Meilisearch preferred, local fallback
 * -------------------------------------------------------------
 * - Meili preferred with server-side filters; deterministic local fallback
 * - "Exact only" mode post-filters the visible list (works for Meili & local)
 * - Group & Category dropdowns + Thread / Head / Length
 * - Evaluation panel (Top‑1 / Top‑3 / MRR) based on inline feedback
 */

const MEILI_URL   = import.meta.env.VITE_MEILI_URL || 'http://127.0.0.1:7700';
const MEILI_KEY   = import.meta.env.VITE_MEILI_KEY || 'dev_master_key_please_change';
const MEILI_INDEX = import.meta.env.VITE_MEILI_INDEX || 'parts';
const USE_MEILI   = !!MEILI_URL && !!MEILI_KEY;

async function meiliSearch({ q, filters, limit = 20 }) {
  const filter = [];
  if (filters.thread)    filter.push(`thread = "${filters.thread}"`);
  if (filters.head)      filter.push(`head = "${filters.head}"`);
  if (filters.length_mm) filter.push(`length_mm = ${Number(filters.length_mm)}`);
  if (filters.group)     filter.push(`group = "${String(filters.group).replace(/"/g, '\\"')}"`);
  if (filters.category)  filter.push(`category = "${String(filters.category).replace(/"/g, '\\"')}"`);
  const body = { q, limit, filter: filter.length ? filter : undefined };
  const res = await fetch(`${MEILI_URL}/indexes/${MEILI_INDEX}/search`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${MEILI_KEY}` },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Meili search failed: ${res.status}`);
  return res.json();
}

/** -------------------- Utilities -------------------- */
const debounce = (fn, ms = 150) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function toWords(s) {
  return (s || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

/** Synonyms / canonical maps */
const HEAD_SYNONYMS = new Map([
  ["hex", ["hex", "hexagon", "hexagonal", "allen", "socket cap", "cap screw"]],
  ["pozi", ["pozi", "pozidriv", "pzd"]],
  ["slot", ["slot", "slotted", "flat"]],
  ["pan", ["pan", "panhead", "button"]],
  ["countersunk", ["countersunk", "csk", "cs"]],
  ["torx", ["torx", "tx"]],
]);

function canonHead(str) {
  if (!str) return undefined;
  const t = String(str).toLowerCase();
  for (const [canon, list] of HEAD_SYNONYMS.entries()) {
    if (list.some(w => t.includes(w))) return canon;
  }
  return undefined;
}

/** Robust query normalizer */
function normalizeQuery(q) {
  let t = (q || "").toLowerCase();
  t = t.replace(/–|—/g, "-");            // normalize dashes
  t = t.replace(/×/g, "x");               // normalize multiply sign
  t = t.replace(/-/g, " ");               // hyphen to space

  // Extract thread (M5, m6, M10)
  const threadMatch = t.match(/\bm\s*(\d{1,2})\b/i);
  const thread = threadMatch ? `M${threadMatch[1]}` : undefined;

  // Extract length(s) in mm
  let length_mm;
  let length_range;
  const range = t.match(/\b(\d{1,3})\s*(?:-|to|–|—)\s*(\d{1,3})\s*mm\b/);
  if (range) {
    length_range = [Number(range[1]), Number(range[2])].sort((a,b)=>a-b);
  } else {
    const single = t.match(/\b(\d{1,3})\s*mm\b/);
    if (single) length_mm = Number(single[1]);
  }

  const head = canonHead(t);
  const tokens = toWords(t).filter(w => !/^m\d{1,2}$/.test(w) && w !== "mm");
  return { raw: q, tokens, thread, length_mm, length_range, head };
}

/** Parse fields from record free text */
function parseFieldsFromText(s) {
  const t = (s || "").toLowerCase();
  const threadNum = (t.match(/\bm\s*(\d{1,2})\b/) || [])[1];
  const thread = threadNum ? `M${threadNum}` : undefined;
  const lenStr = (t.match(/\b(\d{1,3})\s*mm\b/) || [])[1];
  const length_mm = lenStr ? Number(lenStr) : undefined;
  const head = canonHead(t) || (t.includes("hexagon") ? "hex" : undefined);
  return { thread, length_mm, head };
}

function enrichRecord(rec) {
  const item_text = rec.item_text || rec.item || rec.description || rec.name || "";
  const name = rec.name || item_text || "";
  const category = rec.category || rec.Category || rec.group || rec.__category || "";
  const model = rec.model || rec.Model || rec.code || rec.id || "";
  const parsed = parseFieldsFromText([name, item_text, category, model].join(" "));
  return {
    ...rec,
    __parsed: {
      item_text,
      name,
      category,
      model,
      ...parsed,
      words: toWords([name, item_text, category, model].join(" ")),
    },
  };
}

/** Explain why a result matched */
function explainMatch(p, nq, filters, exactOnly) {
  const reasons = [];
  if (nq.thread && p.thread === nq.thread) reasons.push(`thread=${p.thread}`);
  if (nq.length_mm && p.length_mm === nq.length_mm) reasons.push(`length=${p.length_mm}mm`);
  if (nq.length_range && p.length_mm && p.length_mm >= nq.length_range[0] && p.length_mm <= nq.length_range[1]) reasons.push(`length∈[${nq.length_range[0]},${nq.length_range[1]}]`);
  if (nq.head && p.head === nq.head) reasons.push(`head=${p.head}`);
  if (filters.thread) reasons.push(`filter:thread=${filters.thread}`);
  if (filters.head) reasons.push(`filter:head=${filters.head}`);
  if (filters.length_mm) reasons.push(`filter:length=${filters.length_mm}mm`);
  if (filters.group) reasons.push(`filter:group`);
  if (filters.category) reasons.push(`filter:category`);
  if (!exactOnly) {
    const toks = (nq.tokens||[]).filter(tok => (p.words||[]).includes(tok));
    if (toks.length) reasons.push(`tokens:${toks.slice(0,4).join("|")}`);
  }
  return reasons;
}

function scoreRecord(rec, nq, filters, exactOnly) {
  const p = rec.__parsed || {};
  if (filters.thread && p.thread !== filters.thread) return -Infinity;
  if (filters.head && p.head !== filters.head) return -Infinity;
  if (filters.length_mm && p.length_mm !== Number(filters.length_mm)) return -Infinity;
  if (filters.group && rec.group !== filters.group) return -Infinity;
  if (filters.category && (p.category || rec.category) !== filters.category) return -Infinity;

  let s = 0;
  if (nq.thread && p.thread === nq.thread) s += 12;
  if (nq.length_mm && p.length_mm === nq.length_mm) s += 10;
  if (nq.length_range && p.length_mm && p.length_mm >= nq.length_range[0] && p.length_mm <= nq.length_range[1]) s += 6;
  if (nq.head && p.head === nq.head) s += 8;

  if (!exactOnly) {
    const set = new Set(p.words || []);
    for (const tok of (nq.tokens || [])) if (set.has(tok)) s += 1;
    const txt = (p.item_text || "").toLowerCase();
    const q = (nq.raw || "").toLowerCase();
    if (/\bscrew|bolt|fastener\b/.test(txt) && /\bscrew|bolt\b/.test(q)) s += 2;
  }
  return s;
}

function highlight(text, tokens) {
  if (!text) return null;
  if (!tokens || tokens.length === 0) return text;
  const safe = tokens.filter(Boolean).map(esc);
  if (safe.length === 0) return text;
  const re = new RegExp(`(${safe.join("|")})`, "gi");
  const parts = String(text).split(re);
  return parts.map((p, i) => re.test(p) ? <mark key={i} className="bg-yellow-300/40 px-0.5 rounded">{p}</mark> : <span key={i}>{p}</span>);
}

function formatBadge(label, value) {
  if (!value && value !== 0) return null;
  return (
    <span className="inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium mr-1">
      <span className="opacity-70 mr-1">{label}:</span>
      <span className="font-semibold">{String(value)}</span>
    </span>
  );
}

/** Reader + worker + Worcester flattening */
async function readFileWithProgress(file, onProgress) {
  if (file.stream) {
    const reader = file.stream().getReader();
    const decoder = new TextDecoder();
    let received = 0; let chunks = [];
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      chunks.push(decoder.decode(value, { stream: true }));
      if (onProgress) onProgress(Math.round((received / file.size) * 100));
    }
    chunks.push(decoder.decode());
    return chunks.join("");
  }
  return await new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(Math.round((e.loaded / e.total) * 100)); };
    fr.onload = () => resolve(String(fr.result || ""));
    fr.onerror = (e) => reject(e);
    fr.readAsText(file);
  });
}

function makeJSONWorker() {
  const code = `self.onmessage = (e) => {
  try { JSON.parse(e.data); self.postMessage({ ok: true }); }
  catch (err) { self.postMessage({ ok: false, error: err.message || String(err) }); }
};`;
  const blob = new Blob([code], { type: "text/javascript" });
  return new Worker(URL.createObjectURL(blob));
}

function flattenWorcester(json) {
  const out = [];
  const root = json.WORCESTER || json.worcester;
  if (!root || typeof root !== 'object') return out;
  for (const groupName of Object.keys(root)) {
    const groupObj = root[groupName];
    if (!groupObj || typeof groupObj !== 'object') continue;
    for (const category of Object.keys(groupObj)) {
      const arr = groupObj[category];
      if (Array.isArray(arr)) {
        for (const item of arr) {
          const name = item.name || "";
          const modelMatch = name.match(/-\s*([A-Z0-9-]+)/i);
          const model = modelMatch ? modelMatch[1] : undefined;
          out.push({
            model,
            category,
            group: groupName,
            name: name,
            item_text: item.item || item.description || "",
            price: item.price,
          });
        }
      }
    }
  }
  return out;
}

/** -------------------- Eval helpers -------------------- */
const EVAL_KEY = "parts_eval_logs_v1";
function loadEval() { try { return JSON.parse(localStorage.getItem(EVAL_KEY) || "[]"); } catch { return []; } }
function saveEval(arr) { localStorage.setItem(EVAL_KEY, JSON.stringify(arr)); }
function mrrAtK(ranks, k=5) { const rr = ranks.map(r => (r && r<=k) ? 1/r : 0); return rr.length? rr.reduce((a,b)=>a+b,0)/rr.length : 0; }
function computeMetrics(logs, horizonMs=30000) {
  const queries = logs.filter(l => l.type==='query');
  const feedback = logs.filter(l => l.type==='feedback');
  let counted = 0; const ranks=[];
  for (const q of queries) {
    const fb = feedback.find(f => f.ts >= q.ts && f.ts <= q.ts + horizonMs);
    if (!fb) continue;
    counted++;
    const list = q.topK || [];
    const r = list.findIndex(m => m === fb.model) + 1; // 1-based rank or 0
    ranks.push(r || null);
  }
  const valid = ranks.filter(r => r && r>0);
  const top1 = valid.filter(r=>r===1).length / (counted || 1);
  const top3 = valid.filter(r=>r<=3).length / (counted || 1);
  const mrr = valid.length ? valid.reduce((a,b)=>a + 1/b, 0) / valid.length : 0;
  return { counted, top1, top3, mrr };
}

export default function App() {
  const [rawData, setRawData] = useState([]);
  const [queryRaw, setQueryRaw] = useState("");
  const [query, setQuery] = useState(""); // debounced
  const [filters, setFilters] = useState({ thread: "", head: "", length_mm: "", group: "", category: "" });
  const [exactOnly, setExactOnly] = useState(false);

  const [isReading, setIsReading] = useState(false);
  const [readPct, setReadPct] = useState(0);
  const [parseStatus, setParseStatus] = useState("");
  const [fileInfo, setFileInfo] = useState(null);
  const inputRef = useRef(null);
  const listRef = useRef(null);
  const [activeIndex, setActiveIndex] = useState(-1);

  const [evalLogs, setEvalLogs] = useState(loadEval());
  const [evalOpen, setEvalOpen] = useState(false);
  const metrics = useMemo(() => computeMetrics(evalLogs), [evalLogs]);

  // Debounce query
  useEffect(() => { const d = debounce((v) => setQuery(v), 150); d(queryRaw); }, [queryRaw]);

  const data = useMemo(() => rawData.map(enrichRecord), [rawData]);
  const nq = useMemo(() => normalizeQuery(query), [query]);

  // Unique filter values
  const facets = useMemo(() => {
    const setThread = new Set(); const setHead = new Set(); const setLen = new Set(); const setGroup = new Set(); const setCat = new Set();
    for (const r of data) {
      const p = r.__parsed || {};
      if (p.thread) setThread.add(p.thread);
      if (p.head) setHead.add(p.head);
      if (Number.isFinite(p.length_mm)) setLen.add(p.length_mm);
      if (r.group) setGroup.add(r.group);
      const cat = p.category || r.category; if (cat) setCat.add(cat);
    }
    const sortNum = (a,b)=>a-b;
    return {
      thread: Array.from(setThread).sort(),
      head: Array.from(setHead).sort(),
      length_mm: Array.from(setLen).sort(sortNum),
      group: Array.from(setGroup).sort(),
      category: Array.from(setCat).sort(),
    };
  }, [data]);

  // Local scoring (fallback)
  const scored = useMemo(() => data.map((rec) => ({ rec, score: scoreRecord(rec, nq, filters, exactOnly), reasons: explainMatch(rec.__parsed||{}, nq, filters, exactOnly) })), [data, nq, filters, exactOnly]);
  const localResults = useMemo(() => {
    if (!query && !filters.thread && !filters.head && !filters.length_mm && !filters.group && !filters.category) return [];
    const arr = scored.filter(x => x.score > -Infinity);
    arr.sort((a,b)=> b.score - a.score);
    return arr.slice(0, 20);
  }, [scored, query, filters, exactOnly]);

  // Meili preferred results
  const [remoteResults, setRemoteResults] = useState(null);
  useEffect(() => {
    (async () => {
      if (!USE_MEILI) { setRemoteResults(null); return; }
      if (!query && !filters.thread && !filters.head && !filters.length_mm && !filters.group && !filters.category) { setRemoteResults([]); return; }
      const nq2 = normalizeQuery(query);
      const qtext = [nq2.thread, nq2.length_mm ? `${nq2.length_mm}mm` : '', nq2.head, (nq2.tokens||[]).join(' ')].filter(Boolean).join(' ');
      try {
        const r = await meiliSearch({ q: qtext, filters });
        setRemoteResults(r.hits || []);
      } catch (e) {
        console.error(e);
        setRemoteResults(null); // fallback to local
      }
    })();
  }, [query, filters.thread, filters.head, filters.length_mm, filters.group, filters.category]);

  // Unified display list, with Exact-only post-filtering (works for Meili & Local)
  const display = useMemo(() => {
    const base = (remoteResults !== null)
      ? (remoteResults || []).slice(0,20).map(h => ({ rec: { __parsed: h, group: h.group }, score: 999, reasons: ['meili'] }))
      : localResults;
    if (!exactOnly) return base;
    const must = normalizeQuery(query);
    return base.filter(({rec}) => {
      const p = rec.__parsed || {};
      if (must.thread && p.thread !== must.thread) return false;
      if (must.length_mm && p.length_mm !== must.length_mm) return false;
      if (must.head && p.head !== must.head) return false;
      return true;
    });
  }, [remoteResults, localResults, exactOnly, query]);

  useEffect(() => { setActiveIndex(-1); }, [display.length, query, filters, exactOnly, remoteResults]);

  async function handleFile(file) {
    if (!file) return;
    setFileInfo({ name: file.name, size: file.size });
    setIsReading(true); setReadPct(0); setParseStatus("Reading file…");

    try {
      const text = await readFileWithProgress(file, (p) => setReadPct(p));
      setParseStatus("Parsing JSON…");
      await new Promise((resolve, reject) => {
        const worker = makeJSONWorker();
        worker.onmessage = (ev) => {
          const msg = ev.data;
          if (msg.ok) {
            try {
              const parsed = JSON.parse(text);
              let arr = Array.isArray(parsed) ? parsed : parsed.items || parsed.data || [];
              if (!Array.isArray(arr) || arr.length === 0) arr = flattenWorcester(parsed);
              setRawData(arr);
              setParseStatus(`Ready ✓ Loaded ${arr.length} records`);
              resolve();
            } catch (e) { reject(e); }
          } else { reject(new Error(msg.error)); }
          worker.terminate();
        };
        worker.postMessage(text);
      });
    } catch (err) {
      setParseStatus("Failed: " + (err?.message || String(err)));
    } finally { setIsReading(false); }
  }

  function onKeyDown(e) {
    if (!display.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActiveIndex(i => Math.min(i+1, display.length-1)); listRef.current?.children?.[Math.min(activeIndex+1, display.length-1)]?.scrollIntoView({block:'nearest'}); }
    if (e.key === 'ArrowUp') { e.preventDefault(); setActiveIndex(i => Math.max(i-1, 0)); listRef.current?.children?.[Math.max(activeIndex-1,0)]?.scrollIntoView({block:'nearest'}); }
    if (e.key === 'Enter' && activeIndex >= 0) {
      const r = display[activeIndex];
      if (r) navigator.clipboard?.writeText(r.rec.__parsed.model || r.rec.__parsed.name || "");
    }
  }

  // Evaluation logging uses whatever the user actually sees (display)
  function logQuery(q, topK) {
    const entry = { ts: Date.now(), q, topK: topK.map(r=>r.rec.__parsed.model||r.rec.__parsed.name).slice(0,5) };
    const next = [...evalLogs, { type:'query', ...entry }]; setEvalLogs(next); saveEval(next);
  }
  function logClick(model) { const next = [...evalLogs, { type:'click', ts: Date.now(), model }]; setEvalLogs(next); saveEval(next); }
  function logFeedback(model, relevant) { const next = [...evalLogs, { type:'feedback', ts: Date.now(), model, relevant }]; setEvalLogs(next); saveEval(next); }

  useEffect(() => {
    if (query || filters.thread || filters.head || filters.length_mm || filters.group || filters.category) {
      logQuery({query, filters, exactOnly, source: (remoteResults!==null?'meili':'local')}, display);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, filters.thread, filters.head, filters.length_mm, filters.group, filters.category, exactOnly, remoteResults]);

  const exampleQueries = useMemo(() => {
    const ex = [];
    for (const r of data.slice(0, 600)) {
      const p = r.__parsed || {};
      if (p.length_mm && p.head) ex.push(`${p.length_mm}mm ${p.head} screw`);
      if (p.thread && p.length_mm) ex.push(`${p.thread} x ${p.length_mm}mm screw`);
      if (ex.length >= 8) break;
    }
    return Array.from(new Set(ex));
  }, [data]);

  const usingMeili = remoteResults !== null;

  return (
    <div className="min-h-screen w-full bg-neutral-950 text-neutral-100 p-6 sm:p-10" onKeyDown={onKeyDown}>
      <div className="max-w-6xl mx-auto">
        <header className="mb-6 flex items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">Parts Search (Phase 3)</h1>
            <p className="mt-2 text-sm opacity-80">Meilisearch preferred · Local deterministic fallback · Explainable ranking.</p>
          </div>
          <button className="rounded-xl border px-3 py-2 text-xs hover:bg-neutral-900" onClick={()=>setEvalOpen(v=>!v)}>
            {evalOpen? 'Hide Eval' : 'Show Eval'}
          </button>
        </header>

        {/* Uploader */}
        <div className="rounded-2xl border border-neutral-700 bg-neutral-900/50 p-5 mb-5">
          <div className="flex items-center gap-3 flex-wrap">
            <button className="rounded-xl border px-4 py-2 text-sm hover:bg-neutral-800" onClick={() => document.getElementById('fileInput').click()}>Choose JSON</button>
            <input id="fileInput" type="file" accept="application/json" className="hidden" onChange={(e) => handleFile(e.target.files?.[0])} />
            {fileInfo && <div className="text-xs opacity-80"><span className="font-semibold">{fileInfo.name}</span><span className="ml-2">({(fileInfo.size/1_000_000).toFixed(1)} MB)</span></div>}
            <div className="ml-auto flex items-center gap-2 text-xs">
              <label className="flex items-center gap-2 cursor-pointer select-none">
                <input type="checkbox" className="accent-blue-500" checked={exactOnly} onChange={(e)=>setExactOnly(e.target.checked)} />
                Exact only
              </label>
              <span className="opacity-70">Source: {usingMeili? 'Meili' : 'Local'}</span>
            </div>
          </div>
          <div className="mt-3 text-xs">
            {isReading ? (
              <>
                <div className="mb-1 opacity-80">Reading…</div>
                <div className="w-full h-2 bg-neutral-800 rounded-full overflow-hidden"><div className="h-2 bg-blue-500" style={{ width: `${readPct}%` }} /></div>
                <div className="mt-1 tabular-nums opacity-70">{readPct}%</div>
              </>
            ) : (
              <div className="opacity-70">{parseStatus || "Idle"}</div>
            )}
          </div>
        </div>

        {/* Controls */}
        <div className="grid grid-cols-1 md:grid-cols-7 gap-3 mb-4">
          <input
            value={queryRaw}
            onChange={(e) => setQueryRaw(e.target.value)}
            placeholder="Try: 16mm hexagon screw, M5 x 16mm, 10-16mm hex"
            className="md:col-span-2 rounded-2xl bg-neutral-900 border border-neutral-700 px-4 py-3 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <select value={filters.thread} onChange={e=>setFilters(f=>({...f,thread:e.target.value}))} className="rounded-2xl bg-neutral-900 border border-neutral-700 px-3 py-3">
            <option value="">Thread</option>
            {[...new Set([...(facets.thread||[]), nq.thread].filter(Boolean))].sort().map(v=> <option key={v} value={v}>{v}</option>)}
          </select>
          <select value={filters.head} onChange={e=>setFilters(f=>({...f,head:e.target.value}))} className="rounded-2xl bg-neutral-900 border border-neutral-700 px-3 py-3">
            <option value="">Head</option>
            {[...new Set([...(facets.head||[]), nq.head].filter(Boolean))].sort().map(v=> <option key={v} value={v}>{v}</option>)}
          </select>
          <select value={filters.length_mm} onChange={e=>setFilters(f=>({...f,length_mm:e.target.value}))} className="rounded-2xl bg-neutral-900 border border-neutral-700 px-3 py-3">
            <option value="">Length (mm)</option>
            {[...new Set([...(facets.length_mm||[]), nq.length_mm].filter(Boolean))].sort((a,b)=>a-b).map(v=> <option key={v} value={v}>{v}</option>)}
          </select>
          <select value={filters.group} onChange={e=>setFilters(f=>({...f,group:e.target.value}))} className="rounded-2xl bg-neutral-900 border border-neutral-700 px-3 py-3">
            <option value="">Group</option>
            {(facets.group||[]).map(v=> <option key={v} value={v}>{v}</option>)}
          </select>
          <select value={filters.category} onChange={e=>setFilters(f=>({...f,category:e.target.value}))} className="rounded-2xl bg-neutral-900 border border-neutral-700 px-3 py-3">
            <option value="">Category</option>
            {(facets.category||[]).map(v=> <option key={v} value={v}>{v}</option>)}
          </select>
          <button onClick={()=>setFilters({thread:"",head:"",length_mm:"",group:"",category:""})} className="rounded-2xl border px-4 py-3 text-sm hover:bg-neutral-900">Reset</button>
        </div>

        {/* Examples */}
        {!query && !filters.thread && !filters.head && !filters.length_mm && !filters.group && !filters.category && (
          <div className="mb-4 text-xs opacity-80 flex flex-wrap gap-2">
            <div className="opacity-60">Examples:</div>
            {exampleQueries.map((ex,i)=> (
              <button key={i} className="rounded-full border px-3 py-1 hover:bg-neutral-900" onClick={()=>setQueryRaw(ex)}>{ex}</button>
            ))}
          </div>
        )}

        {/* Results */}
        {query || filters.thread || filters.head || filters.length_mm || filters.group || filters.category ? (
          <div className="mb-3 text-sm opacity-80">Top {display.length} results {usingMeili? '(Meili)' : `(of ${rawData.length})`}</div>
        ) : null}

        {!!display.length && (
          <div ref={listRef} className="grid grid-cols-1 md:grid-cols-2 gap-4 max-h-[60vh] overflow-auto rounded-xl">
            {display.map(({ rec, score, reasons }, i) => (
              <div key={i} className={`rounded-2xl border bg-neutral-900/50 p-4 transition ${i===activeIndex? 'border-blue-400':'hover:border-neutral-500'}`}
                   onMouseEnter={()=>setActiveIndex(i)}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm opacity-70">{rec.__parsed.category} {rec.group ? <span className="opacity-60">· {rec.group}</span> : null}</div>
                    <div className="font-semibold text-base break-words">{highlight(rec.__parsed.name || rec.__parsed.item_text, nq.tokens)}</div>
                    <div className="text-xs opacity-70 break-words mt-1">{highlight(rec.__parsed.item_text, nq.tokens)}</div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-xs opacity-70">score</div>
                    <div className="text-lg font-bold tabular-nums">{score}</div>
                  </div>
                </div>
                <div className="mt-2 flex flex-wrap">
                  {formatBadge("thread", rec.__parsed.thread)}
                  {formatBadge("length", rec.__parsed.length_mm ? `${rec.__parsed.length_mm}mm` : undefined)}
                  {formatBadge("head", rec.__parsed.head)}
                  {formatBadge("model", rec.__parsed.model)}
                </div>
                {/* Explain badges */}
                <div className="mt-2 text-xs flex flex-wrap gap-1">
                  {reasons && reasons.map((r,idx)=> <span key={idx} className="border px-1.5 py-0.5 rounded-full">{r}</span>)}
                </div>
                <div className="mt-3 flex items-center gap-2 text-xs">
                  <button className="rounded-lg border px-2 py-1 hover:bg-neutral-900" onClick={()=>{ const m=rec.__parsed.model||rec.__parsed.name||""; navigator.clipboard?.writeText(m); logClick(m); }}>Copy model</button>
                  <button className="rounded-lg border px-2 py-1 hover:bg-neutral-900" onClick={()=>logFeedback(rec.__parsed.model||rec.__parsed.name, true)}>✓ Relevant</button>
                  <button className="rounded-lg border px-2 py-1 hover:bg-neutral-900" onClick={()=>logFeedback(rec.__parsed.model||rec.__parsed.name, false)}>✕ Not relevant</button>
                </div>
              </div>
            ))}
          </div>
        )}

        {(!display.length && (query || filters.thread || filters.head || filters.length_mm || filters.group || filters.category)) && (
          <div className="mt-6 rounded-xl border border-neutral-700 bg-neutral-900/60 p-4 text-sm">
            <div className="font-semibold mb-1">No matches with current settings.</div>
            <div className="opacity-80">Try unchecking <b>Exact only</b>, or loosen filters (Thread/Head/Length/Group/Category).</div>
          </div>
        )}

        {/* Eval drawer */}
        {evalOpen && (
          <div className="mt-6 rounded-2xl border border-neutral-700 bg-neutral-900/40 p-4">
            <div className="text-sm font-semibold mb-2">Evaluation</div>
            <div className="text-xs opacity-80 mb-2">Based on ✓/✕ feedback within 30s of each query.</div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
              <div className="rounded-xl border p-3"><div className="opacity-70 text-xs">Queries counted</div><div className="text-lg font-bold tabular-nums">{metrics.counted}</div></div>
              <div className="rounded-xl border p-3"><div className="opacity-70 text-xs">Top‑1</div><div className="text-lg font-bold tabular-nums">{(metrics.top1*100).toFixed(0)}%</div></div>
              <div className="rounded-xl border p-3"><div className="opacity-70 text-xs">Top‑3</div><div className="text-lg font-bold tabular-nums">{(metrics.top3*100).toFixed(0)}%</div></div>
              <div className="rounded-xl border p-3"><div className="opacity-70 text-xs">MRR@5</div><div className="text-lg font-bold tabular-nums">{metrics.mrr.toFixed(3)}</div></div>
            </div>
            <div className="mt-3 flex items-center gap-2">
              <button className="rounded-xl border px-3 py-2 text-xs hover:bg-neutral-900" onClick={()=>{ setEvalLogs([]); saveEval([]); }}>Clear logs</button>
              <button className="rounded-xl border px-3 py-2 text-xs hover:bg-neutral-900" onClick={()=>{ const data = JSON.stringify(evalLogs,null,2); const blob = new Blob([data], {type:'application/json'}); const url=URL.createObjectURL(blob); const a=document.createElement('a'); a.href=url; a.download='eval_logs.json'; a.click(); URL.revokeObjectURL(url); }}>Export logs</button>
            </div>
          </div>
        )}

        {!query && display.length===0 && (
          <div className="mt-10 text-sm opacity-70">Tip: exact filters first ensures accuracy. LLMs can be added later only for normalization/rerank.</div>
        )}
      </div>
    </div>
  );
}
