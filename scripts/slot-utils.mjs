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
