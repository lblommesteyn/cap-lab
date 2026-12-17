/* How it works: every number on this page is computed live from the engine and data. */
(function () {
  "use strict";
  const E = window.ENG, R = window.ROSTERS, S = E.S, TEAMS = Object.keys(R).sort();
  const $ = (s) => document.querySelector(s);
  const M = (x) => E.fmtM(x);
  const P = (t, n) => ({ team: t, ...R[t].find((p) => p.player === n) });
  const NS = "http://www.w3.org/2000/svg";
  const tip = $("#hTip");
  function showTip(evt, html) {
    tip.innerHTML = html; tip.style.display = "block";
    const x = Math.min(innerWidth - tip.offsetWidth - 8, evt.clientX + 14), y = evt.clientY - tip.offsetHeight - 12;
    tip.style.left = x + "px"; tip.style.top = (y < 8 ? evt.clientY + 18 : y) + "px";
  }
  const hideTip = () => (tip.style.display = "none");

  /* ---------- how the pieces fit: live contract count ---------- */
  { const n = TEAMS.reduce((s, t) => s + R[t].length, 0); const b = $("#sysN"); if (b) b.textContent = n + " contracts, 30 teams"; }

  /* ---------- what it answers (live examples) ---------- */
  const jj = P("ATL", "Jalen Johnson"), cj = P("ATL", "CJ McCollum");
  const cards = [
    ["get", "Get a player", "Which teams could legally trade for him, and how even is the best deal?", "index.html"],
    ["sell", "Sell a player", "What could a team get back, from every other team in the league?", "index.html#g=sell"],
    ["dump", "Dump salary", "Who could legally take a contract, and what would they send back?", "index.html#g=dump"],
    ["under", "Get under a line", "The cheapest way, in wins, to get below the tax or an apron.", "index.html#g=under"],
  ];
  $("#hAnswers").innerHTML = cards.map(([k, t, d, href]) => `<a class="h-card" href="${href}"><b>${t}</b><span>${d}</span><em id="ex-${k}">working it out…</em></a>`).join("");
  setTimeout(() => {
    let can = 0, even = 0;
    for (const t of TEAMS) if (t !== "ATL") { const r = E.enumerateAcquire(t, [jj], { maxOut: 3 }); if (r.trades.length) can++; if (r.trades[0] && r.trades[0].fairness <= 0.5) even++; }
    $("#ex-get").textContent = `Jalen Johnson: ${can} of 29 teams have a legal deal with up to 3 players, ${even} of them even.`;
    const s = E.enumerateSell("ATL", [jj], { maxIn: 2 });
    $("#ex-sell").textContent = `${new Set(s.trades.map((t) => t.partner)).size} teams could send back a legal, even package for Jalen Johnson.`;
    const d = E.enumerateSell("ATL", [cj], { maxIn: 1, allowEmpty: true, sort: "saved" });
    $("#ex-dump").textContent = `${new Set(d.trades.map((t) => t.partner)).size} teams could legally take CJ McCollum's ${M(cj.salary)}.`;
    const u = E.enumerateUnder("PHX", "tax", {}), b = u.trades[0];
    $("#ex-under").textContent = b ? `Phoenix is ${M(u.need)} over the tax. Cheapest way under: a ${b.legs.length > 1 ? "three" : "two"}-team deal saving about ${M(b.taxSaved)} in tax.` : `Phoenix is ${M(u.need)} over the tax.`;
  }, 60);

  /* ---------- salary matching chart ---------- */
  const narrow = $("#hMatch").clientWidth < 520;
  const W = Math.round(Math.min(640, Math.max(300, $("#hMatch").clientWidth || 640))), H = narrow ? 240 : 300, L = 48, Rm = narrow ? 84 : 120, T = 18, B = 40, X1 = 60e6, Y1 = 80e6;
  const sx = (v) => L + (v / X1) * (W - L - Rm), sy = (v) => H - B - (v / Y1) * (H - T - B);
  const under = (o) => E.matchingCap(o), over = (o) => o;
  function el(name, attrs, parent) { const n = document.createElementNS(NS, name); for (const k in attrs) n.setAttribute(k, attrs[k]); parent && parent.appendChild(n); return n; }
  const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, class: "h-svg", role: "img", "aria-label": "Most salary a team can take back for each amount it sends" });
  $("#hMatch").appendChild(svg);
  for (let v = 0; v <= Y1; v += 20e6) { el("line", { x1: L, x2: W - Rm, y1: sy(v), y2: sy(v), class: "g" }, svg); el("text", { x: L - 8, y: sy(v) + 4, class: "ax", "text-anchor": "end" }, svg).textContent = "$" + v / 1e6 + "M"; }
  for (let v = 0; v <= X1; v += narrow ? 20e6 : 10e6) el("text", { x: sx(v), y: H - B + 18, class: "ax", "text-anchor": "middle" }, svg).textContent = "$" + v / 1e6 + "M";
  el("text", { x: (L + W - Rm) / 2, y: H - 4, class: "ax t", "text-anchor": "middle" }, svg).textContent = "salary sent";
  const path = (f) => { let d = ""; for (let o = 0; o <= X1; o += 0.25e6) d += (d ? "L" : "M") + sx(o).toFixed(1) + "," + sy(Math.min(f(o), Y1)).toFixed(1); return d; };
  el("path", { d: path(under), class: "ln", stroke: "#4c74f0" }, svg);
  el("path", { d: path(over), class: "ln", stroke: "#f06a2b" }, svg);
  el("text", { x: W - Rm + 8, y: sy(under(X1)) + 4, class: "dl" }, svg).textContent = "under apron";
  el("text", { x: W - Rm + 8, y: sy(over(X1)) + 4, class: "dl" }, svg).textContent = "over apron";
  const cross = el("line", { y1: T, y2: H - B, class: "cross" }, svg);
  const d1 = el("circle", { r: 5, fill: "#4c74f0", class: "dot" }, svg), d2 = el("circle", { r: 5, fill: "#f06a2b", class: "dot" }, svg);
  const hit = el("rect", { x: L, y: T, width: W - L - Rm, height: H - T - B, fill: "transparent" }, svg);
  const slider = $("#hOut");
  function setOut(o) {
    const u = under(o), v = over(o);
    cross.setAttribute("x1", sx(o)); cross.setAttribute("x2", sx(o));
    d1.setAttribute("cx", sx(o)); d1.setAttribute("cy", sy(u)); d2.setAttribute("cx", sx(o)); d2.setAttribute("cy", sy(v));
    $("#hOutV").textContent = M(o);
    const a2 = 2 * o + 250000, ab = o + E.TPE_BUFFER, a125 = Math.floor(o * 5 / 4) + 250000;
    const tier = a125 >= Math.min(a2, ab) ? "125% of it plus $250K" : a2 <= ab ? "200% of it plus $250K" : "what it sends plus $9.1M";
    $("#hRead").innerHTML = `Send <b>${M(o)}</b> and a team under the apron can take back up to <b class="c1">${M(u)}</b> (${tier}). At or over the apron, only <b class="c2">${M(v)}</b>.`;
  }
  slider.oninput = () => setOut(+slider.value * 1e6);
  hit.addEventListener("pointermove", (e) => {
    const r = svg.getBoundingClientRect(), x = ((e.clientX - r.left) / r.width) * W;
    const o = Math.max(0, Math.min(X1, ((x - L) / (W - L - Rm)) * X1));
    const snapped = Math.round(o / 0.5e6) * 0.5e6; slider.value = snapped / 1e6; setOut(snapped);
    showTip(e, `<b>${M(snapped)}</b> sent<br><i style="background:#4c74f0"></i>${M(under(snapped))} under the apron<br><i style="background:#f06a2b"></i>${M(over(snapped))} over it`);
  });
  hit.addEventListener("pointerleave", hideTip);
  setOut(20e6);
  const nRestrict = Object.keys((window.RULES || {}).restrict || {}).length, nHard = Object.keys((window.RULES || {}).hardCaps || {}).length;
  const RU = window.RULES, tpeN = RU.tpe ? Object.values(RU.tpe).reduce((a, x) => a + x.length, 0) : null;
  $("#hRules").innerHTML = [
    `<b>Cap room.</b> A team that ends the trade under the cap (${M(S.cap)}) can absorb salary without matching. Almost nobody has room in December, which is why salary dumps are hard.`,
    `<b>Second apron.</b> A team that would end a trade above ${M(S.apron2)} can't combine two or more salaries in it. What counts is salary after the trade, so a team just over the line can still combine salaries in a deal that takes it under (it's then hard-capped there).`,
    `<b>Recently traded players.</b> For two months after a trade, a player's salary can't be combined with others. His new team can still combine its other players.`,
    `<b>Minimum contracts.</b> Until Dec 15 (and again after the deadline), a team combining three or more salaries for fewer players can include only one minimum contract among them.`,
    `<b>Trade dates.</b> ${nRestrict} players can't be traded yet, mostly free agents signed this summer (eligible Dec 15) and re-signings with a big raise (Jan 15). After the Feb 11 deadline, a team can trade again once its season ends, but not players in the last year of their contract.`,
    `<b>Hard caps.</b> ${nHard} teams may not go over an apron at all this season. Trades almost never break this, because crossing the 1st apron already triggers the stricter matching rule.`,
    `<b>Trades that set a hard cap.</b> Taking back more than 100% + $250K of the salary sent (the expanded exception), or using a traded player exception from last season, hard-caps a team at the 1st apron. Combining salaries or sending cash hard-caps it at the 2nd. The trade is still legal; Cap Lab shows it as a warning.`,
    `<b>Traded player exceptions.</b> ${tpeN == null ? "Exception data is unavailable." : `${tpeN} existing exceptions (as of ${E.niceDate(RU.tpeMeta.asOf)}).`} A team can absorb a player into one if his salary fits (plus $250K below the 1st apron). Two exceptions can't be combined.`,
    `<b>Cash.</b> A team can send up to ${M(S.cashLimit)} in trades this season and receive up to ${M(S.cashLimit)}, counted separately. A team above the 2nd apron after the trade can't send any.`,
    `<b>Roster size.</b> 15 standard contracts at most (21 players before opening night). A trade that goes over needs a waiver; one that drops a team below 14 gives it two weeks to sign players. Both are warnings.`,
  ].map((x) => `<li>${x}</li>`).join("");

  /* ---------- the lines: every team's payroll ---------- */
  const W2 = Math.round(Math.min(640, Math.max(300, $("#hLines").clientWidth || 640))), H2 = W2 < 520 ? 200 : 170, L2 = 16, R2 = 16, X0 = 140e6, XM = 235e6;
  const px = (v) => L2 + ((v - X0) / (XM - X0)) * (W2 - L2 - R2);
  const svg2 = el("svg", { viewBox: `0 0 ${W2} ${H2}`, class: "h-svg", role: "img", "aria-label": "Each team's payroll against the cap, tax and aprons" });
  $("#hLines").appendChild(svg2);
  const lines = [["cap", S.cap], ["tax", S.tax], ["1st apron", S.apron1], ["2nd apron", S.apron2]];
  for (const [n, v] of lines) {
    el("line", { x1: px(v), x2: px(v), y1: 36, y2: H2 - 34, class: "ref" }, svg2);
    const sm = W2 < 520, i = lines.findIndex((l) => l[0] === n);
    el("text", { x: px(v), y: sm && i % 2 ? 30 : 16, class: "ax t", "text-anchor": "middle" }, svg2).textContent = sm ? { "1st apron": "1st apron", "2nd apron": "2nd" }[n] || n : n;
    el("text", { x: px(v), y: H2 - (sm && i % 2 ? 22 : 8), class: "ax", "text-anchor": "middle" }, svg2).textContent = M(v);
  }
  const teams = TEAMS.map((t) => ({ t, s: E.teamSalary(t) })).sort((a, b) => a.s - b.s);
  const placed = [];
  for (const tm of teams) {                       // simple beeswarm: stack dots that would overlap
    const x = px(tm.s); let lvl = 0;
    while (placed.some((p) => p.lvl === lvl && Math.abs(p.x - x) < 12.5)) lvl++;
    placed.push({ x, lvl, tm });
  }
  const mid = H2 / 2;
  for (const p of placed) {
    const y = mid + (p.lvl % 2 ? 1 : -1) * Math.ceil(p.lvl / 2) * 13;
    const g = el("g", { class: "tdot", tabindex: 0 }, svg2);
    el("circle", { cx: p.x, cy: y, r: 12, fill: "transparent" }, g);
    el("circle", { cx: p.x, cy: y, r: 5.5, class: "td" }, g);
    const html = `<b>${p.tm.t}</b> ${M(p.tm.s)}<br>${E.TIER_LABEL[E.tierOf(p.tm.s)]}`;
    g.addEventListener("pointermove", (e) => showTip(e, html));
    g.addEventListener("focus", () => { const r = g.getBoundingClientRect(); showTip({ clientX: r.left, clientY: r.top }, html); });
    g.addEventListener("pointerleave", hideTip); g.addEventListener("blur", hideTip);
  }
  const zone = (lo, hi) => teams.filter((t) => t.s > lo && t.s <= hi).length;
  $("#hZones").innerHTML = [
    [zone(0, S.cap), "under the cap", "can absorb salary"],
    [zone(S.cap, S.tax), "over the cap", "must match salaries"],
    [zone(S.tax, S.apron1), "taxpayers", "pay the luxury tax"],
    [zone(S.apron1, S.apron2), "over the 1st apron", "100% matching only"],
    [zone(S.apron2, 1e12), "over the 2nd apron", "can only combine salaries to get under"],
  ].map(([n, a, b]) => `<div><b>${n}</b><span>${a}</span><small>${b}</small></div>`).join("");

  /* ---------- funnel ---------- */
  setTimeout(() => {
    const n = R.BKN.length; let all = 0;
    for (let k = 1; k <= 4; k++) { let c = 1; for (let i = 0; i < k; i++) c = (c * (n - i)) / (i + 1); all += c; }
    const r = E.enumerateAcquire("BKN", [jj], { maxOut: 4 });
    const ev = r.trades.filter((t) => t.fairness <= 0.5).length;
    $("#hFunnel").innerHTML = `<div><b>${Math.round(all).toLocaleString()}</b><span>ways Brooklyn could package up to 4 of its ${n} players for Jalen Johnson</span></div>
      <i>→</i><div><b>${r.trades.length}</b><span>are legal for both teams today (${r.excluded} Nets can't be traded until Dec 15)</span></div>
      <i>→</i><div><b>${ev}</b><span>are even: neither team gives up more than half a win this season</span></div>`;
  }, 120);

  /* ---------- value ---------- */
  const meta = window.DATA_META && window.DATA_META.value;
  const am = meta && meta.apm, pr = meta && meta.prior, inj = meta && meta.injuries;
  $("#hValue").innerHTML = `<p>Each player's value is <b>projected wins above a replacement-level player for the rest of this season</b>. It averages two ratings, both in points per 100 possessions:</p>
    <ul class="h-rules"><li><b>Cap Lab APM</b> (adjusted plus-minus), built in-house from every possession this season${am ? `: ${am.games} games, ${am.stints.toLocaleString()} stretches with the same ten players on the floor` : ""}. It credits each player with how his team scored and allowed while he played, adjusting for teammates and opponents. Twenty games is a small sample, so ratings are pulled toward average (a ridge penalty chosen by testing on held-out games); it sharpens as the season goes on.</li>
    <li><b>Box Plus/Minus</b> from <a href="https://www.basketball-reference.com/leagues/NBA_2027_advanced.html">Basketball-Reference</a>, which estimates the same thing from the box score. Players with few minutes are pulled toward <b>replacement level</b> (−2), not average: ${pr ? pr.impact_k_min : 120} minutes of prior, the weight the spread of this season's BPM by minutes implies. Players who barely play tend to be fringe players.</li></ul>
    <p>The average becomes wins with Basketball-Reference's own conversion, (rating + 2) × minutes per game / 48 × 2.7 / 82 per game played, times the <b>games he is expected to play</b>:</p>
    <ul class="h-rules"><li><b>Availability.</b> His share of his team's games so far, smoothed toward 85% with ${pr ? pr.avail_k_games : 25} games of prior: (games played + ${pr ? pr.avail_p : 0.85} × ${pr ? pr.avail_k_games : 25}) / (team games + ${pr ? pr.avail_k_games : 25}), kept between ${pr ? Math.round(pr.avail_clamp[0] * 100) : 20}% and ${pr ? Math.round(pr.avail_clamp[1] * 100) : 97}%. A player who has played 12 of 24 games is projected for about 68% of the rest, not all of them. A player signed during the season counts only his team's games since he signed.</li>
    <li><b>Known long injuries.</b> A player listed out for at least two more weeks${inj && inj.as_of ? ` (CBS Sports injury report, ${E.niceDate(inj.as_of)})` : ""} only counts the games after his expected return, spread evenly over the calendar; out for the season counts zero. His games-played rate already includes this absence, so after his return he is counted at ${pr ? Math.round(pr.avail_p * 100) : 85}% (or his own rate, if higher), not penalized twice.</li></ul>
    <p>The wins shown are the expected value, which is what the searches and z3 balance. Under each team's change in the Trade Machine and the deal builder, a small range such as <i>injuries: +1.6 to +1.9W</i> is the middle 80% of 2,000 simulated seasons, each player's games drawn at his availability. It covers games missed only. It leaves out how well each player plays (the rating's own error is larger) and injuries that come in clusters, so the real uncertainty is wider. Below-replacement players count as zero (shown as 0.0W), since a team can always play someone off the bench instead. A player with no minutes this season (injured or not yet debuted) has no value yet: he shows as -- and a deal that includes him says so, since his zero is unknown, not measured. Minutes per game are his minutes on his current team: a player traded into a deeper or thinner rotation would play more or less, and Cap Lab doesn't model that yet.</p>
    <div class="h-tags"><div><span class="real ok">even</span>no team gives up more than half a win</div><div><span class="real meh">tilted</span>one team gives up up to 1.5 wins</div><div><span class="real bad">one-sided</span>more than that</div></div>
    <p>Even only means even <i>this season</i>. It ignores age, contract length and draft picks, so a deal can be legal and even and still be one no team would make. Cap Lab flags the common reasons:</p>
    <ul class="h-rules"><li><b>Cornerstones stay put.</b> A top-10 pick from the last three drafts, or a team's best player, is never offered by another team unless you allow it.</li>
    <li><b>Young players need a fair return.</b> Giving up a young player on his rookie deal is flagged only when nothing comes back that is as valuable and close in age. Egor Dëmin for Jalen Johnson is fine; a rookie for a 32-year-old gets a flag.</li>
    <li><b>You decide the rest.</b> Tap any player in a result to keep him off the table and search again.</li></ul>`;

  /* ---------- tax table ---------- */
  const TX = (window.RULES && window.RULES.tax) || { bracket: 6064000, rates: [1, 1.25, 3.5, 4.75], repeater_rates: [3, 3.25, 5.5, 6.75], step: 0.5 };
  const rows = TX.rates.map((r, i) => `<tr><td>${M(i * TX.bracket)} to ${M((i + 1) * TX.bracket)}</td><td>$${r.toFixed(2)}</td><td>$${TX.repeater_rates[i].toFixed(2)}</td></tr>`).join("");
  $("#hTax").innerHTML = `<thead><tr><th>Over the tax by</th><th>Rate per $1</th><th>Repeater</th></tr></thead><tbody>${rows}
    <tr><td>each further ${M(TX.bracket)}</td><td>+$${TX.step.toFixed(2)}</td><td>+$${TX.step.toFixed(2)}</td></tr></tbody>`;
  const ex = 10e6;
  $("#hRep").innerHTML = `Example: ${M(ex)} over the tax costs <b>${M(E.taxBill(S.tax + ex, false))}</b>, or <b>${M(E.taxBill(S.tax + ex, true))}</b> for a repeater. Teams paying repeater rates if they're taxpayers this season: ${((window.RULES || {}).repeaters || []).join(", ")}. The real bill uses end-of-season payroll; Cap Lab's figure is an estimate on today's.`;

  /* ---------- limits + data ---------- */
  $("#hLimits").innerHTML = [
    `<b>Draft picks: Trade Machine only.</b> You can add picks there, checked against ownership, the seven-year rule, frozen firsts (a team that finished a season above the 2nd apron can't trade its first-round pick seven drafts out) and the Stepien rule (checked for every way a team's protected firsts could convey; a conditional first, or a protected one it holds, counts as possibly gone). The 2027 draft date isn't set yet, so 2027 picks stop being tradable on an estimated June 24, 2027. Swaps and "more or less favorable of" picks are shown as published text and can't be traded. The searches and the deal builder move players only, so dumps show who <i>could</i> take a contract, not who would. Cash can be added in the Trade Machine.`,
    `<b>Pick value is a rough scale.</b> Expected wins above replacement over a rookie deal, from a simple standings projection (roster value, pulled toward average for later drafts) and the lottery odds. It ignores the standings so far, trades, injuries and draft class strength.`,
    `<b>Rankings use this season only.</b> No premium for youth, contract value or playoff impact beyond the flags above. The grey <i>contract</i> wins in search results are a separate long-term view.`,
    `<b>Future books and contract wins are estimates.</b> The <a href="books.html">Future books</a> page assumes every option is picked up, Bird cap holds for every free agent, the cap growing ${window.MY ? (window.MY.EXP_GROWTH * 100).toFixed(1) : "6.7"}% a year after 2027-28, and a Cap Lab aging curve for contract wins.`,
    `<b>Roster limits are warnings.</b> A search can leave a team above 15 players; the deal then needs a waiver. Two-way contracts aren't counted.`,
    `<b>Not modeled:</b> sign-and-trades, base-year compensation, and new exceptions a trade creates. The poison pill on rookie scale extensions is flagged, not enforced.`,
    `<b>No-trade clauses and player consent</b> aren't modeled.`,
    `<b>The multi-team solver can't run inside some in-app browsers</b> (X, Instagram). Open the page in Safari or Chrome; everything else works anywhere.`,
    `<b>Payroll is added up, not copied.</b> Each team's cap salary is the sum of its contracts this season plus dead money (waived and stretched players), two-way deals left out. It doesn't apply set-off when a waived player signs elsewhere, cap holds or incentive bonuses, so a team can be off by a few million.`,
    `<b>Uncertain numbers are shown as ranges.</b> A team's payroll is a range when sources disagree and we can't tell which is right (a ± after the number); where Basketball-Reference was wrong or behind, we correct it by hand, with a source for each fix. Aprons are tested on Apron Team Salary, which also counts unlikely incentives: we checked every team's contracts on Dec 9 and add each unlikely incentive with its source (28 players on 17 teams; for example Denver's Cameron Johnson and Aaron Gordon, which put Denver over the second apron). Every trade is checked at our numbers and at both ends of every range; if the answer changes, it shows as a <b>close call</b> instead of legal or not. A "?" on a tier means the range crosses a line.`,
    `<b>Season ends.</b> After the deadline a team can trade again once its season is over. Until the dates are known, Cap Lab assumes every team plays through the Finals.`,
    `<b>Snapshots.</b> Contracts, restrictions and hard caps are as of the dates below and can drift as teams make moves.`,
  ].map((x) => `<li>${x}</li>`).join("");
  $("#hData").innerHTML = [
    `Rosters, contracts, ages and draft slots: <a href="https://www.basketball-reference.com/contracts/">Basketball-Reference</a>`,
    `Cap salary: added up from those contracts${((window.DATA_META || {}).payroll || {}).contracts ? ` (${E.niceDate(window.DATA_META.payroll.contracts)})` : ""}, plus dead money. A Spotrac snapshot is kept only as a fallback and a cross-check`,
    `Trade restrictions and repeat taxpayers: <a href="https://www.hoopsrumors.com/">Hoops Rumors</a>`,
    `Hard caps and taxpayer MLE: <a href="https://www.hoopsrumors.com/2026/07/nba-teams-with-hard-caps-for-2026-27.html">Hoops Rumors hard-cap tracker</a> (checked Dec 9, 2026), with each team's trigger`,
    `Long injuries: ${inj && inj.as_of ? `<a href="https://www.cbssports.com/nba/injuries/">CBS Sports injury report</a> (${E.niceDate(inj.as_of)})` : "not available"}`,
    `Traded player exceptions and cash sent or received: <a href="https://hoopsrumors.com/2012/02/outstanding-trade-exceptions.html">Hoops Rumors trackers</a>`,
    window.PICKS ? `Future draft picks, 2027 to 2033: <a href="https://www.salaryswish.com/draft/2027">SalarySwish</a> (${E.niceDate(window.PICKS.fetched)}, ${window.PICKS.fetched.slice(0, 4)})${window.PICKS.frozen ? `; frozen firsts: <a href="https://www.hoopsrumors.com/2026/09/nba-frozen-draft-pick-tracker.html">Hoops Rumors tracker</a> (${E.niceDate(window.PICKS.frozen.as_of)})` : ""}` : "",
    `Player value: Cap Lab APM from this season's play-by-play, plus <a href="https://www.basketball-reference.com/leagues/NBA_2027_advanced.html">Basketball-Reference BPM</a>${meta ? ` (built ${E.niceDate(meta.through)})` : ""}`,
    `Solver: <a href="https://github.com/Z3Prover/z3">z3</a> compiled to WebAssembly. Headshots: NBA.`,
    `Salary matching and the trade rules it depends on are formalised in Lean 4, with machine-checked proofs; exceptions, cash, picks and roster limits are checked by the site only: <a href="lean.html?ref=how">github.com/lblommesteyn/cap-lab-lean</a>`,
  ].filter(Boolean).map((x) => `<li>${x}</li>`).join("");
})();
