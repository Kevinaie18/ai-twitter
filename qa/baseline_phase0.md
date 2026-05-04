# Baseline metrics — 2026-05-04T17:37:24.551Z
Source DB: `data/intel.db`

## Volume

| tweets | accounts | enriched | theme_assignments | ticker_mentions | consensus_snaps | digest_snaps | calls | prices |
|--------|----------|----------|-------------------|-----------------|-----------------|--------------|-------|--------|
| 14311  | 11       | 14311    | 14394             | 9842            | 144             | 7            | 0     | 0      |

## Temporal coverage

| year_month | tweets |
|------------|--------|
| 2025-11    | 1428   |
| 2025-12    | 3334   |
| 2026-01    | 3304   |
| 2026-02    | 2932   |
| 2026-03    | 3313   |

## Sentiment x confidence (target: ≤20% of any class in [0.3-0.5))

| sentiment | bucket    | n    |
|-----------|-----------|------|
| bearish   | [0.0-0.3) | 48   |
| bearish   | [0.3-0.5) | 639  |
| bearish   | [0.5-0.7) | 157  |
| bearish   | [0.7-0.9) | 64   |
| bearish   | [0.9-1.0] | 2    |
| bullish   | [0.0-0.3) | 121  |
| bullish   | [0.3-0.5) | 2084 |
| bullish   | [0.5-0.7) | 250  |
| bullish   | [0.7-0.9) | 289  |
| bullish   | [0.9-1.0] | 67   |
| neutral   | [0.0-0.3) | 990  |
| neutral   | [0.3-0.5) | 9187 |
| neutral   | [0.5-0.7) | 409  |
| neutral   | [0.7-0.9) | 4    |

## Sentiment summary

| sentiment | count | share | avg_conf | low_conf_share |
|-----------|-------|-------|----------|----------------|
| neutral   | 10590 | 74%   | 0.38     | 96%            |
| bullish   | 2811  | 20%   | 0.426    | 78%            |
| bearish   | 910   | 6%    | 0.416    | 75%            |

## Theme coverage (target: ≤20% no_theme)

| state     | tweets | share |
|-----------|--------|-------|
| has_theme | 8391   | 59%   |
| no_theme  | 5920   | 41%   |

Unclassified (theme='unclassified'): **145** tweets

## Per-account sentiment

| author_handle   | credibility_tag | follower_count | bull | bear | neut | avg_conf | total | pct_neut |
|-----------------|-----------------|----------------|------|------|------|----------|-------|----------|
| zephyr_z9       | analyst         | 114600         | 354  | 138  | 2648 | 0.36     | 3140  | 84%      |
| StockNews690137 | aggregator      | 1623           | 414  | 253  | 1767 | 0.4      | 2434  | 73%      |
| TheValueist     | analyst         | 17761          | 567  | 86   | 1678 | 0.4      | 2331  | 72%      |
| stevehou        | analyst         | 48475          | 268  | 112  | 1642 | 0.36     | 2022  | 81%      |
| TradexWhisperer | aggregator      | 61493          | 365  | 63   | 666  | 0.41     | 1094  | 61%      |
| jukan05         | analyst         | 78599          | 159  | 66   | 645  | 0.4      | 870   | 74%      |
| moninvestor     | analyst         | 40633          | 276  | 50   | 406  | 0.43     | 732   | 55%      |
| aleabitoreddit  | analyst         | 124645         | 173  | 75   | 306  | 0.44     | 554   | 55%      |
| crux_capital_   | analyst         | 21453          | 116  | 41   | 312  | 0.42     | 469   | 67%      |
| citrini         | analyst         | 199637         | 74   | 19   | 267  | 0.39     | 360   | 74%      |
| packyM          | analyst         | 222660         | 45   | 7    | 253  | 0.39     | 305   | 83%      |

## Top tickers (≥30 mentions)

| ticker | mentions | authors | bull | bear | neut | bull_bear_ratio |
|--------|----------|---------|------|------|------|-----------------|
| $MU    | 925      | 8       | 292  | 60   | 573  | 4.87            |
| $NVDA  | 768      | 9       | 173  | 35   | 560  | 4.94            |
| $LITE  | 482      | 5       | 128  | 21   | 333  | 6.1             |
| $SNDK  | 446      | 7       | 115  | 26   | 305  | 4.42            |
| $IREN  | 311      | 5       | 110  | 22   | 179  | 5               |
| $COHR  | 226      | 4       | 68   | 15   | 143  | 4.53            |
| $AAOI  | 183      | 5       | 58   | 9    | 116  | 6.44            |
| $GOOGL | 182      | 10      | 41   | 3    | 138  | 13.67           |
| $NBIS  | 174      | 7       | 58   | 15   | 101  | 3.87            |
| $SPY   | 156      | 6       | 46   | 16   | 94   | 2.88            |
| $PLTR  | 155      | 6       | 52   | 12   | 91   | 4.33            |
| $AXTI  | 148      | 5       | 35   | 14   | 99   | 2.5             |
| $HIMS  | 147      | 3       | 66   | 7    | 74   | 9.43            |
| $TSM   | 134      | 7       | 39   | 10   | 85   | 3.9             |
| $ONDS  | 126      | 4       | 53   | 6    | 67   | 8.83            |
| $POET  | 116      | 4       | 31   | 13   | 72   | 2.38            |
| $EWY   | 112      | 3       | 26   | 8    | 78   | 3.25            |
| $META  | 107      | 6       | 24   | 4    | 79   | 6               |
| $CIFR  | 103      | 4       | 36   | 7    | 60   | 5.14            |
| $AVGO  | 102      | 6       | 24   | 3    | 75   | 8               |
| $MSFT  | 101      | 6       | 17   | 3    | 81   | 5.67            |
| $TSLA  | 97       | 7       | 16   | 6    | 75   | 2.67            |
| $AMZN  | 95       | 6       | 19   | 2    | 74   | 9.5             |
| $VERI  | 92       | 1       | 40   | 5    | 47   | 8               |
| $CRWV  | 91       | 5       | 25   | 7    | 59   | 3.57            |

## Latest consensus snapshot batch (`2026-03-27T18:00:02.035Z`)

| theme        | total_accounts | bullish_count | bearish_count | neutral_count | consensus_pct | consensus_direction |
|--------------|----------------|---------------|---------------|---------------|---------------|---------------------|
| unclassified | 11             | 0             | 0             | 11            | 100           | neutral             |

## Red-flag: high-conf "bearish" tweets that contain bullish position language

| author_handle   | text                                                                                                                     | conf |
|-----------------|--------------------------------------------------------------------------------------------------------------------------|------|
| aleabitoreddit  | I've initiated a position in $VLN ($155M MC).

This one is wild.

Valens is a AI semi for self-driving cars and robotics | 0.88 |
| StockNews690137 | $VERI AI virtual event next Monday, 10% of the float is sold short, I am long the stock.

During the event, Chairman and | 0.88 |
