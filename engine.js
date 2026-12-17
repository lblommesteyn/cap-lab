/* NBA cap engine. 2026-27. A JS port of the nba-cap-lint linter + search.
   Runs fully client-side: the "solver" is a bounded brute force over the real
   roster JSON (realistic trades move a few players, so ≤4-player packages are
   instant). Every finding is traced to its CBA provision. */

const S = {
  name: "2026-27",
  cap: 164961000, tax: 200428000, apron1: 209015000, apron2: 221686000,
  floor: 148465000,
  mleNon: 15044000, mleTax: 6064000, mleRoom: 9366000, bae: 5477000,
  // trade-matching tiers below the first apron, for display and the plan certificate only (matching
  // itself uses matchingCap()). The breakpoints follow from 6(j)(1)(iv) and TPE_BUFFER ($9,096,000):
  // 200% + $250K up to $8,846,000 (buffer - $250K), outgoing + $9,096,000 up to $35,384,000
  // (4 x (buffer - $250K)), 125% + $250K above. Popular tables round these to $9.1M and $35.4M.
  tiers: [
    { ub: 8846000,  pct: 2.00, flat: 250000 },
    { ub: 35384000, pct: 1.00, flat: 9096000 },
    { ub: Infinity, pct: 1.25, flat: 250000 },
  ],
  maxPct: [0.25, 0.30, 0.35], // 0-6, 7-9, 10+ YOS
  // cash a team may send, and separately receive, in trades this league year: 5.15% of the cap
  // ($8,495,491 rounded; Hoops Rumors cash tracker for 2026/27 gives $8,495,000)
  cashLimit: 8495000,
  rosterMax: 15, rosterMaxOff: 21, rosterMin: 14,
};

const CLAUSE = {
  MATCH: "CBA Art. VII: Traded Player Exception (salary-matching limits by apron tier)",
  AGG: "CBA Art. VII: second-apron prohibition on aggregating salaries in a trade",
  ROOM: "CBA Art. VII: a team under the cap absorbs incoming salary into cap room",
  FLOOR: "CBA Art. VII: minimum team salary (90% of the cap)",
  APRON1: "CBA Art. VII: at/over the first apron: cannot take back more than sent (100%)",
  HARDCAP: "CBA Art. VII: hard-capped team: salary may not exceed the apron at any point in the season",
  RESTRICT: "CBA Art. VIII: newly signed / re-signed / extended players can't be traded until their eligibility date",
  NOAGG: "CBA Art. VII 6(j)(4)(i): a recently acquired player can't be aggregated with other salaries for two months",
  MINAGG: "CBA Art. VII 6(j)(4)(ii): outside Dec 15 to the deadline, 3+ salaries combined for fewer players may include only one minimum contract",
  EXPIRING: "CBA Art. VII 8(c): a player can't be traded after the deadline in the last season of his contract",
  CASH: "CBA Art. VII: cash sent in trades, and cash received, are each capped at 5.15% of the cap per league year ($8,495,000 in 2026-27)",
  CASH_APRON2: "CBA Art. VII 2(e): a team above the second apron after a trade can't send cash in it",
  CASH_BAL: "Cash in a trade goes from one team to another: the cash sent must equal the cash received",
  ROSTER: "CBA Art. XXIX Sec. 2: at most 15 standard contracts in the season (21 players before opening night); at least 14, or 12-13 for up to two weeks at a time and 28 days a season",
  HARDCAP1: "CBA Art. VII 2(e): using the expanded traded player exception (taking back more than 100% + $250K of a group's outgoing salary), or using a traded player exception after the end of the regular season it arose in, hard-caps a team at the first apron for the rest of the league year (Transaction Restrictions Table rows E and F)",
  HARDCAP2: "CBA Art. VII 2(e): aggregating salaries in a trade, sending cash, or using an exception from a sign-and-trade hard-caps a team at the second apron for the rest of the league year",
  TPE: "CBA Art. VII 6(j)(1): a traded player exception lasts one year and absorbs players whose salaries fit in it (plus $250K below the first apron); exceptions can't be combined",
  POISON: "CBA Art. VII (rookie scale extension, the 'poison pill'): until the extension starts, the team receiving the player counts the average of this season's salary and every extension year",
};

const fmt = (x) => "$" + Math.round(x).toLocaleString("en-US");
const fmtM = (x) => "$" + (x / 1e6).toFixed(1) + "M";

// ---- team salary & tier -------------------------------------------------
function rosterSum(abbr) {
  return (Object.hasOwn(window.ROSTERS, abbr) ? window.ROSTERS[abbr] : []).reduce((a, p) => a + p.salary, 0);
}
function teamSalary(abbr) {
  const a = Object.hasOwn(window.ADJ, abbr) ? window.ADJ[abbr] : null;
  return a && a.official_salary ? a.official_salary : rosterSum(abbr);
}
/* Apron Team Salary (2(e)(1)) counts unlikely incentives too (Team Salary counts only likely
   ones). No public source we can read publishes it per team or the incentives per player, so
   ADJ.apron_salary is used when present and Team Salary otherwise: an approximation, flagged in
   the UI (APRON_NOTE). */
const APRON_NOTE = "Apron status uses Team Salary. Apron Team Salary also counts unlikely incentives, which aren't public, so a team close to an apron may be on the other side.";
function apronSalary(abbr) {
  const a = Object.hasOwn(window.ADJ, abbr) ? window.ADJ[abbr] : null;
  return a && a.apron_salary ? a.apron_salary : teamSalary(abbr);
}
/* ---- uncertainty ---------------------------------------------------------
   Every team's Team Salary is a range [lo, hi]: as wide as our rebuild and the published totals
   disagree (ADJ.band). Apron Team Salary adds unlikely incentives where researched
   (ADJ.apron_band); elsewhere it equals Team Salary and ADJ.inc_unknown is set. A verdict is
   checked at the point estimate and at both ends; it is a close call when they differ. Using every
   team's low end together (and then every high end) covers the extremes, because each side's
   checks only get harder as its own payroll rises (room, matching, aprons, hard caps). */
function payrollBand(abbr) {
  const a = Object.hasOwn(window.ADJ, abbr) ? window.ADJ[abbr] : null, p = teamSalary(abbr);
  return a && a.band && !a._pinned ? a.band : [p, p];
}
function apronBand(abbr) {
  const a = Object.hasOwn(window.ADJ, abbr) ? window.ADJ[abbr] : null, p = apronSalary(abbr);
  return a && a.apron_band && !a._pinned ? a.apron_band : [p, p];
}
const incentivesUnknown = (abbr) => !!(Object.hasOwn(window.ADJ, abbr) && window.ADJ[abbr].inc_unknown);
const fuzzy = (abbr) => { const b = payrollBand(abbr), c = apronBand(abbr); return b[1] - b[0] > 1e5 || c[1] - c[0] > 1e5; };
/* the tier a team sits in: aprons read Apron Team Salary, the cap and tax read Team Salary */
function tierFor(ts, ap = ts) { return ap > S.apron2 ? "second_apron" : ap > S.apron1 ? "first_apron" : tierOf(ts); }
/* a team's tier at a Team Salary of `ts`, its apron salary moving the same amount (plus uiDelta,
   the change in unlikely incentives when players carrying them move) */
function tierOfTeam(team, ts = teamSalary(team), uiDelta = 0) { return tierFor(ts, apronSalary(team) - teamSalary(team) + ts + uiDelta); }
/* tier after a change of `delta` in salary, at both ends of the ranges: {lo, hi, sure} */
function tierRange(abbr, delta = 0, apronDelta = delta) {
  const b = payrollBand(abbr), c = apronBand(abbr);
  const lo = tierFor(b[0] + delta, c[0] + apronDelta), hi = tierFor(b[1] + delta, c[1] + apronDelta);
  return { lo, hi, sure: lo === hi };
}
/* run fn with every team's payroll at one end of its range (0 = low, 1 = high) */
function atPayrollEnd(end, fn) {
  const saved = window.ADJ, shifted = {};
  for (const [t, a] of Object.entries(saved)) {
    const b = a.band || [a.official_salary, a.official_salary], c = a.apron_band || b;
    shifted[t] = { ...a, official_salary: b[end], apron_salary: c[end], _pinned: 1 };
  }
  window.ADJ = shifted;
  try { return fn(); } finally { window.ADJ = saved; }
}
/* validateTrade plus the ranges: {r, legal, close, lo, hi, teams}. legal only when the point
   estimate and both ends agree it is; close when they disagree (teams = the uncertain ones). */
function robustVerdict(sides, opts = {}) {
  const r = validateTrade(sides, opts), savedAdj = window.ADJ;
  const inTrade = (Array.isArray(sides) ? sides : []).filter((x) => x && typeof x.abbr === "string" && Object.hasOwn(window.ADJ, x.abbr)).map((x) => x.abbr);
  // any range at all is checked (a $1,000 gap can decide a hard cap); fuzzy() only decides the ± label
  const unsure = inTrade.filter((t) => { const b = payrollBand(t), c = apronBand(t); return b[1] > b[0] || c[1] > c[0]; });
  // a team ending within $2M of an apron (or its hard cap) whose incentives nobody has checked:
  // unlikely incentives could put it over, so the verdict carries a caveat (no number is invented)
  const caveats = inTrade.filter((t) => {
    if (!incentivesUnknown(t) || !r.perTeam) return false;
    const pt = r.perTeam.find((p) => p.abbr === t), ap = pt && typeof pt.afterApron === "number" ? pt.afterApron : apronSalary(t);
    return [S.apron1, S.apron2, hardCapLine(t)].some((l) => l && ap <= l && l - ap < 2e6);
  });
  if (!unsure.length) return withStatus({ r, legal: r.legal, close: false, lo: r.legal, hi: r.legal, teams: [], caveats });
  const lo = atPayrollEnd(0, () => validateTrade(sides, opts).legal), hi = atPayrollEnd(1, () => validateTrade(sides, opts).legal);
  const close = !(r.legal === lo && lo === hi);
  // name the teams whose own range flips the answer (the others' ranges don't matter here)
  const deciding = close ? unsure.filter((t) => [0, 1].some((end) => atPayrollEnd(end, () => {
    const pinned = window.ADJ, real = savedAdj;
    window.ADJ = Object.fromEntries(Object.entries(real).map(([k, a]) => [k, k === t ? pinned[k] : { ...a, _pinned: 1 }]));
    return validateTrade(sides, opts).legal;
  }) !== r.legal)) : [];
  return withStatus({ r, legal: r.legal && lo && hi, close, lo, hi, teams: deciding.length ? deciding : unsure, caveats });
}
/* One of four verdicts, in this order of precedence:
     illegal     : breaks a modelled rule at our numbers and at both ends of every range
     uncertain   : the answer depends on disputed or unchecked payroll data (a close call)
     conditional : legal, but only with another transaction: a waiver to get back under the
                   roster limit, or signings right away when a team drops under 12
     legal       : every modelled requirement is met
   `needs` lists the extra moves a conditional trade requires. */
function withStatus(v) {
  const needs = v.r.findings.filter((f) => f.code === "ROSTER_MAX" || (f.code === "ROSTER_MIN" && /right away/.test(f.msg)))
    .map((f) => ({ abbr: f.abbr, what: f.code === "ROSTER_MAX" ? `${f.abbr} waives ${f.over === 1 ? "a player" : f.over + " players"}` : `${f.abbr} signs players right away` }));
  v.needs = needs;
  v.status = !v.r.legal && !v.close ? "illegal" : v.close || (v.caveats && v.caveats.length) ? "uncertain" : needs.length ? "conditional" : "legal";
  return v;
}
/* how unsure a team's payroll is, in words for a hover and a short label ("±$0.8M"), or null */
function fuzzNote(abbr) {
  const b = payrollBand(abbr), c = apronBand(abbr), a = (Object.hasOwn(window.ADJ, abbr) && window.ADJ[abbr]) || {};
  const parts = [];
  if (b[1] - b[0] > 1e5) parts.push(`Team Salary somewhere between ${fmtM(b[0])} and ${fmtM(b[1])}: our total and the published ones disagree`);
  if (a.incentives) parts.push(`Apron salary ${fmtM(c[0])} to ${fmtM(c[1])}, adding unlikely incentives (${a.incentives.map((i) => `${i.player} ${fmtM(i.lo)}${i.hi !== i.lo ? "-" + fmtM(i.hi) : ""}`).join(", ")})`);
  else if (a.inc_unknown) parts.push("Unlikely incentives not checked for this team: its apron salary may be higher");
  const w = Math.max(b[1] - b[0], c[1] - c[0]);
  return { label: w > 1e5 ? "±" + fmtM(w / 2) : "", title: parts.join(". ") + "." };
}
function deadMoney(abbr) {
  const a = Object.hasOwn(window.ADJ, abbr) ? window.ADJ[abbr] : null;
  return (a && a.dead_money) || 0;
}
function tierOf(sal) {
  if (sal > S.apron2) return "second_apron";
  if (sal > S.apron1) return "first_apron";
  if (sal > S.tax)    return "taxpayer";
  if (sal > S.cap)    return "over_cap";
  return "under_cap";
}
const TIER_LABEL = {
  under_cap: "Under cap", over_cap: "Over cap", taxpayer: "Luxury tax",
  first_apron: "First apron", second_apron: "Second apron",
};

// ---- matching -----------------------------------------------------------
/* Salary matching for a team that ends the trade below the first apron (CBA Art. VII §8(e);
   Hoops Rumors TPE glossary): the GREATER of (a) the LESSER of 200% of outgoing + $250K and
   outgoing + $7.5M (indexed to the cap), and (b) 125% of outgoing + $250K. Continuous and
   never decreasing in outgoing salary. */
const TPE_BUFFER = 9096000;   // $7.5M in 2023-24, grown with the cap: 7.5M x 164.961/136.021, rounded
function matchingCap(out) {
  return Math.max(Math.min(2 * out + 250000, out + TPE_BUFFER), Math.floor((out * 5) / 4) + 250000);
}
const ROOM_CUSHION = 250000;  // a team may end a trade up to $250K over the cap without matching
const TRADE_DEADLINE = "2027-02-11";
// After the deadline a team can trade again once its own season is over (RULES.seasonOver, the
// day its last game is played, from sources/rules_2026-27.json season_over); until a team's date
// is entered, assume after the Finals. Expiring contracts
// can't be traded after the deadline at all (8(c)). The new league year starts July 1.
const TRADES_REOPEN = "2027-06-25", SEASON_END = "2027-07-01", SEASON_OPEN = "2026-07-01";
const MIN_AGG_OPEN = "2026-12-15";   // 6(j)(4)(ii) minimum-contract aggregation limit is off from here to the deadline
function seasonOver(team) {
  const so = window.RULES && window.RULES.seasonOver;
  return (so && so[team]) || "2027-06-24";
}

/* ---- date, restrictions, value ------------------------------------------ */
function today() {
  if (window.CAP_TODAY) return window.CAP_TODAY;
  const d = new Date();
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}
/* yyyy-mm-dd that is a real calendar day (dates are compared as strings, so check first) */
function validDate(iso) {
  if (typeof iso !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const [y, m, d] = iso.split("-").map(Number), t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}
const MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
function niceDate(iso) { const [y, m, d] = iso.split("-").map(Number); return `${MONTHS[m - 1]} ${d}`; }
/* active restriction for a player, or null (eligible ON the until date) */
function restrictionFor(team, player) {
  const r = window.RULES && window.RULES.restrict[team + "|" + player];
  if (!r || today() >= r.until) return null;
  // 6(j)(4)(i): a player acquired on or before Dec 16 (so free to combine by Feb 16) may be
  // combined again from the day before the deadline
  if (r.kind === "noagg" && r.until <= "2027-02-16" && today() >= "2027-02-10") return null;
  return r;
}
function usedTaxpayerMLE(team) {
  return !!(window.RULES && (window.RULES.taxpayerMLE || []).includes(team));
}
function hardCapLine(team) {
  const hc = window.RULES && window.RULES.hardCaps[team];
  return hc === "apron2" ? S.apron2 : hc === "apron1" ? S.apron1 : null;
}
const LINE_RANK = { apron2: 1, apron1: 2 };              // stricter line = higher rank
const stricter = (a, b) => ((LINE_RANK[a] || 0) >= (LINE_RANK[b] || 0) ? a : b) || null;
const lineVal = (k) => (k === "apron1" ? S.apron1 : k === "apron2" ? S.apron2 : null);
/* Existing traded player exceptions usable today (RULES.tpe from sources/tpe_2026-27.json).
   line: the hard cap using it triggers, and a team ending above that line can't use it
   (CBA Art. VII 2(e)(2)(i), Transaction Restrictions Table):
     row F, first apron: used after the end of the regular season in which the exception arose
       (one created in the off-season: after the end of the following regular season);
     row J, second apron: an exception that arose from a sign-and-trade.
   An exception expires a year after the trade that created it (6(j)(1)(i)), so it was created
   on its expiry date one year earlier. The 2026-27 regular season's last day is our estimate. */
const REG_SEASON_ENDS = ["2025-04-13", "2026-04-12", "2027-04-11"];
function tpeLine(t, d = today()) {
  const created = String(Number(t.expires.slice(0, 4)) - 1) + t.expires.slice(4);
  const end = REG_SEASON_ENDS.find((e) => e >= created);           // the regular season it arose in, or the next one
  const late = end ? d > end : false;
  return stricter(late ? "apron1" : null, t.sign_and_trade ? "apron2" : null);
}
let _tpe = null;
/* the exceptions a team may use at all: a team that signed someone with the taxpayer MLE can't
   do anything in rows A to F of the Transaction Restrictions Table (2(e)(2)(iii)(B)), so not an
   exception covered by row F (one whose use hard-caps at the first apron) */
function usableTpesFor(team) {
  const tm = usedTaxpayerMLE(team);
  return tpesFor(team).filter((t) => !(tm && t.line === "apron1"));
}
function tpesFor(team) {
  const all = window.RULES && window.RULES.tpe;
  if (!all || !Object.hasOwn(all, team)) return [];
  const d = today();
  if (!_tpe || _tpe.src !== all || _tpe.d !== d) _tpe = { src: all, d, by: {} };   // searches call this per candidate
  return _tpe.by[team] || (_tpe.by[team] = all[team].filter((t) => d < t.expires).map((t) => ({ ...t, line: tpeLine(t, d) })));
}
const hasTpeData = () => !!(window.RULES && window.RULES.tpe);
/* cash a team has already sent / received in trades this league year, or null if unknown */
function cashSoFar(team) {
  const c = window.RULES && window.RULES.cash;
  if (!c) return null;
  return Object.hasOwn(c, team) ? c[team] : { sent: 0, received: 0 };
}
const REG_SEASON_OPEN = "2026-10-20";   // opening night: the 15-contract limit applies from here
// a team can always play a replacement-level player, so value is floored at 0
const valOf = (p) => (p && typeof p.v === "number" ? Math.max(0, p.v) : 0);
/* Injury range for a team's wins change. valOf is the expected value (what z3 and the searches
   use, so they stay linear). Here each player's remaining games are drawn binomially: gl games
   he can play, each at his availability a; wins = wins per game played x games. Returns the
   expected change and the q-th and (1-q)-th percentiles of n seeded simulations. */
function winsRange(incoming, outgoing, { n = 2000, q = 0.1, seed = 7 } = {}) {
  const side = (ps, sg) => ps.filter((p) => valOf(p) > 0).map((p) => {
    const a = typeof p.a === "number" ? p.a : 1, gl = typeof p.gl === "number" ? p.gl : 0;
    return { a, gl, w: a * gl > 0 ? sg * valOf(p) / (a * gl) : 0, fixed: a * gl > 0 ? 0 : sg * valOf(p) };
  });
  const ps = side(incoming || [], 1).concat(side(outgoing || [], -1));
  const mean = ps.reduce((s, p) => s + p.w * p.a * p.gl + p.fixed, 0);
  let x = seed >>> 0;
  const rnd = () => { x = (x + 0x6D2B79F5) >>> 0; let t = Math.imul(x ^ (x >>> 15), 1 | x); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const sims = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (const p of ps) { let g = 0; for (let j = 0; j < p.gl; j++) if (rnd() < p.a) g++; s += p.w * g + p.fixed; }
    sims[i] = s;
  }
  const simMean = sims.reduce((s, x) => s + x, 0) / n;
  sims.sort();
  const at = (f) => sims[Math.min(n - 1, Math.max(0, Math.round(f * (n - 1))))];
  return { mean, simMean, lo: ps.length ? at(q) : mean, hi: ps.length ? at(1 - q) : mean };
}
/* the range as a small tag under a wins change; empty when there is no spread */
function rangeTag(r) {
  if (!r || r.hi - r.lo < 0.05) return "";
  const s = (x) => (x > 0.05 ? "+" : x < -0.05 ? "−" : "") + Math.abs(x).toFixed(1);
  return `<small class="vrg" title="Middle 80% of 2,000 simulated seasons: each player's remaining games are drawn from his share of games played and known injuries. It covers games missed only, not how well each player plays.">injuries: ${s(r.lo)} to ${s(r.hi)}W</small>`;
}

/* Players in a deal with no value at all (no minutes this season: injured or not yet debuted). The
   wins math counts them as 0, so a deal with one is not "even" in any real sense: say so. */
function unratedTag(ps) {
  const u = (ps || []).filter((p) => p && typeof p.v !== "number");
  if (!u.length) return "";
  const names = u.map((p) => String(p.player).replace(/[&<>"]/g, "")).join(", ");
  return `<small class="vrg" title="${names}: no minutes this season, so no value yet. The wins figures count ${u.length > 1 ? "them" : "him"} as 0, which is unknown, not zero.">no value yet: ${names}</small>`;
}

/* How a side's salary matching is done (CBA Art. VII 6(j)). Each incoming player who needs
   matching is acquired with ONE traded player exception. An exception is built from one
   outgoing player (6(j)(1)(i)) or from several combined, i.e. aggregated (6(j)(1)(ii),(iv)).
   A trade can use several exceptions at once, so outgoing players split into separate groups,
   each with its own allowance. Restrictions apply per group:
     - a team over the second apron after the trade can't aggregate (2(e), table row H);
     - a player acquired in the last two months can't be aggregated (6(j)(4)(i)), but the
       team's other players can;
     - outside Dec 15 to the deadline, a group of 3+ players that brings back fewer players
       may hold at most one minimum-salary contract (6(j)(4)(ii)).
   The search is exhaustive over set partitions of the outgoing players and assignments of
   incoming players to groups; trades are small. Returns the groups found, or null.
   An existing traded player exception (opt.tpes, 6(j)(1)) is one more group with no outgoing
   players and a fixed allowance: players can be absorbed into it, but two exceptions are never
   combined and an exception is never combined with outgoing salaries.
   outs: [{salary, noagg, ms}]  ins: [salary]  opt: {allow, aggBan, noagg, minRule, tpes:[{room}]} */
function findMatching(outs, insIn, opt) {
  const allow = opt.allow;
  // each incoming entry is a salary or {salary, min}; a minimum contract can come in under the
  // minimum-salary exception or as part of a traded player exception, whichever works (6(i), 6(j))
  const ins = insIn.map((x) => (typeof x === "number" ? { salary: x, min: false } : { salary: x.salary, min: !!x.min }));
  const order = ins.map((v, i) => i).sort((a, b) => ins[b].salary - ins[a].salary);
  const needIn = ins.filter((x) => !x.min).reduce((a, x) => a + x.salary, 0);
  const n = outs.length, tpes = opt.tpes || [];
  if (!ins.some((x) => !x.min)) return [];          // everyone can come in under the minimum exception
  if (!n && !tpes.length) return null;
  const label = new Array(n).fill(0);
  let found = null;
  const tryPartition = (k) => {
    const blocks = Array.from({ length: k }, () => ({ out: [], sal: 0, ms: 0, noagg: false, in: [] }));
    label.forEach((b, i) => { const B = blocks[b]; B.out.push(i); B.sal += outs[i].salary; if (outs[i].ms) B.ms++; if (outs[i].noagg) B.noagg = true; });
    for (const B of blocks) {
      B.agg = B.out.length > 1;
      B.ok = B.out.length > 0 && (!B.agg || (!(opt.aggBan) && !(opt.noagg && B.noagg)));
      B.room = B.ok ? allow(B.sal) : -1;
    }
    tpes.forEach((t, ti) => blocks.push({ out: [], sal: 0, ms: 0, noagg: false, in: [], agg: false, ok: true, room: t.room, tpe: ti }));
    if (blocks.reduce((a, B) => a + Math.max(0, B.room), 0) < needIn) return false;
    const rec = (t) => {
      if (t === order.length) {
        if (opt.minRule && blocks.some((B) => B.out.length >= 3 && B.in.length && B.in.length < B.out.length && B.ms > 1)) return false;
        found = blocks.filter((B) => B.in.length).map((B) => (B.tpe === undefined ? { out: B.out.slice(), in: B.in.slice() } : { out: [], in: B.in.slice(), tpe: B.tpe }));
        return true;
      }
      const i = order[t], v = ins[i].salary, seen = new Set();
      if (ins[i].min && rec(t + 1)) return true;    // minimum-salary exception
      for (const B of blocks) {
        if (B.room < v) continue;
        const key = B.room + "|" + B.out.length + "|" + B.ms + "|" + B.in.length + "|" + (B.tpe ?? "");
        if (seen.has(key)) continue;
        seen.add(key);
        B.room -= v; B.in.push(i);
        if (rec(t + 1)) return true;
        B.room += v; B.in.pop();
      }
      return false;
    };
    return rec(0);
  };
  // restricted-growth strings enumerate every set partition exactly once
  const gen = (i, k) => {
    if (i === n) return tryPartition(k);
    for (let b = 0; b <= k && b < n; b++) {
      label[i] = b;
      if (gen(i + 1, Math.max(k, b + 1))) return true;
    }
    return false;
  };
  // pooled first (the common case), then everything
  label.fill(0);
  if (tryPartition(1)) return found;
  return gen(0, 0) ? found : null;
}
// kept for callers that only need "can every incoming player be covered by a single outgoing salary"
function fitsWithoutAggregation(outSals, inSals, allow) {
  return !!findMatching(outSals.map((s) => ({ salary: s })), inSals, { allow, aggBan: true });
}

/* Validate a trade. sides = [{abbr, outgoing:[players], incomingTotal | incoming:[players]}].
   opts.side: check only the listed team's own requirements (used by searches that look at one
     team at a time); trade-level checks (nobody traded, players changing hands) are skipped.
   opts.synthetic: allow made-up players (tests). Otherwise every named outgoing player must be
     on that team's roster with that salary.
   Returns {legal, findings:[{sev,code,msg,clause}], perTeam:[{abbr,before,after,tier,groups}]}. */
/* Canonical records: every player resolves to the league's own record (by ID, else by name),
   and every field a caller supplied must agree with it. All rules then read the canonical
   record, so a caller can't change a salary, a name (to dodge a restriction) or a flag. */
let _index = null;
function playerIndex() {
  if (_index && _index.src === window.ROSTERS) return _index;
  const byId = new Map(), byName = new Map();
  for (const [team, ps] of Object.entries(window.ROSTERS)) for (const rec of ps) {
    if (rec.id) byId.set(rec.id, { team, rec });
    byName.set(rec.player, { team, rec });
  }
  return (_index = { src: window.ROSTERS, byId, byName });
}
function canonical(p) {
  const I = playerIndex();
  const hit = (p.id && I.byId.get(p.id)) || (p.player && I.byName.get(p.player));
  if (!hit) return null;
  const c = hit.rec;
  if (p.player !== undefined && p.player !== c.player) return null;                  // e.g. Curry's ID with another name
  if (p.salary !== undefined && Math.abs(p.salary - c.salary) > 1) return null;
  for (const k of ["min", "ms"]) if (p[k] !== undefined && !!p[k] !== !!c[k]) return null;
  if (p.yrs && JSON.stringify(p.yrs) !== JSON.stringify(c.yrs)) return null;
  return hit;
}
function rosterEntry(team, p) {
  const hit = canonical(p);
  return hit && hit.team === team ? hit.rec : null;
}
const pkey = (p) => p.player || p.id;
/* Input schema, checked before anything else reads the input: returns the first problem found
   ("where: what"), or null. A trade is a non-empty list of sides; a side is a plain object with
   a team code string, an outgoing list of player objects and either an incoming list of player
   objects or (single-team what-ifs) a finite, non-negative incomingTotal. A player object names
   a player (string player and/or id) or, in side mode, gives a bare salary; any salary, flag or
   contract list it carries has the right type. */
function shapeProblem(sides, opts = {}) {
  const obj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
  const money = (x) => typeof x === "number" && Number.isFinite(x) && x >= 0;
  const player = (p, where) => {
    if (!obj(p)) return `${where}: a player must be an object`;
    if (p.player !== undefined && typeof p.player !== "string") return `${where}: player must be a string`;
    if (p.id !== undefined && !(typeof p.id === "string" || Number.isInteger(p.id))) return `${where}: id must be a number or string`;
    if (p.salary !== undefined && !money(p.salary)) return `${where}: salary must be a non-negative number`;
    for (const k of ["min", "ms"]) if (p[k] !== undefined && typeof p[k] !== "boolean") return `${where}: ${k} must be true or false`;
    if (p.yrs !== undefined && !(Array.isArray(p.yrs) && p.yrs.every(money))) return `${where}: yrs must be a list of salaries`;
    if (p.player === undefined && p.id === undefined && p.salary === undefined) return `${where}: a player needs a name, an id or a salary`;
    return null;
  };
  if (!Array.isArray(sides) || !sides.length) return "trade: must be a non-empty list of sides";
  for (let i = 0; i < sides.length; i++) {
    const s = sides[i], w = `side ${i + 1}`;
    if (!obj(s)) return `${w}: must be an object`;
    if (typeof s.abbr !== "string" || !s.abbr) return `${w}: abbr must be a team code string`;
    if (!Array.isArray(s.outgoing)) return `${w}: outgoing must be a list`;
    if (s.incoming !== undefined && !Array.isArray(s.incoming)) return `${w}: incoming must be a list`;
    if (s.incoming === undefined && s.incomingTotal !== undefined && !money(s.incomingTotal)) return `${w}: incomingTotal must be a non-negative number`;
    if (s.incoming === undefined && s.incomingTotal === undefined && opts.side) return `${w}: needs incoming or incomingTotal`;
    for (const k of ["cashOut", "cashIn"]) if (s[k] !== undefined && !money(s[k])) return `${w}: ${k} must be a non-negative number`;
    for (const [k, list] of [["outgoing", s.outgoing], ["incoming", s.incoming || []]])
      for (let j = 0; j < list.length; j++) { const e = player(list[j], `${w} ${k} ${j + 1}`); if (e) return e; }
    // draft picks (picks.js): optional lists of {y, r, orig[, prot]}
    for (const k of ["picksOut", "picksIn"]) if (s[k] !== undefined) {
      if (!Array.isArray(s[k])) return `${w}: ${k} must be a list`;
      for (let j = 0; j < s[k].length; j++) {
        const e = window.PICKS_ENG ? window.PICKS_ENG.shape(s[k][j], `${w} ${k} ${j + 1}`) : null;
        if (e) return e;
      }
    }
  }
  return null;
}
/* Trade salary for the RECEIVING team (rookie scale extension "poison pill"): until the extension
   starts, the receiving team counts the average of this season's salary and every extension
   year (p.rx marks the extension, p.yrs holds the years); the sending team counts his salary.
   Matching and cap room use this; Team Salary after the trade uses his real salary. */
function tradeSalaryIn(p) {
  return p && p.rx && Array.isArray(p.yrs) && p.yrs.length > 1 ? Math.round(p.yrs.reduce((a, y) => a + y, 0) / p.yrs.length) : (p ? p.salary : 0);
}
function validateTrade(sidesIn, opts = {}) {
  let sides = sidesIn;
  const findings = [], perTeam = [];
  const d = today();
  const err = (code, abbr, msg, extra = {}) => findings.push({ sev: "error", code, abbr, msg, clause: CLAUSE.RESTRICT, ...extra });
  const bad = shapeProblem(sidesIn, opts);
  if (bad) {
    err("BAD_INPUT", "", `Malformed trade (${bad}).`);
    return { legal: false, findings, perTeam };
  }
  // a whole trade is about the teams that take part: a team the UI shows but that sends and
  // receives nobody is not in the transaction, so none of its rules (e.g. a hard cap) apply
  const hasPicks = (x) => (x.picksOut && x.picksOut.length) || (x.picksIn && x.picksIn.length);
  if (!opts.side) sides = sides.filter((x) => x.outgoing.length || (x.incoming && x.incoming.length) || x.cashOut || x.cashIn || hasPicks(x));
  if (!validDate(d)) {
    err("BAD_DATE", "", `${d} is not a real date.`);
    return { legal: false, findings, perTeam };
  }
  if (d < SEASON_OPEN || d >= SEASON_END) err("OUT_OF_SEASON", sides[0] ? sides[0].abbr : "",
    `Cap Lab models the 2026-27 league year (Jul 1, 2026 to Jun 30, 2027); ${niceDate(d)} ${d.slice(0, 4)} is outside it.`);
  const afterDeadline = d > TRADE_DEADLINE && d < SEASON_END;
  const minRule = !(d >= MIN_AGG_OPEN && d <= TRADE_DEADLINE);      // 6(j)(4)(ii) is off from Dec 15 to the deadline
  // ---- integrity: resolve every player to the league's record; real salaries; each player once
  if (!opts.synthetic) {
    sides = sides.map((side) => {
      const fix = (p, own) => {
        if (!p.player && !p.id) {
          if (!opts.side) err("UNKNOWN_PLAYER", side.abbr, "A trade has to name its players.");
          return p;                                   // anonymous salary: single-team what-ifs only
        }
        const hit = canonical(p);
        if (!hit || (own && hit.team !== side.abbr)) {
          err("UNKNOWN_PLAYER", side.abbr, `${p.player || "A player"} is not on ${own ? side.abbr + "'s" : "any team's"} books as given.`, { player: p.player });
          return p;
        }
        return hit.rec;
      };
      return { ...side, outgoing: side.outgoing.map((p) => fix(p, true)), incoming: side.incoming && side.incoming.map((p) => fix(p, false)) };
    });
  }
  const seen = new Map(), abbrs = new Set();
  for (const side of sides) {
    if (abbrs.has(side.abbr)) err("DUPLICATE_SIDE", side.abbr, `${side.abbr} appears twice in this trade.`);
    abbrs.add(side.abbr);
    for (const p of side.outgoing) {
      if (!Number.isFinite(p.salary) || p.salary < 0) err("BAD_SALARY", side.abbr, `${p.player || "A player"} has an invalid salary.`);
      const key = pkey(p);
      if (!key) continue;
      if (seen.has(key)) err("DUPLICATE", side.abbr, `${p.player} appears more than once in this trade.`, { player: p.player });
      seen.set(key, side.abbr);
    }
  }
  for (const side of sides) if (!Object.hasOwn(window.ROSTERS, side.abbr)) err("UNKNOWN_TEAM", String(side.abbr), `${side.abbr} is not an NBA team.`);
  if (findings.some((f) => f.code === "UNKNOWN_TEAM")) return { legal: false, findings, perTeam };
  if (!opts.side) {
    // a whole trade: at least two teams, every team lists who it gets, and every player sent
    // goes to exactly one other team in the trade (single-team what-ifs use { side: true })
    if (!sides.some((x) => x.outgoing.length || (x.picksOut && x.picksOut.length))) err("EMPTY", sides[0] ? sides[0].abbr : "", "Nobody is being traded.");
    if (sides.length < 2) err("ONE_TEAM", sides[0] ? sides[0].abbr : "", "A trade needs at least two teams.");
    if (!sides.every((x) => Array.isArray(x.incoming))) err("INCOMPLETE", sides[0] ? sides[0].abbr : "", "Every team in a trade must list the players it gets.");
    else {
      const inn = new Map();
      for (const side of sides) for (const p of side.incoming) {
        const key = pkey(p);
        if (seen.get(key) === side.abbr) err("OWN_TEAM", side.abbr, `${p.player} can't be traded to his own team.`, { player: p.player });
        else if (!seen.has(key)) err("NOT_SENT", side.abbr, `${p.player} comes in to ${side.abbr} but nobody sends him.`, { player: p.player });
        if (inn.has(key)) err("DUPLICATE", side.abbr, `${p.player} goes to two teams.`, { player: p.player });
        inn.set(key, side.abbr);
      }
      for (const [key, from] of seen) if (!inn.has(key)) err("NOT_RECEIVED", from, `A player ${from} sends has no destination.`);
    }
  }
  for (const side of sides) {
    const before = teamSalary(side.abbr), beforeApron = apronSalary(side.abbr);
    const outTot = side.outgoing.reduce((a, p) => a + p.salary, 0);
    // two incoming figures: Team Salary impact (his salary) and trade salary (what matching and
    // cap room count for this team; differs for a poison-pill player, see tradeSalaryIn)
    const inTot = side.incoming ? side.incoming.reduce((a, p) => a + p.salary, 0) : side.incomingTotal;
    const inTrade = side.incoming ? side.incoming.reduce((a, p) => a + tradeSalaryIn(p), 0) : side.incomingTotal;
    const inMin = side.incoming ? side.incoming.filter((p) => p.min).reduce((a, p) => a + p.salary, 0) : 0;
    const inMatch = inTrade - inMin;          // what salary matching has to cover at most
    // incoming players for matching (or one lump if only a total is known); minimum contracts may
    // use the minimum-salary exception or join a traded player exception
    const inSals = side.incoming ? side.incoming.map((p) => ({ salary: tradeSalaryIn(p), min: !!p.min })) : (inMatch > 0 ? [inMatch] : []);
    // Apron Team Salary moves with each player's unlikely incentives (p.ui): they leave and arrive with him
    const uiOf = (ps) => (ps || []).reduce((a, p) => a + ((p && p.ui) || 0), 0);
    const outUi = uiOf(side.outgoing), inUi = uiOf(side.incoming);
    const after = before - outTot + inTot, afterApron = beforeApron - outTot - outUi + inTot + inUi;
    perTeam.push({ abbr: side.abbr, before, after, afterApron, outTot, inTot, inTrade,
                   tier: tierFor(after, afterApron), nOut: side.outgoing.length });

    // apron tests use Apron Team Salary after the trade (2(e)(1)): a team that ends over the first
    // apron gets only the standard exception at 100% with no $250K (6(j)(3)). A team over it now
    // but under it after the trade can use the expanded exception, group by group.
    const apron1 = afterApron > S.apron1;
    const apron2 = afterApron > S.apron2;
    // cap room (6(j)(1)(v)): the players it takes must fit in room + $250K; minimum contracts can
    // come in under the minimum exception (6(i)) on top, which 6(j)(1)(v) doesn't rule out
    const absorbs = before - outTot + (inTrade - inMin) <= S.cap + ROOM_CUSHION;
    // over the first apron after the trade: 100%, no $250K (6(j)(3)). A team that signed someone
    // with the taxpayer MLE this season can't use the expanded exception (2(e)(2)(iii)(B)), so it
    // gets the standard 100% + $250K.
    const tmle = usedTaxpayerMLE(side.abbr);
    const allow = (o) => (apron1 ? o : tmle ? o + 250000 : matchingCap(o));
    const pooled = allow(outTot);
    const rule = apron1 ? "100% (at/over the first apron)" : tmle ? "100% + $250K (used the taxpayer MLE, so no expanded matching)" : "tiered below-apron matching";
    const outs = side.outgoing.map((p) => {
      const r = p.player ? restrictionFor(side.abbr, p.player) : null;
      return { salary: p.salary, ms: !!(p.ms || p.min), noagg: !!(r && r.kind === "noagg"), player: p.player };
    });
    if (outTot > before || outTot > beforeApron) err("OVER_PAYROLL", side.abbr, `${side.abbr} sends out more salary than it has.`);
    // existing traded player exceptions this team may use in this trade (6(j)(1)): one whose use
    // would hard-cap the team at a line it ends above is out (2(e))
    const tp = usableTpesFor(side.abbr).filter((t) => !t.line || afterApron <= lineVal(t.line));
    const tpRoom = (list) => list.map((t) => ({ room: t.amount + (apron1 ? 0 : 250000) }));
    let groups = null, plan = null;
    if (!absorbs && inSals.length) {
      // add the restrictions one at a time so the error names the rule that actually blocks it
      const stages = [
        ["TRADE_MATCH", {}],
        ["AGGREGATION", { aggBan: apron2 }],
        ["NO_AGG", { aggBan: apron2, noagg: true }],
        ["MIN_AGG", { aggBan: apron2, noagg: true, minRule }],
      ];
      for (const [code, o] of stages) {
        groups = findMatching(outs, inSals, { allow, tpes: tpRoom(tp), ...o });
        if (groups) continue;
        if (code === "TRADE_MATCH") findings.push({ sev: "error", code, abbr: side.abbr,
          msg: `${side.abbr} takes in ${fmt(inMatch)}${inMin ? ` (plus ${fmt(inMin)} in minimum contracts, which don't need matching)` : ""} but its outgoing salaries can't cover it (combined, they allow at most ${fmt(pooled)}; ${rule})${tp.length ? `, and no traded player exception fits (largest ${fmt(Math.max(...tpRoom(tp).map((t) => t.room)))})` : ""}.`,
          clause: apron1 ? CLAUSE.APRON1 : CLAUSE.MATCH });
        else if (code === "AGGREGATION") findings.push({ sev: "error", code, abbr: side.abbr,
          msg: `${side.abbr} would be over the second apron after this trade, so each incoming player must be covered by a single outgoing salary; this trade needs salaries combined.`,
          clause: CLAUSE.AGG });
        else if (code === "NO_AGG") for (const o of outs.filter((x) => x.noagg)) {
          const r = restrictionFor(side.abbr, o.player);
          findings.push({ sev: "error", code, abbr: side.abbr, player: o.player, until: r.until,
            msg: `${o.player} can't be combined with other salaries until ${niceDate(r.until)} (${r.why}), and this trade only works if his salary is combined.`, clause: CLAUSE.NOAGG });
        }
        else findings.push({ sev: "error", code, abbr: side.abbr,
          msg: `${side.abbr} combines three or more salaries for fewer players, and until Dec 15 such a group may include only one minimum-salary contract.`,
          clause: CLAUSE.MINAGG });
        break;
      }
    }
    // hard caps this trade triggers (2(e)). Several matching plans can be legal; the team picks the
    // one with the mildest consequence. Look for a plan that triggers nothing (no aggregation, no
    // exception that carries a hard cap, every group within the standard 100% + $250K so the expanded
    // exception isn't used, the rest absorbed into exceptions), then one that triggers at most the second apron, before settling for the plan
    // found above. Each retry is an exhaustive search over the plans with that consequence.
    const salIn = (i) => (typeof inSals[i] === "number" ? inSals[i] : inSals[i].salary);
    const planOf = (g, list) => {
      let line = null; const why = [];
      // the expanded exception (6(j)(3)) is used when a group takes back more than the standard
      // 100% + $250K of its outgoing salary (6(j)(1)); that hard-caps the team at the first apron
      const exp = g.filter((x) => x.tpe === undefined).map((x) => ({ o: x.out.reduce((a, i) => a + outs[i].salary, 0), in: x.in.reduce((b, i) => b + salIn(i), 0) }))
        .filter((x) => x.in > x.o + 250000);
      if (exp.length) { line = stricter(line, "apron1"); why.push({ line: "apron1", text: `uses the expanded traded player exception (takes back ${exp.map((x) => `${fmt(x.in)} for ${fmt(x.o)}`).join(", ")}, more than 100% + $250K)` }); }
      if (g.some((x) => x.out.length > 1)) { line = stricter(line, "apron2"); why.push({ line: "apron2", text: "combines salaries to match" }); }
      for (const x of g) if (x.tpe !== undefined && list[x.tpe].line) {
        const t = list[x.tpe];
        line = stricter(line, t.line);
        why.push({ line: t.line, text: `uses the ${t.from} exception (${t.line === "apron1" ? "after the end of the regular season it arose in" : "from a sign-and-trade"})` });
      }
      return { groups: g, list, line, why };
    };
    if (groups) {
      plan = planOf(groups, tp);
      const full = { allow, aggBan: apron2, noagg: true, minRule };
      const std = (o) => Math.min(allow(o), o + 250000);   // the standard exception only, group by group
      const plain = tp.filter((t) => !t.line), notPrior = tp.filter((t) => t.line !== "apron1");
      // searches (side mode) only need the verdict, which doesn't depend on the plan chosen
      for (const [list, agg] of opts.side && !opts.triggers ? [] : [[plain, true], [notPrior, false]]) {
        if (!plan.line) break;
        const g = findMatching(outs, inSals, { ...full, aggBan: full.aggBan || agg, tpes: tpRoom(list), allow: std });
        const p2 = g && planOf(g, list);
        if (p2 && (LINE_RANK[p2.line] || 0) < LINE_RANK[plan.line]) plan = p2;
      }
      groups = plan.groups;
    }
    const PT = perTeam[perTeam.length - 1];
    PT.groups = groups && groups.map((g) => ({ out: g.out.map((i) => side.outgoing[i].player),
      in: g.in.map((i) => (side.incoming ? side.incoming[i].player : inMatch)), ...(g.tpe !== undefined ? { tpe: plan.list[g.tpe].from } : {}) }));
    PT.tpeUsed = groups ? groups.filter((g) => g.tpe !== undefined).map((g) => {
      const t = plan.list[g.tpe], used = g.in.reduce((a, i) => a + salIn(i), 0);
      return { from: t.from, amount: t.amount, expires: t.expires, used };
    }) : [];
    for (const u of PT.tpeUsed) findings.push({ sev: "info", code: "TPE_USED", abbr: side.abbr,
      msg: `${side.abbr} absorbs ${fmt(u.used)} into its ${fmt(u.amount)} traded player exception from ${u.from} (expires ${niceDate(u.expires)}, ${u.expires.slice(0, 4)}).`, clause: CLAUSE.TPE });
    // cash (Art. VII): per-season limits, sent and received counted separately; no cash out above the second apron
    const cOut = side.cashOut || 0, cIn = side.cashIn || 0, hist = cashSoFar(side.abbr);
    PT.cashOut = cOut; PT.cashIn = cIn;
    if (cOut && apron2) findings.push({ sev: "error", code: "CASH_APRON2", abbr: side.abbr,
      msg: `${side.abbr} would be over the second apron after this trade, so it can't send cash in it.`, clause: CLAUSE.CASH_APRON2 });
    for (const [amt, k, verb] of [[cOut, "sent", "send"], [cIn, "received", "receive"]]) {
      if (!amt) continue;
      const so = hist ? hist[k] : 0, left = S.cashLimit - so;
      if (amt > left) findings.push({ sev: "error", code: "CASH_LIMIT", abbr: side.abbr, left, k,
        msg: `${side.abbr} can ${verb} at most ${fmt(Math.max(0, left))} more in cash this season (${fmt(so)} ${k} so far, limit ${fmt(S.cashLimit)}); this trade has ${fmt(amt)}.`, clause: CLAUSE.CASH });
    }
    if ((cOut || cIn) && !hist) findings.push({ sev: "warn", code: "CASH_UNKNOWN", abbr: side.abbr,
      msg: `Cash already ${cOut ? "sent" : "received"} by ${side.abbr} this season is not available, so only this trade's amount is checked.`, clause: CLAUSE.CASH });
    // hard caps: the team's current one, plus what this trade triggers
    const had = window.RULES && window.RULES.hardCaps && Object.hasOwn(window.RULES.hardCaps, side.abbr) ? window.RULES.hardCaps[side.abbr] : null;
    const why = plan ? plan.why.slice() : [];
    if (cOut) why.push({ line: "apron2", text: `sends ${fmt(cOut)} in cash` });
    const trig = why.reduce((a, w) => stricter(a, w.line), null);
    PT.hardCap = had; PT.hardCapAfter = stricter(had, trig); PT.triggers = why;
    if (trig && (LINE_RANK[trig] || 0) > (LINE_RANK[had] || 0)) {
      const w = why.filter((x) => x.line === trig).map((x) => x.text).join("; ");
      findings.push({ sev: "warn", code: "HARD_CAP_NEW", abbr: side.abbr, line: lineVal(trig),
        msg: `${side.abbr} becomes hard-capped at the ${trig === "apron2" ? "second" : "first"} apron (${fmtM(lineVal(trig))}) for the rest of the season: it ${w}.`,
        clause: trig === "apron2" ? CLAUSE.HARDCAP2 : CLAUSE.HARDCAP1 });
    }
    // the cap the team must stay under in this trade: its current one and any this trade triggers
    // (cash above the second apron has its own error)
    const lineKey = stricter(had, plan && plan.line), line = lineVal(lineKey);
    if (line && afterApron > line) {
      findings.push({ sev: "error", code: "HARD_CAP", abbr: side.abbr, line, over: afterApron - line,
        msg: `${side.abbr} is hard-capped at the ${line === S.apron2 ? "second" : "first"} apron (${fmtM(line)}) and would end at ${fmt(afterApron)}.`,
        clause: CLAUSE.HARDCAP });
    }
    // roster size (Art. XXIX): standard contracts after the trade; a team over the limit has to
    // waive someone to complete the deal, and one under 14 has two weeks to sign players. Only a
    // trade that adds to the count is flagged: a team already over the limit (stale data, or a
    // pending waiver) isn't told that every trade needs a waiver
    if (side.incoming && Object.hasOwn(window.ROSTERS, side.abbr)) {
      const now = window.ROSTERS[side.abbr].length, n = now - side.outgoing.length + side.incoming.length;
      const max = d < REG_SEASON_OPEN ? S.rosterMaxOff : S.rosterMax;
      PT.roster = { before: now, after: n, max };
      if (n > max && n > now) findings.push({ sev: "warn", code: "ROSTER_MAX", abbr: side.abbr, over: n - max,
        msg: `${side.abbr} would have ${n} ${d < REG_SEASON_OPEN ? "players" : "standard contracts"} (limit ${max}), so it must waive ${n - max === 1 ? "a player" : n - max + " players"} to complete the trade.`, clause: CLAUSE.ROSTER });
      else if (d >= REG_SEASON_OPEN && n < S.rosterMin && n < now) findings.push({ sev: "warn", code: "ROSTER_MIN", abbr: side.abbr,
        msg: `${side.abbr} would have ${n} standard contracts. Teams can carry 12 or 13 for up to two weeks at a time (28 days a season), then must be back to 14${n < 12 ? "; fewer than 12 means signing players right away" : ""}.`, clause: CLAUSE.ROSTER });
    }
    // poison pill: enforced above (matching and cap room use his trade salary); say so
    for (const p of side.incoming || []) if (tradeSalaryIn(p) !== p.salary)
      findings.push({ sev: "info", code: "POISON_PILL", abbr: side.abbr, player: p.player,
        msg: `${p.player} signed a rookie scale extension that hasn't started, so ${side.abbr} counts him at ${fmt(tradeSalaryIn(p))} for matching and cap room (average of ${p.yrs.length} seasons), not his ${fmt(p.salary)} salary.`,
        clause: CLAUSE.POISON });
    for (const p of side.outgoing) {
      if (!p.player) continue;
      const r = restrictionFor(side.abbr, p.player);
      if (r && r.kind === "ban") {
        findings.push({ sev: "error", code: "RESTRICTED", abbr: side.abbr, player: p.player, until: r.until,
          msg: `${p.player} can't be traded until ${niceDate(r.until)} (${r.why}).`, clause: CLAUSE.RESTRICT });
      }
      if (afterDeadline && p.yrs && p.yrs.length === 1) {
        findings.push({ sev: "error", code: "EXPIRING", abbr: side.abbr, player: p.player,
          msg: `${p.player} is in the last season of his contract, and those players can't be traded after the deadline.`, clause: CLAUSE.EXPIRING });
      }
    }
    if (absorbs && inTot > pooled) {
      findings.push({ sev: "info", code: "ROOM", abbr: side.abbr,
        msg: `${side.abbr} ends under the cap and absorbs ${fmt(inTot)} into cap room (no matching needed).`,
        clause: CLAUSE.ROOM });
    }
  }
  if (!opts.side && sides.some((x) => x.cashOut || x.cashIn)) {
    const sent = sides.reduce((a, x) => a + (x.cashOut || 0), 0), got = sides.reduce((a, x) => a + (x.cashIn || 0), 0);
    if (sent !== got) findings.push({ sev: "error", code: "CASH_UNBALANCED", abbr: sides[0].abbr,
      msg: `Teams send ${fmt(sent)} in cash but receive ${fmt(got)}.`, clause: CLAUSE.CASH_BAL });
  }
  // draft picks: ownership, the seven-year window, protections, Stepien (picks.js)
  if (sides.some(hasPicks)) {
    if (window.PICKS_ENG) window.PICKS_ENG.check(sides, findings, opts);
    else err("PICKS_UNAVAILABLE", sides[0].abbr, "Draft picks can't be checked on this page.");
  }
  if (afterDeadline) {
    const closed = sides.filter((x) => !(seasonOver(x.abbr) && d > seasonOver(x.abbr)));
    if (closed.length) findings.push({ sev: "error", code: "DEADLINE", abbr: closed[0].abbr,
      msg: `The trade deadline (${niceDate(TRADE_DEADLINE)}) has passed; ${closed.map((x) => x.abbr).join(", ")} can trade again once ${closed.length > 1 ? "their seasons end" : "its season ends"}.`, clause: CLAUSE.RESTRICT });
  }
  const legal = !findings.some((f) => f.sev === "error");
  return { legal, findings, perTeam };
}

// ---- search (the differentiator) ----------------------------------------
function* combosUpTo(arr, k) {
  const n = arr.length;
  const rec = function* (start, chosen) {
    yield chosen;
    if (chosen.length === k) return;
    for (let i = start; i < n; i++) yield* rec(i + 1, chosen.concat([i]));
  };
  yield* rec(0, []);
}

/* Cheapest legal outgoing package so `abbr` can take in `incomingTotal`.
   Returns {feasible, outgoing, outTot, after, tier} or {feasible:false}. */
function findAcquisition(abbr, incomingTotal, { maxOut = 4, mustKeep = [] } = {}) {
  const roster = (Object.hasOwn(window.ROSTERS, abbr) ? window.ROSTERS[abbr] : []).filter((p) => !mustKeep.includes(p.player));
  let best = null;
  for (const combo of combosUpTo(roster, maxOut)) {
    const outgoing = combo.map((i) => roster[i]);
    const r = validateTrade([{ abbr, outgoing, incomingTotal }], { side: true });
    if (!r.legal) continue;
    const outTot = outgoing.reduce((a, p) => a + p.salary, 0);
    if (!best || outTot < best.outTot) {
      best = { feasible: true, outgoing, outTot, incomingTotal,
               after: teamSalary(abbr) - outTot + incomingTotal };
    }
  }
  if (!best) return { feasible: false };
  best.tier = tierOf(best.after);
  return best;
}

/* Enumerate EVERY legal 2-team trade in which `acq` acquires `target`
   (a {player,salary,id} on team `from`). Complete up to maxOut players sent. */
function enumerateTwoTeam(acq, from, target, maxOut = 4) {
  const roster = window.ROSTERS[acq] || [];
  const out = [];
  for (const combo of combosUpTo(roster, maxOut)) {
    const outgoing = combo.map((i) => roster[i]);
    const outTot = outgoing.reduce((a, p) => a + p.salary, 0);
    const sides = [
      { abbr: acq, outgoing, incoming: [target] },
      { abbr: from, outgoing: [target], incoming: outgoing },
    ];
    const r = validateTrade(sides);
    if (!r.legal) continue;
    out.push({
      teams: 2, via: null, outgoing, outTot,
      afterA: teamSalary(acq) - outTot + target.salary,
      afterB: teamSalary(from) - target.salary + outTot,
    });
  }
  out.sort((x, y) => x.outgoing.length - y.outgoing.length || x.outTot - y.outTot);
  return out;
}

/* Is one team's side of a trade legal? (outgoing salaries + a single incoming total) */
function sideLegal(team, outgoingSalaries, incoming) {
  // validateTrade reads p.salary from each outgoing item. Wrap the raw numbers
  // (passing bare numbers made every comparison NaN and every trade "legal").
  const outgoing = outgoingSalaries.map((s) => (typeof s === "number" ? { salary: s } : s));
  // `incoming` is a list of players (so minimum contracts can be exempted) or a plain total
  return validateTrade([Array.isArray(incoming) ? { abbr: team, outgoing, incoming } : { abbr: team, outgoing, incomingTotal: incoming }], { side: true }).legal;
}

/* Full check of one package: legal for the acquirer AND every source team
   (with routing). Returns the routing map, or null if any side is illegal. */
function routePackage(acq, targets, outgoing) {
  const sources = [...new Set(targets.map((t) => t.team))];
  const totalIn = targets.reduce((a, t) => a + t.salary, 0);
  const outTot = outgoing.reduce((a, p) => a + p.salary, 0);
  if (!sideLegal(acq, outgoing, targets)) return null;
  const srcTargets = {};
  sources.forEach((s) => srcTargets[s] = targets.filter((t) => t.team === s));
  if (sources.length === 1) return sideLegal(sources[0], srcTargets[sources[0]], outgoing) ? { [sources[0]]: outgoing } : null;
  return assignToSources(outgoing, sources, srcTargets);
}

/* Smallest outgoing salary that legally matches `incoming` for a below-apron team. */
function minOutgoingFor(incoming) {
  let lo = 0, hi = Math.max(incoming, 1);
  while (lo < hi) { const m = Math.floor((lo + hi) / 2); if (matchingCap(m) >= incoming) hi = m; else lo = m + 1; }
  return lo;
}

/* Enumerate every legal way for `acq` to acquire ALL of `targets`
   (each = {player,salary,id,team}; may be on different teams -> multi-team).
   Returns {trades:[{outgoing,outTot,routing}], sources, totalIn, error?}. */
function enumerateAcquire(acq, targets, opts = {}) {
  if (typeof opts === "number") opts = { maxOut: opts };
  const maxOut = opts.maxOut || 4, protect = new Set(opts.protect || []), sort = opts.sort || "fair";
  if (!targets.length) return { trades: [], sources: [], totalIn: 0 };
  const sources = [...new Set(targets.map((t) => t.team))];
  if (sources.includes(acq)) return { error: "A target is already on the acquiring team." };
  const blocked = targets.map((t) => ({ t, r: restrictionFor(t.team, t.player) })).filter((x) => x.r && x.r.kind === "ban");
  if (blocked.length) return { blocked: blocked.map((x) => ({ player: x.t.player, until: x.r.until, why: x.r.why })), sources, totalIn: 0, trades: [] };
  const all = window.ROSTERS[acq] || [];
  const roster = all.filter((p) => !protect.has(p.player) && restrictionFor(acq, p.player)?.kind !== "ban");
  const excluded = all.length - roster.length;
  const totalIn = targets.reduce((a, t) => a + t.salary, 0);
  const vIn = targets.reduce((a, t) => a + valOf(t), 0);
  const srcTargets = {};
  sources.forEach((s) => srcTargets[s] = targets.filter((t) => t.team === s));
  const trades = [];
  for (const combo of combosUpTo(roster, maxOut)) {
    // the empty package is a real option: cap room, or minimum contracts coming in
    const outgoing = combo.map((i) => roster[i]);
    const outTot = outgoing.reduce((a, p) => a + p.salary, 0);
    if (!sideLegal(acq, outgoing, targets)) continue;                        // acquirer's side
    // every legal routing of the package between the source teams; keep the most even one
    const routings = sources.length === 1
      ? (sideLegal(sources[0], srcTargets[sources[0]], outgoing) ? [{ [sources[0]]: outgoing }] : [])
      : [...routingsToSources(outgoing, sources, srcTargets)];
    if (!routings.length) continue;
    let best = null;
    for (const routing of routings) {
      // value change (wins, rest of season) for every team in the deal
      const delta = { [acq]: vIn - outgoing.reduce((a, p) => a + valOf(p), 0) };
      for (const s of sources) delta[s] = routing[s].reduce((a, p) => a + valOf(p), 0) - srcTargets[s].reduce((a, p) => a + valOf(p), 0);
      const fairness = Math.max(...Object.values(delta).map(Math.abs));
      if (!best || fairness < best.fairness) best = { routing, delta, fairness };
    }
    trades.push({ outgoing, outTot, routing: best.routing, routings: routings.length, multi: sources.length > 1, delta: best.delta, fairness: best.fairness });
  }
  const by = {
    fair: (a, b) => a.fairness - b.fairness || a.outgoing.length - b.outgoing.length,
    gain: (a, b) => b.delta[acq] - a.delta[acq] || a.outgoing.length - b.outgoing.length,
    players: (a, b) => a.outgoing.length - b.outgoing.length || a.outTot - b.outTot,
    salary: (a, b) => a.outTot - b.outTot,
  };
  trades.sort(by[sort] || by.fair);
  return { trades, sources, totalIn, vIn, excluded };
}
/* Every legal way to split `outgoing` between the source teams (each source must take a legal
   package for the targets it sends). Yields routings; callers pick the one they want. */
function* routingsToSources(outgoing, sources, srcTargets) {
  const n = outgoing.length, k = sources.length, total = Math.pow(k, n);
  for (let mask = 0; mask < total; mask++) {
    const assign = {}; sources.forEach((s) => assign[s] = []);
    let m = mask;
    for (let i = 0; i < n; i++) { assign[sources[m % k]].push(outgoing[i]); m = Math.floor(m / k); }
    let ok = true;
    for (const s of sources) {
      if (!sideLegal(s, srcTargets[s], assign[s])) { ok = false; break; }
    }
    if (ok) yield assign;
  }
}
function assignToSources(outgoing, sources, srcTargets) {
  for (const a of routingsToSources(outgoing, sources, srcTargets)) return a;
  return null;
}

function headshot(id) {
  return id ? `https://cdn.nba.com/headshots/nba/latest/260x190/${id}.png` : null;
}
function initials(name) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
}

// expose


/* ---- would the team actually move him? ------------------------------------
   Cap rules decide what's legal; these are the usual reasons a team says no.
   level 2 = treated as off limits unless you ask for him by name. */
const SEASON_START = 2026;
function keepReason(team, p) {
  if (!p) return null;
  const roster = [...(Object.hasOwn(window.ROSTERS, team) ? window.ROSTERS[team] : [])].sort((a, b) => valOf(b) - valOf(a));
  const rank = roster.findIndex((x) => x.player === p.player);
  const why = []; let level = 0;
  if (p.dr && p.dr[0] >= SEASON_START - 2 && p.dr[1] <= 10) { level = 2; why.push(`No. ${p.dr[1]} pick in ${p.dr[0]}`); }
  if (rank === 0 && valOf(p) >= 2) { level = 2; why.push(`${team}'s most valuable player this season`); }
  else if (rank === 1 && valOf(p) >= 4) { level = 2; why.push(`one of ${team}'s two best players this season`); }
  if (!level && p.age != null && p.age <= 22 && p.dr && p.dr[1] <= 30) { level = 1; why.push(`${p.age}, on his rookie deal, No. ${p.dr[1]} pick in ${p.dr[0]}`); }
  return level ? { level, text: why.join("; ") } : null;
}
const isCore = (team, p) => (keepReason(team, p)?.level || 0) >= 2;
/* contract shape */
const yearsLeft = (p) => (p.yrs ? p.yrs.length : 1);
const owedTotal = (p) => (p.yrs ? p.yrs.reduce((a, y) => a + y, 0) : p.salary);
function contractNote(p) {
  const n = yearsLeft(p), last = SEASON_START + n;
  const yr = (i) => `${SEASON_START + i}-${String(SEASON_START + i + 1).slice(2)}`;
  const opts = p.opt ? [...p.opt].map((c, i) => [c, i]).filter(([c, i]) => i > 0 && (c === "P" || c === "T")) : [];
  let o = "";
  if (opts.length) {
    const kind = opts[0][0] === "P" ? "player" : "team";
    o = opts.length === 1 ? ` (${kind} option ${yr(opts[0][1])})` : ` (${kind} options from ${yr(opts[0][1])})`;
  }
  return (n === 1 ? "expiring" : `through ${last - 1}-${String(last).slice(2)}`) + o;
}

/* ---- luxury tax -------------------------------------------------------------
   2023 CBA schedule: rates per $1 over the tax line, in brackets that grow with
   the cap; repeaters pay $1 more in every bracket. An estimate on today's payroll
   (the real bill uses the season-end figure). */
const isRepeater = (team) => !!(window.RULES && (window.RULES.repeaters || []).includes(team));
function taxBill(payroll, repeater) {
  const T = (window.RULES && window.RULES.tax) || { bracket: 6064000, rates: [1, 1.25, 3.5, 4.75], repeater_rates: [3, 3.25, 5.5, 6.75], step: 0.5 };
  const R = repeater ? T.repeater_rates : T.rates;
  let over = payroll - S.tax, bill = 0, i = 0;
  while (over > 0) {
    const rate = i < R.length ? R[i] : R[R.length - 1] + T.step * (i - R.length + 1);
    bill += Math.min(over, T.bracket) * rate; over -= T.bracket; i++;
  }
  return bill;
}
const teamTax = (team, payroll) => taxBill(payroll, isRepeater(team));
const LINES = { cap: () => S.cap, tax: () => S.tax, apron1: () => S.apron1, apron2: () => S.apron2 };
const LINE_LABEL = { cap: "the cap", tax: "the tax", apron1: "the 1st apron", apron2: "the 2nd apron" };

const eligible = (team, protect, keep) => (Object.hasOwn(window.ROSTERS, team) ? window.ROSTERS[team] : []).filter((p) => !(protect && protect.has(p.player)) &&
  !(keep && keep.has(team + "|" + p.player)) && restrictionFor(team, p.player)?.kind !== "ban");
/* ---- return filters: which players a team is willing to take back ----------
   f = {maxAge, minV (wins), maxSal (each), maxTot (all players back), maxYrs (seasons left
   incl. this one), pos ("G" | "F" | "C")}. A blank field is no limit. A player whose age or
   position isn't known fails a limit on it: we can't show he meets it. These are preferences,
   not CBA rules, so they only narrow the search; legality is still decided by validateTrade. */
const RET_KEYS = ["maxAge", "minV", "maxSal", "maxTot", "maxYrs", "pos"];
const rset = (x) => x !== undefined && x !== null && x !== "";
const retActive = (f) => !!f && RET_KEYS.some((k) => rset(f[k]));
function retOk(p, f) {
  if (!f) return true;
  if (rset(f.maxAge) && !(typeof p.age === "number" && p.age <= f.maxAge)) return false;
  if (rset(f.minV) && !(valOf(p) >= f.minV)) return false;
  if (rset(f.maxSal) && !(p.salary <= f.maxSal)) return false;
  if (rset(f.maxYrs) && !(yearsLeft(p) <= f.maxYrs)) return false;
  if (rset(f.pos) && !(typeof p.pos === "string" && p.pos.split("-").includes(f.pos))) return false;
  return true;
}
const retTotalOk = (ps, f) => !f || !rset(f.maxTot) || ps.reduce((a, p) => a + p.salary, 0) <= f.maxTot;
const retDealOk = (ps, f) => ps.every((p) => retOk(p, f)) && retTotalOk(ps, f);
const avgAge = (ps) => { const a = ps.filter((p) => typeof p.age === "number"); return a.length ? a.reduce((x, p) => x + p.age, 0) / a.length : 99; };
const partnerPool = (team, opts) => eligible(team, null, opts.keepSet).filter((p) => (opts.allowCore || !isCore(team, p)) && retOk(p, opts.ret));
const sumSal = (ps) => ps.reduce((a, p) => a + p.salary, 0);
const sumVal = (ps) => ps.reduce((a, p) => a + valOf(p), 0);
const sumOwed = (ps) => ps.reduce((a, p) => a + owedTotal(p), 0);

/* What can `team` get for `outgoing`? (also: salary dumps, with allowEmpty)
   Searches every other team and every package of up to maxIn of its players
   (0 players too when allowEmpty) where BOTH sides are legal. */
function enumerateSell(team, outgoing, opts = {}) {
  const maxIn = opts.maxIn ?? 2, allowEmpty = !!opts.allowEmpty, sort = opts.sort || "gain", tol = opts.tol ?? 0.5;
  if (!outgoing.length) return { trades: [] };
  // only outright bans block here; whether a recently acquired player's salary has to be
  // combined depends on what comes back, which findMatching decides per deal
  const blocked = outgoing.map((p) => ({ p, r: restrictionFor(team, p.player) })).filter((x) => x.r && x.r.kind === "ban");
  if (blocked.length) return { trades: [], blocked: blocked.map((x) => ({ player: x.p.player, until: x.r.until, why: x.r.why, kind: x.r.kind })) };
  const outTot = sumSal(outgoing), outVal = sumVal(outgoing);
  const before = teamSalary(team), trades = [];
  let checked = 0;
  opts.keepSet = new Set(opts.keep || []);
  for (const B of Object.keys(window.ROSTERS)) {
    if (B === team) continue;
    const roster = partnerPool(B, opts);
    for (const combo of combosUpTo(roster, maxIn)) {
      if (!combo.length && !allowEmpty) continue;
      checked++;
      const incoming = combo.map((i) => roster[i]), inTot = sumSal(incoming);
      if (!retTotalOk(incoming, opts.ret)) continue;         // return filter: total salary back
      if (!sideLegal(B, incoming, outgoing)) continue;
      if (!sideLegal(team, outgoing, incoming)) continue;
      const inVal = sumVal(incoming), after = before - outTot + inTot;
      if (outVal - inVal < -tol) continue;                  // partner would lose too much
      trades.push({ partner: B, incoming, inTot, saved: outTot - inTot, after,
        taxSaved: teamTax(team, before) - teamTax(team, after),
        delta: { [team]: inVal - outVal, [B]: outVal - inVal }, fairness: Math.abs(inVal - outVal),
        best: incoming.reduce((m, p) => Math.max(m, valOf(p)), 0) });
    }
  }
  const by = {
    gain: (a, b) => b.delta[team] - a.delta[team] || a.incoming.length - b.incoming.length,
    fair: (a, b) => a.fairness - b.fairness || b.delta[team] - a.delta[team],
    star: (a, b) => b.best - a.best || a.incoming.length - b.incoming.length,
    saved: (a, b) => b.saved - a.saved || b.delta[team] - a.delta[team],
    young: (a, b) => avgAge(a.incoming) - avgAge(b.incoming) || b.delta[team] - a.delta[team],
    owed: (a, b) => sumOwed(a.incoming) - sumOwed(b.incoming) || b.delta[team] - a.delta[team],
  };
  trades.sort(by[sort] || by.gain);
  return { trades, outTot, outVal, before, checked };
}

/* Cheapest way, in wins, for `team` to finish at or under a line.
   Almost nobody has cap room mid-season, so a partner must send salary back to
   match, which caps what one partner can absorb (about $9M). The search therefore
   also splits the outgoing salary between two partners (a three-team deal).
   Per partner: up to maxOut players sent, up to maxIn taken back. */
const UNDER_MAX = 300;
function enumerateUnder(team, line, opts = {}) {
  const maxOut = opts.maxOut ?? 2, maxIn = opts.maxIn ?? 1, tol = opts.tol ?? 0.5, protect = new Set(opts.protect || []);
  // aprons are measured on Apron Team Salary, and a player's unlikely incentives leave with him;
  // the cap and tax lines use Team Salary and salaries alone
  const apr = line === "apron1" || line === "apron2";
  const amt = (ps) => ps.reduce((a, p) => a + p.salary + (apr ? p.ui || 0 : 0), 0);
  // opts.level: a custom dollar level measured like `line` (the planner uses it for a hard-cap margin)
  const L = typeof opts.level === "number" ? opts.level : LINES[line](), before = apr ? apronSalary(team) : teamSalary(team), need = before - L;
  if (need <= 0) return { trades: [], already: true, before, L, need };
  const mine = eligible(team, protect).filter((p) => opts.allowOwnCore || !isCore(team, p));
  opts.keepSet = new Set(opts.keep || []);
  const partners = Object.keys(window.ROSTERS).filter((t) => t !== team).map((t) => ({ t, roster: partnerPool(t, opts) }));
  // 1. every legal "leg": a subset of my players to one partner, ≤maxIn back
  const subsets = [];
  let checked = 0;
  for (const oc of combosUpTo(mine, maxOut)) {
    if (!oc.length) continue;
    const out = oc.map((i) => mine[i]), outTot = sumSal(out), outVal = sumVal(out);
    const opts2 = [];
    for (const { t: B, roster } of partners) {
      for (const ic of combosUpTo(roster, maxIn)) {
        const inc = ic.map((i) => roster[i]), inTot = sumSal(inc);
        if (amt(inc) >= amt(out)) continue;                 // must shed salary (counted against this line)
        checked++;
        if (!sideLegal(B, inc, out)) continue;
        const gain = outVal - sumVal(inc);                  // partner's win change
        if (gain < -tol) continue;
        opts2.push({ partner: B, outgoing: out, incoming: inc, outTot, inTot, saved: amt(out) - amt(inc), cost: gain });
      }
    }
    // HEURISTIC. For each partner, keep the deals not beaten on both salary shed and wins lost.
    // Every deal returned is fully checked, but a beaten deal can matter when the final
    // check of this team's own side rejects the one that beat it, so "cheapest" is cheapest found. Fronts are
    // per partner because a two-leg deal needs two different partners: a deal beaten by one with
    // the same partner as the other leg could still be the best choice. Nothing is truncated.
    opts2.sort((x, y) => x.cost - y.cost || y.saved - x.saved);
    const front = [], bestByPartner = {};
    for (const o of opts2) {
      const b = bestByPartner[o.partner] ?? -1;
      if (o.saved > b + 1) { front.push(o); bestByPartner[o.partner] = o.saved; }
    }
    if (front.length) subsets.push({ idx: new Set(oc), front, maxSaved: Math.max(...front.map((o) => o.saved)) });
  }
  // 2. one leg or two legs (different partners, disjoint players) that reach the line
  // candidates that reach the line on paper; this team's own side is checked later, in ranked
  // order, only until the list is full (partners' exceptions make for many candidates). Far over a
  // line with 3 players per partner there are tens of millions of pairs, so a scan keeps only the
  // best CAND_KEEP in rank order; if checking those doesn't fill the list, the next scan resumes
  // after the last one kept (the order is total and the same on every scan).
  const CAND_KEEP = 4000;
  const rank = (a, b) => a.cost - b.cost || a.legs.length - b.legs.length || a.moves - b.moves || a.i - b.i;
  let closest = null;
  const scan = (after) => {
    let buf = [], cut = null, n = 0, dropped = false;
    const consider = (legs) => {
      if (!retTotalOk(legs.flatMap((l) => l.incoming), opts.ret)) return;   // return filter: total salary back
      const saved = legs.reduce((a, l) => a + l.saved, 0);
      if (!after && (!closest || saved > closest.saved)) closest = { legs, saved };
      if (saved < need) return;
      const c = { legs, i: n++, cost: legs.reduce((a, l) => a + l.cost, 0), moves: legs.reduce((a, l) => a + l.outgoing.length + l.incoming.length, 0) };
      if (after && rank(c, after) <= 0) return;           // returned by an earlier scan
      if (cut && rank(c, cut) >= 0) { dropped = true; return; }
      buf.push(c);
      if (buf.length >= 2 * CAND_KEEP) { buf.sort(rank); buf.length = CAND_KEEP; cut = buf[CAND_KEEP - 1]; dropped = true; }
    };
    for (const S of subsets) for (const o of S.front) consider([o]);
    for (let i = 0; i < subsets.length; i++) for (let j = i + 1; j < subsets.length; j++) {
      const A = subsets[i], B = subsets[j];
      if ([...A.idx].some((x) => B.idx.has(x))) continue;
      if (A.maxSaved + B.maxSaved < need) {
        if (!after && (!closest || A.maxSaved + B.maxSaved > closest.saved)) {
          const a = A.front.find((x) => x.saved === A.maxSaved), b = B.front.filter((x) => x.partner !== a.partner).sort((x, y) => y.saved - x.saved)[0];
          consider(b ? [a, b] : [a]);
        }
        continue;
      }
      // B's legs by salary shed, so the inner loop stops once a leg can't reach the line
      const Bs = B.sorted || (B.sorted = B.front.slice().sort((x, y) => y.saved - x.saved));
      for (const a of A.front) for (const b of Bs) {
        if (a.saved + b.saved < need) break;
        if (a.partner !== b.partner) consider([a, b]);
      }
    }
    buf.sort(rank);
    if (buf.length > CAND_KEEP) { buf.length = CAND_KEEP; dropped = true; }
    return { buf, more: dropped };
  };
  const shape = (legs) => {
    const outTot = legs.reduce((a, l) => a + l.outTot, 0), inTot = legs.reduce((a, l) => a + l.inTot, 0);
    const after = before - legs.reduce((a, l) => a + l.saved, 0);                 // on the line's own measure
    const tsBefore = teamSalary(team), tsAfter = tsBefore - outTot + inTot;        // tax is on Team Salary
    const delta = { [team]: -legs.reduce((a, l) => a + l.cost, 0) };
    legs.forEach((l) => (delta[l.partner] = l.cost));
    return { legs, outTot, inTot, after, cost: -delta[team], delta, taxSaved: teamTax(team, tsBefore) - teamTax(team, tsAfter),
      moves: legs.reduce((a, l) => a + l.outgoing.length + l.incoming.length, 0) };
  };
  // same order and cut as ranking every legal deal: cheapest first, then fewer legs, fewer moves
  const found = [];
  let more = false;
  for (let after = null; ;) {
    const sc = scan(after);
    for (const c of sc.buf) {
      if (found.length === UNDER_MAX) { more = true; break; }
      if (sideLegal(team, c.legs.flatMap((l) => l.outgoing), c.legs.flatMap((l) => l.incoming))) found.push(c.legs);   // e.g. 2nd-apron aggregation
    }
    if (found.length === UNDER_MAX) { more = more || sc.more; break; }
    if (!sc.more || !sc.buf.length) break;
    after = sc.buf[sc.buf.length - 1];
  }
  const trades = found.map(shape);
  // the closest attempt may reach the line on paper and still break a rule for this team (e.g. 2nd-apron aggregation)
  const why = (legs) => {
    const out = legs.flatMap((l) => l.outgoing), inTot = legs.reduce((a, l) => a + l.inTot, 0);
    return validateTrade([{ abbr: team, outgoing: out, incoming: legs.flatMap((l) => l.incoming) }], { side: true }).findings.filter((f) => f.sev === "error");
  };
  // more: the list stopped at UNDER_MAX, so there may be more legal deals than it shows
  return { trades, more, before, L, need, checked, closest: trades.length ? null : closest && Object.assign(shape(closest.legs), { why: why(closest.legs) }) };
}

window.ENG = { tpeLine, tierOfTeam, tradeSalaryIn, fuzzNote, payrollBand, apronBand, incentivesUnknown, fuzzy, tierFor, tierRange, atPayrollEnd, robustVerdict, shapeProblem, S, fmt, fmtM, teamSalary, rosterSum, deadMoney, APRON_NOTE, tierOf, TIER_LABEL,
  validateTrade, findAcquisition, tpesFor, usableTpesFor, hasTpeData, cashSoFar, stricter, lineVal, REG_SEASON_OPEN, enumerateTwoTeam, TPE_BUFFER, ROOM_CUSHION, fitsWithoutAggregation, findMatching, apronSalary, seasonOver, usedTaxpayerMLE, canonical, enumerateAcquire,
  sideLegal, routePackage, minOutgoingFor, today, niceDate, restrictionFor, hardCapLine, valOf, winsRange, rangeTag, unratedTag, matchingCap, headshot, initials, combosUpTo,
  taxBill, teamTax, isRepeater, enumerateSell, enumerateUnder, LINES, LINE_LABEL,
  keepReason, isCore, yearsLeft, owedTotal, contractNote, RET_KEYS, retActive, retOk, retTotalOk, retDealOk };
