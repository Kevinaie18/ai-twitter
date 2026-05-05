// Phase 1 — Replay Haiku enrichment on the QA dataset (or any tweet ID list)
// WITHOUT touching the production DB.
//
// Reads tweets from data/intel.db (read-only) using the IDs listed in the
// QA CSV (or any text file with one tweet_id per line), runs the current
// ENRICHMENT_SYSTEM prompt against Haiku via OpenRouter, and writes one row
// per tweet to qa/replay_<timestamp>.csv. Cost is printed at the end.
//
// Usage:
//   OPENROUTER_API_KEY=sk-... npx tsx scripts/replay_enrichment.ts \
//     --db data/intel.db \
//     --ids qa/sentiment_v1.csv \
//     --out qa/replay_$(date +%s).csv \
//     --batch-size 10
//
// The --ids file can be either:
//   - a CSV with a tweet_id column (header row required), or
//   - a plain text file with one tweet_id per line
//
// Safety: this script does NOT write to data/intel.db. It opens read-only.

import Database from 'better-sqlite3';
import { readFileSync, writeFileSync } from 'node:fs';
import { argv, env, exit } from 'node:process';
import { ENRICHMENT_SYSTEM } from '../src/prompts.js';
import { getOpenRouterClient } from '../src/client.js';

interface Args {
  dbPath: string;
  idsPath: string;
  outPath: string;
  batchSize: number;
  model: string;
}

function parseArgs(): Args {
  const args = argv.slice(2);
  let dbPath = 'data/intel.db';
  let idsPath = 'qa/sentiment_v1.csv';
  let outPath = `qa/replay_${Date.now()}.csv`;
  let batchSize = 10;
  let model = 'anthropic/claude-haiku-4.5';
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--db' && args[i + 1]) {
      dbPath = args[++i];
    } else if (args[i] === '--ids' && args[i + 1]) {
      idsPath = args[++i];
    } else if (args[i] === '--out' && args[i + 1]) {
      outPath = args[++i];
    } else if (args[i] === '--batch-size' && args[i + 1]) {
      batchSize = parseInt(args[++i], 10);
    } else if (args[i] === '--model' && args[i + 1]) {
      model = args[++i];
    }
  }
  return { dbPath, idsPath, outPath, batchSize, model };
}

function readTweetIds(idsPath: string): string[] {
  const raw = readFileSync(idsPath, 'utf8');
  if (!raw.trim()) return [];

  // Detect CSV: first non-empty content includes a tweet_id header
  // before the first newline OR the file is multi-line CSV with quoted
  // text columns containing embedded newlines.
  const firstLineEnd = raw.indexOf('\n');
  const firstLine = (firstLineEnd === -1 ? raw : raw.slice(0, firstLineEnd))
    .toLowerCase();
  if (firstLine.includes('tweet_id')) {
    const rows = parseCsv(raw);
    return rows
      .map(r => r.tweet_id ?? '')
      .filter(id => id.length > 0);
  }
  // Plain text: one ID per line
  return raw
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l.length > 0);
}

// Full CSV parser that correctly handles multi-line quoted fields, escaped
// quotes ("") and embedded commas. The previous line-based parser broke on
// the QA CSV because tweet text often contains literal newlines, which made
// it count text fragments as bogus "tweet_id" rows.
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
      } else if (ch !== '\r') {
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
  return rows.slice(1).filter(r => r.length > 1).map(r => {
    const o: Record<string, string> = {};
    for (let i = 0; i < header.length; i++) o[header[i]] = r[i] ?? '';
    return o;
  });
}

function csvEscape(value: unknown): string {
  if (value === null || value === undefined) return '';
  const s = String(value);
  if (s.includes('"') || s.includes(',') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

interface DbTweet {
  id: string;
  author_handle: string;
  text: string;
  created_at: string;
  current_sentiment: string | null;
  current_confidence: number | null;
  current_themes: string | null;
}

interface HaikuTweetResult {
  tweet_id: string;
  entities: {
    tickers: string[];
    countries: string[];
    people: string[];
    topics: string[];
  };
  topic_description?: string;
  themes: string[];
  sentiment: 'bullish' | 'bearish' | 'neutral';
  sentiment_confidence: number;
  sentiment_reasoning?: string;
  summary: string;
}

interface HaikuBatchResponse {
  tweets: HaikuTweetResult[];
}

// Pricing (USD per 1M tokens) — kept identical to enrichment.ts so cost
// numbers are comparable to production accounting.
const HAIKU_INPUT_COST_PER_M = 1.0;
const HAIKU_OUTPUT_COST_PER_M = 5.0;

async function callHaiku(
  apiKey: string,
  tweets: DbTweet[],
  model: string,
): Promise<{ result: HaikuBatchResponse; inputTokens: number; outputTokens: number }> {
  const client = getOpenRouterClient(apiKey);
  const payload = tweets.map(t => ({
    tweet_id: t.id,
    author: `@${t.author_handle}`,
    text: t.text,
    created_at: t.created_at,
  }));
  const response = await client.chat.send({
    model,
    maxTokens: 8192,
    messages: [
      { role: 'system' as const, content: ENRICHMENT_SYSTEM },
      {
        role: 'user' as const,
        content:
          `Analyze the following ${tweets.length} tweet(s) and return structured JSON:\n\n` +
          JSON.stringify(payload, null, 2),
      },
    ],
  });
  const text = response.choices?.[0]?.message?.content;
  if (!text || typeof text !== 'string') {
    throw new Error('Haiku returned no text content');
  }
  let jsonStr = text.trim();
  const fence = jsonStr.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) jsonStr = fence[1].trim();
  const parsed = JSON.parse(jsonStr) as HaikuBatchResponse;
  return {
    result: parsed,
    inputTokens: (response.usage as any)?.prompt_tokens ?? 0,
    outputTokens: (response.usage as any)?.completion_tokens ?? 0,
  };
}

async function main(): Promise<void> {
  const { dbPath, idsPath, outPath, batchSize, model } = parseArgs();
  const apiKey = env.OPENROUTER_API_KEY;
  if (!apiKey) {
    console.error('Missing OPENROUTER_API_KEY env var.');
    exit(1);
  }

  const ids = readTweetIds(idsPath);
  console.error(`[replay] Loaded ${ids.length} tweet IDs from ${idsPath}`);
  console.error(`[replay] Using model: ${model}`);
  if (ids.length === 0) {
    console.error('[replay] No IDs to replay — exiting.');
    return;
  }

  const db = new Database(dbPath, { readonly: true });
  db.pragma('query_only = ON');

  // Fetch all tweets in one shot — IDs are unique, batch select is cheap
  const placeholders = ids.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT t.id, t.author_handle, t.text, t.created_at,
              e.sentiment AS current_sentiment,
              ROUND(e.sentiment_confidence, 2) AS current_confidence,
              (SELECT GROUP_CONCAT(theme, ',') FROM tweet_themes WHERE tweet_id=t.id) AS current_themes
       FROM tweets t
       LEFT JOIN enrichments e ON e.tweet_id=t.id
       WHERE t.id IN (${placeholders})`,
    )
    .all(...ids) as DbTweet[];

  const byId = new Map<string, DbTweet>();
  for (const r of rows) byId.set(r.id, r);
  const tweets = ids
    .map(id => byId.get(id))
    .filter((t): t is DbTweet => t !== undefined);
  if (tweets.length !== ids.length) {
    console.error(
      `[replay] WARNING: ${ids.length - tweets.length} IDs not found in DB`,
    );
  }

  // Output CSV
  const header = [
    'tweet_id',
    'author_handle',
    'text',
    'current_sentiment',
    'current_confidence',
    'current_themes',
    'replay_sentiment',
    'replay_confidence',
    'replay_themes',
    'replay_topic_description',
    'replay_tickers',
    'replay_summary',
    'replay_reasoning',
    'replay_error',
  ];
  const csvLines: string[] = [header.join(',')];

  let totalIn = 0;
  let totalOut = 0;
  let processed = 0;
  let failed = 0;

  // Process in small batches to mirror production batch-25 path but smaller
  // for QA so a single 8K-token cap doesn't truncate.
  for (let i = 0; i < tweets.length; i += batchSize) {
    const batch = tweets.slice(i, i + batchSize);
    const batchNum = Math.floor(i / batchSize) + 1;
    const totalBatches = Math.ceil(tweets.length / batchSize);
    process.stderr.write(
      `[replay] Batch ${batchNum}/${totalBatches} (${batch.length} tweets)... `,
    );
    try {
      const { result, inputTokens, outputTokens } = await callHaiku(apiKey, batch, model);
      totalIn += inputTokens;
      totalOut += outputTokens;
      const map = new Map<string, HaikuTweetResult>();
      for (const r of result.tweets) map.set(r.tweet_id, r);

      for (const tw of batch) {
        const r = map.get(tw.id);
        if (!r) {
          csvLines.push(
            [
              tw.id,
              tw.author_handle,
              tw.text,
              tw.current_sentiment ?? '',
              tw.current_confidence ?? '',
              tw.current_themes ?? '',
              '',
              '',
              '',
              '',
              '',
              '',
              '',
              'no_result_in_batch',
            ]
              .map(csvEscape)
              .join(','),
          );
          failed++;
          continue;
        }
        csvLines.push(
          [
            tw.id,
            tw.author_handle,
            tw.text,
            tw.current_sentiment ?? '',
            tw.current_confidence ?? '',
            tw.current_themes ?? '',
            r.sentiment,
            Number(r.sentiment_confidence?.toFixed?.(2) ?? r.sentiment_confidence),
            (r.themes ?? []).join('|'),
            r.topic_description ?? '',
            (r.entities?.tickers ?? []).join('|'),
            r.summary ?? '',
            r.sentiment_reasoning ?? '',
            '',
          ]
            .map(csvEscape)
            .join(','),
        );
        processed++;
      }
      process.stderr.write(`ok (in=${inputTokens} out=${outputTokens})\n`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`FAILED: ${msg}\n`);
      for (const tw of batch) {
        csvLines.push(
          [
            tw.id,
            tw.author_handle,
            tw.text,
            tw.current_sentiment ?? '',
            tw.current_confidence ?? '',
            tw.current_themes ?? '',
            '',
            '',
            '',
            '',
            '',
            '',
            '',
            msg,
          ]
            .map(csvEscape)
            .join(','),
        );
        failed++;
      }
    }
  }

  writeFileSync(outPath, csvLines.join('\n') + '\n');
  const cost =
    (totalIn / 1_000_000) * HAIKU_INPUT_COST_PER_M +
    (totalOut / 1_000_000) * HAIKU_OUTPUT_COST_PER_M;
  console.error(
    `\n[replay] Done. processed=${processed} failed=${failed}\n` +
      `[replay] tokens: in=${totalIn} out=${totalOut} | est_cost=$${cost.toFixed(4)}\n` +
      `[replay] Wrote ${outPath}`,
  );

  db.close();
}

main().catch(err => {
  console.error('[replay] Fatal:', err);
  exit(1);
});
