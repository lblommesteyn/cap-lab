# Team-specific trade value: design

Status: Dec 18 2026. Phase 3 prototype on the `team-value` branch (not deployed): `teamvalue.js`
(season simulator, dimensions 1-6 plus draft odds, inferred modes, scoring), `value.html` (the page),
`tools/fetch_standings.py` (records), `tests/teamvalue.test.js`. Ratings (phase 1) and the aging-curve
fit (phase 2) are not done, so on-court numbers still use today's ratings.

Prototype choices worth revisiting:
- Units: every dimension is in wins above replacement. Money converts at the league's price of a win
  (salary above the minimum / wins above replacement, about $5.9M today).
- Dimension 1 is split in two: wins this season, and playoff and title odds (4 wins per berth, 30 per
  title). The 2027 picks a team holds move with its record inside the draft capital row, which is
  where the pick-ownership sign flip shows up.
- Four modes (contend, push, retool, rebuild) with fixed weights, chosen by title odds, playoff odds,
  2027 pick ownership and core age. Repeat taxpayers weigh money at 0.7x.
- This season, payroll below the salary floor costs nothing (it is owed anyway).
- Trades that already happened are scored by rewinding rosters, picks and published payroll to the
  day before.
- On default weights the Clippers (Gordon) and the Nets (Murphy) say no, both on money. For the
  Clippers the break-even money weight is ~0.02. That gap is what phases 6 and 7 are for: their
  stated reasons (flipping Gordon, using cap room) are not in the model.

## The problem

Cap Lab judges every trade with one number: rest-of-season wins above replacement
(`engine.js` `valOf`, built in `tools/build_data.py` with priors in `tools/value_model.py`).
"Even" means each team's wins change is close to zero (`fairness` in `enumerateAcquire`,
`delta` in `smt.js`).

That treats all 30 teams as if they wanted the same thing. They don't:

- A contender wants wins now, and wins near the top are worth far more (title odds).
- A bubble team values the wins that move it across the play-in and playoff lines.
- A rebuilding team that owns its own pick can prefer fewer wins this year.
- A team over an apron values getting under it (tools it gets back, picks it stops freezing)
  as much as any player.
- A team with cap room next summer values expiring money; a team without it values matching salary.

Two recent trades show the gap. In the Dec 11 Nets/Pelicans trade, Murphy (1.87 wins) and Porter
(1.83) came out level, which says nothing about why either team did it: Brooklyn bought three years
of a 26-year-old, New Orleans bought tax relief, picks and flexibility. In the Dec 16
Nuggets/Clippers trade, Denver's side reads +4.9 wins for 1.2, which fits Denver (a contender
escaping the second apron) and misreads the Clippers (rebuilding a pick stash, planning to flip
Gordon).

The wins number itself is also noisy: this season's BPM shrunk by only 120 minutes, plus a
season-to-date ridge APM over ~340 games, floored at zero.

## Goal

Score a trade for each team by what that team is trying to do, show why, and let the user
disagree.

- Every team is scored on the same set of value dimensions.
- Each team weights the dimensions by its situation. Weights are inferred from data and
  editable by the user.
- "Why a team might say no" becomes a per-team breakdown by dimension, not one number.
- Searches (enumeration, plans, z3) can use the team-specific score in place of raw wins.

Not goals: predicting real front-office decisions exactly, or modelling ownership politics beyond
what payroll history reveals.

## Value dimensions

Each dimension is a change a trade causes for one team, in its own units. Weights convert them
to a common scale.

| # | Dimension | Unit | Built from | Exists today |
|---|---|---|---|---|
| 1 | Wins now | change in title odds, playoff odds, play-in odds, lottery odds | rest-of-season wins, a season simulator | wins only (`valOf`, `winsRange`) |
| 2 | Future on-court value | discounted wins over contract years | multi-season ratings, aging curve, team window | partial: contract wins with an assumed aging curve (`multiyear.js`) |
| 3 | Draft capital | expected pick value | lottery simulator, protections, Stepien, frozen picks | yes (`picks.js` `pickValue`, `simulate`) |
| 4 | Money | tax dollars, by year | tax brackets, repeater status | yes (`taxBill`, `multiyear.js` `taxAt`) |
| 5 | Access to tools | which restrictions apply after the trade | apron tier, hard caps, frozen picks | yes as rules, not as value |
| 6 | Flexibility | future cap room, matching salary, exceptions, Bird rights, guarantees | future books, TPEs, contracts | partial (`multiyear.js` books, room) |
| 7 | Fit | minutes a player actually gets | depth chart by position and rating | no |
| 8 | Risk | spread of outcomes | availability variance, contract length, rating uncertainty | partial (`winsRange`, availability only) |
| 9 | Context | trade requests, extension eligibility, market | manual entries with sources | no |

Notes on each:

1. **Wins now.** Convert a wins change into changes in title, playoff, play-in and lottery odds with
   a season simulation (the lottery simulator in `picks.js` already projects records). Odds are
   steep near the top and bottom and flat in the middle, so a win is worth different amounts to
   different teams. **Pick ownership flips the sign at the bottom:** a bad team that owes its own
   first gains nothing from losing, so it should value wins now.
2. **Future value.** Each player's projected wins in each contract year, rated by multi-season
   ratings (below), aged with a fitted curve, and discounted by the team's window. The window
   follows the core's age and contract years: Denver with Jokic at 31 has a short one, a team
   built on 21-year-olds a long one.
3. **Draft capital.** Already modelled as expected slot value with protections and rolls. Add a
   premium for a team's own pick when it is rebuilding, and for unencumbered firsts (tradable,
   not frozen, not Stepien-blocked) as trade currency.
4. **Money.** Tax saved or added this season and in projected future seasons, with repeater rates.
   How much a dollar matters varies by owner; use payroll history as the proxy (how often and how
   deep the team has paid tax).
5. **Access to tools.** Crossing a line changes what a team can do: mid-level type, aggregation,
   taking back extra salary, buyout signings, cash, frozen picks. Value each as the expected
   value of the tool for that team (a contender near the deadline values buyout access; a team
   that never uses the full MLE values it less). Start with a fixed value per line crossed.
6. **Flexibility.** Projected cap room next summer, expiring and matchable salary for later trades,
   traded player exceptions, non-guaranteed money, open roster spots, and Bird rights on acquired
   players (acquiring Porter gave New Orleans the right to re-sign him over the cap).
7. **Fit.** A player's wins depend on the minutes he gets. Estimate them from the receiving team's
   depth chart by position and rating, instead of carrying his current minutes over.
8. **Risk.** Report a range, not just a mean: availability (already simulated), rating
   uncertainty (from the ratings model), and long-contract exposure. A team's risk tolerance
   scales how much the low end matters.
9. **Context.** Things only reporting knows: a player who asked out, extension eligibility,
   no-trade preferences. Store them as sourced manual entries, like `sources/rules_2026-27.json`.

## Better ratings first

Every on-court dimension depends on the player rating. Replace the season-to-date blend with the
court-model ratings (duncan-3, or the duncan-3 + DARKO blend, which beat DARKO alone in its
benchmarks): multi-season, adjusted for game state, with uncertainty. This season's numbers then
update that prior instead of standing alone. This is phase 1 because everything else inherits its
noise.

Open question: where the current ratings live (the PC or court-live) and how the daily build
fetches them.

## Team profiles and weights

Each team gets a weight vector over the dimensions plus a few parameters (window length, risk
tolerance, tax tolerance).

**Inferred defaults** from team features:

- record and projected wins, and the spread of that projection
- age of the core (minutes-weighted age of the top players, and their contract years)
- pick situation: owns its own firsts, frozen picks, size of the pick stash
- apron tier and hard caps, distance to each line
- payroll history (tax years, repeater status)
- cap room projected next summer

Start with a transparent rule set (for example: projected top four and core age over 28 means a
short window, high weight on wins now and tools), then replace it with fitted weights (below).

**User overrides:** sliders per team, and presets ("contend now", "retool", "rebuild", "cap space
2027"). Overrides travel with share links.

## Scoring a trade

For team *t* and trade *x*:

`U_t(x) = sum over dimensions k of w_t,k * Δ_k(t, x)`

- A team would agree when `U_t(x) ≥ 0`. A deal works when every team's score is non-negative.
- "Even" becomes the deal that maximises the smallest team score (or minimises the largest
  shortfall), replacing `fairness = max |Δ wins|`.
- The UI shows each team's dimension changes as a small bar breakdown, with the dimension that
  sinks a deal highlighted. Example: "Denver: +3.7 wins now, +$42M tax saved, still over the 1st
  apron, -1 first (2031 CLE)."

**Searches.** Enumeration and plans can score any function. z3 needs linear integer terms:
dimensions 2, 3, 4 and 6 are sums over moved players and picks; dimension 1 (odds) and 5 (lines
crossed) are non-linear, so encode them as piecewise-linear steps over each team's wins and
payroll. Keep the current wins-only objective as a fallback and as a test oracle.

## Learning the weights from real trades

Every completed trade was acceptable to both teams. That is revealed preference:

- Collect trades from 2023 on (the 2023 CBA), with each team's situation at the time.
- Fit weight functions (team features to weights) so real trades score `U ≥ 0` for every team,
  with a margin, while random legal alternatives available to the same teams score lower.
  This is an inverse-optimisation or ranking problem.
- Validate by holding out seasons: do the fitted weights rank the real trade above the legal
  alternatives Cap Lab can generate?
- Report where the model fails: those trades are the interesting ones.

This is also publishable on its own.

## Trade history and intermediary trades

A trade is not always an endpoint. Two things change how one should be read:

- **History.** A team's earlier trades this season show its direction better than its record
  does: firsts and young players coming in means selling, the reverse means buying.
  `tools/fetch_trades.py` builds `sources/trades_2026-27.json` from Basketball-Reference's
  transactions page (ESPN's tracker for the trades that page lists without names; five offseason
  trades are in neither and are listed as missing). In the prototype a bubble team that has been
  buying is treated as all in (contend), one that has been selling as retooling, and a retooling
  team that has been buying as pushing. A contender that sold stays a contender. A player a team
  received and later sent on marks the earlier trade as a step.
- **Size and recency.** Not every move says the same amount. Each trade and multi-year signing
  (signings and extensions from `sources/signings_2026_27.json`) is sized by the wins and pick
  value it moves, and points a way by age: veterans 29+ toward winning now, players 24 and under
  and picks toward building. A move counts exp(-days / 120) (four months old: about a third);
  signings count half, since keeping or adding a player is a weaker signal than trading for one.
  The largest recency-weighted move is each team's headline (Miami's Giannis trade is the biggest
  of the season at size 29, but at July it now counts x0.25; Denver's and the Clippers' Dec 16
  trade counts x0.98). A big win-now move in the last few months lowers the money weight: the
  owner has shown it will pay. The retool-to-push nudge needs 15%+ playoff odds.
- **Where a team stands.** History is a flow; the state matters too. A team that has already
  traded its future firsts and pays veterans is committed whatever it did this month. Firsts out
  (own 2027-2033 firsts held elsewhere, swaps and protected picks at half), firsts in, and the
  share of salary on players 29+ give all-in = out - in + 4 x (vet share - 0.4). At 3 or more a team
  moves up a step (retool to push, push to contend) regardless of odds: with no picks there is
  nothing to tank for. Today: Knicks 5.6, Miami 4.7, Phoenix 3.9 (11% playoff odds, now push),
  Denver and Minnesota 3.4. A stash of 3+ net firsts with a younger payroll reads as building
  (Charlotte, Memphis, Brooklyn).
- **Intermediary trades.** A team that isn't trying to win now may take a player to trade him on.
  Then he is worth what a buyer would give, not what he does on the floor: the best contend or push
  team's own weighted value for him (its weights, its simulated odds leverage, his salary and its
  tax), of which the holder keeps a share (50% by default). If no buyer comes out ahead, moving him
  costs the shortfall. He plays for the holder until the deadline and his later salary leaves its
  books. Each side has a plan: keep, flip, or auto (retool and rebuild teams flip incoming players
  27 and older).

On the Gordon trade this moves the Clippers from -8.3 (keep) to -0.5 (flip): the salary leaves
their books, but no contender values Gordon above zero on current ratings, so they would have to
attach something to move him. The remaining gap is a question about Gordon's rating (phase 1), not
about the Clippers' plan.

Next: score a sequence of trades as one plan (Cap Lab's Plans already chain trades), so a step is
judged by where the sequence ends; and count resale value only when the player can actually be
moved in time (aggregation limits and trade restrictions from `rules_2026-27.json`).

## Tuning against real trades (Dec 18, first pass)

`tools/fit_value_weights.js` rewinds the league to the day before each of the 18 logged trades with
details (later trades undone, records scaled back, 0-0 before opening night), scores the real
trade for every team in it, and scores 8 random legal trades between the same teams that didn't
happen (decoys). It fits a scale per dimension plus what a playoff berth and a title are worth,
pulled toward the guesses (L2 on log scales), and checks each trade with weights fitted on the
others. Results in `sources/team_value_weights_2026-27.json`; the page shows them and can switch
them on (off by default).

| | every team says yes | real trade beats its decoys |
|---|---|---|
| guesses | 22% | 58% |
| fitted, in sample | 6% | 72% |
| fitted, each trade held out | 6% | 62% |

Fitted scales: wins x0.47, future x0.62, picks x0.41, money x0.23, tools x0.65, flexibility x0.55,
resale x0.47; playoff berth 3.1 wins, title 22.4. Every scale fell, and money most: teams treat
salary as far cheaper than the league's price of a win.

What else was tried:
- Per-mode scales (how a contender weighs things vs a rebuilder): in sample 81% of decoys beaten,
  held out still 63%. Overfit on 18 trades, so opt-in (`FIT_PER_MODE=1`).
- A choice model (each team picks the real trade over doing nothing and its decoys): every scale
  shrinks toward zero and held out falls to 54%. Read: on today's inputs the value numbers barely
  predict which trades teams choose.

Why the ceiling is low, in order:
1. Ratings. Several real trades move players our ratings call replacement level (Jalen Green,
   Dejounte Murray, Nique Clifford), so those trades carry only money and picks. Phase 1.
2. Zero-sum dimensions. Most of what one team gains the other gives up; only teams weighting
   things differently makes both say yes. That needs per-team weights fitted on far more than 18
   trades: add the 2023-24 to 2025-26 seasons (phase 6).
3. Missing reasons (fit, context, the next trade), and 5 offseason trades with no details.

## Speed (Dec 18)

The page caches per world (today's league, or one rewound to before a past trade): the base
season, profiles, histories and each trade's effects. Weights never change effects, so a slider or
mode change only re-adds numbers (about 30 ms). Leverage (a buyer's odds per added win) comes from
the base season by Stein's lemma, d(odds)/d(strength) = E[outcome x shock] / sd, instead of two
extra simulations per buyer. The random draws are generated once. A rewound world reuses today's
lottery odds for pick values (picks.js shareSim). Measured in Chrome with the machine heavily
loaded: first result 3.8 s (one-time compile and simulation), every interaction 30-200 ms.

## Phases

1. **Ratings.** Court-model ratings as the prior, with uncertainty, in the daily build. Re-check
   the wins tests and the value-gap checks in `build_data.py`.
2. **Multi-year value.** Fit the aging curve (replace the assumed one in `multiyear.js`), project
   each player's wins by contract year, add team windows.
3. **Per-team breakdown, fixed weights.** Dimensions 1 to 6 computed for both sides of every
   trade, shown in the Trade Machine and "why a team might say no". Rule-based default weights and
   sliders. No search changes yet.
4. **Searches.** Team scores in enumeration and plans, then the piecewise-linear z3 encoding.
5. **Fit and risk.** Depth-chart minutes and risk ranges.
6. **Learned weights.** The revealed-preference fit and its validation report.
7. **Context entries.** Sourced manual flags.

Each phase ships on its own and keeps the current wins number available, so nothing gets worse
while this is in progress.

## Risks and open questions

- **False precision.** Nine dimensions with weights can look more certain than it is. Every score
  needs a range, and the UI must show the weights it used.
- **Weights users don't trust.** Inferred weights need a one-line reason ("short window: core
  average age 30, top-four projection") and must be easy to override.
- **Search cost.** Odds and lines are non-linear; z3 build times (now 2 to 10 s) may grow.
  Measure before committing to the encoding.
- **Data.** Ownership tax tolerance and fit need sources Cap Lab doesn't have. Start with proxies
  and say so.
- **Lean.** The Lean proofs cover legality only. Value stays an estimate and must stay labelled as
  one (the "estimate, not a rule" lane on the how-it-works page).
