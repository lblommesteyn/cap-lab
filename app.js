/* Cap Lab UI — vanilla JS, no build step, instant. */
const E = window.ENG, R = window.ROSTERS, ADJ = window.ADJ;
const TEAMS = Object.keys(R).sort();
const $ = (s, el = document) => el.querySelector(s);
const el = (tag, cls, html) => { const n = document.createElement(tag); if (cls) n.className = cls; if (html != null) n.innerHTML = html; return n; };

/* ---------- tabs ---------- */
const tabs = document.querySelectorAll("#tabs button");
function showTab(name) {
  tabs.forEach(b => b.classList.toggle("on", b.dataset.tab === name));
  document.querySelectorAll(".tab").forEach(s => s.classList.toggle("on", s.id === "tab-" + name));
  if (location.hash.slice(1) !== name) history.replaceState(null, "", "#" + name);
  window.scrollTo({ top: 0, behavior: "instant" in window ? "instant" : "auto" });
}
tabs.forEach(b => b.onclick = () => showTab(b.dataset.tab));
window.addEventListener("hashchange", () => { const h = location.hash.slice(1); if (document.getElementById("tab-" + h)) showTab(h); });

/* ---------- meta ---------- */
$("#hdMeta").innerHTML = `SEASON ${E.S.name}<br>CAP ${E.fmtM(E.S.cap)} · TAX ${E.fmtM(E.S.tax)}<br>APRON1 ${E.fmtM(E.S.apron1)} · APRON2 ${E.fmtM(E.S.apron2)}`;
$("#ftMeta").innerHTML = `rosters: Basketball-Reference · cap totals: Spotrac — built from the <b>nba-cap-lint</b> engine`;

/* ---------- league ---------- */
const tierChip = t => `<span class="tierchip t-${t}">${E.TIER_LABEL[t]}</span>`;
function isStale(abbr) {
  const off = E.teamSalary(abbr), live = E.rosterSum(abbr);
  return Math.abs(off - live) > 8e6;
}
function buildTiles() {
  const sals = TEAMS.map(E.teamSalary);
  const a2 = sals.filter(s => s > E.S.apron2).length;
  const a1 = sals.filter(s => s > E.S.apron1).length;
  const pay = sals.reduce((a, b) => a + b, 0);
  const dead = TEAMS.reduce((a, t) => a + E.deadMoney(t), 0);
  const tiles = [["num" , a2, "over 2nd apron"], ["", a1, "over 1st apron"],
    ["", "$" + (pay / 1e9).toFixed(2) + "B", "league payroll"], ["", E.fmtM(dead), "dead money"]];
  $("#tiles").innerHTML = tiles.map(([, n, l]) =>
    `<div class="tile"><div class="num">${n}</div><div class="lbl">${l}</div></div>`).join("");
}
let sortKey = "salary";
function renderLeague() {
  const rows = TEAMS.map(a => ({ a, sal: E.teamSalary(a), dead: E.deadMoney(a),
    tier: E.tierOf(E.teamSalary(a)), space: E.S.apron1 - E.teamSalary(a) }));
  const sorters = {
    salary: (x, y) => y.sal - x.sal, dead: (x, y) => y.dead - x.dead,
    abbr: (x, y) => x.a.localeCompare(y.a), space: (x, y) => x.space - y.space,
  };
  rows.sort(sorters[sortKey]);
  const head = `<div class="row head">
    <div class="th">#</div><div class="th">TM</div><div class="th">TIER</div>
    <div class="th" style="text-align:right">CAP SALARY</div>
    <div class="th col-bar">VS APRONS</div><div class="th col-dead" style="text-align:right">DEAD $</div></div>`;
  const body = rows.map((r, i) => {
    const pct = Math.min(100, r.sal / E.S.apron2 * 100);
    const flag = isStale(r.a) ? `<span class="flag">live roster ${E.fmtM(E.rosterSum(r.a))}</span>` : "";
    const nplayers = R[r.a].length;
    return `<div class="row" data-team="${r.a}">
      <div class="rank">${i + 1}</div>
      <div class="abbr">${r.a}</div>
      <div>${tierChip(r.tier)}${flag}</div>
      <div class="sal">${E.fmt(r.sal)}</div>
      <div class="col-bar"><div class="bar"><i class="t-${r.tier}" style="width:${pct}%"></i></div></div>
      <div class="td-mono col-dead">${r.dead ? E.fmt(r.dead) : "—"}</div>
      <div class="roster"></div></div>`;
  }).join("");
  $("#leagueTable").innerHTML = `<div class="tbl">${head}${body}</div>`;
  document.querySelectorAll("#leagueTable .row[data-team]").forEach(row => {
    row.onclick = () => toggleRoster(row);
  });
}
function toggleRoster(row) {
  const open = row.classList.toggle("open");
  const box = $(".roster", row);
  if (open && !box.dataset.done) {
    const a = row.dataset.team;
    const ps = [...R[a]].sort((x, y) => y.salary - x.salary);
    box.innerHTML = `<table>${ps.map(p => `<tr><td>${p.player}</td><td class="r">${E.fmt(p.salary)}</td></tr>`).join("")}</table>`;
    box.dataset.done = "1";
  }
}
$("#sortPills").addEventListener("click", e => {
  if (e.target.tagName !== "BUTTON") return;
  $("#sortPills .on").classList.remove("on"); e.target.classList.add("on");
  sortKey = e.target.dataset.sort; renderLeague();
});
$("#leagueNote").innerHTML = `Cap salary = official (dead money + holds in, two-ways out). ${window.DATA_META.cap_src}. Teams whose live roster has shifted >$8M since the snapshot are tagged with their live sum.`;

/* ---------- trade machine ---------- */
let TT = ["BOS", "BKN"];                 // teams in the trade
let SEND = {};                           // "abbr|player" -> destAbbr
const key = (a, p) => a + "|" + p;
function otherTeams(a) { return TT.filter(t => t !== a); }
function renderTrade() {
  const grid = $("#tradeTeams"); grid.innerHTML = "";
  TT.forEach((abbr, idx) => {
    const card = el("div", "tcard");
    const opts = TEAMS.map(t => `<option value="${t}" ${t === abbr ? "selected" : ""}>${t}</option>`).join("");
    const ps = [...R[abbr]].sort((x, y) => y.salary - x.salary);
    const outList = ps.map(p => {
      const k = key(abbr, p.player), on = SEND[k] != null;
      const dest = on ? `<select class="dest" data-k="${k}">${otherTeams(abbr).map(t => `<option ${t === SEND[k] ? "selected" : ""}>${t}</option>`).join("")}</select>` : `<span class="s">${E.fmt(p.salary)}</span>`;
      return `<li class="${on ? "sel" : ""}" data-k="${k}" data-sal="${p.salary}"><span>${p.player}</span>${dest}</li>`;
    }).join("");
    const inc = incomingFor(abbr);
    const inList = inc.players.length ? inc.players.map(x => `<li><span>${x.player} <span class="s">← ${x.from}</span></span><span class="s">${E.fmt(x.salary)}</span></li>`).join("") : `<li style="border:0;color:var(--mut);font-size:12px">—</li>`;
    card.innerHTML = `<h3>${abbr}</h3>
      <select class="pick" data-idx="${idx}">${opts}</select>
      <div class="flow">Sending ▸ (click to add, set destination)</div>
      <ul class="plist out">${outList}</ul>
      <div class="flow">Receiving ◂</div>
      <ul class="plist in">${inList}</ul>
      <div class="tsum">salary ${E.fmt(E.teamSalary(abbr))} → ${E.fmt(E.teamSalary(abbr) - outgoingTot(abbr) + inc.total)} · ${E.TIER_LABEL[E.tierOf(E.teamSalary(abbr) - outgoingTot(abbr) + inc.total)]}</div>`;
    grid.appendChild(card);
  });
  // wire
  grid.querySelectorAll(".pick").forEach(s => s.onchange = () => {
    const i = +s.dataset.idx; const old = TT[i]; TT[i] = s.value;
    Object.keys(SEND).forEach(k => { if (k.startsWith(old + "|") || SEND[k] === old) delete SEND[k]; });
    renderTrade(); runTrade();
  });
  grid.querySelectorAll(".plist.out li").forEach(li => li.onclick = e => {
    if (e.target.classList.contains("dest")) return;
    const k = li.dataset.k;
    if (SEND[k] != null) delete SEND[k]; else SEND[k] = otherTeams(k.split("|")[0])[0];
    renderTrade(); runTrade();
  });
  grid.querySelectorAll(".dest").forEach(d => d.onchange = () => { SEND[d.dataset.k] = d.value; renderTrade(); runTrade(); });
}
function outgoingList(abbr) {
  return Object.keys(SEND).filter(k => k.startsWith(abbr + "|")).map(k => {
    const player = k.split("|")[1]; const p = R[abbr].find(x => x.player === player);
    return { player, salary: p.salary, dest: SEND[k] };
  });
}
function outgoingTot(abbr) { return outgoingList(abbr).reduce((a, p) => a + p.salary, 0); }
function incomingFor(abbr) {
  const players = [];
  Object.keys(SEND).forEach(k => {
    if (SEND[k] === abbr) { const [from, player] = k.split("|"); const p = R[from].find(x => x.player === player); players.push({ player, from, salary: p.salary }); }
  });
  return { players, total: players.reduce((a, p) => a + p.salary, 0) };
}
function runTrade() {
  const sides = TT.map(abbr => ({ abbr, outgoing: outgoingList(abbr), incomingTotal: incomingFor(abbr).total }));
  const active = sides.some(s => s.outgoing.length || s.incomingTotal);
  const box = $("#tradeVerdict");
  if (!active) { box.innerHTML = `<p class="note">Click players to send them, and pick who receives each. The verdict updates live.</p>`; return; }
  const r = E.validateTrade(sides);
  const findings = r.findings.map(f =>
    `<div class="finding ${f.sev}"><span class="dot">${f.sev === "error" ? "✕" : "ℹ"}</span><div><div class="msg">${f.msg}</div><div class="cl">${f.clause}</div></div></div>`).join("");
  const pt = r.perTeam.filter(p => p.outTot || p.inTot).map(p =>
    `<div>${p.abbr}: out ${E.fmt(p.outTot)} (${p.nOut}) · in ${E.fmt(p.inTot)} · ${E.fmt(p.before)} → ${E.fmt(p.after)} (${E.TIER_LABEL[p.tier]})</div>`).join("");
  box.innerHTML = `<div class="verdict"><div class="vhead ${r.legal ? "ok" : "err"}">${r.legal ? "✔ TRADE IS LEGAL" : "✕ TRADE IS ILLEGAL"}<span style="font-size:12px;font-family:JetBrains Mono">${r.findings.filter(f => f.sev === "error").length} error(s)</span></div>${findings}<div class="ptbl">${pt}</div></div>`;
}
$("#addTeam").onclick = () => { if (TT.length >= 4) return; TT.push(TEAMS.find(t => !TT.includes(t))); renderTrade(); runTrade(); };
$("#resetTrade").onclick = () => { SEND = {}; TT = ["BOS", "BKN"]; renderTrade(); runTrade(); };

/* ---------- find a trade (solver) ---------- */
function fillPlayerSelect(sel) {
  const groups = TEAMS.map(a => {
    const ps = [...R[a]].sort((x, y) => y.salary - x.salary)
      .map(p => `<option value="${a}|${p.player}">${p.player} — ${E.fmtM(p.salary)}</option>`).join("");
    return `<optgroup label="${a}">${ps}</optgroup>`;
  }).join("");
  sel.innerHTML = groups;
}
function fillTeamSelect(sel) { sel.innerHTML = TEAMS.map(t => `<option value="${t}">${t} — ${E.fmt(E.teamSalary(t))} (${E.TIER_LABEL[E.tierOf(E.teamSalary(t))]})</option>`).join(""); }
fillPlayerSelect($("#acqPlayer")); fillTeamSelect($("#acqTeam")); fillTeamSelect($("#mtbTeam"));
$("#acqTeam").value = "BKN";

$("#acqRun").onclick = () => {
  const [pteam, player] = $("#acqPlayer").value.split("|");
  const target = R[pteam].find(x => x.player === player);
  const acq = $("#acqTeam").value;
  const out = $("#acqOut");
  if (acq === pteam) { out.innerHTML = `<div class="result"><div class="rhead err">Pick a different acquiring team</div><div class="rbody">${player} already plays for ${acq}.</div></div>`; return; }
  const t0 = performance.now();
  const r = E.findAcquisition(acq, target.salary, { maxOut: 4 });
  const ms = (performance.now() - t0).toFixed(0);
  if (!r.feasible) {
    out.innerHTML = `<div class="result"><div class="rhead err">No legal package (≤4 players)</div><div class="rbody">${acq} can't legally match ${player} (${E.fmtM(target.salary)}) sending 4 or fewer players. Try a team with more matching salary. <span class="note">(${ms} ms)</span></div></div>`; return;
  }
  const chips = r.outgoing.map(p => `<span class="chip">${p.player} ${E.fmt(p.salary)}</span>`).join("");
  out.innerHTML = `<div class="result"><div class="rhead ok">✔ Cheapest legal package</div><div class="rbody">
    <b>${acq}</b> acquires <b>${player}</b> (${E.fmt(target.salary)}) by sending:<br><div style="margin:8px 0">${chips}</div>
    <div class="send">out ${E.fmt(r.outTot)} · salary ${E.fmt(E.teamSalary(acq))} → ${E.fmt(r.after)} (${E.TIER_LABEL[r.tier]})</div>
    <span class="note">solved in ${ms} ms · verified legal by the same rules the Trade Machine uses</span></div></div>`;
};
$("#mtbRun").onclick = () => {
  const t = $("#mtbTeam").value;
  const r = E.maxTakeback(t, { maxOut: 3 });
  const chips = r.outgoing.length ? r.outgoing.map(p => `<span class="chip">${p.player} ${E.fmt(p.salary)}</span>`).join("") : "<i>(nothing — cap room)</i>";
  $("#mtbOut").innerHTML = `<div class="result"><div class="rhead ok">Max legal take-back</div><div class="rbody">
    <b>${t}</b> could absorb a salary up to <b>${E.fmt(r.incoming)}</b> in one trade, sending:<br><div style="margin:8px 0">${chips}</div>
    <div class="send">out ${E.fmt(r.outTot)} · lands at ${E.fmt(r.after)} (${E.TIER_LABEL[r.tier]})</div></div></div>`;
};

/* ---------- how it works ---------- */
$("#tab-how").innerHTML = `
<h2>HOW IT WORKS</h2>
<p class="lead">Every other public trade tool <b>checks</b> a deal you build. Cap Lab also <b>solves</b> — you state a goal and it constructs a legal trade. Here's what's under the hood.</p>

<h3>The cap, in one number per team</h3>
<p>Each team's <b>cap salary</b> is its official figure — player salaries <em>plus dead money and cap holds, with two-way contracts excluded</em> — not a naive sum of contracts. That's why a waived player still on the books (dead money) counts, and why the apron picture matches reality.</p>

<h3>The rules it enforces</h3>
<ul>
<li><b>Five cap tiers</b> — under cap, over cap, luxury tax, first apron ($209.0M), second apron ($221.7M).</li>
<li><b>Salary matching</b> — tiered below the first apron (200% + $250K up to $9.1M out; outgoing + $9.1M to $35.2M; 125% + $250K above); a flat <b>100%</b> at or over the first apron; and cap-room absorption when a team lands under the cap.</li>
<li><b>Second-apron aggregation ban</b> — a team over the second apron can't combine two salaries to match a bigger one.</li>
<li><b>Each finding is traced to its CBA provision</b> — the tool tells you <em>which rule</em> a trade breaks, not just that it failed.</li>
</ul>

<h3>The part that's different: it solves</h3>
<p><b>Find a Trade</b> inverts the trade machine. "Acquire a player" searches your roster for the <b>cheapest legal package</b> that matches their salary. "Max take-back" computes the <b>largest salary you could absorb</b>. It's a bounded search over the real roster — fast enough to feel instant because realistic trades move only a few players.</p>

<div class="callout"><b>Why that matters.</b> A checker with a missing rule just fails to warn you. A solver that generates trades must model the rules at least as completely — or it hands you an illegal deal. The generation is the point; the clause-tracing keeps it honest.</div>

<h3>How it compares</h3>
<table class="cmp">
<tr><th>Capability</th><th>ESPN / Spotrac / Fanspo / RealGM</th><th>Cap Lab</th></tr>
<tr><td>Check a trade you build</td><td class="yes">Yes (Spotrac & Fanspo strongest)</td><td class="yes">Yes</td></tr>
<tr><td>Multi-team trades</td><td class="yes">Yes (hand-built)</td><td class="yes">Yes</td></tr>
<tr><td><b>Search for a legal trade</b></td><td class="no">No</td><td class="yes">Yes</td></tr>
<tr><td><b>Auto-fill the package to acquire player X</b></td><td class="no">No</td><td class="yes">Yes</td></tr>
<tr><td><b>Max absorbable salary</b></td><td class="no">No</td><td class="yes">Yes</td></tr>
</table>
<p class="note">The full project (<code>nba-cap-lint</code>) adds an SMT/z3 backend that auto-constructs 3+ team trades by routing role-player ballast so every team independently clears the aprons — this site runs the fast in-browser subset solver.</p>

<h3>Data & honesty</h3>
<p>Rosters and player salaries: Basketball-Reference (live). Official cap totals and dead money: Spotrac (via a Sept-10 cap-sheet snapshot, with BKN / CHA / DET / SAC refreshed live). It's accurate for apron classification and screening trades; it is <b>not</b> a dollar-exact cap sheet for a borderline, to-the-dollar ruling. The matching breakpoints are confirmed against the 2026-27 CBA figures.</p>
`;

/* ---------- boot ---------- */
buildTiles(); renderLeague(); renderTrade(); runTrade();
const h = location.hash.slice(1);
if (h && document.getElementById("tab-" + h)) showTab(h);
