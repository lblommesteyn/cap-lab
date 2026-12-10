// Team payroll tests: Team Salary rebuilt from contracts + dead money (tools/build_data.py).
// Run: node tests/payroll.test.js
const fs = require("fs"), path = require("path");
global.window = {};
const root = path.join(__dirname, "..");
eval(fs.readFileSync(path.join(root, "data.js"), "utf8"));
eval(fs.readFileSync(path.join(root, "engine.js"), "utf8"));
const E = window.ENG, R = window.ROSTERS, ADJ = window.ADJ, S = E.S;
const src = (f) => JSON.parse(fs.readFileSync(path.join(root, "sources", f), "utf8"));
const snap = src("cap_adjustments_2026_27.json"), waived = src("waived_2026-27.json"), rules = src("rules_2026-27.json");

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (detail ? "  -- " + detail : "")); }
}
const M = (x) => (x / 1e6).toFixed(2);
const TEAMS = Object.keys(R);

// 1. every team is rebuilt from contracts (the snapshot is only a fallback)
check("30 teams", TEAMS.length === 30 && Object.keys(ADJ).length === 30);
const snapTeams = TEAMS.filter((t) => ADJ[t].src !== "contracts");
check("every team total comes from contract rows", snapTeams.length === 0, snapTeams.join(","));

// 2. the total is exactly the roster plus dead money (nothing hidden)
const off = TEAMS.filter((t) => Math.abs(E.teamSalary(t) - (E.rosterSum(t) + E.deadMoney(t))) > 1);
check("Team Salary = roster salaries + dead money, every team", off.length === 0,
  off.map((t) => `${t} ${M(E.teamSalary(t))} vs ${M(E.rosterSum(t) + E.deadMoney(t))}`).join("; "));

// 3. every total is sane: above a gutted roster, below anything a real team carries
const insane = TEAMS.filter((t) => !(E.teamSalary(t) > 120e6 && E.teamSalary(t) < S.apron2 + 40e6));
check("every team total between $120M and 2nd apron + $40M", insane.length === 0, insane.map((t) => `${t} ${M(E.teamSalary(t))}`).join("; "));
check("dead money is non-negative and below the total", TEAMS.every((t) => E.deadMoney(t) >= 0 && E.deadMoney(t) < E.teamSalary(t)));
// a floor that only catches a broken fetch (a team may sit below 14, or 13, for a while after a trade)
check("10+ players on every roster", TEAMS.every((t) => R[t].length >= 10), TEAMS.filter((t) => R[t].length < 10).join(","));

// 4. reproduces the recently published totals (BKN, CHA, DET, SAC: Spotrac Dec 8; Fanspo Dec 9) within $1.5M.
// Only while our contracts are no newer than those totals (and at most 3 days older): any later fetch can
// carry real moves the totals don't, and the daily refresh must not fail on a trade, so it skips them.
const refs = snap.reference_totals;
const fetched = window.DATA_META.payroll.contracts, days = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / 864e5;
const newestRef = refs.map((r) => r.checked).sort().pop();
const fresh = refs.length && fetched <= newestRef && days(fetched, newestRef) <= 3;
// skipped means nothing checks the rebuild against a published total: say so loudly (a GitHub Actions warning)
if (!fresh) console.log(`::warning::payroll: published-total comparisons skipped (contracts ${fetched}, newest reference total ${newestRef}). ` +
  "Refresh reference_totals in sources/cap_adjustments_2026_27.json to check the rebuild again.");
if (fresh) for (const t of ["BKN", "CHA", "DET", "SAC"]) {
  const rs = refs.filter((r) => r.team === t && r.checked >= "2026-12-08");
  const best = Math.min(...rs.map((r) => Math.abs(E.teamSalary(t) - r.total)));
  check(`${t} rebuilt total within $1.5M of a recent published total`, rs.length > 0 && best <= 1.5e6,
    `${M(E.teamSalary(t))} vs ${rs.map((r) => M(r.total)).join(" / ")}`);
}
// and broadly agrees with Fanspo across the league (median gap; some Fanspo pages are older than our contracts)
const fan = refs.filter((r) => r.source.includes("fanspo"));
if (fresh) {
  const gaps = fan.map((r) => Math.abs(E.teamSalary(r.team) - r.total)).sort((a, b) => a - b);
  check("Fanspo totals for all 30 teams on file", new Set(fan.map((r) => r.team)).size === 30);
  check("median gap to Fanspo under $1M", gaps[15] < 1e6, `median ${M(gaps[15])}`);
  check("no team more than $8M from both published totals", TEAMS.every((t) => {
    const ps = [snap.adjustments[t].official_salary, ...refs.filter((r) => r.team === t).map((r) => r.total)];
    return Math.min(...ps.map((p) => Math.abs(E.teamSalary(t) - p))) <= 8e6;
  }));
}

// 5. dead money that is on no contract page: sourced, dated, not double counted
const rows = new Set(TEAMS.flatMap((t) => R[t].map((p) => t + "|" + p.player)));
check("every extra dead-money entry has an amount, source and date",
  waived.dead_money.every((e) => e.amount > 0 && e.source && /^\d{4}-\d{2}-\d{2}$/.test(e.checked)));
check("no extra dead-money player is also on that team's roster", waived.dead_money.every((e) => !rows.has(e.team + "|" + e.player)));
check("extra dead money is counted in the team's dead money",
  waived.dead_money.every((e) => E.deadMoney(e.team) >= e.amount));
// waived and re-signed: the dead part is not his trade salary
const minScale = Object.values(rules.minimum_scale.by_years_of_service);
for (const e of waived.split || []) {
  const p = (R[e.team] || []).find((q) => q.player === e.player);
  if (!p) { console.log(`  skip split check: ${e.player} no longer on ${e.team}`); continue; }
  check(`${e.player} (waived, re-signed by ${e.team}) trades at a salary at or above the minimum; the dead part is dead money`,
    p.salary >= minScale[0] && (p.yrs || [p.salary])[0] === p.salary && E.deadMoney(e.team) >= e.dead, `salary ${p.salary}`);
}
// one-year veteran minimum: counts at the 2-year minimum, not his own scale amount
const hyland = (R.MIN || []).find((p) => p.player === "Bones Hyland");
if (hyland) check("Hyland (one-year minimum, 5 years of service) counts at the 2-year minimum",
  hyland.salary === minScale[2] && hyland.min, `salary ${hyland.salary}`);

// 6. hard caps: every entry sourced and dated, and the engine sees the same list
const hc = rules.hard_cap_entries;
check("every hard-capped team has a trigger, source and date",
  Object.keys(rules.hard_caps).every((t) => hc[t] && hc[t].line === rules.hard_caps[t] && hc[t].why && hc[t].source && hc[t].checked));
check("taxpayer-MLE teams have a source entry", rules.taxpayer_mle.every((t) => rules.taxpayer_mle_entries[t]?.source));
check("hard-capped teams are 2nd-apron capped when they used the taxpayer MLE",
  rules.taxpayer_mle.every((t) => rules.hard_caps[t] === "apron2"));
check("no team is both hard-capped and listed as having no hard cap",
  rules.hard_caps_no_cap.teams.every((t) => !rules.hard_caps[t]));
check("RULES.hardCapWhy covers every hard cap", Object.keys(window.RULES.hardCaps).every((t) => window.RULES.hardCapWhy[t]));

// 7. apron salary is flagged as an approximation
check("apron salary is marked approximate", window.DATA_META.payroll.apronApprox === true && E.APRON_NOTE.length > 20);
check("apron salary = Team Salary where no apron figure exists",
  TEAMS.every((t) => ADJ[t].apron_salary || E.apronSalary(t) === E.teamSalary(t)));

// 8. season-end dates: default until real dates are entered, then per team
const so = rules.season_over || {};
check("season_over entries are valid dates (and sourced)",
  Object.entries(so).every(([t, d]) => R[t] && /^2027-0[4-6]-\d\d$/.test(d)) && (!Object.keys(so).length || rules.season_over_source));
check("engine default season end is after the Finals", !Object.keys(so).length ? TEAMS.every((t) => E.seasonOver(t) === "2027-06-24") : true);
{
  const saved = window.RULES.seasonOver;
  window.RULES.seasonOver = { WAS: "2027-04-11" };
  check("a season_over date is picked up per team", E.seasonOver("WAS") === "2027-04-11" && E.seasonOver("BOS") === "2027-06-24");
  window.RULES.seasonOver = saved;
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
