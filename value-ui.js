/* Team value page (value.html): the UI for teamvalue.js. Prototype. */
(function () {
  "use strict";
  const TV = window.TV, E = window.ENG, PE = window.PICKS_ENG;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const NAMES = { ATL: "Hawks", BOS: "Celtics", BKN: "Nets", CHA: "Hornets", CHI: "Bulls", CLE: "Cavaliers", DAL: "Mavericks", DEN: "Nuggets",
    DET: "Pistons", GSW: "Warriors", HOU: "Rockets", IND: "Pacers", LAC: "Clippers", LAL: "Lakers", MEM: "Grizzlies", MIA: "Heat", MIL: "Bucks",
    MIN: "Timberwolves", NOP: "Pelicans", NYK: "Knicks", OKC: "Thunder", ORL: "Magic", PHI: "76ers", PHX: "Suns", POR: "Trail Blazers",
    SAC: "Kings", SAS: "Spurs", TOR: "Raptors", UTA: "Jazz", WAS: "Wizards" };
  const mv = (player, from, to) => ({ player, from, to });

  /* The two real trades. Today's rosters are after them, so they are scored by rewinding to the
     day before (teamvalue.js rewind). Sources: sources/salary_corrections_2026-27.json, picks.json. */
  const EXAMPLES = {
    den: { note: "Scored as of Dec 15, the day before the trade: players and picks are moved back first. Denver got under the 2nd apron; the Clippers took Gordon's contract and two picks, and are reported to be planning to flip him.",
      trade: { date: "2026-12-16", moves: [mv("Aaron Gordon", "DEN", "LAC"), mv("Zeke Nnaji", "DEN", "LAC"), mv("Rui Hachimura", "LAC", "DEN"), mv("Derrick Jones Jr.", "LAC", "DEN"), mv("Kris Dunn", "LAC", "DEN")],
        picks: [{ y: 2031, r: 1, orig: "CLE", from: "DEN", to: "LAC", label: "2031 CLE 1st" }, { y: 2032, r: 2, orig: "SAC", from: "DEN", to: "LAC", label: "2032 SAC 2nd" }] } },
    bkn: { note: "Scored as of Dec 10, the day before the trade. Brooklyn took Murphy's three years and Poole's money; New Orleans got Porter's expiring deal, Mann and four picks.",
      trade: { date: "2026-12-11", moves: [mv("Trey Murphy III", "NOP", "BKN"), mv("Jordan Poole", "NOP", "BKN"), mv("Michael Porter Jr.", "BKN", "NOP"), mv("Terance Mann", "BKN", "NOP")],
        picks: [{ y: 2027, r: 1, orig: "NYK", from: "BKN", to: "NOP", label: "2027 NYK 1st (top-16 prot.)", prot: { lo: 1, hi: 16, roll: [], conv: "none" } },
          { y: 2027, r: 2, orig: "LAL", from: "BKN", to: "NOP", label: "2027 LAL 2nd (conditional)" },
          { y: 2028, r: 2, orig: "BKN", from: "BKN", to: "NOP", label: "2028 BKN 2nd" },
          { y: 2029, r: 1, orig: "PHX", anyOf: ["HOU", "PHX", "DAL"], from: "BKN", to: "NOP", label: "2029 1st, worst of HOU/PHX/DAL" }] } },
  };

  const state = { ex: "den", modes: {}, w: {}, plans: {}, custom: { a: "LAL", b: "UTA", out: { a: new Set(), b: new Set() }, picks: { a: new Set(), b: new Set() } } };

  /* ---- formatting ---- */
  const sgn = (x, d = 1) => (x > 0.005 ? "+" : x < -0.005 ? "−" : "±") + Math.abs(x).toFixed(d);
  const pct = (x) => (x < 0.005 ? "<1%" : x > 0.995 ? ">99%" : Math.round(x * 100) + "%");
  const M = (x) => "$" + (x / 1e6).toFixed(1) + "M";

  /* ---- custom builder ---- */
  function heldPicks(t) {
    return (window.PICKS ? window.PICKS.picks : []).filter((s) => s.holder === t && (s.kind === "own" || s.kind === "owned" || s.kind === "prot"))
      .map((s) => ({ y: s.y, r: s.r, orig: s.orig, prot: s.kind === "prot" ? s.prot : null, key: `${s.y}-${s.r}-${s.orig}`,
        label: `${s.y} ${s.orig} ${s.r === 1 ? "1st" : "2nd"}${s.kind === "prot" ? ` (top-${s.prot.hi} prot.)` : ""}` }));
  }
  function builder() {
    const C = state.custom, T = Object.keys(window.ROSTERS).sort();
    const opt = (sel) => T.map((t) => `<option value="${t}"${t === sel ? " selected" : ""}>${t} ${NAMES[t]}</option>`).join("");
    const side = (k) => {
      const t = C[k], ps = window.ROSTERS[t].slice().sort((a, b) => b.salary - a.salary);
      return `<div class="tv-side"><select data-side="${k}">${opt(t)}</select><p class="tv-sub">sends</p><ul>` +
        ps.map((p) => `<li><label><input type="checkbox" data-k="${k}" data-p="${esc(p.player)}"${C.out[k].has(p.player) ? " checked" : ""}>
          <span>${esc(p.player)}</span><em>${M(p.salary)}${p.yrs && p.yrs.length > 1 ? ` · ${p.yrs.length} yrs` : ""}</em><b>${E.valOf(p).toFixed(1)}W</b></label></li>`).join("") +
        `</ul><p class="tv-sub">picks</p><ul class="tv-picks">` +
        heldPicks(t).map((r) => `<li><label><input type="checkbox" data-pk="${k}" data-key="${r.key}"${C.picks[k].has(r.key) ? " checked" : ""}><span>${esc(r.label)}</span></label></li>`).join("") + `</ul></div>`;
    };
    $("tvBuilder").innerHTML = side("a") + side("b");
  }
  function customSides() {
    const C = state.custom;
    const pl = (k) => window.ROSTERS[C[k]].filter((p) => C.out[k].has(p.player));
    const pk = (k) => heldPicks(C[k]).filter((r) => C.picks[k].has(r.key));
    const a = pl("a"), b = pl("b"), pa = pk("a"), pb = pk("b");
    return [{ abbr: C.a, outgoing: a, incoming: b, picksOut: pa, picksIn: pb }, { abbr: C.b, outgoing: b, incoming: a, picksOut: pb, picksIn: pa }];
  }

  /* ---- results ---- */
  function weightsFor() {
    const m = { ...state.modes };
    for (const [t, w] of Object.entries(state.w)) m["w:" + t] = w;
    return m;
  }
  let timer = null;
  function run() {
    $("tvStatus").textContent = "simulating…";
    clearTimeout(timer);
    timer = setTimeout(() => {
      const t0 = performance.now();
      let res, legal = null;
      if (state.ex === "custom") {
        const sides = customSides();
        if (!sides[0].outgoing.length && !sides[1].outgoing.length && !sides[0].picksOut.length && !sides[1].picksOut.length) {
          $("tvCards").innerHTML = `<p class="tv-empty">Pick players or picks on either side.</p>`; $("tvSummary").innerHTML = ""; $("tvStatus").textContent = ""; return;
        }
        res = TV.evaluate(sides, weightsFor(), state.plans);
        try { legal = E.validateTrade(sides.map((s) => ({ abbr: s.abbr, outgoing: s.outgoing, incoming: s.incoming }))); } catch (e) { legal = null; }
      } else res = TV.evaluateHistoric(EXAMPLES[state.ex].trade, weightsFor(), state.plans);
      render(res, legal);
      $("tvStatus").textContent = `${TV.A.nsim.toLocaleString()} seasons simulated · ${Math.round(performance.now() - t0)} ms`;
    }, 30);
  }

  function render(res, legal) {
    const teams = Object.keys(res);
    const maxAbs = Math.max(2, ...teams.flatMap((t) => res[t].S.rows.map((r) => Math.abs(r.val))));
    const worst = teams.reduce((a, t) => (res[t].S.total < res[a].S.total ? t : a), teams[0]);
    const allYes = teams.every((t) => res[t].S.yes);
    // a trade that really happened: every team said yes, so a "no" here is the model missing a reason
    // team nicknames are plural ("the Clippers come"), so no singular verbs
    const real = state.ex !== "custom", noes = teams.filter((t) => !res[t].S.yes).map((t) => "the " + NAMES[t]).join(" and ");
    const cap = (x) => x.charAt(0).toUpperCase() + x.slice(1);
    const head = allYes ? "Every team comes out ahead" : real ? `${cap(noes)} come out behind on these weights` : `${cap(noes)} would say no`;
    const why = !allYes && real ? `<span class="tv-real">This trade happened, so ${noes} had a reason the model doesn't capture. Try changing their mode, their plan for incoming players, or the weights.</span>` : "";
    $("tvSummary").innerHTML = `<div class="tv-verdict ${allYes ? "yes" : "no"}"><b>${head}</b>${why}
      <span>Worst-off team: the ${NAMES[worst]} at ${sgn(res[worst].S.total)}. Old Cap Lab view: ${teams.map((t) => `${t} ${sgn(res[t].D.old)} wins`).join(", ")}.</span>
      ${legal ? `<span class="tv-legal ${legal.legal ? "ok" : "bad"}">${legal.legal ? "Legal under the CBA" : "Not legal: " + esc((legal.findings.find((f) => f.sev === "error") || {}).msg || "see the Trade Machine")}</span>` : ""}</div>`;
    $("tvCards").innerHTML = teams.map((t) => card(t, res[t], maxAbs)).join("");
  }

  function card(t, x, maxAbs) {
    const P = x.P, S = x.S, inferred = P.inferred;
    const modeSel = `<select data-mode="${t}">` + Object.entries(TV.MODES).map(([k, m]) =>
      `<option value="${k}"${k === P.mode ? " selected" : ""}>${m.label}${k === inferred ? " (inferred)" : ""}</option>`).join("") + `</select>`;
    const rows = TV.DIMS.map((d) => {
      const r = S.rows.find((y) => y.k === d.k);
      if (!r) return `<div class="tv-dim off"><div class="tv-dn"><b>${d.name}</b><span>not modelled yet</span></div><div></div><div></div><div></div></div>`;
      const w = (Math.abs(r.val) / maxAbs) * 50, pos = r.val >= 0;
      const sink = S.sinks === d.k;
      return `<div class="tv-dim${sink ? " sink" : ""}" title="${esc(r.detail)}">
        <div class="tv-dn"><b>${d.name}</b><span>${esc(r.detail)}</span></div>
        <label class="tv-w"><input type="range" min="0" max="2" step="0.05" value="${r.w}" data-t="${t}" data-k="${d.k}" aria-label="${d.name} weight for ${t}"><output>×${r.w.toFixed(2)}</output></label>
        <div class="tv-bar"><i class="${pos ? "p" : "n"}" style="${pos ? "left:50%" : `left:${50 - w}%`};width:${w}%"></i><s></s></div>
        <div class="tv-v ${pos ? "p" : "n"}">${sgn(r.val)}</div></div>`;
    }).join("");
    const flip = S.flip ? (S.flip.at >= 0
      ? `Says yes if <b>${TV.DIMS.find((d) => d.k === S.flip.k).name}</b> weighs ×${S.flip.at.toFixed(2)} or less (now ×${S.flip.w.toFixed(2)}).`
      : `No weight on <b>${TV.DIMS.find((d) => d.k === S.flip.k).name}</b> alone turns this into a yes.`) : "";
    return `<article class="tv-card">
      <header><div><h3>${NAMES[t]}</h3><span class="tv-rec">${P.rec.w}-${P.rec.l} · ${E.TIER_LABEL[P.tier]}</span></div>${modeSel}</header>
      <p class="tv-blurb">${esc(P.blurb)}</p>
      <ul class="tv-why">${P.why.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>
      <div class="tv-total ${S.yes ? "yes" : "no"}"><b>${sgn(S.total)}</b><span>${S.yes ? "comes out ahead" : "comes out behind"}</span></div>
      <div class="tv-dims">${rows}</div>
      ${flip ? `<p class="tv-flip">${flip}</p>` : ""}
      ${planBox(t, x)}
      ${histBox(P.hist)}
      <p class="tv-old">Window: later seasons count ×${P.disc} per year.${Object.hasOwn(state.w, t) ? ` <button data-reset="${t}">Reset weights</button>` : ""}</p>
    </article>`;
  }

  /* ---- plan for incoming players, and this season's trades ---- */
  function planBox(t, x) {
    const pl = x.D.plan, v = state.plans[t] || "auto";
    const auto = pl.plan === "auto" ? (pl.fl.length ? `flips ${pl.fl.map((p) => p.player).join(", ")}` : "keeps everyone") : "";
    return `<div class="tv-plan"><label>Incoming players <select data-plan="${t}">
      <option value="auto"${v === "auto" ? " selected" : ""}>Auto${auto ? `: ${esc(auto)}` : ""}</option>
      <option value="keep"${v === "keep" ? " selected" : ""}>Keep them (endpoint trade)</option>
      <option value="flip"${v === "flip" ? " selected" : ""}>Flip them at the deadline (a step)</option></select></label>
      <span>Auto flips players 27 and older when the team is retooling or rebuilding.</span></div>`;
  }
  function histBox(H) {
    if (!H) return "";
    const max = Math.max(1, ...H.events.map((e) => e.mag));
    const rows = H.events.slice().sort((a, b) => (a.date < b.date ? 1 : -1)).map((e) => {
      const big = e === H.big, dirTxt = Math.abs(e.dir) < 0.3 ? "neutral" : e.dir < 0 ? "win-now" : "building";
      return `<li class="${big ? "big" : ""}"><span class="tv-hbar"><i style="width:${Math.round((e.mag / max) * 100)}%;opacity:${(0.35 + 0.65 * e.w).toFixed(2)}"></i></span>
        <b>${e.date.slice(5)}</b> ${esc(H.say(e))}${e.kind === "trade" ? ` <em>with ${e.partners.join(", ")}</em>` : ""}
        <span class="tv-hdir d-${dirTxt}">${dirTxt}</span><em>size ${e.mag.toFixed(1)} · counts ×${e.w.toFixed(2)}</em>${big ? ` <span class="tv-hbig">biggest</span>` : ""}
        ${e.through && e.through.length ? ` <i>passed on ${esc(e.through.join(", "))}</i>` : ""}</li>`;
    }).join("");
    const lean = { buying: "buying", selling: "building", mixed: "mixed", quiet: "quiet" }[H.lean];
    return `<details class="tv-hist"><summary>Trades and signings this season <span class="tv-lean l-${H.lean}">${lean}</span> <em>${esc(H.summary)}</em></summary>
      ${rows ? `<ul>${rows}</ul>` : ""}
      <p>Size: wins moved plus pick value. Bar opacity and "counts" are recency (a move four months old counts about a third). Signings count half.</p>
      ${H.missing.length ? `<p>${H.missing.length} trade${H.missing.length > 1 ? "s" : ""} league-wide (${H.missing.join(", ")}) have no details in either source and aren't counted.</p>` : ""}</details>`;
  }

  /* ---- league table ---- */
  const fx = (x) => (Number.isInteger(x) ? String(x) : x.toFixed(1));
  function league() {
    $("tvModes").innerHTML = Object.entries(TV.MODES).map(([k, m]) => `<div><b>${m.label}</b><span>${esc(m.blurb)}</span></div>`).join("");
    const L = TV.league().sort((a, b) => b.sim.w - a.sim.w);
    const F1 = TV.firsts2027();
    const bar = (x) => `<span class="tv-pb"><i style="width:${Math.round(x * 100)}%"></i></span>${pct(x)}`;
    $("tvLeague").innerHTML = `<thead><tr><th>Team</th><th>Record</th><th>Proj. wins</th><th>Playoffs</th><th>Title</th><th>2027 1st</th><th>Firsts out / in</th><th>Pay on 29+</th><th>Core age</th><th>Payroll</th><th>Moves</th><th>Mode</th></tr></thead><tbody>` +
      L.map((p) => {
        const f = F1[p.team], own = !f || f.holder === p.team;
        return `<tr><td><b>${p.team}</b> ${NAMES[p.team]}</td><td>${p.rec.w}-${p.rec.l}</td><td>${p.sim.w.toFixed(1)}</td><td>${bar(p.sim.playoff)}</td><td>${pct(p.sim.title)}</td>
          <td>${own ? "own" : `${f.holder}${f.kind === "swap" ? " (swap)" : f.kind === "cond" ? " (cond.)" : f.kind === "prot" ? ` (top-${f.hi} prot.)` : ""}`}</td>
          <td>${fx(p.st.out)} / ${fx(p.st.inn)}${p.st.isAllIn ? ` <span class="tv-lean l-buying">all in</span>` : p.st.stash ? ` <span class="tv-lean l-selling">stash</span>` : ""}</td><td>${Math.round(p.st.vet * 100)}%</td><td>${p.age.toFixed(1)}</td><td>${E.TIER_LABEL[p.tier]}</td><td><span class="tv-lean l-${p.hist.lean}" title="${esc(p.hist.bigText)}">${{ buying: "buying", selling: "building", mixed: "mixed", quiet: "quiet" }[p.hist.lean]}</span></td><td><span class="tv-mode m-${p.mode}">${p.label}</span></td></tr>`;
      }).join("") + "</tbody>";
  }

  /* ---- how + assumptions ---- */
  function how() {
    const A = TV.A;
    $("tvHow").innerHTML = `<p>For team <i>t</i> and trade <i>x</i>: <code>U<sub>t</sub>(x) = Σ<sub>k</sub> w<sub>t,k</sub> · Δ<sub>k</sub>(t, x)</code>. Every Δ is in wins-equivalent: one win above replacement.
      A team says yes when U ≥ 0. The worst-off team's U is how even the deal is.</p>
      <dl>
      <dt>Wins this season</dt><dd>Change in projected wins from the season simulation (the same rest-of-season value Cap Lab uses today).</dd>
      <dt>Playoff and title odds</dt><dd>${A.playoffWE} wins per playoff berth and ${A.titleWE} per title, times the change in odds. A win near the line or near the top is worth more than one in the middle.</dd>
      <dt>Future on-court value</dt><dd>Each player's projected wins in later contract seasons (multi-year books, assumed aging curve), counted ×window per year.</dd>
      <dt>Draft capital</dt><dd>Expected value of picks traded (the lottery model in the Books page), plus the change in the 2027 picks the team holds as its record moves. A team that owns its own pick gains from losing; one that doesn't, doesn't.</dd>
      <dt>Money</dt><dd>Change in payroll and luxury tax through 2029-30, at the league's price of a win: <b>${M(TV.perWin())}</b> (salary above the minimum ÷ wins above replacement, every rated player). This season only payroll above the salary floor counts.</dd>
      <dt>Access to tools</dt><dd>${A.tools.apron2} wins for being under the 2nd apron, ${A.tools.apron1} more for being under the 1st (aggregation, sign-and-trades, the full MLE, buyout signings, unfrozen picks). Next season's line counts half.</dd>
      <dt>Flexibility</dt><dd>2027-28 cap room at ${Math.round(A.roomShare * 100)}% of the price of a win, expiring salary (matching money for later trades) at ${Math.round(A.expShare * 100)}%.</dd>
      <dt>Resale (flip)</dt><dd>A team that isn't trying to win now may take a player to trade him on. Then he counts at what the best contend or push team would value him at (its own weights, its odds leverage, his salary and its tax), with the holder keeping ${Math.round(A.flipShare * 100)}% of that surplus. With no buyer above zero, moving him costs the shortfall. He plays for the holder until the Feb 11 deadline, and his later salary leaves its books.</dd>
      <dt>Trades and signings</dt><dd>This season's trades (Basketball-Reference, plus ESPN where that page has no names) and multi-year signings and extensions. Each move is sized (wins moved plus pick value) and points a way by age: veterans 29+ toward winning now, players 24 and under and picks toward building. Bigger and more recent moves count more (a move four months old counts about a third); signings count half. A bubble team that has been buying is treated as all in; one that has been building, as retooling. A big win-now move in the last few months lowers the weight on money: the team has shown it will pay.</dd>
      <dt>Picks left and who it pays</dt><dd>History is what a team did this season; this is where it stands. Firsts out: its own firsts 2027-2033 held elsewhere (swaps and protected picks count half). Pay on 29+: share of its salary on players 29 and older. All in = firsts out − firsts in + 4 × (that share − 0.4); 3 or more means it has spent its future on a veteran roster, so it is moved up a step (retool to push, push to contend) whatever its odds: with no picks there is nothing to tank for. A stash of 3+ net firsts with a younger payroll reads as building.</dd>
      <dt>Fit, risk, context</dt><dd>Not built yet (design doc phases 5 and 7).</dd></dl>`;
    const fields = [["titleWE", "Title worth (wins)", 1], ["playoffWE", "Playoff berth worth (wins)", 0.5], ["tools.apron2", "Under the 2nd apron (wins)", 0.5],
      ["tools.apron1", "Under the 1st apron (wins)", 0.5], ["roomShare", "Cap room, share of a win's price", 0.05], ["flipShare", "Resale: share the seller keeps", 0.05], ["history", "Use trade history (1 on, 0 off)", 1], ["blend", "Strength from roster (vs record)", 0.05]];
    const get = (k) => k.split(".").reduce((o, x) => o[x], A);
    const VW = window.VALUE_WEIGHTS;
    $("tvFit").innerHTML = VW ? fitHTML(VW) : "<p>No fitted weights yet (run tools/fit_value_weights.js).</p>";
    $("tvAssume").innerHTML = fields.map(([k, l, st]) => `<label>${l}<input type="number" step="${st}" value="${get(k)}" data-a="${k}"></label>`).join("");
  }

  /* ---- fitted weights ---- */
  function fitHTML(VW) {
    const M = VW.metrics, pc = (x) => Math.round(x * 100) + "%";
    const names = { now: "Wins this season", odds: "Playoff and title odds", future: "Future on-court value", picks: "Draft capital", money: "Money", tools: "Access to tools", flex: "Flexibility", resale: "Resale (flip)" };
    const rows = Object.entries(VW.mult).filter(([k]) => k !== "odds").map(([k, v]) => `<tr><td>${names[k]}</td><td>×1.00</td><td><b>×${v.toFixed(2)}</b></td></tr>`).join("") +
      `<tr><td>Playoff berth worth</td><td>${VW.guesses.po} wins</td><td><b>${VW.playoffWE.toFixed(1)} wins</b></td></tr><tr><td>Title worth</td><td>${VW.guesses.ti} wins</td><td><b>${VW.titleWE.toFixed(1)} wins</b></td></tr>`;
    return `<label class="tv-fit-on"><input type="checkbox" id="tvUseFit"${TV.A.fitted ? " checked" : ""}> Use the fitted weights</label>
      <p>Fitted ${VW.fitted_at} on ${VW.n_trades} real trades and ${VW.n_decoys} decoys (random legal trades between the same teams that didn't happen).</p>
      <div class="tv-fitgrid"><table class="tv-table"><thead><tr><th>Scale</th><th>Guess</th><th>Fitted</th></tr></thead><tbody>${rows}</tbody></table>
      <table class="tv-table"><thead><tr><th></th><th>Every team says yes</th><th>Real trade beats its decoys</th></tr></thead><tbody>
      <tr><td>Guesses</td><td>${pc(M.guesses_in_sample.accept)}</td><td>${pc(M.guesses_in_sample.beats)}</td></tr>
      <tr><td>Fitted (on all trades)</td><td>${pc(M.fitted_in_sample.accept)}</td><td>${pc(M.fitted_in_sample.beats)}</td></tr>
      <tr><td><b>Fitted, each trade held out</b></td><td><b>${pc(M.fitted_held_out.accept)}</b></td><td><b>${pc(M.fitted_held_out.beats)}</b></td></tr></tbody></table></div>`;
  }

  /* ---- events ---- */
  document.addEventListener("change", (e) => {
    const el = e.target;
    if (el.id === "tvTrade") {
      state.ex = el.value; state.modes = {}; state.w = {}; state.plans = {};
      $("tvBuilder").hidden = state.ex !== "custom";
      $("tvNote").textContent = state.ex === "custom" ? "Scored against today's rosters. Players' wins are this season's Cap Lab values." : EXAMPLES[state.ex].note;
      if (state.ex === "custom") builder();
      run();
    } else if (el.dataset.side) {
      const k = el.dataset.side; state.custom[k] = el.value; state.custom.out[k].clear(); state.custom.picks[k].clear(); builder(); run();
    } else if (el.dataset.p !== undefined && el.dataset.k) {
      const s = state.custom.out[el.dataset.k]; el.checked ? s.add(el.dataset.p) : s.delete(el.dataset.p); run();
    } else if (el.dataset.pk) {
      const s = state.custom.picks[el.dataset.pk]; el.checked ? s.add(el.dataset.key) : s.delete(el.dataset.key); run();
    } else if (el.type === "range" && el.dataset.t) {
      (state.w[el.dataset.t] = state.w[el.dataset.t] || {})[el.dataset.k] = parseFloat(el.value); run();
    } else if (el.id === "tvUseFit") {
      TV.useFit(el.checked); TV.reset(); how(); league(); run();
    } else if (el.dataset.plan) {
      state.plans[el.dataset.plan] = el.value; run();
    } else if (el.dataset.mode) {
      state.modes[el.dataset.mode] = el.value; delete state.w[el.dataset.mode]; run();
    } else if (el.dataset.a) {
      const v = parseFloat(el.value); if (!isFinite(v)) return;
      const ks = el.dataset.a.split("."); let o = TV.A; for (const k of ks.slice(0, -1)) o = o[k]; o[ks[ks.length - 1]] = v;
      TV.reset(); how(); league(); run();
    }
  });
  document.addEventListener("input", (e) => {
    const el = e.target;
    // while dragging, only the label moves; the score reruns on release (change)
    if (el.type === "range" && el.dataset.t) el.nextElementSibling.textContent = "×" + parseFloat(el.value).toFixed(2);
  });
  document.addEventListener("click", (e) => {
    const t = e.target.dataset && e.target.dataset.reset;
    if (t) { delete state.w[t]; run(); }
  });

  $("tvNote").textContent = EXAMPLES.den.note;
  // the trade first; the league table (30 profiles) right after, so the top of the page isn't held up
  how(); run(); setTimeout(league, 60);
})();
