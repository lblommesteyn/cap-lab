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

   Modes (every step is a plain sat/unsat question on one incremental context; no z3 optimiser)
     fairest. First ask for a near-even deal (every team within 0.1 wins) with 1, 2, 3, 4 players
               moving: small move counts are quick questions either way. Otherwise binary-search the
               smallest W such that no team loses more than W wins (each step tries a compact deal
               first). Then, within 0.1 wins of the proven floor: the fewest players moving (k = 1, 2,
               ... until one is sat), then the acquirer's best gain with that many moves.
     best   . Maximise the acquirer's gain subject to every other team losing at most `tau` wins
               (ask for anything better until unsat), then the fewest players moving at that gain.
   Every result is re-verified by engine.validateTrade before it is shown, and
   a search that hit a timeout is reported as "best found", never "optimal". */
(function (root) {
  const C = 100; // values in centi-wins (integers)
  const TOL = 10; // the fairness search's precision: 0.1 wins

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
    // Implied facts the solver can't see for itself (they speed up its proofs, never change the answer):
    // wins and salary only change hands, so every team's wins changes add up to zero, and so does salary
    L.push(`(assert (= ${sum(K.map((_, j) => "dv" + j))} 0)) ; wins only change hands (implied)`);
    L.push(`(assert (= ${sum(K.map((_, j) => "in" + j))} ${sum(K.map((_, j) => "out" + j))})) ; salary only changes hands (implied)`);
    L.push(`(declare-const worst Int) (assert (>= worst 0))`);
    K.forEach((team, j) => { if (j) L.push(`(assert (>= worst (- dv${j}))) ; worst ≥ ${team}'s loss`); });
    // fairest mode bounds every team, the acquirer included
    L.push(`(declare-const worstAll Int) (assert (>= worstAll worst)) (assert (>= worstAll (- dv0)))`);
    const vars = P.map((p) => "d" + p.i).concat(K.map((_, j) => "dv" + j));
    // "at most k players move" as a cardinality constraint, for the fewest-moves search
    const atMost = (k) => `(assert ((_ at-most ${k}) ${P.map((p) => `(not (= d${p.i} ${p.own}))`).join(" ") || "false"}))`;
    return { base: L.join("\n"), vars, K, P, atMost };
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
    const maxK = args.maxMoves ?? 8, minK = Math.min(maxK, Math.max(1, want.size));
    const PROBE = Math.min(4, maxK - 1);                 // "few moves" probes go up to this many players
    // a soft time budget for the optional steps (the binary search's last steps, the acquirer's gain,
    // alternatives): past it they stop, and whatever they would have proved is reported as unproven
    const t0 = Date.now(), budget = args.budgetMs ?? 12000, late = () => Date.now() - t0 > budget;
    const longer = async (f) => {
      await evalFn(`(set-option :timeout ${args.proveTimeoutMs ?? 15000})`);
      try { return await f(); } finally { await evalFn(`(set-option :timeout ${args.stepTimeoutMs ?? 4000})`); }
    };
    // Proofs found so far: noDeal[k] = the largest bound under which "at most k players move" is unsat.
    // An unsat at (k, b) also settles every smaller k and every smaller b, so it is never asked twice.
    const noDeal = {};
    const settled = (f, k, b) => (noDeal[f] || []).some((x, kk) => kk >= k && x >= b);
    const proved = (f, k, b) => { const a = (noDeal[f] ||= []); a[k] = Math.max(a[k] ?? -1, b); };
    const fewMoves = (k) => (k >= maxK ? "" : "\n" + model.atMost(k));
    // Is there a deal under `bound` (a constraint on `field`, at most `b`) with at most k players moving,
    // for k = from..to? Small k are quick questions either way (few players to choose from), so this
    // finds compact deals fast. Returns the first sat, and whether every smaller k was proved unsat.
    const ladder = async (field, b, from, to, label, extra = "") => {
      let all = true;
      for (let k = from; k <= to; k++) {
        if (settled(field, k, b)) continue;
        const r = await ask(`${extra}(assert (<= ${field} ${b}))${fewMoves(k)}`, `${label}${k < maxK ? `, with at most ${k} players moving` : ""}?`);
        if (r.status === "sat") return { r, proven: all };
        if (r.status === "unsat") proved(field, k, b);
        else all = false;                               // a timeout proves nothing: try the next k
      }
      return { r: null, proven: all };
    };
    // Best for the acquirer: ask for anything strictly better until z3 proves there's nothing (unsat).
    // Sat answers are usually quick and few; it stops unproven on a timeout or once the time budget is spent.
    const maxGain = async (bound, cur, ub, label) => {
      while (cur.dv[0] < ub) {
        if (late()) return { deal: cur, proven: false };
        const r = await ask(`${bound}\n(assert (> dv0 ${cur.dv[0]}))`, `${label}is any deal better for you than ${(cur.dv[0] / C).toFixed(2)} wins?`);
        if (r.status === "sat") cur = r;
        else return { deal: cur, proven: r.status === "unsat" };
      }
      return { deal: cur, proven: true };              // at the ceiling: nothing can be better
    };
    let best = null, proven = true;
    if ((args.mode || "fairest") === "fairest") {
      const evenQ = (b) => `can every team lose ≤ ${(b / C).toFixed(2)} wins`;
      // 1. A near-even deal (every team within 0.1 wins) with few moves usually exists and is quick to find.
      let lo = 0, hi = Infinity, few = null;
      const near = await ladder("worstAll", TOL, minK, PROBE, evenQ(TOL));
      if (near.r) { best = near.r; hi = best.worstAll; few = near; }
      else {
        // 2. otherwise any deal at all: a compact one first, then the full question (unsat here proves none exists)
        best = (await ladder("worstAll", 1e9, PROBE, PROBE, "is any legal deal possible")).r;
        if (!best) {
          // with nothing to show yet, this question gets the longer time limit
          best = await longer(() => ask("", "is any legal deal possible?"));
          if (best.status !== "sat") return { model, log, status: best.status, proven: best.status === "unsat" };
        }
        hi = best.worstAll;
      }
      // 3. binary search for the most even: each step tries a compact deal first, then the full question.
      // Only an unsat (a proof) raises the floor `lo`; a timeout just steers the next question higher.
      // Past the time budget it stops and says "best found" (unless the search had already closed).
      for (let step = 0, soft = lo; step < 16 && hi - Math.max(lo, soft) > TOL && !late(); step++) {
        const mid = Math.floor((Math.max(lo, soft) + hi) / 2);
        const probe = await ladder("worstAll", mid, PROBE, PROBE, evenQ(mid));
        let r = probe.r;
        // a compact probe that timed out means the full question would too, most likely: go higher
        if (!r && !probe.proven) { soft = mid + 1; continue; }
        if (!r) r = await ask(`(assert (<= worstAll ${mid}))`, evenQ(mid) + "?");
        if (r.status === "sat") { best = r; hi = r.worstAll; }
        else if (r.status === "unsat") { lo = mid + 1; proved("worstAll", maxK, mid); }
        else soft = mid + 1;
      }
      // "proven" only if the search closed on proofs: no deal has every team losing less than `lo`
      // centi-wins (every raise of `lo` was an unsat), and one reaches `hi`. Values are rounded to 0.01 wins.
      if (hi - lo > TOL) proven = false;
      // 4. The polish works within the search's own precision: any deal whose worst loss is within 0.1
      // wins of the proven floor is "most even" as far as the search can promise. In that band it finds
      // the fewest players moving, then the best deal for the acquirer with that many moves.
      const bound = proven ? Math.max(hi, lo + TOL) : hi, B = `(assert (<= worstAll ${bound}))`;
      if (!few || bound !== TOL || !few.proven) {
        const f = await ladder("worstAll", bound, minK, best.moves.length - 1, evenQ(bound));
        few = { r: f.r || best, proven: f.proven };
      }
      best = few.r;
      const gain = await maxGain(`${B}${fewMoves(best.moves.length)}`, best, (model.K.length - 1) * bound, `with ${best.moves.length} moves, `);
      best = gain.deal;
      const alts = await alternatives(ask, model, best, [`(assert (<= worstAll ${bound + 50}))${fewMoves(best.moves.length + 1)}`, `(assert (<= worstAll ${bound + 50}))`], args.alts ?? 3, late);
      return { model, log, status: "sat", proven, gainProven: few.proven && gain.proven, movesProven: few.proven, deal: best, bound, floor: lo, gap: bound - lo, alts, rejected };
    }
    const tau = Math.round((args.tau ?? 1) * C), B = `(assert (<= worst ${tau}))`;
    const r = await ask(B, `any deal with others losing ≤ ${(tau / C).toFixed(2)} wins?`);
    if (r.status !== "sat") return { model, log, status: r.status, proven: r.status === "unsat" };
    // every other team loses at most tau and wins only change hands: the acquirer gains at most (n-1)·tau
    // (with no move limit the last "nothing better" proof is the hardest question: it gets the longer limit)
    const gain = await longer(() => maxGain(B, r, (model.K.length - 1) * tau, ""));
    // then the fewest players moving that still give the acquirer that much
    const f = await ladder(`(- ${gain.deal.dv[0]} dv0)`, 0, minK, gain.deal.moves.length - 1, "as good for you", B + "\n");
    return { model, log, status: "sat", proven: gain.proven, movesProven: f.proven, deal: f.r || gain.deal };
  }

  /* Different deals, not near-copies: each alternative keeps the most valuable
     non-target player of every earlier deal where he is, then asks z3 again
     within the same fairness (+0.5 wins of slack). */
  async function alternatives(ask, model, first, bounds, n, late = () => false) {
    const E = window.ENG, alts = [], blocked = [];
    let last = first;
    for (let k = 0; k < n && last && !late(); k++) {
      const key = last.moves.filter((m) => !m.p.target).sort((x, y) => E.valOf(y.p.ref) - E.valOf(x.p.ref))[0];
      if (!key) break;
      blocked.push(key.p);
      // a compact deal first (at most one move more than the main one), any size if there's none
      let r = null;
      for (const bound of bounds) {
        r = await ask(`${bound}\n${blocked.map((p) => `(assert (= d${p.i} ${p.own}))`).join("\n")}`,
          `another deal without moving ${blocked.map((p) => p.player).join(", ")}?`);
        if (r.status !== "unsat") break;                 // only "none that compact" is worth a second question
      }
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
