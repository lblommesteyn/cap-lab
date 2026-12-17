# Cap Lab

Don't check one NBA trade. See every legal trade, ranked by how realistic it is,
and let a real SMT solver build the multi-team deals nobody else can.

**Live:** https://lblommesteyn.github.io/cap-lab/

- **Trade Explorer.** Pick one or more players and your team. Cap Lab enumerates
  every legal package (up to 4 players out), excludes players who can't be traded
  yet, and ranks the rest by value balance using rest-of-season wins (Cap Lab APM + BPM). Protect players,
  cap the package size, or preview the rules as of a later date.
- **Deal builder (z3).** Lets players move in every direction between up to four
  teams and asks z3 for the fairest legal deal, then the one with the fewest players moving
  within 0.1 wins of it, or proves none exists. The SMT-LIB
  problem is viewable under every result.
- **League Cap Sheet.** Official cap salary (contracts + dead money), apron tiers,
  hard caps, rosters with value and trade-eligibility dates.
- **Trade Machine.** Build a deal yourself. The verdict is a rule tree (matching,
  aggregation, eligibility, hard cap) with concrete fixes when a side is illegal.
- **How it works.** The model, the diagrams, and the limitations.

## Pages

- `index.html`: trade solver (goals: get a player, sell, dump salary, get under a line, plan; views: Teams, List, Map, Detail). Logic in `solver-variants.js` + `goals.js`.
- Plan (a goal in the solver): a sequence of up to three trades toward a goal (get a player, get under a line then get a player, get two players), each checked on the league the earlier trades leave behind: rosters, Team Salary and apron salary (incentives move with players), hard caps a trade triggers, traded player exceptions used, cash, picks, and the two-month aggregation limit on players just acquired. A bounded search (the cheapest few options per step), labelled as such; every plan shown is replayed step by step. Plans share as links (`index.html#g=plan&p=...`) and export as a JSON plan certificate (format in `planner.js`). Logic in `planner.js`, page in `plan-ui.js`; the search runs in a Web Worker (`plan-worker.js`) so the page stays responsive and Cancel stops it at once (on the page, yielding between engine calls, where a worker can't start).
- `machine.html`: Trade Machine (Ledger, Sheet, Gauge, Board). Logic in `tm-variants.js`.
- `books.html`: Future books, one team's committed salary, options, dead money, estimated cap holds, cap room, tax bill and apron tier for 2026-27 to 2029-30, plus wins over each contract (`books.js`). The same model (`multiyear.js`) adds a before/after panel under the Trade Machine and the solver's List detail, and a grey "contract" win change next to every rest-of-season one in solver results.
- `classic.html`: League cap sheet and How it works (`app.js`).
- `picks.js`: draft picks (ownership, Stepien and seven-year rules, frozen firsts, protections, approximate pick value). Loaded by `machine.html` and `classic.html`; `validateTrade` checks `picksOut` / `picksIn` on each side.
- Shared: `nav.js` (top bar on desktop, bottom tab bar on phones), `rg-theme.css`, `mobile.css`, `analytics.js` (PostHog, every event tagged `site: cap-lab`; visit once with `?me=1` to mark your own devices).
- `og.png` is the link preview, rendered from `tools/og.html` with headless Chrome.

## Data

| What | Source | File |
|---|---|---|
| Rosters and salaries | Basketball-Reference | `sources/rosters_2026_27.json` |
| Cap totals (Team Salary) | Rebuilt in `build_data.py`: this season's contract rows + dead money (waived/stretched rows, `waived_2026-27.json`) | `sources/contracts_full_2026_27.json` |
| Snapshot totals (fallback, cross-check) | Spotrac (via reedrosenbacher.com, Sept 10; 4 teams Dec 8) | `sources/cap_adjustments_2026_27.json` |
| Player value | Cap Lab APM (ridge, from court-live play-by-play) averaged with Basketball-Reference BPM; built on the PC by `nba-cap-lint/data/value_build.py` | `sources/value_*.json` |
| Long injuries (override availability) | CBS Sports injury report (read Dec 9, 2026) | `sources/injuries_2026-27.json` |
| NBA person ids (headshots only) | NBA player list | `sources/nba_ids.json` |
| Trade restrictions | Hoops Rumors (Dec 15, Jan 15, special dates) | `sources/rules_2026-27.json` |
| Hard caps, taxpayer MLE | Hoops Rumors tracker, one entry per team with trigger, source and date checked | `sources/rules_2026-27.json` |
| Season-end dates (trading reopens after the deadline) | none yet: engine assumes after the Finals | `sources/rules_2026-27.json` `season_over` |
| Salary matching below the first apron | CBA Art. VII 6(j)(1)(iv): the greater of (the lesser of 200% + $250K and outgoing + $7.5M grown with the cap) and 125% + $250K. For 2026-27 the buffer is $7.5M x $164,961,000 / $136,021,000 = $9,096,000 (rounded to the thousand, as in the published 2025-26 figures: $8,527,000 and $33,108,000), so 200% + $250K up to $8,846,000 outgoing, outgoing + $9,096,000 up to $35,384,000, and 125% + $250K above. Popular tables round these to $9.1M and $35.4M. | `engine.js` (`matchingCap`, `TPE_BUFFER`, `S.tiers`) |
| Traded player exceptions | Hoops Rumors outstanding TPE list (Dec 4, 2026), via `tools/hoopsrumors_import.py tpe` | `sources/tpe_2026-27.json` |
| Cash sent and received in trades | Hoops Rumors 2026/27 cash tracker, via `tools/hoopsrumors_import.py cash` | `sources/cash_2026-27.json` |
| Future draft picks 2027-2033 (holder, protections, swaps, conditions) | SalarySwish draft pages, parsed by `tools/fetch_picks.py` | `sources/picks.json` |
| Frozen firsts (a finish above the second apron freezes the first-round pick seven drafts out) | [Hoops Rumors frozen pick tracker](https://www.hoopsrumors.com/2026/09/nba-frozen-draft-pick-tracker.html), entered by hand with the date checked | `sources/frozen_picks_2026-27.json` |
| Future salaries, options, waived money | Basketball-Reference contract pages | `sources/contracts_full_2026_27.json` |
| Cap hold rules (Bird 190%/150%, rookie scale 300%/250%, minimum players) | Hoops Rumors cap holds glossary, May 2025 (2023 CBA) | `multiyear.js` |
| 2027-28 cap ($176M) and tax ($213M) | NBA projection to teams, Sept 2026 (The Athletic via NBC Sports); aprons grown with the cap, then +6.7% a year (or the CBA's 10% limit) | `multiyear.js` |

Future books are estimates: every option is assumed picked up, cap holds assume Bird rights for
every free agent, non-guaranteed salary and draft-pick holds are not in our data, and repeater
status is held at today's list. Contract wins use this season's minutes and a simple aging curve
(+0.6 rating a year through 23, +0.3 to 26, flat 27-28, -0.4 to 31, -0.8 after), a Cap Lab assumption.
Future work: the planner chains trades within this season only (up to the Feb 11 deadline); a multi-season planner is not built.

`python3 tools/build_data.py` regenerates `data.js` and prints a match report, including a per-team table of
rebuilt Team Salary vs the Spotrac snapshot and any off-season signing that looks like a hard-cap trigger
(non-taxpayer MLE or bi-annual amount) for a team not in the hard-cap list.
It also lists every rostered player with 150+ minutes this season (or 500+ last season) whose value shows as
0.0W or -- and why (below replacement, few minutes, injured with no minutes yet), and stops before writing `data.js`
when it looks like a matching bug: BPM minutes with no APM row (an NBA id miss), an APM id with possessions that no
rostered player carries, or no BPM row while his team has an unclaimed row with his surname.

Team Salary = every contract row this season (Basketball-Reference leaves out two-way deals) + dead money: italic
(waived/stretched) rows, players listed on two teams (counted on the team that waived him), and `dead_money`
entries in `waived_2026-27.json` for charges on no contract page. Not modeled: set-off, cap holds, roster charges,
incentives. Apron Team Salary (which also counts unlikely incentives) isn't public, so aprons use Team Salary and
the site says so. To add season-end dates, fill `season_over` (team: yyyy-mm-dd, last game) and
`season_over_source` in `rules_2026-27.json`; the build checks the format.

Value is expected rest-of-season wins: wins per game played (rating + 2, times minutes per
game / 48, times 2.7 / 82) times availability (smoothed share of games played) times games he
can play (fewer when `injuries_*.json` lists a long absence). The model's pieces live in
`tools/value_model.py`; `python3 tools/tune_value.py` prints where its two prior strengths come
from. Minutes per game are his minutes on his current team; a new team's rotation isn't modeled.

## Lean certificates

Any trade in the Trade Machine (Share, then **Lean certificate**) and any plan from the planner
(**Download Lean certificate**) can be downloaded as a Lean file that
[cap-lab-lean](https://github.com/lblommesteyn/cap-lab-lean) machine-checks. To check one:

```sh
git clone https://github.com/lblommesteyn/cap-lab-lean && cd cap-lab-lean
lake build                                   # once
tools/check-cert.sh ~/Downloads/cap-lab-trade-BKN-ATL-2026-12-10.lean
```

The file defines its own books from the site's live data (only the teams in the trade: rosters, contracts and
restrictions, Team Salary and Apron Team Salary, hard caps, the taxpayer MLE, season-end dates, existing traded
player exceptions, cash so far, picks and frozen firsts), the date, the trade with its cash and picks, and:

- a legal trade: the engine's matching plan for each team as a certificate, `checkTradeCert = true` and
  `otherProblems = []`, so `legal = true` follows by `legal_of_cert` without the exponential matching search, and
  `status = .legal` or `.conditional` as the site showed;
- an illegal trade: one rule the site says it breaks, proved to be among Lean's problems, so `legal = false`
  and `status = .illegal`;
- a plan: every step certified on the books Lean's `Books.step` leaves after the steps before it, the books after
  each step checked against the planner's (payroll, apron salary, hard cap, exceptions, cash), and `legalSeq = true`.

What it does not prove: that the data is right, and the site's payroll ranges ("close call") aren't in Lean, so
a certificate is for the site's point estimates. `lean-cert.js` writes the files; cap-lab-lean pins a copy and
uses the same code to generate its own data and checks, so the two can't drift.

## Develop and deploy

- `node tests/engine.test.js` runs the engine regression tests.
- `node tests/payroll.test.js` checks the rebuilt team payrolls (sane totals, recent published totals, sourced dead money and hard caps).
- `node tests/wins.test.js` checks the wins model: availability, priors, injury override, and the injury range.
- `node tests/rules.test.js` covers cash limits, roster size, hard caps a trade triggers, existing traded player exceptions
  (engine and z3) and the poison pill.
- `node tests/picks.test.js` checks draft picks: ownership, the seven-year rule, the Stepien rule, frozen firsts, protections and pick value.
- `node tests/tm.test.js` checks Trade Machine state: cash receivers after a team change, the share link they make, and the cash-limit fix text.
- `python3 tools/fetch_picks.py` refreshes `sources/picks.json` (then rebuild `data.js`).
- `node tests/planner.test.js` checks the planner: the league state after a trade (payroll, apron salary with incentives, hard caps carried forward, exceptions used, cash, picks, the two-month aggregation limit), that a later trade made illegal by an earlier one is rejected, the search (Denver under the 2nd apron, then Derrick White) and the replay, links and the certificate.
- `node tests/leancert.test.js` checks the Lean certificates: safe identifiers, the definitions and theorems for legal,
  conditional and illegal trades and for plans, and 60 random trades. With Lean installed and `LEAN_REPO` pointing at a
  cap-lab-lean checkout, it also checks a trade and a plan certificate with Lean.
- `node tests/multiyear.test.js` checks the future books against the contract source, option handling, cap projections, holds and before/after trade deltas.
- `node tests/product.test.js` checks the return filters (age, value, salary, total, years, position) in every search,
  that the z3 encoding keeps a filtered player from reaching you, and the deal builder's session cache and cancel (needs z3).
- `node tests/differential.test.js 5000` checks the matching search against a brute-force copy of the Lean spec.
- `node tests/z3-agree.test.js 150` checks the z3 encoding against the engine on random real trades (needs z3).
- `node tests/optimizer.test.js 24` checks the deal builder's optimiser against brute force on small made-up
  leagues: true optimum, proven bounds, fewest moves, protected players, required targets, and that a timeout never yields a proof (needs z3).
  With `--wasm` it runs the website's own solver build (`z3-built.wasm`, as the browser does) and also checks real searches against the CLI.
- `./deploy.sh "message"` runs the tests, versions every asset URL (GitHub Pages
  caches for 10 minutes), commits and pushes. Deploy only through this script.

The deal builder runs z3 in a Web Worker (`z3-worker.js`, falls back to the main thread if a worker can't start it),
answers a repeated identical search from a session cache, and can be cancelled.
z3 (WebAssembly) needs cross-origin isolation, which `coi-serviceworker.js`
provides on GitHub Pages (COEP credentialless, so NBA headshots still load).
Chrome and Edge.
