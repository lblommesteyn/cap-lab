# Cap Lab

Don't check one NBA trade. See every legal trade, ranked by how realistic it is,
and let a real SMT solver build the multi-team deals nobody else can.

**Live:** https://lblommesteyn.github.io/cap-lab/

- **Trade Explorer.** Pick one or more players and your team. Cap Lab enumerates
  every legal package (up to 4 players out), excludes players who can't be traded
  yet, and ranks the rest by value balance using rest-of-season wins (Cap Lab APM + BPM). Protect players,
  cap the package size, or preview the rules as of a later date.
- **Deal builder (z3).** Lets players move in every direction between up to four
  teams and asks z3 for the fairest legal deal, or proves none exists. The SMT-LIB
  problem is viewable under every result.
- **League Cap Sheet.** Official cap salary (contracts + dead money), apron tiers,
  hard caps, rosters with value and trade-eligibility dates.
- **Trade Machine.** Build a deal yourself. The verdict is a rule tree (matching,
  aggregation, eligibility, hard cap) with concrete fixes when a side is illegal.
- **How it works.** The model, the diagrams, and the limitations.

## Pages

- `index.html`: trade solver (goals: get a player, sell, dump salary, get under a line; views: Teams, List, Map, Detail). Logic in `solver-variants.js` + `goals.js`.
- `machine.html`: Trade Machine (Ledger, Sheet, Gauge, Board). Logic in `tm-variants.js`.
- `classic.html`: League cap sheet and How it works (`app.js`).
- Shared: `nav.js` (top bar on desktop, bottom tab bar on phones), `rg-theme.css`, `mobile.css`, `analytics.js` (PostHog, every event tagged `site: cap-lab`; visit once with `?me=1` to mark your own devices).
- `og.png` is the link preview, rendered from `tools/og.html` with headless Chrome.

## Data

| What | Source | File |
|---|---|---|
| Rosters and salaries | Basketball-Reference | `sources/rosters_2026_27.json` |
| Cap totals, dead money | Spotrac (via reedrosenbacher.com, 4 teams refreshed live) | `sources/cap_adjustments_2026_27.json` |
| Player value | Cap Lab APM (ridge, from court-live play-by-play) averaged with Basketball-Reference BPM; built on the PC by `nba-cap-lint/data/value_build.py` | `sources/value_*.json` |
| Long injuries (override availability) | CBS Sports injury report (read Dec 9, 2026) | `sources/injuries_2026-27.json` |
| NBA person ids (headshots only) | NBA player list | `sources/nba_ids.json` |
| Trade restrictions | Hoops Rumors (Dec 15, Jan 15, special dates) | `sources/rules_2026-27.json` |
| Hard caps | JJNBA tracker (Dec 7, 2026) | `sources/rules_2026-27.json` |

`python3 tools/build_data.py` regenerates `data.js` and prints a match report.

Value is expected rest-of-season wins: wins per game played (rating + 2, times minutes per
game / 48, times 2.7 / 82) times availability (smoothed share of games played) times games he
can play (fewer when `injuries_*.json` lists a long absence). The model's pieces live in
`tools/value_model.py`; `python3 tools/tune_value.py` prints where its two prior strengths come
from. Minutes per game are his minutes on his current team; a new team's rotation isn't modeled.

## Develop and deploy

- `node tests/engine.test.js` runs the engine regression tests.
- `node tests/wins.test.js` checks the wins model: availability, priors, injury override, and the injury range.
- `node tests/differential.test.js 5000` checks the matching search against a brute-force copy of the Lean spec.
- `node tests/z3-agree.test.js 150` checks the z3 encoding against the engine on random real trades (needs z3).
- `node tests/optimizer.test.js 24` checks the deal builder's optimiser against brute force on small made-up
  leagues: true optimum, proven bounds, protected players, required targets, and that a timeout never yields a proof (needs z3).
  With `--wasm` it runs the website's own solver build (`z3-built.wasm`, as the browser does) and also checks real searches against the CLI.
- `./deploy.sh "message"` runs the tests, versions every asset URL (GitHub Pages
  caches for 10 minutes), commits and pushes. Deploy only through this script.

z3 (WebAssembly) needs cross-origin isolation, which `coi-serviceworker.js`
provides on GitHub Pages (COEP credentialless, so NBA headshots still load).
Chrome and Edge.
