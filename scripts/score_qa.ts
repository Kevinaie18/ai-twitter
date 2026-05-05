// Phase 1 — Score replay output against the manually-labelled QA dataset.
//
// Reads:
//   - qa/sentiment_v1.csv   (the labelled dataset; expected_sentiment +
//                            expected_themes filled in by hand)
//   - qa/replay_<ts>.csv    (the replay_enrichment.ts output)
//
// Computes:
//   - 3-class sentiment accuracy: BEFORE (current_*) vs AFTER (replay_*)
//   - per-class precision / recall / F1
//   - confusion matrix
//   - confidence calibration: % of class with confidence < 0.5
//   - theme assignment: Jaccard similarity + exact-match rate
//
// Acceptance gates from the Phase 1 plan:
//   - sentiment accuracy ≥ 75%
//   - % of any class with confidence < 0.5 ≤ 20%
//   - per-class F1 ≥ 0.60
//
// Usage:
//   npx tsx scripts/score_qa.ts \
//     --labels qa/sentiment_v1.csv \
//     --replay qa/replay_<ts>.csv \
//     --out qa/score_<ts>.md

import { readFileSync, writeFileSync } from 'node:fs';
import { argv, exit } from 'node:process';

interface Args {
  labelsPath: string;
  replayPath: string;
  outPath: string | null;
}

function parseArgs(): Args {
  const args = argv.slice(2);
  let labelsPath = 'qa/sentiment_v1.csv';
  let replayPath = '';
  let outPath: string | null = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--labels' && args[i + 1]) labelsPath = args[++i];
    else if (args[i] === '--replay' && args[i + 1]) replayPath = args[++i];
    else if (args[i] === '--out' && args[i + 1]) outPath = args[++i];
  }
  if (!replayPath) {
    console.error('Missing --replay <path-to-replay-csv>');
    exit(1);
  }
  return { labelsPath, replayPath, outPath };
}

// CSV parser supporting quoted fields with embedded commas/newlines/quotes.
function parseCsv(text: string): Array<Record<string, string>> {
  const rows: string[][] = [];
  let cur: string[] = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else {
      if (ch === '"' && cell.length === 0) {
        inQuotes = true;
      } else if (ch === ',') {
        cur.push(cell);
        cell = '';
      } else if (ch === '\n') {
        cur.push(cell);
        rows.push(cur);
        cur = [];
        cell = '';
      } else if (ch === '\r') {
        // skip CR; LF will close the row
      } else {
        cell += ch;
      }
    }
  }
  if (cell.length > 0 || cur.length > 0) {
    cur.push(cell);
    rows.push(cur);
  }
  if (rows.length === 0) return [];
  const header = rows[0];
  return rows.slice(1).map(r => {
    const obj: Record<string, string> = {};
    for (let i = 0; i < header.length; i++) obj[header[i]] = r[i] ?? '';
    return obj;
  });
}

// 4 classes: the production DB stores 3 (bullish/bearish/neutral) but the
// prompt and QA labels use a 4th "no_signal" class for tweets that carry
// no directional take at all (bare RTs, news relays, fragments). The
// scorer treats no_signal as a first-class label so we can see whether
// the prompt successfully separates it from real "neutral" stances.
const SENTIMENTS = ['bullish', 'bearish', 'neutral', 'no_signal'] as const;
type Sentiment = (typeof SENTIMENTS)[number];

interface ConfusionMatrix {
  // counts[expected][predicted]
  counts: Record<Sentiment, Record<Sentiment, number>>;
  total: number;
  correct: number;
}

function newMatrix(): ConfusionMatrix {
  const counts = {} as ConfusionMatrix['counts'];
  for (const e of SENTIMENTS) {
    counts[e] = { bullish: 0, bearish: 0, neutral: 0, no_signal: 0 };
  }
  return { counts, total: 0, correct: 0 };
}

function addToMatrix(m: ConfusionMatrix, expected: Sentiment, predicted: Sentiment) {
  m.counts[expected][predicted]++;
  m.total++;
  if (expected === predicted) m.correct++;
}

interface ClassMetrics {
  precision: number;
  recall: number;
  f1: number;
  support: number; // expected count
}

function classMetrics(m: ConfusionMatrix, c: Sentiment): ClassMetrics {
  const tp = m.counts[c][c];
  let fp = 0;
  let fn = 0;
  for (const other of SENTIMENTS) {
    if (other !== c) {
      fp += m.counts[other][c];
      fn += m.counts[c][other];
    }
  }
  const support =
    m.counts[c].bullish + m.counts[c].bearish + m.counts[c].neutral + m.counts[c].no_signal;
  const precision = tp + fp === 0 ? 0 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 0 : tp / (tp + fn);
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  return { precision, recall, f1, support };
}

function fmtMatrix(label: string, m: ConfusionMatrix): string {
  const acc = m.total === 0 ? 0 : m.correct / m.total;
  const lines: string[] = [];
  lines.push(`### ${label}`);
  lines.push(`Accuracy: **${(acc * 100).toFixed(1)}%** (${m.correct}/${m.total})\n`);
  lines.push('Confusion matrix (rows = expected, cols = predicted):');
  lines.push('');
  lines.push('| expected ↓ / pred → | bullish | bearish | neutral | no_signal |');
  lines.push('|---|---|---|---|---|');
  for (const e of SENTIMENTS) {
    lines.push(
      `| ${e} | ${m.counts[e].bullish} | ${m.counts[e].bearish} | ${m.counts[e].neutral} | ${m.counts[e].no_signal} |`,
    );
  }
  lines.push('');
  lines.push('Per-class metrics:');
  lines.push('');
  lines.push('| class | precision | recall | F1 | support |');
  lines.push('|---|---|---|---|---|');
  for (const c of SENTIMENTS) {
    const cm = classMetrics(m, c);
    lines.push(
      `| ${c} | ${cm.precision.toFixed(2)} | ${cm.recall.toFixed(2)} | ${cm.f1.toFixed(2)} | ${cm.support} |`,
    );
  }
  return lines.join('\n') + '\n';
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  const union = a.size + b.size - inter;
  return union === 0 ? 1 : inter / union;
}

function parseThemes(s: string | undefined): Set<string> {
  if (!s) return new Set();
  // accept comma OR pipe separator (replay uses |, labels use ,)
  return new Set(
    s
      .split(/[,|]/)
      .map(t => t.trim().toLowerCase())
      .filter(t => t.length > 0),
  );
}

function isSentiment(s: string): s is Sentiment {
  return (
    s === 'bullish' || s === 'bearish' || s === 'neutral' || s === 'no_signal'
  );
}

// The current production DB only stores 3 classes (no_signal is a v3.1
// addition). When comparing the BEFORE column (current_sentiment), we map
// "neutral with confidence < 0.2" back to no_signal so the comparison is
// fair to the new schema. For the AFTER column we trust the prompt output.
function normalizeBeforeSentiment(
  raw: string,
  confidence: number,
): Sentiment | null {
  const s = raw.trim().toLowerCase();
  if (!isSentiment(s)) return null;
  if (s === 'neutral' && confidence < 0.2) return 'no_signal';
  return s;
}

function main(): void {
  const { labelsPath, replayPath, outPath } = parseArgs();

  const labelsRows = parseCsv(readFileSync(labelsPath, 'utf8'));
  const replayRows = parseCsv(readFileSync(replayPath, 'utf8'));

  const replayById = new Map<string, Record<string, string>>();
  for (const r of replayRows) {
    if (r.tweet_id) replayById.set(r.tweet_id, r);
  }

  const beforeMatrix = newMatrix();
  const afterMatrix = newMatrix();

  // Confidence stats per class for AFTER (replay)
  const afterConfStats = {
    bullish: { lt05: 0, total: 0, sum: 0 },
    bearish: { lt05: 0, total: 0, sum: 0 },
    neutral: { lt05: 0, total: 0, sum: 0 },
    no_signal: { lt05: 0, total: 0, sum: 0 },
  } as Record<Sentiment, { lt05: number; total: number; sum: number }>;

  // Theme metrics
  const themeStats = {
    samples_with_label: 0,
    exact_match: 0,
    jaccard_sum: 0,
  };

  // Stratum-level breakdown
  const stratumBreakdown = new Map<
    string,
    { total: number; before_correct: number; after_correct: number }
  >();

  let unlabelled = 0;
  let missingReplay = 0;
  let invalidLabel = 0;

  for (const lbl of labelsRows) {
    const expectedRaw = (lbl.expected_sentiment || '').trim().toLowerCase();
    if (!expectedRaw) {
      unlabelled++;
      continue;
    }
    if (!isSentiment(expectedRaw)) {
      invalidLabel++;
      continue;
    }
    const expected: Sentiment = expectedRaw;

    const replay = replayById.get(lbl.tweet_id);
    if (!replay) {
      missingReplay++;
      continue;
    }

    const beforeRaw = (lbl.current_sentiment || '').trim().toLowerCase();
    const beforeConf = parseFloat(lbl.current_confidence) || 0;
    const afterRaw = (replay.replay_sentiment || '').trim().toLowerCase();

    const beforeNorm = normalizeBeforeSentiment(beforeRaw, beforeConf);
    if (beforeNorm) addToMatrix(beforeMatrix, expected, beforeNorm);
    if (isSentiment(afterRaw)) {
      addToMatrix(afterMatrix, expected, afterRaw);
      const conf = parseFloat(replay.replay_confidence) || 0;
      const stats = afterConfStats[afterRaw];
      stats.total++;
      stats.sum += conf;
      if (conf < 0.5) stats.lt05++;
    }

    // Theme comparison
    const expectedThemes = parseThemes(lbl.expected_themes);
    const replayThemes = parseThemes(replay.replay_themes);
    if (expectedThemes.size > 0 || replayThemes.size > 0 || lbl.expected_themes !== undefined) {
      // Only count rows where the human provided an expected_themes value
      // (even empty is meaningful: means "no theme should apply")
      if (lbl.expected_themes !== undefined && lbl.expected_themes !== null) {
        themeStats.samples_with_label++;
        themeStats.jaccard_sum += jaccard(expectedThemes, replayThemes);
        if (
          expectedThemes.size === replayThemes.size &&
          [...expectedThemes].every(t => replayThemes.has(t))
        ) {
          themeStats.exact_match++;
        }
      }
    }

    // Stratum
    const stratum = lbl.stratum || 'unknown';
    const sb =
      stratumBreakdown.get(stratum) ?? { total: 0, before_correct: 0, after_correct: 0 };
    sb.total++;
    if (beforeNorm && beforeNorm === expected) sb.before_correct++;
    if (isSentiment(afterRaw) && afterRaw === expected) sb.after_correct++;
    stratumBreakdown.set(stratum, sb);
  }

  // ── Build report ─────────────────────────────────────────────────────────
  const out: string[] = [];
  out.push(`# QA score — ${new Date().toISOString()}`);
  out.push(`Labels: \`${labelsPath}\`  |  Replay: \`${replayPath}\`\n`);
  out.push(
    `Labelled rows scored: **${beforeMatrix.total}** ` +
      `(unlabelled: ${unlabelled}, invalid: ${invalidLabel}, missing replay: ${missingReplay})\n`,
  );

  out.push('## Sentiment — BEFORE (current production enrichments)\n');
  out.push(fmtMatrix('Before', beforeMatrix));

  out.push('## Sentiment — AFTER (replay with v3 prompt)\n');
  out.push(fmtMatrix('After', afterMatrix));

  // Acceptance gates
  const beforeAcc = beforeMatrix.total === 0 ? 0 : beforeMatrix.correct / beforeMatrix.total;
  const afterAcc = afterMatrix.total === 0 ? 0 : afterMatrix.correct / afterMatrix.total;
  out.push('## Acceptance gates\n');
  out.push('| gate | target | before | after | pass |');
  out.push('|---|---|---|---|---|');
  out.push(
    `| sentiment accuracy | ≥75% | ${(beforeAcc * 100).toFixed(1)}% | ` +
      `${(afterAcc * 100).toFixed(1)}% | ${afterAcc >= 0.75 ? '✓' : '✗'} |`,
  );
  for (const c of SENTIMENTS) {
    const cm = classMetrics(afterMatrix, c);
    out.push(
      `| F1 ${c} | ≥0.60 | — | ${cm.f1.toFixed(2)} | ${cm.f1 >= 0.6 ? '✓' : '✗'} |`,
    );
  }
  for (const c of SENTIMENTS) {
    const stats = afterConfStats[c];
    const lowConfShare = stats.total === 0 ? 0 : stats.lt05 / stats.total;
    out.push(
      `| ${c} conf<0.5 share | ≤20% | — | ${(lowConfShare * 100).toFixed(1)}% ` +
        `| ${lowConfShare <= 0.2 ? '✓' : '✗'} |`,
    );
  }
  out.push('');

  // Confidence distribution
  out.push('## Confidence calibration (AFTER)\n');
  out.push('| class | n | mean conf | % < 0.5 |');
  out.push('|---|---|---|---|');
  for (const c of SENTIMENTS) {
    const s = afterConfStats[c];
    const mean = s.total === 0 ? 0 : s.sum / s.total;
    const lowShare = s.total === 0 ? 0 : (100 * s.lt05) / s.total;
    out.push(`| ${c} | ${s.total} | ${mean.toFixed(2)} | ${lowShare.toFixed(1)}% |`);
  }
  out.push('');

  // Theme metrics
  out.push('## Theme assignment (AFTER vs expected)\n');
  if (themeStats.samples_with_label === 0) {
    out.push('_(no rows with `expected_themes` populated)_\n');
  } else {
    const meanJacc = themeStats.jaccard_sum / themeStats.samples_with_label;
    const exactPct = (100 * themeStats.exact_match) / themeStats.samples_with_label;
    out.push(`Samples scored: ${themeStats.samples_with_label}`);
    out.push(`Mean Jaccard similarity: **${meanJacc.toFixed(2)}**`);
    out.push(`Exact match rate: **${exactPct.toFixed(1)}%**\n`);
  }

  // Stratum breakdown
  out.push('## Per-stratum accuracy (BEFORE → AFTER)\n');
  out.push('| stratum | n | before | after | delta |');
  out.push('|---|---|---|---|---|');
  for (const [name, s] of stratumBreakdown) {
    if (s.total === 0) continue;
    const b = (100 * s.before_correct) / s.total;
    const a = (100 * s.after_correct) / s.total;
    const delta = a - b;
    const arrow = delta > 0 ? `+${delta.toFixed(1)}` : delta.toFixed(1);
    out.push(
      `| ${name} | ${s.total} | ${b.toFixed(1)}% | ${a.toFixed(1)}% | ${arrow}pp |`,
    );
  }
  out.push('');

  const text = out.join('\n');
  console.log(text);
  if (outPath) {
    writeFileSync(outPath, text);
    console.error(`\n[score] Report written to ${outPath}`);
  }
}

try {
  main();
} catch (err) {
  console.error('[score] Fatal:', err);
  exit(1);
}
