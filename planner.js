/* Plan: a sequence of legal trades that reaches a front-office goal, where every trade is checked
   on the league the earlier trades left behind. Pure logic (no DOM): index.html loads it after
   engine.js; tests/planner.test.js runs it in node.

   LEAGUE STATE. { date, rosters, adj, rules, picks }: the same shapes data.js gives window.ROSTERS,
   window.ADJ, window.RULES and window.PICKS, plus the date the rules are read on. A state is never
   edited: applyTrade returns a new state that shares every part the trade didn't touch, and player
   records are shared and never changed. The real data is never mutated.

   withState(state, fn) puts a state into the globals the engine reads (window.ROSTERS, ADJ, RULES,
   PICKS, CAP_TODAY), runs fn, and always puts the real ones back, even when fn throws. The engine's
   caches (player index, traded player exceptions, pick index) are keyed on object identity, so they
   rebuild for a swapped-in state and again when the real data comes back. Never await inside fn.

   applyTrade(state, trade) checks the trade with robustVerdict on that state and, unless it is
   illegal, returns the state after it:
     - rosters: players change teams (unlikely incentives p.ui travel with the record);
     - ADJ: Team Salary and Apron Team Salary become the engine's own after-trade figures, payroll
       ranges shift with them, and each player's incentive entry moves to his new team;
     - hard caps: RULES.hardCaps takes perTeam.hardCapAfter (the trade's mildest matching plan);
     - traded player exceptions: the amount absorbed is taken off the exception used (the rest stays);
     - cash: sent and received so far grow by the trade's cash;
     - picks: each pick traded gets its new holder;
     - 6(j)(4)(i): every player acquired gets a two-month "can't be aggregated" restriction.
   Not modelled: new traded player exceptions a trade creates, the waiver a roster-limit trade needs
   (a waived player's salary stays on the books as dead money, so payroll is right; only the roster
   count runs one high).

   PLAN CERTIFICATE (format "cap-lab-plan", version 1). certificate() returns this JSON; keep it stable
   (add fields, never rename or remove them) so a later step can turn it into a Lean check:
   {
     format: "cap-lab-plan", version: 1, season: "2026-27", dataAsOf, appVersion, generated,
     constants: { cap, tax, apron1, apron2, cashLimit, rosterMax, rosterMin, tiers:[{ub,pct,flat}],
                  tpeBuffer, roomCushion, tradeDeadline, minAggOpen, regSeasonOpen },
     goal: { kind: "get" | "under" | "two", team, targets: ["TEAM|Player"], line, stay },
     start: { date, teams: { ABBR: TeamSnapshot } },     // every team any step touches, before step 1
     steps: [{
       n, date, kind: "under" | "flex" | "acq", why,
       moves: [{ player, id, from, to }], cash: [{ from, to, amt }], picks: [{ y, r, orig, from, to }],
       verdict: "legal" | "conditional" | "uncertain", needs: [text],
       perTeam: [{ abbr, teamSalaryBefore, teamSalaryAfter, apronSalaryBefore, apronSalaryAfter,
                   tradeSalaryIn, hardCapBefore, hardCapAfter, triggers: [{ line, text }],
                   groups: [{ out: [player], in: [player], tpe? }], tpeUsed: [{ from, amount, used }] }],
       restrictionsAdded: [{ team, player, until, kind: "noagg" }],
       after: { ABBR: TeamSnapshot }                     // the teams in this step, after it
     }],
     final: { team, teamSalary, apronSalary, hardCap, roster: [player] }
   }
   TeamSnapshot = { teamSalary, apronSalary, band:[lo,hi], apronBand:[lo,hi], hardCap: null | "apron1" |
     "apron2", taxpayerMLE, cash: { sent, received } | null,
     tpe: [{ from, amount, expires, prior, sign_and_trade }],
     roster: [{ player, id, salary, ui, min, ms, yrs, rx }],
     restrict: { player: { until, kind } } }
   Amounts are whole dollars, dates yyyy-mm-dd. A step is legal on the state the steps before it
   leave, which is `start` with those steps applied as above. */
(function () {
  const E = () => window.ENG;
  const DEADLINE = "2027-02-11";
  const MOVE_COST = 0.5;          // ranking: each trade beyond the goal's own counts as half a win
  const STATUS_RANK = { legal: 0, conditional: 1, uncertain: 2, illegal: 3 };
  const worst = (a, b) => (STATUS_RANK[b] > STATUS_RANK[a] ? b : a);
  const pad = (n) => String(n).padStart(2, "0");

  /* ---------------- state ---------------- */
  function snapshot(date) {
    return { date: date || E().today(), rosters: window.ROSTERS, adj: window.ADJ, rules: window.RULES, picks: window.PICKS || null };
  }
  const _dated = new WeakMap();      // one object per (state, date), so per-state caches hit
  const atDate = (st, date) => {
    if (!date || date === st.date) return st;
    const m = _dated.get(st) || new Map();
    if (!_dated.has(st)) _dated.set(st, m);
    if (!m.has(date)) m.set(date, { ...st, date });
    return m.get(date);
  };
  function withState(st, fn) {
    const had = Object.prototype.hasOwnProperty.call(window, "CAP_TODAY");
    const saved = { R: window.ROSTERS, A: window.ADJ, U: window.RULES, P: window.PICKS, D: window.CAP_TODAY };
    window.ROSTERS = st.rosters; window.ADJ = st.adj; window.RULES = st.rules; window.PICKS = st.picks; window.CAP_TODAY = st.date;
    try { return fn(); } finally {
      window.ROSTERS = saved.R; window.ADJ = saved.A; window.RULES = saved.U; window.PICKS = saved.P;
      if (had) window.CAP_TODAY = saved.D; else delete window.CAP_TODAY;
    }
  }
  /* yyyy-mm-dd plus n months: the first day the player is outside "the two (2) month period
     preceding the trade" (6(j)(4)(i); Nov 20 -> Jan 20 in the CBA's example). A day the month
     doesn't have rolls to the 1st of the next month (Dec 31 + 2 = Mar 1: on Feb 28 the two months
     before reach back to Dec 28), the same day Lean's addMonths (yyyymmdd, Feb 31) allows. */
  function addMonths(iso, n) {
    const [y, m, d] = iso.split("-").map(Number), mm = m - 1 + n, yy = y + Math.floor(mm / 12), mo = ((mm % 12) + 12) % 12;
    const last = new Date(Date.UTC(yy, mo + 1, 0)).getUTCDate();
    if (d <= last) return `${yy}-${pad(mo + 1)}-${pad(d)}`;
    const nx = new Date(Date.UTC(yy, mo + 1, 1));
    return `${nx.getUTCFullYear()}-${pad(nx.getUTCMonth() + 1)}-01`;
  }
  const recOf = (st, team, name) => (Object.hasOwn(st.rosters, team) ? st.rosters[team] : []).find((p) => p.player === name) || null;
  const tradeTeams = (trade) => {
    const out = [];
    const add = (t) => { if (t && !out.includes(t)) out.push(t); };
    for (const m of trade.moves || []) { add(m.from); add(m.to); }
    for (const c of trade.cash || []) { add(c.from); add(c.to); }
    for (const p of trade.picks || []) { add(p.from); add(p.to); }
    return out;
  };
  /* a trade (moves by name) as validateTrade sides, with each player's record on this state */
  function tradeSides(st, trade) {
    return tradeTeams(trade).map((t) => {
      const rec = (m) => { const r = recOf(st, m.from, m.player); if (!r) throw new Error(`${m.player} is not on ${m.from}'s roster at this step.`); return r; };
      const pk = (dir) => (trade.picks || []).filter((p) => p[dir] === t).map((p) => (p.prot ? { y: p.y, r: p.r, orig: p.orig, prot: p.prot } : { y: p.y, r: p.r, orig: p.orig }));
      const side = {
        abbr: t,
        outgoing: (trade.moves || []).filter((m) => m.from === t).map(rec),
        incoming: (trade.moves || []).filter((m) => m.to === t).map(rec),
      };
      const co = (trade.cash || []).filter((c) => c.from === t).reduce((a, c) => a + c.amt, 0), ci = (trade.cash || []).filter((c) => c.to === t).reduce((a, c) => a + c.amt, 0);
      if (co) side.cashOut = co;
      if (ci) side.cashIn = ci;
      if (pk("from").length) side.picksOut = pk("from");
      if (pk("to").length) side.picksIn = pk("to");
      return side;
    });
  }
  /* the state after a trade, built from the engine's own verdict `r` on state `st` */
  function nextState(st, trade, sides, r) {
    const rosters = { ...st.rosters }, adj = { ...st.adj }, rules = { ...st.rules };
    const date = st.date;
    const before = withState(st, () => Object.fromEntries(sides.map((s) => [s.abbr, { ts: E().teamSalary(s.abbr), ap: E().apronSalary(s.abbr) }])));
    const incOf = (team, name) => ((st.adj[team] && st.adj[team].incentives) || []).find((i) => i.player === name);
    for (const s of sides) {
      const outN = new Set(s.outgoing.map((p) => p.player));
      rosters[s.abbr] = st.rosters[s.abbr].filter((p) => !outN.has(p.player)).concat(s.incoming);
      const pt = r.perTeam.find((x) => x.abbr === s.abbr), b = before[s.abbr];
      const dTs = pt.after - b.ts;
      // incentive ranges move with each player (an entry when researched, else his point figure)
      const uiLo = (team, p) => { const i = incOf(team, p.player); return i ? i.lo : p.ui || 0; };
      const uiHi = (team, p) => { const i = incOf(team, p.player); return i ? i.hi : p.ui || 0; };
      const inFrom = (p) => sides.find((x) => x.outgoing.some((q) => q.player === p.player)).abbr;
      const dLo = s.incoming.reduce((a, p) => a + uiLo(inFrom(p), p), 0) - s.outgoing.reduce((a, p) => a + uiLo(s.abbr, p), 0);
      const dHi = s.incoming.reduce((a, p) => a + uiHi(inFrom(p), p), 0) - s.outgoing.reduce((a, p) => a + uiHi(s.abbr, p), 0);
      const a0 = st.adj[s.abbr] || {}, band = a0.band || [b.ts, b.ts], aband = a0.apron_band || [b.ap, b.ap];
      const incentives = ((a0.incentives || []).filter((i) => !outN.has(i.player)))
        .concat(s.incoming.map((p) => incOf(inFrom(p), p.player)).filter(Boolean));
      adj[s.abbr] = { ...a0, official_salary: pt.after, apron_salary: pt.afterApron,
        band: [band[0] + dTs, band[1] + dTs], apron_band: [aband[0] + dTs + dLo, aband[1] + dTs + dHi],
        ...(incentives.length || a0.incentives ? { incentives } : {}) };
    }
    // hard caps the trade triggers carry forward for the rest of the season
    const hc = { ...(st.rules.hardCaps || {}) }, hcWhy = { ...(st.rules.hardCapWhy || {}) };
    let hcChanged = false;
    for (const pt of r.perTeam) if (pt.hardCapAfter && pt.hardCapAfter !== hc[pt.abbr]) {
      hc[pt.abbr] = pt.hardCapAfter; hcChanged = true;
      hcWhy[pt.abbr] = `${(pt.triggers || []).filter((w) => w.line === pt.hardCapAfter).map((w) => w.text).join("; ")} (plan trade on ${date})`;
    }
    if (hcChanged) { rules.hardCaps = hc; rules.hardCapWhy = hcWhy; }
    // traded player exceptions: the amount absorbed is used up, the rest of the exception remains
    const used = r.perTeam.filter((pt) => pt.tpeUsed && pt.tpeUsed.length);
    if (used.length && st.rules.tpe) {
      const tpe = { ...st.rules.tpe };
      for (const pt of used) {
        let list = (tpe[pt.abbr] || []).slice();
        for (const u of pt.tpeUsed) {
          const i = list.findIndex((t) => t.from === u.from && t.amount === u.amount && t.expires === u.expires);
          if (i < 0) continue;
          const left = list[i].amount - u.used;
          if (left >= 1) list[i] = { ...list[i], amount: left }; else list = list.filter((_, k) => k !== i);
        }
        tpe[pt.abbr] = list;
      }
      rules.tpe = tpe;
    }
    // cash so far this league year
    if ((trade.cash || []).length && st.rules.cash) {
      const cash = { ...st.rules.cash };
      for (const s of sides) if (s.cashOut || s.cashIn) {
        const c = cash[s.abbr] || { sent: 0, received: 0 };
        cash[s.abbr] = { ...c, sent: c.sent + (s.cashOut || 0), received: c.received + (s.cashIn || 0) };
      }
      rules.cash = cash;
    }
    // 6(j)(4)(i): a player acquired in a trade can't be aggregated for two months
    const restrict = { ...(st.rules.restrict || {}) }, added = [];
    for (const m of trade.moves || []) {
      delete restrict[m.from + "|" + m.player];
      const until = addMonths(date, 2);
      restrict[m.to + "|" + m.player] = { until, kind: "noagg", why: `acquired in a trade on ${E().niceDate(date)}` };
      added.push({ team: m.to, player: m.player, until, kind: "noagg" });
    }
    rules.restrict = restrict;
    // pick ownership
    let picks = st.picks;
    if ((trade.picks || []).length && st.picks) {
      const k = (p) => p.y + "-" + p.r + "-" + p.orig, moved = new Map(trade.picks.map((p) => [k(p), p]));
      picks = { ...st.picks, picks: st.picks.picks.map((s) => (moved.has(k(s)) ? { ...s, holder: moved.get(k(s)).to } : s)) };
    }
    return { state: { date, rosters, adj, rules, picks }, added };
  }
  /* check `trade` on `st` (on trade.date if given) and return the state after it.
     {ok, v (robustVerdict), r, sides, state, added, error}. ok is false for an illegal trade. */
  function applyTrade(st, trade, { check = true } = {}) {
    const s0 = atDate(st, trade.date);
    let sides;
    try { sides = tradeSides(s0, trade); } catch (e) { return { ok: false, error: e.message }; }
    const v = withState(s0, () => (check ? E().robustVerdict(sides) : { r: E().validateTrade(sides), status: "unchecked" }));
    if (check && v.status === "illegal") return { ok: false, v, r: v.r, sides, error: v.r.findings.filter((f) => f.sev === "error").map((f) => f.msg).join(" ") };
    const { state, added } = nextState(s0, trade, sides, v.r);
    return { ok: true, v, r: v.r, sides, state, added };
  }
  /* one team's books on a state */
  function teamView(st, t) {
    return withState(st, () => {
      const ts = E().teamSalary(t), ap = E().apronSalary(t), hc = (st.rules.hardCaps || {})[t] || null;
      return { abbr: t, teamSalary: ts, apronSalary: ap, hardCap: hc, hardLine: hc ? E().lineVal(hc) : null,
        tier: E().tierFor(ts, ap), roster: (st.rosters[t] || []).length, tax: E().teamTax(t, ts) };
    });
  }

  /* ---------------- search ---------------- */
  const valOf = (p) => E().valOf(p);
  const sumV = (ps) => ps.reduce((a, p) => a + valOf(p), 0);
  /* a restriction's effective end: one ending by Feb 16 lifts on Feb 10 (engine restrictionFor) */
  const liftOf = (r) => (r.kind === "noagg" && r.until <= "2027-02-16" && r.until > "2027-02-10" ? "2027-02-10" : r.until);
  /* dates worth trying for the next step: the earliest one, then the days restrictions that matter lift */
  function datesFor(st, team, target) {
    const out = new Set([st.date]);
    const restrict = st.rules.restrict || {};
    for (const [k, r] of Object.entries(restrict)) {
      const [t, name] = [k.slice(0, k.indexOf("|")), k.slice(k.indexOf("|") + 1)];
      const lift = liftOf(r);
      if (lift <= st.date || lift > DEADLINE) continue;
      if (target && t === target.team && name === target.player) out.add(lift);               // the target becomes tradable
      else if (t === team && recOf(st, t, name)) out.add(lift);       // one of ours can be traded, or combined, again
    }
    return [...out].sort().slice(0, 4);
  }
  /* trades in which `team` acquires the target, cheapest for `team` first; partner loses at most tol */
  function acqCands(st, team, tgt, o) {
    const rec = recOf(st, tgt.team, tgt.player);
    if (!rec) return [];
    return withState(st, () => {
      const protect = [...(o.protect || [])];
      const res = E().enumerateAcquire(team, [{ team: tgt.team, ...rec }], { maxOut: o.maxOut, protect, sort: "gain" });
      if (res.blocked || res.error) return [];
      return res.trades.filter((t) => Object.entries(t.delta).every(([k, d]) => k === team || d >= -o.tol))
        .slice(0, o.perStep)
        .map((t) => ({
          date: st.date,
          moves: [{ player: rec.player, id: rec.id, from: tgt.team, to: team },
            ...Object.entries(t.routing).flatMap(([to, ps]) => ps.map((p) => ({ player: p.player, id: p.id, from: team, to })))],
          dTeam: t.delta[team],
        }));
    });
  }
  /* trades that take `team` to or under a line (or a custom level on the same measure) */
  const _under = new WeakMap();     // per state: the same search asked twice (goal "under" and an apron) runs once
  function underCands(st, team, line, level, o) {
    const memo = _under.get(st) || new Map(), key = [team, line, level, o.tol, [...(o.protect || [])].sort().join(","), o.allowCore, (o.keep || []).join(",")].join("|");
    if (!_under.has(st)) _under.set(st, memo);
    if (!memo.has(key)) memo.set(key, underRaw(st, team, line, level, { ...o, perStep: 12 }));
    const r = memo.get(key);
    return r.already ? r : r.slice(0, o.perStep);
  }
  function underRaw(st, team, line, level, o) {
    return withState(st, () => {
      const u = E().enumerateUnder(team, line, { maxOut: 2, maxIn: 1, tol: o.tol, keep: o.keep, allowCore: o.allowCore,
        protect: [...(o.protect || [])], ...(typeof level === "number" ? { level } : {}) });
      if (u.already) return { already: true };
      return u.trades.slice(0, o.perStep).map((t) => ({
        date: st.date,
        moves: t.legs.flatMap((l) => [...l.outgoing.map((p) => ({ player: p.player, id: p.id, from: team, to: l.partner })),
          ...l.incoming.map((p) => ({ player: p.player, id: p.id, from: l.partner, to: team }))]),
        dTeam: -t.cost,
      }));
    });
  }
  /* trades that could make room for acquiring `tgt`: under an apron, a margin under a hard cap, or
     enough room under the line an existing exception needs. Each comes with its reason. */
  function flexLevels(st, team, tgt) {
    return withState(st, () => {
      const S = E().S, ap = E().apronSalary(team), out = [];
      const rec = tgt ? recOf(st, tgt.team, tgt.player) : null, sal = rec ? E().tradeSalaryIn(rec) : 0;
      const room = (lv) => lv < ap && ap - lv < 30e6;
      if (ap > S.apron2) out.push({ line: "apron2", why: "apron2" });
      if (ap > S.apron1) out.push({ line: "apron1", why: "apron1" });
      const H = E().hardCapLine(team);
      if (H && sal) { const lv = H - Math.round(0.2 * sal + 250000); if (room(lv)) out.push({ line: "apron2", level: lv, why: "hardcap" }); }
      for (const t of (E().usableTpesFor || E().tpesFor)(team)) if (sal && t.amount >= sal) {
        const lv = (t.line ? E().lineVal(t.line) : S.apron2) - sal;
        if (room(lv) && !out.some((x) => x.level === lv)) out.push({ line: "apron2", level: lv, why: "tpe", tpe: t.from });
      }
      return out;
    });
  }
  const sigOf = (steps) => steps.map((s) => s.trade.date + ":" + s.trade.moves.map((m) => m.from + ">" + m.to + ":" + m.player).sort().join(",")).join(" / ");
  const measure = (st, team, line) => withState(st, () => (line === "apron1" || line === "apron2" ? E().apronSalary(team) : E().teamSalary(team)));
  const lineLevel = (line) => E().LINES[line]();
  /* the goal's required trades, in order: one per target. "Get under a line" is a condition on the
     states (see underOk), met by a trade of its own or by the acquisition itself. */
  function needsOf(goal) {
    const t = goal.targets || [];
    return (goal.kind === "two" ? t.slice(0, 2) : t.slice(0, 1)).map((k) => ({ kind: "acq", target: k }));
  }
  /* goal "under": the team is under the line after some step (or at the start) up to the last
     acquisition, and with stay, after every step from then on. states = [start, after step 1, ...] */
  function underOk(goal, team, states) {
    const L = goal.level ?? lineLevel(goal.line);
    const under = states.map((x) => measure(x, team, goal.line) <= L + 0.5), k = under.indexOf(true);
    if (k < 0) return { ok: false, error: `${team} never gets under ${LINE_WORD[goal.line] || "the line"}.` };
    if (goal.stay && under.slice(k).some((u) => !u)) return { ok: false, error: `${team} goes back over ${LINE_WORD[goal.line] || "the line"}.` };
    return { ok: true, at: k };
  }
  const tgtOf = (key) => { const i = key.indexOf("|"); return { team: key.slice(0, i), player: key.slice(i + 1) }; };
  /* where a target is on a state (he may have moved in an earlier step) */
  function locate(st, name) {
    for (const [t, ps] of Object.entries(st.rosters)) if (ps.some((p) => p.player === name)) return t;
    return null;
  }

  /* Bounded search. goal = { kind: "get" | "under" | "two", team, targets: ["TEAM|Player"], line, stay,
     anyOrder }. opts = { maxMoves (2..3), tol (wins a partner may give up per trade), maxOut (players
     the team sends for a target), perStep (options kept per step), beam (partial plans kept per
     depth), keep: ["TEAM|Player"] off the table, allowCore, start (state), pause: async fn, onProgress }.
     Steps: "acq" gets a target; "under" gets the team under the goal's line (goal "under" only);
     "flex" makes room (under an apron, under a hard cap, or room for an exception) and is kept only
     when the trade after it is illegal without it. Score: wins the team gives up, trade by trade (a
     trade that gains value doesn't offset one that loses it), plus MOVE_COST for each trade beyond
     one per target; ties go to fewer trades, then the bigger net gain.
     HEURISTIC: each step keeps only its `perStep` cheapest options and each depth its `beam` cheapest
     partial plans, so a cheaper plan can be missed. Every plan returned is replayed by verifyPlan. */
  async function search(goal, opts = {}) {
    const o = { maxMoves: 2, tol: 0.5, maxOut: 3, perStep: 6, beam: 8, keep: [], allowCore: false, ...opts };
    o.keepSet = new Set(o.keep);
    const start = o.start || snapshot();
    const team = goal.team, stats = { states: 0, candidates: 0, checked: 0, rejected: 0, ms: 0 };
    const t0 = Date.now();
    const pause = o.pause || (async () => {});
    if (start.date > DEADLINE) return { plans: [], stats, closed: true, start };
    const orders = goal.kind === "two" && goal.anyOrder !== false && (goal.targets || []).length === 2
      ? [goal.targets, [goal.targets[1], goal.targets[0]]] : [goal.targets || []];
    const isUnder = goal.kind === "under", L = isUnder ? (goal.level ?? lineLevel(goal.line)) : null;
    const below = (st) => measure(st, team, goal.line) <= L + 0.5;
    const done = [], seen = new Set();
    let directFound = null;
    for (const targets of orders) {
      const need = needsOf({ ...goal, targets });
      if (!need.length) continue;
      const spare = Math.max(0, o.maxMoves - need.length);
      const scoreOf = (n) => n.cost + MOVE_COST * n.preps;
      let frontier = [{ st: start, steps: [], states: [], cost: 0, net: 0, next: 0, preps: 0, acquired: new Set(), under: !isUnder || below(start) }];
      for (let depth = 0; depth < o.maxMoves && frontier.length; depth++) {
        const children = [];
        for (const node of frontier) {
          await pause();
          stats.states++;
          o.onProgress && o.onProgress(stats);
          let nx = node.next;
          // a target who already came over in an earlier step needs no trade of his own
          while (nx < need.length && locate(node.st, tgtOf(need[nx].target).player) === team) nx++;
          if (nx >= need.length) continue;
          const name = tgtOf(need[nx].target).player, where = locate(node.st, name);
          if (!where) continue;
          const tgt = { team: where, player: name };
          const protect = new Set([...node.acquired, ...[...o.keepSet].filter((k) => k.startsWith(team + "|")).map((k) => k.slice(team.length + 1))]);
          const roomLeft = node.preps < spare && depth < o.maxMoves - 1;
          const cands = [], dates = datesFor(node.st, team, tgt);
          for (const date of dates) {
            // each enumeration below can take a second: let the page paint and take clicks between them
            await pause();
            const st = atDate(node.st, date);
            acqCands(st, team, tgt, { ...o, protect }).forEach((c) => cands.push({ ...c, kind: "acq", why: { target: need[nx].target, player: tgt.player, from: tgt.team } }));
            // trades that make room are slower to search: the first two dates only
            if (!roomLeft || dates.indexOf(date) > 1) continue;
            if (isUnder && !node.under) {
              await pause();
              const u = underCands(st, team, goal.line, goal.level, { ...o, protect });
              if (!u.already) u.forEach((c) => cands.push({ ...c, kind: "under", why: { line: goal.line, level: goal.level } }));
            }
            for (const lv of flexLevels(st, team, tgt)) {
              await pause();
              const u = underCands(st, team, lv.line, lv.level, { ...o, perStep: Math.max(2, Math.ceil(o.perStep / 2)), protect });
              if (!u.already) u.forEach((c) => cands.push({ ...c, kind: "flex", why: { ...lv, forTarget: tgt.player } }));
            }
          }
          const okMoves = new Set();      // the same trade legal on two dates: keep the earliest
          for (const c of cands) {
            stats.candidates++;
            const trade = { date: c.date, moves: c.moves };
            const sig = sigOf([...node.steps, { trade }]), msig = sigOf([{ trade: { date: "", moves: c.moves } }]);
            if (seen.has(sig) || okMoves.has(msig)) continue;
            seen.add(sig);
            stats.checked++;
            const a = applyTrade(node.st, trade);
            if (!a.ok) { stats.rejected++; continue; }
            okMoves.add(msig);
            // a trade that makes room is kept only when the trade after it is illegal without it
            const last = node.steps[node.steps.length - 1];
            if (last && last.kind === "flex" && c.kind !== "flex") {
              const without = applyTrade(node.states[node.states.length - 1], trade);
              if (without.ok) { stats.unneeded = (stats.unneeded || 0) + 1; continue; }
            }
            // likewise a trade that only gets under the line, when the acquisition alone would do it
            if (last && last.kind === "under" && c.kind === "acq") {
              const without = applyTrade(node.states[node.states.length - 1], trade);
              if (without.ok && below(without.state)) { stats.unneeded = (stats.unneeded || 0) + 1; continue; }
            }
            const nowUnder = !isUnder || below(a.state);
            // "and stay under": once under the line, no later trade may take the team back over
            if (isUnder && goal.stay && node.under && !nowUnder) continue;
            if (c.kind === "under" && !nowUnder) continue;
            const step = { trade, kind: c.kind, why: c.why, dTeam: c.dTeam, status: a.v.status };
            // cost: wins given up; a trade that gains value doesn't offset another that loses it
            const child = { st: a.state, steps: [...node.steps, step], states: [...node.states, node.st], cost: node.cost + Math.max(0, -c.dTeam), net: node.net + c.dTeam,
              next: c.kind === "acq" ? nx + 1 : nx, preps: node.preps + (c.kind === "acq" ? 0 : 1), under: node.under || nowUnder,
              acquired: new Set([...node.acquired, ...c.moves.filter((m) => m.to === team).map((m) => m.player)]) };
            let n2 = child.next;
            while (n2 < need.length && locate(child.st, tgtOf(need[n2].target).player) === team) n2++;
            if (n2 >= need.length) { if (child.under) done.push({ ...child, targets, score: scoreOf(child) }); }
            else children.push(child);
          }
        }
        children.sort((a, b) => scoreOf(a) - scoreOf(b) || a.steps.length - b.steps.length || b.net - a.net);
        // keep a mix: the cheapest partial plans of each kind of last step (get under the line, make
        // room for a target, acquire), taken in turn, so cheap "barely under the line" trades can't
        // crowd out the "make room" trade a later acquisition needs
        const byKind = new Map();
        for (const c of children) { const k = c.steps[c.steps.length - 1].kind; if (!byKind.has(k)) byKind.set(k, []); byKind.get(k).push(c); }
        const lists = [...byKind.values()], mixed = [];
        for (let i = 0; mixed.length < o.beam && lists.some((l) => i < l.length); i++) for (const l of lists) if (i < l.length && mixed.length < o.beam) mixed.push(l[i]);
        frontier = mixed;
      }
      if (directFound === null) directFound = done.filter((p) => !p.preps).length;
    }
    // rank: wins given up, plus half a win for each trade beyond the goal's own; then fewer trades
    done.sort((a, b) => a.score - b.score || a.steps.length - b.steps.length || b.net - a.net);
    const uniq = [], sigs = new Set();
    for (const p of done) { const s = sigOf(p.steps); if (!sigs.has(s)) { sigs.add(s); uniq.push(p); } }
    // replay each plan from the start, step by step, before it is shown
    const plans = [];
    for (const p of uniq) {
      if (plans.length >= (o.maxPlans || 8)) break;
      await pause();
      const plan = { goal: { ...goal, targets: p.targets }, team, steps: p.steps.map((s) => ({ trade: s.trade, kind: s.kind, why: s.why })), cost: p.cost, net: p.net, score: p.score, preps: p.preps };
      const ver = verifyPlan(plan, start);
      if (!ver.ok) { stats.replayFailed = (stats.replayFailed || 0) + 1; continue; }
      plan.verified = ver;
      plans.push(plan);
    }
    stats.ms = Date.now() - t0;
    stats.complete = done.length;
    return { plans, stats, start, direct: directFound, bounds: { maxMoves: o.maxMoves, perStep: o.perStep, beam: o.beam, maxOut: o.maxOut, tol: o.tol } };
  }

  /* Replay a plan from `start`: dates in order and by the deadline, every step legal (robustVerdict)
     on the state the steps before it leave, and the goal met at the end. Returns
     {ok, status, steps:[{status, v, r, sides, added, before, after, teams}], final, error, failedAt}. */
  function verifyPlan(plan, start) {
    const team = plan.team || plan.goal.team, out = [];
    let st = start, status = "legal", prev = start.date;
    for (let i = 0; i < plan.steps.length; i++) {
      const tr = plan.steps[i].trade, date = tr.date || prev;
      if (date < prev) return { ok: false, failedAt: i, steps: out, error: `Step ${i + 1} is dated before the step it follows.` };
      if (date > DEADLINE) return { ok: false, failedAt: i, steps: out, error: `Step ${i + 1} is after the trade deadline.` };
      const teams = tradeTeams(tr);
      const before = Object.fromEntries(teams.map((t) => [t, teamView(atDate(st, date), t)]));
      const a = applyTrade(st, { ...tr, date });
      if (!a.ok) return { ok: false, failedAt: i, steps: out, error: a.error || "illegal", v: a.v };
      const after = Object.fromEntries(teams.map((t) => [t, teamView(a.state, t)]));
      // a step that follows a room-making trade: what goes wrong without that trade
      let without = null;
      if (i > 0 && plan.steps[i - 1].kind === "flex") {
        const w = applyTrade(out[i - 1].stateBefore, { ...tr, date });
        without = w.ok ? { ok: true } : { ok: false, codes: w.r ? [...new Set(w.r.findings.filter((f) => f.sev === "error").map((f) => f.code))] : [],
          msgs: w.r ? w.r.findings.filter((f) => f.sev === "error").map((f) => f.msg) : [w.error] };
        if (without.ok) return { ok: false, failedAt: i - 1, steps: out, error: `Step ${i} isn't needed: step ${i + 1} is legal without it.` };
        out[i - 1].unlocks = without;
      }
      out.push({ status: a.v.status, v: a.v, r: a.r, sides: a.sides, added: a.added, before, after, teams, date, stateBefore: atDate(st, date), stateAfter: a.state });
      status = worst(status, a.v.status);
      st = a.state; prev = date;
    }
    // the goal itself
    const g = plan.goal || {};
    for (const k of g.targets || []) {
      const name = tgtOf(k).player;
      if (!(st.rosters[team] || []).some((p) => p.player === name)) return { ok: false, steps: out, error: `${name} doesn't end on ${team}.` };
    }
    if (g.kind === "under") {
      const u = underOk(g, team, [start, ...out.map((x) => x.stateAfter)]);
      if (!u.ok) return { ok: false, steps: out, error: u.error };
    }
    return { ok: true, status, steps: out, final: st };
  }

  /* ---------------- certificate ---------------- */
  const pick = (p) => ({ player: p.player, id: p.id ?? null, salary: p.salary, ui: p.ui || 0, min: !!p.min, ms: !!p.ms, yrs: p.yrs || [p.salary], rx: !!p.rx });
  function teamSnap(st, t) {
    return withState(st, () => {
      const a = st.adj[t] || {}, ts = E().teamSalary(t), ap = E().apronSalary(t);
      const restrict = {};
      for (const [k, r] of Object.entries(st.rules.restrict || {})) if (k.startsWith(t + "|") && r.until > st.date) restrict[k.slice(t.length + 1)] = { until: r.until, kind: r.kind };
      return { teamSalary: ts, apronSalary: ap, band: E().payrollBand(t).slice(), apronBand: E().apronBand(t).slice(),
        hardCap: (st.rules.hardCaps || {})[t] || null, taxpayerMLE: E().usedTaxpayerMLE(t), cash: E().cashSoFar(t),
        tpe: ((st.rules.tpe || {})[t] || []).filter((x) => st.date < x.expires).map((x) => ({ from: x.from, amount: x.amount, expires: x.expires, prior: !!x.prior, sign_and_trade: !!x.sign_and_trade })),
        roster: (st.rosters[t] || []).map(pick), restrict, incUnknown: !!a.inc_unknown };
    });
  }
  function certificate(plan, start) {
    const ver = plan.verified || verifyPlan(plan, start);
    if (!ver.ok) throw new Error("plan does not verify: " + ver.error);
    const S = E().S, teams = [...new Set(plan.steps.flatMap((s) => tradeTeams(s.trade)))];
    const st0 = start;
    const team = plan.team || plan.goal.team;
    return {
      format: "cap-lab-plan", version: 1, season: S.name,
      dataAsOf: (window.RULES && window.RULES.asOf) || null, appVersion: window.APP_V || null, generated: new Date().toISOString(),
      constants: { cap: S.cap, tax: S.tax, apron1: S.apron1, apron2: S.apron2, cashLimit: S.cashLimit, rosterMax: S.rosterMax, rosterMin: S.rosterMin,
        tiers: S.tiers.map((t) => ({ ub: Number.isFinite(t.ub) ? t.ub : null, pct: t.pct, flat: t.flat })), tpeBuffer: E().TPE_BUFFER, roomCushion: E().ROOM_CUSHION,
        tradeDeadline: DEADLINE, minAggOpen: "2026-12-15", regSeasonOpen: E().REG_SEASON_OPEN },
      goal: { kind: plan.goal.kind || "get", team, targets: plan.goal.targets || [], line: plan.goal.line || null, stay: !!plan.goal.stay },
      start: { date: st0.date, teams: Object.fromEntries(teams.map((t) => [t, teamSnap(st0, t)])) },
      steps: ver.steps.map((s, i) => ({
        n: i + 1, date: s.date, kind: plan.steps[i].kind || "acq", why: whyText(plan, i, ver), unlocks: s.unlocks ? s.unlocks.codes : null,
        moves: plan.steps[i].trade.moves.map((m) => ({ player: m.player, id: m.id ?? null, from: m.from, to: m.to })),
        cash: (plan.steps[i].trade.cash || []).map((c) => ({ from: c.from, to: c.to, amt: c.amt })),
        picks: (plan.steps[i].trade.picks || []).map((p) => ({ y: p.y, r: p.r, orig: p.orig, from: p.from, to: p.to })),
        verdict: s.status, needs: (s.v.needs || []).map((n) => n.what),
        perTeam: s.r.perTeam.map((pt) => ({ abbr: pt.abbr, teamSalaryBefore: pt.before, teamSalaryAfter: pt.after,
          apronSalaryBefore: s.before[pt.abbr] ? s.before[pt.abbr].apronSalary : null, apronSalaryAfter: pt.afterApron, tradeSalaryIn: pt.inTrade,
          hardCapBefore: pt.hardCap || null, hardCapAfter: pt.hardCapAfter || null, triggers: (pt.triggers || []).map((w) => ({ line: w.line, text: w.text })),
          groups: pt.groups || [], tpeUsed: (pt.tpeUsed || []).map((u) => ({ from: u.from, amount: u.amount, used: u.used })) })),
        restrictionsAdded: s.added,
        after: Object.fromEntries(s.teams.map((t) => [t, teamSnap(s.stateAfter, t)])),
      })),
      final: (() => { const v = teamView(ver.final, team); return { team, teamSalary: v.teamSalary, apronSalary: v.apronSalary, hardCap: v.hardCap, roster: ver.final.rosters[team].map((p) => p.player) }; })(),
    };
  }

  /* ---------------- words ---------------- */
  const LINE_WORD = { cap: "the cap", tax: "the tax", apron1: "the 1st apron", apron2: "the 2nd apron" };
  function whyText(plan, i, ver) {
    const s = plan.steps[i], w = s.why || {}, team = plan.team || plan.goal.team, M = (x) => E().fmtM(x);
    const u = ver && ver.steps[i] && ver.steps[i].unlocks;
    if (s.kind === "flex" && plan.goal && plan.goal.kind === "under" && ver && ver.steps[i] && !s._noGoalNote) {
      const g = plan.goal, L = g.level ?? lineLevel(g.line), a = ver.steps[i].after && ver.steps[i].after[team];
      const v = a && (g.line === "apron1" || g.line === "apron2" ? a.apronSalary : a.teamSalary);
      if (typeof v === "number" && v <= L + 0.5) return `${whyText({ ...plan, steps: plan.steps.map((x, j) => (j === i ? { ...x, _noGoalNote: true } : x)) }, i, ver)} It also gets ${team} under ${typeof g.level === "number" ? M(g.level) : LINE_WORD[g.line] || g.line}, the goal's first step.`;
    }
    if (s.kind === "flex" && u && u.msgs && u.msgs.length) return `${whyText(plan, i)} Without it, step ${i + 2} is not legal: ${u.msgs[0]}`;
    if (s.kind === "under") return typeof w.level === "number" ? `Gets ${team} under ${M(w.level)}, the goal's first step.` : `Gets ${team} under ${LINE_WORD[w.line] || w.line}, the goal's first step.`;
    if (s.kind === "flex") {
      if (w.why === "apron2") return `Makes room: gets ${team} under the 2nd apron before it trades for ${w.forTarget}.`;
      if (w.why === "apron1") return `Makes room: gets ${team} under the 1st apron before it trades for ${w.forTarget}.`;
      if (w.why === "hardcap") return `Makes room under ${team}'s hard cap (apron salary ${M(w.level)} or less) before it trades for ${w.forTarget}.`;
      if (w.why === "tpe") return `Makes room (apron salary ${M(w.level)} or less) so ${team} can absorb ${w.forTarget} into its ${w.tpe} exception without crossing the line that exception allows.`;
      return `Makes room for the next trade.`;
    }
    let also = "";
    const g = plan.goal || {};
    if (g.kind === "under" && ver && ver.steps[i]) {
      const L = g.level ?? lineLevel(g.line), m = (v) => (g.line === "apron1" || g.line === "apron2" ? v.apronSalary : v.teamSalary);
      const b = ver.steps[i].before[team], a = ver.steps[i].after[team];
      if (b && a && m(b) > L + 0.5 && m(a) <= L + 0.5) also = ` This trade also gets ${team} under ${LINE_WORD[g.line] || "the line"}.`;
    }
    return `Gets ${w.player || "the target"}${w.from ? ` from ${w.from}` : ""}.${also}`;
  }

  /* ---------------- links ---------------- */
  const b64u = (s) => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const unb64u = (s) => decodeURIComponent(escape(atob(s.replace(/-/g, "+").replace(/_/g, "/"))));
  /* a plan as a short link code: goal plus each step's date and moves; the receiver replays it */
  function encode(plan) {
    const g = plan.goal;
    return b64u(JSON.stringify({ v: 1, k: g.kind || "get", t: plan.team || g.team, x: g.targets || [], l: g.line || null, s: g.stay ? 1 : 0,
      p: plan.steps.map((s) => [s.trade.date, s.kind, s.trade.moves.map((m) => [m.from, m.player, m.to]), s.why || {}]) }));
  }
  function decode(code) {
    let o;
    try { o = JSON.parse(unb64u(String(code))); } catch (e) { return null; }
    if (!o || o.v !== 1 || typeof o.t !== "string" || !Array.isArray(o.p) || !o.p.length || o.p.length > 3) return null;
    const steps = [];
    for (const x of o.p) {
      if (!Array.isArray(x) || x.length < 3 || typeof x[0] !== "string" || !Array.isArray(x[2])) return null;
      const moves = x[2].map((m) => (Array.isArray(m) && m.length === 3 && m.every((y) => typeof y === "string") ? { from: m[0], player: m[1], to: m[2] } : null));
      if (moves.some((m) => !m)) return null;
      steps.push({ trade: { date: x[0], moves }, kind: ["under", "flex", "acq"].includes(x[1]) ? x[1] : "acq", why: x[3] && typeof x[3] === "object" ? x[3] : {} });
    }
    return { team: o.t, goal: { kind: ["get", "under", "two"].includes(o.k) ? o.k : "get", team: o.t, targets: Array.isArray(o.x) ? o.x.map(String) : [], line: o.l || null, stay: !!o.s }, steps };
  }
  /* a step as Trade Machine state {teams, send}, for the share card */
  function stepSt(trade) {
    const send = {};
    trade.moves.forEach((m) => (send[m.from + "|" + m.player] = m.to));
    return { teams: tradeTeams(trade), send };
  }

  window.PLAN = { DEADLINE, MOVE_COST, snapshot, withState, atDate, addMonths, tradeSides, applyTrade, teamView, search, verifyPlan,
    certificate, whyText, encode, decode, stepSt, tradeTeams, datesFor, flexLevels, worst };
})();
