/* Lean certificates: a trade (or a plan of trades) and the books it is checked on, written as a
   Lean file that the cap-lab-lean library machine-checks.

   ONE module, shared: the website loads it (after engine.js and picks.js; planner.js for plans)
   to offer "Download Lean certificate", and cap-lab-lean's tools/export.mjs loads a pinned copy
   (site/lean-cert.js) to write CapLab/Data.lean and the generated checks, so the two can't drift.
   No DOM: it reads the engine (window.ENG, window.PICKS_ENG) and the league globals (ROSTERS,
   ADJ, RULES, PICKS, CAP_TODAY), so it runs in a browser and in node alike.

   A certificate file imports only CapLab.Certificate (the rules and the certificate lemmas, no
   data) and defines its own books from the live data, restricted to what the trade needs: the
   teams in it (rosters, Team Salary and Apron Team Salary, hard caps, taxpayer MLE, the day each
   season ends, existing exceptions, cash so far), the picks those teams hold, owe or count on, and
   the frozen firsts. Then the trade, its cash and picks, and:
     legal trade:   the engine's matching plan per team as a certificate, `checkTradeCert = true`,
                    `otherProblems = []`, `legal = true` by `legal_of_cert` (no matching search),
                    and `status = .legal` or `.conditional` as the website said;
     illegal trade: one problem the website reported, shown to be among Lean's problems, so
                    `legal = false` and `status = .illegal`;
     plan:          each step certified on the books `Books.step` leaves after the steps before it,
                    the books after each step compared with the planner's, and `legalSeq = true`.

   API (window.LEAN_CERT):
     tradeCert(trade, opts)  trade = { date?, moves: [{ p, dest }], cash: [{ src, dest, amount }],
                             picks: [{ pick: {y, r, orig}, src, dest, prot? }] }, p a player entry
                             (entry(rec, team)) -> { text, status, shown, filename, lines }
     fromMachine(st, date?)  the Trade Machine's state { teams, send, picks?, cash? } as a trade
     planCert(plan, start)   a verified planner plan (planner.js) -> { text, status, filename, lines }
     and the pieces tools/export.mjs uses to write Data.lean (ident, players, pickSlots, booksLean,
     movesLean, extrasLean, sidesOf, judge, engineCert, ...). */
(function () {
  const W = typeof window !== "undefined" ? window : globalThis;
  // the deploy stamp this script was served with (machine.html has no window.APP_V)
  const SRC_V = typeof document !== "undefined" && document.currentScript ? (String(document.currentScript.src).match(/[?&]v=(\d+)/) || [])[1] : null;
  const E = () => W.ENG, PE = () => W.PICKS_ENG;
  const TEAMS = ["ATL","BOS","BKN","CHA","CHI","CLE","DAL","DEN","DET","GSW","HOU","IND","LAC","LAL","MEM","MIA","MIL","MIN","NOP","NYK","OKC","ORL","PHI","PHX","POR","SAC","SAS","TOR","UTA","WAS"];
  const ymd = (iso) => +String(iso).replaceAll("-", "");
  const has = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);

  /* ---------- Lean text ---------- */
  // a Lean string literal (Lean reads \" \\ \n \t and \uHHHH; anything else printable is kept)
  const str = (s) => '"' + String(s).replace(/[\\"]/g, (c) => "\\" + c).replace(/[\u0000-\u001f\u007f]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")) + '"';
  // text safe inside a /- -/ or /-- -/ comment
  const cmt = (s) => String(s).replace(/-\//g, "- /").replace(/\/-/g, "/ -");
  const KEYWORDS = new Set(["at","by","calc","do","else","end","export","fun","have","if","import","in","instance","let","match","namespace","open","show","section","structure","then","theorem","universe","variable","where","with","from","def","example","mutual","deriving","inductive","class","abbrev","axiom","local","private","protected","noncomputable","partial","unsafe","macro","syntax","sorry","rfl","decide","this","true","false","fun","λ"]);
  /* An identifier from a name: accents stripped (Dončić -> doncic), apostrophes, dots and other
     marks become word breaks (D'Angelo -> dAngelo, Jr. -> Jr), camelCase. A clash with an earlier
     player gets the team code (then a number); a Lean keyword gets a trailing P.
     `used` is the set of identifiers taken so far. Data.lean's identifiers come from this too. */
  function ident(name, team, used) {
    let base = String(name).normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9 ]/g, " ").trim().split(/\s+/).filter(Boolean)
      .map((w, i) => (i ? w[0].toUpperCase() + w.slice(1) : w[0].toLowerCase() + w.slice(1))).join("");
    if (!base) base = "player";
    if (/^[0-9]/.test(base)) base = "p" + base;
    if (KEYWORDS.has(base)) base += "P";
    let id = base;
    if (used.has(id)) id = base + team;
    for (let k = 2; used.has(id); k++) id = base + team + k;
    used.add(id);
    return id;
  }

  /* ---------- players ---------- */
  /* One player entry: what the Lean record holds, from the league's record `rec` on `team` and the
     current restrictions (RULES.restrict). `id` is his NBA id; a record without one gets `synth`. */
  function entry(rec, team, synth, identOf) {
    const r = W.RULES && W.RULES.restrict ? W.RULES.restrict[team + "|" + rec.player] : null;
    const ts = E().tradeSalaryIn(rec);
    return { id: rec.id || synth, ident: identOf ? identOf(rec.player, team) : null, name: rec.player, team, salary: Math.round(rec.salary),
      tradableOn: r && r.kind === "ban" ? ymd(r.until) : 0, aloneUntil: r && r.kind === "noagg" ? ymd(r.until) : 0,
      min: !!rec.min, ms: !!(rec.ms || rec.min), expiring: !!(rec.yrs && rec.yrs.length === 1), ui: Math.round(rec.ui || 0),
      ts: ts !== rec.salary ? Math.round(ts) : 0, ref: rec };
  }
  /* every player on `teams`' rosters, in roster order; ids missing from the data are numbered from
     900000 in this order (so a file's numbering is stable) */
  function players(teams, used = new Set(), prefix = "") {
    const out = [];
    let synth = 900000;
    for (const t of teams) for (const p of (has(W.ROSTERS, t) ? W.ROSTERS[t] : [])) {
      const e = entry(p, t, p.id ? 0 : synth++, (n, tm) => prefix + ident(n, tm, used));
      out.push(e);
    }
    if (new Set(out.map((p) => p.id)).size !== out.length) throw new Error("duplicate player ids");
    return out;
  }
  const playerFields = (p) => `{ id := ${p.id}, name := ${str(p.name)}, team := .${p.team}, salary := ${p.salary}${p.tradableOn ? `, tradableOn := ${p.tradableOn}` : ""}${p.aloneUntil ? `, aloneUntil := ${p.aloneUntil}` : ""}${p.ms ? ", minSalary := true" : ""}${p.min ? ", minContract := true" : ""}${p.expiring ? ", expiring := true" : ""}${p.ui ? `, unlikely := ${p.ui}` : ""}${p.ts ? `, tradeSalary := ${p.ts}` : ""} }`;
  const playerLean = (p) => `def ${p.ident} : Player := ${playerFields(p)}\n`;

  /* ---------- a team's books ---------- */
  // the hard cap using it triggers today (engine.tpeLine: Transaction Restrictions Table rows F and J)
  const lineOf = (t) => { const k = E().tpeLine ? E().tpeLine(t) : (t.prior ? "apron1" : t.sign_and_trade ? "apron2" : null); return k === "apron1" ? E().S.apron1 : k === "apron2" ? E().S.apron2 : null; };
  function teamBooks(t) {
    const tp = W.RULES && W.RULES.tpe && has(W.RULES.tpe, t) ? W.RULES.tpe[t] : [];
    const c = E().cashSoFar(t) || { sent: 0, received: 0 };
    return { payroll: Math.round(E().teamSalary(t)), apronPayroll: Math.round(E().apronSalary(t)), hardCap: E().hardCapLine(t) ?? null,
      seasonOver: ymd(E().seasonOver(t)), taxpayerMLE: E().usedTaxpayerMLE(t),
      tpe: tp.map((x) => ({ amount: Math.round(x.amount), expires: ymd(x.expires), line: lineOf(x), source: x.from })),
      cash: { sent: Math.round(c.sent || 0), received: Math.round(c.received || 0) } };
  }
  const tpeLean = (x) => `{ amount := ${x.amount}, expires := ${x.expires}${x.line ? `, line := some ${x.line}` : ""}, source := ${str(x.source)} }`;

  /* ---------- picks ---------- */
  /* Swaps and conditional picks aren't modelled in Lean: they can't be traded, and which teams can
     count on one as a certain first (Stepien) is the website's reading of its terms, exported as
     data. This mirrors picks.js firstsModel with no trade: `credits` are the pending slots that give
     `team` a first (one per group of conditional picks), `part` the pending slots a protected first
     `team` owes rolls into. */
  function pendingReading(team) {
    const P = PE(), all = W.PICKS.picks, part = new Set(), credits = new Set();
    for (const s of all) if (s.r === 1 && s.kind === "prot" && s.prot && s.orig === team && s.holder !== team) {
      const who = new Set([team, s.holder, ...(s.cands || [])]);
      for (const y of P.atRisk(s.y, s.prot)) {
        const o = P.slot({ y, r: 1, orig: team });
        if (o && o.kind === "cond" && !(o.notes || []).length && o.holder === team && (o.cands || []).every((c) => who.has(c))) part.add(P.key(o));
      }
    }
    const byYear = new Map();
    for (const s of all) if (s.r === 1) { if (!byYear.has(s.y)) byYear.set(s.y, []); byYear.get(s.y).push(s); }
    for (const [y, ss] of byYear) {
      const conds = [];
      for (const s of ss) {
        if (part.has(P.key(s))) continue;
        if (s.kind === "swap") { if ((!s.cands || s.cands.includes(s.orig)) && s.orig === team) credits.add(P.key(s)); }
        else if (s.kind === "cond" && s.cands) {
          const sideOf = !(s.notes || []).length && s.holder === s.orig && s.cands.includes(s.orig) &&
            s.cands.every((c) => c === s.orig || (P.slot({ y, r: 1, orig: c }) || {}).kind === "swap");
          if (sideOf) { if (s.orig === team) credits.add(P.key(s)); } else conds.push(s);
        }
      }
      const seen = new Set();
      for (const s of conds) {
        if (seen.has(s)) continue;
        const grp = [s], cands = new Set(s.cands); seen.add(s);
        for (let grew = true; grew;) {
          grew = false;
          for (const o of conds) if (!seen.has(o) && o.cands.some((c) => cands.has(c))) { seen.add(o); grp.push(o); o.cands.forEach((c) => cands.add(c)); grew = true; }
        }
        if (grp.length === cands.size && !grp.some((g) => (g.notes || []).some((n) => /protect/i.test(n))) && cands.has(team)) credits.add(P.key(grp[0]));
      }
    }
    return { part, credits };
  }
  const protOfSlot = (pr) => {
    (pr.roll || []).forEach((r) => { if (r.hi !== pr.hi || r.lo !== pr.lo) throw new Error("a roll year with a different protection"); });
    return { top: pr.hi, roll: (pr.roll || []).length, conv: pr.conv === "free" ? "unprotected" : pr.conv === "2nd" ? "second" : "nothing" };
  };
  /* every pick slot as Lean sees it (no picks data: none) */
  function pickSlots() {
    if (!W.PICKS || !W.PICKS.picks || !PE()) return [];
    const reading = Object.fromEntries(TEAMS.map((t) => [t, pendingReading(t)]));
    return W.PICKS.picks.map((s) => {
      if (s.kind === "prot" && s.r === 1 && s.prot.lo !== 1) throw new Error("a first protected other than top-N");
      if (s.kind === "prot") (s.prot.roll || []).forEach((r, i) => { if (r.y !== s.y + 1 + i) throw new Error("roll years not consecutive"); });
      const pending = s.kind === "swap" || s.kind === "cond";
      return { y: s.y, r: s.r, orig: s.orig, holder: s.holder,
        kind: s.kind === "own" || s.kind === "owned" ? s.kind : s.kind === "prot" ? { prot: protOfSlot(s.prot) } : "pending",
        certainFor: pending ? TEAMS.filter((t) => reading[t].credits.has(PE().key(s))) : [],
        chainOf: pending ? TEAMS.find((t) => reading[t].part.has(PE().key(s))) || null : null };
    });
  }
  const frozenList = () => (W.PICKS && W.PICKS.frozen ? W.PICKS.frozen.picks : []).map((f) => ({ team: f.team, y: f.y }));
  const leanProt = (q) => `⟨${q.top}, ${q.roll || 0}, .${q.conv === "free" || q.conv === "unprotected" ? "unprotected" : q.conv === "2nd" || q.conv === "second" ? "second" : "nothing"}⟩`;
  const leanKind = (k) => (typeof k === "string" ? `.${k}` : `(.prot ${leanProt(k.prot)})`);
  const slotLean = (x) => `⟨⟨${x.y}, ${x.r}, .${x.orig}⟩, .${x.holder}, ${leanKind(x.kind)}, [${x.certainFor.map((t) => "." + t).join(", ")}], ${x.chainOf ? `some .${x.chainOf}` : "none"}⟩`;
  /* the slots a set of teams' checks can read: picks they hold, picks originally theirs, pending
     picks they count on or owe into, and any pick named in the trade */
  const slotsFor = (slots, teams, named = []) => {
    const T = new Set(teams), N = new Set(named.map((p) => p.y + "-" + p.r + "-" + p.orig));
    return slots.filter((s) => T.has(s.holder) || T.has(s.orig) || s.certainFor.some((t) => T.has(t)) || (s.chainOf && T.has(s.chainOf)) || N.has(s.y + "-" + s.r + "-" + s.orig));
  };

  /* ---------- books ---------- */
  /* A `Books` value. `teams` are the teams it describes; with all 30 the functions are total
     matches (Data.lean), otherwise a final `| _ =>` gives every other team nothing. `rosterExpr` is
     the roster function's name; the picks list is `picksExpr`. */
  function booksLean({ name = "books", teams, books, rosterExpr = "roster", picksExpr = "picks", frozen, doc }) {
    const all = teams.length === TEAMS.length;
    const fn = (field, f, dflt) => `  ${field}\n${teams.map((t) => `    | .${t} => ${f(books[t])}`).join("\n")}${all ? "" : `\n    | _ => ${dflt}`}`;
    return `${doc ? `/-- ${cmt(doc)} -/\n` : ""}def ${name} : Books where
  roster := ${rosterExpr}
${fn("payroll", (b) => b.payroll, "0")}
${fn("apronPayroll", (b) => b.apronPayroll, "0")}
${fn("hardCap", (b) => (b.hardCap ? `some ${b.hardCap}` : "none"), "none")}
${fn("seasonOver", (b) => b.seasonOver, "0")}
${fn("taxpayerMLE", (b) => b.taxpayerMLE, "false")}
${fn("tpe", (b) => `[${b.tpe.map(tpeLean).join(", ")}]`, "[]")}
${fn("cashSent", (b) => b.cash.sent, "0")}
${fn("cashReceived", (b) => b.cash.received, "0")}
  picks := ${picksExpr}
  frozen := [${frozen.map((f) => `(.${f.team}, ${f.y})`).join(", ")}]
`;
  }
  const rosterLean = (name, teams, ps, all) => `def ${name} : Team → List Player\n${teams.map((t) => `  | .${t} => [${ps.filter((p) => p.team === t).map((p) => p.ident).join(", ")}]`).join("\n")}${all ? "" : "\n  | _ => []"}\n`;

  /* ---------- a trade ---------- */
  // trade = { date, moves: [{ p: entry, dest }], cash: [{ src, dest, amount }], picks: [{ pick: {y, r, orig}, src, dest, prot? }] }
  const caseTeams = (c) => [...new Set([...c.moves.flatMap((m) => [m.p.team, m.dest]), ...(c.cash || []).flatMap((x) => [x.src, x.dest]), ...(c.picks || []).flatMap((x) => [x.src, x.dest])])];
  /* validateTrade's sides, as the Trade Machine builds them */
  const sidesOf = (c) => caseTeams(c).map((t) => {
    const s = { abbr: t, outgoing: c.moves.filter((m) => m.p.team === t).map((m) => m.p.ref), incoming: c.moves.filter((m) => m.dest === t).map((m) => m.p.ref) };
    const co = (c.cash || []).filter((x) => x.src === t).reduce((a, x) => a + x.amount, 0), ci = (c.cash || []).filter((x) => x.dest === t).reduce((a, x) => a + x.amount, 0);
    if (co) s.cashOut = co;
    if (ci) s.cashIn = ci;
    const po = (c.picks || []).filter((x) => x.src === t).map((x) => (x.prot ? { ...x.pick, prot: x.prot } : { ...x.pick }));
    const pi = (c.picks || []).filter((x) => x.dest === t).map((x) => ({ ...x.pick }));
    if (po.length) s.picksOut = po;
    if (pi.length) s.picksIn = pi;
    return s;
  });
  /* run fn with CAP_TODAY = date, then put it back */
  function onDate(date, fn) {
    const had = has(W, "CAP_TODAY"), saved = W.CAP_TODAY;
    W.CAP_TODAY = date;
    try { return fn(); } finally { if (had) W.CAP_TODAY = saved; else delete W.CAP_TODAY; }
  }
  /* The engine's verdict at the point estimates (no payroll ranges, as in Lean): status is the
     website's withStatus without "uncertain". `shown` is what the website shows (robustVerdict),
     which can be "uncertain" when a payroll range decides it. */
  function judge(c, { robust = false } = {}) {
    return onDate(c.date, () => {
      const sides = sidesOf(c), r = E().validateTrade(sides);
      const needs = r.findings.filter((f) => f.code === "ROSTER_MAX" || (f.code === "ROSTER_MIN" && /right away/.test(f.msg)));
      const status = !r.legal ? "illegal" : needs.length ? "conditional" : "legal";
      return { r, status, needs, shown: robust ? E().robustVerdict(sides).status : status };
    });
  }
  /* a move's player as Lean text: an identifier, or (a later step of a plan) a lookup on the books */
  const moveLean = (m) => `⟨${m.p.expr || m.p.ident}, .${m.dest}⟩`;
  const movesLean = (c) => `[${c.moves.map(moveLean).join(", ")}]`;
  function extrasLean(c, { braces = true } = {}) {
    const parts = [];
    if ((c.cash || []).length) parts.push(`cash := [${c.cash.map((x) => `⟨.${x.src}, .${x.dest}, ${x.amount}⟩`).join(", ")}]`);
    if ((c.picks || []).length) parts.push(`picks := [${c.picks.map((x) => `⟨⟨${x.pick.y}, ${x.pick.r}, .${x.pick.orig}⟩, .${x.src}, .${x.dest}, ${x.prot ? `some ${leanProt(x.prot)}` : "none"}⟩`).join(", ")}]`);
    if (!parts.length) return braces ? "" : "{}";
    return braces ? ` { ${parts.join(", ")} }` : `{ ${parts.join(", ")} }`;
  }
  const protText = (q) => (q ? ` (top ${q.top}${q.roll ? `, rolls ${q.roll}, then ${q.conv || "none"}` : ""})` : "");
  const money = (x) => "$" + Math.round(x).toLocaleString("en-US");
  const describe = (c) => [...c.moves.map((m) => `${m.p.name} (${m.p.team}) → ${m.dest}`),
    ...(c.cash || []).map((x) => `${money(x.amount)} cash ${x.src} → ${x.dest}`),
    ...(c.picks || []).map((x) => `${x.pick.y} ${x.pick.orig} ${x.pick.r === 1 ? "1st" : "2nd"}${protText(x.prot)} ${x.src} → ${x.dest}`)].join("; ");

  /* The engine's matching plan as a Lean certificate: a label for each player in Lean's order (a
     team's sends and gets keep the trade's order), unused outgoing players and minimum-exception
     incoming players labelled groupCount, players absorbed into existing exception j (the j-th
     usable one, in the books' order) labelled groupCount + 1 + j. A team that absorbs into cap room
     gets the empty plan (everyone at groupCount); it isn't read. */
  function engineCert(c, v) {
    v = v || judge(c).r;
    if (!v.legal) throw new Error("certificate for an illegal trade");
    return onDate(c.date, () => sidesOf(c).map((sd) => {
      const t = sd.abbr;
      const pt = v.perTeam.find((x) => x.abbr === t), outN = sd.outgoing.map((p) => p.player), inN = sd.incoming.map((p) => p.player);
      const G = Math.min(outN.length, inN.length), og = outN.map(() => G), ig = inN.map(() => G);
      // the exceptions Lean's side can use: not expired today, and not one whose hard cap the team ends above
      const usable = (E().usableTpesFor || E().tpesFor)(t).filter((x) => !x.line || pt.afterApron <= E().lineVal(x.line));
      // names map back to positions; a repeated name takes the next unlabelled position
      const put = (lab, names, name, g, lim) => { const i = names.findIndex((x, j) => x === name && lab[j] === G); if (i < 0 || g > lim) throw new Error(`bad group for ${name}`); lab[i] = g; };
      let gi = 0;
      for (const grp of pt.groups || []) {
        if (grp.tpe !== undefined) {
          const j = usable.findIndex((x) => x.from === grp.tpe);
          if (j < 0) throw new Error(`exception ${grp.tpe} not usable in Lean's order`);
          grp.in.forEach((n) => put(ig, inN, n, G + 1 + j, G + usable.length));
        } else {
          grp.out.forEach((n) => put(og, outN, n, gi, G - 1)); grp.in.forEach((n) => put(ig, inN, n, gi, G - 1));
          gi++;
        }
      }
      return { team: t, og, ig, absorbs: !pt.groups && inN.length > 0, tpe: (pt.tpeUsed || []).length > 0 };
    }));
  }
  const certLean = (plans, indent = "    ") => `fun\n${plans.map((p) => `${indent}| .${p.team} => ⟨[${p.og.join(", ")}], [${p.ig.join(", ")}]⟩`).join("\n")}\n${indent}| _ => ⟨[], []⟩`;

  /* ---------- why an illegal trade is illegal ---------- */
  const pickOfKey = (k) => { const [y, r, orig] = String(k).split("-"); return `⟨${+y}, ${+r}, .${orig}⟩`; };
  const MATCH = { TRADE_MATCH: (f) => `.salaryMatching .${f.abbr}`, AGGREGATION: (f) => `.aggregation .${f.abbr}`, MIN_AGG: (f) => `.minimumAggregation .${f.abbr}`,
    NO_AGG: (f) => `.cannotCombine ${str(f.player)} ${ymd(f.until)}` };
  const OTHER = {
    HARD_CAP: (f) => `.hardCap .${f.abbr}`, OVER_PAYROLL: (f) => `.sendsMoreThanPayroll .${f.abbr}`,
    RESTRICTED: (f) => `.notTradableYet ${str(f.player)} ${ymd(f.until)}`, EXPIRING: (f) => `.expiringAfterDeadline ${str(f.player)}`,
    DEADLINE: (f) => `.pastDeadline .${f.abbr}`, CASH_APRON2: (f) => `.cashOverSecondApron .${f.abbr}`,
    CASH_LIMIT: (f) => (f.k === "sent" ? `.cashLimitSent .${f.abbr}` : `.cashLimitReceived .${f.abbr}`),
    OUT_OF_SEASON: () => ".outsideSeason", BAD_DATE: () => ".badDate", DUPLICATE: () => ".duplicatePlayer", EMPTY: () => ".emptyTrade",
    UNKNOWN_PLAYER: (f) => (f.player ? `.unknownPlayer ${str(f.player)}` : null), OWN_TEAM: (f) => `.sentToOwnTeam ${str(f.player)}`,
    PICK_DUPLICATE: () => ".pickDuplicate", PICK_YEAR: (f) => `.pickYear ${pickOfKey(f.pick)}`, PICK_UNKNOWN: (f) => `.pickUnknown ${pickOfKey(f.pick)}`,
    PICK_CONDITIONAL: (f) => `.pickConditional ${pickOfKey(f.pick)}`, PICK_NOT_OWNED: (f) => `.pickNotOwned ${pickOfKey(f.pick)}`,
    PICK_FROZEN: (f) => `.pickFrozen ${pickOfKey(f.pick)}`, PICK_PROT: (f) => `.pickProtection ${pickOfKey(f.pick)}`,
    PICK_OWN_TEAM: (f) => `.pickToOwnTeam ${pickOfKey(f.pick)}`, STEPIEN: (f) => `.stepien .${f.abbr}`,
  };
  /* the problem to prove for an illegal trade: a rule other than matching if the website names
     one (no search needed), else a team's matching problem; null if none maps to Lean */
  function reasonOf(r) {
    const errs = r.findings.filter((f) => f.sev === "error");
    for (const f of errs) if (OTHER[f.code]) { const p = OTHER[f.code](f); if (p) return { kind: "other", problem: p, f }; }
    for (const f of errs) if (MATCH[f.code]) return { kind: "match", problem: MATCH[f.code](f), team: f.abbr, f };
    return null;
  }

  /* ---------- the file ---------- */
  const SITE = "https://lblommesteyn.github.io/cap-lab/", REPO = "https://github.com/lblommesteyn/cap-lab-lean";
  const verWord = { legal: "legal", conditional: "legal on condition of a roster move (conditional)", uncertain: "a close call (uncertain): legal or not depends on a payroll range", illegal: "not legal" };
  function header(title, lines, { shown, status, date }) {
    const appV = W.APP_V || SRC_V || "development copy", asOf = (W.RULES && W.RULES.asOf) || "unknown";
    return `/-
  ${title}

  Generated by Cap Lab (${SITE}), version ${appV}.
  League data as of ${asOf}. Checked on ${date}.
${lines.map((l) => "  " + cmt(l)).join("\n")}
  The website's verdict: ${verWord[shown] || shown}.${shown !== status ? `\n  At the website's point estimates (what this file checks): ${verWord[status]}.` : ""}

  CHECK IT. In a checkout of ${REPO} (Lean 4, run \`lake build\` once):
      tools/check-cert.sh <this file>        (or: lake env lean <this file>)
  It succeeds only if Lean's kernel checks every theorem below, with no sorry and no extra axioms.

  WHAT IT PROVES. The books below are written out from Cap Lab's data: rosters, contracts and trade
  restrictions, Team Salary and Apron Team Salary, hard caps, the taxpayer MLE, existing traded
  player exceptions, cash sent and received so far, draft picks and frozen firsts, for the teams in
  the trade. On those books, Lean's rules (CapLab/Rules.lean) give the verdict stated at the end.
  A legal trade is proved with its matching plan as a certificate (\`legal_of_cert\`), so no
  matching search runs; an illegal one by a rule it breaks.

  WHAT IT DOESN'T. It doesn't prove the data is right: payrolls and contracts come from public
  sources, and the website's payroll ranges (its "uncertain" verdict) aren't in Lean, so this is
  for the website's point estimates only. Not modelled in Lean: new traded player exceptions a
  trade creates, swaps and conditional picks (not tradable; their effect on the Stepien rule is the
  website's reading, carried as data), sign-and-trades, trade kickers, no-trade clauses, offseason
  accounting. See ${REPO}#whats-not-modelled.
-/
import CapLab.Certificate

namespace CapLabCert
open CapLab
`;
  }
  const seasonLean = () => {
    const S = E().S;
    return `/-- The 2026-27 league lines as the website has them; everything else is Lean's default (deadline Feb 11). -/
def season : Season := { cap := ${S.cap}, tax := ${S.tax}, apron1 := ${S.apron1}, apron2 := ${S.apron2}, cashLimit := ${S.cashLimit} }

/-- The expanded exception's buffer Lean derives from the cap is the website's. -/
theorem season_buffer : season.tpeBuffer = ${E().TPE_BUFFER} := by decide
`;
  };
  /* the players, roster, picks and books of `teams` on the current league globals */
  function booksBlock(teams, named, { name = "books", rosterName = "roster", picksName = "picks", ns = "P" } = {}) {
    const used = new Set(), ps = players(teams, used, ns + ".");
    const books = Object.fromEntries(teams.map((t) => [t, teamBooks(t)]));
    const slots = slotsFor(pickSlots(), teams, named);
    let s = `/-! ## The books -/\n\n`;
    s += ps.map((p) => playerLean(p)).join("");
    s += `\n/-- Every player on the teams' rosters. -/\n` + rosterLean(rosterName, teams, ps, false);
    s += `\n/-- The picks these teams hold, owe or count on, and any pick in the trade. -/\ndef ${picksName} : List PickSlot := [${slots.length ? "\n" + slots.map((x) => "  " + slotLean(x)).join(",\n") + "]" : "]"}\n`;
    s += `\n` + booksLean({ name, teams, books, rosterExpr: rosterName, picksExpr: picksName, frozen: frozenList(),
      doc: `The books of ${teams.join(", ")} (Team Salary, Apron Team Salary with unlikely incentives, hard caps, taxpayer MLE, the day each season ends, existing exceptions, cash so far); every other team is empty.` });
    return { text: s, players: ps, books };
  }
  const lineCount = (s) => s.split("\n").length;
  const fileDate = () => { const d = new Date(); return d.toISOString().slice(0, 10); };

  /* The Trade Machine's state as a trade of player entries (picks and cash included). */
  function fromMachine(st, date) {
    date = date || E().today();
    const teams = st.teams || [];
    const pl = players(teams.filter((t) => has(W.ROSTERS, t)), new Set(), "P.");
    const moves = [];
    for (const [key, to] of Object.entries(st.send || {})) {
      const i = key.indexOf("|"), from = key.slice(0, i), name = key.slice(i + 1);
      const p = pl.find((x) => x.team === from && x.name === name);
      if (p) moves.push({ p, dest: to });
    }
    const cash = Object.entries(st.cash || {}).filter(([, c]) => c && c.amt > 0).map(([src, c]) => ({ src, dest: c.to, amount: Math.round(c.amt) }));
    const picks = Object.entries(st.picks || {}).map(([k, v]) => { const [y, r, orig] = k.split("-"); return { pick: { y: +y, r: +r, orig }, src: v.from, dest: v.to, ...(v.prot ? { prot: v.prot } : {}) }; });
    return { date, moves, cash, picks };
  }

  /* A certificate for one trade on the current league. */
  function tradeCert(c, opts = {}) {
    const date = c.date || E().today();
    c = { ...c, date, cash: c.cash || [], picks: c.picks || [] };
    const j = judge(c, { robust: true });
    const teams = caseTeams(c);
    if (!teams.length) throw new Error("an empty trade");
    // the file's own player identifiers (the caller's entries may come from another numbering)
    const blk = onDate(date, () => booksBlock(teams, c.picks.map((x) => x.pick)));
    const byKey = new Map(blk.players.map((p) => [p.team + "|" + p.name, p]));
    const moves = c.moves.map((m) => { const p = byKey.get(m.p.team + "|" + m.p.name); if (!p) throw new Error(`${m.p.name} is not on ${m.p.team}'s roster`); return { p, dest: m.dest }; });
    const cc = { ...c, moves };
    let body = seasonLean() + "\n" + blk.text;
    body += `\n/-! ## The trade -/\n\n/-- The day it is checked on. -/\ndef day : Nat := ${ymd(date)}\n\n/-- ${cmt(describe(cc))} -/\ndef trade : Trade := ${movesLean(cc)}\n\n/-- Cash and picks. -/\ndef extras : Extras := ${extrasLean(cc, { braces: false })}\n`;
    const S = "season books day trade", X = "extras";
    if (j.status !== "illegal") {
      const plans = engineCert(cc, j.r);
      const rooms = plans.filter((p) => p.absorbs).map((p) => p.team), tpes = plans.filter((p) => p.tpe).map((p) => p.team);
      body += `\n/-! ## The certificate -/\n\n/-- The website's matching plan for each team: which outgoing players cover which incoming ones (a label per player: a group, the minimum exception, or an existing exception).${rooms.length ? ` ${rooms.join(", ")} absorb${rooms.length > 1 ? "" : "s"} into cap room, so ${rooms.length > 1 ? "their plans aren't" : "its plan isn't"} read.` : ""}${tpes.length ? ` ${tpes.join(", ")} use${tpes.length > 1 ? "" : "s"} an existing exception.` : ""} -/\ndef cert : Team → Plan := ${certLean(plans, "  ")}\n`;
      body += `\n/-- Every team's plan checks in one pass, against every matching limit at once. -/\ntheorem cert_checks : CapLab.checkTradeCert ${S} cert ${X} = true := by decide +kernel\n`;
      body += `\n/-- No rule other than salary matching is broken: hard caps, payroll, cash, picks, dates, players, calendar. -/\ntheorem other_rules : CapLab.otherProblems ${S} ${X} = [] := by decide +kernel\n`;
      body += `\n/-- **The trade is legal**, from the certificate, without the matching search. -/\ntheorem trade_legal : CapLab.legal ${S} ${X} = true := legal_of_cert cert_checks other_rules\n`;
      if (j.status === "legal") {
        body += `\n/-- No team needs a waiver or signings. -/\ntheorem roster_ok : CapLab.rosterNeeds ${S} ${X} = [] := by decide +kernel\n`;
        body += `\n/-- **The verdict**, as the website gives it: legal. -/\ntheorem verdict : CapLab.status ${S} ${X} = .legal := status_legal_of_cert cert_checks other_rules roster_ok\n`;
      } else {
        const needs = j.needs.map((f) => (f.code === "ROSTER_MAX" ? `.waive .${f.abbr} ${f.over}` : `.sign .${f.abbr}`));
        body += `\n/-- A roster move is needed: ${cmt(j.needs.map((f) => (f.code === "ROSTER_MAX" ? `${f.abbr} waives ${f.over}` : `${f.abbr} signs players`)).join("; "))}. -/\ntheorem roster_move : (CapLab.rosterNeeds ${S} ${X}).isEmpty = false := by decide +kernel\n`;
        needs.forEach((n, i) => { body += `theorem roster_move_${i + 1} : (${n} : Need) ∈ CapLab.rosterNeeds ${S} ${X} := by decide +kernel\n`; });
        body += `\n/-- **The verdict**, as the website gives it: legal on condition of the roster move. -/\ntheorem verdict : CapLab.status ${S} ${X} = .conditional := status_conditional_of_cert cert_checks other_rules roster_move\n`;
      }
    } else {
      const why = reasonOf(j.r);
      const errs = j.r.findings.filter((f) => f.sev === "error").map((f) => f.msg);
      body += `\n/-! ## Why it isn't legal\n\nThe website says:\n${errs.map((m) => "- " + cmt(m)).join("\n")}\n-/\n`;
      if (why && why.kind === "other") {
        body += `\n/-- A rule other than salary matching that the trade breaks (checked directly, no search). -/\ntheorem reason : (${why.problem} : Problem) ∈ CapLab.otherProblems ${S} ${X} := by decide +kernel\n`;
        body += `\n/-- **The trade is not legal.** -/\ntheorem trade_illegal : CapLab.legal ${S} ${X} = false := illegal_of_other reason\n`;
      } else if (why) {
        body += `\ntheorem in_trade : (.${why.team} : Team) ∈ CapLab.teams trade ${X} := by decide\n`;
        body += `\n/-- ${why.team}'s salary matching fails: no plan works (this searches ${why.team}'s side only). -/\ntheorem reason : (${why.problem} : Problem) ∈ CapLab.matchProblems season .${why.team} (CapLab.side ${S} .${why.team} ${X}) := by decide +kernel\n`;
        body += `\n/-- **The trade is not legal.** -/\ntheorem trade_illegal : CapLab.legal ${S} ${X} = false := illegal_of_match in_trade reason\n`;
      } else {
        body += `\n/-- **The trade is not legal.** -/\ntheorem trade_illegal : CapLab.legal ${S} ${X} = false := by decide +kernel\n`;
      }
      body += `\n/-- **The verdict**, as the website gives it: not legal. -/\ntheorem verdict : CapLab.status ${S} ${X} = .illegal := status_of_illegal trade_illegal\n`;
    }
    body += `\n#print axioms verdict\n\nend CapLabCert\n`;
    const text = header("Cap Lab trade certificate", [`Trade: ${describe(cc)}.`], { shown: j.shown, status: j.status, date }) + "\n" + body;
    const filename = `cap-lab-trade-${teams.join("-")}-${date}.lean`;
    return { text, status: j.status, shown: j.shown, filename, lines: lineCount(text), teams };
  }

  /* ---------- a plan ---------- */
  /* A certificate for a planner plan (planner.js), replayed from `start` (a planner state). Lean
     builds each step's books itself with `Books.step`; the file also states that its books after
     each step agree with the planner's (payroll, apron salary, hard cap, exceptions, cash). */
  function planCert(plan, start) {
    const P = W.PLAN, ver = plan.verified || P.verifyPlan(plan, start);
    if (!ver.ok) throw new Error("plan does not verify: " + ver.error);
    const team = plan.team || plan.goal.team;
    const teams = [...new Set(plan.steps.flatMap((s) => P.tradeTeams(s.trade)))];
    const date0 = ver.steps[0].date;
    const blk = P.withState(P.atDate(start, date0), () => booksBlock(teams, plan.steps.flatMap((s) => (s.trade.picks || []).map((p) => ({ y: p.y, r: p.r, orig: p.orig }))), { name: "books0" }));
    const byRec = new Map(blk.players.map((p) => [p.ref, p]));
    const moved = new Map();       // record -> [team now, index of the books it was moved into]
    let body = seasonLean() + "\n" + blk.text;
    const seqItems = [];
    const status = ver.status;
    ver.steps.forEach((s, i) => {
      const k = i + 1, tr = plan.steps[i].trade, B = `books${i}`;
      const moves = tr.moves.map((m) => {
        const rec = s.sides.find((x) => x.abbr === m.from).outgoing.find((p) => p.player === m.player);
        const base = byRec.get(rec);
        if (!base) throw new Error(`${m.player} isn't on the books of the plan's teams`);
        const mv = moved.get(rec);
        const p = mv ? { ...base, team: m.from, expr: `(${B}.find .${m.from} ${base.id})` } : base;
        return { p, dest: m.to, rec };
      });
      const cc = { date: s.date, moves, cash: (tr.cash || []).map((x) => ({ src: x.from, dest: x.to, amount: x.amt })),
        picks: (tr.picks || []).map((x) => ({ pick: { y: x.y, r: x.r, orig: x.orig }, src: x.from, dest: x.to, ...(x.prot ? { prot: x.prot } : {}) })) };
      const D = `day${k}`, T = `trade${k}`, X = `extras${k}`, C = `cert${k}`, S = `season ${B} ${D} ${T}`;
      body += `\n/-! ## Step ${k}: ${cmt(P.whyText(plan, i, ver))} -/\n\ndef ${D} : Nat := ${ymd(s.date)}\n\n/-- ${cmt(describe(cc))}${mv0(moves) ? " (a player moved in an earlier step is looked up on the books that step left)" : ""} -/\ndef ${T} : Trade := ${movesLean(cc)}\n\ndef ${X} : Extras := ${extrasLean(cc, { braces: false })}\n`;
      // the engine's plan, judged on the planner's state for this step (the one the website showed)
      const plans = P.withState(s.stateBefore, () => engineCert({ ...cc, moves: moves.map((m) => ({ p: { ...m.p, ref: m.rec }, dest: m.dest })) }, s.r));
      const point = !s.r.legal ? "illegal" : (s.v.needs || []).length ? "conditional" : "legal";
      body += `\n/-- The website's matching plan for step ${k}. -/\ndef ${C} : Team → Plan := ${certLean(plans, "  ")}\n`;
      body += `\ntheorem step${k}_cert : CapLab.checkTradeCert ${S} ${C} ${X} = true := by decide +kernel\n`;
      body += `theorem step${k}_other : CapLab.otherProblems ${S} ${X} = [] := by decide +kernel\n`;
      body += `/-- Step ${k} is legal on the books the steps before it leave. -/\ntheorem step${k}_legal : CapLab.legal ${S} ${X} = true := legal_of_cert step${k}_cert step${k}_other\n`;
      if (point === "legal") {
        body += `theorem step${k}_roster : CapLab.rosterNeeds ${S} ${X} = [] := by decide +kernel\n`;
        body += `/-- The website's verdict for step ${k}: legal. -/\ntheorem step${k}_verdict : CapLab.status ${S} ${X} = .legal := status_legal_of_cert step${k}_cert step${k}_other step${k}_roster\n`;
      } else {
        body += `theorem step${k}_roster : (CapLab.rosterNeeds ${S} ${X}).isEmpty = false := by decide +kernel\n`;
        body += `/-- The website's verdict for step ${k}: legal on condition of a roster move. -/\ntheorem step${k}_verdict : CapLab.status ${S} ${X} = .conditional := status_conditional_of_cert step${k}_cert step${k}_other step${k}_roster\n`;
      }
      // the books after this step, as Lean computes them
      body += `\n/-- The books after step ${k}, as Lean computes them: players moved, payrolls, hard caps the trade triggers, exceptions used, cash and picks. -/\ndef books${k} : Books := ${B}.step season ${D} ${T} ${X}\n`;
      const after = P.withState(s.stateAfter, () => Object.fromEntries(s.teams.map((t) => [t, teamBooks(t)])));
      const facts = s.teams.map((t) => {
        const b = after[t];
        return `(books${k}.payroll .${t}, books${k}.apronPayroll .${t}, books${k}.hardCap .${t}, (books${k}.tpe .${t}).map (·.amount), books${k}.cashSent .${t}, books${k}.cashReceived .${t}) = (${b.payroll}, ${b.apronPayroll}, ${b.hardCap ? `some ${b.hardCap}` : "none"}, [${b.tpe.map((x) => x.amount).join(", ")}], ${b.cash.sent}, ${b.cash.received})`;
      });
      body += `\n/-! Lean's books after step ${k} agree with the planner's: Team Salary, Apron Team Salary, hard cap, existing exceptions (amounts), cash sent and received. -/\n`;
      facts.forEach((f, j) => { body += `theorem step${k}_books_${s.teams[j]} :\n    ${f} := by decide +kernel\n`; });
      for (const m of moves) moved.set(m.rec, [m.dest, k]);
      seqItems.push({ D, T, X, k });
    });
    const n = seqItems.length;
    const list = seqItems.map((x) => `(${x.D}, ${x.T}, ${x.X})`).join(", ");
    let proof = `legalSeq_single step${n}_legal`;
    for (let i = n - 2; i >= 0; i--) proof = `legalSeq_cons step${i + 1}_legal (by decide) (${proof})`;
    body += `\n/-! ## The whole plan -/\n\n/-- **The plan is legal**: every trade in date order, each on the books the earlier ones left. -/\ntheorem plan_legal : CapLab.legalSeq season books0 [${list}] = true :=\n  ${proof}\n`;
    // the goal: each target ends on the team
    const targets = (plan.goal.targets || []).map((k) => k.slice(k.indexOf("|") + 1));
    const finRecs = targets.map((name) => (ver.final.rosters[team] || []).find((p) => p.player === name)).filter(Boolean).map((r) => byRec.get(r)).filter(Boolean);
    if (finRecs.length) body += `\n/-- The goal: ${cmt(finRecs.map((p) => p.name).join(" and "))} end${finRecs.length > 1 ? "" : "s"} on ${team}. -/\ntheorem goal : ${finRecs.map((p) => `(books${n}.roster .${team}).any (·.id == ${p.id}) = true`).join(" ∧ ")} := by decide +kernel\n`;
    body += `\n#print axioms plan_legal\n\nend CapLabCert\n`;
    const lines = [`Plan for ${team}: ${n} trade${n > 1 ? "s" : ""}.`, ...ver.steps.map((s, i) => `Step ${i + 1}, ${s.date}: ${plan.steps[i].trade.moves.map((m) => `${m.player} (${m.from}) → ${m.to}`).join("; ")}.`)];
    const text = header("Cap Lab plan certificate", lines, { shown: status, status: ver.steps.some((s) => !s.r.legal) ? "illegal" : ver.steps.some((s) => (s.v.needs || []).length) ? "conditional" : "legal", date: date0 }) + "\n" + body;
    return { text, status, filename: `cap-lab-plan-${team}-${date0}.lean`, lines: lineCount(text), teams };
  }
  const mv0 = (moves) => moves.some((m) => m.p.expr);

  /* ---------- download (browser) ---------- */
  function download(cert) {
    const blob = new Blob([cert.text], { type: "text/plain;charset=utf-8" }), a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = cert.filename; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  W.LEAN_CERT = { TEAMS, ymd, str, cmt, ident, entry, players, playerFields, playerLean, teamBooks, tpeLean, pendingReading, pickSlots, frozenList, leanProt, leanKind, slotLean, slotsFor,
    booksLean, rosterLean, caseTeams, sidesOf, onDate, judge, movesLean, extrasLean, describe, engineCert, certLean, reasonOf, fromMachine, tradeCert, planCert, download, fileDate };
})();
