// Lean certificates (lean-cert.js): identifiers, the emitted definitions and theorems for legal,
// conditional and illegal trades and for plans, and a batch of random trades. If Lean is installed
// and a cap-lab-lean checkout is found (LEAN_REPO, else ../cap-lab-lean), one trade certificate and
// one plan certificate are also checked end to end with its tools/check-cert.sh.
// Run: node tests/leancert.test.js [trades=60]
const fs = require("fs"), path = require("path"), os = require("os"), { execFileSync } = require("child_process");
global.window = { CAP_TODAY: "2026-12-10" };
global.btoa = (s) => Buffer.from(s, "binary").toString("base64");
global.atob = (s) => Buffer.from(s, "base64").toString("binary");
const root = path.join(__dirname, "..");
// Scenario tests on frozen data (tests/fixtures/data-20261211.js): their trades name real players and
// depend on teams' payrolls, so the daily data (trades, signings) would otherwise break them.
for (const f of ["tests/fixtures/data-20261211.js", "engine.js", "picks.js", "planner.js", "lean-cert.js"]) eval(fs.readFileSync(path.join(root, f), "utf8"));
const E = window.ENG, R = window.ROSTERS, LC = window.LEAN_CERT, PL = window.PLAN;
const NT = +(process.argv[2] || 60);

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (detail ? "  -- " + detail : "")); }
}
const real = JSON.stringify([window.ROSTERS, window.ADJ, window.RULES, window.PICKS]);
const all = LC.players(LC.TEAMS);
const P = (team, name) => { const p = all.find((x) => x.team === team && x.name === name); if (!p) throw new Error(name + " not on " + team); return p; };
const trade = (date, moves, extra = {}) => ({ date, moves: moves.map(([t, n, d]) => ({ p: P(t, n), dest: d })), cash: [], picks: [], ...extra });
const defs = (text, kind) => [...text.matchAll(new RegExp(`^${kind} ([A-Za-z0-9_.]+)`, "gm"))].map((m) => m[1]);
// what every certificate must look like
function wellFormed(text) {
  const imports = text.match(/^import .*$/gm) || [];
  return imports.length === 1 && imports[0] === "import CapLab.Certificate" && !/CapLab\.Data/.test(text) &&
    !/\bsorry\b(?![^\n]*no extra axioms)/.test(text.replace(/with no sorry/g, "")) && !/native_decide/.test(text) && !/^axiom /m.test(text) &&
    !/\u2014/.test(text) && (text.match(/\/-/g) || []).length === (text.match(/-\//g) || []).length && /^end CapLabCert$/m.test(text) &&
    new Set(defs(text, "def")).size === defs(text, "def").length;
}

// ---- 1. identifiers and strings ----
console.log("identifiers");
{
  const u = new Set();
  check("accents are stripped: Luka Dončić -> lukaDoncic", LC.ident("Luka Dončić", "LAL", u) === "lukaDoncic");
  check("apostrophes break words: D'Angelo Russell -> dAngeloRussell", LC.ident("D'Angelo Russell", "DAL", u) === "dAngeloRussell");
  check("Jr. loses its dot: Jaren Jackson Jr. -> jarenJacksonJr", LC.ident("Jaren Jackson Jr.", "UTA", u) === "jarenJacksonJr");
  check("a second player of the same name gets his team", LC.ident("Luka Dončić", "BOS", u) === "lukaDoncicBOS");
  check("a third, on the same team, gets a number", LC.ident("Luka Doncic", "BOS", u) === "lukaDoncicBOS2");
  check("a Lean keyword is not an identifier", LC.ident("End", "ATL", u) === "endP" && LC.ident("Fun", "ATL", u) === "funP");
  check("a name with no letters still gives one", /^[A-Za-z][A-Za-z0-9]*$/.test(LC.ident("!!!", "ATL", u)) && LC.ident("3 Point", "ATL", u) === "p3Point");
  check("string literals escape quotes and backslashes", LC.str('a "b" \\c') === '"a \\"b\\" \\\\c"' && LC.str("Dončić") === '"Dončić"');
  check("comment text can't close the comment", !LC.cmt("a -/ b /- c").includes("-/") && !LC.cmt("a -/ b /- c").includes("/-"));
  const ids = all.map((p) => p.ident);
  check("every real player gets a unique, safe identifier", new Set(ids).size === ids.length && ids.every((x) => /^P\.?[A-Za-z][A-Za-z0-9]*$/.test("P." + x) || /^[a-z][A-Za-z0-9]*$/.test(x)), ids.find((x) => !/^[a-z][A-Za-z0-9]*$/.test(x)));
}

// ---- 2. a legal trade ----
console.log("legal trade");
{
  const t = trade("2026-12-08", [["BKN", "Terance Mann", "ATL"], ["BKN", "Mikel Brown Jr.", "ATL"], ["ATL", "CJ McCollum", "BKN"], ["ATL", "Luguentz Dort", "BKN"]]);
  const j = LC.judge(t);
  const c = LC.tradeCert(t);
  check("the website finds the Brooklyn split legal (or conditional)", j.status !== "illegal", j.status);
  check("the file is well formed: one import (CapLab.Certificate, not the pinned data), no sorry, no em dash", wellFormed(c.text));
  check("it defines its own season, books, day, trade, extras and certificate", ["season", "books", "day", "trade", "extras", "cert", "roster", "picks"].every((d) => defs(c.text, "def").includes(d)));
  check("only the two teams' rosters are written out", /\| \.BKN => \[/.test(c.text) && /\| \.ATL => \[/.test(c.text) && !/\| \.LAL => \[/.test(c.text) && /\| _ => \[\]/.test(c.text));
  check("players are records with their contract facts", /def P\.cJMcCollum : Player := \{ id := \d+, name := "CJ McCollum", team := \.ATL, salary := \d+/.test(c.text), c.text.match(/def P\.cJMcCollum.*/));
  check("the trade lists the moves in order", /def trade : Trade := \[⟨P\.teranceMann, \.ATL⟩, ⟨P\.mikelBrownJr, \.ATL⟩, ⟨P\.cJMcCollum, \.BKN⟩, ⟨P\.luguentzDort, \.BKN⟩\]/.test(c.text), (c.text.match(/def trade.*/) || [])[0]);
  check("the certificate is the website's plan: Mann and Brown in separate groups", /\| \.BKN => ⟨\[0, 1\], \[0, 1\]⟩|\| \.BKN => ⟨\[1, 0\], \[1, 0\]⟩/.test(c.text), (c.text.match(/\| \.BKN => ⟨.*/) || [])[0]);
  check("legality comes from legal_of_cert, not a search", /theorem trade_legal : CapLab\.legal season books day trade extras = true := legal_of_cert cert_checks other_rules/.test(c.text));
  check("cert_checks and other_rules are decided by the kernel", /theorem cert_checks : CapLab\.checkTradeCert season books day trade cert extras = true := by decide \+kernel/.test(c.text) && /theorem other_rules : CapLab\.otherProblems season books day trade extras = \[\] := by decide \+kernel/.test(c.text));
  check("the verdict matches the website", new RegExp(`theorem verdict : CapLab\\.status season books day trade extras = \\.${j.status}`).test(c.text) && c.status === j.status);
  check("the header names the data date, the version and the point-estimate caveat", /League data as of 2026-12-08/.test(c.text) && /version/.test(c.text) && /point estimates/.test(c.text) && /uncertain/.test(c.text));
  check("a sensible file name", c.filename === "cap-lab-trade-BKN-ATL-2026-12-08.lean" || c.filename === "cap-lab-trade-ATL-BKN-2026-12-08.lean", c.filename);
}

// ---- 3. illegal trades ----
console.log("illegal trades");
{
  const curry = R.GSW.find((p) => /Curry/.test(p.player));
  const t = trade("2026-12-10", [["GSW", curry.player, "LAL"], ["LAL", "Luka Dončić", "GSW"]]);
  const c = LC.tradeCert(t);
  check("Curry can't be traded: the certificate says not legal", c.status === "illegal" && /theorem verdict : CapLab\.status season books day trade extras = \.illegal := status_of_illegal trade_illegal/.test(c.text));
  check("...proved by a rule other than matching, without a search", /theorem trade_illegal : CapLab\.legal season books day trade extras = false := illegal_of_other reason/.test(c.text) && /theorem reason : \(\.notTradableYet "Stephen Curry" \d{8} : Problem\) ∈ CapLab\.otherProblems/.test(c.text),
    (c.text.match(/theorem reason.*/) || [])[0]);
  check("...and lists the website's reasons", /The website says:/.test(c.text) && wellFormed(c.text));
  // a salary-matching failure: a team under the apron takes in far more than it sends
  const big = R.LAL.slice().sort((a, b) => b.salary - a.salary)[0], small = R.BKN.slice().sort((a, b) => a.salary - b.salary).find((p) => !E.restrictionFor("BKN", p.player));
  const m = trade("2026-12-15", [["LAL", big.player, "BKN"], ["BKN", small.player, "LAL"]]);
  const cm = LC.tradeCert(m), jm = LC.judge(m);
  const matchFail = jm.r.findings.some((f) => f.code === "TRADE_MATCH") && !jm.r.findings.some((f) => f.sev === "error" && f.code !== "TRADE_MATCH");
  if (matchFail) check("a matching failure is proved on that team's side only", /illegal_of_match in_trade reason/.test(cm.text) && /theorem reason : \(\.salaryMatching \.BKN : Problem\) ∈ CapLab\.matchProblems season \.BKN \(CapLab\.side season books day trade \.BKN extras\)/.test(cm.text), (cm.text.match(/theorem reason.*/) || [])[0]);
  else check("a matching failure case exists", false, JSON.stringify(jm.r.findings.map((f) => f.code)));
}

// ---- 4. picks and cash, from the Trade Machine's state ----
console.log("Trade Machine state");
{
  const held = window.PICKS.picks.find((s) => s.holder === "CHA" && s.orig === "CHA" && s.kind === "own" && s.r === 2);
  const st = { teams: ["CHA", "NYK"], send: { "CHA|Josh Green": "NYK" }, picks: { [`${held.y}-2-CHA`]: { from: "CHA", to: "NYK" } }, cash: { CHA: { amt: 1000000, to: "NYK" } } };
  if (!R.CHA.some((p) => p.player === "Josh Green")) st.send = { [`CHA|${R.CHA[R.CHA.length - 1].player}`]: "NYK" };
  const t = LC.fromMachine(st, "2026-12-10");
  check("fromMachine reads the players, picks and cash", t.moves.length === 1 && t.picks.length === 1 && t.cash.length === 1 && t.cash[0].amount === 1000000);
  const c = LC.tradeCert(t);
  check("the extras carry the cash and the pick", new RegExp(`def extras : Extras := \\{ cash := \\[⟨\\.CHA, \\.NYK, 1000000⟩\\], picks := \\[⟨⟨${held.y}, 2, \\.CHA⟩, \\.CHA, \\.NYK, none⟩\\] \\}`).test(c.text), (c.text.match(/def extras.*/) || [])[0]);
  check("the picks list holds the teams' picks, as PickSlot values", /def picks : List PickSlot := \[\n  ⟨⟨20\d\d, [12], \./.test(c.text));
  check("the frozen firsts are there", /frozen := \[\(\.[A-Z]{3}, 20\d\d\)/.test(c.text));
  check("the verdict matches the engine", c.status === LC.judge(t).status && wellFormed(c.text), c.status);
}

// ---- 5. random trades ----
console.log(`${NT} random trades`);
{
  let s = 99 >>> 0;
  const rnd = () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const counts = { legal: 0, conditional: 0, illegal: 0 };
  let bad = [], maxLines = 0, t0 = Date.now();
  for (let i = 0; i < NT; i++) {
    const a = pick(LC.TEAMS); let b = pick(LC.TEAMS); while (b === a) b = pick(LC.TEAMS);
    const moves = [];
    for (const [x, y] of [[a, b], [b, a]]) { const ps = all.filter((p) => p.team === x); for (let k = 0; k < 1 + Math.floor(rnd() * 2); k++) { const p = pick(ps); if (!moves.some((m) => m.p === p)) moves.push({ p, dest: y }); } }
    const t = { date: pick(["2026-12-10", "2026-12-15", "2027-01-15", "2027-02-11"]), moves, cash: [], picks: [] };
    const j = LC.judge(t), c = LC.tradeCert(t);
    counts[c.status]++;
    maxLines = Math.max(maxLines, c.lines);
    const thm = c.status === "illegal" ? /trade_illegal/.test(c.text) : /legal_of_cert cert_checks other_rules/.test(c.text);
    if (c.status !== j.status || !wellFormed(c.text) || !thm || !new RegExp(`= \\.${j.status} :=`).test(c.text)) bad.push(LC.describe(t));
  }
  check(`every certificate is well formed and states the engine's verdict (${counts.legal} legal, ${counts.conditional} conditional, ${counts.illegal} illegal)`, !bad.length, bad.slice(0, 3).join(" | "));
  check("both verdicts occur", counts.illegal > 0 && counts.legal + counts.conditional > 0);
  check(`files stay small (largest ${maxLines} lines) and quick to write (${Date.now() - t0} ms for ${NT})`, maxLines < 700 && Date.now() - t0 < 30000);
}

(async () => {
// ---- 6. a plan ----
console.log("plan");
const start = PL.snapshot("2026-12-10");
const res = await PL.search({ kind: "two", team: "DET", targets: ["SAC|Keegan Murray", "UTA|Jusuf Nurkić"] }, { maxMoves: 2, start });
const plan = res.plans.find((p) => p.steps.length === 2);
let pc = null;
if (!plan) check("the planner finds a two-step plan for Detroit", false, JSON.stringify(res.stats));
else {
  pc = LC.planCert(plan, res.start);
  check("the plan file is well formed", wellFormed(pc.text));
  check("step 1 is checked on the starting books, step 2 on Books.step of step 1", /theorem step1_cert : CapLab\.checkTradeCert season books0 day1 trade1 cert1 extras1 = true/.test(pc.text) &&
    /def books1 : Books := books0\.step season day1 trade1 extras1/.test(pc.text) && /theorem step2_cert : CapLab\.checkTradeCert season books1 day2 trade2 cert2 extras2 = true/.test(pc.text));
  check("each step's verdict and the planner's books after it are stated", /theorem step1_verdict/.test(pc.text) && /theorem step2_verdict/.test(pc.text) && /theorem step1_books_DET :/.test(pc.text) && /theorem step2_books_DET :/.test(pc.text));
  check("the whole plan: legalSeq, built from the steps", /theorem plan_legal : CapLab\.legalSeq season books0 \[\(day1, trade1, extras1\), \(day2, trade2, extras2\)\] = true :=\n  legalSeq_cons step1_legal \(by decide\) \(legalSeq_single step2_legal\)/.test(pc.text));
  check("and the goal: both targets end on Detroit", /theorem goal : \(books2\.roster \.DET\)\.any/.test(pc.text));
}
// a plan that trades a player acquired in an earlier step looks him up on the books that step left
{
  const s1 = { date: "2026-12-10", moves: [{ player: "Cameron Johnson", from: "DEN", to: "ATL" }, { player: "CJ McCollum", from: "ATL", to: "DEN" }] };
  const st1 = PL.applyTrade(start, s1);
  const dates = ["2027-02-10"];
  let found = null;
  for (const d of dates) for (const t of LC.TEAMS.filter((x) => x !== "DEN" && x !== "ATL")) {
    if (found) break;
    for (const q of R[t]) {
      if (Math.abs(q.salary - R.ATL.find((p) => p.player === "CJ McCollum").salary) > 3e6) continue;
      const tr = { date: d, moves: [{ player: "CJ McCollum", from: "DEN", to: t }, { player: q.player, from: t, to: "DEN" }] };
      const a2 = PL.applyTrade(st1.state, tr);
      if (a2.ok) { found = tr; break; }
    }
  }
  if (!found) check("a flip trade for McCollum exists", false);
  else {
    const p2 = { team: "DEN", goal: { kind: "get", team: "DEN", targets: [] }, steps: [{ trade: s1, kind: "acq" }, { trade: found, kind: "acq" }] };
    const c2 = LC.planCert(p2, start);
    check("a player acquired in step 1 is found on books1 in step 2", new RegExp(`⟨\\(books1\\.find \\.DEN ${R.ATL.find((p) => p.player === "CJ McCollum").id}\\), \\.${found.moves[0].to}⟩`).test(c2.text), (c2.text.match(/def trade2.*/) || [])[0]);
    check("...and the file is well formed", wellFormed(c2.text));
    pc = pc || c2;
  }
}
check("the real data and the date are untouched", JSON.stringify([window.ROSTERS, window.ADJ, window.RULES, window.PICKS]) === real && window.CAP_TODAY === "2026-12-10");

// ---- 7. end to end with Lean, when it is installed ----
console.log("end to end");
const repo = process.env.LEAN_REPO || path.join(root, "..", "cap-lab-lean");
let lake = false;
try { execFileSync("lake", ["--version"], { stdio: "ignore" }); lake = true; } catch (e) {}
if (!lake || !fs.existsSync(path.join(repo, "tools", "check-cert.sh"))) console.log(`  skip (Lean or ${path.join(repo, "tools", "check-cert.sh")} not found; set LEAN_REPO)`);
else {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "caplab-cert-"));
  const t = trade("2026-12-08", [["BKN", "Terance Mann", "ATL"], ["BKN", "Mikel Brown Jr.", "ATL"], ["ATL", "CJ McCollum", "BKN"], ["ATL", "Luguentz Dort", "BKN"]]);
  const files = [["trade.lean", LC.tradeCert(t).text]];
  if (pc) files.push(["plan.lean", pc.text]);
  for (const [f, txt] of files) fs.writeFileSync(path.join(dir, f), txt);
  try {
    const out = execFileSync(path.join(repo, "tools", "check-cert.sh"), files.map(([f]) => path.join(dir, f)), { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    check(`Lean checks the trade${pc ? " and the plan" : ""} certificate`, (out.match(/^OK /gm) || []).length === files.length, out);
  } catch (e) { check("Lean checks the certificates", false, (e.stdout || "") + (e.stderr || "")); }
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
})();
