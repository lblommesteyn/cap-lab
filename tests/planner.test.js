// Plan (planner.js): the league state after each trade, the sequential search, and the replay that
// checks every plan. Run: node tests/planner.test.js
const fs = require("fs"), path = require("path");
global.window = { CAP_TODAY: "2026-12-10" };
global.btoa = (s) => Buffer.from(s, "binary").toString("base64");
global.atob = (s) => Buffer.from(s, "base64").toString("binary");
const root = path.join(__dirname, "..");
// Scenario tests on frozen data (tests/fixtures/data-20261211.js): their trades name real players and
// depend on teams' payrolls, so the daily data (trades, signings) would otherwise break them.
for (const f of ["tests/fixtures/data-20261211.js", "engine.js", "picks.js", "planner.js"]) eval(fs.readFileSync(path.join(root, f), "utf8"));
const E = window.ENG, R = window.ROSTERS, S = E.S, PL = window.PLAN;

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (detail ? "  -- " + detail : "")); }
}
const rec = (team, name) => R[team].find((p) => p.player === name);
const mv = (player, from, to) => ({ player, from, to });
const codes = (a) => (a.r ? a.r.findings.filter((f) => f.sev === "error").map((f) => f.code) : [a.error]);
const real = JSON.stringify([window.ROSTERS, window.ADJ, window.RULES, window.PICKS]);
const start = PL.snapshot("2026-12-10");

(async () => {
// ---- 1. applying one trade ----
console.log("state after a trade");
{
  // DEN sends Cameron Johnson (unlikely incentives $3,937,500) to ATL for CJ McCollum
  const cj = rec("DEN", "Cameron Johnson"), mc = rec("ATL", "CJ McCollum");
  const a = PL.applyTrade(start, { date: "2026-12-10", moves: [mv("Cameron Johnson", "DEN", "ATL"), mv("CJ McCollum", "ATL", "DEN")] });
  check("the trade is legal on today's league", a.ok && a.v.status === "legal", a.error);
  const s1 = a.state;
  check("rosters: players change teams in the new state", s1.rosters.DEN.some((p) => p.player === "CJ McCollum") && !s1.rosters.DEN.some((p) => p.player === "Cameron Johnson") &&
    s1.rosters.ATL.some((p) => p.player === "Cameron Johnson") && s1.rosters.DEN.length === R.DEN.length);
  const dTs = mc.salary - cj.salary;
  check("Team Salary moves by the salaries", Math.abs(s1.adj.DEN.official_salary - (window.ADJ.DEN.official_salary + dTs)) < 1 && Math.abs(s1.adj.ATL.official_salary - (window.ADJ.ATL.official_salary - dTs)) < 1);
  check("Apron salary: his $3,937,500 in unlikely incentives leaves DEN with him", cj.ui === 3937500 && Math.abs(s1.adj.DEN.apron_salary - (window.ADJ.DEN.apron_salary + dTs - 3937500)) < 1,
    `${s1.adj.DEN.apron_salary} vs ${window.ADJ.DEN.apron_salary + dTs - 3937500}`);
  check("...and arrives at ATL", Math.abs(s1.adj.ATL.apron_salary - (window.ADJ.ATL.apron_salary - dTs + 3937500)) < 1);
  check("...and his incentive entry moves too", s1.adj.ATL.incentives.some((i) => i.player === "Cameron Johnson") && !s1.adj.DEN.incentives.some((i) => i.player === "Cameron Johnson"));
  check("payroll ranges shift with the payroll", s1.adj.DEN.band[0] === s1.adj.DEN.official_salary && Math.abs(s1.adj.DEN.apron_band[1] - s1.adj.DEN.apron_salary) < 1);
  check("the engine reads the new state: DEN's apron salary through withState", PL.withState(s1, () => Math.abs(E.apronSalary("DEN") - s1.adj.DEN.apron_salary) < 1));
  check("6(j)(4)(i): McCollum can't be aggregated by DEN until Feb 10, 2027", s1.rules.restrict["DEN|CJ McCollum"] && s1.rules.restrict["DEN|CJ McCollum"].until === "2027-02-10" &&
    s1.rules.restrict["DEN|CJ McCollum"].kind === "noagg" && a.added.length === 2);
  check("...which the engine sees on that state", PL.withState({ ...s1, date: "2027-01-05" }, () => E.restrictionFor("DEN", "CJ McCollum")?.kind === "noagg") &&
    PL.withState({ ...s1, date: "2027-02-10" }, () => E.restrictionFor("DEN", "CJ McCollum") === null));
  check("the real data is untouched", JSON.stringify([window.ROSTERS, window.ADJ, window.RULES, window.PICKS]) === real);
  check("globals restored, and the player index isn't stale", E.canonical({ player: "CJ McCollum" }).team === "ATL" && PL.withState(s1, () => E.canonical({ player: "CJ McCollum" }).team === "DEN") &&
    E.canonical({ player: "CJ McCollum" }).team === "ATL" && window.CAP_TODAY === "2026-12-10");
  let threw = false;
  try { PL.withState(s1, () => { throw new Error("x"); }); } catch (e) { threw = true; }
  check("withState restores the globals when its function throws", threw && window.ROSTERS === R && window.ROSTERS.ATL.some((p) => p.player === "CJ McCollum"));
  check("two months: same day, or the 1st of the next month when that day doesn't exist (6(j)(4)(i))",
    PL.addMonths("2026-12-31", 2) === "2027-03-01" && PL.addMonths("2026-12-10", 2) === "2027-02-10" &&
    PL.addMonths("2026-12-03", 2) === "2027-02-03" && PL.addMonths("2026-11-30", 2) === "2027-01-30" && PL.addMonths("2027-07-31", 2) === "2027-10-01");
}

// ---- 2. hard caps carried forward; a later step illegal only because of an earlier one ----
console.log("hard caps carried forward");
{
  // find a team just under the 2nd apron with no hard cap, a 2-for-1 that aggregates (hard cap at the
  // 2nd apron), then a minimum-contract pickup that takes it over the 2nd apron
  let found = null;
  const teams = Object.keys(R).filter((t) => !window.RULES.hardCaps[t]).sort((a, b) => E.apronSalary(b) - E.apronSalary(a));
  outer: for (const T of teams) for (const B of Object.keys(R)) {
    if (B === T) continue;
    const mine = R[T].filter((p) => !p.min && p.salary > 3e6 && !E.restrictionFor(T, p.player));
    for (let i = 0; i < mine.length; i++) for (let j = i + 1; j < mine.length; j++) {
      const out = [mine[i], mine[j]], outTot = out[0].salary + out[1].salary;
      for (const y of R[B]) {
        if (y.salary <= Math.max(out[0].salary, out[1].salary) + 250000 || y.salary > outTot || E.restrictionFor(B, y.player)) continue;
        const t1 = { date: "2026-12-10", moves: [mv(out[0].player, T, B), mv(out[1].player, T, B), mv(y.player, B, T)] };
        const a1 = PL.applyTrade(start, t1);
        if (!a1.ok || a1.v.status !== "legal" || a1.state.rules.hardCaps[T] !== "apron2") continue;
        const room = S.apron2 - PL.withState(a1.state, () => E.apronSalary(T));
        // a minimum contract from a third team, for nothing, bigger than the room left
        for (const C of Object.keys(R)) if (C !== T && C !== B) for (const z of R[C]) {
          if (!z.min || z.salary <= room + 1000 || E.restrictionFor(C, z.player)) continue;
          const t2 = { date: "2026-12-20", moves: [mv(z.player, C, T)] };
          const alone = PL.applyTrade(start, t2), after = PL.applyTrade(a1.state, t2);
          if (alone.ok && !after.ok) { found = { T, t1, t2, a1, alone, after }; break outer; }
        }
        break;
      }
    }
  }
  check("found a two-step case (aggregate, then a minimum contract over the 2nd apron)", !!found);
  if (found) {
    const { T, a1, alone, after } = found;
    check(`step 1 hard-caps ${T} at the 2nd apron in the new state (real data: none)`, a1.state.rules.hardCaps[T] === "apron2" && !window.RULES.hardCaps[T]);
    check("step 1's verdict reports the trigger (perTeam.hardCapAfter)", a1.r.perTeam.find((p) => p.abbr === T).hardCapAfter === "apron2");
    check("step 2 alone, on today's league, is not illegal", alone.ok, alone.error);
    check("step 2 after step 1 is illegal: over the hard cap step 1 triggered", !after.ok && codes(after).includes("HARD_CAP"), codes(after).join());
    const plan = { team: T, goal: { kind: "get", team: T, targets: [found.t2.moves[0].from + "|" + found.t2.moves[0].player] }, steps: [{ trade: found.t1, kind: "acq" }, { trade: found.t2, kind: "acq" }] };
    const v = PL.verifyPlan(plan, start);
    check("verifyPlan rejects the plan at step 2", !v.ok && v.failedAt === 1, v.error);
  }
}

// ---- 3. traded player exceptions consumed ----
console.log("traded player exceptions");
{
  // ATL's $2,150,917 exception (Ryan Nembhard, no hard cap to use it): absorb a non-minimum player
  const tpe = window.RULES.tpe.ATL.find((t) => t.from.startsWith("Ryan Nembhard"));
  let z = null, C = null;
  for (const t of Object.keys(R)) if (t !== "ATL") for (const p of R[t]) if (!z && !p.min && p.salary > 1.5e6 && p.salary < tpe.amount - 2e5 && !E.restrictionFor(t, p.player) &&
    PL.applyTrade(start, { date: "2026-12-10", moves: [mv(p.player, t, "ATL")] }).ok) { z = p; C = t; }
  check("found a player who fits in it", !!z);
  if (z) {
    const a = PL.applyTrade(start, { date: "2026-12-10", moves: [mv(z.player, C, "ATL")] });
    const used = a.r.perTeam.find((p) => p.abbr === "ATL").tpeUsed;
    check(`ATL absorbs ${z.player} into an exception`, used.length === 1, JSON.stringify(used));
    const u = used[0], left = a.state.rules.tpe.ATL.find((t) => t.from === u.from);
    check("the exception used shrinks by the salary absorbed; the rest remains", left && Math.abs(left.amount - (u.amount - u.used)) < 1, JSON.stringify(left));
    check("the real exception list is untouched", window.RULES.tpe.ATL.find((t) => t.from === u.from).amount === u.amount);
    // a second player bigger than what is left can't go into the same exception
    const big = Object.keys(R).filter((t) => t !== "ATL" && t !== C).flatMap((t) => R[t].map((p) => ({ t, p })))
      .find(({ t, p }) => !p.min && p.salary > left.amount + 250000 && p.salary <= u.amount && !E.restrictionFor(t, p.player) &&
        PL.applyTrade(start, { date: "2026-12-10", moves: [mv(p.player, t, "ATL")] }).ok &&
        PL.applyTrade(start, { date: "2026-12-10", moves: [mv(p.player, t, "ATL")] }).r.perTeam.find((x) => x.abbr === "ATL").tpeUsed.some((x) => x.from === u.from));
    if (big) {
      const later = PL.applyTrade(a.state, { date: "2026-12-11", moves: [mv(big.p.player, big.t, "ATL")] });
      check(`after step 1, ${big.p.player} no longer fits the same exception`, !later.ok || !later.r.perTeam.find((x) => x.abbr === "ATL").tpeUsed.some((x) => x.from === u.from), codes(later).join());
    }
  }
}

// ---- 4. the two-month restriction, by date ----
console.log("aggregation restriction");
{
  const s1 = PL.applyTrade(start, { date: "2026-12-10", moves: [mv("Cameron Johnson", "DEN", "ATL"), mv("CJ McCollum", "ATL", "DEN")] }).state;
  // DEN combines McCollum with another salary for one bigger player
  let hit = null;
  const den = s1.rosters.DEN.filter((p) => p.player !== "CJ McCollum" && !p.min && p.salary > 2e6);
  search: for (const other of den) for (const B of Object.keys(R)) if (B !== "DEN" && B !== "ATL") for (const y of R[B]) {
    const tot = rec("ATL", "CJ McCollum").salary + other.salary;
    if (y.salary <= Math.max(rec("ATL", "CJ McCollum").salary, other.salary) || y.salary > tot || E.restrictionFor(B, y.player)) continue;
    const tr = (date) => ({ date, moves: [mv("CJ McCollum", "DEN", B), mv(other.player, "DEN", B), mv(y.player, B, "DEN")] });
    const late = PL.applyTrade(s1, tr("2027-02-10"));
    if (!late.ok || late.v.status === "uncertain") continue;
    const early = PL.applyTrade(s1, tr("2027-01-05"));
    if (early.ok || !codes(early).includes("NO_AGG")) continue;      // only works with McCollum's salary combined
    hit = { early, late, y, B };
    break search;
  }
  check("found a deal that combines McCollum's salary", !!hit);
  if (hit) {
    check("before Feb 10 it is illegal: McCollum can't be combined yet (NO_AGG)", !hit.early.ok && codes(hit.early).includes("NO_AGG"), codes(hit.early).join());
    check("on Feb 10 the same trade is legal", hit.late.ok);
    const second = { date: "2027-01-05", moves: hit.late.sides.find((s) => s.abbr === "DEN").outgoing.map((p) => mv(p.player, "DEN", hit.B)).concat([mv(hit.y.player, hit.B, "DEN")]) };
    const plan = { team: "DEN", goal: { kind: "get", team: "DEN", targets: [hit.B + "|" + hit.y.player] }, steps: [
      { trade: { date: "2026-12-10", moves: [mv("Cameron Johnson", "DEN", "ATL"), mv("CJ McCollum", "ATL", "DEN")] }, kind: "acq" },
      { trade: second, kind: "acq" }] };
    check("verifyPlan rejects it dated Jan 5", !PL.verifyPlan(plan, start).ok);
    plan.steps[1].trade.date = "2027-02-10";
    check("...and accepts it dated Feb 10", PL.verifyPlan(plan, start).ok);
    plan.steps[1].trade.date = "2027-02-12";
    check("...but not after the deadline", !PL.verifyPlan(plan, start).ok && /deadline/.test(PL.verifyPlan(plan, start).error));
    plan.steps[1].trade.date = "2026-12-09";
    check("...and not dated before step 1", !PL.verifyPlan(plan, start).ok);
  }
}

// ---- 5. cash and picks ----
console.log("cash and picks");
{
  const z = rec("ATL", "Zuby Ejiofor");
  const a = PL.applyTrade(start, { date: "2026-12-10", moves: [mv(z.player, "ATL", "BKN")], cash: [{ from: "ATL", to: "BKN", amt: 1000000 }] });
  check("a trade with cash applies", a.ok, a.error);
  const c0 = E.cashSoFar("ATL"), b0 = E.cashSoFar("BKN");
  check("cash sent and received so far grow by the trade's cash", a.state.rules.cash.ATL.sent === c0.sent + 1e6 && a.state.rules.cash.BKN.received === b0.received + 1e6);
  const own2 = window.PICKS.picks.find((s) => s.holder === "ATL" && s.orig === "ATL" && s.kind === "own" && s.r === 2 && s.y >= 2028);
  const b = PL.applyTrade(start, { date: "2026-12-10", moves: [mv(z.player, "ATL", "BKN")], picks: [{ y: own2.y, r: 2, orig: "ATL", from: "ATL", to: "BKN" }] });
  check("a trade with a pick applies", b.ok, b.error);
  check("the pick's holder changes in the new state only", b.state.picks.picks.find((s) => s.y === own2.y && s.r === 2 && s.orig === "ATL").holder === "BKN" && own2.holder === "ATL");
  check("...and the engine sees it: ATL can't trade that pick again", !PL.applyTrade(b.state, { date: "2026-12-11", moves: [mv(rec("ATL", "Jalen Johnson").player, "ATL", "BKN")], picks: [{ y: own2.y, r: 2, orig: "ATL", from: "ATL", to: "BKN" }] }).ok);
}

// ---- 6. search: Denver gets under the 2nd apron, then trades for Derrick White ----
console.log("search");
const WHITE = "BOS|Derrick White";
{
  const ap = E.apronSalary("DEN");
  check("Denver starts over the 2nd apron (apron salary with incentives)", ap > S.apron2, E.fmt(ap));
  const white = rec("BOS", "Derrick White");
  const direct = E.enumerateAcquire("DEN", [{ team: "BOS", ...white }], { maxOut: 3 });
  const fair = direct.trades.filter((t) => t.delta.BOS >= -0.5 && PL.applyTrade(start, { date: "2026-12-10", moves: [mv("Derrick White", "BOS", "DEN"), ...t.outgoing.map((q) => mv(q.player, "DEN", "BOS"))] }).ok);
  check("no single legal trade (up to 3 players out, BOS giving up at most half a win) gets White to Denver today", fair.length === 0, fair.length + " found");
  const t0 = Date.now();
  const res = await PL.search({ kind: "under", team: "DEN", line: "apron2", stay: true, targets: [WHITE] }, { maxMoves: 2, start });
  console.log(`    (search ${Date.now() - t0} ms, ${res.stats.checked} trades checked)`);
  check("the planner finds plans, and says no single trade does it", res.plans.length > 0 && res.direct === 0, JSON.stringify(res.stats));
  const p = res.plans[0];
  if (p) {
    check("plan: two trades, the first gets under the 2nd apron (as the goal's step, or by making room for White below the 1st)", p.steps.length === 2 && (p.steps[0].kind === "under" || p.steps[0].kind === "flex"));
    const v = p.verified;
    check("every step was replayed: not illegal on the state the step before left", v.ok && v.steps.every((s) => s.status !== "illegal"));
    check("after step 1 DEN is under the 2nd apron", v.steps[0].after.DEN.apronSalary <= S.apron2);
    check("and it stays under after getting White", v.steps[1].after.DEN.apronSalary <= S.apron2 && v.final.rosters.DEN.some((x) => x.player === "Derrick White"));
    check("dates in order, by the deadline", v.steps[0].date <= v.steps[1].date && v.steps[1].date <= "2027-02-11");
    check("step 2 was checked on step 1's state (its before = step 1's after)", Math.abs(v.steps[1].before.DEN.apronSalary - v.steps[0].after.DEN.apronSalary) < 1);
    const alone = PL.applyTrade(start, p.steps[1].trade);
    check("step 2 alone, on today's league, is illegal: it needs step 1", !alone.ok, codes(alone).join());
    check("ranked: no plan above another with a lower score", res.plans.every((x, i) => !i || res.plans[i - 1].score <= x.score + 1e-9));
    check("dropping step 1 fails the replay", !PL.verifyPlan({ ...p, steps: [p.steps[1]] }, start).ok);
    const swapped = { ...p, steps: [p.steps[1], p.steps[0]].map((s) => ({ ...s, trade: { ...s.trade, date: p.steps[1].trade.date } })) };
    check("swapping the steps fails the replay", !PL.verifyPlan(swapped, start).ok);
    // certificate
    const cert = PL.certificate(p, start), back = JSON.parse(JSON.stringify(cert));
    check("certificate: format and version", back.format === "cap-lab-plan" && back.version === 1);
    check("certificate: start snapshot has every team in the plan, with roster and apron salary", Object.keys(back.start.teams).includes("DEN") &&
      back.start.teams.DEN.roster.length === R.DEN.length && Math.abs(back.start.teams.DEN.apronSalary - ap) < 1 && back.start.teams.DEN.roster.some((r) => r.player === "Cameron Johnson" && r.ui === 3937500));
    check("certificate: steps with dates, moves, verdicts, per-team figures", back.steps.length === 2 && back.steps.every((s) => s.date && s.moves.length && s.verdict && s.perTeam.length && s.after.DEN));
    check("certificate: constants and goal", back.constants.apron2 === S.apron2 && back.constants.tradeDeadline === "2027-02-11" && back.goal.kind === "under" && back.goal.stay === true);
    // link round trip
    const d = PL.decode(PL.encode(p));
    check("plan link round trip", d && d.steps.length === 2 && JSON.stringify(d.steps.map((s) => s.trade)) === JSON.stringify(p.steps.map((s) => ({ date: s.trade.date, moves: s.trade.moves.map((m) => ({ from: m.from, player: m.player, to: m.to })) }))));
    check("a decoded link replays", PL.verifyPlan(d, start).ok);
    check("a garbled link is refused", PL.decode("not-a-plan") === null);
  }
}
{
  // goal "get": the same player, with a trade that makes room first
  const res = await PL.search({ kind: "get", team: "DEN", targets: [WHITE] }, { maxMoves: 2, start });
  const p = res.plans[0];
  check("get White: a two-trade plan whose first trade makes room", p && p.steps.length === 2 && p.steps[0].kind === "flex");
  if (p) check("...and the replay records why: the second trade is illegal without the first", p.verified.steps[0].unlocks && p.verified.steps[0].unlocks.ok === false &&
    /Without it, step 2 is not legal/.test(PL.whyText(p, 0, p.verified)));
}
{
  // a room-making trade is kept only when the trade after it is illegal without it
  const res = await PL.search({ kind: "get", team: "DEN", targets: ["ATL|CJ McCollum"] }, { maxMoves: 2, start });
  check("get McCollum: a direct trade exists and is found", res.direct > 0 && res.plans.some((p) => p.steps.length === 1));
  for (const p of res.plans.filter((x) => x.steps.some((s) => s.kind === "flex"))) {
    const i = p.steps.findIndex((s) => s.kind === "flex"), next = p.steps[i + 1].trade;
    const without = PL.applyTrade(p.verified.steps[i].stateBefore, next);
    check("a room-making step is needed: the next trade fails without it", !without.ok);
  }
  check("no plan is just a value grab before a trade that works anyway", res.plans.every((p) => !p.steps.some((s) => s.kind === "flex") || p.verified.steps.some((s) => s.unlocks)));
}
{
  // two targets in sequence
  const res = await PL.search({ kind: "two", team: "DEN", targets: ["ATL|CJ McCollum", "WAS|Justin Champagnie"] }, { maxMoves: 2, start });
  const p = res.plans[0];
  check("two targets: a plan that gets both", p && p.verified.ok && ["CJ McCollum", "Justin Champagnie"].every((n) => p.verified.final.rosters.DEN.some((x) => x.player === n)), JSON.stringify(res.stats));
  if (p) check("...never sending away a player an earlier step brought in", p.steps.every((s, i) => s.trade.moves.filter((m) => m.from === "DEN").every((m) => !p.steps.slice(0, i).some((q) => q.trade.moves.some((x) => x.to === "DEN" && x.player === m.player)))));
}
check("after all searches the real data is still untouched", JSON.stringify([window.ROSTERS, window.ADJ, window.RULES, window.PICKS]) === real && window.CAP_TODAY === "2026-12-10");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
})();
