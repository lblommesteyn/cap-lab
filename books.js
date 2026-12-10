/* Future books page: one team's book for 2026-27 to 2029-30 (logic in multiyear.js). */
(function () {
  "use strict";
  const E = window.ENG, MY = window.MY, R = window.ROSTERS, TEAMS = Object.keys(R).sort();
  const $ = (s) => document.querySelector(s), esc = MY.esc, M = MY.M;
  let team = (location.hash.slice(1) || "").toUpperCase();
  if (!TEAMS.includes(team)) team = localStorage.getItem("bk-team") || "BOS";
  if (!TEAMS.includes(team)) team = TEAMS[0];

  const KIND = { g: "", po: "po", to: "to" };
  /* every team's books for one growth scenario, computed once per render */
  let LEAGUE = null;
  const league = (scen) => (LEAGUE && LEAGUE.scen === scen ? LEAGUE : (LEAGUE = { scen, bk: Object.fromEntries(TEAMS.map((t) => [t, MY.books(t, { scen })])) }));
  const ord = (n) => n + (n % 10 === 1 && n % 100 !== 11 ? "st" : n % 10 === 2 && n % 100 !== 12 ? "nd" : n % 10 === 3 && n % 100 !== 13 ? "rd" : "th");
  const median = (xs) => { const a = [...xs].sort((x, y) => x - y), m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
  /* where this team ranks in a season: "4th most of 30" (1 = highest) */
  const rankOf = (scen, i, f) => { const L = league(scen).bk, v = f(L[team][i]); return 1 + TEAMS.filter((t) => f(L[t][i]) > v).length; };
  function summary(bs) {
    const row = (label, f, cls = "") => `<tr class="${cls}"><td>${label}</td>${bs.map((b) => `<td class="num">${f(b)}</td>`).join("")}</tr>`;
    const z = (x) => (x ? M(x) : "--");
    return `<table class="bk-t"><thead><tr><th></th>${bs.map((b) => `<th class="num">${b.season}${b.i ? "" : " <small>now</small>"}</th>`).join("")}</tr></thead><tbody>
      ${row("Guaranteed", (b) => (b.i ? z(b.g) : z(b.committed - b.dead)))}
      ${row(`<span class="bk-k po"></span>Player options`, (b) => z(b.po))}
      ${row(`<span class="bk-k to"></span>Team options`, (b) => z(b.to))}
      ${row(`Non-guaranteed <small>not in our data</small>`, () => "--", "dim")}
      ${row("Dead money", (b) => z(b.dead))}
      ${row("Committed", (b) => `<b>${M(b.committed)}</b>`, "tot")}
      ${row(`League rank <small>most committed</small>`, (b) => `<span class="bk-rank">${ord(rankOf(SCEN, b.i, (x) => x.committed))}</span> <small class="dim">of ${TEAMS.length}</small>`, "rank")}
      ${row(`League median`, (b) => M(median(TEAMS.map((t) => league(SCEN).bk[t][b.i].committed))), "line")}
      ${row(`Cap holds <small>est.</small>`, (b) => (b.i ? z(b.holds) : "--"))}
      ${row("Players under contract", (b) => b.i ? b.players : R[team].length)}
      ${row("Salary cap", (b) => M(b.L.cap), "line")}
      ${row("Cap room, holds renounced", (b) => MY.roomTxt(b.room))}
      ${row("Cap room, holds kept", (b) => MY.roomTxt(b.roomHolds))}
      ${row(`League rank <small>most room</small>`, (b) => (b.room > 0 ? `<span class="bk-rank">${ord(rankOf(SCEN, b.i, (x) => Math.max(0, x.room)))}</span> <small class="dim">of ${TEAMS.filter((t) => league(SCEN).bk[t][b.i].room > 0).length} with room</small>` : "--"), "rank")}
      ${row("Luxury tax line", (b) => M(b.L.tax), "line")}
      ${row("1st / 2nd apron", (b) => `${(b.L.apron1 / 1e6).toFixed(1)} / ${(b.L.apron2 / 1e6).toFixed(1)}M`, "line")}
      ${row(`Payroll for tax <small>filled to 14</small>`, (b) => M(b.payroll))}
      ${row(`Tax bill <small>est.</small>`, (b) => z(b.tax))}
      ${row("Tier", (b) => MY.tierTag(b.tier))}
    </tbody></table>`;
  }
  function players(bs, scen) {
    const ps = [...R[team]].sort((a, b) => MY.salAt(b, 1) - MY.salAt(a, 1) || b.salary - a.salary);
    const holdOf = (b, n) => b.holdList.find((h) => h.player === n);
    const rows = ps.map((p) => {
      const lt = MY.longTerm(p, team);
      const cells = bs.map((b) => {
        const amt = MY.salAt(p, b.i), h = b.i && holdOf(b, p.player);
        if (amt > 0) return `<td class="num ${KIND[MY.optKind(p, b.i)]}">${M(amt)}</td>`;
        return h ? `<td class="num hold" title="Estimated cap hold">hold ${M(h.amt)}</td>` : `<td class="num dim">--</td>`;
      }).join("");
      return `<tr><td class="nm">${esc(p.player)}<small>${p.age ? "age " + p.age : ""}</small></td>${cells}
        <td class="num" title="${lt.known ? `${lt.years} season${lt.years > 1 ? "s" : ""}: ${lt.wins.map((w) => w.toFixed(1)).join(", ")}` : ""}">${lt.known ? "≈" + lt.total.toFixed(1) + "W" : "--"}${lt.known ? `<small> ${lt.years} yr${lt.years > 1 ? "s" : ""}</small>` : ""}</td><td class="num">${lt.perWin ? M(lt.perWin) : "--"}</td></tr>`;
    }).join("");
    const dead = (window.FUTURE.dead[team] || []).map((d) => `<tr class="dead"><td class="nm">${esc(d.player)}<small>dead money</small></td>${bs.map((b) => `<td class="num">${b.i && d.yrs[b.i] ? M(d.yrs[b.i]) : "--"}</td>`).join("")}<td></td><td></td></tr>`).join("");
    return `<table class="bk-t bk-p"><thead><tr><th>Player</th>${bs.map((b) => `<th class="num">${b.season}</th>`).join("")}<th class="num" title="Wins above replacement over every remaining contract year, including years past the columns shown">Contract wins</th><th class="num">$ per win</th></tr></thead>
      <tbody>${rows}${dead}</tbody></table>
      <div class="bk-key"><span><i class="po"></i>player option (or later year)</span><span><i class="to"></i>team option (or later year)</span><span><i class="hold"></i>estimated cap hold</span></div>`;
  }
  let SCEN = MY.getScen(), SEASON = 1, SORT = "room";
  /* the whole league in one season: who has room, who is committed, who pays tax */
  function leagueTable() {
    const L = league(SCEN).bk, i = SEASON, seasons = L[team].map((b) => b.season);
    const rows = TEAMS.map((t) => ({ t, b: L[t][i] }));
    const key = { room: (r) => -r.b.room, committed: (r) => -r.b.committed, tax: (r) => -r.b.tax, abbr: (r) => r.t }[SORT];
    rows.sort((x, y) => { const a = key(x), b = key(y); return typeof a === "string" ? a.localeCompare(b) : a - b; });
    const max = Math.max(...rows.map((r) => r.b.committed)), cap = rows[0].b.L.cap;
    const tabs = seasons.map((sz, k) => `<button class="${k === i ? "on" : ""}" data-bkseason="${k}">${sz}</button>`).join("");
    const sorts = [["room", "Cap room"], ["committed", "Committed"], ["tax", "Tax bill"], ["abbr", "A-Z"]].map(([k, l]) => `<button class="${k === SORT ? "on" : ""}" data-bksort="${k}">${l}</button>`).join("");
    const body = rows.map((r) => `<tr class="${r.t === team ? "me" : ""}" data-bkteam="${r.t}"><td class="nm"><b>${r.t}</b></td>
      <td class="num">${M(r.b.committed)}</td>
      <td class="bk-bcol"><div class="bk-bar"><i style="width:${(r.b.committed / max * 100).toFixed(1)}%"></i><em style="left:${(cap / max * 100).toFixed(1)}%" title="Salary cap"></em></div></td>
      <td class="num">${MY.roomTxt(r.b.room)}</td><td class="num">${r.b.tax ? M(r.b.tax) : "--"}</td><td>${MY.tierTag(r.b.tier)}</td></tr>`).join("");
    const withRoom = rows.filter((r) => r.b.room > 0).length;
    return `<div class="bk-lg-h"><div class="bk-seg">${tabs}</div><div class="bk-seg">${sorts}</div></div>
      <p class="bk-lg-s">${withRoom} team${withRoom === 1 ? "" : "s"} project cap room in ${seasons[i]} (every free agent renounced), league median committed ${M(median(rows.map((r) => r.b.committed)))}. Click a team to open its books.</p>
      <table class="bk-t bk-lg"><thead><tr><th>Team</th><th class="num">Committed</th><th>vs the cap</th><th class="num">Cap room</th><th class="num">Tax <small>est.</small></th><th>Tier</th></tr></thead><tbody>${body}</tbody></table>`;
  }
  function render() {
    const scen = (SCEN = MY.getScen()), bs = MY.books(team, { scen });
    $("#bkTeam").innerHTML = TEAMS.map((t) => `<option ${t === team ? "selected" : ""}>${t}</option>`).join("");
    $("#bkScen").innerHTML = MY.scenPicker(scen);
    MY.wirePicker($("#bkScen"), render);
    $("#vroot").innerHTML = `<section class="bk-card"><h2>${team} by season${(() => { const f = E.fuzzNote(team); return f.label || /incentives \(/.test(f.title) ? ` <span class="unc" title="${esc(f.title)}">2026-27 payroll ${f.label || "~"}</span>` : ""; })()}</h2>${summary(bs)}</section>
      <section class="bk-card"><h2>Contracts</h2>${players(bs, scen)}</section>
      <section class="bk-card"><h2>Around the league</h2>${leagueTable()}</section>
      <p class="note">${MY.NOTE} 2026-27 is Cap Lab's cap salary (this season's contracts plus dead money); later seasons add up Basketball-Reference contract pages (fetched ${window.FUTURE.fetched || "--"}).
      Cap holds assume Bird rights for every free agent (190% of last salary under the league average, 150% over it; 300%/250% after a rookie-scale deal; the two-year minimum for minimum players, one-year with one season of service), capped at the max salary, per the <a href="https://www.hoopsrumors.com/2025/05/hoops-rumors-glossary-cap-holds-9.html" target="_blank" rel="noopener">Hoops Rumors cap holds glossary</a> (2025). They show only in the season right after a contract ends.
      Draft-pick holds and non-guaranteed salary are not in our data. Roster spots under 12 count a rookie minimum each toward room.</p>`;
  }
  // league table controls (delegated: the table is re-rendered)
  $("#vroot").addEventListener("click", (e) => {
    const sz = e.target.closest("[data-bkseason]"), so = e.target.closest("[data-bksort]"), tm = e.target.closest("[data-bkteam]");
    if (sz) { SEASON = +sz.dataset.bkseason; render(); }
    else if (so) { SORT = so.dataset.bksort; render(); }
    else if (tm && tm.dataset.bkteam !== team) { team = tm.dataset.bkteam; localStorage.setItem("bk-team", team); history.replaceState(null, "", "#" + team); render(); scrollTo({ top: 0, behavior: "smooth" }); }
  });
  $("#bkTeam").onchange = (e) => { team = e.target.value; localStorage.setItem("bk-team", team); history.replaceState(null, "", "#" + team); render(); };
  addEventListener("hashchange", () => { const t = location.hash.slice(1).toUpperCase(); if (TEAMS.includes(t) && t !== team) { team = t; render(); } });
  render();
})();
