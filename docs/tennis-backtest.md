# Tennis backtest: first baselines

Research artifact for the tennis prediction stage. Nothing here serves the
live site. Data: Jeff Sackmann / Tennis Abstract tour-level singles archives
(via the Aneeshers/tennis-sackmann-archive mirror; original GitHub repos now
404). Licence CC BY-NC-SA 4.0: internal research use only, nothing republished.
All figures carry their sample size and the exact window they cover.

## ATP (out-of-sample 2026-01-04 to 2026-05-25)

- Higher tour rank wins: 63.8% (N=1410, 95% interval 61.3% to 66.3%)
- Overall Elo favourite: 64.4% (N=1449, 95% interval 61.9% to 66.8%)
- Surface-blend Elo favourite (60/40): 64.7% (N=1449, 95% interval 62.2% to 67.1%)
- Elo favourite takes set 1: 62.2% (N=1401, 95% interval 59.6% to 64.7%)
- Surface-blend Elo, match winner, by surface: Clay 65.0% (N=682), Grass 25.0% (N=4), Hard 64.6% (N=763)
- Best-of-3 total games over 21.5: 49.9% (N=1147, 95% interval 47.0% to 52.8%)
- Best-of-3 total games over 22.5: 42.1% (N=1147, 95% interval 39.3% to 45.0%)
- Total games median 21 (N=1147 completed best-of-3)

## WTA (out-of-sample 2026-01-04 to 2026-05-25)

- Higher tour rank wins: 63.3% (N=1271, 95% interval 60.6% to 65.9%)
- Overall Elo favourite: 65.1% (N=1273, 95% interval 62.5% to 67.7%)
- Surface-blend Elo favourite (60/40): 65.4% (N=1273, 95% interval 62.8% to 68.0%)
- Elo favourite takes set 1: 62.7% (N=1251, 95% interval 60.0% to 65.3%)
- Surface-blend Elo, match winner, by surface: Clay 65.1% (N=538), Hard 65.7% (N=735)
- Best-of-3 total games over 21.5: 42.1% (N=1251, 95% interval 39.4% to 44.9%)
- Best-of-3 total games over 22.5: 36.9% (N=1251, 95% interval 34.3% to 39.6%)
- Total games median 20 (N=1251 completed best-of-3)

