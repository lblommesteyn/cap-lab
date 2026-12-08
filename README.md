# Cap Lab

An NBA salary-cap tool that **solves** for legal trades, not just checks them — the capability no other public trade machine has.

**Live:** https://lblommesteyn.github.io/cap-lab/

- **League** — every team's official 2026-27 cap salary (dead money + holds in, two-ways out), apron tier, and dead money.
- **Trade Machine** — build a multi-team deal; it re-checks live and cites the CBA provision for every failing rule.
- **Find a Trade** — state a goal and it *searches*: the cheapest legal package to acquire a player, or the largest salary a team could absorb.
- **How it works** — the rules modeled, the validator-vs-solver distinction, and data provenance.

Static site, no backend: the engine (a JS port of the `nba-cap-lint` project) runs entirely in the browser. Rosters from Basketball-Reference; official cap totals and dead money from Spotrac. Accurate for apron classification and trade screening — not a dollar-exact cap sheet for a borderline ruling.
