// z3 vs engine: random trades, pinned into the z3 encoding (smt.js); z3's sat/unsat must equal
// the engine's verdict. Needs the z3 command-line tool. Run: node tests/z3-agree.test.js [cases] [seed]
const fs = require("fs"), { execFileSync } = require("child_process"), path = require("path");
// z3 is required: a deploy that skipped this test would not show the SMT encoding works
try { console.log(execFileSync("z3", ["--version"], { encoding: "utf8" }).trim()); } catch (e) { console.log("z3 is required for this test (brew install z3 / apt-get install z3)"); process.exit(1); }
const site = path.join(__dirname, ".."), N = +process.argv[2] || 150;
global.window = { CAP_TODAY: "2026-12-08" };
for (const f of ["data.js", "engine.js", "smt.js"]) eval(fs.readFileSync(path.join(site, f), "utf8"));
const E = window.ENG, SMT = window.SMT, R = window.ROSTERS, TEAMS = Object.keys(R);
let seed = +(process.argv[3] || 7); const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const pick = (a) => a[Math.floor(rnd() * a.length)];
const DATES = ["2026-12-08", "2026-12-20", "2027-01-20", "2027-03-01", "2027-06-26", "2027-07-02"];
let agree = 0, dis = [], legal = 0, inconclusive = [];
for (let n = 0; n < N; n++) {
  window.CAP_TODAY = pick(DATES);
  const k = rnd() < 0.3 ? 3 : 2, ts = [];
  while (ts.length < k) { const t = pick(TEAMS); if (!ts.includes(t)) ts.push(t); }
  const moves = [];
  for (const t of ts) {
    const pool = R[t].filter((p) => !(E.restrictionFor(t, p.player)?.kind === "ban"));
    const m = 1 + Math.floor(rnd() * 3);
    for (let i = 0; i < m && pool.length; i++) { const p = pool.splice(Math.floor(rnd() * pool.length), 1)[0]; moves.push({ p, from: t, to: pick(ts.filter((x) => x !== t)) }); }
  }
  const sides = ts.map((t) => ({ abbr: t, outgoing: moves.filter((m) => m.from === t).map((m) => m.p), incoming: moves.filter((m) => m.to === t).map((m) => m.p) }));
  const eng = E.validateTrade(sides).legal;
  const model = SMT.buildDeal({ acq: ts[0], targets: [], extraTeams: ts.slice(1), maxMoves: moves.length });
  const pin = model.P.map((p) => { const m = moves.find((x) => x.p === p.ref); return `(assert (= d${p.i} ${m ? ts.indexOf(m.to) : p.own}))`; }).join("\n");
  // only (check-sat) is sent, so z3 exiting nonzero is always a failure, whatever it printed first
  let out; try { out = execFileSync("z3", ["-in", "-T:60"], { input: model.base + "\n" + pin + "\n(check-sat)\n", encoding: "utf8" }); }
  catch (e) { inconclusive.push({ status: "error", out: String(e.stderr || e.stdout || e.message).slice(0, 200), moves: moves.map((m) => `${m.p.player} ${m.from}->${m.to}`).join("; ") }); continue; }
  const status = out.trim().split(/\s+/)[0];
  // sat / unsat are verdicts; anything else (unknown, a solver error) is a failure, never agreement
  if (status !== "sat" && status !== "unsat") { inconclusive.push({ status, out: (out || "").slice(0, 200), moves: moves.map((m) => `${m.p.player} ${m.from}->${m.to}`).join("; ") }); continue; }
  // a move whose player z3's model leaves out (can't be traded today) can't be expressed: illegal
  const representable = moves.every((m) => model.P.some((p) => p.ref === m.p));
  const z = representable && status === "sat";
  if (z === eng) agree++; else dis.push({ date: window.CAP_TODAY, eng, z3: out.trim().split(/\s+/)[0], moves: moves.map((m) => `${m.p.player} ${m.from}->${m.to}`).join("; "), why: E.validateTrade(sides).findings.filter((f) => f.sev === "error").map((f) => f.code).join(",") });
  if (eng) legal++;
}
console.log(`agree ${agree}/${N} (engine legal ${legal}), inconclusive ${inconclusive.length}`);
inconclusive.slice(0, 3).forEach((d) => console.log("INCONCLUSIVE", JSON.stringify(d)));
dis.slice(0, 6).forEach((d) => console.log(JSON.stringify(d)));
process.exit(dis.length || inconclusive.length ? 1 : 0);
