// The deal builder's optimiser (smt.runDeal) vs brute force. Small made-up leagues (3 teams,
// 5 players each) are small enough to try every trade, check each with the engine and find the
// true optimum. z3's answers and the optimality claims it reports must match it:
//   fairest mode: no deal keeps every team's loss under `floor`, the deal found reaches `bound`,
//                 (movesProven) no deal within `bound` moves fewer players, and (gainProven) nothing
//                 within `bound` with that few moves is better for the acquirer;
//   best mode:    the deal found is the acquirer's best with every other team losing <= tau,
//                 with the fewest players moving among those;
//   "no deal":    only when no legal trade exists;
//   protected and kept players never move; the target always does;
//   a solver that times out never yields a "proven" claim.
// Needs the z3 command-line tool, or with --wasm runs the website's own solver build
// (z3-built.wasm through z3-api.js and Z3.eval_smtlib2_string, exactly as trader.js does).
// Run: node tests/optimizer.test.js [leagues] [seed] [--wasm]
const fs = require("fs"), { execFileSync } = require("child_process"), path = require("path");
const WASM = process.argv.includes("--wasm"), argv = process.argv.filter((a) => a !== "--wasm");
if (!WASM) try { console.log(execFileSync("z3", ["--version"], { encoding: "utf8" }).trim()); } catch (e) { console.log("z3 is required for this test (brew install z3 / apt-get install z3)"); process.exit(1); }
const site = path.join(__dirname, ".."), N = +argv[2] || 24;
global.window = { CAP_TODAY: "2026-12-08" };
for (const f of ["data.js", "engine.js", "smt.js"]) eval(fs.readFileSync(path.join(site, f), "utf8"));
const E = window.ENG, SMT = window.SMT, S = E.S, C = 100;
let seed = +(argv[3] || 11); const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const pick = (a) => a[Math.floor(rnd() * a.length)];

/* The website's solver: one WASM context per search, as in trader.js. */
let Z3W = null;
async function loadWasm() {
  globalThis.initZ3 = require(path.join(site, "z3-built.js"));
  const mod = await import(path.join(site, "z3-api.js"));
  Z3W = (await (mod.init || mod.default.init)()).Z3;
  console.log("z3 WASM (website build), version " + Z3W.get_full_version());
}
function wasmContext() {
  const cfg = Z3W.mk_config(), ctx = Z3W.mk_context(cfg);
  Z3W.del_config(cfg);
  return (txt) => Z3W.eval_smtlib2_string(ctx, txt);
}
/* A persistent z3 context over the CLI: text outside (push)...(pop) is kept and replayed. */
function z3Context() {
  if (WASM) return wasmContext();
  let kept = "";
  return async (txt) => {
    const query = txt.trimStart().startsWith("(push)");
    let out;
    try { out = execFileSync("z3", ["-in"], { input: kept + "\n" + txt + "\n", encoding: "utf8" }); }
    catch (e) {
      out = e.stdout || "";
      // after unsat or unknown, z3 exits nonzero on the (get-value) that follows; anything else is a real error
      const first = out.trim().split(/\s+/)[0];
      if (!query || !(first === "unsat" || first === "unknown")) throw new Error("z3 failed: " + (e.stderr || out).slice(0, 300));
    }
    if (!query) kept += "\n" + txt;
    return out;
  };
}

const TEAMS = ["AAA", "BBB", "CCC"];
function makeLeague() {
  const R = {}, ADJ = {}, restrict = {}, hardCaps = {};
  TEAMS.forEach((t, ti) => {
    R[t] = [];
    for (let k = 0; k < 5; k++) {
      const tier = rnd();
      const salary = tier < 0.25 ? 1272870 + Math.floor(rnd() * 3) * 600000            // minimum scale
        : tier < 0.6 ? 4e6 + Math.floor(rnd() * 12e6) : 15e6 + Math.floor(rnd() * 35e6);
      const ms = tier < 0.25, yrs = ms ? [salary] : [salary, salary];
      const id = `${t.toLowerCase()}${k}`;
      R[t].push({ id, player: `${t} Player ${k}`, team: t, salary, v: Math.round((rnd() * 6 - 0.5) * 100) / 100, ms, min: ms, yrs });
      if (rnd() < 0.08) restrict[`${t}|${t} Player ${k}`] = { kind: "noagg", until: "2027-01-15" };
    }
    const roster = R[t].reduce((a, p) => a + p.salary, 0);
    // payrolls spread from under the cap to over the second apron, where the rules change
    const payroll = pick([S.cap - 20e6, S.cap + 5e6, S.tax + 2e6, S.apron1 - 3e6, S.apron1 + 4e6, S.apron2 + 3e6]);
    ADJ[t] = { official_salary: Math.max(payroll, roster) };
    if (rnd() < 0.2) hardCaps[t] = pick(["apron1", "apron2"]);
  });
  const taxpayerMLE = rnd() < 0.2 ? [pick(TEAMS)] : [];
  // existing traded player exceptions, some prior-year or from a sign-and-trade (they carry hard caps)
  const tpe = {};
  for (const t of TEAMS) if (rnd() < 0.35) tpe[t] = [{ amount: 2e6 + Math.floor(rnd() * 20) * 1e6, expires: "2027-06-01", from: `${t} exception`,
    prior: rnd() < 0.3, sign_and_trade: rnd() < 0.15 }];
  return { R, ADJ, RULES: { ...window.RULES, restrict, hardCaps, taxpayerMLE, tpe, seasonOver: {} } };
}

/* every trade: each player stays or goes to another team, at most maxMoves move */
function* trades(players, maxMoves, fixed) {
  const dest = new Array(players.length);
  function* rec(i, moved) {
    if (moved > maxMoves) return;
    if (i === players.length) { yield dest.slice(); return; }
    const p = players[i];
    const opts = fixed.has(i) ? [fixed.get(i)] : TEAMS;
    for (const t of opts) { dest[i] = t; yield* rec(i + 1, moved + (t === p.team ? 0 : 1)); }
  }
  yield* rec(0, 0);
}

function truth(players, acq, maxMoves, fixed) {
  const legal = [];
  for (const dest of trades(players, maxMoves, fixed)) {
    const moves = players.map((p, i) => ({ p, to: dest[i] })).filter((m) => m.to !== m.p.team);
    if (!moves.length) continue;
    const sides = TEAMS.map((t) => ({ abbr: t, outgoing: moves.filter((m) => m.p.team === t).map((m) => m.p), incoming: moves.filter((m) => m.to === t).map((m) => m.p) }))
      .filter((s) => s.outgoing.length || s.incoming.length);
    if (!E.validateTrade(sides).legal) continue;
    // values exactly as z3 sees them: centi-wins per player, floored at 0
    const dv = Object.fromEntries(TEAMS.map((t) => [t, 0]));
    for (const m of moves) { const v = Math.round(E.valOf(m.p) * C); dv[m.to] += v; dv[m.p.team] -= v; }
    const worst = Math.max(0, ...TEAMS.filter((t) => t !== acq).map((t) => -dv[t]));
    legal.push({ dv0: dv[acq], worst, worstAll: Math.max(worst, -dv[acq]), moves });
  }
  return legal;
}

let pass = 0, fail = 0, checked = 0;
const check = (name, ok, detail = "") => { if (ok) pass++; else { fail++; console.log("  FAIL " + name + (detail ? "  " + detail : "")); } };

(async () => {
  if (WASM) await loadWasm();
  for (let n = 0; n < N; n++) {
    const L = makeLeague();
    window.ROSTERS = L.R; window.ADJ = L.ADJ; window.RULES = L.RULES;
    window.CAP_TODAY = pick(["2026-12-08", "2027-01-20"]);
    const acq = TEAMS[0], src = pick(TEAMS.slice(1));
    const target = pick(L.R[src].filter((p) => !E.restrictionFor(src, p.player)));
    const others = TEAMS.filter((t) => t !== acq && t !== src);
    const protect = rnd() < 0.5 ? [pick(L.R[acq]).player] : [];
    const keepP = rnd() < 0.5 ? pick(L.R[others[0]]) : null;
    const keep = keepP ? [`${keepP.team}|${keepP.player}`] : [];
    const maxMoves = 4;
    const args = { acq, targets: [{ team: src, player: target.player, yrs: target.yrs }], extraTeams: others, maxMoves, protect, keep, alts: 0, stepTimeoutMs: 60000 };   // a loaded CI machine mustn't turn a tiny league into a timeout

    // brute force over the same players z3 sees (banned ones can't move at all)
    const players = TEAMS.flatMap((t) => L.R[t]);
    const fixed = new Map();
    players.forEach((p, i) => {
      if (p === target) fixed.set(i, acq);
      else if (E.restrictionFor(p.team, p.player)?.kind === "ban" || (p.team === acq && protect.includes(p.player)) || keep.includes(`${p.team}|${p.player}`)) fixed.set(i, p.team);
    });
    const all = truth(players, acq, maxMoves, fixed);
    const tag = `league ${n} (${window.CAP_TODAY}, ${all.length} legal deals)`;
    if (process.env.DUMP == n) {   // DUMP=<league> prints it and writes z3's model of its first legal deal
      console.log(JSON.stringify({ ADJ: L.ADJ, restrict: L.RULES.restrict, hardCaps: L.RULES.hardCaps, tmle: L.RULES.taxpayerMLE, tpe: L.RULES.tpe, acq, target: target.player, protect, keep }, null, 1));
      TEAMS.forEach((t) => console.log(t, JSON.stringify(L.R[t].map((p) => [p.player, p.salary, p.min, p.v]))));
      all.forEach((x) => console.log("LEGAL", x.moves.map((m) => `${m.p.player} -> ${m.to}`).join("; ")));
      const m = SMT.buildDeal(args);
      const pin = m.P.map((p) => { const mv = all[0].moves.find((x) => x.p === p.ref); return `(assert (= d${p.i} ${mv ? m.K.indexOf(mv.to) : p.own}))`; }).join("\n");
      fs.writeFileSync(path.join(require("os").tmpdir(), "cap-lab-opt.smt2"), m.base + "\n" + pin + "\n(check-sat)\n");
    }
    const respects = (deal) => deal.moves.some((m) => m.p.ref === target && m.to === acq) &&
      deal.moves.every((m) => !(m.from === acq && protect.includes(m.p.player)) && !keep.includes(`${m.from}|${m.p.player}`)) &&
      deal.moves.length <= maxMoves;

    // ---- fairest
    const f = await SMT.runDeal(z3Context(), { ...args, mode: "fairest" });
    if (!all.length) check(`${tag}: no deal exists, so z3 says none`, f.status === "unsat" && f.proven, `status ${f.status}`);
    else {
      const T = Math.min(...all.map((x) => x.worstAll));
      check(`${tag}: fairest finds a deal`, f.status === "sat", `status ${f.status}`);
      if (f.status === "sat") {
        check(`${tag}: deal is engine-legal and respects target/protect/keep`, SMT.verifyDeal(f.deal.moves, f.model.K).legal && respects(f.deal));
        check(`${tag}: deal reaches its bound`, f.deal.worstAll <= f.bound, `${f.deal.worstAll} > ${f.bound}`);
        if (f.proven) check(`${tag}: proven floor <= true optimum <= bound`, f.floor <= T && T <= f.bound, `floor ${f.floor}, true ${T}, bound ${f.bound}`);
        else check(`${tag}: z3 small enough to finish`, false, "unproven on a tiny league");
        // within the bound: the fewest players moving, then the acquirer's best gain with that many
        const within = all.filter((x) => x.worstAll <= f.bound), fewest = Math.min(...within.map((x) => x.moves.length));
        if (f.movesProven) check(`${tag}: fewest moves within the bound`, f.deal.moves.length === fewest, `z3 ${f.deal.moves.length}, true ${fewest}`);
        else check(`${tag}: fewest moves proven on a tiny league`, false);
        const bestGain = Math.max(...within.filter((x) => x.moves.length === fewest).map((x) => x.dv0));
        if (f.gainProven) check(`${tag}: gain is the true best within the bound at the fewest moves`, f.deal.dv[0] === bestGain, `z3 ${f.deal.dv[0]}, true ${bestGain}`);
        else check(`${tag}: gain proven on a tiny league`, false);
      }
    }
    // ---- best for the acquirer with others losing <= tau
    const tau = pick([0, 0.5, 1, 2]);
    const b = await SMT.runDeal(z3Context(), { ...args, mode: "best", tau });
    const ok = all.filter((x) => x.worst <= Math.round(tau * C));
    if (!ok.length) check(`${tag}: best (tau ${tau}): none exists, so z3 says none`, b.status === "unsat" && b.proven, `status ${b.status}`);
    else {
      const top = Math.max(...ok.map((x) => x.dv0));
      check(`${tag}: best (tau ${tau}) finds a deal`, b.status === "sat");
      if (b.status === "sat") {
        check(`${tag}: best deal legal and respects target/protect/keep`, SMT.verifyDeal(b.deal.moves, b.model.K).legal && respects(b.deal));
        check(`${tag}: best deal within tau`, b.deal.worst <= Math.round(tau * C));
        check(`${tag}: best proven`, b.proven);
        check(`${tag}: best gain is the true optimum`, b.deal.dv[0] === top, `z3 ${b.deal.dv[0]}, true ${top}`);
        const fewest = Math.min(...ok.filter((x) => x.dv0 === top).map((x) => x.moves.length));
        check(`${tag}: best: fewest moves at that gain`, b.movesProven && b.deal.moves.length === fewest, `z3 ${b.deal.moves.length} (${b.movesProven ? "proven" : "unproven"}), true ${fewest}`);
      }
    }
    checked++;
  }

  // ---- a solver that times out must never produce a proof
  {
    const L = makeLeague(); window.ROSTERS = L.R; window.ADJ = { AAA: { official_salary: S.cap - 30e6 }, BBB: { official_salary: S.cap - 30e6 }, CCC: { official_salary: S.cap - 30e6 } }; window.RULES = L.RULES;
    window.CAP_TODAY = "2027-01-20";
    const tgt = L.R.BBB[0];
    const args = { acq: "AAA", targets: [{ team: "BBB", player: tgt.player, yrs: tgt.yrs }], extraTeams: ["CCC"], maxMoves: 4, alts: 0 };
    // up to 12: past the gain proof's last query (5 with Ubuntu's z3, 8 with the site's), so both
    // "gain proven, moves not" and "nothing proven" are exercised whatever the z3 version
    for (let k = 1; k <= 12; k++) {
      // the k-th query (and every one after it) comes back "unknown", as a timeout would
      const real = z3Context(); let q = 0;
      const flaky = async (txt) => (txt.trimStart().startsWith("(push)") && ++q >= k ? "unknown\n" : real(txt));
      const f = await SMT.runDeal(flaky, { ...args, mode: "fairest" });
      if (q >= k) check(`timeout at query ${k}: fairest claims nothing`, !(f.proven && f.gainProven), JSON.stringify({ status: f.status, proven: f.proven, gainProven: f.gainProven }));
      if (q >= k && f.status !== "sat") check(`timeout at query ${k}: no "no deal" proof`, !f.proven);
      const real2 = z3Context(); let q2 = 0;
      // which questions timed out: the best-gain search ("anything better than dv0?"), the fewest-moves
      // ladder ("as good for you", a bound on (- gain dv0)), or the first "any deal?"
      const hit = new Set();
      const flaky2 = async (txt) => {
        if (txt.trimStart().startsWith("(push)") && ++q2 >= k) { hit.add(/\(> dv0/.test(txt) ? "gain" : /dv0\)/.test(txt) ? "moves" : "first"); return "unknown\n"; }
        return real2(txt);
      };
      const b = await SMT.runDeal(flaky2, { ...args, mode: "best", tau: 1 });
      // Best mode proves two things in turn: the best gain, then the fewest moves for it. A timeout may
      // only take away the proof it interrupted; one that hits after the gain is proven leaves that
      // proof standing (only if a timeout actually happened: best mode can finish in fewer than k queries).
      const st = JSON.stringify({ status: b.status, proven: b.proven, movesProven: b.movesProven, hit: [...hit] });
      if (q2 >= k && (hit.has("gain") || hit.has("first"))) check(`timeout at query ${k} (gain search): no gain proof`, !b.proven, st);
      if (q2 >= k && hit.has("moves")) check(`timeout at query ${k} (fewest moves): no fewest-moves proof`, !b.movesProven, st);
    }
  }
  // ---- real rosters through the website's WASM solver: the deal is engine-legal, the search
  // proves its bounds, and the proven fairness and gain match the command-line z3's
  if (WASM) {
    const data = {}; global.window = { CAP_TODAY: "2026-12-08" };
    for (const f of ["data.js", "engine.js", "smt.js"]) eval(fs.readFileSync(path.join(site, f), "utf8"));
    const E2 = window.ENG, SMT2 = window.SMT, R2 = window.ROSTERS;
    let cli = false; try { execFileSync("z3", ["--version"]); cli = true; } catch (e) {}
    const cliCtx = () => { let kept = ""; return async (txt) => { const q = txt.trimStart().startsWith("(push)"); let out; try { out = execFileSync("z3", ["-in"], { input: kept + "\n" + txt + "\n", encoding: "utf8" }); } catch (e) { out = e.stdout || ""; } if (!q) kept += "\n" + txt; return out; }; };
    let realProven = 0;
    const cases = [["BKN", "ATL", "Zuby Ejiofor"], ["CHA", "MIL", "Kevin Porter Jr."], ["UTA", "SAC", "Keegan Murray"]];
    for (const [acq, team, name] of cases) {
      const tp = R2[team].find((p) => p.player === name) || R2[team].find((p) => !E2.restrictionFor(team, p.player) && p.salary > 5e6);
      const args = { acq, targets: [{ team, player: tp.player, yrs: tp.yrs }], maxMoves: 4, alts: 0, stepTimeoutMs: 20000 };
      const w = await SMT2.runDeal(wasmContext(), { ...args, mode: "fairest" });
      const tag = `real: ${acq} gets ${tp.player}`;
      check(`${tag}: WASM finds a deal`, w.status === "sat", w.status);
      if (w.status !== "sat") continue;
      check(`${tag}: engine-legal`, SMT2.verifyDeal(w.deal.moves, w.model.K).legal);
      // a full-size league may run out of time (then it says "best found"); what it claims must hold
      if (w.proven && w.gainProven) realProven++;
      if (cli && w.proven) {
        const c = await SMT2.runDeal(cliCtx(), { ...args, mode: "fairest" });
        // each proves floor <= true optimum <= bound (gap <= 0.1 wins), so the ranges must overlap,
        // and at the same bound the proven best gain must be the same
        check(`${tag}: WASM and CLI proofs agree`, c.status === "sat" && Math.max(c.floor, w.floor) <= Math.min(c.bound, w.bound) && (c.bound !== w.bound || c.deal.dv[0] === w.deal.dv[0]),
          JSON.stringify({ wasm: [w.floor, w.bound, w.deal.dv[0]], cli: c.status === "sat" ? [c.floor, c.bound, c.deal.dv[0]] : c.status }));
      }
      checked++;
    }
    check(`real: WASM proves at least one real search`, realProven > 0);
    console.log(`real searches proven by WASM: ${realProven}/${cases.length}`);
  }
  console.log(`optimizer: ${pass} passed, ${fail} failed over ${checked} leagues`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log("ERROR", e.stack); process.exit(1); });
