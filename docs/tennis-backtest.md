# Tennis backtest: baselines, head-to-head, form, calibration

Research artifact for the tennis prediction stage. Nothing here serves the
live site. Data: Jeff Sackmann / Tennis Abstract tour-level singles archives
(via the Aneeshers/tennis-sackmann-archive mirror; the original GitHub repos
now 404). Licence CC BY-NC-SA 4.0: internal research use only, nothing
republished. Every figure carries its sample size and exact window.

## ATP (out-of-sample 2026-01-04 to 2026-05-25)

- Higher tour rank wins: 63.8% (N=1410, 95% interval 61.3% to 66.3%)
- Overall Elo favourite: 64.4% (N=1449, 95% interval 61.9% to 66.8%)
- Surface-blend Elo favourite (60/40): 64.7% (N=1449, 95% interval 62.2% to 67.1%)
- Head-to-head record (2+ prior meetings): 48.9% (N=360, 95% interval 43.8% to 54.0%)
- Last-10 form (5+ matches each): 51.9% (N=1308, 95% interval 49.2% to 54.6%)
- Elo + form blend (70/30): 65.1% (N=1308, 95% interval 62.5% to 67.7%)
- Elo favourite takes set 1: 62.2% (N=1401, 95% interval 59.6% to 64.7%)
- Surface-blend Elo, match winner, by surface: Clay 65.0% (N=682), Grass 25.0% (N=4), Hard 64.6% (N=763)
- Calibration of Elo favourite probability (bucket: predicted range, actual, N): 50-55%: 49.4% (N=241), 55-60%: 58.1% (N=222), 60-65%: 58.0% (N=193), 65-70%: 64.4% (N=208), 70-75%: 70.6% (N=180), 75-80%: 70.6% (N=153), 80-85%: 80.2% (N=116), 85-90%: 83.1% (N=71), 90-95%: 83.7% (N=43)
- Best-of-3 total games over 21.5: 49.9% (N=1147, 95% interval 47.0% to 52.8%)
- Best-of-3 total games over 22.5: 42.1% (N=1147, 95% interval 39.3% to 45.0%)
- Total games median 21 (N=1147 completed best-of-3)

## WTA (out-of-sample 2026-01-04 to 2026-05-25)

- Higher tour rank wins: 63.3% (N=1271, 95% interval 60.6% to 65.9%)
- Overall Elo favourite: 65.1% (N=1273, 95% interval 62.5% to 67.7%)
- Surface-blend Elo favourite (60/40): 65.4% (N=1273, 95% interval 62.8% to 68.0%)
- Head-to-head record (2+ prior meetings): 47.2% (N=305, 95% interval 41.7% to 52.8%)
- Last-10 form (5+ matches each): 52.1% (N=1207, 95% interval 49.3% to 54.9%)
- Elo + form blend (70/30): 65.0% (N=1207, 95% interval 62.2% to 67.6%)
- Elo favourite takes set 1: 62.7% (N=1251, 95% interval 60.0% to 65.3%)
- Surface-blend Elo, match winner, by surface: Clay 65.1% (N=538), Hard 65.7% (N=735)
- Calibration of Elo favourite probability (bucket: predicted range, actual, N): 50-55%: 45.5% (N=176), 55-60%: 58.5% (N=205), 60-65%: 58.9% (N=180), 65-70%: 65.2% (N=161), 70-75%: 68.6% (N=140), 75-80%: 71.1% (N=159), 80-85%: 79.8% (N=104), 85-90%: 86.4% (N=81), 90-95%: 87.3% (N=55)
- Best-of-3 total games over 21.5: 42.1% (N=1251, 95% interval 39.4% to 44.9%)
- Best-of-3 total games over 22.5: 36.9% (N=1251, 95% interval 34.3% to 39.6%)
- Total games median 20 (N=1251 completed best-of-3)

## Validation gates for tennis prediction markets (proposal)

A market ships only when, on a full out-of-sample season with the mirror
archive refreshed, it clears its gate. In-sample results never count.

- Match winner: beats the surface-blend Elo baseline by at least 1.5 points
  with N of at least 1,000 and the 95% interval of the lift excluding zero.
- Set-1 winner: same rule against the 62% baseline; small margins here are
  expected, so the interval test does the work.
- Games totals: needs calibrated pricing first (predicted over/under rates
  within 2 points of actual across buckets) before any tip; base rates above
  are descriptive only.
- Every published figure keeps its N and window, and thin slices (N under
  200) are never quoted on the site.
- Refresh: rerun this script each time the archive updates; a market that
  stops clearing its gate is retired, not defended.
