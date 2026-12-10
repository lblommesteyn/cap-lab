// Return filters, their z3 encoding, and the deal builder's session cache and cancel.
//   1. retOk / retTotalOk on hand-made players (age, value, salary, total, years, position, unknowns)
//   2. sell / dump / get-under searches with a filter = the unfiltered search, filtered afterwards
//      (the filter prunes the search; it must not change what else is found)
//   3. the z3 encoding: a legal trade that sends a filtered player to the acquirer becomes unsat,
//      the same trade without the filter is sat (needs the z3 command-line tool)
//   4. a real z3 search with a filter never hands the acquirer a filtered player
//   5. trader.js (website z3 WASM build, main-thread path): a repeated search comes from the cache,
//      a changed filter doesn't, cancel() stops a running search (also while z3 loads),
//      and a second search while one runs cancels the first instead of sharing z3
// Run: node tests/product.test.js
const fs = require("fs"), { execFileSync } = require("child_process"), path = require("path");
const site = path.join(__dirname, "..");
global.window = { CAP_TODAY: "2026-12-08" };
for (const f of ["data.js", "engine.js", "smt.js"]) eval(fs.readFileSync(path.join(site, f), "utf8"));
const E = window.ENG, SMT = window.SMT, R = window.ROSTERS;

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (detail ? "  -- " + detail : "")); }
}

// ---- 1. filter logic
{
  const p = { player: "A", salary: 12e6, v: 1.5, age: 26, yrs: [12e6, 12e6], pos: "G-F" };
  check("no filter passes everyone", E.retOk(p, null) && E.retOk(p, {}) && E.retOk(p, { maxAge: "", pos: "" }));
  check("retActive: blank filter is inactive", !E.retActive({}) && !E.retActive({ maxAge: "" }) && E.retActive({ maxAge: 30 }) && E.retActive({ pos: "C" }));
  check("max age", E.retOk(p, { maxAge: 26 }) && !E.retOk(p, { maxAge: 25 }));
  check("min value", E.retOk(p, { minV: 1.5 }) && !E.retOk(p, { minV: 2 }));
  check("negative value counts as 0", !E.retOk({ ...p, v: -1 }, { minV: 0.01 }) && E.retOk({ ...p, v: -1 }, { minV: 0 }));
  check("max salary each", E.retOk(p, { maxSal: 12e6 }) && !E.retOk(p, { maxSal: 11.9e6 }));
  check("max years", E.retOk(p, { maxYrs: 2 }) && !E.retOk(p, { maxYrs: 1 }));
  check("position: G-F is a guard and a forward, not a center", E.retOk(p, { pos: "G" }) && E.retOk(p, { pos: "F" }) && !E.retOk(p, { pos: "C" }));
  check("unknown age fails an age limit", !E.retOk({ ...p, age: undefined }, { maxAge: 40 }));
  check("unknown position fails a position filter", !E.retOk({ ...p, pos: undefined }, { pos: "G" }));
  check("unknown position passes with no position filter", E.retOk({ ...p, pos: undefined }, { maxAge: 40 }));
  check("all limits together", E.retOk(p, { maxAge: 30, minV: 1, maxSal: 20e6, maxYrs: 3, pos: "F" }) && !E.retOk(p, { maxAge: 30, minV: 1, maxSal: 20e6, maxYrs: 3, pos: "C" }));
  const q = { ...p, player: "B", salary: 9e6 };
  check("max total", E.retTotalOk([p, q], { maxTot: 21e6 }) && !E.retTotalOk([p, q], { maxTot: 20.9e6 }) && E.retTotalOk([], { maxTot: 0 }));
  check("retDealOk = every player ok and the total ok", E.retDealOk([p, q], { maxSal: 12e6, maxTot: 21e6 }) && !E.retDealOk([p, q], { maxSal: 10e6 }));
  const withPos = Object.values(R).flat().filter((x) => x.pos).length, all = Object.values(R).flat().length;
  check("data.js carries positions for most players", withPos > all * 0.7, `${withPos}/${all}`);
  check("positions are G, F, C combinations", Object.values(R).flat().every((x) => !x.pos || /^[GFC](-[GFC])?$/.test(x.pos)));
}

// ---- 2. searches with a filter = unfiltered search filtered afterwards
const sig = (t) => t.partner + ":" + t.incoming.map((p) => p.player).sort().join(",");
{
  const team = "ATL", outs = [R.ATL.find((p) => p.player === "CJ McCollum")];
  for (const f of [{ maxAge: 27 }, { minV: 1 }, { maxSal: 10e6 }, { maxTot: 15e6 }, { maxYrs: 1 }, { pos: "C" }, { maxAge: 30, maxTot: 25e6, pos: "G" }]) {
    for (const [mode, o] of [["sell", { maxIn: 2, tol: 1 }], ["dump", { maxIn: 1, tol: 1, allowEmpty: true, sort: "saved" }]]) {
      const all = E.enumerateSell(team, outs, o), got = E.enumerateSell(team, outs, { ...o, ret: f });
      const want = new Set(all.trades.filter((t) => E.retDealOk(t.incoming, f)).map(sig)), have = new Set(got.trades.map(sig));
      check(`${mode} ${JSON.stringify(f)}: same deals as filtering afterwards (${have.size})`, want.size === have.size && [...want].every((k) => have.has(k)), `${want.size} vs ${have.size}`);
      check(`${mode} ${JSON.stringify(f)}: the search checked no more packages`, got.checked <= all.checked);
    }
  }
  const uf = { maxAge: 30, maxTot: 12e6 }, u = E.enumerateUnder("PHX", "apron1", { maxOut: 2, maxIn: 1, tol: 1, ret: uf });
  check(`get under: finds deals and every player back matches (${u.trades.length} deals)`, u.trades.length > 0 && u.trades.every((t) => E.retDealOk(t.legs.flatMap((l) => l.incoming), uf)));
  const sorts = E.enumerateSell(team, outs, { maxIn: 2, tol: 1, sort: "young" }).trades;
  const age = (t) => { const a = t.incoming.filter((p) => typeof p.age === "number"); return a.length ? a.reduce((x, p) => x + p.age, 0) / a.length : 99; };
  check("sort youngest back is by average age", sorts.every((t, i) => !i || age(sorts[i - 1]) <= age(t)));
  const owed = E.enumerateSell(team, outs, { maxIn: 2, tol: 1, sort: "owed" }).trades, ow = (t) => t.incoming.reduce((a, p) => a + E.owedTotal(p), 0);
  check("sort least money owed back", owed.every((t, i) => !i || ow(owed[i - 1]) <= ow(t)));
}

// ---- 3. the z3 encoding of a filter excludes the player
let cli = false; try { execFileSync("z3", ["--version"]); cli = true; } catch (e) { console.log("  (z3 CLI not found: skipping the encoding checks)"); }
const z3 = (txt) => { try { return execFileSync("z3", ["-in", "-T:60"], { input: txt + "\n", encoding: "utf8" }).trim().split(/\s+/)[0]; } catch (e) { return (e.stdout || "error").trim().split(/\s+/)[0]; } };
if (cli) {
  const team = "ATL", outs = [R.ATL.find((p) => p.player === "CJ McCollum")];
  const offers = E.enumerateSell(team, outs, { maxIn: 1, tol: 3 }).trades.filter((t) => t.incoming.length === 1).slice(0, 4);
  check("found real trades to pin", offers.length >= 2);
  for (const t of offers) {
    const p = t.incoming[0], B = t.partner;
    const pinned = (ret) => {
      const m = SMT.buildDeal({ acq: team, targets: [], extraTeams: [B], maxMoves: 2, ret });
      const pin = m.P.map((x) => `(assert (= d${x.i} ${x.ref === p ? 0 : outs.includes(x.ref) ? 1 : x.own}))`).join("\n");
      return { m, txt: m.base + "\n" + pin + "\n(check-sat)" };
    };
    const free = pinned(null), cut = pinned({ maxSal: p.salary - 1 }), tot = pinned({ maxTot: p.salary - 1 }), ok = pinned({ maxSal: p.salary, maxTot: p.salary });
    const pi = free.m.P.find((x) => x.ref === p).i;
    check(`${p.player} (${B}) to ${team}: legal without a filter`, z3(free.txt) === "sat");
    check(`  salary filter puts "${p.player} can't come to ${team}" in the encoding`, cut.m.base.includes(`(assert (not (= d${pi} 0))) ; return filter`));
    check(`  salary filter makes that trade unsat`, z3(cut.txt) === "unsat");
    check(`  total filter makes that trade unsat`, z3(tot.txt) === "unsat");
    check(`  a filter he meets keeps it sat`, z3(ok.txt) === "sat");
  }
  // a filtered player may still move between the other teams: only landing with the acquirer is ruled out
  const m = SMT.buildDeal({ acq: "ATL", targets: [], extraTeams: ["BKN", "CHA"], maxMoves: 4, ret: { maxAge: 20 } });
  const old = m.P.find((x) => x.own === 1 && (x.ref.age ?? 99) > 20);
  check("filtered player is not pinned to his own team", old && !m.base.includes(`(assert (= d${old.i} ${old.own}))`) && m.base.includes(`(assert (not (= d${old.i} 0)))`));
  check("acquirer's own players are never filtered", m.P.filter((x) => x.own === 0).every((x) => !m.base.includes(`(assert (not (= d${x.i} 0)))`)));
}

/* a persistent z3 context over the CLI (as in optimizer.test.js) */
function cliContext() {
  let kept = "";
  return async (txt) => {
    const q = txt.trimStart().startsWith("(push)");
    let out; try { out = execFileSync("z3", ["-in"], { input: kept + "\n" + txt + "\n", encoding: "utf8" }); } catch (e) { out = e.stdout || ""; }
    if (!q) kept += "\n" + txt;
    return out;
  };
}

(async () => {
  // ---- 4. a real search with a filter
  if (cli) {
    const tp = R.SAC.find((p) => p.player === "Keegan Murray") || R.SAC.find((p) => p.salary > 5e6 && !E.restrictionFor("SAC", p.player));
    const ret = { maxAge: 27, maxTot: 20e6 };
    const r = await SMT.runDeal(cliContext(), { acq: "UTA", targets: [{ team: "SAC", player: tp.player, yrs: tp.yrs }], extraTeams: ["CHA"], maxMoves: 6, alts: 1, stepTimeoutMs: 20000, ret, mode: "fairest" });
    check(`real search with a return filter finds a deal (${r.status})`, r.status === "sat" || r.status === "unsat");
    for (const d of r.status === "sat" ? [r.deal, ...(r.alts || []).map((a) => a.deal)] : []) {
      const back = d.moves.filter((x) => x.to === "UTA" && !x.p.target).map((x) => x.p.ref);
      check(`  deal gives UTA only players that match (${back.map((p) => p.player + " " + p.age).join(", ") || "targets only"})`, E.retDealOk(back, ret) && SMT.verifyDeal(d.moves, r.model.K).legal);
    }
  }

  // ---- 5. trader.js: cache and cancel (website WASM build, main-thread path; Node has no Web Worker)
  global.self = globalThis; globalThis.crossOriginIsolated = true;
  globalThis.initZ3 = require(path.join(site, "z3-built.js"));
  const T = await import(path.join(site, "trader.js"));
  const jj = R.ATL.find((p) => p.player === "Zuby Ejiofor") || R.ATL.find((p) => p.salary < 5e6 && !E.restrictionFor("ATL", p.player));
  const args = { acq: "BKN", targets: [{ team: "ATL", player: jj.player, yrs: jj.yrs }], maxMoves: 4, alts: 0, mode: "fairest" };
  check("cache key: same search, same key", T.cacheKey(args) === T.cacheKey({ ...args, targets: [{ ...args.targets[0] }] }));
  check("cache key: a filter changes the key", T.cacheKey(args) !== T.cacheKey({ ...args, ret: { maxAge: 25 } }));
  window.CAP_TODAY = "2026-12-20";
  const k2 = T.cacheKey(args); window.CAP_TODAY = "2026-12-08";
  check("cache key: the rules date changes the key", k2 !== T.cacheKey(args));
  let t0 = Date.now();
  const a = await T.buildDeal(args);
  const first = Date.now() - t0; t0 = Date.now();
  const msgs = [];
  const b = await T.buildDeal({ ...args }, (m) => msgs.push(m));
  check(`first search runs z3 (${a.status}, ${(first / 1000).toFixed(1)}s, ${a.where})`, a.cached === false && (a.status === "sat" || a.status === "unsat"));
  check(`repeat comes from the cache (${Date.now() - t0}ms)`, b.cached === true && b.status === a.status && JSON.stringify(b.deal && b.deal.dv) === JSON.stringify(a.deal && a.deal.dv) && msgs.some((m) => /cached/.test(m)));
  const c = await T.buildDeal({ ...args, ret: { maxAge: 40 } });
  check("a different filter runs again", c.cached === false);
  // cancel: start a bigger search and stop it on its first step
  const big = { acq: "BKN", targets: [{ team: "ATL", player: jj.player, yrs: jj.yrs }], extraTeams: ["CHA", "UTA"], maxMoves: 8, alts: 3, mode: "fairest", stepTimeoutMs: 30000 };
  t0 = Date.now();
  let err = null;
  await T.buildDeal(big, (m) => { if (/\?/.test(m)) T.cancel(); }).catch((e) => (err = e));
  check(`cancel stops the search (${((Date.now() - t0) / 1000).toFixed(1)}s)`, err && err.message === "cancelled", String(err && err.message));
  check("not running after cancel", !T.running());
  check("a cancelled search isn't cached", T.cacheKey(big) && T.cacheSize() === 2);
  // a second search while one runs: the first stops ("cancelled"), the second runs on its own z3
  t0 = Date.now();
  const p1 = T.buildDeal(big).then(() => "finished", (e) => e.message);
  await new Promise((r) => setTimeout(r, 30));
  const p2 = T.buildDeal({ ...args, ret: { maxAge: 39 } });
  const [s1, r2] = await Promise.all([p1, p2]);
  check(`overlapping search: the first is cancelled (${s1})`, s1 === "cancelled");
  check(`overlapping search: the second finishes on its own (${r2.status}, ${((Date.now() - t0) / 1000).toFixed(1)}s)`, r2.cached === false && r2.status === c.status && !T.running());
  // cancel while z3 is still loading (a fresh copy of trader.js, z3 not loaded yet)
  const T2 = await import(require("url").pathToFileURL(path.join(site, "trader.js")).href + "?fresh");
  let e2 = null;
  await T2.buildDeal(args, (m) => { if (/loading/.test(m)) T2.cancel(); }).catch((e) => (e2 = e));
  check("cancel while z3 loads stops the search", e2 && e2.message === "cancelled" && !T2.running(), String(e2 && e2.message));

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log("ERROR", e.stack); process.exit(1); });
