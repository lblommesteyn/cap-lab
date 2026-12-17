/* Deal builder as an SMT problem (SMT-LIB 2 text, solved by z3).

   Teams K = acquirer + the targets' teams + extra teams the user lets in.
   Every tradable player on those teams gets a destination variable d_i ∈ K,
   so players can flow in ANY direction. The search space is |K|^n
   (e.g. 4 teams × 55 players ≈ 4^55), far beyond enumeration.

   Per-team constraints mirror engine.js exactly: cap-room absorption, and otherwise salary
   matching group by group. Every moved player gets a group label at the team sending him
   (g) and at the team receiving him (h; -1 = a minimum contract using the minimum-salary
   exception). Each group's incoming salary must fit its outgoing salary's allowance (100% if
   the team ends over the first apron, the expanded formula otherwise), and a group that
   aggregates (2+ outgoing) may not do so above the second apron, with a recently acquired
   player, or (outside Dec 15 to the deadline) with 2+ minimum contracts for fewer players.
   An incoming player may instead be absorbed into one of the receiving team's existing traded
   player exceptions (h = G + t for exception t): what an exception absorbs must fit in it (plus
   $250K below the first apron), and one whose use triggers a hard cap (prior-year: first apron;
   from a sign-and-trade: second apron) needs the team to end at or under that line.
   Plus hard caps and the move limit. Not encoded (the engine re-checks every deal): cash, which
   the deal builder never adds; roster limits, hard caps a deal triggers and the poison pill, which
   are warnings, not errors. Value: rest-of-season wins from Cap Lab APM + BPM (floored at 0).

   Modes
     fairest. Binary-search the smallest W such that no other team loses more
               than W wins (each step is a plain feasibility check on one
               incremental context), then maximise the acquirer's gain.
     best   . Maximise the acquirer's gain subject to every other team losing
               at most `tau` wins.
   Every result is re-verified by engine.validateTrade before it is shown, and
   a search that hit a timeout is reported as "best found", never "optimal". */
(function (root) {
  const C = 100; // values in centi-wins (integers)

  function buildDeal({ acq, targets, extraTeams = [], maxMoves = 8, protect = [], keep = [], stepTimeoutMs = 4000, ret = null }) {
    const E = root.ENG, R = root.ROSTERS, S = E.S;
    const sources = [...new Set(targets.map((t) => t.team))];
    const K = [acq, ...sources, ...extraTeams.filter((t) => t !== acq && !sources.includes(t))];
    const targetKeys = new Set(targets.map((t) => t.team + "|" + t.player));
    const protectSet = new Set(protect), keepSet = new Set(keep);

    // the calendar: outside the league year nothing is legal; after the deadline only teams whose
    // seasons are over can trade, and never a player in the last year of his contract (8(c))
    const d = E.today();
    const outOfYear = d < "2026-07-01" || d >= "2027-07-01";
    const afterDeadline = d > "2027-02-11" && d < "2027-07-01";
    const closed = new Set(afterDeadline ? K.filter((t) => !(d > E.seasonOver(t))) : []);
    // a requested target that can't be traded makes the problem infeasible, not optional
    const blockedTargets = targets.filter((t) => {
      const r = E.restrictionFor(t.team, t.player);
      return (r && r.kind === "ban") || closed.has(t.team) || (afterDeadline && t.yrs && t.yrs.length === 1);
    });
    const P = [];
    K.forEach((team, j) => R[team].forEach((p) => {
      const r = E.restrictionFor(team, p.player);
      if (r && r.kind === "ban") return;                            // can't be traded today
      if (closed.has(team) || (afterDeadline && p.yrs && p.yrs.length === 1)) return;
      P.push({ i: P.length, team, own: j, player: p.player, s: Math.round(p.salary), ts: Math.round(E.tradeSalaryIn(p)),
               v: Math.round(E.valOf(p) * C), noagg: !!(r && r.kind === "noagg"), ref: p,
               target: targetKeys.has(team + "|" + p.player), protect: (team === acq && protectSet.has(p.player)) || keepSet.has(team + "|" + p.player) });
    }));

    const L = [];
    const sum = (ts) => (ts.length ? (ts.length === 1 ? ts[0] : `(+ ${ts.join(" ")})`) : "0");
    L.push(`; Cap Lab deal builder: ${acq} acquires ${targets.map((t) => t.player).join(", ")}`);
    L.push(`; teams: ${K.map((t, j) => `${j}=${t}`).join(" ")} · ${P.length} tradable players · ≤${maxMoves} moves · values in centi-wins`);
    L.push(`(set-option :timeout ${stepTimeoutMs})`);
    if (outOfYear || blockedTargets.length || targets.some((t) => !P.some((p) => p.target && p.player === t.player)))
      L.push(`(assert false) ; ${outOfYear ? "date outside the 2026-27 league year" : "a requested target can't be traded today"}`);
    P.forEach((p) => {
      L.push(`(declare-const d${p.i} Int) ; ${p.player}, ${p.team}, $${(p.s / 1e6).toFixed(1)}M, ${(p.v / C).toFixed(2)} wins`);
      L.push(`(assert (and (>= d${p.i} 0) (<= d${p.i} ${K.length - 1})))`);
      if (p.target) L.push(`(assert (= d${p.i} 0)) ; target → ${acq}`);
      else if (p.protect) L.push(`(assert (= d${p.i} ${p.own})) ; kept by ${p.team}`);
      // return filter (age, value, salary, years, position): the acquirer won't take him back.
      // He can still move between the other teams; only landing with the acquirer is ruled out.
      else if (p.own !== 0 && !E.retOk(p.ref, ret)) L.push(`(assert (not (= d${p.i} 0))) ; return filter: ${acq} won't take him`);
    });
    // return filter: total salary of the players the acquirer takes back, targets aside
    if (ret && ret.maxTot !== undefined && ret.maxTot !== null && ret.maxTot !== "")
      L.push(`(assert (<= ${sum(P.filter((p) => p.own !== 0 && !p.target).map((p) => `(ite (= d${p.i} 0) ${p.s} 0)`))} ${Math.round(ret.maxTot)})) ; return filter: at most $${(ret.maxTot / 1e6).toFixed(1)}M back`);
    // at most min(out, in) groups per team can receive anyone, and out + in ≤ maxMoves
    const G = Math.max(1, Math.floor(maxMoves / 2));
    const minRule = !(d >= "2026-12-15" && d <= "2027-02-11");
    const TP = K.map((t) => E.usableTpesFor(t)), maxT = Math.max(0, ...TP.map((x) => x.length));
    P.forEach((p) => {
      // g = -1: sent out but not part of any matching group (Lean's "unused" label)
      L.push(`(declare-const g${p.i} Int) (assert (and (>= g${p.i} -1) (< g${p.i} ${G})))`);
      L.push(`(declare-const h${p.i} Int) (assert (and (>= h${p.i} ${p.ref.min ? -1 : 0}) (< h${p.i} ${G + maxT})))`);
      // labels G.. are the receiving team's existing exceptions: only as many as that team has
      K.forEach((t, j) => { if (j !== p.own && TP[j].length < maxT) L.push(`(assert (=> (= d${p.i} ${j}) (< h${p.i} ${G + TP[j].length})))`); });
      // labels only mean something for players who move: pin the rest (symmetry breaking)
      L.push(`(assert (=> (= d${p.i} ${p.own}) (and (= g${p.i} 0) (= h${p.i} 0))))`);
    });
    K.forEach((team, j) => {
      const mine = P.filter((p) => p.own === j), others = P.filter((p) => p.own !== j);
      const before = Math.round(E.teamSalary(team)), beforeA = Math.round(E.apronSalary(team));
      L.push(`; ---------- ${team} (${j}) ----------`);
      L.push(`(define-fun out${j} () Int ${sum(mine.map((p) => `(ite (= d${p.i} ${j}) 0 ${p.s})`))})`);
      L.push(`(define-fun in${j} () Int ${sum(others.map((p) => `(ite (= d${p.i} ${j}) ${p.s} 0)`))})`);
      L.push(`(define-fun after${j} () Int (+ (- ${before} out${j}) in${j}))`);
      // Apron Team Salary moves with each player's unlikely incentives too (engine: p.ui)
      const ui = (p) => p.s + Math.round(p.ref.ui || 0);
      L.push(`(define-fun afterA${j} () Int (+ (- ${beforeA} ${sum(mine.map((p) => `(ite (= d${p.i} ${j}) 0 ${ui(p)})`))}) ${sum(others.map((p) => `(ite (= d${p.i} ${j}) ${ui(p)} 0)`))}))`);
      L.push(`(define-fun dv${j} () Int (- ${sum(others.map((p) => `(ite (= d${p.i} ${j}) ${p.v} 0)`))} ${sum(mine.map((p) => `(ite (= d${p.i} ${j}) 0 ${p.v})`))}))`);
      const ap1 = `(> afterA${j} ${S.apron1})`, ap2 = `(> afterA${j} ${S.apron2})`;
      // cap room covers everyone but minimum contracts, which can use the minimum exception
      L.push(`(define-fun inR${j} () Int ${sum(others.filter((p) => !p.ref.min).map((p) => `(ite (= d${p.i} ${j}) ${p.ts} 0)`))})`);
      const room = `(<= (+ (- ${before} out${j}) inR${j}) ${S.cap + E.ROOM_CUSHION})`;
      L.push(`(assert (<= out${j} ${Math.min(before, beforeA)})) ; can't send more than its payroll`);
      if (closed.has(team)) L.push(`(assert (= in${j} 0)) ; season not over: can't trade after the deadline`);
      const tmle = E.usedTaxpayerMLE(team);
      for (let k = 0; k < G; k++) {
        const og = (p) => `(and (not (= d${p.i} ${j})) (= g${p.i} ${k}))`, ig = (p) => `(and (= d${p.i} ${j}) (= h${p.i} ${k}))`;
        L.push(`(define-fun o${j}_${k} () Int ${sum(mine.map((p) => `(ite ${og(p)} ${p.s} 0)`))})`);
        L.push(`(define-fun no${j}_${k} () Int ${sum(mine.map((p) => `(ite ${og(p)} 1 0)`))})`);
        L.push(`(define-fun i${j}_${k} () Int ${sum(others.map((p) => `(ite ${ig(p)} ${p.ts} 0)`))})`); // trade salary (poison pill)
        L.push(`(define-fun ni${j}_${k} () Int ${sum(others.map((p) => `(ite ${ig(p)} 1 0)`))})`);
        const tier = `(or (and (<= i${j}_${k} (+ (* 2 o${j}_${k}) 250000)) (<= i${j}_${k} (+ o${j}_${k} ${E.TPE_BUFFER}))) (<= (* 4 i${j}_${k}) (+ (* 5 o${j}_${k}) 1000000)))`;
        const below = tmle ? `(<= i${j}_${k} (+ o${j}_${k} 250000))` : tier;   // taxpayer-MLE teams: no expanded matching
        const fits = `(and (>= no${j}_${k} 1) (ite ${ap1} (<= i${j}_${k} o${j}_${k}) ${below}))`;
        const noagg = mine.filter((p) => p.noagg).map(og);
        const nms = sum(mine.filter((p) => p.ref.ms || p.ref.min).map((p) => `(ite ${og(p)} 1 0)`));
        const limits = [`(not ${ap2})`];
        if (noagg.length) limits.push(`(not (or false ${noagg.join(" ")}))`);
        if (minRule) limits.push(`(not (and (>= no${j}_${k} 3) (< ni${j}_${k} no${j}_${k}) (>= ${nms} 2)))`);
        L.push(`(assert (or ${room} (= ni${j}_${k} 0) (and ${fits} (or (<= no${j}_${k} 1) (and ${limits.join(" ")}))))) ; group ${k}`);
      }
      TP[j].forEach((t, x) => {
        const tin = sum(others.map((p) => `(ite (and (= d${p.i} ${j}) (= h${p.i} ${G + x})) ${p.ts} 0)`));
        const cap = E.lineVal(t.line);
        L.push(`(assert (or ${room} (= ${tin} 0) (and (<= ${tin} (ite ${ap1} ${t.amount} ${t.amount + 250000}))${cap ? ` (<= afterA${j} ${cap})` : ""}))) ; exception from ${t.from.replace(/[;\n]/g, " ")}`);
      });
      const line = E.hardCapLine(team);
      // like the engine, the hard cap binds teams that take part: one already over its line
      // (stale books) must not make every deal impossible for the others
      if (line) L.push(`(assert (or (and (= out${j} 0) (= in${j} 0)) (<= afterA${j} ${line}))) ; hard cap`);
    });
    L.push(`(define-fun moved () Int ${sum(P.map((p) => `(ite (= d${p.i} ${p.own}) 0 1)`))})`);
    L.push(`(assert (<= moved ${maxMoves}))`);
    L.push(`(declare-const worst Int) (assert (>= worst 0))`);
    K.forEach((team, j) => { if (j) L.push(`(assert (>= worst (- dv${j}))) ; worst ≥ ${team}'s loss`); });
    // fairest mode bounds every team, the acquirer included
    L.push(`(declare-const worstAll Int) (assert (>= worstAll worst)) (assert (>= worstAll (- dv0)))`);
    const vars = P.map((p) => "d" + p.i).concat(K.map((_, j) => "dv" + j));
    return { base: L.join("\n"), vars, K, P };
  }

  function parse(output, model) {
    const status = output.trim().split(/\s+/)[0];
    if (status !== "sat") return { status };
    const val = {};
    // values print as 3 or (- 3)
    for (const m of output.matchAll(/\((d\d+|dv\d+)\s+(\(-\s*\d+\)|-?\d+)\)/g)) val[m[1]] = parseInt(m[2].replace(/[()\s]/g, ""), 10);
    const moves = model.P.filter((p) => val["d" + p.i] !== undefined && val["d" + p.i] !== p.own)
      .map((p) => ({ p, from: model.K[p.own], to: model.K[val["d" + p.i]] }));
    const dv = model.K.map((_, j) => val["dv" + j] || 0);
    const worst = Math.max(0, ...dv.slice(1).map((x) => -x));
    const worstAll = Math.max(0, ...dv.map((x) => -x));
    return { status, moves, dv, worst, worstAll };
  }

  /* run a deal search; evalFn(text) -> Promise<string> on ONE persistent z3 context */
  async function runDeal(evalFn, args, onProgress = () => {}) {
    const model = buildDeal(args);
    const get = `(get-value (${model.vars.join(" ")}))`;
    await evalFn(model.base);
    const log = [];
    // Every model is re-checked by the engine and must contain every target. One that fails is
    // excluded for good and the question is asked again, so a mismatch between the two encodings
    // can't hide the real answer (it would be a bug; the count is reported).
    let rejected = 0;
    const want = new Set(args.targets.map((t) => t.team + "|" + t.player));
    const ask = async (extra, label) => {
      for (let tries = 0; ; tries++) {
        const t0 = Date.now();
        const out = await evalFn(`(push)\n${extra}\n(check-sat)\n${get}\n(pop)`);
        const r = parse(out, model);
        log.push({ label, status: r.status, ms: Date.now() - t0 });
        onProgress(label + " → " + r.status);
        if (r.status !== "sat") return r;
        const got = new Set(r.moves.filter((m) => m.to === model.K[0]).map((m) => m.p.team + "|" + m.p.player));
        // the return filter is in the encoding; checked again here like everything else
        const back = r.moves.filter((m) => m.to === model.K[0] && !m.p.target).map((m) => m.p.ref);
        if (verifyDeal(r.moves, model.K).legal && [...want].every((k) => got.has(k)) && root.ENG.retDealOk(back, args.ret)) return r;
        rejected++;
        if (tries >= 20) return { status: "unknown" };
        await evalFn(`(assert (not (and ${model.P.map((p) => `(= d${p.i} ${r.moves.find((m) => m.p === p) ? model.K.indexOf(r.moves.find((m) => m.p === p).to) : p.own})`).join(" ")})))`);
      }
    };
    let best = null, proven = true;
    if ((args.mode || "fairest") === "fairest") {
      best = await ask("", "is any legal deal possible?");
      if (best.status !== "sat") return { model, log, status: best.status, proven: best.status === "unsat" };
      let lo = 0, hi = best.worstAll;
      for (let step = 0; step < 16 && hi - lo > 10; step++) {         // ±0.1 wins; stops as soon as it closes
        const mid = Math.floor((lo + hi) / 2);
        const r = await ask(`(assert (<= worstAll ${mid}))`, `can every team lose ≤ ${(mid / C).toFixed(2)} wins?`);
        if (r.status === "sat") { best = r; hi = r.worstAll; }
        else if (r.status === "unsat") lo = mid + 1;      // only a proof moves the lower bound
        else { proven = false; break; }                   // a timeout proves nothing: stop here
      }
      // "proven" only if every step was answered and the search closed: no deal has every team
      // losing less than `lo` centi-wins, and this one reaches `hi`. The gap is at most 0.1 wins
      // when proven; values are rounded to 0.01 wins for the solver.
      if (hi - lo > 10) proven = false;
      const polish = await ask(`(assert (<= worstAll ${hi}))\n(maximize dv0)\n(minimize moved)`, "polish: best for you at that fairness");
      if (polish.status === "sat") best = polish;
      // explicit check that nothing at this fairness is better for you (don't trust the optimiser's word)
      const gainProven = await confirmBest(ask, best, `(assert (<= worstAll ${hi}))`, (b) => { best = b; }, evalFn, args);
      const alts = await alternatives(ask, model, best, `(assert (<= worstAll ${hi + 50}))`, args.alts ?? 3);
      return { model, log, status: "sat", proven, gainProven, deal: best, bound: hi, floor: lo, gap: hi - lo, alts, rejected };
    }
    const tau = Math.round((args.tau ?? 1) * C);
    let r = await ask(`(assert (<= worst ${tau}))\n(maximize dv0)\n(minimize moved)`, `best for you with others losing ≤ ${(tau / C).toFixed(2)} wins`);
    if (r.status === "sat") proven = await confirmBest(ask, r, `(assert (<= worst ${tau}))`, (b) => { r = b; }, evalFn, args);
    if (r.status !== "sat") {
      const f = await ask(`(assert (<= worst ${tau}))`, "fallback: any deal within that fairness");
      if (f.status !== "sat") return { model, log, status: f.status, proven: f.status === "unsat" };
      r = f; proven = false;
    }
    return { model, log, status: "sat", proven, deal: r };
  }

  /* Independent optimality check: ask for a deal strictly better for the acquirer (dv0) under the
     same bound. unsat proves the incumbent optimal; sat means the optimiser stopped short, so take
     the better deal and ask again (a few times); anything else is unproven. */
  async function confirmBest(ask, incumbent, bound, adopt, evalFn, args = {}) {
    // a proof of "nothing better" is usually the hardest query of a search and is asked once,
    // so it gets a longer time limit than the search steps (default 15s vs 4s)
    await evalFn(`(set-option :timeout ${args.proveTimeoutMs ?? 15000})`);
    try {
      let cur = incumbent;
      for (let k = 0; k < 5; k++) {
        const v = cur.dv[0];
        const r = await ask(`${bound}\n(assert (> dv0 ${v}))`, `is any deal better for you than ${(v / C).toFixed(2)} wins?`);
        if (r.status === "unsat") return true;
        if (r.status !== "sat") return false;
        cur = r; adopt(r);
      }
      return false;
    } finally {
      await evalFn(`(set-option :timeout ${args.stepTimeoutMs ?? 4000})`);
    }
  }

  /* verify with the engine; returns {legal, findings, sides, delta} */

  /* Different deals, not near-copies: each alternative keeps the most valuable
     non-target player of every earlier deal where he is, then asks z3 again
     within the same fairness (+0.5 wins of slack). */
  async function alternatives(ask, model, first, bound, n) {
    const E = window.ENG, alts = [], blocked = [];
    let last = first;
    for (let k = 0; k < n && last; k++) {
      const key = last.moves.filter((m) => !m.p.target).sort((x, y) => E.valOf(y.p.ref) - E.valOf(x.p.ref))[0];
      if (!key) break;
      blocked.push(key.p);
      const r = await ask(`${bound}\n${blocked.map((p) => `(assert (= d${p.i} ${p.own}))`).join("\n")}`,
        `another deal without moving ${blocked.map((p) => p.player).join(", ")}?`);
      if (r.status !== "sat") break;
      alts.push({ deal: r, without: blocked.map((p) => p.player) });
      last = r;
    }
    return alts;
  }

  function verifyDeal(moves, K) {
    const E = root.ENG;
    const sides = K.map((team) => ({
      abbr: team,
      outgoing: moves.filter((m) => m.from === team).map((m) => m.p.ref),
      incoming: moves.filter((m) => m.to === team).map((m) => m.p.ref),
    })).filter((s) => s.outgoing.length || s.incoming.length);
    const r = E.validateTrade(sides);
    const delta = {};
    K.forEach((team) => {
      delta[team] = moves.filter((m) => m.to === team).reduce((a, m) => a + E.valOf(m.p.ref), 0) -
                    moves.filter((m) => m.from === team).reduce((a, m) => a + E.valOf(m.p.ref), 0);
    });
    return { legal: r.legal, findings: r.findings, sides, delta };
  }

  const api = { buildDeal, runDeal, verifyDeal, parse };
  root.SMT = api;
  if (typeof module !== "undefined") module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
