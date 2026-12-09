/* Deal builder as an SMT problem (SMT-LIB 2 text, solved by z3).

   Teams K = acquirer + the targets' teams + extra teams the user lets in.
   Every tradable player on those teams gets a destination variable d_i ∈ K,
   so players can flow in ANY direction. The search space is |K|^n
   (e.g. 4 teams × 55 players ≈ 4^55), far beyond enumeration.

   Per-team constraints mirror engine.js: cap-room absorption, tiered / 100%
   matching, second-apron aggregation ban, hard-cap line, no-aggregation for
   recently traded players. Value: rest-of-season wins from Cap Lab APM + BPM (floored at 0).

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

  function buildDeal({ acq, targets, extraTeams = [], maxMoves = 8, protect = [], keep = [], stepTimeoutMs = 4000 }) {
    const E = root.ENG, R = root.ROSTERS, S = E.S;
    const sources = [...new Set(targets.map((t) => t.team))];
    const K = [acq, ...sources, ...extraTeams.filter((t) => t !== acq && !sources.includes(t))];
    const targetKeys = new Set(targets.map((t) => t.team + "|" + t.player));
    const protectSet = new Set(protect), keepSet = new Set(keep);

    const P = [];
    K.forEach((team, j) => R[team].forEach((p) => {
      const r = E.restrictionFor(team, p.player);
      if (r && r.kind === "ban") return;                            // can't be traded today
      P.push({ i: P.length, team, own: j, player: p.player, s: Math.round(p.salary),
               v: Math.round(E.valOf(p) * C), noagg: !!(r && r.kind === "noagg"), ref: p,
               target: targetKeys.has(team + "|" + p.player), protect: (team === acq && protectSet.has(p.player)) || keepSet.has(team + "|" + p.player) });
    }));

    const L = [];
    const sum = (ts) => (ts.length ? (ts.length === 1 ? ts[0] : `(+ ${ts.join(" ")})`) : "0");
    L.push(`; Cap Lab deal builder: ${acq} acquires ${targets.map((t) => t.player).join(", ")}`);
    L.push(`; teams: ${K.map((t, j) => `${j}=${t}`).join(" ")} · ${P.length} tradable players · ≤${maxMoves} moves · values in centi-wins`);
    L.push(`(set-option :timeout ${stepTimeoutMs})`);
    P.forEach((p) => {
      L.push(`(declare-const d${p.i} Int) ; ${p.player}, ${p.team}, $${(p.s / 1e6).toFixed(1)}M, ${(p.v / C).toFixed(2)} wins`);
      L.push(`(assert (and (>= d${p.i} 0) (<= d${p.i} ${K.length - 1})))`);
      if (p.target) L.push(`(assert (= d${p.i} 0)) ; target → ${acq}`);
      else if (p.protect) L.push(`(assert (= d${p.i} ${p.own})) ; kept by ${p.team}`);
    });
    K.forEach((team, j) => {
      const mine = P.filter((p) => p.own === j), others = P.filter((p) => p.own !== j);
      const before = Math.round(E.teamSalary(team));
      L.push(`; ---------- ${team} (${j}) ----------`);
      L.push(`(define-fun out${j} () Int ${sum(mine.map((p) => `(ite (= d${p.i} ${j}) 0 ${p.s})`))})`);
      L.push(`(define-fun in${j} () Int ${sum(others.map((p) => `(ite (= d${p.i} ${j}) ${p.s} 0)`))})`);
      // salary that has to be matched: minimum contracts come in under the minimum-salary exception
      L.push(`(define-fun inm${j} () Int ${sum(others.filter((p) => !p.ref.min).map((p) => `(ite (= d${p.i} ${j}) ${p.s} 0)`))})`);
      L.push(`(define-fun nout${j} () Int ${sum(mine.map((p) => `(ite (= d${p.i} ${j}) 0 1)`))})`);
      L.push(`(define-fun after${j} () Int (+ (- ${before} out${j}) in${j}))`);
      L.push(`(define-fun dv${j} () Int (- ${sum(others.map((p) => `(ite (= d${p.i} ${j}) ${p.v} 0)`))} ${sum(mine.map((p) => `(ite (= d${p.i} ${j}) 0 ${p.v})`))}))`);
      const ap1 = before > S.apron1 ? "true" : `(> after${j} ${S.apron1})`;
      const ap2 = `(> after${j} ${S.apron2})`;   // aggregation ban applies to the post-trade salary
      // greater of (lesser of 200% + $250K and out + buffer) and 125% + $250K, as one disjunction
      const tier = `(or (and (<= inm${j} (+ (* 2 out${j}) 250000)) (<= inm${j} (+ out${j} ${E.TPE_BUFFER})))` +
        ` (<= (* 4 inm${j}) (+ (* 5 out${j}) 1000000)))`;
      L.push(`(assert (or (<= after${j} ${S.cap + E.ROOM_CUSHION}) (ite ${ap1} (<= inm${j} out${j}) ${tier}))) ; salary matching`);
      L.push(`(assert (=> ${ap2} (<= nout${j} 1))) ; 2nd-apron aggregation ban`);
      const line = E.hardCapLine(team);
      if (line) L.push(`(assert (<= after${j} ${line})) ; hard cap`);
    });
    P.filter((p) => p.noagg).forEach((p) =>
      L.push(`(assert (=> (not (= d${p.i} ${p.own})) (<= nout${p.own} 1))) ; ${p.player}: no aggregation yet`));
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
    const ask = async (extra, label) => {
      const t0 = Date.now();
      const out = await evalFn(`(push)\n${extra}\n(check-sat)\n${get}\n(pop)`);
      const r = parse(out, model);
      log.push({ label, status: r.status, ms: Date.now() - t0 });
      onProgress(label + " → " + r.status);
      return r;
    };
    let best = null, proven = true;
    if ((args.mode || "fairest") === "fairest") {
      best = await ask("", "is any legal deal possible?");
      if (best.status !== "sat") return { model, log, status: best.status, proven: best.status === "unsat" };
      let lo = 0, hi = best.worstAll;
      for (let step = 0; step < 8 && hi - lo > 10; step++) {          // ±0.1 wins
        const mid = Math.floor((lo + hi) / 2);
        const r = await ask(`(assert (<= worstAll ${mid}))`, `can every team lose ≤ ${(mid / C).toFixed(2)} wins?`);
        if (r.status === "sat") { best = r; hi = r.worstAll; }
        else { if (r.status !== "unsat") proven = false; lo = mid + 1; }
      }
      const polish = await ask(`(assert (<= worstAll ${hi}))\n(maximize dv0)\n(minimize moved)`, "polish: best for you at that fairness");
      if (polish.status === "sat") best = polish;
      const alts = await alternatives(ask, model, best, `(assert (<= worstAll ${hi + 50}))`, args.alts ?? 3);
      return { model, log, status: "sat", proven, deal: best, bound: hi, floor: lo, alts };
    }
    const tau = Math.round((args.tau ?? 1) * C);
    let r = await ask(`(assert (<= worst ${tau}))\n(maximize dv0)\n(minimize moved)`, `best for you with others losing ≤ ${(tau / C).toFixed(2)} wins`);
    if (r.status !== "sat") {
      const f = await ask(`(assert (<= worst ${tau}))`, "fallback: any deal within that fairness");
      if (f.status !== "sat") return { model, log, status: f.status, proven: f.status === "unsat" };
      r = f; proven = false;
    }
    return { model, log, status: "sat", proven, deal: r };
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
