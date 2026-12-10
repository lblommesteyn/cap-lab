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
// the games-left count is through the value file's build date, so the calendar runs from there, not from as_of
check("injury: rebuilt after his return -> no override (a Jan 15 build, back Jan 2)", py(`injury_games({"out_until": "2027-01-02"}, 40, ${cfg}, "2027-01-15")`) === null);
check("injury: rebuilt later -> fraction from the build date (Jan 15 build, back Mar 2)", py(`injury_games({"out_until": "2027-03-02"}, 40, ${cfg}, "2027-01-15")`) === Math.round(40 * 40 / 86));
check("injury: out for the season stays 0 on a later build", py(`injury_games({"out_until": "season"}, 40, ${cfg}, "2027-01-15")`) === 0);
check("after return: never below the prior, never below his own rate", py("[availability_after_return(3, 23), availability_after_return(23, 23)]").every((x, i) => x >= PR.avail_p && x >= py(["availability(3, 23)", "availability(23, 23)"][i])));
check("signed mid-season: team games since signing (Nov 25 of a Dec 8 season, 21 games)", py(`team_games_since(21, "2026-11-25", "2026-12-08")`) === Math.round(21 * 13 / 49));
check("signed before opening night: all team games", py(`team_games_since(21, "2026-08-01", "2026-12-08")`) === 21);

// ---- data.js: every valued player carries a and gl (v is recomputed below)
const valued = Object.entries(R).flatMap(([t, ps]) => ps.filter((p) => typeof p.v === "number").map((p) => ({ team: t, ...p })));
check("every valued player has availability in the clamp", valued.every((p) => p.a >= PR.avail_clamp[0] && p.a <= PR.avail_clamp[1]),
  valued.filter((p) => !(p.a >= PR.avail_clamp[0] && p.a <= PR.avail_clamp[1])).map((p) => p.player).join(", "));
const maxLeft = Math.max(...valued.map((p) => p.gl));
check("games left is an integer in 0..82", valued.every((p) => Number.isInteger(p.gl) && p.gl >= 0 && p.gl <= 82));
check("an injured player counts fewer games than his teammates", valued.filter((p) => p.inj).every((p) => p.gl < Math.max(...R[p.team].filter((q) => !q.inj && typeof q.gl === "number").map((q) => q.gl))),
  valued.filter((p) => p.inj).map((p) => `${p.player} ${p.gl}`).join(", "));
// availability and v recomputed in JS from the value file, independent of the python code
const val = JSON.parse(fs.readFileSync(path.join(root, "sources", window.DATA_META.value.file), "utf8"));
const tg = {}; for (const r of val.bpm) if (r.team && !r.team.endsWith("TM")) tg[r.team] = Math.max(tg[r.team] || 0, r.g);
const TG = Math.max(...Object.values(tg)), NOW = window.DATA_META.value.through, START = "2026-10-20";
const days = (a, b) => (Date.parse(b) - Date.parse(a)) / 864e5;
const nm = (s) => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\b(jr|sr|ii|iii|iv|v)\b/g, " ").replace(/\s+/g, " ").trim();
// signed after opening night (not an extension): latest date by name
const signed = {};
for (const o of JSON.parse(fs.readFileSync(path.join(root, "sources", "signings_2026_27.json"), "utf8"))) {
  const m = / signed (.+?)(?: to a .*)?$/.exec(o.text.replace(/\.+$/, ""));
  if (o.date < START || /extension/.test(o.text) || !m) continue;
  const k = nm(m[1]); if (!signed[k] || o.date > signed[k]) signed[k] = o.date;
}
// a traded player's combined row (2TM, 3TM) wins, as in build_data.py
const row = (name, team) => val.bpm.find((r) => r.name === name && /^\dTM$/.test(r.team)) || val.bpm.find((r) => r.name === name && r.team === team);
const clampA = (x) => Math.min(PR.avail_clamp[1], Math.max(PR.avail_clamp[0], x));
let checked = 0, off = [], offV = [], nSigned = 0;
for (const p of valued) {
  const r = row(p.player, p.team); if (!r || !r.g) continue;
  let den = tg[r.team] || TG;
  const sd = signed[nm(p.player)];
  if (sd && r.team === p.team) { const d2 = Math.max(r.g, Math.round(den * Math.max(0, days(sd, NOW)) / days(START, NOW))); if (d2 < den) { den = d2; nSigned++; } }
  let a = clampA((r.g + PR.avail_p * PR.avail_k_games) / (den + PR.avail_k_games));
  if (p.inj) a = Math.max(PR.avail_p, a);
  checked++; if (!near(a, p.a, 0.0051)) off.push(`${p.player} ${p.a} vs ${a.toFixed(3)}`);
  const apm = p.id && val.apm[String(p.id)] ? val.apm[String(p.id)].apm : 0;
  const bs = (r.bpm * r.mp + PR.repl * PR.impact_k_min) / (r.mp + PR.impact_k_min);
  const v = ((bs + apm) / 2 + 2) * (r.mp / r.g / 48) * 2.7 / 82 * a * p.gl;
  if (!near(v, p.v, 0.0051)) offV.push(`${p.player} ${p.v} vs ${v.toFixed(3)}`);
}
check(`availability in data.js matches the formula (${checked} players)`, checked > 300 && !off.length, off.slice(0, 5).join("; "));
check(`v = wins per game x a x gl for every player (${checked})`, checked > 300 && !offV.length, offV.slice(0, 5).join("; "));
check("mid-season signings use games since signing (Porter, Plumlee, Vincent, Thomas)", nSigned >= 4
  && ["Kevin Porter Jr.", "Mason Plumlee", "Gabe Vincent", "Cam Thomas"].every((n) => { const p = valued.find((q) => q.player === n); const r = p && row(p.player, p.team);
    return p && r && p.a > clampA((r.g + PR.avail_p * PR.avail_k_games) / (tg[r.team] + PR.avail_k_games)) + 0.1; }), String(nSigned));
// a long injury is not counted twice: after his return he plays at least the prior rate
const injured = valued.filter((p) => p.inj && p.gl > 0);
check(`overridden players: a >= prior, so a x gl >= prior x gl (${injured.length})`, injured.length >= 10 && injured.every((p) => p.a >= PR.avail_p && p.a * p.gl >= PR.avail_p * p.gl - 1e-9),
  injured.filter((p) => p.a < PR.avail_p).map((p) => `${p.player} ${p.a}`).join(", "));
// injury file: Asa Newell (toe, out until at least Mar 17) is valued on fewer games
const inj = JSON.parse(fs.readFileSync(path.join(root, "sources", "injuries_2026-27.json"), "utf8"));
check("injury file has the documented shape", ["as_of", "season_end", "min_days", "injuries"].every((k) => k in inj)
  && inj.injuries.every((e) => e.team && e.player && (e.out_until === "season" || /^\d{4}-\d\d-\d\d$/.test(e.out_until))));
const newell = R.ATL.find((p) => p.player === "Asa Newell");
const mates = R.ATL.filter((p) => !p.inj && typeof p.gl === "number");
check("override applied: Newell out until Mar 17", !!newell && typeof newell.v === "number" && newell.inj === "out until 2027-03-17" && newell.gl < mates[0].gl, JSON.stringify(newell));
const ggj = (R.MEM || []).find((p) => p.player === "GG Jackson II");
check("override applied: GG Jackson II (roster spelling) out until Jan 18", !!ggj && ggj.inj === "out until 2027-01-18", JSON.stringify(ggj));
// no injury entry misses its player by spelling: an unmatched name's surname is not on that roster
const last = (s) => nm(s).split(" ").pop();
const miss = inj.injuries.filter((e) => !(R[e.team] || []).some((p) => nm(p.player) === nm(e.player)) && (R[e.team] || []).some((p) => last(p.player) === last(e.player)));
check("injury names use the roster spelling", !miss.length, miss.map((e) => `${e.team} ${e.player}`).join("; "));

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
check("rangeTag renders a labeled range and nothing when flat", /injuries: .+ to .+W/.test(E.rangeTag(r1)) && E.rangeTag({ lo: 1, hi: 1 }) === "" && !/\u2014/.test(E.rangeTag(r1)));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
