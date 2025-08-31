import React, { useEffect, useMemo, useRef, useState } from "react";

/**
 * Parts Search – Drop‑in (Phase 3)
 * - Stable progress bar: switches to "Ready ✓ Loaded N records"
 * - "Exact only" is a post‑filter (no UI resets)
 * - Facets populated: Thread / Head / Length / Group / Category
 * - Meili preferred; local deterministic fallback
 */

// -------------------- Meili helper --------------------
const MEILI_URL   = import.meta.env.VITE_MEILI_URL || 'http://127.0.0.1:7700';
const MEILI_KEY   = import.meta.env.VITE_MEILI_KEY || 'dev_master_key_please_change';
const MEILI_INDEX = import.meta.env.VITE_MEILI_INDEX || 'parts';
const USE_MEILI   = !!MEILI_URL && !!MEILI_KEY;

function escQuotes(s) { return String(s).replace(/"/g, '\\"'); }
async function meiliSearch({ q, filters, limit = 20 }) {
  const filter = [];
  if (filters.thread)    filter.push(`thread = "${escQuotes(filters.thread)}"`);
  if (filters.head)      filter.push(`head = "${escQuotes(filters.head)}"`);
  if (filters.length_mm) filter.push(`length_mm = ${Number(filters.length_mm)}`);
  if (filters.group)     filter.push(`group = "${escQuotes(filters.group)}"`);
  if (filters.category)  filter.push(`category = "${escQuotes(filters.category)}"`);
  const body = { q, limit, filter: filter.length ? filter : undefined };
  const res = await fetch(`${MEILI_URL}/indexes/${MEILI_INDEX}/search`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${MEILI_KEY}` },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Meili search failed: ${res.status}`);
  return res.json();
}

// -------------------- Utils --------------------
const debounce = (fn, ms = 150) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function toWords(s) {
  return (s || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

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

// Robust query normalizer
function normalizeQuery(q) {
  let t = (q || "").toLowerCase();
  t = t.replace(/–|—/g, "-");
  t = t.replace(/×/g, "x");
  t = t.replace(/-/g, " ");

  // thread
  const th = t.match(/\bm\s*(\d{1,2})\b/i);
  const thread = th ? `M${th[1]}` : undefined;

  // lengths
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

// Parse fields from record text
function parseFieldsFromText(s) {
  const t = (s || "").toLowerCase();
  const th = (t.match(/\bm\s*(\d{1,2})\b/) || [])[1];
  const thread = th ? `M${th}` : undefined;
  const len = (t.match(/\b(\d{1,3})\s*mm\b/) || [])[1];
  const length_mm = len ? Number(len) : undefined;
  const head = canonHead(t) || (t.includes("hexagon") ? "hex" : undefined);
  return { thread, length_mm, head };
}

function enrichRecord(rec) {
  const item_text = rec.item_text || rec.item || rec.description || rec.name || "";
  const name = rec.name || item_text || "";
  const category = rec.category || rec.Category || rec.__category || "";
  const model = rec.model || rec.Model || rec.code || rec.id || "";
  const parsed = parseFieldsFromText([name, item_text, category, model].join(" "));
  return {
    ...rec,
    __parsed: {
      item_text, name, category, model,
      ...parsed,
      words: toWords([name, item_text, category, model].join(" ")),
    },
  };
}

function highlight(text, tokens) {
  if (!text) return null;
  const list = (tokens || []).filter(Boolean).map(escRe);
  if (!list.length) return text;
  const re = new RegExp(`(${list.join("|")})`, "gi");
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

// ---- Read JSON with progress + worker validation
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
      onProgress?.(Math.min(100, Math.round((received / file.size) * 100)));
    }
    chunks.push(decoder.decode());
    return chunks.join("");
  }
  return await new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onprogress = (e) => { if (e.lengthComputable) onProgress?.(Math.min(100, Math.round((e.loaded / e.total) * 100))); };
    fr.onload = () => resolve(String(fr.result || ""));
    fr.onerror = (e) => reject(e);
    fr.readAsText(file);
  });
}

function makeJSONWorker() {
  const code = `self.onmessage = (e) => { try { JSON.parse(e.data); postMessage({ ok:true }); } catch(err) { postMessage({ ok:false, error: err?.message||String(err) }); } };`;
  const blob = new Blob([code], { type: "text/javascript" });
  return new Worker(URL.createObjectURL(blob));
}

// Worcester‑specific flattener (group -> category -> array of items)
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
          // Extract model to a dedicated field when the pattern "WORCESTER - <model>" exists
          const modelMatch = name.match(/-\s*([A-Z0-9-]+)/i);
          const model = item.model || (modelMatch ? modelMatch[1] : undefined) || "";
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

// ------------- Local ranker + explainer
function explainMatch(p, nq, filters, exactOnly) {
  const reasons = [];
  if (nq.thread && p.thread === nq.thread) reasons.push(`thread=${p.thread}`);
  if (nq.length_mm && p.length_mm === nq.length_mm) reasons.push(`length=${p.length_mm}mm`);
  if (nq.length_range && p.length_mm && p.length_mm >= nq.length_range[0] && p.length_mm <= nq.length_range[1]) reasons.push(`length∈[${nq.length_range[0]},${nq.length_range[1]}]`);
  if (nq.head && p.head === nq.head) reasons.push(`head=${p.head}`);
  if (filters.thread) reasons.push(`filter:thread=${filters.thread}`);
  if (filters.head) reasons.push(`filter:head=${filters.head}`);
  if (filters.length_mm) reasons.push(`filter:length=${filters.length_mm}mm`);
  if (filters.group) reasons.push(`filter:group=${filters.group}`);
  if (filters.category) reasons.push(`filter:category=${filters.category}`);
  if (!exactOnly) {
    const toks = (nq.tokens||[]).filter(tok => (p.words||[]).includes(tok));
    if (toks.length) reasons.push(`tokens:${toks.slice(0,4).join("|")}`);
  }
  return reasons;
}

function scoreRecord(rec, nq, filters, exactOnly) {
  const p = rec.__parsed || {};
  // hard filters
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

// -------------------- Component
export default function App() {
  const [rawData, setRawData] = useState([]);
  const [queryRaw, setQueryRaw] = useState("");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState({ thread: "", head: "", length_mm: "", group: "", category: "" });
  const [exactOnly, setExactOnly] = useState(false);

  // load/parse status
  const [isReading, setIsReading] = useState(false);
  const [readPct, setReadPct] = useState(0);
  const [status, setStatus] = useState("Idle");
  const [fileInfo, setFileInfo] = useState(null);

  // Debounce query input
  useEffect(() => { const d = debounce((v)=>setQuery(v), 150); d(queryRaw); }, [queryRaw]);

  // Enrich
  const data = useMemo(() => rawData.map(enrichRecord), [rawData]);
  const nq = useMemo(() => normalizeQuery(query), [query]);

  // Facets
  const facets = useMemo(() => {
    const setThread = new Set(); const setHead = new Set(); const setLen = new Set();
    const setGroup = new Set(); const setCat = new Set();
    for (const r of data) {
      const p = r.__parsed || {};
      if (p.thread) setThread.add(p.thread);
      if (p.head) setHead.add(p.head);
      if (Number.isFinite(p.length_mm)) setLen.add(p.length_mm);
      if (r.group) setGroup.add(r.group);
      if (p.category) setCat.add(p.category);
    }
    return {
      thread: Array.from(setThread).sort(),
      head: Array.from(setHead).sort(),
      length_mm: Array.from(setLen).sort((a,b)=>a-b),
      group: Array.from(setGroup).sort(),
      category: Array.from(setCat).sort(),
    };
  }, [data]);

  // Local rank
  const scored = useMemo(() => data.map((rec) => ({
    rec, score: scoreRecord(rec, nq, filters, exactOnly), reasons: explainMatch(rec.__parsed||{}, nq, filters, exactOnly)
  })), [data, nq, filters, exactOnly]);

  const localResults = useMemo(() => {
    if (!query && Object.values(filters).every(v=>!v)) return [];
    const arr = scored.filter(x => x.score > -Infinity);
    arr.sort((a,b)=> b.score - a.score);
    return arr.slice(0, 20);
  }, [scored, query, filters]);

  // Meili preferred
  const [remoteResults, setRemoteResults] = useState(null);
  useEffect(() => {
    (async () => {
      if (!USE_MEILI) { setRemoteResults(null); return; }
      if (!query && Object.values(filters).every(v=>!v)) { setRemoteResults([]); return; }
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

  // Unified display + exact‑only post‑filter (query‑derived fields)
  const display = useMemo(() => {
    const base = (remoteResults !== null)
      ? (remoteResults || []).slice(0,20).map(h => ({ rec: { ...h, __parsed: h }, score: 999, reasons: ['meili'] }))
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

  // Read/parse handler
  async function handleFile(file) {
    if (!file) return;
    setFileInfo({ name: file.name, size: file.size });
    setIsReading(true); setReadPct(0); setStatus("Reading…");
    try {
      const text = await readFileWithProgress(file, setReadPct);
      setStatus("Parsing JSON…");
      await new Promise((resolve, reject) => {
        const worker = makeJSONWorker();
        worker.onmessage = (ev) => {
          if (ev.data?.ok) {
            try {
              const parsed = JSON.parse(text);
              let arr = Array.isArray(parsed) ? parsed : parsed.items || parsed.data || [];
              if (!Array.isArray(arr) || arr.length === 0) arr = flattenWorcester(parsed);
              setRawData(arr);
              setStatus(`Ready ✓ Loaded ${arr.length} records`);
              resolve();
            } catch (e) { reject(e); }
          } else {
            reject(new Error(ev.data?.error || "Invalid JSON"));
          }
          worker.terminate();
        };
        worker.postMessage(text);
      });
    } catch (err) {
      setStatus("Failed: " + (err?.message || String(err)));
    } finally {
      setIsReading(false);
    }
  }

  const usingMeili = remoteResults !== null;

  return (
    <div className="min-h-screen w-full bg-neutral-950 text-neutral-100 p-6 sm:p-10">
      <div className="max-w-6xl mx-auto">
        <header className="mb-6 flex items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">Parts Search (Phase 3)</h1>
            <p className="mt-2 text-sm opacity-80">Meilisearch preferred · Local deterministic fallback · Explainable ranking.</p>
          </div>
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
          <div className="mt-3 text-xs" id="status">
            {isReading ? (
              <>
                <div className="mb-1 opacity-80">Reading…</div>
                <div className="w-full h-2 bg-neutral-800 rounded-full overflow-hidden"><div className="h-2 bg-blue-500" style={{ width: `${readPct}%` }} /></div>
                <div className="mt-1 tabular-nums opacity-70">{readPct}%</div>
              </>
            ) : (
              <div className="opacity-70">{status}</div>
            )}
          </div>
        </div>

        {/* Controls */}
        <div className="grid grid-cols-1 md:grid-cols-6 gap-3 mb-4">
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
          <button onClick={()=>setFilters({thread:"",head:"",length_mm:"", group:"", category:""})} className="md:col-span-1 rounded-2xl border px-4 py-3 text-sm hover:bg-neutral-900">Reset</button>
        </div>

        {/* Results header */}
        {(query || Object.values(filters).some(Boolean)) && (
          <div className="mb-3 text-sm opacity-80">
            Showing {display.length} {display.length===1?'result':'results'} {usingMeili? '(Meili)' : `(of ${rawData.length})`}
          </div>
        )}

        {!!display.length && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 max-h-[60vh] overflow-auto rounded-xl">
            {display.map(({ rec, score, reasons }, i) => (
              <div key={i} className="rounded-2xl border bg-neutral-900/50 p-4 hover:border-neutral-500">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm opacity-70">{rec.__parsed?.category || rec.category} {rec.group ? <span className="opacity-60">· {rec.group}</span> : null}</div>
                    <div className="font-semibold text-base break-words">{highlight(rec.__parsed?.name || rec.__parsed?.item_text, nq.tokens)}</div>
                    <div className="text-xs opacity-70 break-words mt-1">{highlight(rec.__parsed?.item_text, nq.tokens)}</div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-xs opacity-70">score</div>
                    <div className="text-lg font-bold tabular-nums">{Number.isFinite(score)? score : '—'}</div>
                  </div>
                </div>
                <div className="mt-2 flex flex-wrap">
                  {formatBadge("thread", rec.__parsed?.thread)}
                  {formatBadge("length", rec.__parsed?.length_mm ? `${rec.__parsed.length_mm}mm` : undefined)}
                  {formatBadge("head", rec.__parsed?.head)}
                  {formatBadge("model", rec.__parsed?.model)}
                </div>
                <div className="mt-2 text-xs flex flex-wrap gap-1">
                  {reasons && reasons.map((r,idx)=> <span key={idx} className="border px-1.5 py-0.5 rounded-full">{r}</span>)}
                </div>
              </div>
            ))}
          </div>
        )}

        {(!display.length && (query || Object.values(filters).some(Boolean))) && (
          <div className="mt-6 rounded-xl border border-neutral-700 bg-neutral-900/60 p-4 text-sm">
            <div className="font-semibold mb-1">No matches with current settings.</div>
            <div className="opacity-80">Try unchecking <b>Exact only</b>, or loosen filters (Thread/Head/Length/Group/Category).</div>
          </div>
        )}

        {!query && display.length===0 && (
          <div className="mt-10 text-sm opacity-70">Tip: exact filters first ensures accuracy. LLMs can be added later only for normalization/rerank.</div>
        )}
      </div>
    </div>
  );
}