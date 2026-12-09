// Draft pick tests: data, ownership, seven-year rule, Stepien rule, protections, value. Run: node tests/picks.test.js
const fs = require("fs"), path = require("path");
global.window = {};
const root = path.join(__dirname, "..");
for (const f of ["data.js", "engine.js", "picks.js"]) eval(fs.readFileSync(path.join(root, f), "utf8"));
const E = window.ENG, PE = window.PICKS_ENG, PK = window.PICKS;
window.CAP_TODAY = "2026-12-08";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (detail ? "  -- " + detail : "")); }
}
const codes = (r) => r.findings.filter((f) => f.sev === "error").map((f) => f.code);
const pick = (y, r, orig, prot) => (prot ? { y, r, orig, prot } : { y, r, orig });
// a pick-only trade: `from` sends picks to `to`
const deal = (from, to, picks, back = []) => E.validateTrade([
  { abbr: from, outgoing: [], incoming: [], picksOut: picks, picksIn: back },
  { abbr: to, outgoing: [], incoming: [], picksOut: back, picksIn: picks },
]);

// ---- data
check("picks data loaded with source and fetch date", PK && PK.source && /^\d{4}-\d{2}-\d{2}$/.test(PK.fetched));
check("420 pick slots (7 drafts x 2 rounds x 30 teams)", PK.picks.length === 420, PK.picks.length);
{
  const teams = Object.keys(window.ROSTERS).sort();
  let ok = true;
  for (let y = 2027; y <= 2033; y++) for (const r of [1, 2]) {
    const got = PK.picks.filter((s) => s.y === y && s.r === r).map((s) => s.orig).sort();
    if (JSON.stringify(got) !== JSON.stringify(teams)) ok = false;
  }
  check("every team has one slot per draft and round", ok);
  check("every holder is a real team", PK.picks.every((s) => teams.includes(s.holder)));
  check("every parsed protection is a valid range", PK.picks.filter((s) => s.prot).every((s) => s.prot.lo >= 1 && s.prot.hi <= 60 && s.prot.lo <= s.prot.hi && (s.r === 1 ? s.prot.hi <= 30 : s.prot.lo > 30)));
  check("coverage listed for all 30 teams", teams.every((t) => PK.coverage[t] && PK.coverage[t].modelled + PK.coverage[t].text > 0));
}
// teams that hold every one of their own firsts free and clear (found from the data, so a refresh doesn't break tests);
// A also holds its own 2028-2030 seconds
const holdsAll = (t, r, ys) => PK.picks.filter((s) => s.orig === t && s.r === r && (!ys || ys.includes(s.y))).every((s) => s.kind === "own" && s.holder === t);
const clean = Object.keys(window.ROSTERS).sort().filter((t) => holdsAll(t, 1) && PE.sureFirsts(t).size === 7);
const A = clean.find((t) => holdsAll(t, 2, [2028, 2029, 2030])), B = clean.find((t) => t !== A);
check("two teams hold all their own firsts (one also its 2028-30 seconds)", A && B, clean.join(","));

// ---- ownership
{
  const r = deal(A, B, [pick(2028, 1, A)]);
  check(`${A} can trade its own 2028 1st`, r.legal, codes(r).join(","));
  const traded = PK.picks.find((s) => s.kind === "owned" && s.r === 1 && s.holder !== s.orig);
  const bad = deal(traded.orig, traded.holder === A ? B : A, [pick(traded.y, 1, traded.orig)]);
  check("a team can't trade its own pick after trading it away", codes(bad).includes("PICK_NOT_OWNED"));
  const by = deal(traded.holder, traded.holder === A ? B : A, [pick(traded.y, 1, traded.orig)]);
  check("the holder can trade an acquired pick", !codes(by).includes("PICK_NOT_OWNED"), codes(by).join(","));
  const cond = PK.picks.find((s) => s.kind === "cond" && s.holder);
  check("conditional picks are refused", codes(deal(cond.holder, cond.holder === A ? B : A, [pick(cond.y, cond.r, cond.orig)])).includes("PICK_CONDITIONAL"));
  check("the same pick twice is refused", codes(deal(A, B, [pick(2028, 2, A), pick(2028, 2, A)])).includes("PICK_DUPLICATE"));
  const notSent = E.validateTrade([{ abbr: A, outgoing: [], incoming: [], picksIn: [pick(2029, 2, B)] }, { abbr: B, outgoing: [], incoming: [], picksOut: [pick(2028, 2, B)] }]);
  check("a pick that comes in must be sent, and a sent pick must land", codes(notSent).includes("PICK_NOT_SENT") && codes(notSent).includes("PICK_NO_DEST"));
  check("bad pick input is BAD_INPUT", codes(E.validateTrade([{ abbr: A, outgoing: [], incoming: [], picksOut: [{ y: "2028", r: 1, orig: A }] }, { abbr: B, outgoing: [], incoming: [] }])).includes("BAD_INPUT"));
  check("protection outside 1-29 is BAD_INPUT", codes(deal(A, B, [pick(2028, 1, A, { top: 30 })])).includes("BAD_INPUT"));
  check("a pick-only trade is not 'nobody traded'", !codes(deal(A, B, [pick(2030, 2, A)])).includes("EMPTY"));
  // a pick carries no salary: a team over the cap can't take a player back for picks alone
  const over = Object.keys(window.ROSTERS).find((t) => E.teamSalary(t) > E.S.cap + 20e6 && t !== A);
  const p = window.ROSTERS[A].find((x) => x.salary > 15e6 && !E.restrictionFor(A, x.player));
  if (over && p) {
    const r = E.validateTrade([{ abbr: A, outgoing: [p], incoming: [], picksIn: [] }, { abbr: over, outgoing: [], incoming: [p], picksOut: [] }]);
    check("picks don't count as outgoing salary", codes(r).includes("TRADE_MATCH"), codes(r).join(","));
  }
  const saved = window.PICKS_ENG; delete window.PICKS_ENG;
  check("without picks.js a trade with picks is refused, not waved through", codes(deal(A, B, [pick(2028, 1, A)])).includes("PICKS_UNAVAILABLE"));
  window.PICKS_ENG = saved;
}

// ---- seven-year rule
check("a 2034 pick can't be traded yet", codes(deal(A, B, [pick(2034, 1, A)])).includes("PICK_YEAR"));
check("a 2026 pick is gone", codes(deal(A, B, [pick(2026, 2, A)])).includes("PICK_YEAR"));
check("the 2033 pick (seventh draft) can be traded", !codes(deal(A, B, [pick(2033, 1, A)])).includes("PICK_YEAR"));
check("a protection that could roll past 2033 is refused", codes(deal(A, B, [pick(2032, 1, A, { top: 10, roll: 2, conv: "none" })])).includes("PICK_YEAR"));

// ---- Stepien
check("Stepien: two consecutive firsts is illegal", codes(deal(A, B, [pick(2028, 1, A), pick(2029, 1, A)])).includes("STEPIEN"));
check("Stepien: firsts in alternate years is fine", !codes(deal(A, B, [pick(2028, 1, A), pick(2030, 1, A), pick(2032, 1, A)])).includes("STEPIEN"));
check("Stepien: the last tradable draft (2033) alone is fine", !codes(deal(A, B, [pick(2033, 1, A)])).includes("STEPIEN"));
check("Stepien: a protected first counts as gone", codes(deal(A, B, [pick(2028, 1, A, { top: 10, conv: "none" }), pick(2029, 1, A)])).includes("STEPIEN"));
check("Stepien: a rolling protection blocks the year it rolls to",
  codes(deal(A, B, [pick(2028, 1, A, { top: 5, roll: 1, conv: "none" }), pick(2030, 1, A)])).includes("STEPIEN"));
check("Stepien: the same picks without the roll are fine",
  !codes(deal(A, B, [pick(2028, 1, A, { top: 5, conv: "none" }), pick(2030, 1, A)])).includes("STEPIEN"));
check("Stepien: an unprotected first coming back fills the gap",
  !codes(deal(A, B, [pick(2028, 1, A), pick(2029, 1, A)], [pick(2029, 1, B)])).includes("STEPIEN"));
check("Stepien: a protected first coming back doesn't",
  codes(deal(A, B, [pick(2028, 1, A), pick(2029, 1, A)], [pick(2029, 1, B, { top: 3, conv: "none" })])).includes("STEPIEN"));
check("Stepien: seconds don't matter", !codes(deal(A, B, [pick(2028, 2, A), pick(2029, 2, A), pick(2030, 2, A)])).includes("STEPIEN"));
check("Stepien gaps: none for a clean team", PE.gaps(PE.sureFirsts(A)).length === 0);

// ---- protections as a structure
check("a roll must land on a first the team holds", codes(deal(A, B, [pick(2028, 1, A, { top: 8, roll: 1, conv: "none" }), pick(2029, 1, A)])).includes("PICK_PROT"));
check("conversion to a 2nd needs that 2nd", codes(deal(A, B, [pick(2028, 1, A, { top: 8, conv: "2nd" }), pick(2028, 2, A)])).includes("PICK_PROT"));
check("conversion to a 2nd is fine when the team holds it", !codes(deal(A, B, [pick(2028, 1, A, { top: 8, conv: "2nd" })])).includes("PICK_PROT"));
check("protText reads lottery and rolls", PE.protText(PE.protOf(pick(2028, 1, A, { top: 14, roll: 1, conv: "2nd" }))) === "lottery protected, rolls to 2029, then a 2nd");

// ---- value
{
  let mono = true, convMono = true, costMono = true;
  const teams = Object.keys(window.ROSTERS).sort();
  for (const t of teams) for (const y of [2027, 2029, 2033]) for (const conv of ["2nd", "none"]) {
    let prev = null;
    for (let n = 1; n <= 29; n++) {
      const v = PE.valueOf(y, 1, t, { lo: 1, hi: n, roll: [], conv });
      if (prev && v.value > prev.value + 1e-9) mono = false;
      if (prev && v.convey > prev.convey + 1e-9) convMono = false;
      if (prev && v.unprot - v.value < prev.unprot - prev.value - 1e-9) costMono = false;
      prev = v;
    }
  }
  check("more protection never raises the receiver's value (all teams, top 1..29)", mono);
  check("more protection never raises the chance the pick conveys", convMono);
  check("more protection never lowers the protection cost", costMono);
  const t = teams[0];
  const none = PE.valueOf(2028, 1, t, { lo: 1, hi: 10, roll: [], conv: "none" }).value;
  const second = PE.valueOf(2028, 1, t, { lo: 1, hi: 10, roll: [], conv: "2nd" }).value;
  const rolled = PE.valueOf(2028, 1, t, { lo: 1, hi: 10, roll: [{ y: 2029, lo: 1, hi: 10 }], conv: "none" }).value;
  const free = PE.valueOf(2028, 1, t, { lo: 1, hi: 10, roll: [], conv: "free" }).value;
  const unprot = PE.valueOf(2028, 1, t, null).value;
  check("a 2nd-round fallback is worth more than nothing", second > none);
  check("a roll is worth more than nothing", rolled > none);
  check("every protected version is worth less than unprotected", [none, second, rolled].every((v) => v < unprot) && free <= unprot + 3);
  let m2 = true;
  for (const tt of teams) { let prev = Infinity; for (let hi = 31; hi <= 60; hi++) { const v = PE.valueOf(2030, 2, tt, { lo: 31, hi, roll: [], conv: "none" }).value; if (v > prev + 1e-9) m2 = false; prev = v; } }
  check("second-round protections are monotonic too", m2);
  const z = teams.map((x) => [x, window.ROSTERS[x].reduce((a, p) => a + E.valOf(p), 0)]).sort((a, b) => a[1] - b[1]);
  const weak = z[0][0], strong = z[z.length - 1][0];
  check(`the weakest roster's 2027 first (${weak}) is worth more than the strongest's (${strong})`, PE.valueOf(2027, 1, weak, null).value > PE.valueOf(2027, 1, strong, null).value);
  check("later drafts regress toward the middle", Math.abs(PE.valueOf(2033, 1, weak, null).value - PE.valueOf(2033, 1, strong, null).value) < PE.valueOf(2027, 1, weak, null).value - PE.valueOf(2027, 1, strong, null).value);
  const odds = PE.slotOdds(2027, weak);
  check("slot odds sum to 1", Math.abs(odds.reduce((a, b) => a + b, 0) - 1) < 1e-9);
  check("slot value curve decreases", [...Array(59).keys()].every((i) => PE.slotWins(i + 1) > PE.slotWins(i + 2)));
  check("a first is always worth more than a second", PE.slotWins(30) > PE.slotWins(31));
  check("pickValue applies a published protection", (() => { const s = PK.picks.filter((x) => x.kind === "prot" && x.r === 1).sort((a, b) => b.prot.hi - a.prot.hi)[0]; const v = PE.pickValue(s); return v.value < v.unprot; })());
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
