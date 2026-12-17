// Multi-year books and projections (multiyear.js). Run: node tests/multiyear.test.js
const fs = require("fs"), path = require("path");
global.window = {};
global.localStorage = { getItem: () => null, setItem() {} };
const root = path.join(__dirname, "..");
for (const f of ["data.js", "engine.js", "multiyear.js"]) eval(fs.readFileSync(path.join(root, f), "utf8"));
const E = window.ENG, MY = window.MY, R = window.ROSTERS, F = window.FUTURE;
window.CAP_TODAY = "2026-12-08";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (detail ? "  -- " + detail : "")); }
}
const near = (a, b, tol = 1) => Math.abs(a - b) <= tol;
const P = (team, name) => ({ team, ...R[team].find((p) => p.player.startsWith(name)) });
const TEAMS = Object.keys(R);

// 1. book sums match the contract data, read straight from the source file
const C = JSON.parse(fs.readFileSync(path.join(root, "sources", "contracts_full_2026_27.json"), "utf8")).teams;
// apply the sourced hand corrections the build applies (salary_corrections_2026-27.json): years, removals, additions
{
  const nm = (x) => x.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z ]/g, "").trim();
  const corr = JSON.parse(fs.readFileSync(path.join(root, "sources", "salary_corrections_2026-27.json"), "utf8")).corrections;
  for (const e of corr) {
    const rows = C[e.team] || (C[e.team] = []), hit = rows.filter((c) => nm(c.player) === nm(e.player));
    if (e.op === "remove") C[e.team] = rows.filter((c) => nm(c.player) !== nm(e.player));
    else if (e.op === "trade") { C[e.team] = rows.filter((c) => nm(c.player) !== nm(e.player)); (C[e.to] = C[e.to] || []).push(...hit); }
    else if (e.op === "add" && !hit.length) rows.push({ player: e.player, years: e.years || [e.salary] });
    else if (e.op === "decline") hit.forEach((c) => (c.years = c.years.map((y, i) => (i ? 0 : y))));
    else if (e.years) hit.forEach((c) => (c.years = e.years.slice()));
  }
}
let bad = [];
for (const t of TEAMS) for (let i = 1; i < MY.SEASONS.length; i++) {
  const b = MY.book(t, i);
  const src = (C[t] || []).reduce((a, c) => a + Math.round(c.years[i] || 0), 0);
  if (!near(b.committed, src, 2)) bad.push(`${t} ${MY.SEASONS[i]}: book ${b.committed} vs source ${src}`);
}
check("committed salary 2027-28..2029-30 = sum of every source contract row, all 30 teams", !bad.length, bad.slice(0, 4).join("; "));
bad = [];
for (const t of TEAMS) for (let i = 1; i < 4; i++) {
  const b = MY.book(t, i);
  const rows = R[t].reduce((a, p) => a + ((p.yrs && p.yrs[i]) || 0), 0) + (F.dead[t] || []).reduce((a, d) => a + (d.yrs[i] || 0), 0);
  if (!near(b.g + b.po + b.to + b.dead, rows) || !near(b.committed, rows)) bad.push(t + i);
}
check("guaranteed + player options + team options + dead money = committed", !bad.length, bad.join(","));
check("season 0 uses the official cap salary", TEAMS.every((t) => MY.book(t, 0).committed === E.teamSalary(t)));
check("MIL carries Lillard's stretched money in 2029-30", MY.book("MIL", 3).dead >= 22516603);

// 2. option handling
const tatum = P("BOS", "Jayson Tatum"), hugo = P("BOS", "Hugo"), baylor = P("BOS", "Baylor"), queta = P("BOS", "Neemias"), george = P("BOS", "Paul George");
check("Tatum: guaranteed through 2028-29, player option 2029-30", [1, 2].every((i) => MY.optKind(tatum, i) === "g") && MY.optKind(tatum, 3) === "po");
check("George: 2027-28 is a player option", MY.optKind(george, 1) === "po");
check("González: team options 2027-28 and 2028-29", MY.optKind(hugo, 1) === "to" && MY.optKind(hugo, 2) === "to");
check("Queta: a 2026-27 team option (already picked up) leaves later years guaranteed", [1, 2, 3].every((i) => MY.optKind(queta, i) === "g"));
check("an option makes every later season option-dependent", MY.optKind({ opt: "-T--", yrs: [1, 1, 1, 1] }, 3) === "to");
const bos1 = MY.book("BOS", 1);
check("BOS 2027-28 player-option bucket includes George", bos1.rows.some((r) => r.player === "Paul George" && r.kind === "po") && bos1.po >= george.yrs[1]);
check("BOS 2027-28 team-option bucket includes González and Scheierman",
  ["Hugo González", "Baylor Scheierman"].every((n) => bos1.rows.some((r) => r.player === n && r.kind === "to")));

// 3. cap projection math
const L1 = MY.lines(1, "expected"), L2 = MY.lines(2, "expected"), M3 = MY.lines(3, "max");
check("2026-27 lines are the engine's", MY.lines(0).cap === E.S.cap && MY.lines(0).apron2 === E.S.apron2);
check("2027-28 expected: $176M cap, $213M tax (league projection)", L1.cap === 176e6 && L1.tax === 213e6);
check("2027-28 aprons grow at the cap's rate", near(L1.apron1, E.S.apron1 * 176e6 / E.S.cap) && near(L1.apron2, E.S.apron2 * 176e6 / E.S.cap));
check("2028-29 expected = 2027-28 x (1 + expected growth)", near(L2.cap, 176e6 * (1 + MY.EXP_GROWTH)));
check("max path: +10% a year", near(M3.cap, E.S.cap * 1.1 ** 3) && near(M3.tax, E.S.tax * 1.1 ** 3));
check("no season grows the cap more than 10%", ["expected", "max"].every((s) => [1, 2, 3].every((i) => MY.lines(i, s).cap <= MY.lines(i - 1, s).cap * 1.1 + 1)));
check("lines stay ordered cap < tax < apron1 < apron2", ["expected", "max"].every((s) => [0, 1, 2, 3].every((i) => { const L = MY.lines(i, s); return L.cap < L.tax && L.tax < L.apron1 && L.apron1 < L.apron2; })));
check("floor is 90% of the cap", near(L1.floor, 0.9 * L1.cap));
check("tax: zero at the line", MY.taxAt(L1.tax, L1, false) === 0);
check("tax: first bracket at $1.00, scaled bracket", near(MY.taxAt(L1.tax + L1.bracket, L1, false), L1.bracket) && near(L1.bracket, 6064000 * 176e6 / E.S.cap));
check("tax: repeater pays $2 more per dollar in the first bracket", near(MY.taxAt(L1.tax + 1e6, L1, true) - MY.taxAt(L1.tax + 1e6, L1, false), 2e6));
check("tax at season 0 lines equals the engine's taxBill", near(MY.taxAt(E.S.tax + 25e6, MY.lines(0), true), E.taxBill(E.S.tax + 25e6, true)));
check("tier at projected lines", MY.tierAt(L1.apron2 + 1, L1) === "second_apron" && MY.tierAt(L1.cap - 1, L1) === "under_cap" && MY.tierAt(L1.tax + 1, L1) === "taxpayer");

// cap holds and room
const garza = P("BOS", "Luka Garza");          // one-year deal, expires after 2026-27
const h = MY.capHold(garza, 1, L1);
check("expiring player gets a 2027-28 cap hold", bos1.holdList.some((x) => x.player === garza.player));
const conleyH = MY.capHold(P("BOS", "Mike Conley"), 1, L1);
check("minimum-contract hold = two-year minimum (grown with the cap)", P("BOS", "Mike Conley").min && conleyH === L1.minVet2, `${conleyH} vs ${L1.minVet2}`);
check("minimum hold with one year of service = one-year minimum", MY.capHold({ salary: 1.4e6, yrs: [1.4e6], min: true, dr: [2026, 45] }, 1, L1) === L1.minVet1 && L1.minVet1 === Math.round(2185116 * L1.ratio));
check("Bird hold for a non-minimum one-year deal (Garza)", !(garza.min || garza.ms) && h === Math.round(Math.min(garza.salary * (garza.salary < L1.avgSalary ? 1.9 : 1.5), 0.25 * L1.cap)));
check("Bird hold: 190% below average, 150% above", MY.capHold({ salary: 5e6, yrs: [5e6] }, 1, L1) === 9.5e6 && near(MY.capHold({ salary: 30e6, yrs: [30e6], age: 30 }, 1, L1), 45e6));
check("hold never above the max salary", MY.capHold({ salary: 60e6, yrs: [60e6], age: 26 }, 1, L1) <= 0.30 * L1.cap);
check("rookie-scale hold: 300% for a 2023 first-rounder below average", MY.capHold({ salary: 4e6, yrs: [4e6], dr: [2023, 20] }, 1, L1) === 12e6);
check("rookie-scale hold: 250% above average", MY.capHold({ salary: 16e6, yrs: [16e6], dr: [2023, 1], age: 23 }, 1, L1) === 40e6 && 16e6 > L1.avgSalary);
const prosper = P("MEM", "Olivier-Maxence");    // 2023 first-rounder, waived by DAL (dead money there), new deal at MEM
check("a waived first-rounder gets no rookie-scale hold", (F.dead.DAL || []).some((d) => d.player === prosper.player) && MY.capHold(prosper, 1, L1) === Math.round(prosper.salary * 1.9));
check("room = cap - committed - empty-spot charges", TEAMS.every((t) => { const b = MY.book(t, 2); return near(b.room, b.L.cap - b.committed - Math.max(0, 12 - b.players) * b.L.minRookie); }));
check("holds only lower room", TEAMS.every((t) => [1, 2, 3].every((i) => { const b = MY.book(t, i); return b.roomHolds <= b.room + 1; })));
check("payroll for tax fills to 14 at the rookie minimum", TEAMS.every((t) => { const b = MY.book(t, 1); return near(b.payroll, b.committed + Math.max(0, 14 - b.players) * b.L.minRookie); }));

// 4. before/after a trade
const jj = P("ATL", "Jalen Johnson"), mann = P("BKN", "Keon Ellis"), demin = P("BKN", "Egor"), wolf = P("BKN", "Danny Wolf");
const trade = [{ abbr: "ATL", outgoing: [jj], incoming: [mann, demin, wolf] }, { abbr: "BKN", outgoing: [mann, demin, wolf], incoming: [jj] }];
const imp = MY.tradeImpact(trade);
const yr = (p, i) => (p.yrs && p.yrs[i]) || 0;
bad = [];
for (let i = 1; i < 4; i++) {
  const dA = imp.ATL.after[i].committed - imp.ATL.before[i].committed, dB = imp.BKN.after[i].committed - imp.BKN.before[i].committed;
  const want = yr(mann, i) + yr(demin, i) + yr(wolf, i) - yr(jj, i);
  if (!near(dA, want) || !near(dB, -want)) bad.push(`${i}: ${dA} ${dB} want ${want}`);
}
check("trade moves exactly the players' future salaries between the books", !bad.length, bad.join("; "));
check("season 0 after = official salary - out + in", near(imp.ATL.after[0].committed, E.teamSalary("ATL") - jj.salary + mann.salary + demin.salary + wolf.salary));
check("league-wide committed salary is conserved by a trade", [0, 1, 2, 3].every((i) => near(imp.ATL.after[i].committed + imp.BKN.after[i].committed, imp.ATL.before[i].committed + imp.BKN.before[i].committed)));
const later = (ps) => ps.reduce((a, p) => a + p.yrs.slice(1).reduce((b, x) => b + x, 0), 0);
check("salary-owed delta = every contract year after 2026-27, in minus out", near(imp.ATL.dOwed, later([mann, demin, wolf]) - later([jj])) && near(imp.ATL.dOwed, -imp.BKN.dOwed));
const qImp = MY.tradeImpact([{ abbr: "BOS", outgoing: [queta], incoming: [jj] }, { abbr: "ATL", outgoing: [jj], incoming: [queta] }]);
check("salary owed counts years past 2029-30 (Queta)", queta.yrs.length > 4 && near(qImp.BOS.dOwed, later([jj]) - later([queta])));
check("tax delta = sum of per-season tax changes", near(imp.BKN.dTax, [0, 1, 2, 3].reduce((a, i) => a + imp.BKN.after[i].tax - imp.BKN.before[i].tax, 0)));
check("rest-of-season delta matches the solver's value", near(imp.ATL.dRest, E.valOf(mann) + E.valOf(demin) + E.valOf(wolf) - E.valOf(jj), 1e-9));
check("long-term deltas are equal and opposite", near(imp.ATL.dLong, -imp.BKN.dLong, 1e-9));
check("an empty trade changes nothing", (() => { const x = MY.tradeImpact([{ abbr: "BOS", outgoing: [], incoming: [] }]).BOS; return x.dOwed === 0 && x.dTax === 0 && x.dLong === 0; })());
check("a team not in the trade keeps its book", MY.book("BOS", 2, { trade }).committed === MY.book("BOS", 2).committed);

// long-term value
const conley = P("BOS", "Mike Conley"), lt = MY.longTerm(tatum);
check("one-year contract: long-term = rest of season", near(MY.longTerm(conley).total, E.valOf(conley), 1e-9));
check("long-term covers every contract year", lt.wins.length === tatum.yrs.length && near(lt.wins[0], E.valOf(tatum), 1e-9));
check("aging curve: growth young, flat at 27-28, decline after", MY.ageStep(22) > 0 && MY.ageStep(27) === 0 && MY.ageStep(30) < 0 && MY.ageStep(34) < MY.ageStep(30));
const mpg = F.mpg["BOS|" + tatum.player];
check("year 2 wins = (rating + aging + 2) x mpg/48 x 2.7 x availability", near(lt.wins[1], Math.max(0, (tatum.r + MY.ageStep(tatum.age) + 2) * (mpg / 48) * 2.7) * (typeof tatum.a === "number" ? tatum.a : 0.85), 1e-9));
// later seasons never assume all 82 games: across the league they stay near a realistic total
{
  let y2 = 0, n2 = 0;
  for (const [t, ps] of Object.entries(R)) for (const p of ps) { const x = MY.longTerm(p, t); if (x.wins.length > 1) { y2 += x.wins[1]; n2++; } }
  check(`next season's wins for players under contract stay under ~2.5 per player (${(y2 / n2).toFixed(2)})`, y2 / n2 < 2.5);
}
check("salary owed: this season prorated by games left", near(lt.pay[0], tatum.salary * F.left.BOS / 82) && near(lt.owed - lt.pay[0], tatum.yrs.slice(1).reduce((a, x) => a + x, 0)));
check("player without minutes: unknown, not invented", (() => { const p = Object.values(R).flat().find((x) => typeof x.r !== "number" && x.yrs.length > 1); return !p || (MY.longTerm(p, Object.keys(R).find((t) => R[t].includes(p))).known === false); })());
const ltd = MY.ltDeltas([{ team: "ATL", gets: [mann, demin, wolf], sends: [jj] }, { team: "BKN", gets: [jj], sends: [mann, demin, wolf] }]);
check("solver long-term deltas agree with tradeImpact", near(ltd.ATL, imp.ATL.dLong, 1e-9) && near(ltd.BKN, imp.BKN.dLong, 1e-9));

// a player with no minutes this season on a multi-year deal: contract wins shown as unknown
const ghost = Object.entries(R).flatMap(([t, ps]) => ps.map((p) => ({ team: t, ...p }))).find((p) => !MY.longTerm(p, p.team).known && p.yrs.length > 1);
if (ghost) {
  const other = ghost.team === "BKN" ? "ATL" : "BKN", swap = other === "BKN" ? mann : jj;
  const gt = [{ abbr: ghost.team, outgoing: [ghost], incoming: [swap] }, { abbr: other, outgoing: [swap], incoming: [ghost] }];
  const gi = MY.tradeImpact(gt), gh = MY.tradeHTML(gt);
  check(`unrated player (${ghost.player}) flags both sides of the trade`, gi[ghost.team].unrated === 1 && gi[other].unrated === 1);
  check("trade panel shows -- for contract wins with an unrated player", gh.includes("1 unrated") && !gh.includes("Over the contracts <span"));
  const gd = MY.ltDeltas([{ team: other, gets: [ghost], sends: [swap], from: ghost.team }, { team: ghost.team, gets: [swap], sends: [ghost], from: other }]);
  check("solver contract tag shows -- with an unrated player", gd.unrated[other] === 1 && MY.ltTag(gd[other], gd.unrated[other]).includes("-- contract") && Object.keys(gd).length === 2);
} else check("an unrated multi-year player exists to test", false);
check("rated trade: no unrated flag", imp.ATL.unrated === 0 && ltd.unrated.ATL === 0 && !html0().includes("unrated"));
function html0() { return MY.tradeHTML(trade); }

// html: renders, names the teams, no em dashes
const html = MY.tradeHTML(trade);
check("trade panel renders both teams", html.includes(">ATL<") && html.includes(">BKN<") && html.includes("2029-30"));
const files = ["multiyear.js", "books.js", "books.html", "books.css", "tests/multiyear.test.js"].map((f) => fs.readFileSync(path.join(root, f), "utf8"));
check("no em dashes in the new files or the rendered panel", ![html, ...files].some((s) => s.includes(String.fromCharCode(0x2014))));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
