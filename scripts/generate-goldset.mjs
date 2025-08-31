#!/usr/bin/env node
import fs from 'node:fs';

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

function mkQuery(d) {
  const parts = [];
  if (d.thread) parts.push(d.thread);
  if (d.length_mm) parts.push(`${d.length_mm}mm`);
  if (d.head) parts.push(d.head);
  parts.push('screw');
  return parts.join(' ');
}

function main() {
  const src = process.argv[2];
  if (!src) { console.error("Usage: node scripts/generate-goldset.mjs <data.json>"); process.exit(1); }
  const docs = loadDocs(src);
  const map = new Map();
  for (const d of docs) {
    const key = JSON.stringify([d.thread, d.length_mm, d.head, d.group, d.category]);
    const arr = map.get(key) || [];
    arr.push(d);
    map.set(key, arr);
  }
  const strict = [];
  const ambiguous = [];
  for (const [key, arr] of map.entries()) {
    const [thread, length_mm, head, group, category] = JSON.parse(key);
    if (!thread || !length_mm || !head) continue;
    const q = mkQuery({thread,length_mm,head});
    const pick = arr[0];
    const expected = { model: pick.model, group, category };
    const test = { query: q, filters: { group, category }, expected };
    if (arr.length === 1) strict.push(test);
    else ambiguous.push(test);
  }
  fs.mkdirSync('./tests', { recursive: true });
  fs.writeFileSync('./tests/goldset.strict.json', JSON.stringify(strict, null, 2));
  fs.writeFileSync('./tests/goldset.ambiguous.json', JSON.stringify(ambiguous, null, 2));
  fs.writeFileSync('./tests/goldset.json', JSON.stringify([...strict, ...ambiguous.slice(0, Math.min(50, ambiguous.length))], null, 2));
  console.log(`Strict (unique by spec+group+category): ${strict.length}  |  Ambiguous: ${ambiguous.length}`);
  console.log("Wrote tests to tests/goldset.strict.json, tests/goldset.ambiguous.json, tests/goldset.json");
}
main();
