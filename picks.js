/* Draft picks: who holds each future pick (window.PICKS, built from sources/picks.json), the pick
   rules a trade must pass, protections as a structure, and an approximate value per pick.
   Load after engine.js. validateTrade calls PICKS_ENG.check for any side with picksOut/picksIn.

   A pick reference is {y, r, orig} (draft year, round, original team), optionally with a protection
   the sending team adds: {top: N, roll: k, conv: "2nd" | "none" | "free"}. The pick goes to the
   receiver unless it lands in picks 1..N; then it rolls to the next draft with the same protection,
   k times, and after the last year becomes the sender's 2nd-round pick that year ("2nd"),
   nothing ("none"), or the next first unprotected ("free"). */
(function () {
  const FIRST = 2027, LAST = 2033;      // 2026-27 league year: the next seven drafts
  // The 2027 draft date isn't announced yet; an estimate (the day the engine assumes seasons are over).
  // From that day on, 2027 picks have been used and can't be traded.
  const DRAFT_DAY = "2027-06-24";
  const firstYear = () => (window.ENG && window.ENG.today && window.ENG.today() >= DRAFT_DAY ? FIRST + 1 : FIRST);
  const CLAUSE = {
    STEPIEN: "NBA By-Laws (Ted Stepien rule): a trade may not leave a team without a first-round pick in two consecutive future drafts, whichever way its protected picks turn out",
    SEVEN: "NBA trade rules (seven-year rule): draft picks may be traded at most seven drafts ahead",
    OWN: "A team may trade only draft picks it holds (and each pick once)",
    PROT: "Pick protections: a protection must name picks the team holds in every year it could roll to",
    FROZEN: "CBA Art. VII (second-apron penalties): a team that finishes a season above the second apron has its first-round pick seven drafts out frozen and can't trade it",
  };
  const key = (p) => p.y + "-" + p.r + "-" + p.orig;
  const ord = (r) => (r === 1 ? "1st" : "2nd");
  const label = (p) => `${p.y} ${p.orig} ${ord(p.r)}`;

  let _idx = null;
  function index() {
    if (_idx && _idx.src === window.PICKS) return _idx;
    const m = new Map();
    for (const s of (window.PICKS ? window.PICKS.picks : [])) m.set(key(s), s);
    return (_idx = { src: window.PICKS, m });
  }
  const slot = (p) => index().m.get(key(p)) || null;
  // a frozen first (window.PICKS.frozen): the team's own first in that draft can't be traded
  const frozen = (team, y) => !!(window.PICKS && window.PICKS.frozen && window.PICKS.frozen.picks.some((f) => f.team === team && f.y === y));
  const isFrozen = (p) => p.r === 1 && frozen(p.orig, p.y);
  // picks this team can trade in Cap Lab: held outright or with a published protection, and not frozen
  const tradable = (s) => (s.kind === "own" || s.kind === "owned" || (s.kind === "prot" && !!s.prot)) && !isFrozen(s);
  function teamPicks(team) {
    const all = window.PICKS ? window.PICKS.picks : [];
    return {
      held: all.filter((s) => s.holder === team && s.kind !== "swap" && s.kind !== "cond"),
      owed: all.filter((s) => s.orig === team && s.holder !== team && s.kind !== "swap" && s.kind !== "cond"),
      pending: all.filter((s) => (s.kind === "swap" || s.kind === "cond") && (s.orig === team || s.holder === team || (s.cands || []).includes(team))),
    };
  }
  // published protection -> {lo, hi, roll:[{y,lo,hi}], conv}; an added one -> the same shape
  function protOf(ref, s) {
    if (ref && ref.prot && ref.prot.top !== undefined) {
      const n = ref.prot.top, roll = [];
      for (let i = 1; i <= (ref.prot.roll || 0); i++) roll.push({ y: ref.y + i, lo: 1, hi: n });
      return { lo: 1, hi: n, roll, conv: ref.prot.conv || "none" };
    }
    return s && s.prot ? s.prot : null;
  }
  function protText(pr) {
    if (!pr) return "unprotected";
    const r = pr.lo === 1 ? (pr.hi === 14 ? "lottery protected" : `top-${pr.hi} protected`) : `protected ${pr.lo}-${pr.hi}`;
    const roll = pr.roll && pr.roll.length ? `, rolls to ${pr.roll.map((x) => x.y).join(", ")}` : "";
    const conv = pr.conv === "2nd" ? ", then a 2nd" : pr.conv === "free" ? ", then unprotected" : pr.conv === "none" ? ", then nothing" : "";
    return r + roll + conv;
  }

  /* ---- Stepien: does a team have a first-round pick in every pair of consecutive drafts? -------
     Each protected first a team owes (published, or added in this trade) is a chain of drafts: the
     protected year, each year it can roll to, and for "free" the year it becomes unprotected. It
     conveys in exactly one of those years (or never, unless it ends "free"); the team keeps its own
     first in the others. We check every combination of outcomes, so a lone rolling pick is fine
     (the team keeps one of the two years) but a rolling pick next to a traded first is not.
     Picks a team holds count only when certain: a protected pick it holds counts as missing (it
     might not convey), a swap leaves the original team a first, and so does the other side of a
     swap. A group of "more/less favorable of" picks whose candidates match the picks one to one
     gives each candidate one first; anything else counts as uncertain. */
  const MAX_SCEN = 4096;
  // years after the protected one in which a protection can still take the team's own first: each
  // roll year, and the year after the last one when it ends as an unprotected first ("free")
  function atRisk(y, pr) {
    const ys = (pr.roll || []).map((r) => r.y);
    if (pr.conv === "free") ys.push((ys.length ? ys[ys.length - 1] : y) + 1);
    return ys;
  }
  function firstsModel(team, changes) {
    const all = window.PICKS ? window.PICKS.picks : [];
    const credit = new Map();               // year -> certain firsts held by this team
    const add = (y, t) => { if (t === team) credit.set(y, (credit.get(y) || 0) + 1); };
    const out = new Set((changes && changes.out || []).map(key));
    const byYear = new Map(), chains = [], part = new Set();
    for (const s of all) if (s.r === 1) { if (!byYear.has(s.y)) byYear.set(s.y, []); byYear.get(s.y).push(s); }
    // published protected firsts this team owes. The source lists the team's own first in a year the
    // pick can roll to as a condition with no terms between the same teams: that is this chain's year.
    for (const s of all) if (s.r === 1 && s.kind === "prot" && s.prot && s.orig === team && s.holder !== team && !out.has(key(s))) {
      const who = new Set([team, s.holder, ...(s.cands || [])]);
      chains.push({ y: s.y, pr: s.prot });
      for (const y of atRisk(s.y, s.prot)) {
        const o = slot({ y, r: 1, orig: team });
        if (o && o.kind === "cond" && !(o.notes || []).length && o.holder === team && (o.cands || []).every((c) => who.has(c))) part.add(key(o));
      }
    }
    for (const [y, ss] of byYear) {
      const conds = [];
      for (const s of ss) {
        if (out.has(key(s)) || part.has(key(s))) continue;   // leaving in this trade, or part of a chain
        if (s.kind === "own" || s.kind === "owned") add(y, s.holder);
        else if (s.kind === "prot") { /* the holder can't count on it; a chain for the team that owes it */ }
        else if (s.kind === "swap") { if (!s.cands || s.cands.includes(s.orig)) add(y, s.orig); }
        else if (s.kind === "cond" && s.cands) {
          // the other side of a swap right: no terms of its own, and every other candidate's pick this
          // year is a swap. A swap exchanges firsts, so the original team ends up with one either way.
          const side = !(s.notes || []).length && s.holder === s.orig && s.cands.includes(s.orig) &&
            s.cands.every((c) => c === s.orig || (slot({ y, r: 1, orig: c }) || {}).kind === "swap");
          if (side) add(y, s.orig); else conds.push(s);
        }
      }
      // connected groups of conditional picks (shared candidates)
      const seen = new Set();
      for (const s of conds) {
        if (seen.has(s)) continue;
        const grp = [s], cands = new Set(s.cands); seen.add(s);
        for (let grew = true; grew;) {
          grew = false;
          for (const o of conds) if (!seen.has(o) && o.cands.some((c) => cands.has(c))) { seen.add(o); grp.push(o); o.cands.forEach((c) => cands.add(c)); grew = true; }
        }
        if (grp.length === cands.size && !grp.some((g) => (g.notes || []).some((n) => /protect/i.test(n)))) for (const c of cands) add(y, c);
      }
    }
    for (const ref of (changes && changes.in) || []) {
      const s = slot(ref);
      if (s && ref.r === 1 && !protOf(ref, s) && (s.kind === "own" || s.kind === "owned")) add(ref.y, team);
    }
    for (const ref of (changes && changes.out) || []) {
      const pr = ref.r === 1 && protOf(ref, slot(ref));
      if (pr && ref.orig === team) chains.push({ y: ref.y, pr });
    }
    // a chain takes the team's own first in its later years out of the certain count, and gives it
    // back in every year the pick doesn't convey (only if the team holds that first, once per year)
    const claimed = new Set();
    for (const c of chains) {
      c.years = [c.y, ...atRisk(c.y, c.pr)];
      c.back = c.years.filter((y, i) => {
        if (i === 0) return true;           // the protected year: the team keeps the pick if it's protected
        const own = slot({ y, r: 1, orig: team });
        if (!own || claimed.has(y) || out.has(key(own))) return false;
        if (part.has(key(own))) { claimed.add(y); return true; }          // never counted as certain
        const held = (own.kind === "own" || own.kind === "owned") && own.holder === team;
        if (held) { claimed.add(y); credit.set(y, credit.get(y) - 1); }
        return held;
      });
      c.outcomes = c.pr.conv === "free" ? c.years : [...c.years, null];   // null: never conveys
    }
    return { credit, chains };
  }
  // years that might lack a first, per combination of chain outcomes: calls f(has) for each, has(y) -> bool
  function scenarios(team, changes, f) {
    const { credit, chains } = firstsModel(team, changes);
    let n = 1; for (const c of chains) n *= c.outcomes.length;
    if (n > MAX_SCEN) { f((y) => (credit.get(y) || 0) >= 1); return; }   // too many: every chain counts as gone
    const pick = chains.map(() => 0);
    for (let i = 0; i < n; i++) {
      let r = i;
      for (let j = 0; j < chains.length; j++) { pick[j] = r % chains[j].outcomes.length; r = Math.floor(r / chains[j].outcomes.length); }
      const got = new Map(credit);
      chains.forEach((c, j) => { const t = c.outcomes[pick[j]]; for (const y of c.back) if (y !== t) got.set(y, (got.get(y) || 0) + 1); });
      f((y) => (got.get(y) || 0) >= 1);
    }
  }
  // years in which a team is certain to have a first (in every outcome)
  function sureFirsts(team, changes) {
    const sure = new Set();
    for (let y = FIRST; y <= LAST; y++) sure.add(y);
    scenarios(team, changes, (has) => { for (let y = FIRST; y <= LAST; y++) if (!has(y)) sure.delete(y); });
    return sure;
  }
  // first years y of consecutive drafts (y, y+1) with no first in some outcome; the draft after the
  // window is assumed owned
  function stepienGaps(team, changes) {
    const g = new Set();
    scenarios(team, changes, (has) => { for (let y = firstYear(); y < LAST; y++) if (!has(y) && !has(y + 1)) g.add(y); });
    return [...g].sort();
  }
  // consecutive drafts (y, y+1) neither of which is certain, from a sureFirsts set (stricter than
  // stepienGaps: it doesn't know a lone rolling pick conveys in only one of its years)
  function gaps(sure) {
    const g = [];
    for (let y = firstYear(); y < LAST; y++) if (!sure.has(y) && !sure.has(y + 1)) g.push(y);
    return g;
  }

  /* ---- input shape for a pick reference (engine's shapeProblem calls this) ---- */
  function shape(p, where) {
    if (p === null || typeof p !== "object" || Array.isArray(p)) return `${where}: a pick must be an object`;
    if (!Number.isInteger(p.y)) return `${where}: y must be a draft year`;
    if (p.r !== 1 && p.r !== 2) return `${where}: r must be 1 or 2`;
    if (typeof p.orig !== "string") return `${where}: orig must be a team code`;
    if (p.prot !== undefined) {
      const q = p.prot;
      if (q === null || typeof q !== "object") return `${where}: prot must be an object`;
      if (!Number.isInteger(q.top) || q.top < 1 || q.top > 29) return `${where}: prot.top must be 1 to 29`;
      if (q.roll !== undefined && !(Number.isInteger(q.roll) && q.roll >= 0 && q.roll <= 6)) return `${where}: prot.roll must be 0 to 6`;
      if (q.conv !== undefined && !["2nd", "none", "free"].includes(q.conv)) return `${where}: prot.conv must be 2nd, none or free`;
    }
    return null;
  }

  /* ---- the rules, for validateTrade ---- */
  function check(sides, findings, opts = {}) {
    const any = sides.some((s) => (s.picksOut || []).length || (s.picksIn || []).length);
    if (!any) return;
    const err = (code, abbr, msg, clause, extra = {}) => findings.push({ sev: "error", code, abbr, msg, clause, ...extra });
    if (!window.PICKS) { err("PICKS_UNAVAILABLE", sides[0].abbr, "Draft pick data isn't loaded, so picks can't be checked.", CLAUSE.OWN); return; }
    const sentBy = new Map();
    for (const side of sides) for (const p of side.picksOut || []) {
      const k = key(p), s = slot(p), L = label(p);
      if (sentBy.has(k)) err("PICK_DUPLICATE", side.abbr, `The ${L} appears more than once in this trade.`, CLAUSE.OWN, { pick: k });
      sentBy.set(k, side.abbr);
      if (p.y < firstYear()) { err("PICK_YEAR", side.abbr, `The ${p.y} draft has already happened.`, CLAUSE.SEVEN, { pick: k }); continue; }
      if (p.y > LAST) { err("PICK_YEAR", side.abbr, `The ${L} is more than seven drafts ahead (the furthest tradable now is ${LAST}).`, CLAUSE.SEVEN, { pick: k }); continue; }
      if (!s) { err("PICK_UNKNOWN", side.abbr, `There is no ${L}.`, CLAUSE.OWN, { pick: k }); continue; }
      if (s.kind === "swap" || s.kind === "cond") { err("PICK_CONDITIONAL", side.abbr, `The ${L} is tied to a pending condition (${(s.notes || ["see source"])[0]}); Cap Lab doesn't trade conditional picks.`, CLAUSE.OWN, { pick: k }); continue; }
      if (s.holder !== side.abbr) { err("PICK_NOT_OWNED", side.abbr, `${side.abbr} doesn't hold the ${L} (${s.holder} does).`, CLAUSE.OWN, { pick: k }); continue; }
      if (isFrozen(p)) { err("PICK_FROZEN", side.abbr, `The ${L} is frozen (${p.orig} finished a season above the second apron), so it can't be traded.`, CLAUSE.FROZEN, { pick: k }); continue; }
      if (p.prot) {
        if (p.r !== 1 || s.kind !== "own") { err("PICK_PROT", side.abbr, `Only a team's own unencumbered first can get a new protection here; the ${L} is ${s.kind === "prot" ? "already protected" : "not its own first"}.`, CLAUSE.PROT, { pick: k }); continue; }
        const roll = p.prot.roll || 0, end = p.y + roll;
        if (end > LAST) err("PICK_YEAR", side.abbr, `The protection on the ${L} could roll to ${end}, more than seven drafts ahead.`, CLAUSE.SEVEN, { pick: k });
        const sent = new Set((side.picksOut || []).map(key));
        for (let y = p.y + 1; y <= Math.min(end, LAST); y++) {
          const o = slot({ y, r: 1, orig: side.abbr });
          if (!o || o.kind !== "own" || o.holder !== side.abbr || sent.has(key(o))) err("PICK_PROT", side.abbr, `The ${L} could roll to ${y}, but ${side.abbr} doesn't hold its own ${y} first free and clear.`, CLAUSE.PROT, { pick: k });
        }
        // a protection can't roll into, or turn into, a frozen first
        const fz = [];
        for (let y = p.y + 1; y <= Math.min(end, LAST); y++) if (frozen(side.abbr, y)) fz.push(y);
        if (p.prot.conv === "free" && end + 1 <= LAST && frozen(side.abbr, end + 1)) fz.push(end + 1);
        for (const y of fz) err("PICK_FROZEN", side.abbr, `The ${L} could become ${side.abbr}'s ${y} first, which is frozen (finished a season above the second apron).`, CLAUSE.FROZEN, { pick: k });
        if (p.prot.conv === "2nd") {
          const o = slot({ y: end, r: 2, orig: side.abbr });
          if (end <= LAST && (!o || o.kind !== "own" || o.holder !== side.abbr || sent.has(key(o)))) err("PICK_PROT", side.abbr, `The ${L} turns into ${side.abbr}'s ${end} 2nd if it never conveys, and ${side.abbr} doesn't hold that pick.`, CLAUSE.PROT, { pick: k });
        }
        if (p.prot.conv === "free") {
          const o = slot({ y: end + 1, r: 1, orig: side.abbr });
          if (end + 1 > LAST) err("PICK_YEAR", side.abbr, `The ${L} would become an unprotected ${end + 1} first, more than seven drafts ahead.`, CLAUSE.SEVEN, { pick: k });
          else if (!o || o.kind !== "own" || o.holder !== side.abbr || sent.has(key(o))) err("PICK_PROT", side.abbr, `The ${L} turns into ${side.abbr}'s unprotected ${end + 1} first if it never conveys, but ${side.abbr} doesn't hold that pick free and clear.`, CLAUSE.PROT, { pick: k });
        }
      }
    }
    if (!opts.side) {
      const got = new Map();
      for (const side of sides) for (const p of side.picksIn || []) {
        const k = key(p);
        if (sentBy.get(k) === side.abbr) err("PICK_OWN_TEAM", side.abbr, `The ${label(p)} can't go to the team sending it.`, CLAUSE.OWN, { pick: k });
        else if (!sentBy.has(k)) err("PICK_NOT_SENT", side.abbr, `The ${label(p)} comes in to ${side.abbr} but nobody sends it.`, CLAUSE.OWN, { pick: k });
        if (got.has(k)) err("PICK_DUPLICATE", side.abbr, `The ${label(p)} goes to two teams.`, CLAUSE.OWN, { pick: k });
        got.set(k, side.abbr);
      }
      for (const [k, from] of sentBy) if (!got.has(k)) err("PICK_NO_DEST", from, `A pick ${from} sends (${k}) has no destination.`, CLAUSE.OWN, { pick: k });
    }
    // Stepien, per team whose firsts change; only gaps this trade creates are its fault
    for (const side of sides) {
      const outs = (side.picksOut || []).filter((p) => p.r === 1), ins = (side.picksIn || []).filter((p) => p.r === 1);
      if (!outs.length) continue;
      // a protected incoming pick is protected the way its sender set it
      const insFull = ins.map((p) => { for (const o of sides) for (const q of o.picksOut || []) if (key(q) === key(p)) return q; return p; });
      const before = new Set(stepienGaps(side.abbr)), after = stepienGaps(side.abbr, { out: outs, in: insFull });
      const fresh = after.filter((y) => !before.has(y));
      // a slot whose published terms never name its own team may be misread (fetch_picks.unclear)
      const doubt = window.PICKS.picks.some((s) => s.unclear && s.r === 1 && fresh.some((y) => s.y === y || s.y === y + 1) &&
        (s.orig === side.abbr || s.holder === side.abbr || (s.cands || []).includes(side.abbr)));
      if (fresh.length) err("STEPIEN", side.abbr,
        `${side.abbr} could end up with no first-round pick in ${fresh.map((y) => y + " and " + (y + 1)).join(", ")} (checked for every way its protected picks could convey; conditional picks count as possibly gone).${doubt ? " Some of these picks' published terms may be misread." : ""}`, CLAUSE.STEPIEN, { years: fresh });
    }
  }

  /* ---- value: standings projection + lottery + a draft-slot value curve -----------------------
     Team strength is the summed Cap Lab APM + BPM value of its roster, turned into projected wins
     (mean 41, sd 12) and pulled toward average for later drafts. Each simulated season draws every
     team's wins, runs the four-pick lottery among the 14 worst teams (2019 odds) and orders the rest
     by record. A slot is worth slotWins(n): rough wins above replacement over a rookie contract
     (four seasons), #1 about 12.5, #10 about 4.5, #30 about 1.1, #60 about 0.5. An approximation. */
  const LOTTO = [140, 140, 140, 125, 105, 90, 75, 60, 45, 30, 20, 15, 10, 5];
  const slotWins = (n) => 10.5 * Math.exp(-(n - 1) / 7) + 2 * Math.exp(-(n - 1) / 40);
  const NSIM = 2000;
  function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  function gauss(u) { let a = 0; while (!a) a = u(); return Math.sqrt(-2 * Math.log(a)) * Math.cos(2 * Math.PI * u()); }
  let _sim = null;
  const _simBy = new WeakMap();
  function strengths() {
    const R = window.ROSTERS, teams = Object.keys(R).sort();
    const val = (p) => (p && typeof p.v === "number" ? Math.max(0, p.v) : 0);
    const s = teams.map((t) => R[t].reduce((a, p) => a + val(p), 0));
    const m = s.reduce((a, x) => a + x, 0) / s.length, sd = Math.sqrt(s.reduce((a, x) => a + (x - m) ** 2, 0) / s.length) || 1;
    return { teams, z: s.map((x) => (x - m) / sd) };
  }
  function simulate() {
    if (_sim && _sim.src === window.ROSTERS) return _sim;
    // one lottery simulation per set of rosters (the team-value page switches between rewound ones)
    if (_simBy.has(window.ROSTERS)) return (_sim = _simBy.get(window.ROSTERS));
    const { teams, z } = strengths(), N = teams.length, out = {};
    for (let y = FIRST; y <= LAST + 1; y++) {
      const k = y - FIRST, u = rng(1000 + y);
      const sd = Math.min(12, Math.sqrt(9 + 49 * k));
      const p1 = teams.map(() => new Float64Array(31)), c2 = teams.map(() => new Float64Array(31)), pr = teams.map(() => new Float64Array(31));
      const w = new Float64Array(N), idx = [...Array(N).keys()];
      for (let i = 0; i < NSIM; i++) {
        for (let t = 0; t < N; t++) w[t] = 41 + 12 * z[t] * Math.pow(0.6, k) + sd * gauss(u);
        idx.sort((a, b) => w[a] - w[b]);                     // worst record first
        const slotOf = new Array(N), lot = idx.slice(0, 14), wts = LOTTO.slice();
        const win = [];
        for (let d = 0; d < 4; d++) {
          let tot = 0; for (let j = 0; j < 14; j++) tot += wts[j];
          let x = u() * tot, j = 0;
          while (j < 13 && x >= wts[j]) { x -= wts[j]; j++; }
          while (!wts[j]) j--;               // float edge at the end of the table
          win.push(lot[j]); wts[j] = 0;
        }
        win.forEach((t, d) => (slotOf[t] = d + 1));
        let n = 5;
        for (let r = 0; r < N; r++) { const t = idx[r]; if (slotOf[t] === undefined) slotOf[t] = n++; }
        for (let r = 0; r < N; r++) { const t = idx[r]; p1[t][slotOf[t]] += 1; c2[t][slotOf[t]] += slotWins(30 + r + 1); pr[t][r + 1] += 1; }
      }
      out[y] = {};
      teams.forEach((t, i) => {
        for (let n = 1; n <= 30; n++) { if (p1[i][n]) c2[i][n] /= p1[i][n]; p1[i][n] /= NSIM; pr[i][n] /= NSIM; }
        out[y][t] = { p1: p1[i], c2: c2[i], pr: pr[i] };
      });
    }
    _sim = { src: window.ROSTERS, d: out };
    _simBy.set(window.ROSTERS, _sim);
    return _sim;
  }
  // expected slot wins for a pick (ref or published slot); protections via the slot distribution
  function pickValue(ref) {
    const s = slot(ref) || ref, pr = protOf(ref, s);
    return valueOf(ref.y, ref.r, ref.orig, pr);
  }
  function valueOf(y, r, orig, pr) {
    const S = simulate().d, D = S[y] && S[y][orig];
    if (!D) return { value: 0, unprot: 0, convey: 0 };
    let v = 0, u = 0, conv = 0;
    if (r === 2) {
      for (let n = 1; n <= 30; n++) {
        const pick = 30 + n, x = slotWins(pick);
        u += D.pr[n] * x;
        if (!pr || pick < pr.lo || pick > pr.hi) { v += D.pr[n] * x; conv += D.pr[n]; }
      }
      return { value: v, unprot: u, convey: conv };
    }
    let fb = 0;
    if (pr) {
      if (pr.roll && pr.roll.length) fb = valueOf(pr.roll[0].y, 1, orig, { ...pr, lo: pr.roll[0].lo, hi: pr.roll[0].hi, roll: pr.roll.slice(1) }).value;
      else if (pr.conv === "free") fb = valueOf(y + 1, 1, orig, null).value;
    }
    for (let n = 1; n <= 30; n++) {
      const x = slotWins(n);
      u += D.p1[n] * x;
      const kept = pr && n >= pr.lo && n <= pr.hi;
      if (!kept) { v += D.p1[n] * x; conv += D.p1[n]; }
      else v += D.p1[n] * (pr.roll && pr.roll.length || pr.conv === "free" ? fb : pr.conv === "2nd" ? D.c2[n] : 0);
    }
    return { value: v, unprot: u, convey: conv };
  }
  /* reuse one set of rosters' lottery simulation for another (the team-value page's rewound worlds
     move a few players, which barely moves any team's lottery odds) */
  function shareSim(from, to) { const S = _simBy.get(from) || (from === window.ROSTERS ? simulate() : null); if (S) _simBy.set(to, S); }
  // probability a team's first lands in each slot (1..30) for a draft
  const slotOdds = (y, team) => { const D = simulate().d[y]; return D && D[team] ? Array.from(D[team].p1).slice(1) : null; };

  window.PICKS_ENG = { FIRST, LAST, DRAFT_DAY, firstYear, CLAUSE, key, label, slot, frozen, isFrozen, tradable, teamPicks, protOf, protText, sureFirsts, stepienGaps, atRisk, gaps,
    shape, check, slotWins, pickValue, valueOf, slotOdds, simulate, shareSim };
})();
