# Runbook — Phase 0 + Phase 1 (sentiment repair)

This is the operational checklist for the first two phases of the repair
plan. Each step lists what runs, the expected output, and the gate before
moving on.

Working dir: project root (`/home/user/ai-twitter` in the sandbox).

## Prerequisites

Set these env vars before any script that hits the LLM:

```
OPENROUTER_API_KEY=sk-or-v1-...
```

The QA scripts that only read the DB do NOT need an API key.

## Phase 0 — Setup, baseline, QA dataset

### 0.1 Restore the DB

The compressed DB lives in master at `intel-twitter-db.sqlite3.gz`.
Restore it into `data/`:

```bash
mkdir -p data qa
git show origin/master:intel-twitter-db.sqlite3.gz | gunzip -c > data/intel.db
cp data/intel.db data/intel.snapshot.db
chmod 444 data/intel.snapshot.db   # immutable reference
```

`intel.snapshot.db` is the read-only baseline — keep it untouched. Every
"before vs after" comparison in later phases reads from it.

### 0.2 Capture baseline metrics

```bash
npx tsx scripts/measure_baseline.ts data/intel.db --out qa/baseline_phase0.md
```

This writes `qa/baseline_phase0.md`. The report includes:

- volume + temporal coverage
- sentiment × confidence distribution
- per-account sentiment skew
- top tickers with bull / bear / neut counts
- the most recent consensus snapshot batch
- a sentinel red-flag list of "high-conf bearish tweets" containing
  bullish position language (the smoking gun for the v2 prompt bug)

Re-run the same script after Phase 1 against `data/intel.db` once
re-enrichment has been done — diffing the two reports is the easiest
way to see whether the prompt fix landed.

### 0.3 Generate the QA dataset

```bash
npx tsx scripts/build_qa_dataset.ts \
  --db data/intel.db \
  --out qa/sentiment_v1.csv \
  --seed 42
```

Outputs `qa/sentiment_v1.csv` with 200 stratified tweets. Strata:

| stratum            | n   | rationale                                  |
|--------------------|-----|--------------------------------------------|
| neutral_low_conf   | 50  | the dominant failure mode (96% of neutrals)|
| neutral_high_conf  | 30  | sanity-check the "real" neutrals           |
| bullish_high_conf  | 30  | regression check — we want these stable    |
| bearish_high_conf  | 20  | the false-bearish bug surface              |
| no_theme           | 30  | context-loss bug surface                   |
| aggregators        | 20  | confirms aggregator handling               |
| analysts_only      | 20  | confirms analyst handling                  |

The `--seed 42` makes the sample reproducible; if you ever rebuild the
dataset, use the same seed (or bump it and document why).

### 0.4 Manual labelling (BLOCKING — there is no shortcut)

Open `qa/sentiment_v1.csv` (Excel, Numbers, or any CSV editor) and fill
in two columns for every row:

#### `expected_sentiment` — pick ONE of four values

| value       | use when…                                                     |
|-------------|---------------------------------------------------------------|
| `bullish`   | author thinks the named subject goes up                       |
| `bearish`   | author thinks the named subject goes down                     |
| `neutral`   | author DELIBERATELY took a balanced stance — earnings preview, "pros and cons", "watching this level". Author has content but won't commit. |
| `no_signal` | author took NO stance at all — bare retweet of a news headline, fragment reply, single-word reaction, link-only tweet, "looks nice", "interesting", "lol", image-only post |

The `no_signal` class was added in v3.1 of the prompt because the
original 3-class scheme forced retweets and content-free fragments into
"neutral", inflating the neutral share to 74% and polluting downstream
consensus. Expect 30-50% of the QA dataset to land in `no_signal`. Do
not be afraid to use it.

Three boundaries to memorise:

- **neutral vs no_signal**: neutral has CONTENT (a balanced thesis, a
  framing, a question worth asking). no_signal has no content.
- **neutral vs uncertain**: if you can't decode whether the author is
  bullish or bearish but they clearly took a stance, the answer is
  bullish/bearish — NOT neutral.
- **no_signal vs low-confidence directional**: if the tweet carries
  content but the direction is unclear, that's bullish/bearish at low
  confidence, not no_signal.

#### `expected_themes` — comma-separated, may be empty

Allowed values:

```
semis, ai_infra, china_asia, earnings, fixed_income, energy,
supply_chain, geopolitics, software, macro, consumer, options,
defense, crypto, autos, trade_policy, regulation
```

Leave empty for non-financial tweets and for most `no_signal` rows.

Optionally fill `notes` for cases where you hesitated — useful when
auditing scoring later.

Time budget: ~2-3h for 200 tweets. Do not skip. The whole repair plan
is gated on this dataset.

## Phase 1 — Sentiment prompt fix

### 1.1 Prompt change (already landed)

The new `ENRICHMENT_SYSTEM` is in `src/prompts.ts`. Diff vs v2:

- worked-examples block at the top of the prompt covering the actual
  failure modes from `data/intel.db`
- a stricter confidence calibration grid with language anchors
- a self-check pass that forces the model to flip neutral → directional
  when ticker + position/price language is present
- v3.1: a fourth sentiment class `no_signal` for content-free tweets
  (bare RTs, news relays, fragments). The prod DB still stores three
  classes: `enrichment.ts` collapses `no_signal` to `neutral` with a
  sentinel `confidence=0.15` that lets later phases filter these tweets
  out of consensus voting via `WHERE sentiment='neutral' AND
  sentiment_confidence < 0.2`.

### 1.2 Replay against the QA set (no DB write)

```bash
OPENROUTER_API_KEY=sk-or-v1-... \
npx tsx scripts/replay_enrichment.ts \
  --db data/intel.db \
  --ids qa/sentiment_v1.csv \
  --out qa/replay_v3_$(date +%s).csv \
  --batch-size 10
```

This:

- opens `data/intel.db` **read-only** and looks up the 200 tweet texts
- calls Haiku with the new `ENRICHMENT_SYSTEM` in batches of 10
- writes one row per tweet to `qa/replay_v3_<ts>.csv` with both the
  current production labels and the replayed labels side-by-side

Cost estimate: ~$0.02-0.03 for the full 200-tweet replay.
Runtime: ~1-2 minutes (20 batches × ~5s).

### 1.3 Score replay vs labels

```bash
npx tsx scripts/score_qa.ts \
  --labels qa/sentiment_v1.csv \
  --replay qa/replay_v3_<ts>.csv \
  --out qa/score_v3_$(date +%s).md
```

Writes `qa/score_v3_<ts>.md`. The report computes:

- BEFORE confusion matrix (current_sentiment vs expected)
- AFTER confusion matrix (replay_sentiment vs expected)
- per-class precision / recall / F1
- confidence calibration: % of each class with confidence < 0.5
- theme assignment Jaccard + exact-match rate
- per-stratum accuracy delta (where the prompt actually moved the
  needle, and where it didn't)

### 1.4 Acceptance gate

To proceed to Phase 2+, **all** of these must hold (printed at the top
of the score report):

| gate                          | target | meaning                              |
|-------------------------------|--------|--------------------------------------|
| sentiment accuracy            | ≥75%   | overall 4-class agreement            |
| F1 each class                 | ≥0.60  | no class collapses (incl. no_signal) |
| % conf<0.5 each class         | ≤20%   | model not hedging on neutral fallback|

The accuracy gate is held at 75% even with 4 classes (vs 3 before)
because the no_signal class is the easiest of the four to identify
correctly: bare RTs and fragments have unambiguous structural
signatures. Adding it should lift accuracy, not depress it. If after
the 4-class refactor you cannot reach 75%, the bullish/bearish
calibration is what failed — focus iterations there.

If any gate fails:

1. Inspect the confusion matrix and per-stratum delta. Look for the
   class / stratum where you regressed.
2. Sample 10-20 disagreements from `qa/replay_v3_<ts>.csv` (rows where
   `replay_sentiment ≠ expected_sentiment`).
3. Iterate the prompt in `src/prompts.ts` (add a new worked example,
   tighten a calibration anchor, or add a self-check rule that catches
   the missed pattern).
4. Re-run 1.2 and 1.3. Cap at 2-3 iterations. If you still cannot hit
   the gate after 3 tries, escalate: switch the enrichment model from
   Haiku to Sonnet (5× cost but better calibration) by editing
   `enrichment.ts` `model: 'anthropic/claude-haiku-4.5'`. That decision
   is a real cost trade-off — make it consciously, do not do it by
   accident.

### 1.5 Re-enrich the full DB (USER-TRIGGERED, after gate passes)

This is the only step in Phase 1 that mutates production data. It is
NOT auto-run by any of the scripts in this runbook. Run it yourself
after 1.4 passes.

The simplest path uses the existing pipeline. From the project root:

```bash
# Step 1: open the live DB (NOT the snapshot) and reset enrichment status
sqlite3 data/intel.db <<'EOF'
BEGIN;
DELETE FROM consensus_snapshots;
DELETE FROM digest_snapshots;
DELETE FROM directional_calls;
UPDATE enrichments SET status='pending' WHERE status='complete';
DELETE FROM tweet_themes;       -- will be recomputed by enrichment
DELETE FROM tweet_entities;     -- will be recomputed by enrichment
DELETE FROM tweet_embeddings;   -- will be recomputed by enrichment
COMMIT;
EOF

# Step 2: drain the enrichment queue. The simplest invocation is to
# start the service and let the pre-digest pipeline run, but for a
# one-shot batch you can write a tiny driver:
#
#   import { enrichBatch } from './src/enrichment.js';
#   import { loadConfig, loadEnv, getRequiredEnv } from './src/config.js';
#   import { initDb } from './src/db.js';
#   const env = loadEnv();
#   const config = loadConfig();
#   initDb('data/intel.db');
#   const apiKey = getRequiredEnv(env, 'OPENROUTER_API_KEY');
#   for (let i = 0; i < 1000; i++) {
#     const r = await enrichBatch(apiKey, config);
#     if (r.processed === 0 && r.failed === 0) break;
#   }
```

Cost estimate: ~$7 one-shot for 14,311 tweets at the v3 prompt's input
+ output token sizes (the v3 prompt is ~1500 tokens larger than v2 so
input cost goes up modestly per batch).
Runtime: ~30 minutes serially, ~5 minutes if you can run 4 batches
concurrently.

### 1.6 Re-measure baseline

After re-enrichment:

```bash
npx tsx scripts/measure_baseline.ts data/intel.db --out qa/baseline_phase1_post_reenrich.md
diff qa/baseline_phase0.md qa/baseline_phase1_post_reenrich.md | head -200
```

You should see:

- `% conf<0.5` per class drop sharply (target ≤20%)
- per-account `pct_neut` drop on analysts (currently 80%+)
- top tickers' bull / bear ratios become stronger and clearer
- `Red-flag: high-conf bearish ... bullish position language` table
  becomes empty or near-empty

If any of those don't materialise, the re-enrichment did not actually
take effect — check the status column on `enrichments` to confirm rows
were re-processed.

## File map (added in P0+P1)

```
data/
  intel.db                  # active DB (mutable)
  intel.snapshot.db         # immutable reference

qa/
  RUNBOOK.md                # this file
  baseline_phase0.md        # P0 metrics
  sentiment_v1.csv          # 200-tweet QA dataset (labels filled by hand)
  replay_v3_<ts>.csv        # P1 replay output
  score_v3_<ts>.md          # P1 scoring report

scripts/
  measure_baseline.ts       # baseline metrics
  build_qa_dataset.ts       # stratified QA sampling
  replay_enrichment.ts      # Haiku replay (no DB write)
  score_qa.ts               # accuracy + F1 + calibration
```
