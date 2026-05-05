// Quick analysis of qa/sentiment_revised.csv: distribution of expected
// labels by stratum, where the user's labels disagree with v2 production
// outputs, and the prevalence of RT/QT/thread artifacts that justify
// fetching parent context in Phase 2.

import { readFileSync } from 'node:fs';
import { argv } from 'node:process';

function parseCsv(text: string): Array<Record<string, string>> {
  const rows: string[][] = [];
  let cur: string[] = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') inQuotes = false;
      else cell += ch;
    } else {
      if (ch === '"' && cell.length === 0) inQuotes = true;
      else if (ch === ',') { cur.push(cell); cell = ''; }
      else if (ch === '\n') { cur.push(cell); rows.push(cur); cur = []; cell = ''; }
      else if (ch !== '\r') cell += ch;
    }
  }
  if (cell || cur.length) { cur.push(cell); rows.push(cur); }
  if (rows.length === 0) return [];
  const header = rows[0];
  return rows.slice(1).filter(r => r.length > 1).map(r => {
    const o: Record<string, string> = {};
    for (let i = 0; i < header.length; i++) o[header[i]] = r[i] ?? '';
    return o;
  });
}

const path = argv[2] ?? 'qa/sentiment_revised.csv';
const rows = parseCsv(readFileSync(path, 'utf8'));
console.log(`Total labelled rows: ${rows.length}\n`);

// Overall distribution
const counts = new Map<string, number>();
for (const r of rows) {
  const v = (r.expected_sentiment || '').trim().toLowerCase() || '(empty)';
  counts.set(v, (counts.get(v) ?? 0) + 1);
}
console.log('## Expected sentiment distribution');
for (const [k, v] of [...counts.entries()].sort((a, b) => b[1] - a[1])) {
  console.log(`  ${k.padEnd(12)} ${v.toString().padStart(4)}  ${(100 * v / rows.length).toFixed(1)}%`);
}

// Per stratum
console.log('\n## Expected by stratum');
const strata = new Map<string, Map<string, number>>();
for (const r of rows) {
  const s = r.stratum || '(no stratum)';
  const v = (r.expected_sentiment || '').trim().toLowerCase() || '(empty)';
  const m = strata.get(s) ?? new Map();
  m.set(v, (m.get(v) ?? 0) + 1);
  strata.set(s, m);
}
const allLabels = [...new Set(rows.map(r => (r.expected_sentiment || '(empty)').toLowerCase()))].sort();
console.log(['stratum'.padEnd(20), ...allLabels.map(l => l.padStart(10))].join(' '));
for (const [s, m] of strata) {
  const tot = [...m.values()].reduce((a, b) => a + b, 0);
  console.log([s.padEnd(20), ...allLabels.map(l => `${(m.get(l) ?? 0)}/${tot}`.padStart(10))].join(' '));
}

// Disagreement: BEFORE vs LABEL
console.log('\n## BEFORE (current_sentiment, normalised) vs LABEL');
function normBefore(raw: string, conf: number): string {
  const s = (raw || '').trim().toLowerCase();
  if (s === 'neutral' && conf < 0.2) return 'no_signal';
  return s;
}
const conf = new Map<string, Map<string, number>>();
for (const r of rows) {
  const expected = (r.expected_sentiment || '').trim().toLowerCase();
  if (!expected) continue;
  const before = normBefore(r.current_sentiment, parseFloat(r.current_confidence) || 0);
  const m = conf.get(expected) ?? new Map();
  m.set(before, (m.get(before) ?? 0) + 1);
  conf.set(expected, m);
}
const allBefore = [...new Set(rows.map(r => normBefore(r.current_sentiment, parseFloat(r.current_confidence) || 0)))].sort();
console.log(['expected\\before'.padEnd(15), ...allBefore.map(l => l.padStart(10))].join(' '));
for (const e of allLabels.filter(l => l !== '(empty)')) {
  const m = conf.get(e) ?? new Map();
  console.log([e.padEnd(15), ...allBefore.map(b => (m.get(b) ?? 0).toString().padStart(10))].join(' '));
}

// RT/QT/Thread prevalence in expected=no_signal
console.log('\n## Structural signature of no_signal tweets');
const ns = rows.filter(r => (r.expected_sentiment || '').trim().toLowerCase() === 'no_signal');
console.log(`Total no_signal labelled: ${ns.length}`);
const rt = ns.filter(r => (r.text || '').startsWith('RT @')).length;
const qt = ns.filter(r => /https?:\/\/(t\.co|twitter\.com|x\.com)/.test(r.text || '') && !(r.text || '').startsWith('RT @')).length;
const short = ns.filter(r => (r.text || '').length < 50 && !(r.text || '').startsWith('RT @')).length;
const linkOnly = ns.filter(r => /^https?:\/\/\S+\s*$/.test((r.text || '').trim())).length;
console.log(`  starts with "RT @"          : ${rt}  (${(100*rt/ns.length).toFixed(0)}%)`);
console.log(`  contains a link (likely QT) : ${qt}  (${(100*qt/ns.length).toFixed(0)}%)`);
console.log(`  short fragment (<50 chars)  : ${short}  (${(100*short/ns.length).toFixed(0)}%)`);
console.log(`  link-only                   : ${linkOnly}  (${(100*linkOnly/ns.length).toFixed(0)}%)`);

// Same signatures across the labelled directional rows (control)
console.log('\n## Same signatures in directional (bull/bear/neutral) rows');
const dir = rows.filter(r => {
  const s = (r.expected_sentiment || '').trim().toLowerCase();
  return s === 'bullish' || s === 'bearish' || s === 'neutral';
});
const dRt = dir.filter(r => (r.text || '').startsWith('RT @')).length;
const dQt = dir.filter(r => /https?:\/\/(t\.co|twitter\.com|x\.com)/.test(r.text || '') && !(r.text || '').startsWith('RT @')).length;
console.log(`  Total directional           : ${dir.length}`);
console.log(`  starts with "RT @"          : ${dRt}  (${(100*dRt/dir.length).toFixed(0)}%)`);
console.log(`  contains a link (likely QT) : ${dQt}  (${(100*dQt/dir.length).toFixed(0)}%)`);

// Count unfilled rows
const empty = rows.filter(r => !(r.expected_sentiment || '').trim()).length;
if (empty > 0) console.log(`\n[!] ${empty} rows still have empty expected_sentiment`);
