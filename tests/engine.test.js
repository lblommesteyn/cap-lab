// Regression tests for the cap engine. Run: node tests/engine.test.js
const fs = require("fs"), path = require("path");
global.window = {};
const root = path.join(__dirname, "..");
// Scenario tests on frozen data (tests/fixtures/data-20261211.js): their trades name real players and
// depend on teams' payrolls, so the daily data (trades, signings) would otherwise break them.
eval(fs.readFileSync(path.join(root, "tests/fixtures/data-20261211.js"), "utf8"));
eval(fs.readFileSync(path.join(root, "engine.js"), "utf8"));
const E = window.ENG, R = window.ROSTERS;
window.CAP_TODAY = "2026-12-08";   // deterministic: restrictions are date-dependent

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (detail ? "  — " + detail : "")); }
}
const P = (team, name) => ({ team, ...R[team].find((p) => p.player.startsWith(name)) });

// 1. sideLegal must agree with validateTrade (the NaN bug: numbers vs {salary})
check("sideLegal(numbers) == validateTrade(objects)",
  E.sideLegal("BKN", [2941440], 89033114) ===
  E.validateTrade([{ abbr: "BKN", outgoing: [{ salary: 2941440 }], incomingTotal: 89033114 }]).legal);

// 2. an absurd deal is illegal
check("$2.9M for $89M is illegal", E.sideLegal("BKN", [2941440], 89033114) === false);

// 3. enumeration must not report every subset as legal
const jj = P("ATL", "Jalen Johnson"), jok = P("DEN", "Nikola");
const multi = E.enumerateAcquire("BKN", [jj, jok], 4);
const n = R.BKN.length; let allSubsets = 0;
for (let k = 1; k <= 4; k++) { let c = 1; for (let i = 0; i < k; i++) c = c * (n - i) / (i + 1); allSubsets += c; }
check("multi-target is not 'everything legal'", multi.trades.length < allSubsets,
  `${multi.trades.length} of ${allSubsets} subsets`);

// 4. invariant: every reported trade passes full re-verification on every side
const bad = multi.trades.filter((t) => !E.routePackage("BKN", [jj, jok], t.outgoing));
check("every multi-target trade re-verifies", bad.length === 0, `${bad.length} failed`);

// 5. two independent paths agree on single-target counts
const single = E.enumerateAcquire("BKN", [jj], 4).trades.length;
const legacy = E.enumerateTwoTeam("BKN", "ATL", jj, 4).length;
check("enumerateAcquire == enumerateTwoTeam (single target)", single === legacy, `${single} vs ${legacy}`);

// 6. known worked example (Trade Machine fix box)
const dw = P("BOS", "Derrick White"), tm = P("BKN", "Terance Mann");
check("Mann($15.5M) for White($30.3M) illegal for BKN", E.sideLegal("BKN", [tm.salary], dw.salary) === false);
check("minOutgoingFor(White) = $21.252M (White $30.348M - $9.096M buffer)", E.minOutgoingFor(dw.salary) === dw.salary - E.TPE_BUFFER);
check("…and that amount is actually enough", E.sideLegal("BKN", [E.minOutgoingFor(dw.salary)], dw.salary) === true);
// the displayed tiers (S.tiers, also in the plan certificate) are exactly matchingCap: same allowance
// at every breakpoint and either side of it ($8,846,000 and $35,384,000 with the $9,096,000 buffer)
{
  const T = E.S.tiers, byTier = (o) => { const t = T.find((x) => o <= x.ub); return Math.floor(o * t.pct) + t.flat; };
  check("tier breakpoints $8,846,000 / $35,384,000, flat $9,096,000",
    T[0].ub === 8846000 && T[1].ub === 35384000 && T[1].flat === E.TPE_BUFFER && T[0].ub === E.TPE_BUFFER - 250000 && T[1].ub === 4 * (E.TPE_BUFFER - 250000));
  const pts = [0, 1, 5e6, 8845999, 8846000, 8846001, 9096000, 9100000, 2e7, 35199999, 35200000, 35383999, 35384000, 35384001, 35400000, 6e7];
  const bad = pts.filter((o) => byTier(o) !== E.matchingCap(o));
  check("S.tiers reproduce matchingCap at and around each breakpoint", bad.length === 0, bad.join(", "));
}

// 7. every 1-player legal package for a single target really is legal both ways
const ones = E.enumerateAcquire("BKN", [jj], 4).trades.filter((t) => t.outgoing.length === 1);
check("1-for-1 packages are legal for both teams",
  ones.every((t) => E.sideLegal("BKN", [t.outTot], jj.salary) && E.sideLegal("ATL", [jj.salary], t.outTot)));

// 8. hard caps: a trade can't push a hard-capped team over its line (the apron
//    100% rule already forbids crossing via trade; HARD_CAP is a safety net)
const hc = E.validateTrade([{ abbr: "TOR", outgoing: [{ salary: 50e6 }], incomingTotal: 62.5e6 }]);
check("TOR (1st-apron hard cap) can't cross $209.0M via trade", !hc.legal);
const atl = E.enumerateAcquire("ATL", [P("BKN", "Michael Porter")], { maxOut: 4 }).trades;
check("hard-capped acquirer never ends above its line",
  atl.every((t) => E.teamSalary("ATL") - t.outTot + P("BKN", "Michael Porter").salary <= E.hardCapLine("ATL") + 1));
check("non-hard-capped team has no line", E.hardCapLine("BKN") === null);

// 9. trade restrictions (Dec 15 rule) — and they lift on the date
const sharpe = P("BKN", "Day'Ron Sharpe");
const banned = E.validateTrade([{ abbr: "BKN", outgoing: [sharpe], incomingTotal: 0 }]);
check("Dec-15 signee can't be traded on Dec 8", banned.findings.some((f) => f.code === "RESTRICTED"));
window.CAP_TODAY = "2026-12-15";
check("…and can be on Dec 15", !E.validateTrade([{ abbr: "BKN", outgoing: [sharpe], incomingTotal: 0 }]).findings.some((f) => f.code === "RESTRICTED"));
window.CAP_TODAY = "2026-12-08";
check("restricted players never appear in BKN packages",
  E.enumerateAcquire("BKN", [jj], { maxOut: 4 }).trades.every((t) => t.outgoing.every((p) => !E.restrictionFor("BKN", p.player))));
const trae = P("WAS", "Trae Young");
check("acquiring a restricted target is blocked", (E.enumerateAcquire("BKN", [trae], 4).blocked || []).length === 1);

// 10. no-aggregation: Dejounte Murray alone is fine, with another salary is not
const dm = P("PHX", "Dejounte Murray"), other = R.PHX.find((p) => p.player !== dm.player && !E.restrictionFor("PHX", p.player));
check("noagg player alone: no NO_AGG", !E.validateTrade([{ abbr: "PHX", outgoing: [dm], incomingTotal: 0 }]).findings.some((f) => f.code === "NO_AGG"));
check("noagg player + another salary, nothing back: allowed (nothing is combined)", !E.validateTrade([{ abbr: "PHX", outgoing: [dm, other], incomingTotal: 0 }]).findings.some((f) => f.code === "NO_AGG"));
check("noagg player combined with another to take in one bigger salary: NO_AGG", E.validateTrade([{ abbr: "PHX", outgoing: [dm, other], incoming: [{ player: "X", salary: dm.salary + other.salary }] }]).findings.some((f) => f.code === "NO_AGG"));

// 11. value: deltas present and 'fair' sort is ascending in fairness
const fair = E.enumerateAcquire("BKN", [jj], { sort: "fair" }).trades;
check("fair sort ascending", fair.every((t, i) => i === 0 || fair[i - 1].fairness <= t.fairness + 1e-9));
check("value delta sums to zero for a 2-team trade", fair.every((t) => Math.abs(t.delta.BKN + t.delta.ATL) < 1e-6));
const gain = E.enumerateAcquire("BKN", [jj], { sort: "gain" }).trades;
check("gain sort: first is best for BKN", gain.length && gain.every((t) => t.delta.BKN <= gain[0].delta.BKN + 1e-9));
check("protect works", E.enumerateAcquire("BKN", [jj], { protect: ["Michael Porter Jr."] }).trades.every((t) => t.outgoing.every((p) => p.player !== "Michael Porter Jr.")));

// ---- goals: sell / dump / get under a line ----
const T = (tm, n) => P(tm, n);
check("tax: $10M over, non-repeater = $10.984M (2025-26 rates)", Math.abs(E.taxBill(E.S.tax + 10e6, false) - 10.984e6) < 1e3);
check("tax: $10M over, repeater = $30.984M (+$2 per dollar)", Math.abs(E.taxBill(E.S.tax + 10e6, true) - 30.984e6) < 1e3);
check("tax: zero under the line", E.taxBill(E.S.tax - 1, true) === 0);
const sell = E.enumerateSell("ATL", [jj], { maxIn: 2 });
check("sell: every result legal on both sides", sell.trades.length > 0 && sell.trades.every((t) =>
  E.validateTrade([{ abbr: "ATL", outgoing: [jj], incoming: t.incoming }, { abbr: t.partner, outgoing: t.incoming, incoming: [jj] }]).legal));
check("sell: partner never loses more than 0.5W", sell.trades.every((t) => t.delta[t.partner] >= -0.5 - 1e-9));
check("sell: no other team's cornerstone comes back", sell.trades.every((t) => t.incoming.every((p) => !E.isCore(t.partner, p))));
check("keepReason: Boozer (No. 3 pick 2026) is off limits", E.isCore("MEM", T("MEM", "Cameron Boozer")));
const dump = E.enumerateSell("ATL", [T("ATL", "CJ McCollum")], { maxIn: 1, allowEmpty: true, sort: "saved" });
check("dump: sorted by salary saved", dump.trades.every((t, i) => i === 0 || dump.trades[i - 1].saved >= t.saved));
for (const tm of ["PHX", "MIN"]) {
  const u = E.enumerateUnder(tm, "tax", {});
  check(`under tax (${tm}): results exist, end under, verify legal`, u.trades.length > 0 && u.trades.every((t) => {
    if (t.after > E.S.tax + 0.5) return false;
    const sides = [{ abbr: tm, outgoing: t.legs.flatMap((l) => l.outgoing), incoming: t.legs.flatMap((l) => l.incoming) },
      ...t.legs.map((l) => ({ abbr: l.partner, outgoing: l.incoming, incoming: l.outgoing }))];
    return E.validateTrade(sides).legal;
  }));
  check(`under tax (${tm}): own cornerstones kept`, u.trades.every((t) => t.legs.every((l) => l.outgoing.every((p) => !E.isCore(tm, p)))));
}

// ---- second-apron aggregation is judged on salary AFTER the trade (CBA; Hoops Rumors glossary) ----
{
  const gordon = T("DEN", "Aaron Gordon"), strawther = T("DEN", "Julian Strawther"), herro = T("MIA", "Tyler Herro");
  // fixture: Denver $2M over the 2nd apron (its rebuilt Dec 2026 payroll is just under it)
  const savedDEN = window.ADJ.DEN;
  window.ADJ.DEN = { ...savedDEN, official_salary: E.S.apron2 + 2e6 };
  const before = E.teamSalary("DEN");
  check("DEN starts over the 2nd apron", before > E.S.apron2);
  // two DEN players out, less back: ends under the 2nd apron, so aggregating is allowed
  const under = E.validateTrade([{ abbr: "DEN", outgoing: [gordon, strawther], incomingTotal: 1e6 }]);
  check("2nd-apron team may aggregate when the trade takes it below the apron",
    !under.findings.some((f) => f.code === "AGGREGATION"));
  // two DEN players out, more back: still over after, so aggregating is banned
  const over = E.validateTrade([{ abbr: "DEN", outgoing: [gordon, strawther], incomingTotal: gordon.salary + strawther.salary }]);
  check("2nd-apron team may not combine salaries if it stays above the apron",
    over.findings.some((f) => f.code === "AGGREGATION"));
  // two players out, two players back, each covered by its own outgoing salary: not aggregation
  const a = { player: "A", salary: gordon.salary - 1000 }, b = { player: "B", salary: strawther.salary - 1000 };
  const pairwise = E.validateTrade([{ abbr: "DEN", outgoing: [gordon, strawther], incoming: [a, b] }]);
  check("2nd-apron team may send 2 players if each incoming one fits under a single outgoing salary",
    !pairwise.findings.some((f) => f.code === "AGGREGATION"));
  check("fitsWithoutAggregation: 30+10 out, 25+9 in fits; 35 in does not",
    E.fitsWithoutAggregation([30, 10], [25, 9], (o) => o) && !E.fitsWithoutAggregation([30, 10], [35], (o) => o));
  check("Denver can get under the 1st apron by trade", E.enumerateUnder("DEN", "apron1", { maxOut: 3 }).trades.length > 0);
  window.ADJ.DEN = savedDEN;
}

// ---- audit fixes (Dec 8): matching formula, $250K room cushion, minimum contracts, deadline ----
{
  let mono = true; for (let x = 0; x < 70e6; x += 1000) if (E.matchingCap(x + 1000) < E.matchingCap(x)) mono = false;
  check("matching allowance never decreases (no cliffs)", mono);
  check("matching: Siakam-style example, $30,722,116 out -> $38,652,645 back (Hoops Rumors)",
    Math.max(Math.min(2 * 30722116 + 250000, 30722116 + 7500000), Math.floor(30722116 * 5 / 4) + 250000) === 38652645);
  const holland = T("DET", "Ron Holland"), dort = T("ATL", "Luguentz Dort");
  check("Holland ($9.07M) for Dort ($18.22M) is now illegal for DET (allowance ~$18.17M)",
    !E.validateTrade([{ abbr: "DET", outgoing: [holland], incoming: [dort] }]).legal);
  const swain = T("CHI", "Dailyn Swain");
  check("BKN can absorb Swain into room + $250K cushion",
    E.validateTrade([{ abbr: "BKN", outgoing: [], incoming: [swain] }, { abbr: "CHI", outgoing: [swain], incoming: [] }]).legal);
  const minGuy = Object.values(R).flat().find((p) => p.min);
  check("minimum contracts are flagged", !!minGuy);
  const v = E.validateTrade([{ abbr: "NYK", outgoing: [], incoming: [{ ...minGuy }] }]);
  check("an apron team can take a minimum contract with nothing going out", !v.findings.some((f) => f.code === "TRADE_MATCH"));
  window.CAP_TODAY = "2027-03-01";
  check("no trades after the deadline", !E.validateTrade([{ abbr: "BKN", outgoing: [T("BKN", "Terance Mann")], incoming: [] }]).legal);
  window.CAP_TODAY = "2026-12-08";
}


// ---- second audit (Dec 8): separate matching groups, per-group restrictions, calendar ----
{
  // Brooklyn sends Mann + Brown for McCollum + Dort: pooled, $24.3M allows $33.4M, short of $38.7M;
  // matched separately (Mann for McCollum, Brown for Dort) each fits. (Was Atlanta's Daniels split
  // until Atlanta's unlikely incentives, counted Dec 9, put it over the first apron after that trade.)
  const mann = T("BKN", "Terance Mann"), brown = T("BKN", "Mikel Brown"), cj = T("ATL", "CJ McCollum"), dort = T("ATL", "Luguentz Dort");
  const bkn = E.validateTrade([{ abbr: "BKN", outgoing: [mann, brown], incoming: [cj, dort] },
                               { abbr: "ATL", outgoing: [cj, dort], incoming: [mann, brown] }]);
  check("separate matching: Mann+Brown for McCollum+Dort is legal though the pooled allowance falls short",
    bkn.legal, JSON.stringify(bkn.findings));
  check("the pooled allowance alone would not cover it", E.matchingCap(mann.salary + brown.salary) < cj.salary + dort.salary);
  const g = bkn.perTeam[0].groups;
  check("BKN's matching uses two one-for-one groups", g && g.length === 2 && g.every((x) => x.out.length === 1), JSON.stringify(g));
  // and Atlanta's old example is now illegal: with its incentives it ends over the first apron (100% matching, and its hard cap)
  const daniels = T("ATL", "Dyson Daniels"), dfs = T("ATL", "Dorian Finney-Smith"), randle = T("BKN", "Julius Randle");
  const atl = E.validateTrade([{ abbr: "ATL", outgoing: [daniels, dfs], incoming: [randle, mann] }, { abbr: "BKN", outgoing: [randle, mann], incoming: [daniels, dfs] }]);
  check("Atlanta's Daniels split now ends over the first apron, so it is illegal", !atl.legal && atl.perTeam[0].afterApron > E.S.apron1, JSON.stringify(atl.findings.map((f) => f.code)));

  const jw = T("OKC", "Jalen Williams"), caruso = T("OKC", "Alex Caruso"), cliff = T("OKC", "Nique Clifford"), tatum = T("BOS", "Jayson Tatum");
  const okc = E.validateTrade([{ abbr: "OKC", outgoing: [jw, caruso, cliff], incoming: [tatum] }]);
  check("a recently acquired player (Clifford) does not block combining Williams + Caruso", !okc.findings.some((f) => f.code === "NO_AGG"), JSON.stringify(okc.findings));
  const okc2 = E.validateTrade([{ abbr: "OKC", outgoing: [caruso, cliff], incoming: [{ player: "X", salary: 22500000 }] }]);
  check("...but Clifford's own salary still can't be combined before Jan 8", okc2.findings.some((f) => f.code === "NO_AGG"), JSON.stringify(okc2.findings));

  const mins = [{ player: "A", salary: 2000000, ms: true }, { player: "B", salary: 2000000, ms: true }, { player: "C", salary: 4000000 }];
  const inc = [{ player: "Y", salary: 15000000 }];
  const before15 = E.validateTrade([{ abbr: "ATL", outgoing: mins, incoming: inc }], { synthetic: true, side: true });
  check("Dec 8: three salaries for one player with two minimum contracts is illegal (6(j)(4)(ii))", before15.findings.some((f) => f.code === "MIN_AGG"), JSON.stringify(before15.findings));
  window.CAP_TODAY = "2026-12-15";
  check("Dec 15 to the deadline: the same trade is legal", E.validateTrade([{ abbr: "ATL", outgoing: mins, incoming: inc }], { synthetic: true, side: true }).legal);
  window.CAP_TODAY = "2026-12-08";
  check("one minimum contract among three is fine", E.validateTrade([{ abbr: "ATL", outgoing: [mins[0], { ...mins[1], ms: false }, mins[2]], incoming: inc }], { synthetic: true, side: true }).legal);

  check("an empty trade is illegal", !E.validateTrade([{ abbr: "ATL", outgoing: [], incoming: [] }, { abbr: "BKN", outgoing: [], incoming: [] }]).legal);
  check("the same player twice is illegal", E.validateTrade([{ abbr: "ATL", outgoing: [daniels, daniels], incoming: [randle] }]).findings.some((f) => f.code === "DUPLICATE"));

  window.CAP_TODAY = "2027-04-20";
  window.RULES.seasonOver = { ATL: "2027-04-11", BKN: "2027-04-11" };
  check("after the deadline, teams whose seasons are over can trade", E.validateTrade([{ abbr: "ATL", outgoing: [daniels], incoming: [randle] }, { abbr: "BKN", outgoing: [randle], incoming: [daniels] }]).legal);
  const exp = Object.values(R.BKN).find((p) => p.yrs && p.yrs.length === 1 && !p.min);
  check("...but not players in the last season of their contract (8(c))", !exp || E.validateTrade([{ abbr: "BKN", outgoing: [T("BKN", exp.player)], incoming: [] }]).findings.some((f) => f.code === "EXPIRING"));
  delete window.RULES.seasonOver;
  window.CAP_TODAY = "2026-12-08";

  const key = Object.keys(window.RULES.restrict).find((k) => window.RULES.restrict[k].kind === "noagg" && window.RULES.restrict[k].until <= "2027-02-16");
  if (key) {
    const [tm, nm] = key.split("|");
    window.CAP_TODAY = "2027-02-10";
    check("6(j)(4)(i): acquired by Dec 16, can be combined again from the day before the deadline", !E.restrictionFor(tm, nm));
    window.CAP_TODAY = "2026-12-08";
  }
}


// ---- third audit (Dec 8): side mode, apron after the trade, minimum-contract choice, integrity ----
{
  const z = T("ATL", "Zuby Ejiofor");
  check("a team with room can absorb a player with nothing going back (side check)", E.sideLegal("BKN", [], [z]));
  const dump = E.validateTrade([{ abbr: "ATL", outgoing: [z], incoming: [] }, { abbr: "BKN", outgoing: [], incoming: [z] }]);
  check("...and as a whole trade", dump.legal, JSON.stringify(dump.findings));
  const sell = E.enumerateSell("ATL", [z], { allowEmpty: true, maxIn: 0 });
  check("salary-dump search finds partners again", sell.trades.length > 0, String(sell.trades.length));

  const booker = T("PHX", "Devin Booker"), murray = T("PHX", "Dejounte Murray"), mpj = T("BKN", "Michael Porter Jr."), randle = T("BKN", "Julius Randle");
  const phx = E.validateTrade([{ abbr: "PHX", outgoing: [booker, murray], incoming: [mpj, randle] }]);
  check("PHX ends under the 1st apron, so it gets expanded matching group by group (Booker/MPJ, Murray/Randle)",
    !phx.findings.some((f) => ["TRADE_MATCH", "NO_AGG"].includes(f.code)), JSON.stringify(phx.findings));

  const mins = [{ player: "A", salary: 2000000, ms: true }, { player: "B", salary: 2000000, ms: true }, { player: "C", salary: 4000000 }];
  const inc = [{ player: "D", salary: 13000000 }, { player: "E", salary: 1357763, min: true }, { player: "F", salary: 1357763, min: true }];
  const r = E.validateTrade([{ abbr: "ATL", outgoing: mins, incoming: inc }], { synthetic: true, side: true });
  check("minimum contracts can join the TPE: 3-for-3 avoids the minimum-aggregation limit", r.legal, JSON.stringify(r.findings));

  const kp = (n) => ({ ...T("OKC", n) });
  const okcSell = E.enumerateSell("OKC", [kp("Jalen Williams"), kp("Alex Caruso"), kp("Nique Clifford")], { maxIn: 1 });
  check("selling a package with a recently acquired player is no longer blocked up front", !okcSell.blocked, JSON.stringify(okcSell.blocked));

  check("made-up player rejected", !E.validateTrade([{ abbr: "ATL", outgoing: [{ player: "Made Up Player", salary: 10000000 }], incoming: [] }]).legal);
  check("real player at a fake salary rejected", !E.validateTrade([{ abbr: "ATL", outgoing: [{ ...T("ATL", "Dyson Daniels"), salary: 1 }], incoming: [] }]).legal);
  const d = T("ATL", "Dyson Daniels"), m = T("BKN", "Terance Mann");
  check("player sent to his own team rejected", E.validateTrade([{ abbr: "ATL", outgoing: [d], incoming: [d] }, { abbr: "BKN", outgoing: [m], incoming: [m] }]).findings.some((f) => f.code === "OWN_TEAM"));
  check("incoming player nobody sends rejected", E.validateTrade([{ abbr: "ATL", outgoing: [d], incoming: [m] }, { abbr: "BKN", outgoing: [], incoming: [d] }]).findings.some((f) => f.code === "NOT_SENT"));
  check("duplicate team side rejected", E.validateTrade([{ abbr: "ATL", outgoing: [d], incoming: [] }, { abbr: "ATL", outgoing: [], incoming: [d] }]).findings.some((f) => f.code === "DUPLICATE_SIDE"));
  check("negative salary rejected", E.validateTrade([{ abbr: "ATL", outgoing: [{ salary: -5 }], incoming: [] }], { side: true }).findings.some((f) => f.code === "BAD_SALARY" || f.code === "BAD_INPUT"));
  window.CAP_TODAY = "2027-07-01";
  check("dates outside the 2026-27 league year are rejected", E.validateTrade([{ abbr: "ATL", outgoing: [d], incoming: [m] }, { abbr: "BKN", outgoing: [m], incoming: [d] }]).findings.some((f) => f.code === "OUT_OF_SEASON"));
  window.CAP_TODAY = "2026-12-08";
}


// ---- fourth audit (Dec 8): canonical records, room + minimum exception, taxpayer MLE, empty packages ----
{
  const z = T("ATL", "Zuby Ejiofor");
  const fake0 = E.validateTrade([{ abbr: "ATL", outgoing: [z], incoming: [] }, { abbr: "BKN", outgoing: [], incoming: [{ ...z, salary: 0 }] }]);
  check("incoming record with a made-up salary is rejected", !fake0.legal && fake0.findings.some((f) => f.code === "UNKNOWN_PLAYER"), JSON.stringify(fake0.findings));
  const curry = T("GSW", "Stephen Curry"), mann = T("BKN", "Terance Mann");
  const fakeCurry = { ...curry, player: "Steph fake", min: true };
  const fc = E.validateTrade([{ abbr: "GSW", outgoing: [fakeCurry], incoming: [mann] }, { abbr: "BKN", outgoing: [mann], incoming: [fakeCurry] }]);
  check("Curry's ID under another name is rejected", !fc.legal && fc.findings.some((f) => f.code === "UNKNOWN_PLAYER"), JSON.stringify(fc.findings.map((f) => f.code)));
  check("a flag the record doesn't have (min) is rejected", !E.validateTrade([{ abbr: "GSW", outgoing: [{ ...curry, min: true }], incoming: [] }], { side: true }).legal);
  check("an anonymous salary can't be part of a full trade", !E.validateTrade([{ abbr: "ATL", outgoing: [{ salary: 5000000 }], incoming: [mann] }, { abbr: "BKN", outgoing: [mann], incoming: [] }]).legal);

  const straw = T("DEN", "Julian Strawther"), braz = T("DEN", "Trevon Brazile");
  const room = E.validateTrade([{ abbr: "DEN", outgoing: [straw, braz], incoming: [] }, { abbr: "BKN", outgoing: [], incoming: [straw, braz] }]);
  check("cap room for Strawther plus the minimum exception for Brazile (Brooklyn)", !room.findings.some((f) => f.abbr === "BKN" && f.sev === "error"), JSON.stringify(room.findings));

  check("GSW and HOU used the taxpayer MLE", E.usedTaxpayerMLE("GSW") && E.usedTaxpayerMLE("HOU") && !E.usedTaxpayerMLE("PHX"));
  const out10 = [{ salary: 10000000 }];
  check("a taxpayer-MLE team under the apron gets 100% + $250K, not expanded matching",
    E.validateTrade([{ abbr: "HOU", outgoing: [{ salary: 30000000 }], incomingTotal: 30250000 }], { side: true }).legal &&
    !E.validateTrade([{ abbr: "HOU", outgoing: [{ salary: 30000000 }], incomingTotal: 30250001 }], { side: true }).legal);

  const acq = E.enumerateAcquire("BKN", [{ team: "ATL", ...z }], 2);
  check("acquisition search includes sending nobody back", acq.trades.some((t) => t.outgoing.length === 0), String(acq.trades.length));
}


// ---- fifth audit (Dec 8): whole-trade validator only takes complete trades ----
{
  const z = T("ATL", "Zuby Ejiofor");
  check("trading a player to his own team in a one-team 'trade' is illegal", !E.validateTrade([{ abbr: "ATL", outgoing: [z], incoming: [z] }]).legal);
  check("sending a player nobody receives (incomingTotal) is illegal", !E.validateTrade([{ abbr: "ATL", outgoing: [z], incomingTotal: 0 }, { abbr: "BKN", outgoing: [], incomingTotal: 0 }]).legal);
  check("trading to a team that doesn't exist is illegal", !E.validateTrade([{ abbr: "ATL", outgoing: [z], incoming: [] }, { abbr: "XXX", outgoing: [], incoming: [z] }]).legal);
  check("single-team what-ifs still work in side mode", E.validateTrade([{ abbr: "BKN", outgoing: [], incoming: [z] }], { side: true }).legal);
}


// ---- sixth audit (Dec 8): hostile inputs ----
{
  const z = T("ATL", "Zuby Ejiofor");
  let threw = false, r;
  try { r = E.validateTrade([{ abbr: "ATL", outgoing: [z], incoming: [] }, { abbr: "toString", outgoing: [], incoming: [z] }]); } catch (e) { threw = true; }
  check("team code 'toString' is rejected, not a crash", !threw && r && !r.legal && r.findings.some((f) => f.code === "UNKNOWN_TEAM"));
  window.CAP_TODAY = "2026-13-99";
  const bad = E.validateTrade([{ abbr: "ATL", outgoing: [z], incoming: [] }, { abbr: "BKN", outgoing: [], incoming: [z] }]);
  check("impossible date 2026-13-99 is rejected", !bad.legal && bad.findings.some((f) => f.code === "BAD_DATE"));
  window.CAP_TODAY = "2027-02-29";
  check("Feb 29, 2027 (not a leap year) is rejected", !E.validateTrade([{ abbr: "ATL", outgoing: [z], incoming: [] }, { abbr: "BKN", outgoing: [], incoming: [z] }]).legal);
  window.CAP_TODAY = "2026-12-08";
}

// ---- seventh audit (Dec 9): malformed input is rejected by the schema check, never accepted or thrown
{
  const z = T("ATL", "Zuby Ejiofor"), a = { abbr: "ATL", outgoing: [z], incoming: [] };
  const rejects = (name, sides, opts) => {
    let r, threw = false;
    try { r = E.validateTrade(sides, opts); } catch (e) { threw = true; }
    check(name, !threw && r && !r.legal && r.findings.some((f) => f.code === "BAD_INPUT"), threw ? "threw" : JSON.stringify(r && r.findings.map((f) => f.code)));
  };
  rejects("abbr given as a list is rejected", [a, { abbr: ["BKN"], outgoing: [], incoming: [z] }]);
  rejects("incoming given as an object is rejected", [a, { abbr: "BKN", outgoing: [], incoming: {} }]);
  rejects("incomingTotal NaN is rejected", [{ abbr: "ATL", outgoing: [z], incomingTotal: NaN }], { side: true });
  rejects("incomingTotal -1 is rejected", [{ abbr: "ATL", outgoing: [z], incomingTotal: -1 }], { side: true });
  rejects("a trade that is not a list is rejected", { abbr: "ATL" });
  rejects("a null player is rejected", [{ abbr: "ATL", outgoing: [null], incomingTotal: 0 }], { side: true });
  rejects("a string salary is rejected", [{ abbr: "ATL", outgoing: [{ salary: "5000000" }], incomingTotal: 0 }], { side: true });
  rejects("min given as a string is rejected", [{ abbr: "ATL", outgoing: [{ ...z, min: "yes" }], incomingTotal: 0 }], { side: true });
  // and every real roster passes the schema
  check("every real player record passes the schema", Object.entries(R).every(([t, ps]) => !E.shapeProblem([{ abbr: t, outgoing: ps, incoming: ps }])));
}

// ---- eighth audit (Dec 9): a team selected but not taking part doesn't change the verdict
{
  const z = T("ATL", "Zuby Ejiofor");
  const two = [{ abbr: "ATL", outgoing: [z], incoming: [] }, { abbr: "BKN", outgoing: [], incoming: [z] }];
  const base = E.validateTrade(two).legal;
  const saved = window.ADJ.BOS, savedHC = window.RULES.hardCaps.BOS;
  window.ADJ.BOS = { ...(saved || {}), official_salary: E.S.apron1 + 5e6, apron_salary: E.S.apron1 + 5e6 };
  window.RULES.hardCaps.BOS = "apron1";
  const withIdle = E.validateTrade([...two, { abbr: "BOS", outgoing: [], incoming: [] }]);
  check("idle team over its hard cap doesn't block a trade it isn't in", base === true && withIdle.legal === true, JSON.stringify(withIdle.findings.map((f) => f.code)));
  check("idle team gets no per-team result", !withIdle.perTeam.some((p) => p.abbr === "BOS"));
  // but if Boston takes part, its hard cap applies
  const b = R.BOS.find((p) => p.salary < 3e6 && !E.restrictionFor("BOS", p.player));
  const inBos = E.validateTrade([{ abbr: "ATL", outgoing: [z], incoming: [b] }, { abbr: "BOS", outgoing: [b], incoming: [z] }]);
  check("a taking-part team over its hard cap is still checked", inBos.findings.some((f) => f.code === "HARD_CAP" && f.abbr === "BOS"));
  window.ADJ.BOS = saved; window.RULES.hardCaps.BOS = savedHC;
}

// ---- Dec 10 review ----
{
  // P0: getting under an apron reads Apron Team Salary, and a player's unlikely incentives count in what's shed
  const u = E.enumerateUnder("DEN", "apron2", { maxOut: 2, maxIn: 1 });
  check("Denver is not 'already under' the second apron", !u.already && Math.abs(u.need - (E.apronSalary("DEN") - E.S.apron2)) < 1, JSON.stringify({ already: u.already, need: u.need }));
  check("every Denver deal found ends under the second apron in apron salary, incentives included", u.trades.length > 0 && u.trades.every((t) => {
    const legs = t.legs, sides = [{ abbr: "DEN", outgoing: legs.flatMap((l) => l.outgoing), incoming: legs.flatMap((l) => l.incoming) },
      ...legs.map((l) => ({ abbr: l.partner, outgoing: l.incoming, incoming: l.outgoing }))];
    const r = E.validateTrade(sides); return r.legal && r.perTeam.find((p) => p.abbr === "DEN").afterApron <= E.S.apron2;
  }));
  const gordon = R.DEN.find((p) => p.player === "Aaron Gordon");
  check("a leg's saving counts the unlikely incentives that leave", u.trades.some((t) => t.legs.some((l) => l.outgoing.includes(gordon))) ? u.trades.filter((t) => t.legs.some((l) => l.outgoing.includes(gordon))).every((t) => t.legs.every((l) => Math.abs(l.saved - (l.outTot + l.outgoing.reduce((a, p) => a + (p.ui || 0), 0) - l.inTot - l.incoming.reduce((a, p) => a + (p.ui || 0), 0))) < 1)) : true);
  check("the tax line still uses Team Salary", E.enumerateUnder("DEN", "tax", { maxOut: 1 }).before === E.teamSalary("DEN"));
  // P0: the poison pill is enforced: Atlanta can't match Brandon Miller's $37.35M average with Daniels's $25M
  const dan = R.ATL.find((p) => p.player === "Dyson Daniels"), mil = R.CHA.find((p) => p.player === "Brandon Miller");
  const pp = E.validateTrade([{ abbr: "ATL", outgoing: [dan], incoming: [mil] }, { abbr: "CHA", outgoing: [mil], incoming: [dan] }]);
  check("Daniels for Miller is illegal: Atlanta matches Miller's poison-pill average", !pp.legal && pp.findings.some((f) => f.code === "TRADE_MATCH" && f.abbr === "ATL") && E.tradeSalaryIn(mil) > 37e6, JSON.stringify(pp.findings.map((f) => f.code + ":" + f.abbr)));
  check("Charlotte, sending him, counts his real salary", pp.perTeam.find((p) => p.abbr === "CHA").outTot === dan.salary - dan.salary + mil.salary);
  // P1: any payroll range is checked, however small; verdicts are legal / conditional / uncertain / illegal
  const saved = window.ADJ;
  try {
    const t = "BKN", o = "WAS", pz = R[o].filter((p) => !E.restrictionFor(o, p.player) && p.salary > 20e6 && !p.min).sort((a, b) => b.salary - a.salary)[0];
    const po = R[t].filter((p) => !E.restrictionFor(t, p.player) && p.salary < 3e6)[0];
    const sides = [{ abbr: o, outgoing: [pz], incoming: [po] }, { abbr: t, outgoing: [po], incoming: [pz] }];
    const need = E.S.cap + E.ROOM_CUSHION + po.salary - pz.salary;
    window.ADJ = { ...saved, [t]: { ...saved[t], official_salary: need, apron_salary: need, band: [need - 500, need + 500], apron_band: [need - 500, need + 500] } };
    const v = E.robustVerdict(sides);
    check("a $1,000 payroll range that decides a trade is still checked: uncertain", v.status === "uncertain" && v.close, JSON.stringify({ s: v.status, lo: v.lo, hi: v.hi }));
  } finally { window.ADJ = saved; }
  const z = R.ATL.find((p) => p.player === "Zuby Ejiofor"), b1 = R.BKN.filter((p) => !E.restrictionFor("BKN", p.player) && p.salary < 3e6).slice(0, 2);
  const cond = E.robustVerdict([{ abbr: "ATL", outgoing: [z], incoming: b1 }, { abbr: "BKN", outgoing: b1, incoming: [z] }]);
  check("a trade that needs a waiver is conditional, with the move named", R.ATL.length - 1 + b1.length > 15 ? cond.status === "conditional" && cond.needs.some((n) => n.abbr === "ATL" && /waives/.test(n.what)) : true, JSON.stringify({ s: cond.status, needs: cond.needs }));
  const bad = E.robustVerdict([{ abbr: "ATL", outgoing: [dan], incoming: [mil] }, { abbr: "CHA", outgoing: [mil], incoming: [dan] }]);
  check("an illegal trade is 'illegal'", bad.status === "illegal");
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
