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

// ---- uncertainty: ranges, incentives, close calls ----
{
  const inc = src("incentives_2026-27.json");
  // every team's range contains its point estimate and every recent published total
  // a published total traced to a stale tracker (gaps_explained in salary_corrections) doesn't widen the range
  const explained = src("salary_corrections_2026-27.json").gaps_explained || {};
  const bad = TEAMS.filter((t) => { const b = E.payrollBand(t), p = E.teamSalary(t); return !(b[0] <= p && p <= b[1]) || (!explained[t] && (snap.reference_totals || []).some((r) => r.team === t && (r.total < b[0] || r.total > b[1]))); });
  check("each payroll range holds our total and every published total not traced to a stale tracker", !bad.length, bad.join(","));
  check("every explained gap says why", Object.values(explained).every((w) => typeof w === "string" && w.length > 20));
  // every correction carries a source; the build reports any Basketball-Reference has since fixed
  check("every salary correction has a source and date", src("salary_corrections_2026-27.json").corrections.every((e) => e.url && e.why && e.checked));
  // apron salary adds each team's sourced incentives: low end + lo, high end + hi, point + midpoint
  for (const t of [...new Set(inc.entries.map((e) => e.team))]) {
    const es = inc.entries.filter((e) => e.team === t), lo = es.reduce((a, e) => a + e.lo, 0), hi = es.reduce((a, e) => a + e.hi, 0);
    const b = E.payrollBand(t), c = E.apronBand(t);
    check(`${t}: apron range = payroll range + incentives`, c[0] === b[0] + lo && c[1] === b[1] + hi, `${M(c[0])}-${M(c[1])}`);
    check(`${t}: apron point = payroll + midpoint of incentives`, Math.abs(E.apronSalary(t) - (E.teamSalary(t) + (lo + hi) / 2)) <= 1);
    check(`${t}: every incentive has a source and date`, es.every((e) => e.source && e.checked && e.hi >= e.lo && e.lo >= 0));
  }
  // Denver: the Dec 16 Gordon trade took it out of the second apron, but not under the first
  check("DEN is between the aprons at both ends of its apron range", E.apronBand("DEN")[0] > S.apron1 && E.apronBand("DEN")[1] < S.apron2);
  check("DEN's tier is first apron", E.tierFor(E.teamSalary("DEN"), E.apronSalary("DEN")) === "first_apron" && E.tierRange("DEN").sure);
  // every team was researched (Dec 9): those with none found are listed, so nobody is flagged unchecked
  const none = inc.checked_none.teams, withInc = new Set(inc.entries.map((e) => e.team));
  check("every team is either listed with incentives or checked with none", TEAMS.every((t) => withInc.has(t) || none.includes(t)));
  check("no team is flagged as unchecked", TEAMS.every((t) => !E.incentivesUnknown(t)));
  // atPayrollEnd moves every team to one end and always restores the real numbers
  const before = JSON.stringify(window.ADJ);
  const lowDen = E.atPayrollEnd(0, () => E.teamSalary("DEN")), highDen = E.atPayrollEnd(1, () => E.teamSalary("DEN"));
  check("atPayrollEnd uses each end of the range", lowDen === E.payrollBand("DEN")[0] && highDen === E.payrollBand("DEN")[1]);
  try { E.atPayrollEnd(1, () => { throw new Error("x"); }); } catch (e) {}
  check("atPayrollEnd restores the real numbers, even after an error", JSON.stringify(window.ADJ) === before);
  // a trade with no uncertain team is never a close call; robustVerdict agrees with validateTrade there
  const sure = TEAMS.filter((t) => !E.fuzzy(t));
  if (sure.length >= 2) {
    const [a, b] = sure, pa = R[a].find((p) => !E.restrictionFor(a, p.player) && p.salary < 4e6), pb = R[b].find((p) => !E.restrictionFor(b, p.player) && p.salary < 4e6);
    if (pa && pb) {
      const sides = [{ abbr: a, outgoing: [pa], incoming: [pb] }, { abbr: b, outgoing: [pb], incoming: [pa] }];
      const rv = E.robustVerdict(sides);
      check("no uncertain team: no close call, same verdict", !rv.close && rv.legal === E.validateTrade(sides).legal);
    }
  }
  // a traded player's unlikely incentives move with him: Denver sheds Cameron Johnson's salary + his incentive
  {
    const g = R.DEN.find((p) => p.player === "Cameron Johnson"), m = R.MIL.find((p) => !E.restrictionFor("MIL", p.player) && p.salary > 20e6 && !p.ui);
    check("Johnson carries his unlikely incentive", g && g.ui === 3937500);
    if (g && m) {
      const r = E.validateTrade([{ abbr: "DEN", outgoing: [g], incoming: [m] }, { abbr: "MIL", outgoing: [m], incoming: [g] }]);
      const den = r.perTeam.find((p) => p.abbr === "DEN"), mil = r.perTeam.find((p) => p.abbr === "MIL");
      check("DEN's apron salary drops by Johnson's salary and incentive", Math.abs(den.afterApron - (E.apronSalary("DEN") - g.salary - g.ui + m.salary)) <= 1, M(den.afterApron));
      check("MIL's apron salary takes on both", Math.abs(mil.afterApron - (E.apronSalary("MIL") - m.salary + g.salary + g.ui)) <= 1, M(mil.afterApron));
    }
  }
  // a real close call: BKN absorbs a big salary into cap room only if its payroll is at the low end
  {
    const saved = window.ADJ, z = "WAS", o = "BKN";
    const pz = R[z].filter((p) => !E.restrictionFor(z, p.player) && p.salary > 20e6 && !p.min).sort((x, y) => y.salary - x.salary)[0];
    const po = R[o].filter((p) => !E.restrictionFor(o, p.player) && p.salary < 3e6)[0];
    const sides = [{ abbr: z, outgoing: [pz], incoming: [po] }, { abbr: o, outgoing: [po], incoming: [pz] }];
    const need = S.cap + E.ROOM_CUSHION + po.salary - pz.salary;   // BKN payroll at which room covers pz exactly
    window.ADJ = { ...saved, [o]: { ...saved[o], official_salary: need - 1e6, apron_salary: need - 1e6, band: [need - 2e6, need + 2e6], apron_band: [need - 2e6, need + 2e6] } };
    const rv = E.robustVerdict(sides);
    window.ADJ = saved;
    check("a verdict that flips inside a payroll range is a close call, not 'legal'", rv.r.legal === true && rv.lo === true && rv.hi === false && rv.close && rv.legal === false && rv.teams.includes(o),
      JSON.stringify({ point: rv.r.legal, lo: rv.lo, hi: rv.hi, close: rv.close, codes: rv.r.findings.map((f) => f.code) }));
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
