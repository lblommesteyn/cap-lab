/* Multi-year books and projections, 2026-27 to 2029-30. Needs data.js (ROSTERS, FUTURE, RULES)
   and engine.js. Everything here is an estimate: future salary comes from Basketball-Reference
   contract pages, future cap lines are projections, and cap holds are approximations. */
(function () {
  "use strict";
  const E = window.ENG, S = E.S;
  const F = window.FUTURE || { dead: {}, mpg: {}, left: {}, avgSalary: 0 };
  const SEASONS = ["2026-27", "2027-28", "2028-29", "2029-30"];
  const N = SEASONS.length;

  /* ---- cap lines ---------------------------------------------------------
     2027-28: the league's projection to teams, $176M cap and $213M tax (Fred Katz, The Athletic,
     Sept 12, 2026, via NBC Sports). The aprons are not in that report; they grow at the cap's rate
     (2023 CBA), so they are scaled by 176/164.961. After 2027-28 the "expected" path repeats that
     step (+6.7% a year), a Cap Lab assumption. The "max" path grows every line 10% a year from
     2026-27, the most the 2023 CBA lets the cap rise in one season (CBA Art. VII, cap smoothing). */
  const PROJ_2728 = { cap: 176000000, tax: 213000000 };
  const SRC = { text: "NBA projection to teams (Fred Katz, The Athletic, Sept 12, 2026)",
    url: "https://www.nbcsports.com/nba/news/nba-informs-teams-of-slight-increase-in-salary-cap-projection-for-2027-28-season-to-176-million" };
  const MAX_GROWTH = 0.10;
  const EXP_GROWTH = Math.round((PROJ_2728.cap / S.cap - 1) * 1000) / 1000;      // 0.067
  // minimums (2026-27 scale, sources/rules_2026-27.json), grown with the cap
  const MIN_ROOKIE = 1357763, MIN_VET1 = 2185116, MIN_VET2 = 2449421;
  const SCEN = { expected: "Expected", max: "Max (+10% a year)" };

  const _lines = {};
  function lines(i, scen = "expected") {
    const key = scen + i;
    if (_lines[key]) return _lines[key];
    const base = { cap: S.cap, tax: S.tax, apron1: S.apron1, apron2: S.apron2 };
    let L;
    if (i === 0) L = base;
    else if (scen === "max") { const g = Math.pow(1 + MAX_GROWTH, i); L = { cap: base.cap * g, tax: base.tax * g, apron1: base.apron1 * g, apron2: base.apron2 * g }; }
    else {
      const k = PROJ_2728.cap / S.cap, g = Math.pow(1 + EXP_GROWTH, i - 1);
      L = { cap: PROJ_2728.cap * g, tax: PROJ_2728.tax * g, apron1: base.apron1 * k * g, apron2: base.apron2 * k * g };
    }
    for (const x of ["cap", "tax", "apron1", "apron2"]) L[x] = Math.round(L[x]);
    const r = L.cap / S.cap;                         // everything else indexed to the cap
    Object.assign(L, { season: SEASONS[i], scen, ratio: r, floor: Math.round(L.cap * 0.9),
      minRookie: Math.round(MIN_ROOKIE * r), minVet1: Math.round(MIN_VET1 * r), minVet2: Math.round(MIN_VET2 * r), avgSalary: Math.round(F.avgSalary * r),
      bracket: Math.round(((window.RULES && window.RULES.tax && window.RULES.tax.bracket) || 6064000) * r) });
    return (_lines[key] = L);
  }
  function tierAt(sal, L) {
    return sal > L.apron2 ? "second_apron" : sal > L.apron1 ? "first_apron" : sal > L.tax ? "taxpayer" : sal > L.cap ? "over_cap" : "under_cap";
  }
  /* luxury tax on a projected payroll: same 2023 CBA rates as engine.taxBill, brackets grown with
     the cap. Repeater status is held at today's list (we have no tax history past 2025-26). */
  function taxAt(payroll, L, repeater) {
    const T = (window.RULES && window.RULES.tax) || { rates: [1, 1.25, 3.5, 4.75], repeater_rates: [3, 3.25, 5.5, 6.75], step: 0.5 };
    const R = repeater ? T.repeater_rates : T.rates;
    let over = payroll - L.tax, bill = 0, i = 0;
    while (over > 0) {
      const rate = i < R.length ? R[i] : R[R.length - 1] + T.step * (i - R.length + 1);
      bill += Math.min(over, L.bracket) * rate; over -= L.bracket; i++;
    }
    return bill;
  }

  /* ---- a player's year ---------------------------------------------------
     yrs[i] is his salary in season i (0 = 2026-27); opt[i] marks an option on that season
     ("P" player, "T" team, "E" early termination, treated like a player option). Options on
     2026-27 were already decided. A season is option-dependent if any option sits on it or on
     an earlier future season, since declining one ends the contract. */
  const salAt = (p, i) => (i === 0 ? p.salary : (p.yrs && p.yrs[i]) || 0);
  function optKind(p, i) {
    if (!p.opt || i === 0) return "g";
    for (let j = 1; j <= i && j < p.opt.length; j++) {
      if (p.opt[j] === "P" || p.opt[j] === "E") return "po";
      if (p.opt[j] === "T") return "to";
    }
    return "g";
  }
  // rough years of service: from the draft year when known, else from age (20 at entry)
  const SEASON0 = 2026;
  const yosAt = (p, i) => Math.max(0, p.dr ? SEASON0 + i - p.dr[0] : (p.age || 25) + i - 20);
  /* Cap hold (CBA Art. VII, Sec. 4) for a player whose contract ended the season before i. We do
     not know Bird status, so every free agent is treated as a Bird player: 190% of his last
     salary if below the league average, 150% if above. Players finishing a first-round rookie
     scale deal: 300% / 250%. Minimum-salary players: the two-year minimum, or the one-year minimum
     with one year of service. Never above the maximum salary for his years of service (25/30/35%
     of the cap). Rules per the Hoops Rumors cap holds glossary (May 2025, 2023 CBA):
     https://www.hoopsrumors.com/2025/05/hoops-rumors-glossary-cap-holds-9.html */
  // players another team waived (their dead money is on its books) are no longer on a rookie deal
  const WAIVED = new Set(Object.values(F.dead).flat().map((d) => d.player));
  function capHold(p, i, L) {
    const prev = salAt(p, i - 1);
    if (!prev) return 0;
    const y = yosAt(p, i);
    if (p.min || p.ms) return y <= 1 ? L.minVet1 : L.minVet2;
    const rookie = p.dr && p.dr[1] <= 30 && SEASON0 + i - 1 === p.dr[0] + 3 && !WAIVED.has(p.player);
    const pct = rookie ? (prev < L.avgSalary ? 3.0 : 2.5) : prev < L.avgSalary ? 1.9 : 1.5;
    const max = L.cap * (y >= 10 ? 0.35 : y >= 7 ? 0.30 : 0.25);
    return Math.round(Math.min(prev * pct, max));
  }

  /* ---- a team's book ------------------------------------------------------
     trade: [{abbr, outgoing:[players], incoming:[players]}] as in validateTrade (players are
     roster records with yrs/opt). Returns the roster after the trade, by name. */
  function rosterAfter(team, trade) {
    let ps = (Object.hasOwn(window.ROSTERS, team) ? window.ROSTERS[team] : []).slice();
    for (const s of trade || []) {
      if (s.abbr !== team) continue;
      const out = new Set((s.outgoing || []).map((p) => p.player));
      ps = ps.filter((p) => !out.has(p.player)).concat(s.incoming || []);
    }
    return ps;
  }
  /* One season of one team's book. Season 0 uses Cap Lab's 2026-27 cap salary (contracts plus today's
     dead money), moved by the trade; later seasons sum contracts. */
  function book(team, i, opts = {}) {
    const L = lines(i, opts.scen), ps = rosterAfter(team, opts.trade);
    const b = { team, season: SEASONS[i], i, L, g: 0, po: 0, to: 0, dead: 0, ng: null, players: 0, holds: 0, holdList: [], rows: [] };
    for (const p of ps) {
      const amt = salAt(p, i);
      if (amt > 0) { const k = optKind(p, i); b[k] += amt; b.players++; b.rows.push({ player: p.player, amt, kind: k }); }
      else if (i > 0 && p.yrs && p.yrs.length === i) {       // contract just ended: cap hold
        const h = capHold(p, i, L);
        if (h) { b.holds += h; b.holdList.push({ player: p.player, amt: h }); }
      }
    }
    for (const d of F.dead[team] || []) if (i > 0 && d.yrs[i]) b.dead += d.yrs[i];
    if (i === 0) {
      // Cap Lab's figure (contracts + dead money), moved by whatever the trade moves
      const moved = rosterAfter(team, opts.trade).reduce((a, p) => a + p.salary, 0) - E.rosterSum(team);
      b.committed = E.teamSalary(team) + moved;
      b.dead = E.deadMoney(team);
    } else b.committed = b.g + b.po + b.to + b.dead;
    // incomplete roster charge (Art. VII, Sec. 4): fewer than 12 players or holds, each empty
    // spot counts as a rookie minimum toward room
    const spots = (n) => Math.max(0, 12 - n) * L.minRookie;
    b.charge = i === 0 ? 0 : spots(b.players + b.holdList.length);
    b.chargeNoHolds = i === 0 ? 0 : spots(b.players);
    b.room = L.cap - b.committed - b.chargeNoHolds;                 // every free agent renounced
    b.roomHolds = L.cap - b.committed - b.holds - b.charge;          // every free agent kept
    // payroll for tax and aprons: committed salary, filled to 14 players with rookie minimums
    b.fill = i === 0 ? 0 : Math.max(0, 14 - b.players) * L.minRookie;
    b.payroll = b.committed + b.fill;
    b.tax = i === 0 ? E.teamTax(team, b.committed) : taxAt(b.payroll, L, E.isRepeater(team));
    b.tier = i === 0 ? E.tierOfTeam(team, b.committed) : tierAt(b.payroll, L);   // this season: aprons on Apron Team Salary
    return b;
  }
  const books = (team, opts = {}) => SEASONS.map((s, i) => book(team, i, opts));

  /* ---- long-term value ----------------------------------------------------
     Wins above replacement over the rest of the contract. This season: the site's rest-of-season
     value. Each later season: (rating + 2) x (minutes per game / 48) x 2.7, a full 82 games, with
     minutes held at this season's and the rating moved by a simple aging curve (a Cap Lab
     assumption, not fitted): +0.6 a year through age 23, +0.3 to 26, flat 27-28, -0.4 to 31,
     -0.8 from 32. Each later season is scaled by the player's availability (the share of games
     he's projected to play, as this season's value uses; 0.85 when unknown), so a full 82 games
     is never assumed. Option years count as played. Floored at zero (a replacement player). */
  const ageStep = (a) => (a <= 23 ? 0.6 : a <= 26 ? 0.3 : a <= 28 ? 0 : a <= 31 ? -0.4 : -0.8);
  function longTerm(p, team) {
    const nY = p.yrs ? p.yrs.length : 1, mpg = F.mpg[(team || p.team) + "|" + p.player];
    const known = typeof p.r === "number" && typeof mpg === "number";
    const left = F.left[team || p.team] ?? 82;
    const wins = [], pay = [];
    let r = p.r;
    const avail = typeof p.a === "number" ? p.a : 0.85;
    for (let i = 0; i < nY; i++) {
      if (i > 0 && known) r += ageStep((p.age || 27) + i - 1);
      wins.push(i === 0 ? E.valOf(p) : known ? Math.max(0, (r + 2) * (mpg / 48) * 2.7) * avail : 0);
      pay.push(i === 0 ? salAt(p, 0) * left / 82 : salAt(p, i));
    }
    const total = wins.reduce((a, x) => a + x, 0), owed = pay.reduce((a, x) => a + x, 0);
    return { wins, pay, total, owed, known, years: nY, perWin: total > 0.05 ? owed / total : null };
  }
  /* A player's contract wins are unknown when he has no minutes this season and his deal runs past
     it: later seasons would count as zero, so trade totals that include him are shown as "--". */
  const unrated = (ps, team) => ps.filter((p) => { const x = longTerm(p, p.team || team); return !x.known && x.years > 1; }).length;
  /* What a trade does to each team: long-term wins over every contract year, salary still owed
     after this season (every contract year, so it matches the wins) and projected tax
     (2026-27 to 2029-30). A trade moves no dead money, so owed salary is the players' alone. */
  function tradeImpact(trade, scen = "expected") {
    const out = {};
    const later = (ps) => ps.reduce((a, p) => a + (p.yrs || []).slice(1).reduce((b, x) => b + (x || 0), 0), 0);
    for (const s of trade) {
      const lt = (ps, team) => ps.reduce((a, p) => a + longTerm(p, team).total, 0);
      const before = books(s.abbr, { scen }), after = books(s.abbr, { scen, trade });
      const inc = s.incoming || [], og = s.outgoing || [];
      out[s.abbr] = { before, after,
        dRest: inc.reduce((a, p) => a + E.valOf(p), 0) - og.reduce((a, p) => a + E.valOf(p), 0),
        dLong: inc.reduce((a, p) => a + longTerm(p, p.team).total, 0) - lt(og, s.abbr),
        unrated: unrated(inc, s.abbr) + unrated(og, s.abbr),
        dOwed: later(inc) - later(og),
        dTax: after.reduce((a, b) => a + b.tax, 0) - before.reduce((a, b) => a + b.tax, 0) };
    }
    return out;
  }

  /* ---- shared HTML bits ---------------------------------------------------- */
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const M = (x) => (x < 0 ? "-" : "") + "$" + (Math.abs(x) / 1e6).toFixed(1) + "M";
  const dM = (x) => (Math.abs(x) < 5e4 ? "±$0.0M" : (x > 0 ? "+" : "-") + "$" + (Math.abs(x) / 1e6).toFixed(1) + "M");
  const fW = (x) => (x > 0.05 ? "+" : x < -0.05 ? "-" : "±") + Math.abs(x).toFixed(1) + "W";
  const dWspan = (x, cls = "vdw") => `<span class="${cls} ${x > 0.05 ? "up" : x < -0.05 ? "down" : ""}">${fW(x)}</span>`;
  const roomTxt = (x) => (x > 0 ? M(x) : "--");          // cap room, "--" when over the cap
  const tierTag = (t) => `<span class="vtier t-${t}">${E.TIER_LABEL[t]}</span>`;
  const getScen = () => { try { return localStorage.getItem("my-growth") === "max" ? "max" : "expected"; } catch (e) { return "expected"; } };
  const setScen = (s) => { try { localStorage.setItem("my-growth", s); } catch (e) {} };
  // small "long-term" label shown next to a rest-of-season win change
  const ltTag = (x, unk = 0) => unk
    ? `<span class="my-lt" title="${unk} player${unk > 1 ? "s" : ""} in this deal ha${unk > 1 ? "ve" : "s"} no minutes this season, so later years can't be rated">-- contract</span>`
    : `<span class="my-lt" title="Wins over the rest of each player's contract, with an aging curve">${fW(x)} contract</span>`;
  /* long-term win change per team for a solver result: who gets and sends what. unrated[team]
     counts players in that team's side of the deal whose contract wins are unknown. */
  function ltDeltas(moves) {
    const d = {}, unk = {};
    for (const { team, gets, sends, from } of moves) {     // from: the sender of `gets` when players don't carry .team
      d[team] = gets.reduce((a, p) => a + longTerm(p, p.team || from).total, 0) - sends.reduce((a, p) => a + longTerm(p, team).total, 0);
      unk[team] = unrated(gets, from) + unrated(sends, team);
    }
    Object.defineProperty(d, "unrated", { value: unk });   // not enumerable: d stays a team -> wins map
    return d;
  }
  function scenPicker(scen) {
    return `<span class="my-scen">${Object.entries(SCEN).map(([k, l]) => `<button data-scen="${k}" class="${k === scen ? "on" : ""}">${l}</button>`).join("")}</span>`;
  }
  /* Trade panel: every team in the trade, each season, before and after. */
  function tradeHTML(trade, scen = getScen()) {
    const active = trade.filter((s) => (s.outgoing || []).length || (s.incoming || []).length);
    if (!active.length) return "";
    const imp = tradeImpact(active, scen);
    const cols = SEASONS.map((s, i) => `<th class="num">${s}${i ? "" : " <small>now</small>"}</th>`).join("");
    const teams = active.map((s) => {
      const x = imp[s.abbr];
      const row = (label, f) => `<tr><td>${label}</td>${SEASONS.map((_, i) => `<td class="num">${f(x.before[i], x.after[i])}</td>`).join("")}</tr>`;
      const ba = (a, b) => (Math.abs(a - b) < 5e4 ? M(b) : `${M(a)} → <b>${M(b)}</b>`);
      return `<div class="my-team"><div class="my-th"><b>${s.abbr}</b>
          <span class="my-k">This season ${dWspan(x.dRest)}</span><span class="my-k">Over the contracts ${x.unrated ? `<b title="${x.unrated} player${x.unrated > 1 ? "s" : ""} with no minutes this season">-- <small>${x.unrated} unrated</small></b>` : dWspan(x.dLong)}</span>
          <span class="my-k">Salary owed after 2026-27 <b>${dM(x.dOwed)}</b></span><span class="my-k">Projected tax to 2029-30 <b>${dM(x.dTax)}</b></span></div>
        <table class="my-t"><thead><tr><th></th>${cols}</tr></thead><tbody>
          ${row("Payroll", (a, b) => ba(a.committed, b.committed))}
          ${row("Cap room", (a, b) => (roomTxt(a.room) === roomTxt(b.room) ? roomTxt(b.room) : `${roomTxt(a.room)} → <b>${roomTxt(b.room)}</b>`))}
          ${row("Tax bill (est.)", (a, b) => ba(a.tax, b.tax))}
          ${row("Tier", (a, b) => a.tier === b.tier ? tierTag(b.tier) : `${tierTag(a.tier)} → ${tierTag(b.tier)}`)}
        </tbody></table></div>`;
    }).join("");
    return `<div class="my-panel"><div class="my-h"><h3>Future books</h3>${scenPicker(scen)}<a href="books.html#${active[0].abbr}">Full books</a></div>
      ${teams}<p class="note">${NOTE}</p></div>`;
  }
  const NOTE = `Future payroll is signed contracts with every option picked up, plus dead money, filled to 14 players at the minimum for tax and tier. ` +
    `2027-28 lines: $176M cap and $213M tax per the <a href="${SRC.url}" target="_blank" rel="noopener">NBA's projection</a>, aprons grown with the cap; after that +${(EXP_GROWTH * 100).toFixed(1)}% a year (or +10%, the CBA's yearly limit). ` +
    `Contract wins use this season's minutes and a simple aging curve ("--" when a player has none). Repeater status stays as today. Estimates, not the league's numbers.`;
  function wirePicker(root, onChange) {
    root.querySelectorAll("[data-scen]").forEach((b) => (b.onclick = () => { setScen(b.dataset.scen); onChange(); }));
  }
  function renderTrade(el, trade) {
    if (!el) return;
    el.innerHTML = tradeHTML(trade);
    wirePicker(el, () => renderTrade(el, trade));
  }

  window.MY = { SEASONS, SCEN, EXP_GROWTH, MAX_GROWTH, PROJ_2728, SRC, NOTE, lines, tierAt, taxAt, optKind, salAt, capHold, yosAt,
    rosterAfter, book, books, ageStep, longTerm, tradeImpact, ltDeltas, ltTag, tradeHTML, renderTrade, scenPicker, wirePicker,
    getScen, setScen, M, dM, roomTxt, fW, dWspan, tierTag, esc };
})();
