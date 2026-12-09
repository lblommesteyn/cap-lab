// Wins model tests: availability, small-sample prior, injury override, Monte Carlo range.
// Run: node tests/wins.test.js   (needs python3 for the build-side functions)
const fs = require("fs"), path = require("path"), { spawnSync } = require("child_process");
global.window = {};
const root = path.join(__dirname, "..");
eval(fs.readFileSync(path.join(root, "data.js"), "utf8"));
eval(fs.readFileSync(path.join(root, "engine.js"), "utf8"));
const E = window.ENG, R = window.ROSTERS, PR = window.DATA_META.value.prior;

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (detail ? "  -- " + detail : "")); }
}
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

// ---- build side (tools/value_model.py), called the way build_data.py calls it
const py = (expr) => {
  const r = spawnSync("python3", ["-c", `import sys, json; sys.path.insert(0, "tools"); from value_model import *; print(json.dumps(${expr}))`], { cwd: root, encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
  if (r.status) throw new Error(r.stderr);
  return JSON.parse(r.stdout);
};
check("availability: 12 of 24 games -> (12 + 0.85*25) / 49", near(py("availability(12, 24)"), (12 + 0.85 * 25) / 49));
check("availability: no games yet -> the 0.85 prior", near(py("availability(0, 0)"), 0.85));
check("availability: clamped low (0 of 82)", py("availability(0, 82)") === PR.avail_clamp[0]);
check("availability: clamped high (60 of 60)", py("availability(60, 60)") === PR.avail_clamp[1]);
check("availability: more games played never lowers it", (() => { const xs = py("[availability(g, 30) for g in range(31)]"); return xs.every((x, i) => !i || x >= xs[i - 1]); })());
check("impact prior: no minutes -> replacement (-2)", near(py("shrink_bpm(8.0, 0)"), -2));
check("impact prior: K minutes -> halfway", near(py("shrink_bpm(4.0, IMPACT_K)"), 1));
check("impact prior: 3000 minutes -> close to his BPM", Math.abs(py("shrink_bpm(4.0, 3000)") - 4) < 0.25);
const cfg = `{"as_of": "2026-12-09", "season_end": "2027-04-11", "min_days": 14}`;
check("injury: out for the season -> 0 games", py(`injury_games({"out_until": "season"}, 59, ${cfg})`) === 0);
check("injury: back within two weeks -> no override", py(`injury_games({"out_until": "2026-12-15"}, 59, ${cfg})`) === null);
check("injury: back Mar 2 -> games after Mar 2 only (59 x 40/123)", py(`injury_games({"out_until": "2027-03-02"}, 59, ${cfg})`) === Math.round(59 * 40 / 123));
check("injury: back after the season -> 0 games", py(`injury_games({"out_until": "2027-05-01"}, 59, ${cfg})`) === 0);

// ---- data.js: every valued player carries a and gl, and v = per game x a x gl
const valued = Object.entries(R).flatMap(([t, ps]) => ps.filter((p) => typeof p.v === "number").map((p) => ({ team: t, ...p })));
check("every valued player has availability in the clamp", valued.every((p) => p.a >= PR.avail_clamp[0] && p.a <= PR.avail_clamp[1]),
  valued.filter((p) => !(p.a >= PR.avail_clamp[0] && p.a <= PR.avail_clamp[1])).map((p) => p.player).join(", "));
const maxLeft = Math.max(...valued.map((p) => p.gl));
check("games left is an integer in 0..82", valued.every((p) => Number.isInteger(p.gl) && p.gl >= 0 && p.gl <= 82));
check("an injured player counts fewer games than his teammates", valued.filter((p) => p.inj).every((p) => p.gl < Math.max(...R[p.team].filter((q) => !q.inj && typeof q.gl === "number").map((q) => q.gl))),
  valued.filter((p) => p.inj).map((p) => `${p.player} ${p.gl}`).join(", "));
// availability recomputed in JS from the value file, independent of the python code
const val = JSON.parse(fs.readFileSync(path.join(root, "sources", window.DATA_META.value.file), "utf8"));
const tg = {}; for (const r of val.bpm) if (r.team && !r.team.endsWith("TM")) tg[r.team] = Math.max(tg[r.team] || 0, r.g);
const TG = Math.max(...Object.values(tg));
// a traded player's combined row (2TM, 3TM) wins, as in build_data.py
const row = (name, team) => val.bpm.find((r) => r.name === name && /^\dTM$/.test(r.team)) || val.bpm.find((r) => r.name === name && r.team === team);
let checked = 0, off = [];
for (const p of valued) {
  const r = row(p.player, p.team); if (!r || !r.g) continue;
  const a = Math.min(PR.avail_clamp[1], Math.max(PR.avail_clamp[0], (r.g + PR.avail_p * PR.avail_k_games) / ((tg[r.team] || TG) + PR.avail_k_games)));
  checked++; if (!near(a, p.a, 0.0051)) off.push(`${p.player} ${p.a} vs ${a.toFixed(3)}`);
}
check(`availability in data.js matches the formula (${checked} players)`, checked > 300 && !off.length, off.slice(0, 5).join("; "));
// injury file: Asa Newell (toe, out until at least Mar 17) is valued on fewer games
const inj = JSON.parse(fs.readFileSync(path.join(root, "sources", "injuries_2026-27.json"), "utf8"));
check("injury file has the documented shape", ["as_of", "season_end", "min_days", "injuries"].every((k) => k in inj)
  && inj.injuries.every((e) => e.team && e.player && (e.out_until === "season" || /^\d{4}-\d\d-\d\d$/.test(e.out_until))));
const newell = R.ATL.find((p) => p.player === "Asa Newell");
if (newell && typeof newell.v === "number") {
  const mates = R.ATL.filter((p) => !p.inj && typeof p.gl === "number");
  check("override applied: Newell out until Mar 17", newell.inj === "out until 2027-03-17" && newell.gl < mates[0].gl, JSON.stringify(newell));
}

// ---- Monte Carlo range
const P = (t, n) => ({ team: t, ...R[t].find((p) => p.player.startsWith(n)) });
const jj = P("ATL", "Jalen Johnson"), dw = P("BOS", "Derrick White");
const r1 = E.winsRange([jj], [dw]);
check("range: expected value is the engine's point value", near(r1.mean, E.valOf(jj) - E.valOf(dw)));
check("range contains the mean", r1.lo <= r1.mean && r1.mean <= r1.hi, JSON.stringify(r1));
check("range has spread", r1.hi - r1.lo > 0.05, JSON.stringify(r1));
check("simulated mean is close to the expected value", Math.abs(r1.simMean - r1.mean) < 0.05, JSON.stringify(r1));
const r2 = E.winsRange([jj], [dw]);
check("range is deterministic (seeded)", r1.lo === r2.lo && r1.hi === r2.hi);
const flip = E.winsRange([dw], [jj]);
check("sending the other way mirrors the range", near(flip.mean, -r1.mean) && near(flip.lo, -r1.hi, 0.1) && near(flip.hi, -r1.lo, 0.1), JSON.stringify([r1, flip]));
check("empty side: zero, no spread", (() => { const z = E.winsRange([], []); return z.mean === 0 && z.lo === 0 && z.hi === 0; })());
const fake = { player: "x", v: 2, a: 1, gl: 40 };
check("availability 1 -> no spread", (() => { const z = E.winsRange([fake], []); return near(z.lo, 2) && near(z.hi, 2); })());
const half = { player: "y", v: 2, a: 0.5, gl: 40 };
const hz = E.winsRange([half], [], { n: 4000 });
// binomial(40, 0.5): sd 3.16 games, 10th to 90th pct about +-1.28 sd -> about +-0.2 wins at 0.1 wins per game
check("binomial spread is about right (a=0.5, 40 games)", hz.lo < 2 && hz.hi > 2 && Math.abs((hz.hi - hz.lo) / 2 - 1.28 * Math.sqrt(10) * 0.1) < 0.08, JSON.stringify(hz));
check("below-replacement player adds nothing", (() => { const z = E.winsRange([{ player: "z", v: -1, a: 0.5, gl: 40 }], []); return z.mean === 0 && z.hi === 0; })());
check("a deal from the search: every team's range holds its delta", (() => {
  const t = E.enumerateAcquire("BKN", [jj], 4).trades.slice(0, 20);
  return t.length > 0 && t.every((x) => { const r = E.winsRange([jj], x.outgoing); return near(r.mean, x.delta.BKN) && r.lo <= r.mean + 1e-9 && r.mean <= r.hi + 1e-9; });
})());
check("rangeTag renders a range and nothing when flat", /to/.test(E.rangeTag(r1)) && E.rangeTag({ lo: 1, hi: 1 }) === "" && !/\u2014/.test(E.rangeTag(r1)));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
