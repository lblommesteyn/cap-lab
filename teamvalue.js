/* Team-specific trade value: a prototype of docs/TEAM_VALUE.md (phase 3, fixed rule-based weights).
   Needs data.js (ROSTERS, FUTURE, PICKS, STANDINGS), engine.js, picks.js and multiyear.js.

   Every team is scored on the same dimensions, each a change the trade causes for that team in
   wins-equivalent units (WE: one win above replacement). Each team weights them by what it is
   trying to do (its mode), inferred from its situation and editable. A team says yes when its
   weighted sum is >= 0. Everything here is an estimate, not a rule. */
(function () {
  "use strict";
  const E = window.ENG, MY = window.MY, PE = window.PICKS_ENG;

  /* ---- assumptions (editable on the page) ---------------------------------------------------
     titleWE / playoffWE: what a championship and a playoff berth are worth in wins (Cap Lab
     assumptions, not fitted). recK: games of .500 the record is shrunk toward. blend: share of a
     team's strength taken from its roster value (the rest from its record). sd: spread of true
     strength around that estimate (win% per game). tools: value of being under each apron (WE).
     roomShare / expShare: share of market value a dollar of cap room / expiring salary is worth. */
  const A = { titleWE: 30, playoffWE: 4, recK: 25, blend: 0.5, sd: 0.035, nsim: 4000,
    tools: { apron2: 4, apron1: 2 }, roomShare: 0.5, expShare: 0.1,
    flipShare: 0.5, deadline: "2027-02-11", seasonEnd: "2027-04-12", history: 1,
    // per-dimension scale, fitted to real trades by tools/fit_value_weights.js (1 = the guesses above)
    mult: { now: 1, odds: 1, future: 1, picks: 1, money: 1, tools: 1, flex: 1, resale: 1 }, fitted: 0 };
  const GUESS = { titleWE: A.titleWE, playoffWE: A.playoffWE };
  /* fitted weights (window.VALUE_WEIGHTS, from sources/team_value_weights_2026-27.json): title and
     playoff worth, and a scale per dimension. useFit(false) goes back to the guesses. */
  function useFit(on) {
    const F = window.VALUE_WEIGHTS;
    if (on && F) { A.titleWE = F.titleWE; A.playoffWE = F.playoffWE; A.mult = { ...A.mult, ...F.mult }; A.fitted = 1; }
    else { A.titleWE = GUESS.titleWE; A.playoffWE = GUESS.playoffWE; for (const k of Object.keys(A.mult)) A.mult[k] = 1; A.fitted = 0; }
  }

  const DIMS = [
    { k: "now", name: "Wins this season", unit: "wins", built: true },
    { k: "odds", name: "Playoff and title odds", unit: "odds", built: true },
    { k: "future", name: "Future on-court value", unit: "wins, later seasons", built: true },
    { k: "picks", name: "Draft capital", unit: "pick value", built: true },
    { k: "money", name: "Money", unit: "salary + tax", built: true },
    { k: "tools", name: "Access to tools", unit: "apron lines", built: true },
    { k: "flex", name: "Flexibility", unit: "cap room, expiring salary", built: true },
    { k: "resale", name: "Resale (flip)", unit: "what a buyer would give", built: true },
    { k: "fit", name: "Fit", unit: "minutes", built: false },
    { k: "risk", name: "Risk", unit: "spread", built: false },
    { k: "context", name: "Context", unit: "reporting", built: false },
  ];
  const BUILT = DIMS.filter((d) => d.built).map((d) => d.k);

  /* ---- modes: weights by dimension, and how far ahead the team looks ------------------------
     disc: weight on each later season's wins (season i counts disc^i). */
  const MODES = {
    contend: { label: "Contend", w: { now: 1, odds: 1, future: 1, picks: 0.5, money: 0.4, tools: 1, flex: 0.3, resale: 1 }, disc: 0.7,
      blurb: "wins now matter most, title odds above all; picks and money are currency" },
    push: { label: "Push", w: { now: 1, odds: 1, future: 1, picks: 0.8, money: 0.7, tools: 0.7, flex: 0.6, resale: 1 }, disc: 0.8,
      blurb: "on the playoff line: wins that move the odds matter, but not at any price" },
    retool: { label: "Retool", w: { now: 0.4, odds: 0.5, future: 1, picks: 1, money: 1, tools: 0.4, flex: 1, resale: 1 }, disc: 0.9,
      blurb: "not winning this year, no lottery payoff either: values the next core and flexibility" },
    rebuild: { label: "Rebuild", w: { now: 0.1, odds: 0.2, future: 1, picks: 1.2, money: 1, tools: 0.2, flex: 1, resale: 1 }, disc: 1,
      blurb: "owns its pick: losing helps, so picks, young players and room matter most" },
  };

  /* ---- helpers ------------------------------------------------------------------------------ */
  const ST = () => (window.STANDINGS && window.STANDINGS.teams) || {};
  const teams = () => Object.keys(window.ROSTERS).sort();
  const roster = (t) => (Object.hasOwn(window.ROSTERS, t) ? window.ROSTERS[t] : []);
  const sum = (a, f) => a.reduce((x, y, i) => x + f(y, i), 0);
  function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  function gauss(u) { let a = 0; while (!a) a = u(); return Math.sqrt(-2 * Math.log(a)) * Math.cos(2 * Math.PI * u()); }
  const log5 = (a, b) => (a * (1 - b)) / (a * (1 - b) + b * (1 - a));
  const series = (p) => { let s = 0; const C = [1, 4, 10, 20]; for (let k = 0; k < 4; k++) s += C[k] * p ** 4 * (1 - p) ** k; return s; };

  /* Market price of a win, from the league's own payroll: salary above the minimum divided by
     full-season wins above replacement, over every rated player with minutes. */
  let _perWin = null;
  function perWin() {
    if (_perWin) return _perWin;
    const F = window.FUTURE || { mpg: {} }, MIN = 2.3e6;
    let pay = 0, w = 0;
    for (const t of teams()) for (const p of roster(t)) {
      const mpg = F.mpg[t + "|" + p.player];
      if (typeof p.r !== "number" || typeof mpg !== "number") continue;
      pay += Math.max(0, p.salary - MIN);
      w += Math.max(0, (p.r + 2) * (mpg / 48) * 2.7) * (typeof p.a === "number" ? p.a : 0.85);
    }
    return (_perWin = w > 0 ? pay / w : 5e6);
  }

  /* ---- team strength ------------------------------------------------------------------------
     Per-game win probability for the rest of the season: half roster value (sum of rest-of-season
     wins above replacement, on top of a replacement rate set so the league averages .500) and half
     record (shrunk toward .500 by recK games), re-centred on .500. A trade moves the roster half:
     +1 win above replacement adds 1/games-left to the win probability. */
  /* Caches. Everything below depends on the world (rosters, picks, payroll, standings, as-of date)
     and the assumptions, never on the weights, so each world keeps its own: the base, the base
     season, profiles, histories and each trade's effects. Moving a weight only re-adds numbers. */
  let C = { prof: new Map(), hist: new Map(), deltas: new Map() };
  let WC = new WeakMap();
  const aKey = () => JSON.stringify([A.titleWE, A.playoffWE, A.recK, A.blend, A.sd, A.nsim, A.tools, A.roomShare, A.expShare, A.flipShare, A.history]);
  function base() {
    const _base = C.base;
    if (_base && _base.src === window.ROSTERS && _base.key === A.recK + "|" + A.blend) return _base;
    const T = teams(), S = ST();
    const rec = {}, left = {}, war = {}, conf = {};
    for (const t of T) {
      const s = S[t] || { w: 0, l: 0, conf: "E" };
      rec[t] = { w: s.w, l: s.l };
      left[t] = Math.max(1, 82 - s.w - s.l);
      conf[t] = s.conf;
      war[t] = sum(roster(t), E.valOf);
    }
    const L = sum(T, (t) => left[t]), W = sum(T, (t) => war[t]);
    const r0 = (L / 2 - W) / L;
    const p = {};
    for (const t of T) {
      const q = r0 + war[t] / left[t];
      const g = rec[t].w + rec[t].l, rp = (rec[t].w + A.recK / 2) / (g + A.recK);
      p[t] = A.blend * q + (1 - A.blend) * rp;
    }
    const m = sum(T, (t) => p[t]) / T.length;
    for (const t of T) p[t] = Math.min(0.85, Math.max(0.15, p[t] + 0.5 - m));
    return (C.base = { src: window.ROSTERS, key: A.recK + "|" + A.blend, T, rec, left, war, conf, r0, p });
  }

  /* 2027 firsts: who gets each team's pick, given where it lands. Protected picks stay with the
     original team inside the protection. Swaps and conditional picks are left with the listed
     holder (a simplification: the swap's other side is not modelled). */
  function firsts2027() {
    const out = {};
    for (const s of (window.PICKS ? window.PICKS.picks : [])) {
      if (s.y !== 2027 || s.r !== 1) continue;
      const pr = s.kind === "prot" && s.prot ? s.prot : null;
      out[s.orig] = { holder: s.holder, kind: s.kind, lo: pr ? pr.lo : 0, hi: pr ? pr.hi : 0 };
    }
    return out;
  }
  const ownerOf = (F1, orig, slot) => { const f = F1[orig]; if (!f) return orig; return f.hi && slot >= f.lo && slot <= f.hi ? orig : f.holder; };

  /* ---- season simulation --------------------------------------------------------------------
     Common random numbers: every call draws the same sequence, so the difference between two
     calls is the trade, not the dice. Each sim: a true strength per team (estimate + noise), the
     rest of the schedule as a normal approximation to the binomial, the play-in (7v8, 9v10, then
     loser vs winner), a 16-team bracket with best-of-seven series from log5 game odds, and the
     2027 lottery (2019 odds, top four drawn) for the 14 non-playoff teams. */
  const LOTTO = [140, 140, 140, 125, 105, 90, 75, 60, 45, 30, 20, 15, 10, 5];
  /* The random numbers, drawn once: per season and team a strength shock z1, a schedule shock z2
     and a tiebreak; then 25 uniforms for the play-in, the bracket and the lottery draw. Every call
     reads the same numbers (common random numbers), and a shorter run reads a prefix of a longer. */
  const NG = 25;
  let _draws = null;
  function draws(n = A.nsim) {
    if (_draws && _draws.n >= n) return _draws;
    const u = rng(2027), per = 30 * 5 + NG, Z1 = new Float64Array(n * 30), Z2 = new Float64Array(n * 30), TB = new Float64Array(n * 30), G = new Float64Array(n * NG);
    const gz = (a, b) => Math.sqrt(-2 * Math.log(Math.max(1e-12, a))) * Math.cos(2 * Math.PI * b);
    for (let i = 0; i < n; i++) {
      const r = new Float64Array(per);
      for (let k = 0; k < per; k++) r[k] = u();
      for (let t = 0; t < 30; t++) {
        const c = t * 5;
        Z1[i * 30 + t] = gz(r[c], r[c + 1]); Z2[i * 30 + t] = gz(r[c + 2], r[c + 3]); TB[i * 30 + t] = r[c + 4];
      }
      for (let k = 0; k < NG; k++) G[i * NG + k] = r[150 + k];
    }
    return (_draws = { n, Z1, Z2, TB, G });
  }
  function simulate(shift = {}, nsim = A.nsim) {
    const B = base(), T = B.T, N = T.length, F1 = firsts2027(), D = draws(nsim), n = Math.min(nsim, D.n);
    const idx = Object.fromEntries(T.map((t, i) => [t, i]));
    const p = new Float64Array(N), L = new Float64Array(N), W0 = new Float64Array(N);
    T.forEach((t, j) => { p[j] = Math.min(0.9, Math.max(0.1, B.p[t] + (shift[t] || 0) / B.left[t])); L[j] = B.left[t]; W0[j] = B.rec[t].w; });
    const confs = ["E", "W"].map((cf) => T.map((_, j) => j).filter((j) => B.conf[T[j]] === cf));
    // who gets team j's 2027 first when it lands at slot k, and what that slot is worth
    const owner = new Int16Array(N * 31).fill(-1), SW = new Float64Array(31);
    for (let k = 1; k <= 30; k++) SW[k] = PE.slotWins(k);
    T.forEach((t, j) => { for (let k = 1; k <= 30; k++) { const h = ownerOf(F1, t, k); owner[j * 31 + k] = Object.hasOwn(idx, h) ? idx[h] : -1; } });
    const aw = new Float64Array(N), apo = new Float64Array(N), ar2 = new Float64Array(N), acf = new Float64Array(N), afi = new Float64Array(N), ati = new Float64Array(N),
      apk = new Float64Array(N), asl = new Float64Array(N), zpo = new Float64Array(N), zti = new Float64Array(N);
    const s = new Float64Array(N), fw = new Float64Array(N), inPO = new Uint8Array(N), slotOf = new Int16Array(N), wts = new Float64Array(14);
    const byWins = (a, b) => fw[b] - fw[a], byLoss = (a, b) => fw[a] - fw[b];
    for (let i = 0; i < n; i++) {
      const o = i * 30, go = i * NG; let c = 0;
      for (let t = 0; t < N; t++) {
        const st = Math.min(0.95, Math.max(0.05, p[t] + A.sd * D.Z1[o + t]));
        s[t] = st;
        const rest = Math.min(L[t], Math.max(0, Math.round(st * L[t] + Math.sqrt(L[t] * st * (1 - st)) * D.Z2[o + t])));
        fw[t] = W0[t] + rest + D.TB[o + t] * 1e-3;     // tiny tiebreak
        aw[t] += W0[t] + rest;
      }
      inPO.fill(0);
      const game = (a, b) => (D.G[go + c++] < log5(s[a], s[b]) ? a : b);
      const ser = (a, b) => (D.G[go + c++] < series(log5(s[a], s[b])) ? a : b);
      let ch0 = -1, ch1 = -1;
      for (let q = 0; q < 2; q++) {
        const ts = confs[q].slice().sort(byWins);
        const s7 = game(ts[6], ts[7]), l78 = s7 === ts[6] ? ts[7] : ts[6];
        const w910 = game(ts[8], ts[9]), s8 = game(l78, w910);
        const sd8 = [ts[0], ts[1], ts[2], ts[3], ts[4], ts[5], s7, s8];
        for (const j of sd8) { inPO[j] = 1; apo[j]++; }
        const a1 = ser(sd8[0], sd8[7]), b1 = ser(sd8[3], sd8[4]), c1 = ser(sd8[2], sd8[5]), d1 = ser(sd8[1], sd8[6]);
        ar2[a1]++; ar2[b1]++; ar2[c1]++; ar2[d1]++;
        const e1 = ser(a1, b1), f1 = ser(d1, c1);
        acf[e1]++; acf[f1]++;
        const ch = ser(e1, f1); afi[ch]++;
        if (q === 0) ch0 = ch; else ch1 = ch;
      }
      const champ = ser(ch0, ch1); ati[champ]++;
      // score-function sums: d(odds)/d(strength) = E[outcome x z1] / sd (Stein's lemma), for leverage
      for (let t = 0; t < N; t++) { if (inPO[t]) zpo[t] += D.Z1[o + t]; }
      zti[champ] += D.Z1[o + champ];
      // 2027 draft: lottery for the 14 non-playoff teams (worst record first), then the rest
      const out = [], po = [];
      for (let t = 0; t < N; t++) (inPO[t] ? po : out).push(t);
      out.sort(byLoss); po.sort(byLoss);
      slotOf.fill(0);
      for (let k = 0; k < 14; k++) wts[k] = LOTTO[k];
      for (let k = 0; k < 4; k++) {
        let tot = 0; for (let j = 0; j < 14; j++) tot += wts[j];
        let x = D.G[go + c++] * tot, j = 0;
        while (j < 13 && x >= wts[j]) { x -= wts[j]; j++; }
        while (!wts[j]) j--;
        slotOf[out[j]] = k + 1; wts[j] = 0;
      }
      let k2 = 5;
      for (const j of out) if (!slotOf[j]) slotOf[j] = k2++;
      for (const j of po) slotOf[j] = k2++;
      for (let j = 0; j < N; j++) {
        const sl = slotOf[j], h = owner[j * 31 + sl];
        asl[j] += sl;
        if (h >= 0) apk[h] += SW[sl];
      }
    }
    const res = {};
    T.forEach((t, j) => (res[t] = { w: aw[j] / n, playoff: apo[j] / n, r2: ar2[j] / n, cf: acf[j] / n, finals: afi[j] / n, title: ati[j] / n,
      pick: apk[j] / n, slot: asl[j] / n, p: p[j], dPlayoff: zpo[j] / n / A.sd, dTitle: zti[j] / n / A.sd }));
    return res;
  }
  const sim0 = () => (C.sim0 && C.sim0.src === window.ROSTERS && C.sim0.key === aKey() ? C.sim0.r : (C.sim0 = { src: window.ROSTERS, key: aKey(), r: simulate() }).r);

  /* ---- profiles: what each team is trying to do ---------------------------------------------- */
  function coreAge(t) {
    const top = roster(t).slice().sort((a, b) => E.valOf(b) - E.valOf(a)).slice(0, 7).filter((p) => typeof p.age === "number");
    const w = sum(top, (p) => Math.max(0.1, E.valOf(p)));
    return w ? sum(top, (p) => p.age * Math.max(0.1, E.valOf(p))) / w : 27;
  }
  /* ---- trade and signing history ---------------------------------------------------------------
     This season's trades and multi-year signings (window.TRADES, tools/fetch_trades.py) before
     asOf, from team t's side. Every move is sized and points a way:
       size of a player = his full-season wins above replacement (at least 0.5), of a pick = its
         expected value (picks.js; a pick whose origin the source doesn't give is valued as the
         sender's own);
       lean of a player = his age: 29+ points to winning now (-1), 24 and under to building (+1),
         in between neither; a pick points to building (+1).
     A move's direction is sum(lean x size) over what came in minus what went out; its magnitude is
     the total size moved. Signings (multi-year deals and extensions) count half: keeping or adding
     a player is a weaker signal than trading for one. Recency: a move counts exp(-days / 120), so
     one from four months ago counts about a third. Sum >= +3: building; <= -3: buying; else mixed.
     A player received and later sent on is a pass-through: that earlier trade was a step.
     Ages and values are today's, for players still on a roster; others count 0.5 with no lean. */
  let _asOf = null;
  function playerIndex() {
    if (C.pidx && C.pidx.src === window.ROSTERS) return C.pidx.m;
    const m = new Map();
    for (const t of teams()) for (const p of roster(t)) m.set(p.player, { ...p, team: t });
    C.pidx = { src: window.ROSTERS, m };
    return m;
  }
  const DAY = 864e5, dnum = (x) => new Date(x + "T12:00:00Z").getTime();
  function history(t, asOf = _asOf) {
    const key = t + "|" + (asOf || "") + "|" + aKey();
    if (C.hist.has(key)) return C.hist.get(key);
    const H = historyOf(t, asOf);
    C.hist.set(key, H);
    return H;
  }
  function historyOf(t, asOf) {
    const TR = window.TRADES || {}, idx = playerIndex(), ref = dnum(asOf || E.today());
    const left = (tm) => (base().left[tm] || 57);
    const pinfo = (n) => {
      const p = idx.get(n);
      if (!p) return { n, size: 0.5, lean: 0, age: null };
      const size = Math.max(0.5, E.valOf(p) * 82 / left(p.team));
      return { n, size, lean: p.age >= 29 ? -1 : p.age <= 24 ? 1 : 0, age: p.age };
    };
    const pval = (r, from) => { try { return Math.max(0.2, PE.valueOf(r.y, r.r, r.orig || from, null).value); } catch (e) { return r.r === 1 ? 3 : 0.5; } };
    const events = [], got = new Map();
    for (const tr of (TR.trades || []).slice().sort((a, b) => (a.date < b.date ? -1 : 1))) {
      if (asOf && tr.date >= asOf) continue;
      if (!tr.moves) continue;
      const inn = tr.moves.filter((m) => m.to === t), outm = tr.moves.filter((m) => m.from === t);
      if (!inn.length && !outm.length) continue;
      const e = { kind: "trade", date: tr.date, src: tr.src, got: { players: [], picks: [] }, sent: { players: [], picks: [] }, partners: [...new Set([...inn.map((m) => m.from), ...outm.map((m) => m.to)])], through: [] };
      let dir = 0, mag = 0;
      for (const m of inn) {
        for (const n of m.players) { const x = pinfo(n); e.got.players.push(x); dir += x.lean * x.size; mag += x.size; got.set(n, tr.date); }
        for (const r of m.picks) { const v = pval(r, m.from); e.got.picks.push({ ...r, v }); dir += v; mag += v; }
      }
      for (const m of outm) {
        for (const n of m.players) { const x = pinfo(n); e.sent.players.push(x); dir -= x.lean * x.size; mag += x.size; if (got.has(n)) e.through.push(`${n} (got ${got.get(n)})`); }
        for (const r of m.picks) { const v = pval(r, t); e.sent.picks.push({ ...r, v }); dir -= v; mag += v; }
      }
      Object.assign(e, { dir, mag });
      events.push(e);
    }
    for (const sg of TR.signings || []) {
      if (sg.team !== t || (asOf && sg.date >= asOf)) continue;
      const x = pinfo(sg.player);
      events.push({ kind: sg.kind, date: sg.date, player: x, dir: 0.5 * x.lean * x.size, mag: 0.5 * x.size });
    }
    for (const e of events) e.w = Math.exp(-Math.max(0, ref - dnum(e.date)) / DAY / 120);
    const dir = sum(events, (e) => e.w * e.dir);
    const trades = events.filter((e) => e.kind === "trade"), sigs = events.filter((e) => e.kind !== "trade");
    const lean = dir >= 3 ? "selling" : dir <= -3 ? "buying" : events.length ? "mixed" : "quiet";
    const big = events.slice().sort((a, b) => b.w * b.mag - a.w * a.mag)[0] || null;
    const names = (ps) => ps.map((x) => x.n);
    const pk = (ps) => { const f = ps.filter((r) => r.r === 1).length, s2 = ps.length - f; return [f ? `${f} first${f > 1 ? "s" : ""}` : "", s2 ? `${s2} second${s2 > 1 ? "s" : ""}` : ""].filter(Boolean).join(" and "); };
    const say = (e) => e.kind === "trade"
      ? `got ${[names(e.got.players).slice(0, 3).join(", ") + (e.got.players.length > 3 ? ` +${e.got.players.length - 3}` : ""), pk(e.got.picks)].filter(Boolean).join(", ") || "cash"} for ${[names(e.sent.players).slice(0, 3).join(", ") + (e.sent.players.length > 3 ? ` +${e.sent.players.length - 3}` : ""), pk(e.sent.picks)].filter(Boolean).join(", ") || "cash"}`
      : `${e.kind === "extension" ? "extended" : "signed"} ${e.player.n}`;
    const missing = (TR.missing || []).filter((d) => !asOf || d < asOf);
    return { list: trades.slice().reverse(), events, sigs, dir, lean, big, bigText: big ? `${say(big)} (${big.date.slice(5)})` : "", say, missing,
      summary: events.length ? `${trades.length} trade${trades.length === 1 ? "" : "s"}, ${sigs.length} multi-year signing${sigs.length === 1 ? "" : "s"}; net ${dir >= 0 ? "+" : "−"}${Math.abs(dir).toFixed(1)} toward ${dir >= 0 ? "building" : "winning now"}` : "no trades or multi-year signings this season" };
  }

  /* ---- where a team stands: picks left and who it pays ----------------------------------------
     History is what a team did this season; this is what it is now. Firsts out: its own firsts
     2027-2033 held by other teams (a swap, protected or conditional pick counts half). Firsts in:
     other teams' firsts it holds (same rule). Vet share: the share of this season's salary on
     players 29 and older. all-in = (firsts out - firsts in) + 4 x (vet share - 0.4); >= 3 means a
     team has spent its future on a veteran roster: it has nothing to tank for, so it is playing
     for now. A stash (3+ net firsts in) with a vet share under 0.4 means building. */
  function standing(t) {
    const P = window.PICKS ? window.PICKS.picks.filter((p) => p.r === 1) : [];
    const half = (p) => (p.kind === "swap" || p.kind === "cond" || p.kind === "prot" ? 0.5 : 1);
    const out = sum(P.filter((p) => p.orig === t && p.holder !== t), half), inn = sum(P.filter((p) => p.orig !== t && p.holder === t), half);
    const R = roster(t), tot = sum(R, (p) => p.salary) || 1, vet = sum(R.filter((p) => (p.age || 0) >= 29), (p) => p.salary) / tot;
    const allIn = out - inn + 4 * (vet - 0.4);
    return { out, inn, net: inn - out, vet, allIn, isAllIn: allIn >= 3, stash: inn - out >= 3 && vet < 0.4 };
  }

  function profile(t) {
    const key = t + "|" + aKey() + "|" + (_asOf || "");
    if (C.prof.has(key)) return C.prof.get(key);
    const P = profileOf(t);
    C.prof.set(key, P);
    return P;
  }
  function profileOf(t) {
    const S = sim0()[t], B = base(), f = firsts2027()[t], rec = B.rec[t];
    const owns = !f || (f.holder === t);
    const age = coreAge(t), rep = E.isRepeater(t), tier = E.tierOfTeam(t);
    const pct = (x) => Math.round(x * 100) + "%";
    const why = [];
    let mode;
    if (S.title >= 0.03 || (S.playoff >= 0.85 && S.p >= 0.56)) {
      mode = "contend"; why.push(`title odds ${pct(S.title)}, playoff odds ${pct(S.playoff)}`);
    } else if (S.playoff >= 0.35) {
      mode = "push"; why.push(`playoff odds ${pct(S.playoff)}: on the line`);
    } else if (owns && (age <= 26.5 || S.playoff < 0.1)) {
      mode = "rebuild"; why.push(`playoff odds ${pct(S.playoff)}`, "owns its 2027 first, so losses raise its own pick");
    } else {
      mode = "retool"; why.push(`playoff odds ${pct(S.playoff)}`);
      why.push(owns ? `core is older (${age.toFixed(1)}), so not a full teardown` : `${f.holder} holds its 2027 first${f.kind === "swap" ? " (swap)" : f.kind === "cond" ? " (conditional)" : f.kind === "prot" ? ` (top-${f.hi} protected)` : ""}, so losing buys it nothing`);
    }
    // history nudges the mode one step: a bubble team that has been buying is all in; one that has
    // been selling is already retooling; a retooling team that has been buying is pushing, if it
    // still has a real shot (15%+ playoff odds). A
    // contender that sold (picks for a re-shuffle) stays a contender: its odds say so.
    const hist = history(t);
    const bigTxt = hist.big ? `; biggest: ${hist.bigText}` : "";
    const st = standing(t);
    const fx = (x) => (Number.isInteger(x) ? x : x.toFixed(1));
    const stTxt = `owes ${fx(st.out)} of its next 7 firsts${st.inn ? `, holds ${fx(st.inn)} from others` : ""}, ${Math.round(st.vet * 100)}% of its salary on players 29+`;
    const buyH = A.history && hist.lean === "buying", buyS = A.history && st.isAllIn;
    const sellH = A.history && hist.lean === "selling", sellS = A.history && st.stash;
    if ((buyH || buyS) && mode === "push") {
      mode = "contend"; why.push(buyS ? `all in: ${stTxt}` : `has been buying${bigTxt}`, "so treated as contending");
    } else if ((buyS || (buyH && S.playoff >= 0.15)) && mode === "retool") {
      mode = "push"; why.push(buyS ? `all in: ${stTxt}; with no picks to rebuild with, it plays for now` : `has been buying${bigTxt}, so still pushing`);
    } else if ((sellH || sellS) && !buyS && mode === "push") {
      mode = "retool"; why.push(sellS ? `building: ${stTxt}` : `has been building${bigTxt}`, "so already retooling");
    } else {
      if (st.isAllIn || st.stash) why.push(`${st.isAllIn ? "all in" : "building"}: ${stTxt}`);
      if (hist.big) why.push(`biggest move: ${hist.bigText}`);
    }
    // a team that just committed big money to winning now has shown it will pay: money weighs less
    const spent = hist.events.some((e) => e.w > 0.5 && e.dir < 0 && e.mag >= 6) || st.isAllIn;
    const M = MODES[mode];
    let disc = M.disc;
    if (mode === "contend" && age >= 29) { disc = 0.55; why.push(`short window: core age ${age.toFixed(1)}`); }
    if ((mode === "rebuild" || mode === "retool") && age <= 25) why.push(`young core (${age.toFixed(1)})`);
    const w = { ...M.w };
    if (rep) { w.money = +(w.money * 0.7).toFixed(2); why.push("repeat taxpayer: has paid tax before, so money weighs less"); }
    if (A.history && spent && mode !== "rebuild") { w.money = +(w.money * 0.8).toFixed(2); why.push(st.isAllIn ? "has already spent its future on this roster, so money weighs less" : "made a big win-now move in the last ~3 months, so money weighs less"); }
    if (tier === "second_apron" || tier === "first_apron") why.push(`over the ${tier === "second_apron" ? "2nd" : "1st"} apron`);
    return { team: t, mode, inferred: mode, label: M.label, blurb: M.blurb, w, disc, why, owns, age, tier, rec, sim: S, repeater: rep, first: f, hist, st };
  }
  function presetProfile(t, mode) {
    const P = profile(t);
    if (!mode || mode === P.mode) return P;
    const M = MODES[mode], w = { ...M.w };
    if (P.repeater) w.money = +(w.money * 0.7).toFixed(2);
    return { ...P, mode, label: M.label, blurb: M.blurb, w, disc: M.disc, why: [`set by you (inferred: ${MODES[P.mode].label})`] };
  }

  /* ---- what a trade changes ------------------------------------------------------------------
     sides: [{abbr, outgoing:[players], incoming:[players], picksOut:[ref], picksIn:[ref]}] as in
     validateTrade, plus picks ({y, r, orig, label}). Returns raw changes per team per dimension. */
  // the team a player's minutes are filed under (FUTURE.mpg is keyed "TEAM|name", by where he played)
  function mpgTeam(p) {
    const F = (window.FUTURE && window.FUTURE.mpg) || {};
    if (p.team && Object.hasOwn(F, p.team + "|" + p.player)) return p.team;
    for (const t of teams()) if (Object.hasOwn(F, t + "|" + p.player)) return t;
    return p.team || teams()[0];
  }
  const toolsVal = (tier) => (tier !== "second_apron" ? A.tools.apron2 : 0) + (tier !== "second_apron" && tier !== "first_apron" ? A.tools.apron1 : 0);
  function pickVal(ref) {
    if (typeof ref.value === "number") return ref.value;
    if (ref.anyOf) return Math.min(...ref.anyOf.map((o) => PE.valueOf(ref.y, ref.r, o, null).value));
    return PE.valueOf(ref.y, ref.r, ref.orig, ref.prot || null).value;
  }
  /* ---- resale: an intermediary trade -------------------------------------------------------
     A team that isn't trying to win now may take a player to trade him on, not to play him. Then
     what he is worth to it is what a buyer would give. A buyer is any contend or push team; its
     value for the player is its own weighted sum (wins, odds via its leverage, later seasons,
     salary and this season's tax at its money weight), before whatever it sends back. The holder
     keeps flipShare of the best buyer's surplus; with no buyer above zero, moving him costs the
     shortfall (a sweetener). Leverage: a team's odds value per win of added talent, simulated. */
  /* Leverage: a team's odds value per win of added talent, from the base season itself:
     +1 win above replacement is +1/games-left in win probability, and d(odds)/d(probability)
     comes from the same simulated seasons (simulate's dPlayoff, dTitle), so no extra runs. */
  function leverage(T) {
    const S = sim0()[T], left = base().left[T];
    return Math.max(0, (A.playoffWE * S.dPlayoff + A.titleWE * S.dTitle) / left);
  }
  function buyerValue(T, p) {
    const P = profile(T), PW = perWin(), lt = MY.longTerm(p, mpgTeam(p)), v = E.valOf(p);
    const fut = sum(lt.wins, (x, i) => (i ? x * P.disc ** i : 0));
    const left = base().left[T], ts = E.teamSalary(T);
    const cost = p.salary * left / 82 + sum((p.yrs || []).slice(1), (x) => x || 0) + (E.teamTax(T, ts + p.salary) - E.teamTax(T, ts));
    return P.w.now * v + P.w.odds * leverage(T) * v + P.w.future * fut - P.w.money * cost / PW;
  }
  function resale(p, excl = []) {
    let best = { team: null, val: -Infinity };
    for (const T of teams()) {
      if (excl.includes(T)) continue;
      const m = profile(T).mode;
      if (m !== "contend" && m !== "push") continue;
      const val = buyerValue(T, p);
      if (val > best.val) best = { team: T, val };
    }
    return best;
  }
  // share of the rest of the season left at the trade deadline (by calendar days)
  function beforeDeadline() {
    const d = (x) => new Date(x + "T12:00:00Z").getTime(), now = d(_asOf || E.today());
    return Math.max(0, Math.min(1, (d(A.deadline) - now) / (d(A.seasonEnd) - now)));
  }
  /* plan per team: "keep" (every incoming player stays), "flip" (every incoming player is traded on
     at the deadline) or "auto" (a retool or rebuild team flips incoming players 27 and older) */
  function flipped(t, inc, plan) {
    if (plan === "keep") return [];
    if (plan === "flip") return inc.slice();
    const m = profile(t).mode;
    return m === "retool" || m === "rebuild" ? inc.filter((p) => (p.age || 0) >= 27) : [];
  }

  const sideKey = (sides, plans) => JSON.stringify([sides.map((s) => [s.abbr, (s.outgoing || []).map((p) => p.player), (s.incoming || []).map((p) => p.player),
    (s.picksOut || []).map((r) => [r.y, r.r, r.orig, r.anyOf, r.prot]), (s.picksIn || []).map((r) => [r.y, r.r, r.orig, r.anyOf, r.prot])]), plans, aKey(), _asOf]);
  function deltas(sides, plans = {}) {
    const key = sideKey(sides, plans);
    if (C.deltas.has(key)) return C.deltas.get(key);
    const D = deltasOf(sides, plans);
    if (C.deltas.size > 60) C.deltas.clear();
    C.deltas.set(key, D);
    return D;
  }
  function deltasOf(sides, plans) {
    const shift = {}, FL = {}, fDL = beforeDeadline();
    for (const s of sides) {
      const fl = flipped(s.abbr, s.incoming || [], plans[s.abbr] || "auto"), names = new Set(fl.map((p) => p.player));
      FL[s.abbr] = { plan: plans[s.abbr] || "auto", fl, keep: (s.incoming || []).filter((p) => !names.has(p.player)) };
      // flipped players play for the team until the deadline only
      shift[s.abbr] = sum(FL[s.abbr].keep, E.valOf) + fDL * sum(fl, E.valOf) - sum(s.outgoing || [], E.valOf);
    }
    const S0 = sim0(), S1 = simulate(shift), PW = perWin();
    const trade = sides.map((s) => ({ abbr: s.abbr, outgoing: s.outgoing || [], incoming: FL[s.abbr].keep }));
    const parties = sides.map((s) => s.abbr);
    const out = {};
    for (const s of sides) {
      const t = s.abbr, inc = FL[s.abbr].keep, fl = FL[s.abbr].fl, og = s.outgoing || [], P = profile(t);
      const a = S0[t], b = S1[t];
      // later seasons: each player's projected wins (multiyear.longTerm), by season index
      const later = (ps) => { const v = [0, 0, 0, 0, 0, 0]; for (const p of ps) MY.longTerm(p, mpgTeam(p)).wins.forEach((x, i) => { if (i) v[i] += x; }); return v; };
      const lin = later(inc), lout = later(og), byYear = lin.map((x, i) => x - lout[i]);
      const left = base().left[t];
      const bb = MY.books(t), ba = MY.books(t, { trade });
      // cash by season. This season, payroll up to the salary floor is owed anyway (a team under it
      // pays the shortfall), so only payroll above the floor costs money, for the games left.
      // Later seasons count every committed dollar: those books are mostly unsigned, so the floor
      // would make almost any salary look free.
      const paid = (bk) => bk.map((x, i) => (i === 0 ? Math.max(x.committed, x.L.floor) * left / 82 : x.committed));
      const p0 = paid(bb), p1 = paid(ba), dPay = sum(p1, (x, i) => x - p0[i]) + sum(fl, (p) => p.salary) * left / 82 * fDL;
      const rs = fl.map((p) => { const r = resale(p, parties); return { p, r, val: r.val > 0 ? A.flipShare * r.val : r.val }; });
      const dTax = sum(ba, (x) => x.tax) - sum(bb, (x) => x.tax);
      // this season's lines: a flipped player is on the payroll until the deadline, so he counts
      const dSal = sum(inc, (p) => p.salary) + sum(fl, (p) => p.salary) - sum(og, (p) => p.salary);
      const tier0 = E.tierOfTeam(t), tier1 = E.tierOfTeam(t, E.teamSalary(t) + dSal);
      const nx0 = bb[1].tier, nx1 = ba[1].tier;
      const room0 = Math.max(0, bb[1].room), room1 = Math.max(0, ba[1].room);
      const expiring = (ps) => sum(ps.filter((p) => !p.yrs || p.yrs.length <= 1), (p) => p.salary);
      const dExp = expiring(inc) - expiring(og);
      const pIn = (s.picksIn || []).map((r) => ({ ...r, v: pickVal(r) })), pOut = (s.picksOut || []).map((r) => ({ ...r, v: pickVal(r) }));
      out[t] = {
        now: { raw: b.w - a.w, we: b.w - a.w, detail: `${(b.w - a.w) >= 0 ? "+" : ""}${(b.w - a.w).toFixed(1)} projected wins (${a.w.toFixed(1)} → ${b.w.toFixed(1)})` },
        odds: { raw: { playoff: b.playoff - a.playoff, title: b.title - a.title }, we: A.playoffWE * (b.playoff - a.playoff) + A.titleWE * (b.title - a.title),
          detail: `playoffs ${pp(a.playoff)} → ${pp(b.playoff)}, title ${pp(a.title, 1)} → ${pp(b.title, 1)}` },
        future: { raw: byYear, discFor: (d) => sum(byYear, (x, i) => (i ? x * d ** i : 0)), we: null,
          detail: byYear.slice(1, 4).some((x) => Math.abs(x) > 0.05) ? byYear.slice(1, 4).map((x, i) => `${MY.SEASONS[i + 1].slice(2)}: ${x >= 0 ? "+" : ""}${x.toFixed(1)}`).join(", ") : "no change after this season" },
        picks: { raw: { traded: sum(pIn, (r) => r.v) - sum(pOut, (r) => r.v), own: b.pick - a.pick, pIn, pOut },
          we: sum(pIn, (r) => r.v) - sum(pOut, (r) => r.v) + (b.pick - a.pick),
          detail: [...pIn.map((r) => `+ ${r.label} (${r.v.toFixed(1)})`), ...pOut.map((r) => `− ${r.label} (${r.v.toFixed(1)})`),
            Math.abs(b.pick - a.pick) >= 0.05 ? `2027 picks it holds move ${b.pick - a.pick >= 0 ? "+" : ""}${(b.pick - a.pick).toFixed(1)} with the record` : ""].filter(Boolean).join("; ") || "none moved" },
        money: { raw: { dPay, dTax }, we: -(dPay + dTax) / PW,
          detail: `payroll ${dm(dPay)}, tax ${dm(dTax)} through 2029-30` },
        tools: { raw: { tier0, tier1, nx0, nx1 }, we: toolsVal(tier1) - toolsVal(tier0) + 0.5 * (toolsVal(nx1) - toolsVal(nx0)),
          detail: tier0 === tier1 && nx0 === nx1 ? `no line crossed (${E.TIER_LABEL[tier0]})` : `${E.TIER_LABEL[tier0]} → ${E.TIER_LABEL[tier1]} this season` + (nx0 !== nx1 ? `; 2027-28 ${E.TIER_LABEL[nx0]} → ${E.TIER_LABEL[nx1]}` : "") },
        flex: { raw: { room0, room1, dExp }, we: (A.roomShare * (room1 - room0) + A.expShare * dExp) / PW,
          detail: `2027-28 cap room ${room0 > 0 ? M(room0) : "none"} → ${room1 > 0 ? M(room1) : "none"}; expiring salary ${dm(dExp)}` },
        resale: { raw: rs, we: sum(rs, (x) => x.val),
          detail: rs.length ? rs.map((x) => x.r.team ? `${x.p.player}: best buyer ${x.r.team} ${x.r.val >= 0 ? "+" : "−"}${Math.abs(x.r.val).toFixed(1)}${x.r.val > 0 ? `, keeps ${Math.round(A.flipShare * 100)}%` : ", needs a sweetener"}` : `${x.p.player}: no buyer`).join("; ") + ` (played until the deadline: ${Math.round(fDL * 100)}% of the rest of the season)`
            : (inc.length ? "keeps every incoming player" : "nothing to flip") },
        plan: FL[s.abbr],
        old: sum(s.incoming || [], E.valOf) - sum(og, E.valOf),     // today's Cap Lab number: rest-of-season wins in minus out
      };
    }
    return out;
  }
  const pp = (x, d = 0) => (x * 100).toFixed(x < 0.1 && d ? 1 : 0) + "%";
  const M = (x) => "$" + (Math.abs(x) / 1e6).toFixed(1) + "M";
  const dm = (x) => (Math.abs(x) < 5e4 ? "±$0.0M" : (x > 0 ? "+" : "−") + M(x));

  /* ---- score ---------------------------------------------------------------------------------
     U_t = sum_k w_t,k * Δ_k. Future value is discounted by the team's window first. */
  function score(D, P) {
    const rows = BUILT.map((k) => {
      const d = D[k], we = (k === "future" ? d.discFor(P.disc) : d.we) * (A.mult[k] ?? 1);
      return { k, we, w: P.w[k], val: P.w[k] * we, detail: d.detail };
    });
    const total = sum(rows, (r) => r.val);
    const worst = rows.reduce((a, r) => (r.val < a.val ? r : a), { val: 0, k: null });
    /* For a no: the weight on the sinking dimension at which the team would say yes
       (total + (w' - w) * we = 0). Below zero means no weight on it alone flips the answer. */
    let flip = null;
    if (total < 0 && worst.k) { const r = rows.find((x) => x.k === worst.k); flip = { k: r.k, w: r.w, at: r.w + total / -r.we }; }
    return { rows, total, yes: total >= 0, sinks: total < 0 ? worst.k : null, flip };
  }
  /* A trade that already happened: today's rosters are after it. Rewind to the world before it
     (players and picks back where they were), score it forward there, then restore. trade:
     {moves: [{player, from, to}], picks: [{y, r, orig, from, to, label}]} */
  function withWorld(w, fn) {
    const R0 = window.ROSTERS, P0 = window.PICKS, A0 = window.ADJ, S0 = window.STANDINGS, a0 = _asOf;
    window.ROSTERS = w.R; window.PICKS = w.P; window.ADJ = w.ADJ;
    if (w.ST) window.STANDINGS = w.ST;
    if (w.asOf) _asOf = w.asOf;
    const C0 = C;
    C = WC.get(w) || { prof: new Map(), hist: new Map(), deltas: new Map() };
    WC.set(w, C);
    try { return fn(); } finally { window.ROSTERS = R0; window.PICKS = P0; window.ADJ = A0; window.STANDINGS = S0; _asOf = a0; C = C0; }
  }
  /* The league as it stood the day before `date`: every logged trade on or after it undone, newest
     first. Lenient: a player who is no longer on the team that got him (waived, released, traded
     in a trade without details) is skipped and listed. Picks move back by (year, round, origin;
     a pick whose origin the log doesn't give is taken as the sender's own). Records are scaled
     back by days since opening night; before it every team is 0-0. */
  function worldBefore(date) {
    const R = {}, skipped = [];
    for (const t of Object.keys(window.ROSTERS)) R[t] = window.ROSTERS[t].slice();
    let picks = window.PICKS ? window.PICKS.picks.map((x) => ({ ...x })) : [];
    const TR = ((window.TRADES && window.TRADES.trades) || []).filter((t) => t.moves && t.date >= date).sort((a, b) => (a.date < b.date ? 1 : -1));
    for (const tr of TR) for (const m of tr.moves) {
      for (const n of m.players) {
        const i = (R[m.to] || []).findIndex((p) => p.player === n);
        if (i < 0 || !R[m.from]) { skipped.push(`${n} (${m.from}→${m.to}, ${tr.date})`); continue; }
        R[m.from].push(R[m.to].splice(i, 1)[0]);
      }
      for (const r of m.picks) {
        const pk = picks.find((x) => x.y === r.y && x.r === r.r && x.orig === (r.orig || m.from) && x.holder === m.to);
        if (pk) pk.holder = m.from;
      }
    }
    const ADJ = { ...window.ADJ };
    for (const t of Object.keys(R)) {
      const d = R[t].reduce((a, p) => a + p.salary, 0) - window.ROSTERS[t].reduce((a, p) => a + p.salary, 0);
      if (!d || !ADJ[t]) continue;
      const a = (ADJ[t] = { ...ADJ[t] }), mv = (x) => (typeof x === "number" ? x + d : x);
      a.official_salary = mv(a.official_salary); a.apron_salary = mv(a.apron_salary);
      if (a.band) a.band = a.band.map(mv);
      if (a.apron_band) a.apron_band = a.apron_band.map(mv);
    }
    const S = window.STANDINGS, open = dnum(E.REG_SEASON_OPEN), now = dnum(E.today()), at = dnum(date);
    const f = Math.max(0, Math.min(1, (at - open) / Math.max(1, now - open)));
    const ST = { ...S, teams: Object.fromEntries(Object.entries(S.teams).map(([t, x]) => [t, { ...x, w: Math.round(x.w * f), l: Math.round(x.l * f) }])) };
    if (PE.shareSim) PE.shareSim(window.ROSTERS, R);     // today's pick odds (see picks.js shareSim)
    return { R, P: window.PICKS ? { ...window.PICKS, picks } : null, ADJ, ST, asOf: date, skipped };
  }
  // a logged trade as validateTrade-style sides, in world w (players found by name)
  function logSides(tr, w) {
    const find = (t, n) => (w.R[t] || []).find((p) => p.player === n);
    const teamsIn = [...new Set(tr.moves.flatMap((m) => [m.from, m.to]))];
    return teamsIn.map((t) => {
      const outM = tr.moves.filter((m) => m.from === t), inM = tr.moves.filter((m) => m.to === t);
      const pk = (m) => m.picks.map((r) => ({ y: r.y, r: r.r, orig: r.orig || m.from, label: `${r.y} ${r.orig || m.from} ${r.r === 1 ? "1st" : "2nd"}` }));
      return { abbr: t, outgoing: outM.flatMap((m) => m.players.map((n) => find(t, n)).filter(Boolean)),
        incoming: inM.flatMap((m) => m.players.map((n) => find(m.from, n)).filter(Boolean)),
        picksOut: outM.flatMap(pk), picksIn: inM.flatMap(pk) };
    });
  }
  function rewind(trade) {
    const R = {}, moved = [];
    for (const t of Object.keys(window.ROSTERS)) R[t] = window.ROSTERS[t].slice();
    for (const m of trade.moves) {
      const i = (R[m.to] || []).findIndex((p) => p.player === m.player);
      if (i < 0) throw new Error(`${m.player} is not on ${m.to}`);
      const p = R[m.to].splice(i, 1)[0];
      R[m.from].push(p); moved.push({ ...m, p });
    }
    // published totals (ADJ) move with the players, so Team Salary and the aprons rewind too
    const ADJ = { ...window.ADJ };
    for (const t of Object.keys(R)) {
      const d = R[t].reduce((a, p) => a + p.salary, 0) - window.ROSTERS[t].reduce((a, p) => a + p.salary, 0);
      if (!d || !ADJ[t]) continue;
      const a = (ADJ[t] = { ...ADJ[t] }), mv = (x) => (typeof x === "number" ? x + d : x);
      a.official_salary = mv(a.official_salary); a.apron_salary = mv(a.apron_salary);
      if (a.band) a.band = a.band.map(mv);
      if (a.apron_band) a.apron_band = a.apron_band.map(mv);
    }
    const P = window.PICKS ? { ...window.PICKS, picks: window.PICKS.picks.map((s) => {
      const k = (trade.picks || []).find((x) => x.y === s.y && x.r === s.r && x.orig === s.orig && x.to === s.holder && !x.anyOf);
      return k ? { ...s, holder: k.from } : s;
    }) } : null;
    const sides = [...new Set(trade.moves.flatMap((m) => [m.from, m.to]))].map((t) => ({ abbr: t,
      outgoing: moved.filter((m) => m.from === t).map((m) => m.p), incoming: moved.filter((m) => m.to === t).map((m) => m.p),
      picksOut: (trade.picks || []).filter((x) => x.from === t), picksIn: (trade.picks || []).filter((x) => x.to === t) }));
    if (PE.shareSim) PE.shareSim(window.ROSTERS, R);     // today's pick odds (see picks.js shareSim)
    return { R, P, ADJ, sides };
  }
  function evaluate(sides, modes = {}, plans = {}) {
    const D = deltas(sides, plans), out = {};
    for (const s of sides) { const P = { ...presetProfile(s.abbr, modes[s.abbr]) }; if (modes["w:" + s.abbr]) P.w = { ...P.w, ...modes["w:" + s.abbr] }; out[s.abbr] = { P, D: D[s.abbr], S: score(D[s.abbr], P) }; }
    return out;
  }
  function evaluateHistoric(trade, modes = {}, plans = {}) {
    const k = JSON.stringify(trade);
    let w = C.worlds && C.worlds.get(k);
    if (!w) { w = rewind(trade); w.asOf = trade.date || null; (C.worlds = C.worlds || new Map()).set(k, w); }
    return withWorld(w, () => evaluate(w.sides, modes, plans));
  }
  function league() { return teams().map((t) => profile(t)); }

  // the fitted weights are a modest, noisy improvement (held out: 62% vs 58% of decoys beaten,
  // fewer real trades accepted), so the page starts on the guesses; tick the box to use them
  window.TV = { A, DIMS, BUILT, MODES, base, simulate, sim0, profile, presetProfile, deltas, score, evaluate, worldBefore, logSides, useFit, history, standing, resale, buyerValue, leverage, beforeDeadline, evaluateHistoric, rewind, withWorld, league, mpgTeam, perWin, firsts2027, coreAge, pickVal,
    // after an assumption changes: drop every cached world (the draws stay: they never change)
    reset() { C = { prof: new Map(), hist: new Map(), deltas: new Map() }; WC = new WeakMap(); } };
})();
