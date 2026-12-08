// Regression tests for the cap engine. Run: node tests/engine.test.js
const fs = require("fs"), path = require("path");
global.window = {};
const root = path.join(__dirname, "..");
eval(fs.readFileSync(path.join(root, "data.js"), "utf8"));
eval(fs.readFileSync(path.join(root, "engine.js"), "utf8"));
const E = window.ENG, R = window.ROSTERS;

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
check("minOutgoingFor(White) = $21.248M", Math.abs(E.minOutgoingFor(dw.salary) - 21248000) < 1);
check("…and that amount is actually enough", E.sideLegal("BKN", [E.minOutgoingFor(dw.salary)], dw.salary) === true);

// 7. every 1-player legal package for a single target really is legal both ways
const ones = E.enumerateAcquire("BKN", [jj], 4).trades.filter((t) => t.outgoing.length === 1);
check("1-for-1 packages are legal for both teams",
  ones.every((t) => E.sideLegal("BKN", [t.outTot], jj.salary) && E.sideLegal("ATL", [jj.salary], t.outTot)));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
