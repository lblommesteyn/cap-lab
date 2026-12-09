// Differential test: the website's partition search (findMatching) against a brute-force
// oracle that transcribes the Lean specification (CapLab/Rules.lean: groupOK, planOK,
// Matchable). Thousands of random small cases, with salaries drawn to land on exact-dollar
// boundaries, minimum contracts, recently acquired players and every combination of limits.
// Run: node tests/differential.test.js [cases=20000] [seed=1]
const fs = require("fs"), path = require("path");
global.window = {};
const root = path.join(__dirname, "..");
eval(fs.readFileSync(path.join(root, "data.js"), "utf8"));
eval(fs.readFileSync(path.join(root, "engine.js"), "utf8"));
const E = window.ENG;
const N = +(process.argv[2] || 20000);
let seed = +(process.argv[3] || 1) >>> 0;
const rnd = () => { seed = (seed + 0x6D2B79F5) >>> 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const ri = (n) => Math.floor(rnd() * n);

// ---- the Lean spec, transcribed ----
const sum = (a) => a.reduce((x, y) => x + y, 0);
const members = (xs, lab, g) => xs.filter((_, i) => lab[i] === g);
function groupOK(r, O, I) {
  if (!I.length) return true;
  if (!O.length) return false;
  if (sum(I) > r.allow(sum(O.map((o) => o.salary)))) return false;
  if (O.length <= 1) return true;
  if (r.aggBan) return false;
  if (r.noagg && O.some((o) => o.noagg)) return false;
  if (r.minRule && O.length >= 3 && I.length < O.length && O.filter((o) => o.ms).length >= 2) return false;
  return true;
}
function labelings(n, k) {
  if (n === 0) return [[]];
  const rest = labelings(n - 1, k), out = [];
  for (let x = 0; x < k; x++) for (const l of rest) out.push([x, ...l]);
  return out;
}
function oracle(r, outs, ins) {
  const G = Math.min(outs.length, ins.length);
  for (const og of labelings(outs.length, G + 1)) for (const ig of labelings(ins.length, G + 1)) {
    let ok = true;
    for (let g = 0; g < G && ok; g++) ok = groupOK(r, members(outs, og, g), members(ins, ig, g).map((x) => x.salary));
    if (ok && members(ins, ig, G).every((x) => x.min)) return true;
  }
  return false;
}

// ---- random cases ----
const allowFns = [
  ["tiered", (o) => E.matchingCap(o)],
  ["100%", (o) => o],
  ["100%+250K", (o) => o + 250000],
];
let pass = 0, fail = 0, yes = 0;
for (let c = 0; c < N; c++) {
  const n = ri(5), m = ri(5);
  const outs = Array.from({ length: n }, () => ({ salary: [1357763, 2000000, 5e6, 10e6, 18e6, 30e6][ri(6)] + ri(3) * 1000000, noagg: rnd() < 0.2, ms: rnd() < 0.25 }));
  const [aname, allow] = allowFns[ri(3)];
  const r = { allow, aggBan: rnd() < 0.3, noagg: rnd() < 0.5, minRule: rnd() < 0.5 };
  // incoming salaries: often exactly at, or a dollar over, some group's allowance
  const ins = Array.from({ length: m }, () => {
    let s;
    if (n && rnd() < 0.5) { const k = 1 + ri(n), sub = outs.slice(0, k); s = allow(sum(sub.map((o) => o.salary))) - (rnd() < 0.5 ? 0 : -1) - ri(2) * ri(3000000); }
    else s = [1357763, 3e6, 9e6, 15e6, 25e6][ri(5)];
    return { salary: Math.max(1, s), min: rnd() < 0.2 };
  });
  const got = !!E.findMatching(outs, ins, r);
  const want = oracle(r, outs, ins);
  if (want) yes++;
  if (got === want) pass++;
  else if (fail++ < 5) console.log("MISMATCH", JSON.stringify({ aname, r: { ...r, allow: undefined }, outs, ins, engine: got, spec: want }));
}
console.log(`${pass}/${N} agree (${yes} matchable), ${fail} mismatches`);
process.exit(fail ? 1 : 0);
