/* NBA cap engine — 2026-27. A JS port of the nba-cap-lint linter + search.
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
  MATCH: "CBA Art. VII — Traded Player Exception (salary-matching limits by apron tier)",
  AGG: "CBA Art. VII — second-apron prohibition on aggregating salaries in a trade",
  ROOM: "CBA Art. VII — a team under the cap absorbs incoming salary into cap room",
  FLOOR: "CBA Art. VII — minimum team salary (90% of the cap)",
  APRON1: "CBA Art. VII — at/over the first apron: cannot take back more than sent (100%)",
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
function matchingCap(out) {
  for (const t of S.tiers) if (out <= t.ub) return out * t.pct + t.flat;
  return out;
}

/* Validate a trade. sides = [{abbr, outgoing:[{player,salary}], incomingTotal}].
   Returns {legal, findings:[{sev,code,msg,clause}], perTeam:[{abbr,before,after,tier}]}. */
function validateTrade(sides) {
  const findings = [], perTeam = [];
  for (const side of sides) {
    const before = teamSalary(side.abbr);
    const outTot = side.outgoing.reduce((a, p) => a + p.salary, 0);
    const inTot = side.incomingTotal;
    const after = before - outTot + inTot;
    perTeam.push({ abbr: side.abbr, before, after, outTot, inTot,
                   tier: tierOf(after), nOut: side.outgoing.length });

    const apron1 = before > S.apron1 || after > S.apron1;
    const apron2 = before > S.apron2 || after > S.apron2;
    const absorbs = after <= S.cap + 0.5;
    let allowed, rule;
    if (apron1) { allowed = outTot; rule = "100% (at/over the first apron)"; }
    else { allowed = matchingCap(outTot); rule = "tiered below-apron matching"; }

    if (!absorbs && inTot > allowed + 0.5) {
      findings.push({ sev: "error", code: "TRADE_MATCH", abbr: side.abbr,
        msg: `${side.abbr} takes in ${fmt(inTot)} but may take in at most ${fmt(allowed)} (${rule}).`,
        clause: apron1 ? CLAUSE.APRON1 : CLAUSE.MATCH });
    }
    if (apron2 && side.outgoing.length > 1) {
      findings.push({ sev: "error", code: "AGGREGATION", abbr: side.abbr,
        msg: `${side.abbr} is at/over the second apron and cannot combine ${side.outgoing.length} salaries into one trade.`,
        clause: CLAUSE.AGG });
    }
    if (absorbs && inTot > allowed + 0.5) {
      findings.push({ sev: "info", code: "ROOM", abbr: side.abbr,
        msg: `${side.abbr} ends under the cap and absorbs ${fmt(inTot)} into cap room (no matching needed).`,
        clause: CLAUSE.ROOM });
    }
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

/* Largest single salary `abbr` could legally take back sending ≤ maxOut players. */
function maxTakeback(abbr, { maxOut = 3 } = {}) {
  const roster = window.ROSTERS[abbr] || [];
  const before = teamSalary(abbr);
  let best = { incoming: 0, outgoing: [] };
  for (const combo of combosUpTo(roster, maxOut)) {
    const outgoing = combo.map((i) => roster[i]);
    const outTot = outgoing.reduce((a, p) => a + p.salary, 0);
    const apron1 = before > S.apron1 || (before - outTot) > S.apron1;
    // max incoming that keeps it legal
    let cap;
    if (apron1) cap = outTot;                 // 100% rule
    else cap = Math.max(matchingCap(outTot),  // tiered matching, or
                        S.cap - (before - outTot)); // fill remaining cap room
    if (cap > best.incoming) best = { incoming: cap, outgoing, outTot };
  }
  best.after = before - best.outTot + best.incoming;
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
      { abbr: acq, outgoing, incomingTotal: target.salary },
      { abbr: from, outgoing: [target], incomingTotal: outTot },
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
function sideLegal(team, outgoingSalaries, incomingTotal) {
  // validateTrade reads p.salary from each outgoing item — wrap the raw numbers
  // (passing bare numbers made every comparison NaN and every trade "legal").
  const outgoing = outgoingSalaries.map((s) => (typeof s === "number" ? { salary: s } : s));
  return validateTrade([{ abbr: team, outgoing, incomingTotal }]).legal;
}

/* Full check of one package: legal for the acquirer AND every source team
   (with routing). Returns the routing map, or null if any side is illegal. */
function routePackage(acq, targets, outgoing) {
  const sources = [...new Set(targets.map((t) => t.team))];
  const totalIn = targets.reduce((a, t) => a + t.salary, 0);
  const outTot = outgoing.reduce((a, p) => a + p.salary, 0);
  if (!sideLegal(acq, outgoing.map((p) => p.salary), totalIn)) return null;
  const srcTargets = {};
  sources.forEach((s) => srcTargets[s] = targets.filter((t) => t.team === s).map((t) => t.salary));
  if (sources.length === 1) return sideLegal(sources[0], srcTargets[sources[0]], outTot) ? { [sources[0]]: outgoing } : null;
  return assignToSources(outgoing, sources, srcTargets);
}

/* Smallest outgoing salary that legally matches `incoming` for a below-apron team. */
function minOutgoingFor(incoming) {
  const t = S.tiers;
  const capAtUb0 = t[0].ub * t[0].pct + t[0].flat;      // ~18.45M
  const capAtUb1 = t[1].ub + t[1].flat;                 // ~44.3M
  if (incoming <= capAtUb0) return Math.max(0, (incoming - t[0].flat) / t[0].pct);
  if (incoming <= capAtUb1) return incoming - t[1].flat;
  return (incoming - t[2].flat) / t[2].pct;
}

/* Enumerate every legal way for `acq` to acquire ALL of `targets`
   (each = {player,salary,id,team}; may be on different teams -> multi-team).
   Returns {trades:[{outgoing,outTot,routing}], sources, totalIn, error?}. */
function enumerateAcquire(acq, targets, maxOut = 4) {
  if (!targets.length) return { trades: [], sources: [], totalIn: 0 };
  const sources = [...new Set(targets.map((t) => t.team))];
  if (sources.includes(acq)) return { error: "A target is already on the acquiring team." };
  const roster = window.ROSTERS[acq] || [];
  const totalIn = targets.reduce((a, t) => a + t.salary, 0);
  const srcTargets = {};
  sources.forEach((s) => srcTargets[s] = targets.filter((t) => t.team === s).map((t) => t.salary));
  const trades = [];
  for (const combo of combosUpTo(roster, maxOut)) {
    if (!combo.length) continue;
    const outgoing = combo.map((i) => roster[i]);
    const outTot = outgoing.reduce((a, p) => a + p.salary, 0);
    if (!sideLegal(acq, outgoing.map((p) => p.salary), totalIn)) continue;   // A's side
    let routing = null;
    if (sources.length === 1) {
      const B = sources[0];
      if (sideLegal(B, srcTargets[B], outTot)) routing = { [B]: outgoing };
    } else {
      routing = assignToSources(outgoing, sources, srcTargets);
    }
    if (routing) trades.push({ outgoing, outTot, routing, multi: sources.length > 1 });
  }
  trades.sort((a, b) => a.outgoing.length - b.outgoing.length || a.outTot - b.outTot);
  return { trades, sources, totalIn };
}
function assignToSources(outgoing, sources, srcTargets) {
  const n = outgoing.length, k = sources.length, total = Math.pow(k, n);
  for (let mask = 0; mask < total; mask++) {
    const assign = {}; sources.forEach((s) => assign[s] = []);
    let m = mask;
    for (let i = 0; i < n; i++) { assign[sources[m % k]].push(outgoing[i]); m = Math.floor(m / k); }
    let ok = true;
    for (const s of sources) {
      if (!sideLegal(s, srcTargets[s], assign[s].reduce((a, p) => a + p.salary, 0))) { ok = false; break; }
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
window.ENG = { S, fmt, fmtM, teamSalary, rosterSum, deadMoney, tierOf, TIER_LABEL,
  validateTrade, findAcquisition, maxTakeback, enumerateTwoTeam, enumerateAcquire,
  sideLegal, routePackage, minOutgoingFor, matchingCap, headshot, initials, combosUpTo };
