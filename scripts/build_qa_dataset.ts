// Phase 0 — Stratified QA dataset for sentiment + theme labelling.
//
// Pulls a stratified random sample of tweets out of intel.db and writes a CSV
// for manual labelling. The strata exist so the QA set covers the failure
// modes we care about, not just the dominant class.
//
// Strata (default counts, totalling 200):
//   - 50 currently labelled "neutral" with confidence < 0.5     ← biggest bug
//   - 30 currently labelled "neutral" with confidence ≥ 0.5     ← real neutrals?
//   - 30 currently labelled "bullish" with confidence ≥ 0.7     ← high-conf bull
//   - 20 currently labelled "bearish" with confidence ≥ 0.7     ← high-conf bear (often wrong)
//   - 30 currently with no theme                                ← context-loss bug
//   - 20 from aggregator accounts (StockNews690137, TradexWhisperer)
//   - 20 from analyst accounts only
//
// Usage:
//   npx tsx scripts/build_qa_dataset.ts \
//       --db data/intel.db \
//       --out qa/sentiment_v1.csv \
//       --seed 42
//
// The CSV has these columns:
//   tweet_id, stratum, author_handle, credibility_tag, created_at, text,
//   current_sentiment, current_confidence, current_themes,
//   expected_sentiment, expected_themes, notes
//
// Fill `expected_sentiment` and `expected_themes` for every row. `notes` is
// optional but useful for ambiguous cases.
//
// expected_sentiment ∈ {bullish, bearish, neutral, no_signal}:
//   - bullish / bearish: author thinks the named subject goes up / down
//   - neutral: author DELIBERATELY took a balanced stance (preview,
//             pros-and-cons, "watching this level"). Author has content
//             but won't commit to a direction.
//   - no_signal: author took NO stance at all. Bare retweet of a news
//             headline, fragment reply, single-word reaction, link-only
//             tweet, image-only post, "looks nice", "interesting", "lol".
//             Use this whenever forcing the tweet into bullish/bearish/
//             neutral would be making something up. Estimated to apply
//             to 30-50% of analyst timeline content.
//
// expected_themes: comma-separated subset of the canonical theme registry,
// may be empty for non-financial / no_signal tweets.

import Database from 'better-sqlite3';
import { writeFileSync } from 'node:fs';
import { argv, exit } from 'node:process';

interface Args {
  dbPath: string;
  outPath: string;
  seed: number;
}

function parseArgs(): Args {
  const args = argv.slice(2);
  let dbPath = 'data/intel.db';
  let outPath = 'qa/sentiment_v1.csv';
  let seed = 42;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--db' && args[i + 1]) {
      dbPath = args[i + 1];
      i++;
    } else if (args[i] === '--out' && args[i + 1]) {
      outPath = args[i + 1];
      i++;
    } else if (args[i] === '--seed' && args[i + 1]) {
      seed = parseInt(args[i + 1], 10);
      i++;
    }
  }
  return { dbPath, outPath, seed };
}

interface Stratum {
  name: string;
  count: number;
  sql: string;
  params?: unknown[];
}

const STRATA: Stratum[] = [
  {
    name: 'neutral_low_conf',
    count: 50,
    sql: `SELECT t.id, t.author_handle, t.created_at, t.text,
                 e.sentiment AS current_sentiment,
                 ROUND(e.sentiment_confidence, 2) AS current_confidence,
                 a.credibility_tag,
                 (SELECT GROUP_CONCAT(theme, ',') FROM tweet_themes WHERE tweet_id=t.id) AS current_themes
          FROM tweets t
          JOIN enrichments e ON e.tweet_id=t.id
          JOIN accounts a ON a.author_id=t.author_id
          WHERE e.status='complete'
            AND e.sentiment='neutral'
            AND e.sentiment_confidence < 0.5`,
  },
  {
    name: 'neutral_high_conf',
    count: 30,
    sql: `SELECT t.id, t.author_handle, t.created_at, t.text,
                 e.sentiment AS current_sentiment,
                 ROUND(e.sentiment_confidence, 2) AS current_confidence,
                 a.credibility_tag,
                 (SELECT GROUP_CONCAT(theme, ',') FROM tweet_themes WHERE tweet_id=t.id) AS current_themes
          FROM tweets t
          JOIN enrichments e ON e.tweet_id=t.id
          JOIN accounts a ON a.author_id=t.author_id
          WHERE e.status='complete'
            AND e.sentiment='neutral'
            AND e.sentiment_confidence >= 0.5`,
  },
  {
    name: 'bullish_high_conf',
    count: 30,
    sql: `SELECT t.id, t.author_handle, t.created_at, t.text,
                 e.sentiment AS current_sentiment,
                 ROUND(e.sentiment_confidence, 2) AS current_confidence,
                 a.credibility_tag,
                 (SELECT GROUP_CONCAT(theme, ',') FROM tweet_themes WHERE tweet_id=t.id) AS current_themes
          FROM tweets t
          JOIN enrichments e ON e.tweet_id=t.id
          JOIN accounts a ON a.author_id=t.author_id
          WHERE e.status='complete'
            AND e.sentiment='bullish'
            AND e.sentiment_confidence >= 0.7`,
  },
  {
    name: 'bearish_high_conf',
    count: 20,
    sql: `SELECT t.id, t.author_handle, t.created_at, t.text,
                 e.sentiment AS current_sentiment,
                 ROUND(e.sentiment_confidence, 2) AS current_confidence,
                 a.credibility_tag,
                 (SELECT GROUP_CONCAT(theme, ',') FROM tweet_themes WHERE tweet_id=t.id) AS current_themes
          FROM tweets t
          JOIN enrichments e ON e.tweet_id=t.id
          JOIN accounts a ON a.author_id=t.author_id
          WHERE e.status='complete'
            AND e.sentiment='bearish'
            AND e.sentiment_confidence >= 0.7`,
  },
  {
    name: 'no_theme',
    count: 30,
    sql: `SELECT t.id, t.author_handle, t.created_at, t.text,
                 e.sentiment AS current_sentiment,
                 ROUND(e.sentiment_confidence, 2) AS current_confidence,
                 a.credibility_tag,
                 NULL AS current_themes
          FROM tweets t
          JOIN enrichments e ON e.tweet_id=t.id
          JOIN accounts a ON a.author_id=t.author_id
          LEFT JOIN tweet_themes tt ON tt.tweet_id=t.id
          WHERE e.status='complete' AND tt.tweet_id IS NULL`,
  },
  {
    name: 'aggregators',
    count: 20,
    sql: `SELECT t.id, t.author_handle, t.created_at, t.text,
                 e.sentiment AS current_sentiment,
                 ROUND(e.sentiment_confidence, 2) AS current_confidence,
                 a.credibility_tag,
                 (SELECT GROUP_CONCAT(theme, ',') FROM tweet_themes WHERE tweet_id=t.id) AS current_themes
          FROM tweets t
          JOIN enrichments e ON e.tweet_id=t.id
          JOIN accounts a ON a.author_id=t.author_id
          WHERE e.status='complete' AND a.credibility_tag='aggregator'`,
  },
  {
    name: 'analysts_only',
    count: 20,
    sql: `SELECT t.id, t.author_handle, t.created_at, t.text,
                 e.sentiment AS current_sentiment,
                 ROUND(e.sentiment_confidence, 2) AS current_confidence,
                 a.credibility_tag,
                 (SELECT GROUP_CONCAT(theme, ',') FROM tweet_themes WHERE tweet_id=t.id) AS current_themes
          FROM tweets t
          JOIN enrichments e ON e.tweet_id=t.id
          JOIN accounts a ON a.author_id=t.author_id
          WHERE e.status='complete' AND a.credibility_tag='analyst'`,
  },
];

interface Row {
  id: string;
  author_handle: string;
  credibility_tag: string | null;
  created_at: string;
  text: string;
  current_sentiment: string;
  current_confidence: number;
  current_themes: string | null;
}

// Mulberry32 deterministic PRNG so the dataset is reproducible from --seed
function mulberry32(seed: number) {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function csvEscape(value: unknown): string {
  if (value === null || value === undefined) return '';
  const s = String(value);
  if (s.includes('"') || s.includes(',') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function main(): void {
  const { dbPath, outPath, seed } = parseArgs();
  const db = new Database(dbPath, { readonly: true });
  db.pragma('query_only = ON');
  const rng = mulberry32(seed);

  const seen = new Set<string>();
  const collected: Array<Row & { stratum: string }> = [];

  for (const stratum of STRATA) {
    // Pull all candidates for this stratum, then sample N without replacement.
    const candidates = db.prepare(stratum.sql).all() as Row[];
    // Filter out tweets already taken by an earlier stratum (avoid duplicates)
    const fresh = candidates.filter(c => !seen.has(c.id));
    if (fresh.length === 0) {
      console.warn(`[qa] WARNING: no candidates left for stratum ${stratum.name}`);
      continue;
    }
    // Fisher-Yates shuffle deterministically with seeded RNG, then slice
    const shuffled = [...fresh];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    const sample = shuffled.slice(0, stratum.count);
    for (const row of sample) {
      seen.add(row.id);
      collected.push({ ...row, stratum: stratum.name });
    }
    console.error(
      `[qa] stratum ${stratum.name}: ${sample.length} tweets ` +
        `(from ${fresh.length} candidates)`,
    );
  }

  // Write CSV
  const header = [
    'tweet_id',
    'stratum',
    'author_handle',
    'credibility_tag',
    'created_at',
    'text',
    'current_sentiment',
    'current_confidence',
    'current_themes',
    'expected_sentiment',
    'expected_themes',
    'notes',
  ];
  const lines: string[] = [header.join(',')];
  for (const r of collected) {
    lines.push(
      [
        r.id,
        r.stratum,
        r.author_handle,
        r.credibility_tag ?? '',
        r.created_at,
        r.text,
        r.current_sentiment,
        r.current_confidence,
        r.current_themes ?? '',
        '', // expected_sentiment — to fill manually
        '', // expected_themes — to fill manually
        '', // notes
      ]
        .map(csvEscape)
        .join(','),
    );
  }

  writeFileSync(outPath, lines.join('\n') + '\n');
  console.error(`\n[qa] Wrote ${collected.length} tweets to ${outPath}`);
  console.error('[qa] Next step: open the CSV and fill expected_sentiment + expected_themes manually.');
  console.error('[qa] Canonical themes for expected_themes (comma-separated, may be empty):');
  console.error(
    '[qa]   semis, ai_infra, china_asia, earnings, fixed_income, energy,',
  );
  console.error(
    '[qa]   supply_chain, geopolitics, software, macro, consumer, options,',
  );
  console.error(
    '[qa]   defense, crypto, autos, trade_policy, regulation',
  );

  db.close();
}

try {
  main();
} catch (err) {
  console.error('[qa] Fatal:', err);
  exit(1);
}
