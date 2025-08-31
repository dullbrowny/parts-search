#!/usr/bin/env node
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';

const REQ_TOP1 = parseFloat(process.env.REQ_TOP1 ?? '0');
const REQ_MRR  = parseFloat(process.env.REQ_MRR  ?? '0');

const MEILI_URL = process.env.MEILI_URL || process.env.VITE_MEILI_URL || 'http://127.0.0.1:7700';
const MEILI_KEY = process.env.MEILI_KEY || process.env.VITE_MEILI_KEY || 'dev_master_key_please_change';
const MEILI_INDEX = process.env.MEILI_INDEX || process.env.VITE_MEILI_INDEX || 'parts';

function canonHead(s='') {
  const t = s.toLowerCase();
  const map = {
    hex: ['hex','hexagon','hexagonal','allen','socket cap','cap screw'],
    pozi: ['pozi','pozidriv','pzd'],
    slot: ['slot','slotted','flat'],
    pan: ['pan','panhead','button'],
    countersunk: ['countersunk','csk','cs'],
    torx: ['torx','tx'],
  };
  for (const [canon, arr] of Object.entries(map)) if (arr.some(w => t.includes(w))) return canon;
  return undefined;
}
function toWords(s){return (s||'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim().split(/\s+/).filter(Boolean);}
function normalizeQuery(q){
  let t=(q||'').toLowerCase().replace(/–|—/g,'-').replace(/×/g,'x').replace(/-/g,' ');
  const thread=(t.match(/\bm\s*(\d{1,2})\b/i)||[])[1];
  const threadF=thread?`M${thread}`:undefined;
  const range=t.match(/\b(\d{1,3})\s*(?:-|to|–|—)\s*(\d{1,3})\s*mm\b/);
  let length_mm, length_range;
  if(range){ length_range=[Number(range[1]),Number(range[2])].sort((a,b)=>a-b);} else { const single=(t.match(/\b(\d{1,3})\s*mm\b/)||[])[1]; if(single) length_mm=Number(single); }
  const head=canonHead(t);
  const tokens=toWords(t).filter(w=>!/^m\d{1,2}$/.test(w) && w!=='mm');
  return { raw:q, tokens, thread:threadF, length_mm, length_range, head };
}
function parseFieldsFromText(s='') {
  const t = s.toLowerCase();
  const thread = (t.match(/\bm\s*(\d{1,2})\b/) || [])[1];
  const threadF = thread ? `M${thread}` : undefined;
  const lenStr = (t.match(/\b(\d{1,3})\s*mm\b/) || [])[1];
  const length_mm = lenStr ? Number(lenStr) : undefined;
  const head = canonHead(t) || (t.includes('hexagon') ? 'hex' : undefined);
  return { thread: threadF, length_mm, head };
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
          const text = item.item || item.description || "";
          const parsed = parseFieldsFromText([name, text, category, model].join(' '));
          out.push({ model, name, item_text: text, group: groupName, category, ...parsed });
        }
      }
    }
  }
  return out;
}
function loadDocs(fp) {
  const raw = fs.readFileSync(fp, 'utf-8');
  const parsed = JSON.parse(raw);
  if (Array.isArray(parsed)) return parsed;
  const alt = parsed.items || parsed.data || [];
  if (Array.isArray(alt) && alt.length) return alt;
  const flat = flattenWorcester(parsed);
  if (flat.length) return flat;
  throw new Error('Unsupported JSON shape');
}

function score(rec, nq, filters) {
  const p = rec;
  if (filters?.group && rec.group !== filters.group) return -Infinity;
  if (filters?.category && rec.category !== filters.category) return -Infinity;
  if (filters?.thread && p.thread !== filters.thread) return -Infinity;
  if (filters?.head && p.head !== filters.head) return -Infinity;
  if (filters?.length_mm && Number(p.length_mm) !== Number(filters.length_mm)) return -Infinity;
  let s = 0;
  if (nq.thread && p.thread === nq.thread) s += 12;
  if (nq.length_mm && Number(p.length_mm) === Number(nq.length_mm)) s += 10;
  if (nq.length_range && p.length_mm && p.length_mm >= nq.length_range[0] && p.length_mm <= nq.length_range[1]) s += 6;
  if (nq.head && p.head === nq.head) s += 8;
  const set = new Set(toWords([rec.name, rec.item_text, rec.category, rec.model].join(' ')));
  for (const tok of (nq.tokens||[])) if (set.has(tok)) s += 1;
  return s;
}

async function meiliSearch(q, filters, limit=10) {
  const filter = [];
  if (filters?.thread) filter.push(`thread = "${filters.thread}"`);
  if (filters?.head) filter.push(`head = "${filters.head}"`);
  if (filters?.length_mm) filter.push(`length_mm = ${Number(filters.length_mm)}`);
  if (filters?.group) filter.push(`group = "${String(filters.group).replace(/"/g,'\\"')}"`);
  if (filters?.category) filter.push(`category = "${String(filters.category).replace(/"/g,'\\"')}"`);
  const body = JSON.stringify({ q, limit, filter: filter.length ? filter : undefined });
  const url = new URL(`${MEILI_URL}/indexes/${MEILI_INDEX}/search`);
  const isHttps = url.protocol === 'https:';
  const lib = isHttps ? https : http;
  const headers = { 'Content-Type':'application/json', 'Authorization': `Bearer ${MEILI_KEY}` };
  return await new Promise((resolve, reject) => {
    const req = lib.request(url, { method:'POST', headers }, (res) => {
      let chunks=[]; res.on('data',d=>chunks.push(d)); res.on('end', ()=>{
        try { const j = JSON.parse(Buffer.concat(chunks).toString('utf-8')); resolve(j.hits || []); } catch(e){ reject(e); }
      });
    });
    req.on('error', reject);
    req.write(body); req.end();
  });
}

function metricsFromRanks(ranks) {
  const valid = ranks.filter(r=>Number.isFinite(r) && r>0);
  const top1 = valid.filter(r=>r===1).length / (ranks.length || 1);
  const top3 = valid.filter(r=>r<=3).length / (ranks.length || 1);
  const mrr = valid.length ? valid.reduce((a,b)=>a + 1/b, 0) / valid.length : 0;
  return { top1, top3, mrr };
}

async function main() {
  const testsPath = process.argv[2];
  const dataPath  = process.argv[3] || './data/WORCESTER_structured_data_ranga.json';
  if (!testsPath) { console.error("Usage: node scripts/evaluate-goldset.mjs <tests.json> [data.json]"); process.exit(1); }
  const tests = JSON.parse(fs.readFileSync(testsPath,'utf-8'));
  const docs  = loadDocs(dataPath);
  const useMeili = !!process.env.MEILI_URL || !!process.env.VITE_MEILI_URL;
  const ranks = [];
  const nonTop = [];

  for (const t of tests) {
    const nq = normalizeQuery(t.query);
    const qtext = [nq.thread, nq.length_mm ? `${nq.length_mm}mm` : '', nq.head, (nq.tokens||[]).join(' ')].filter(Boolean).join(' ');

    let cand = [];
    if (useMeili) {
      cand = await meiliSearch(qtext, t.filters || {}, 10);
    } else {
      const scored = docs.map(d => ({ d, s: score(d, nq, t.filters||{})})).filter(x=>x.s>-Infinity);
      scored.sort((a,b)=>b.s-a.s);
      cand = scored.slice(0,10).map(x=>x.d);
    }
    const topModels = cand.map(h => h.model || h.name);
    const rank = topModels.findIndex(m => m === t.expected.model) + 1;
    if (!rank) nonTop.push({ case: `${t.query} | ${t.filters?.group ?? ''} / ${t.filters?.category ?? ''} -> ${t.expected.model}`, top: topModels.slice(0,3).join(', ') });
    ranks.push(rank || Infinity);
  }

  const { top1, top3, mrr } = metricsFromRanks(ranks);
  console.log(`# Accuracy Report (${testsPath})\n`);
  console.log(`- Tests: **${tests.length}**`);
  console.log(`- Top-1: **${(top1*100).toFixed(1)}%**`);
  console.log(`- Top-3: **${(top3*100).toFixed(1)}%**`);
  console.log(`- MRR@10: **${mrr.toFixed(3)}**\n`);

  if (nonTop.length) {
    console.log(`## Non-Top-1 cases (${nonTop.length})`);
    for (const n of nonTop.slice(0, 60)) console.log(`- **${n.case}** — Top: ${n.top}`);
  }

  if (REQ_TOP1 || REQ_MRR) {
    if (top1 + 1e-9 < REQ_TOP1 || mrr + 1e-9 < REQ_MRR) {
      console.log(`FAIL: Top-1=${(top1*100).toFixed(1)}% (min ${Number(REQ_TOP1)*100}%), MRR=${mrr.toFixed(3)} (min ${Number(REQ_MRR)})`);
      process.exit(1);
    }
  }
}
main().catch(e=>{ console.error(e); process.exit(1); });
