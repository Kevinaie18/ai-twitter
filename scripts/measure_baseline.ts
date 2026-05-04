// Phase 0 baseline metrics for the Twitter Intel Digest repair plan.
//
// Reads data/intel.db (or whatever path is passed as first arg) and prints
// the metrics that downstream phases will try to improve. The output is
// designed to be diffable: same script run after Phase 1 / 3 / 4 should
// produce a clearly comparable report.
//
// Usage:
//   npx tsx scripts/measure_baseline.ts [path-to-db] [--out qa/baseline_<ts>.md]
//
// Default DB path: data/intel.db
// Default output:  prints to stdout; pass --out to also write a markdown file.

import Database from 'better-sqlite3';
import { writeFileSync } from 'node:fs';
import { argv, exit } from 'node:process';

interface Args {
  dbPath: string;
  outPath: string | null;
}

function parseArgs(): Args {
  const args = argv.slice(2);
  let dbPath = 'data/intel.db';
  let outPath: string | null = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--out' && args[i + 1]) {
      outPath = args[i + 1];
      i++;
    } else if (!args[i].startsWith('--')) {
      dbPath = args[i];
    }
  }
  return { dbPath, outPath };
}

function pct(n: number, total: number): string {
  if (total === 0) return '0%';
  return `${Math.round((100 * n) / total)}%`;
}

function fmtTable(rows: Array<Record<string, string | number>>): string {
  if (rows.length === 0) return '_(empty)_\n';
  const cols = Object.keys(rows[0]);
  const widths = cols.map(c =>
    Math.max(c.length, ...rows.map(r => String(r[c]).length)),
  );
  const header = '| ' + cols.map((c, i) => c.padEnd(widths[i])).join(' | ') + ' |';
  const sep = '|' + widths.map(w => '-'.repeat(w + 2)).join('|') + '|';
  const body = rows
    .map(
      r =>
        '| ' +
        cols.map((c, i) => String(r[c]).padEnd(widths[i])).join(' | ') +
        ' |',
    )
    .join('\n');
  return `${header}\n${sep}\n${body}\n`;
}

function main(): void {
  const { dbPath, outPath } = parseArgs();
  const db = new Database(dbPath, { readonly: true });
  db.pragma('query_only = ON');

  const sections: string[] = [];
  const ts = new Date().toISOString();

  sections.push(`# Baseline metrics — ${ts}`);
  sections.push(`Source DB: \`${dbPath}\`\n`);

  // ── Volume + range ───────────────────────────────────────────────────────
  const totals = db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM tweets)            AS tweets,
         (SELECT COUNT(DISTINCT author_id) FROM tweets) AS accounts,
         (SELECT COUNT(*) FROM enrichments WHERE status='complete') AS enriched,
         (SELECT COUNT(*) FROM tweet_themes)      AS theme_assignments,
         (SELECT COUNT(*) FROM tweet_entities WHERE entity_type='ticker') AS ticker_mentions,
         (SELECT COUNT(*) FROM consensus_snapshots) AS consensus_snaps,
         (SELECT COUNT(*) FROM digest_snapshots)  AS digest_snaps,
         (SELECT COUNT(*) FROM directional_calls) AS calls,
         (SELECT COUNT(*) FROM prices)            AS prices`,
    )
    .get() as Record<string, number>;
  sections.push('## Volume\n');
  sections.push(fmtTable([totals]));

  // ── Temporal coverage (parsing Twitter's "Wed Nov 26 ... 2025" format) ──
  const monthly = db
    .prepare(
      `SELECT substr(created_at, 27, 4) || '-' ||
         CASE substr(created_at, 5, 3)
           WHEN 'Jan' THEN '01' WHEN 'Feb' THEN '02' WHEN 'Mar' THEN '03'
           WHEN 'Apr' THEN '04' WHEN 'May' THEN '05' WHEN 'Jun' THEN '06'
           WHEN 'Jul' THEN '07' WHEN 'Aug' THEN '08' WHEN 'Sep' THEN '09'
           WHEN 'Oct' THEN '10' WHEN 'Nov' THEN '11' WHEN 'Dec' THEN '12'
         END AS year_month,
         COUNT(*) AS tweets
       FROM tweets GROUP BY year_month ORDER BY year_month`,
    )
    .all() as Array<Record<string, string | number>>;
  sections.push('## Temporal coverage\n');
  sections.push(fmtTable(monthly));

  // ── Sentiment x confidence distribution (the single most important diag) ─
  const sentConf = db
    .prepare(
      `SELECT
         sentiment,
         CASE
           WHEN sentiment_confidence < 0.3 THEN '[0.0-0.3)'
           WHEN sentiment_confidence < 0.5 THEN '[0.3-0.5)'
           WHEN sentiment_confidence < 0.7 THEN '[0.5-0.7)'
           WHEN sentiment_confidence < 0.9 THEN '[0.7-0.9)'
           ELSE '[0.9-1.0]'
         END AS bucket,
         COUNT(*) AS n
       FROM enrichments
       WHERE status='complete'
       GROUP BY sentiment, bucket
       ORDER BY sentiment, bucket`,
    )
    .all() as Array<Record<string, string | number>>;
  sections.push('## Sentiment x confidence (target: ≤20% of any class in [0.3-0.5))\n');
  sections.push(fmtTable(sentConf));

  // ── Headline sentiment indicators ────────────────────────────────────────
  const sentSummary = db
    .prepare(
      `SELECT sentiment, COUNT(*) AS n,
              ROUND(AVG(sentiment_confidence), 3) AS avg_conf,
              SUM(CASE WHEN sentiment_confidence < 0.5 THEN 1 ELSE 0 END) AS low_conf
       FROM enrichments WHERE status='complete'
       GROUP BY sentiment ORDER BY n DESC`,
    )
    .all() as Array<{ sentiment: string; n: number; avg_conf: number; low_conf: number }>;
  const sentTotals = sentSummary.reduce((s, r) => s + r.n, 0);
  sections.push('## Sentiment summary\n');
  sections.push(
    fmtTable(
      sentSummary.map(r => ({
        sentiment: r.sentiment,
        count: r.n,
        share: pct(r.n, sentTotals),
        avg_conf: r.avg_conf,
        low_conf_share: pct(r.low_conf, r.n),
      })),
    ),
  );

  // ── Theme coverage ───────────────────────────────────────────────────────
  const themeCov = db
    .prepare(
      `SELECT
         CASE WHEN tt.tweet_id IS NULL THEN 'no_theme' ELSE 'has_theme' END AS state,
         COUNT(DISTINCT t.id) AS tweets
       FROM tweets t LEFT JOIN tweet_themes tt ON tt.tweet_id = t.id
       GROUP BY state`,
    )
    .all() as Array<{ state: string; tweets: number }>;
  const themeTotal = themeCov.reduce((s, r) => s + r.tweets, 0);
  sections.push('## Theme coverage (target: ≤20% no_theme)\n');
  sections.push(
    fmtTable(themeCov.map(r => ({ ...r, share: pct(r.tweets, themeTotal) }))),
  );

  // Unclassified count (tweets tagged 'unclassified' specifically)
  const unclass = db
    .prepare(
      `SELECT COUNT(DISTINCT tweet_id) AS n FROM tweet_themes WHERE theme='unclassified'`,
    )
    .get() as { n: number };
  sections.push(`Unclassified (theme='unclassified'): **${unclass.n}** tweets\n`);

  // ── Per-account sentiment skew ───────────────────────────────────────────
  const perAccount = db
    .prepare(
      `SELECT a.author_handle, a.credibility_tag, a.follower_count,
              SUM(CASE WHEN e.sentiment='bullish' THEN 1 ELSE 0 END) AS bull,
              SUM(CASE WHEN e.sentiment='bearish' THEN 1 ELSE 0 END) AS bear,
              SUM(CASE WHEN e.sentiment='neutral' THEN 1 ELSE 0 END) AS neut,
              ROUND(AVG(e.sentiment_confidence), 2) AS avg_conf,
              COUNT(*) AS total
       FROM tweets t
       JOIN enrichments e ON e.tweet_id = t.id
       JOIN accounts a ON a.author_id = t.author_id
       WHERE e.status='complete'
       GROUP BY t.author_id
       ORDER BY total DESC`,
    )
    .all() as Array<Record<string, string | number>>;
  sections.push('## Per-account sentiment\n');
  sections.push(
    fmtTable(
      perAccount.map((r: any) => ({
        ...r,
        pct_neut: pct(r.neut, r.total),
      })),
    ),
  );

  // ── Top tickers by bull/bear ratio ───────────────────────────────────────
  const topTickers = db
    .prepare(
      `SELECT te.entity_value AS ticker,
              COUNT(*) AS mentions,
              COUNT(DISTINCT t.author_id) AS authors,
              SUM(CASE WHEN e.sentiment='bullish' THEN 1 ELSE 0 END) AS bull,
              SUM(CASE WHEN e.sentiment='bearish' THEN 1 ELSE 0 END) AS bear,
              SUM(CASE WHEN e.sentiment='neutral' THEN 1 ELSE 0 END) AS neut
       FROM tweet_entities te
       JOIN tweets t ON t.id = te.tweet_id
       JOIN enrichments e ON e.tweet_id = te.tweet_id
       WHERE te.entity_type='ticker' AND e.status='complete'
       GROUP BY te.entity_value
       HAVING COUNT(*) >= 30
       ORDER BY mentions DESC
       LIMIT 25`,
    )
    .all() as Array<{
      ticker: string;
      mentions: number;
      authors: number;
      bull: number;
      bear: number;
      neut: number;
    }>;
  sections.push('## Top tickers (≥30 mentions)\n');
  sections.push(
    fmtTable(
      topTickers.map(r => ({
        ticker: r.ticker,
        mentions: r.mentions,
        authors: r.authors,
        bull: r.bull,
        bear: r.bear,
        neut: r.neut,
        bull_bear_ratio:
          r.bear === 0 ? 'inf' : Number((r.bull / r.bear).toFixed(2)),
      })),
    ),
  );

  // ── Latest consensus snapshot batch (signal of how broken the consensus is) ──
  const latestSnapshotAt = db
    .prepare(`SELECT MAX(snapshot_at) AS at FROM consensus_snapshots`)
    .get() as { at: string | null };
  if (latestSnapshotAt.at) {
    const latestConsensus = db
      .prepare(
        `SELECT theme, total_accounts, bullish_count, bearish_count, neutral_count,
                consensus_pct, consensus_direction
         FROM consensus_snapshots
         WHERE snapshot_at = ?
         ORDER BY total_accounts DESC, consensus_pct DESC`,
      )
      .all(latestSnapshotAt.at) as Array<Record<string, string | number>>;
    sections.push(`## Latest consensus snapshot batch (\`${latestSnapshotAt.at}\`)\n`);
    sections.push(fmtTable(latestConsensus));
  } else {
    sections.push('## Latest consensus snapshot batch\n_(no snapshots in DB)_\n');
  }

  // ── Sentinel red-flag samples (high-conf bearish that are probably wrong) ──
  const suspectBearish = db
    .prepare(
      `SELECT t.author_handle, substr(t.text, 1, 120) AS text,
              ROUND(e.sentiment_confidence, 2) AS conf
       FROM tweets t JOIN enrichments e ON e.tweet_id = t.id
       WHERE e.sentiment='bearish' AND e.sentiment_confidence >= 0.7
         AND (t.text LIKE '%I''m long%' OR t.text LIKE '%I am long%'
              OR t.text LIKE '%I''ve initiated%' OR t.text LIKE '%I initiated%'
              OR t.text LIKE '%I bought%' OR t.text LIKE '%adding to%')
       ORDER BY e.sentiment_confidence DESC
       LIMIT 10`,
    )
    .all() as Array<Record<string, string | number>>;
  sections.push(
    '## Red-flag: high-conf "bearish" tweets that contain bullish position language\n',
  );
  sections.push(fmtTable(suspectBearish));

  const output = sections.join('\n');
  console.log(output);
  if (outPath) {
    writeFileSync(outPath, output);
    console.error(`\n[baseline] Report written to ${outPath}`);
  }

  db.close();
}

try {
  main();
} catch (err) {
  console.error('[baseline] Fatal:', err);
  exit(1);
}
