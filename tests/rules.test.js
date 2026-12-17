// Trade rules beyond salary matching: cash, roster size, hard caps a trade triggers, existing traded
// player exceptions, the poison pill. Run: node tests/rules.test.js   (the z3 checks need the z3 CLI)
const fs = require("fs"), path = require("path"), { execFileSync } = require("child_process");
global.window = { CAP_TODAY: "2026-12-08" };
const root = path.join(__dirname, "..");
// Scenario tests on frozen data (tests/fixtures/data-20261211.js): their trades name real players and
// depend on teams' payrolls, so the daily data (trades, signings) would otherwise break them.
for (const f of ["tests/fixtures/data-20261211.js", "engine.js", "smt.js"]) eval(fs.readFileSync(path.join(root, f), "utf8"));
const E = window.ENG, R = window.ROSTERS, S = E.S, RULES = window.RULES, SMT = window.SMT;

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (detail ? "  -- " + detail : "")); }
}
const T = (team, name) => ({ ...R[team].find((p) => p.player.startsWith(name)) });
const codes = (r) => r.findings.map((f) => f.code);
const has = (r, code, abbr) => r.findings.some((f) => f.code === code && (!abbr || f.abbr === abbr));
const show = (r) => JSON.stringify(r.findings.map((f) => f.code + ":" + f.abbr));
/* run fn with team salaries, exceptions, cash history or the date temporarily replaced */
function withState({ adj = {}, tpe, cash, date } = {}, fn) {
  const saved = { adj: {}, tpe: RULES.tpe, cash: RULES.cash, date: window.CAP_TODAY };
  for (const [t, sal] of Object.entries(adj)) { saved.adj[t] = window.ADJ[t]; window.ADJ[t] = { official_salary: sal, apron_salary: sal }; }
  if (tpe !== undefined) RULES.tpe = tpe;       // a new object each time: the engine caches per object
  if (cash !== undefined) RULES.cash = cash;
  if (date) window.CAP_TODAY = date;
  try { return fn(); } finally {
    for (const [t, a] of Object.entries(saved.adj)) window.ADJ[t] = a;
    RULES.tpe = saved.tpe; RULES.cash = saved.cash; window.CAP_TODAY = saved.date;
  }
}
const side = (abbr, outs, ins, extra = {}) => E.validateTrade([{ abbr, outgoing: outs.map((s, i) => ({ player: "Out" + i, salary: s })),
  incoming: ins.map((s, i) => (typeof s === "number" ? { player: "In" + i, salary: s } : s)), ...extra }], { side: true, synthetic: true, triggers: true });

// ---- 1. cash ----
console.log("cash");
check("2026-27 cash limit is 5.15% of the cap, to the thousand ($8,495,000)", S.cashLimit === 8495000 && Math.round(0.0515 * S.cap / 1000) * 1000 === S.cashLimit);
check("cash history loaded: CLE has sent $7,350,000, CHA received $4,500,000", RULES.cash.CLE.sent === 7350000 && RULES.cash.CHA.received === 4500000);
const cashSide = (abbr, k, amt) => E.validateTrade([{ abbr, outgoing: [], incomingTotal: 0, [k]: amt }], { side: true });
check("CLE can still send exactly $1,145,000", !has(cashSide("CLE", "cashOut", 1145000), "CASH_LIMIT"));
check("...but not $1,145,001", has(cashSide("CLE", "cashOut", 1145001), "CASH_LIMIT"));
check("CHA can receive exactly $3,995,000 more, not a dollar over", !has(cashSide("CHA", "cashIn", 3995000), "CASH_LIMIT") && has(cashSide("CHA", "cashIn", 3995001), "CASH_LIMIT"));
check("sending and receiving are separate: CLE (sent $7.35M) can receive the full $8,495,000", !has(cashSide("CLE", "cashIn", 8495000), "CASH_LIMIT"));
check("a team with no cash trades can send $8,495,000, not $8,495,001", !has(cashSide("BKN", "cashOut", 8495000), "CASH_LIMIT") && has(cashSide("BKN", "cashOut", 8495001), "CASH_LIMIT"));
// rebuilt payrolls put no team over the 2nd apron today, so set one there
check("a team over the 2nd apron after the trade can't send cash", withState({ adj: { DEN: S.apron2 + 1e6 } }, () => has(cashSide("DEN", "cashOut", 1), "CASH_APRON2")));
check("...and one under it can", withState({ adj: { DEN: S.apron2 - 5e6 } }, () => !has(cashSide("DEN", "cashOut", 1), "CASH_APRON2")));
{
  const gordon = T("DEN", "Aaron Gordon");
  const r = E.validateTrade([{ abbr: "DEN", outgoing: [gordon], incomingTotal: 0, cashOut: 1000000 }], { side: true });
  check("DEN can send cash in a trade that takes it under the 2nd apron", !has(r, "CASH_APRON2"), show(r));
  check("...and sending cash hard-caps it at the 2nd apron", r.findings.some((f) => f.code === "HARD_CAP_NEW" && f.line === S.apron2) && r.perTeam[0].hardCapAfter === "apron2", show(r));
}
{
  const z = T("ATL", "Zuby Ejiofor");
  const base = [{ abbr: "ATL", outgoing: [z], incoming: [] }, { abbr: "BKN", outgoing: [], incoming: [z] }];
  check("base trade (ATL sends Ejiofor to BKN) is legal", E.validateTrade(base).legal);
  const unb = E.validateTrade([{ ...base[0], cashOut: 1000000 }, base[1]]);
  check("cash sent but not received is an error", !unb.legal && has(unb, "CASH_UNBALANCED"), show(unb));
  const bal = E.validateTrade([{ ...base[0], cashOut: 1000000 }, { ...base[1], cashIn: 1000000 }]);
  check("cash sent and received in balance is legal", bal.legal, show(bal));
  check("ATL is already hard-capped at the 1st apron: cash adds no new hard cap warning, but is recorded", !has(bal, "HARD_CAP_NEW", "ATL") &&
    bal.perTeam[0].triggers.some((w) => w.line === "apron2") && bal.perTeam[0].hardCapAfter === "apron1");
  check("BKN receiving $1M is within its limit", !has(bal, "CASH_LIMIT"));
  const unk = withState({ cash: null }, () => E.validateTrade([{ ...base[0], cashOut: 1000000 }, { ...base[1], cashIn: 1000000 }]));
  check("without cash history: a warning, and the trade is checked on its own amount", unk.legal && has(unk, "CASH_UNKNOWN"), show(unk));
  check("without cash history the per-trade limit still applies", withState({ cash: null }, () => has(cashSide("BKN", "cashOut", 8495001), "CASH_LIMIT")));
  const bad = (v) => { const r = E.validateTrade([{ ...base[0], cashOut: v }, { ...base[1], cashIn: 1 }]); return !r.legal && has(r, "BAD_INPUT"); };
  check("cash as a string or negative is malformed input", bad("1000000") && bad(-1) && bad(NaN));
  check("a team that only sends cash is still part of the trade", E.validateTrade([...base, { abbr: "BOS", outgoing: [], incoming: [], cashOut: 500000 }, ]).findings.some((f) => f.code === "CASH_UNBALANCED"));
}

// ---- 2. roster size ----
console.log("roster");
{
  const z = T("ATL", "Zuby Ejiofor");
  const tr = [{ abbr: "ATL", outgoing: [z], incoming: [] }, { abbr: "BKN", outgoing: [], incoming: [z] }];
  check("BKN carries 15 standard contracts", R.BKN.length === 15);
  const r = E.validateTrade(tr);
  check("taking BKN to 16 is a warning (a waiver completes it), not an error", r.legal && r.findings.some((f) => f.code === "ROSTER_MAX" && f.abbr === "BKN" && f.sev === "warn"), show(r));
  check("perTeam records the roster count", r.perTeam.find((p) => p.abbr === "BKN").roster.after === 16 && r.perTeam.find((p) => p.abbr === "ATL").roster.after === 14);
  check("ATL down to 14: no warning", !has(r, "ROSTER_MIN", "ATL"));
  check("before opening night the limit is 21", withState({ date: "2026-09-15" }, () => !has(E.validateTrade(tr), "ROSTER_MAX")));
  const two = (abbr, date) => withState({ date }, () => side(abbr, [1e6, 1e6], [1e6]));
  check("BOS (14) sending 2 for 1 drops to 13: warning with the two-week grace", two("BOS").findings.some((f) => f.code === "ROSTER_MIN" && f.sev === "warn" && /two weeks/.test(f.msg)), show(two("BOS")));
  check("...not before the regular season", !has(two("BOS", "2026-10-19"), "ROSTER_MIN"));
  check("IND (13) in a 1-for-1 stays at 13: no new warning", !has(side("IND", [1e6], [1e6]), "ROSTER_MIN"));
  const eleven = withState({}, () => side("BOS", [1e6, 1e6, 1e6], []));
  check("dropping to 11 says players must be signed right away", eleven.findings.some((f) => f.code === "ROSTER_MIN" && /right away/.test(f.msg)), show(eleven));
  // no team carries 16 right now (Batum retired): give LAC a 16th contract for these checks only
  R.LAC.push({ player: "Test Sixteenth", salary: 1272870 });
  try {
    check("LAC is set up with 16 standard contracts", R.LAC.length === 16);
    const dj = T("LAC", "Derrick Jones"), mb = T("BKN", "Mikel Brown");
    const lac = E.validateTrade([{ abbr: "LAC", outgoing: [dj], incoming: [mb] }, { abbr: "BKN", outgoing: [mb], incoming: [dj] }]);
    check("a team already at 16 in a 1-for-1 is not told to waive anyone", !has(lac, "ROSTER_MAX"), show(lac));
    check("...but taking one more player is flagged", has(withState({}, () => side("LAC", [], [1e6])), "ROSTER_MAX", "LAC"));
  } finally { R.LAC.pop(); }
  check("roster findings cite Art. XXIX", r.findings.filter((f) => f.code.startsWith("ROSTER")).every((f) => /XXIX/.test(f.clause)));
}

// ---- 3. hard caps a trade triggers ----
console.log("hard caps triggered");
withState({ adj: { BKN: S.tax + 1e6 }, tpe: {} }, () => {
  const a = side("BKN", [10e6], [10e6]);
  check("exactly 100% back: no hard cap", a.legal && !has(a, "HARD_CAP_NEW") && a.perTeam[0].hardCapAfter === null, show(a));
  // the standard exception is 100% + $250K (6(j)(1)); only the expanded one (6(j)(3)) hard-caps at the 1st apron
  for (const extra of [1, 125000, 250000]) {
    const r = side("BKN", [10e6], [10e6 + extra]);
    check(`100% + $${extra.toLocaleString("en-US")} back is the standard exception: no hard cap`, r.legal && !has(r, "HARD_CAP_NEW") && r.perTeam[0].hardCapAfter === null, show(r));
  }
  const b = side("BKN", [10e6], [10e6 + 250001]);
  check("$1 over 100% + $250K back: the expanded exception, hard-capped at the 1st apron", b.legal && b.findings.some((f) => f.code === "HARD_CAP_NEW" && f.line === S.apron1 && f.sev === "warn" && /expanded/.test(f.msg)) && b.perTeam[0].hardCapAfter === "apron1", show(b));
  const c0 = side("BKN", [10e6, 10e6], [10.2e6]);
  check("two out, one back that a single salary covers under the standard exception: no hard cap", c0.legal && !has(c0, "HARD_CAP_NEW"), show(c0) + JSON.stringify(c0.perTeam[0].groups));
  const c = side("BKN", [10e6, 10e6], [19e6]);
  check("two out, one back that one salary covers only with the expanded exception: the milder plan combines them (2nd apron)", c.legal && c.perTeam[0].hardCapAfter === "apron2", show(c) + JSON.stringify(c.perTeam[0].groups));
  const d = side("BKN", [10e6, 10e6], [20e6]);
  check("two out, one back that needs both: aggregation, hard-capped at the 2nd apron", d.legal && d.perTeam[0].hardCapAfter === "apron2" && d.findings.some((f) => f.code === "HARD_CAP_NEW" && f.line === S.apron2), show(d));
  const e = side("BKN", [10e6, 10e6], [24e6]);
  check("aggregation and more than 100%: the 1st apron (the stricter) wins", e.legal && e.perTeam[0].hardCapAfter === "apron1" && e.perTeam[0].triggers.length === 2, JSON.stringify(e.perTeam[0].triggers));
  check("trigger findings cite Art. VII 2(e)", [b, d].every((r) => r.findings.filter((f) => f.code === "HARD_CAP_NEW").every((f) => /2\(e\)/.test(f.clause))));
});
{
  const swain = T("CHI", "Dailyn Swain");
  const r = E.validateTrade([{ abbr: "BKN", outgoing: [], incoming: [swain] }, { abbr: "CHI", outgoing: [swain], incoming: [] }]);
  check("absorbing into cap room triggers no hard cap", r.legal && !has(r, "HARD_CAP_NEW", "BKN") && r.perTeam[0].hardCapAfter === null, show(r));
  const hou = withState({ tpe: {} }, () => side("HOU", [30e6], [30e6 + 250000]));
  check("HOU (2nd-apron hard cap, taxpayer MLE) taking back 100% + $250K uses the standard exception: no new hard cap", hou.legal && hou.perTeam[0].hardCap === "apron2" && hou.perTeam[0].hardCapAfter === "apron2" && !has(hou, "HARD_CAP_NEW"), show(hou));
}

// ---- 4. existing traded player exceptions ----
console.log("traded player exceptions");
check("Hoops Rumors list loaded (64 exceptions, as of Dec 4)", E.hasTpeData() && Object.values(RULES.tpe).flat().length === 64 && RULES.tpeMeta.asOf === "2026-12-04");
check("BOS has the $27,678,571 Simons exception, a prior-year one", E.tpesFor("BOS").some((t) => t.amount === 27678571 && t.line === "apron1"));
check("it expires on Feb 5, 2027", withState({ date: "2027-02-04" }, () => E.tpesFor("BOS").some((t) => t.amount === 27678571)) &&
  withState({ date: "2027-02-05" }, () => !E.tpesFor("BOS").some((t) => t.amount === 27678571)));
check("DEN's Peyton Watson exception came from a sign-and-trade (2nd apron)", E.tpesFor("DEN").some((t) => /Watson/.test(t.from) && t.line === "apron2"));
const X = (o = {}) => ({ amount: 10e6, expires: "2027-06-01", from: "A (Hawks)", prior: false, ...o });
withState({ adj: { BKN: S.cap + 5e6 }, tpe: { BKN: [X(), X({ amount: 8e6, from: "B (Nets)" })] } }, () => {
  const a = side("BKN", [], [10.25e6]);
  check("a player fits in an exception plus $250K (below the 1st apron after)", a.legal && has(a, "TPE_USED") && a.perTeam[0].tpeUsed[0].used === 10.25e6, show(a));
  check("...a dollar more does not", !side("BKN", [], [10.25e6 + 1]).legal);
  const b = side("BKN", [], [10.2e6, 8.2e6]);
  check("two players, each into its own exception", b.legal && b.perTeam[0].tpeUsed.length === 2, show(b));
  check("two exceptions can't be combined for one player", !side("BKN", [], [17e6]).legal);
  const c = side("BKN", [5e6], [10.25e6, 9e6]);
  check("an exception and normal matching in the same trade", c.legal && c.perTeam[0].tpeUsed.length === 1, show(c));
  check("an exception can't be combined with outgoing salary", !side("BKN", [5e6], [21e6]).legal);
  check("an exception absorbs several players if they fit", side("BKN", [], [5e6, 5.2e6]).legal);
  check("expired exceptions can't be used", withState({ date: "2027-06-01" }, () => !side("BKN", [], [10e6]).legal));
  check("using a current-year exception sets no hard cap", !has(a, "HARD_CAP_NEW"), show(a));
});
withState({ adj: { BKN: S.apron1 + 5e6 }, tpe: { BKN: [X()] } }, () => {
  check("over the 1st apron after the trade: the exception takes exactly its amount", side("BKN", [], [10e6]).legal);
  check("...with no $250K", !side("BKN", [], [10e6 + 1]).legal);
});
withState({ adj: { BKN: S.tax + 1e6 }, tpe: { BKN: [X({ prior: true, expires: "2027-02-05" })] } }, () => {
  check("a prior-year exception can't be used by a team that ends above the 1st apron", !side("BKN", [], [10e6]).legal);
});
withState({ adj: { BKN: S.tax - 5e6 }, tpe: { BKN: [X({ prior: true, expires: "2027-02-05" })] } }, () => {
  const r = side("BKN", [], [10e6]);
  check("...and using one below it hard-caps the team at the 1st apron", r.legal && r.findings.some((f) => f.code === "HARD_CAP_NEW" && f.line === S.apron1 && /after the end of the regular season/.test(f.msg)), show(r));
});
{ // taxpayer MLE: no row A-F transactions (2(e)(2)(iii)(B)), so no prior-year exception (row F)
  const savedT = RULES.taxpayerMLE; RULES.taxpayerMLE = [...(savedT || []), "BKN"];
  try {
    withState({ adj: { BKN: S.tax - 5e6 }, tpe: { BKN: [X({ prior: true, expires: "2027-02-05" })] } }, () => {
      check("a taxpayer-MLE team can't use a prior-year exception", !side("BKN", [], [10e6]).legal && E.usableTpesFor("BKN").length === 0);
    });
    withState({ adj: { BKN: S.tax - 5e6 }, tpe: { BKN: [X()] } }, () => {
      check("...but can use one created this season", side("BKN", [], [10e6]).legal && E.usableTpesFor("BKN").length === 1);
    });
  } finally { RULES.taxpayerMLE = savedT; }
}
withState({ adj: { BKN: S.apron2 - 5e6 }, tpe: { BKN: [X({ sign_and_trade: true })] } }, () => {
  const r = side("BKN", [], [4e6]);
  check("a sign-and-trade exception: usable under the 2nd apron, and hard-caps the team there", r.legal && r.perTeam[0].hardCapAfter === "apron2", show(r));
  check("...not if the team would end above the 2nd apron", !side("BKN", [], [6e6]).legal);
});
withState({ adj: { BKN: S.tax + 1e6 }, tpe: { BKN: [X({ prior: true, expires: "2027-02-05" }), X({ amount: 9e6 })] } }, () => {
  const r = side("BKN", [], [9e6]);
  check("given a choice, the team uses the exception that sets no hard cap", r.legal && !has(r, "HARD_CAP_NEW") && r.perTeam[0].tpeUsed[0].amount === 9e6, show(r));
});
withState({ adj: { NYK: 190e6 }, tpe: { NYK: [X({ amount: 6e6 })] } }, () => {
  for (const outs of [[10e6], [10e6, 1e6]]) {
    const r = side("NYK", outs, [10e6, 5e6]);
    check(`$${outs.map((x) => x / 1e6).join(" + ")}M out for $10M + $5M: the $5M goes into the exception, so 100% matched and no hard cap`,
      r.legal && !has(r, "HARD_CAP_NEW") && r.perTeam[0].hardCapAfter === null && r.perTeam[0].tpeUsed.length === 1 && r.perTeam[0].tpeUsed[0].used === 5e6, show(r) + JSON.stringify(r.perTeam[0].groups));
  }
  const r = side("NYK", [10e6], [10e6, 7e6]);
  check("...$7M doesn't fit the $6.25M exception, so more than 100% is matched: hard cap at the 1st apron", r.legal && r.perTeam[0].hardCapAfter === "apron1", show(r));
});
{
  const flagg = T("DAL", "Cooper Flagg"), real = [{ abbr: "UTA", outgoing: [], incoming: [flagg] }, { abbr: "DAL", outgoing: [flagg], incoming: [] }];
  const r = E.validateTrade(real);
  check("real data: UTA absorbs Cooper Flagg ($14.5M) into its $15.05M Kessler exception", r.legal && r.findings.some((f) => f.code === "TPE_USED" && /Kessler/.test(f.msg)), show(r));
  check("without exception data the same trade is illegal", withState({ tpe: null }, () => !E.validateTrade(real).legal && !E.hasTpeData()));
  check("exception findings cite Art. VII 6(j)", r.findings.filter((f) => f.code === "TPE_USED").every((f) => /6\(j\)/.test(f.clause)));
}

// ---- 5. poison pill ----
console.log("poison pill");
{
  const miller = T("CHA", "Brandon Miller");
  check("Brandon Miller is flagged as a rookie scale extension", miller.rx === true && miller.yrs.length === 6);
  const avg = Math.round(miller.yrs.reduce((a, y) => a + y, 0) / miller.yrs.length);
  const r = E.validateTrade([{ abbr: "BKN", outgoing: [], incoming: [miller] }, { abbr: "CHA", outgoing: [miller], incoming: [] }]);
  const f = r.findings.find((x) => x.code === "POISON_PILL");
  check("acquiring him names the averaged salary", f && f.msg.includes(E.fmt(avg)) && /poison pill/.test(f.clause), show(r));
  // control: the same trade with the flag removed (synthetic, so the engine keeps the copy as given)
  const pair = (inc) => E.validateTrade([{ abbr: "BKN", outgoing: [], incoming: [inc] }, { abbr: "CHA", outgoing: [miller], incoming: [] }], { synthetic: true });
  const withPill = pair(miller), noPill = pair({ ...miller, rx: false });
  const rest = (x) => JSON.stringify(x.findings.filter((y) => y.code !== "POISON_PILL"));
  // enforced (Dec 10 review): matching and cap room use the average, so the pill can make a trade illegal
  check("the poison pill is a note naming the average, and it is enforced", f && f.sev === "info" && has(withPill, "POISON_PILL") && !has(noPill, "POISON_PILL"), show(withPill));
  const tsIn = withPill.perTeam.find((p) => p.abbr === "BKN");
  check("BKN's trade salary is the average while its Team Salary uses his real salary", tsIn.inTrade === avg && tsIn.inTot === miller.salary, JSON.stringify(tsIn));
  check("the team sending him is not affected", !r.findings.some((x) => x.code === "POISON_PILL" && x.abbr === "CHA"));
}
withState({ adj: { BKN: S.tax + 1e6 }, tpe: {} }, () => {
  const rx = { player: "R", salary: 10e6, rx: true, yrs: [10e6, 30e6, 30e6] };   // counts as $23.33M
  const a = side("BKN", [12e6], [rx]);
  check("$12M out covers $10M but not the $23.33M average: illegal (matching uses the average)", !a.legal && a.findings.some((f) => f.code === "TRADE_MATCH") && a.findings.some((f) => f.code === "POISON_PILL"), show(a));
  const b = side("BKN", [15e6], [rx]);
  check("$15M out covers the average ($24.1M allowed): note only", b.legal && b.findings.some((f) => f.code === "POISON_PILL" && f.sev === "info"), show(b));
});

// ---- 6. the trade machine's incoming limit counts exceptions ----
console.log("trade machine limit");
{
  const src = fs.readFileSync(path.join(root, "tm-variants.js"), "utf8");
  const maxIn = eval("(" + src.match(/function maxIn[\s\S]*?\n}\n/)[0] + ")");
  const fl = T("DAL", "Cooper Flagg"), al = T("DAL", "Santi Aldama"), ab = T("UTA", "Ace Bailey");
  const r = E.validateTrade([{ abbr: "DAL", outgoing: [fl, al], incoming: [ab] }, { abbr: "UTA", outgoing: [ab], incoming: [fl, al] }]);
  const lim = maxIn("UTA", ab.salary);
  check("UTA takes Flagg + Aldama for Bailey (Flagg into the Kessler exception), and the limit shown covers it", r.legal && lim >= fl.salary + al.salary, `limit ${lim} vs ${fl.salary + al.salary}`);
  check("...without exception data the limit is matching alone", withState({ tpe: null }, () => maxIn("UTA", ab.salary)) < fl.salary + al.salary);
}

// ---- 7. search time: partners' exceptions add candidates, so guard the worst case ----
console.log("search time");
{
  const t0 = Date.now(), u = E.enumerateUnder("OKC", "tax", { maxOut: 2, maxIn: 1 }), ms = Date.now() - t0;
  check(`OKC under the tax, 2 players out (default), in under 4s (took ${ms} ms)`, ms < 4000 && u.trades.length > 0);
  check("results come cheapest first and each is legal for OKC", u.trades.every((t, i) => (!i || u.trades[i - 1].cost <= t.cost) &&
    E.sideLegal("OKC", t.legs.flatMap((l) => l.outgoing), t.legs.flatMap((l) => l.incoming))));
}

// ---- 8. z3: the deal builder knows about exceptions ----
let z3 = null;
for (const bin of ["z3", "/opt/homebrew/bin/z3"]) { try { execFileSync(bin, ["--version"]); z3 = bin; break; } catch (e) {} }
if (!z3) { console.log("z3 not found: skipping the z3 checks"); if (process.env.CI) fail++; }
else {
  console.log("z3");
  const solve = () => {
    const model = SMT.buildDeal({ acq: "UTA", targets: [], extraTeams: ["DAL"], maxMoves: 1 });
    const pin = model.P.map((p) => `(assert (= d${p.i} ${p.player === "Cooper Flagg" ? 0 : p.own}))`).join("\n");
    return execFileSync(z3, ["-in", "-T:60"], { input: model.base + "\n" + pin + "\n(check-sat)\n", encoding: "utf8" }).trim().split(/\s+/)[0];
  };
  check("z3: UTA can take Flagg into its exception (sat)", solve() === "sat");
  check("z3: without exception data it can't (unsat)", withState({ tpe: null }, solve) === "unsat");
  check("z3: with the exception $1 too small it can't (unsat)", withState({ tpe: { UTA: [X({ amount: 14517480 - 250001, from: "K (Lakers)" })] } }, solve) === "unsat");
  check("z3: at exactly amount + $250K it can (sat)", withState({ tpe: { UTA: [X({ amount: 14517480 - 250000, from: "K (Lakers)" })] } }, solve) === "sat");
}

// TPE hard-cap trigger (Transaction Restrictions Table row F): first apron once used after the end
// of the regular season it arose in; an off-season exception stays free through the next regular season
{
  const deadlineTpe = { expires: "2027-02-05", from: "x" }, summerTpe = { expires: "2027-07-08", from: "y" }, sntTpe = { expires: "2027-08-20", from: "z", sign_and_trade: true };
  check("a Feb 2026 exception used in Dec 2026 triggers the first apron", E.tpeLine(deadlineTpe, "2026-12-10") === "apron1");
  check("a Feb 2026 exception used before that season ended would not", E.tpeLine(deadlineTpe, "2026-03-01") === null);
  check("a July 2026 exception is free through the 2026-27 regular season", E.tpeLine(summerTpe, "2027-02-01") === null);
  check("...and triggers the first apron after it ends", E.tpeLine(summerTpe, "2027-05-01") === "apron1");
  check("a sign-and-trade exception triggers the second apron", E.tpeLine(sntTpe, "2026-12-10") === "apron2");
  check("...and the stricter first apron once it's late", E.tpeLine(sntTpe, "2027-05-01") === "apron1");
  check("today's data: every exception's trigger matches its source label", Object.values(window.RULES.tpe).flat().every((t) => E.tpeLine(t, "2026-12-10") === (t.prior ? "apron1" : t.sign_and_trade ? "apron2" : null)));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
