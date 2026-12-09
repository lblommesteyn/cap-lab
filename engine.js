/* NBA cap engine. 2026-27. A JS port of the nba-cap-lint linter + search.
   Runs fully client-side: the "solver" is a bounded brute force over the real
   roster JSON (realistic trades move a few players, so ≤4-player packages are
   instant). Every finding is traced to its CBA provision. */

const S = {
  name: "2026-27",
  cap: 164961000, tax: 200428000, apron1: 209015000, apron2: 221686000,
  floor: 148465000,
  mleNon: 15044000, mleTax: 6064000, mleRoom: 9366000, bae: 5477000,
  // trade-matching tiers (2026-27 breakpoints, confirmed vs Fanspo rulebook)
  tiers: [
    { ub: 9100000,  pct: 2.00, flat: 250000 },
    { ub: 35200000, pct: 1.00, flat: 9100000 },
    { ub: Infinity, pct: 1.25, flat: 250000 },
  ],
  maxPct: [0.25, 0.30, 0.35], // 0-6, 7-9, 10+ YOS
};

const CLAUSE = {
  MATCH: "CBA Art. VII: Traded Player Exception (salary-matching limits by apron tier)",
  AGG: "CBA Art. VII: second-apron prohibition on aggregating salaries in a trade",
  ROOM: "CBA Art. VII: a team under the cap absorbs incoming salary into cap room",
  FLOOR: "CBA Art. VII: minimum team salary (90% of the cap)",
  APRON1: "CBA Art. VII: at/over the first apron: cannot take back more than sent (100%)",
  HARDCAP: "CBA Art. VII: hard-capped team: salary may not exceed the apron at any point in the season",
  RESTRICT: "CBA Art. VIII: newly signed / re-signed / extended players can't be traded until their eligibility date",
  NOAGG: "CBA Art. VII: a recently acquired player can't be aggregated with other salaries for two months",
};

const fmt = (x) => "$" + Math.round(x).toLocaleString("en-US");
const fmtM = (x) => "$" + (x / 1e6).toFixed(1) + "M";

// ---- team salary & tier -------------------------------------------------
function rosterSum(abbr) {
  return (window.ROSTERS[abbr] || []).reduce((a, p) => a + p.salary, 0);
}
function teamSalary(abbr) {
  const a = window.ADJ[abbr];
  return a && a.official_salary ? a.official_salary : rosterSum(abbr);
}
function deadMoney(abbr) {
  const a = window.ADJ[abbr];
  return (a && a.dead_money) || 0;
}
function tierOf(sal) {
  if (sal > S.apron2) return "second_apron";
  if (sal > S.apron1) return "first_apron";
  if (sal > S.tax)    return "taxpayer";
  if (sal > S.cap)    return "over_cap";
  return "under_cap";
}
const TIER_LABEL = {
  under_cap: "Under cap", over_cap: "Over cap", taxpayer: "Luxury tax",
  first_apron: "First apron", second_apron: "Second apron",
};

// ---- matching -----------------------------------------------------------
/* Salary matching for a team that ends the trade below the first apron (CBA Art. VII §8(e);
   Hoops Rumors TPE glossary): the GREATER of (a) the LESSER of 200% of outgoing + $250K and
   outgoing + $7.5M (indexed to the cap), and (b) 125% of outgoing + $250K. Continuous and
   never decreasing in outgoing salary. */
const TPE_BUFFER = 9096000;   // $7.5M in 2023-24, grown with the cap: 7.5M x 164.961/136.021, rounded
function matchingCap(out) {
  return Math.max(Math.min(2 * out + 250000, out + TPE_BUFFER), Math.floor((out * 5) / 4) + 250000);
}
const ROOM_CUSHION = 250000;  // a team may end a trade up to $250K over the cap without matching
const TRADE_DEADLINE = "2027-02-11", TRADES_REOPEN = "2027-06-25";   // no trades between the deadline and the end of the Finals

/* ---- date, restrictions, value ------------------------------------------ */
function today() {
  if (window.CAP_TODAY) return window.CAP_TODAY;
  const d = new Date();
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}
const MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
function niceDate(iso) { const [y, m, d] = iso.split("-").map(Number); return `${MONTHS[m - 1]} ${d}`; }
/* active restriction for a player, or null (eligible ON the until date) */
function restrictionFor(team, player) {
  const r = window.RULES && window.RULES.restrict[team + "|" + player];
  return r && today() < r.until ? r : null;
}
function hardCapLine(team) {
  const hc = window.RULES && window.RULES.hardCaps[team];
  return hc === "apron2" ? S.apron2 : hc === "apron1" ? S.apron1 : null;
}
// a team can always play a replacement-level player, so value is floored at 0
const valOf = (p) => (p && typeof p.v === "number" ? Math.max(0, p.v) : 0);

/* Aggregation means combining two or more outgoing salaries to take in a player. Without it,
   every incoming player must fit under ONE outgoing salary's own allowance (each outgoing
   salary is its own traded player exception and can cover several incoming players).
   Exhaustive search over assignments; trades are small. */
function fitsWithoutAggregation(outSals, inSals, allow) {
  const ins = [...inSals].sort((a, b) => b - a), cap = outSals.map(allow);
  const rec = (i) => {
    if (i === ins.length) return true;
    const tried = new Set();
    for (let j = 0; j < cap.length; j++) {
      if (cap[j] >= ins[i] && !tried.has(cap[j])) {
        tried.add(cap[j]); cap[j] -= ins[i];
        if (rec(i + 1)) return true;
        cap[j] += ins[i];
      }
    }
    return false;
  };
  return rec(0);
}

/* Validate a trade. sides = [{abbr, outgoing:[{player,salary}], incomingTotal, incoming?:[players]}].
   When `incoming` is given, players on minimum contracts (p.min) are acquired with the
   minimum-salary exception and don't count toward salary matching.
   Returns {legal, findings:[{sev,code,msg,clause}], perTeam:[{abbr,before,after,tier}]}. */
function validateTrade(sides) {
  const findings = [], perTeam = [];
  for (const side of sides) {
    const before = teamSalary(side.abbr);
    const outTot = side.outgoing.reduce((a, p) => a + p.salary, 0);
    const inTot = side.incoming ? side.incoming.reduce((a, p) => a + p.salary, 0) : side.incomingTotal;
    const inMin = side.incoming ? side.incoming.filter((p) => p.min).reduce((a, p) => a + p.salary, 0) : 0;
    const inMatch = inTot - inMin;            // what salary matching has to cover
    // incoming salaries that need matching, one entry per player (or one lump if only a total is known)
    const inSals = side.incoming ? side.incoming.filter((p) => !p.min).map((p) => p.salary) : (inMatch > 0 ? [inMatch] : []);
    const after = before - outTot + inTot;
    perTeam.push({ abbr: side.abbr, before, after, outTot, inTot,
                   tier: tierOf(after), nOut: side.outgoing.length });

    const apron1 = before > S.apron1 || after > S.apron1;
    // CBA: a team may aggregate salaries unless it is above the second apron AFTER the trade
    // (a deal that takes it below the second apron may aggregate; doing so hard-caps it there).
    const apron2 = after > S.apron2;
    const absorbs = after <= S.cap + ROOM_CUSHION;
    let allowed, rule;
    if (apron1) { allowed = outTot; rule = "100% (at/over the first apron)"; }
    else { allowed = matchingCap(outTot); rule = "tiered below-apron matching"; }

    if (!absorbs && inMatch > allowed) {
      findings.push({ sev: "error", code: "TRADE_MATCH", abbr: side.abbr,
        msg: `${side.abbr} takes in ${fmt(inMatch)}${inMin ? ` (plus ${fmt(inMin)} in minimum contracts, which don't need matching)` : ""} but may take in at most ${fmt(allowed)} (${rule}).`,
        clause: apron1 ? CLAUSE.APRON1 : CLAUSE.MATCH });
    }
    const outSals = side.outgoing.map((p) => p.salary);
    const noCombining = () => fitsWithoutAggregation(outSals, inSals, (o) => (apron1 ? o : matchingCap(o)));
    if (apron2 && side.outgoing.length > 1 && !noCombining()) {
      findings.push({ sev: "error", code: "AGGREGATION", abbr: side.abbr,
        msg: `${side.abbr} would be over the second apron after this trade, so each incoming player must be covered by a single outgoing salary; this trade needs salaries combined.`,
        clause: CLAUSE.AGG });
    }
    const line = hardCapLine(side.abbr);
    if (line && after > line) {
      findings.push({ sev: "error", code: "HARD_CAP", abbr: side.abbr, line, over: after - line,
        msg: `${side.abbr} is hard-capped at the ${line === S.apron2 ? "second" : "first"} apron (${fmtM(line)}) and would end at ${fmt(after)}.`,
        clause: CLAUSE.HARDCAP });
    }
    for (const p of side.outgoing) {
      if (!p.player) continue;
      const r = restrictionFor(side.abbr, p.player);
      if (!r) continue;
      if (r.kind === "ban") {
        findings.push({ sev: "error", code: "RESTRICTED", abbr: side.abbr, player: p.player, until: r.until,
          msg: `${p.player} can't be traded until ${niceDate(r.until)} (${r.why}).`, clause: CLAUSE.RESTRICT });
      } else if (r.kind === "noagg" && side.outgoing.length > 1 && !noCombining()) {
        findings.push({ sev: "error", code: "NO_AGG", abbr: side.abbr, player: p.player, until: r.until,
          msg: `${p.player} can't be combined with other salaries until ${niceDate(r.until)} (${r.why}).`, clause: CLAUSE.NOAGG });
      }
    }
    if (absorbs && inMatch > allowed) {
      findings.push({ sev: "info", code: "ROOM", abbr: side.abbr,
        msg: `${side.abbr} ends under the cap and absorbs ${fmt(inTot)} into cap room (no matching needed).`,
        clause: CLAUSE.ROOM });
    }
  }
  const d = today();
  if (d > TRADE_DEADLINE && d < TRADES_REOPEN && sides.some((x) => x.outgoing.length)) {
    findings.push({ sev: "error", code: "DEADLINE", abbr: sides[0].abbr,
      msg: `The trade deadline (${niceDate(TRADE_DEADLINE)}) has passed; trades reopen after the Finals.`, clause: CLAUSE.RESTRICT });
  }
  const legal = !findings.some((f) => f.sev === "error");
  return { legal, findings, perTeam };
}

// ---- search (the differentiator) ----------------------------------------
function* combosUpTo(arr, k) {
  const n = arr.length;
  const rec = function* (start, chosen) {
    yield chosen;
    if (chosen.length === k) return;
    for (let i = start; i < n; i++) yield* rec(i + 1, chosen.concat([i]));
  };
  yield* rec(0, []);
}

/* Cheapest legal outgoing package so `abbr` can take in `incomingTotal`.
   Returns {feasible, outgoing, outTot, after, tier} or {feasible:false}. */
function findAcquisition(abbr, incomingTotal, { maxOut = 4, mustKeep = [] } = {}) {
  const roster = (window.ROSTERS[abbr] || []).filter((p) => !mustKeep.includes(p.player));
  let best = null;
  for (const combo of combosUpTo(roster, maxOut)) {
    const outgoing = combo.map((i) => roster[i]);
    const r = validateTrade([{ abbr, outgoing, incomingTotal }]);
    if (!r.legal) continue;
    const outTot = outgoing.reduce((a, p) => a + p.salary, 0);
    if (!best || outTot < best.outTot) {
      best = { feasible: true, outgoing, outTot, incomingTotal,
               after: teamSalary(abbr) - outTot + incomingTotal };
    }
  }
  if (!best) return { feasible: false };
  best.tier = tierOf(best.after);
  return best;
}

/* Enumerate EVERY legal 2-team trade in which `acq` acquires `target`
   (a {player,salary,id} on team `from`). Complete up to maxOut players sent. */
function enumerateTwoTeam(acq, from, target, maxOut = 4) {
  const roster = window.ROSTERS[acq] || [];
  const out = [];
  for (const combo of combosUpTo(roster, maxOut)) {
    if (!combo.length) continue;
    const outgoing = combo.map((i) => roster[i]);
    const outTot = outgoing.reduce((a, p) => a + p.salary, 0);
    const sides = [
      { abbr: acq, outgoing, incoming: [target] },
      { abbr: from, outgoing: [target], incoming: outgoing },
    ];
    const r = validateTrade(sides);
    if (!r.legal) continue;
    out.push({
      teams: 2, via: null, outgoing, outTot,
      afterA: teamSalary(acq) - outTot + target.salary,
      afterB: teamSalary(from) - target.salary + outTot,
    });
  }
  out.sort((x, y) => x.outgoing.length - y.outgoing.length || x.outTot - y.outTot);
  return out;
}

/* Is one team's side of a trade legal? (outgoing salaries + a single incoming total) */
function sideLegal(team, outgoingSalaries, incoming) {
  // validateTrade reads p.salary from each outgoing item. Wrap the raw numbers
  // (passing bare numbers made every comparison NaN and every trade "legal").
  const outgoing = outgoingSalaries.map((s) => (typeof s === "number" ? { salary: s } : s));
  // `incoming` is a list of players (so minimum contracts can be exempted) or a plain total
  return validateTrade([Array.isArray(incoming) ? { abbr: team, outgoing, incoming } : { abbr: team, outgoing, incomingTotal: incoming }]).legal;
}

/* Full check of one package: legal for the acquirer AND every source team
   (with routing). Returns the routing map, or null if any side is illegal. */
function routePackage(acq, targets, outgoing) {
  const sources = [...new Set(targets.map((t) => t.team))];
  const totalIn = targets.reduce((a, t) => a + t.salary, 0);
  const outTot = outgoing.reduce((a, p) => a + p.salary, 0);
  if (!sideLegal(acq, outgoing, targets)) return null;
  const srcTargets = {};
  sources.forEach((s) => srcTargets[s] = targets.filter((t) => t.team === s));
  if (sources.length === 1) return sideLegal(sources[0], srcTargets[sources[0]], outgoing) ? { [sources[0]]: outgoing } : null;
  return assignToSources(outgoing, sources, srcTargets);
}

/* Smallest outgoing salary that legally matches `incoming` for a below-apron team. */
function minOutgoingFor(incoming) {
  let lo = 0, hi = Math.max(incoming, 1);
  while (lo < hi) { const m = Math.floor((lo + hi) / 2); if (matchingCap(m) >= incoming) hi = m; else lo = m + 1; }
  return lo;
}

/* Enumerate every legal way for `acq` to acquire ALL of `targets`
   (each = {player,salary,id,team}; may be on different teams -> multi-team).
   Returns {trades:[{outgoing,outTot,routing}], sources, totalIn, error?}. */
function enumerateAcquire(acq, targets, opts = {}) {
  if (typeof opts === "number") opts = { maxOut: opts };
  const maxOut = opts.maxOut || 4, protect = new Set(opts.protect || []), sort = opts.sort || "fair";
  if (!targets.length) return { trades: [], sources: [], totalIn: 0 };
  const sources = [...new Set(targets.map((t) => t.team))];
  if (sources.includes(acq)) return { error: "A target is already on the acquiring team." };
  const blocked = targets.map((t) => ({ t, r: restrictionFor(t.team, t.player) })).filter((x) => x.r && x.r.kind === "ban");
  if (blocked.length) return { blocked: blocked.map((x) => ({ player: x.t.player, until: x.r.until, why: x.r.why })), sources, totalIn: 0, trades: [] };
  const all = window.ROSTERS[acq] || [];
  const roster = all.filter((p) => !protect.has(p.player) && restrictionFor(acq, p.player)?.kind !== "ban");
  const excluded = all.length - roster.length;
  const totalIn = targets.reduce((a, t) => a + t.salary, 0);
  const vIn = targets.reduce((a, t) => a + valOf(t), 0);
  const srcTargets = {};
  sources.forEach((s) => srcTargets[s] = targets.filter((t) => t.team === s));
  const trades = [];
  for (const combo of combosUpTo(roster, maxOut)) {
    if (!combo.length) continue;
    const outgoing = combo.map((i) => roster[i]);
    const outTot = outgoing.reduce((a, p) => a + p.salary, 0);
    if (!sideLegal(acq, outgoing, targets)) continue;                        // acquirer's side
    let routing = null;
    if (sources.length === 1) {
      const B = sources[0];
      if (sideLegal(B, srcTargets[B], outgoing)) routing = { [B]: outgoing };
    } else {
      routing = assignToSources(outgoing, sources, srcTargets);
    }
    if (!routing) continue;
    // value change (wins, rest of season) for every team in the deal
    const delta = { [acq]: vIn - outgoing.reduce((a, p) => a + valOf(p), 0) };
    for (const s of sources) delta[s] = routing[s].reduce((a, p) => a + valOf(p), 0) - srcTargets[s].reduce((a, p) => a + valOf(p), 0);
    const fairness = Math.max(...Object.values(delta).map(Math.abs));
    trades.push({ outgoing, outTot, routing, multi: sources.length > 1, delta, fairness });
  }
  const by = {
    fair: (a, b) => a.fairness - b.fairness || a.outgoing.length - b.outgoing.length,
    gain: (a, b) => b.delta[acq] - a.delta[acq] || a.outgoing.length - b.outgoing.length,
    players: (a, b) => a.outgoing.length - b.outgoing.length || a.outTot - b.outTot,
    salary: (a, b) => a.outTot - b.outTot,
  };
  trades.sort(by[sort] || by.fair);
  return { trades, sources, totalIn, vIn, excluded };
}
function assignToSources(outgoing, sources, srcTargets) {
  const n = outgoing.length, k = sources.length, total = Math.pow(k, n);
  for (let mask = 0; mask < total; mask++) {
    const assign = {}; sources.forEach((s) => assign[s] = []);
    let m = mask;
    for (let i = 0; i < n; i++) { assign[sources[m % k]].push(outgoing[i]); m = Math.floor(m / k); }
    let ok = true;
    for (const s of sources) {
      if (!sideLegal(s, srcTargets[s], assign[s])) { ok = false; break; }
    }
    if (ok) return assign;
  }
  return null;
}

function headshot(id) {
  return id ? `https://cdn.nba.com/headshots/nba/latest/260x190/${id}.png` : null;
}
function initials(name) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
}

// expose


/* ---- would the team actually move him? ------------------------------------
   Cap rules decide what's legal; these are the usual reasons a team says no.
   level 2 = treated as off limits unless you ask for him by name. */
const SEASON_START = 2026;
function keepReason(team, p) {
  if (!p) return null;
  const roster = [...(window.ROSTERS[team] || [])].sort((a, b) => valOf(b) - valOf(a));
  const rank = roster.findIndex((x) => x.player === p.player);
  const why = []; let level = 0;
  if (p.dr && p.dr[0] >= SEASON_START - 2 && p.dr[1] <= 10) { level = 2; why.push(`No. ${p.dr[1]} pick in ${p.dr[0]}`); }
  if (rank === 0 && valOf(p) >= 2) { level = 2; why.push(`${team}'s most valuable player this season`); }
  else if (rank === 1 && valOf(p) >= 4) { level = 2; why.push(`one of ${team}'s two best players this season`); }
  if (!level && p.age != null && p.age <= 22 && p.dr && p.dr[1] <= 30) { level = 1; why.push(`${p.age}, on his rookie deal, No. ${p.dr[1]} pick in ${p.dr[0]}`); }
  return level ? { level, text: why.join("; ") } : null;
}
const isCore = (team, p) => (keepReason(team, p)?.level || 0) >= 2;
/* contract shape */
const yearsLeft = (p) => (p.yrs ? p.yrs.length : 1);
const owedTotal = (p) => (p.yrs ? p.yrs.reduce((a, y) => a + y, 0) : p.salary);
function contractNote(p) {
  const n = yearsLeft(p), last = SEASON_START + n;
  const yr = (i) => `${SEASON_START + i}-${String(SEASON_START + i + 1).slice(2)}`;
  const opts = p.opt ? [...p.opt].map((c, i) => [c, i]).filter(([c, i]) => i > 0 && (c === "P" || c === "T")) : [];
  let o = "";
  if (opts.length) {
    const kind = opts[0][0] === "P" ? "player" : "team";
    o = opts.length === 1 ? ` (${kind} option ${yr(opts[0][1])})` : ` (${kind} options from ${yr(opts[0][1])})`;
  }
  return (n === 1 ? "expiring" : `through ${last - 1}-${String(last).slice(2)}`) + o;
}

/* ---- luxury tax -------------------------------------------------------------
   2023 CBA schedule: rates per $1 over the tax line, in brackets that grow with
   the cap; repeaters pay $1 more in every bracket. An estimate on today's payroll
   (the real bill uses the season-end figure). */
const isRepeater = (team) => !!(window.RULES && (window.RULES.repeaters || []).includes(team));
function taxBill(payroll, repeater) {
  const T = (window.RULES && window.RULES.tax) || { bracket: 6064000, rates: [1, 1.25, 3.5, 4.75], repeater_rates: [3, 3.25, 5.5, 6.75], step: 0.5 };
  const R = repeater ? T.repeater_rates : T.rates;
  let over = payroll - S.tax, bill = 0, i = 0;
  while (over > 0) {
    const rate = i < R.length ? R[i] : R[R.length - 1] + T.step * (i - R.length + 1);
    bill += Math.min(over, T.bracket) * rate; over -= T.bracket; i++;
  }
  return bill;
}
const teamTax = (team, payroll) => taxBill(payroll, isRepeater(team));
const LINES = { cap: () => S.cap, tax: () => S.tax, apron1: () => S.apron1, apron2: () => S.apron2 };
const LINE_LABEL = { cap: "the cap", tax: "the tax", apron1: "the 1st apron", apron2: "the 2nd apron" };

const eligible = (team, protect, keep) => (window.ROSTERS[team] || []).filter((p) => !(protect && protect.has(p.player)) &&
  !(keep && keep.has(team + "|" + p.player)) && restrictionFor(team, p.player)?.kind !== "ban");
const partnerPool = (team, opts) => eligible(team, null, opts.keepSet).filter((p) => opts.allowCore || !isCore(team, p));
const sumSal = (ps) => ps.reduce((a, p) => a + p.salary, 0);
const sumVal = (ps) => ps.reduce((a, p) => a + valOf(p), 0);

/* What can `team` get for `outgoing`? (also: salary dumps, with allowEmpty)
   Searches every other team and every package of up to maxIn of its players
   (0 players too when allowEmpty) where BOTH sides are legal. */
function enumerateSell(team, outgoing, opts = {}) {
  const maxIn = opts.maxIn ?? 2, allowEmpty = !!opts.allowEmpty, sort = opts.sort || "gain", tol = opts.tol ?? 0.5;
  if (!outgoing.length) return { trades: [] };
  const blocked = outgoing.map((p) => ({ p, r: restrictionFor(team, p.player) })).filter((x) => x.r && (x.r.kind === "ban" || outgoing.length > 1));
  if (blocked.length) return { trades: [], blocked: blocked.map((x) => ({ player: x.p.player, until: x.r.until, why: x.r.why, kind: x.r.kind })) };
  const outTot = sumSal(outgoing), outVal = sumVal(outgoing);
  const before = teamSalary(team), trades = [];
  let checked = 0;
  opts.keepSet = new Set(opts.keep || []);
  for (const B of Object.keys(window.ROSTERS)) {
    if (B === team) continue;
    const roster = partnerPool(B, opts);
    for (const combo of combosUpTo(roster, maxIn)) {
      if (!combo.length && !allowEmpty) continue;
      checked++;
      const incoming = combo.map((i) => roster[i]), inTot = sumSal(incoming);
      if (!sideLegal(B, incoming, outgoing)) continue;
      if (!sideLegal(team, outgoing, incoming)) continue;
      const inVal = sumVal(incoming), after = before - outTot + inTot;
      if (outVal - inVal < -tol) continue;                  // partner would lose too much
      trades.push({ partner: B, incoming, inTot, saved: outTot - inTot, after,
        taxSaved: teamTax(team, before) - teamTax(team, after),
        delta: { [team]: inVal - outVal, [B]: outVal - inVal }, fairness: Math.abs(inVal - outVal),
        best: incoming.reduce((m, p) => Math.max(m, valOf(p)), 0) });
    }
  }
  const by = {
    gain: (a, b) => b.delta[team] - a.delta[team] || a.incoming.length - b.incoming.length,
    fair: (a, b) => a.fairness - b.fairness || b.delta[team] - a.delta[team],
    star: (a, b) => b.best - a.best || a.incoming.length - b.incoming.length,
    saved: (a, b) => b.saved - a.saved || b.delta[team] - a.delta[team],
  };
  trades.sort(by[sort] || by.gain);
  return { trades, outTot, outVal, before, checked };
}

/* Cheapest way, in wins, for `team` to finish at or under a line.
   Almost nobody has cap room mid-season, so a partner must send salary back to
   match, which caps what one partner can absorb (about $9M). The search therefore
   also splits the outgoing salary between two partners (a three-team deal).
   Per partner: up to maxOut players sent, up to maxIn taken back. */
function enumerateUnder(team, line, opts = {}) {
  const maxOut = opts.maxOut ?? 2, maxIn = opts.maxIn ?? 1, tol = opts.tol ?? 0.5, protect = new Set(opts.protect || []);
  const L = LINES[line](), before = teamSalary(team), need = before - L;
  if (need <= 0) return { trades: [], already: true, before, L, need };
  const mine = eligible(team, protect).filter((p) => opts.allowOwnCore || !isCore(team, p));
  opts.keepSet = new Set(opts.keep || []);
  const partners = Object.keys(window.ROSTERS).filter((t) => t !== team).map((t) => ({ t, roster: partnerPool(t, opts) }));
  // 1. every legal "leg": a subset of my players to one partner, ≤maxIn back
  const subsets = [];
  let checked = 0;
  for (const oc of combosUpTo(mine, maxOut)) {
    if (!oc.length) continue;
    const out = oc.map((i) => mine[i]), outTot = sumSal(out), outVal = sumVal(out);
    const opts2 = [];
    for (const { t: B, roster } of partners) {
      for (const ic of combosUpTo(roster, maxIn)) {
        const inc = ic.map((i) => roster[i]), inTot = sumSal(inc);
        if (inTot >= outTot) continue;                      // must shed salary
        checked++;
        if (!sideLegal(B, inc, out)) continue;
        const gain = outVal - sumVal(inc);                  // partner's win change
        if (gain < -tol) continue;
        opts2.push({ partner: B, outgoing: out, incoming: inc, outTot, inTot, saved: outTot - inTot, cost: gain });
      }
    }
    // Pareto frontier: more salary shed for fewer wins lost
    opts2.sort((x, y) => x.cost - y.cost || y.saved - x.saved);
    const front = []; let bestSaved = -1;
    for (const o of opts2) if (o.saved > bestSaved + 1) { front.push(o); bestSaved = o.saved; }
    if (front.length) subsets.push({ idx: new Set(oc), front: front.slice(-14) });
  }
  // 2. one leg or two legs (different partners, disjoint players) that reach the line
  const found = [];
  let closest = null;
  const consider = (legs) => {
    const saved = legs.reduce((a, l) => a + l.saved, 0);
    if (!closest || saved > closest.saved) closest = { legs, saved };
    if (saved < need) return;
    const out = legs.flatMap((l) => l.outgoing), inTot = legs.reduce((a, l) => a + l.inTot, 0);
    if (!sideLegal(team, out, legs.flatMap((l) => l.incoming))) return;   // e.g. 2nd-apron aggregation
    found.push(legs);
  };
  for (const S of subsets) for (const o of S.front) consider([o]);
  for (let i = 0; i < subsets.length; i++) for (let j = i + 1; j < subsets.length; j++) {
    const A = subsets[i], B = subsets[j];
    if ([...A.idx].some((x) => B.idx.has(x))) continue;
    const maxA = A.front[A.front.length - 1].saved, maxB = B.front[B.front.length - 1].saved;
    if (maxA + maxB < need) { if (!closest || maxA + maxB > closest.saved) consider([A.front[A.front.length - 1], B.front[B.front.length - 1]].filter((x, k, arr) => k === 0 || x.partner !== arr[0].partner)); continue; }
    for (const a of A.front) for (const b of B.front) if (a.partner !== b.partner && a.saved + b.saved >= need) consider([a, b]);
  }
  const shape = (legs) => {
    const outTot = legs.reduce((a, l) => a + l.outTot, 0), inTot = legs.reduce((a, l) => a + l.inTot, 0), after = before - outTot + inTot;
    const delta = { [team]: -legs.reduce((a, l) => a + l.cost, 0) };
    legs.forEach((l) => (delta[l.partner] = l.cost));
    return { legs, outTot, inTot, after, cost: -delta[team], delta, taxSaved: teamTax(team, before) - teamTax(team, after),
      moves: legs.reduce((a, l) => a + l.outgoing.length + l.incoming.length, 0) };
  };
  const trades = found.map(shape).sort((a, b) => a.cost - b.cost || a.legs.length - b.legs.length || a.moves - b.moves).slice(0, 300);
  // the closest attempt may reach the line on paper and still break a rule for this team (e.g. 2nd-apron aggregation)
  const why = (legs) => {
    const out = legs.flatMap((l) => l.outgoing), inTot = legs.reduce((a, l) => a + l.inTot, 0);
    return validateTrade([{ abbr: team, outgoing: out, incoming: legs.flatMap((l) => l.incoming) }]).findings.filter((f) => f.sev === "error");
  };
  return { trades, before, L, need, checked, closest: trades.length ? null : closest && Object.assign(shape(closest.legs), { why: why(closest.legs) }) };
}

window.ENG = { S, fmt, fmtM, teamSalary, rosterSum, deadMoney, tierOf, TIER_LABEL,
  validateTrade, findAcquisition, enumerateTwoTeam, TPE_BUFFER, ROOM_CUSHION, fitsWithoutAggregation, enumerateAcquire,
  sideLegal, routePackage, minOutgoingFor, today, niceDate, restrictionFor, hardCapLine, valOf, matchingCap, headshot, initials, combosUpTo,
  taxBill, teamTax, isRepeater, enumerateSell, enumerateUnder, LINES, LINE_LABEL,
  keepReason, isCore, yearsLeft, owedTotal, contractNote };
