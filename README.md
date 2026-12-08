# Cap Lab

Don't check one NBA trade — see **every** legal trade. A salary-cap tool that
enumerates and visualizes the whole trade space, with a **real z3 SMT solver
running in your browser**.

**Live:** https://lblommesteyn.github.io/cap-lab/

- **Trade Explorer** — pick a target player and your team; it enumerates *every*
  legal package (2-for-1, 3-for-1, …) as an expandable tree, with player photos.
- **Deep search (z3)** — the actual z3 solver (WebAssembly, loaded on demand)
  finds the *optimal* package by SMT optimization, and routes 3-team deals.
- **League Cap Sheet** — official cap salary (dead money + holds in, two-ways out),
  apron tiers, dead money; click a team for its roster.
- **Trade Machine** — build a deal; the verdict is a rule tree, each check traced
  to its CBA provision.
- **How it works** — the rules, the solver, and honest data provenance.

Fully static — no backend. The cap engine (a JS port of the `nba-cap-lint`
project) and z3 both run client-side. Rosters & salaries: Basketball-Reference;
official cap totals & dead money: Spotrac; headshots: NBA. Accurate for apron
classification and trade screening, not a to-the-dollar ruling on a borderline.

z3's WASM needs cross-origin isolation, provided on GitHub Pages by
`coi-serviceworker` (COEP credentialless, so NBA headshots still load). Chrome/Edge.
