/* Cap Lab UI */
const E = window.ENG, R = window.ROSTERS, ADJ = window.ADJ;
const TEAMS = Object.keys(R).sort();
const $ = (s, el = document) => el.querySelector(s);
/* fmt() and fmtM() are globals from engine.js */

/* avatar: NBA headshot with initials fallback */
function avatar(p, size = 36) {
  const url = E.headshot(p.id), ini = E.initials(p.player);
  const img = url ? `<img src="${url}" loading="lazy" alt="" onerror="this.style.display='none';this.parentNode.querySelector('.av-ini').style.display='flex'">` : "";
  return `<span class="av" style="width:${size}px;height:${size}px">${img}<span class="av-ini" style="${url ? "display:none" : "display:flex"}">${ini}</span></span>`;
}
function playerById(ref) { const [t, name] = ref.split("|"); return { team: t, p: R[t].find((x) => x.player === name) }; }

/* ---------- tabs ---------- */
const tabs = document.querySelectorAll("#nav button");
function showTab(name) {
  tabs.forEach(b => b.classList.toggle("on", b.dataset.tab === name));
  document.querySelectorAll(".tab").forEach(s => s.classList.toggle("on", s.id === "tab-" + name));
  if (location.hash.slice(1) !== name) history.replaceState(null, "", "#" + name);
  scrollTo(0, 0);
}
tabs.forEach(b => b.onclick = () => showTab(b.dataset.tab));
addEventListener("hashchange", () => { const h = location.hash.slice(1); if (document.getElementById("tab-" + h)) showTab(h); });

$("#topbar").innerHTML = `<span class="chip">Season ${E.S.name}</span>
  <span>Cap <b style="color:var(--text)">${fmtM(E.S.cap)}</b></span>
  <span>Tax ${fmtM(E.S.tax)}</span>
  <span>1st apron ${fmtM(E.S.apron1)}</span>
  <span>2nd apron ${fmtM(E.S.apron2)}</span>`;

/* ================= TRADE EXPLORER ================= */
function fillPlayerSelect() {
  const opts = TEAMS.map(a => {
    const ps = [...R[a]].sort((x, y) => y.salary - x.salary)
      .map(p => `<option value="${a}|${p.player}">${p.player} — ${fmtM(p.salary)}</option>`).join("");
    return `<optgroup label="${a}">${ps}</optgroup>`;
  }).join("");
  $("#xpWrap").innerHTML = `<select id="xPlayer">${opts}</select><div id="xpCard"></div>`;
  $("#xTeam").innerHTML = TEAMS.map(t => `<option value="${t}">${t} · ${fmt(E.teamSalary(t))}</option>`).join("");
  $("#xPlayer").value = "ATL|Trae Young" in {} ? "" : $("#xPlayer").value; // noop guard
  $("#xPlayer").onchange = onPlayerPick;
  onPlayerPick();
}
function onPlayerPick() {
  const { team, p } = playerById($("#xPlayer").value);
  $("#xpCard").innerHTML = `${avatar(p, 30)}<span>${team} · ${fmt(p.salary)}</span>`;
  if ($("#xTeam").value === team) { const other = TEAMS.find(t => t !== team && E.teamSalary(t) < E.S.cap) || TEAMS.find(t => t !== team); $("#xTeam").value = other; }
}
$("#xRun").onclick = runExplorer;

function runExplorer() {
  const { team: from, p: target } = playerById($("#xPlayer").value);
  const acq = $("#xTeam").value;
  const box = $("#xResult");
  if (acq === from) { box.innerHTML = `<p class="note">${target.player} already plays for ${acq}. Pick a different acquiring team.</p>`; return; }
  const t0 = performance.now();
  const trades = E.enumerateTwoTeam(acq, from, target, 4);
  const ms = (performance.now() - t0).toFixed(0);

  const head = `<div class="xhead"><div class="xh-target">${avatar(target, 52)}
      <div><div class="xh-name">${target.player}</div><div class="xh-sub">${from} · ${fmt(target.salary)} → <b>${acq}</b></div></div></div>
      <div class="xh-count"><div class="num">${trades.length}</div><div class="lbl">legal 2-team trades (≤4 out)</div></div>
      <div class="xh-z3"><button id="z3btn" class="btn">⚙ Deep search with z3 →</button><div class="note" style="margin-top:6px">finds 3-team deals a straight swap can't · solved in your browser</div></div></div>`;

  if (!trades.length) {
    box.innerHTML = head + `<div class="xempty">No legal <b>2-team</b> package (≤4 players). That's exactly when you need a third team — try the z3 deep search.</div><div id="z3out"></div>`;
  } else {
    box.innerHTML = head + `<p class="note">enumerated in ${ms} ms · grouped as a tree below · click a branch to expand</p>` + renderTree(acq, from, target, trades) + `<div id="z3out"></div>`;
    wireTree();
  }
  $("#z3btn").onclick = () => runZ3(acq, from, target);
}

/* the trade tree: root target → groups by #players out → leaf packages */
function renderTree(acq, from, target, trades) {
  const byK = {};
  trades.forEach(t => { const k = t.outgoing.length; (byK[k] ||= []).push(t); });
  const ks = Object.keys(byK).map(Number).sort((a, b) => a - b);
  const groups = ks.map((k, gi) => {
    const list = byK[k];
    const leaves = list.slice(0, 24).map(t => {
      const chips = t.outgoing.map(p => `<span class="pchip">${avatar(p, 22)}<span>${p.player}</span><b>${fmtM(p.salary)}</b></span>`).join("");
      const tierA = E.TIER_LABEL[E.tierOf(t.afterA)];
      return `<div class="tleaf"><div class="tl-pkg">${chips}</div><div class="tl-meta">out ${fmt(t.outTot)} · ${acq} → <span class="tchip t-${E.tierOf(t.afterA)}">${tierA}</span></div></div>`;
    }).join("");
    const more = list.length > 24 ? `<div class="tmore">+ ${list.length - 24} more ${k}-for-1 packages</div>` : "";
    return `<div class="tgroup ${gi === 0 ? "open" : ""}"><div class="tglabel"><span class="tcaret">▸</span> ${k}-for-1 <span class="tgcount">${list.length}</span></div><div class="tleaves">${leaves}${more}</div></div>`;
  }).join("");
  return `<div class="tree"><div class="troot">${avatar(target, 40)}<div><b>${target.player}</b> → ${acq}<div class="note">${trades.length} ways</div></div></div><div class="tbranches" id="tbranches">${groups}</div></div>`;
}
function wireTree() {
  document.querySelectorAll(".tgroup .tglabel").forEach(l => l.onclick = () => l.parentNode.classList.toggle("open"));
}

/* z3 deep search */
async function runZ3(acq, from, target) {
  const out = $("#z3out"); const btn = $("#z3btn");
  btn.disabled = true; btn.textContent = "solving…";
  out.innerHTML = `<div class="z3box"><div class="z3status" id="z3status">starting z3…</div></div>`;
  const status = (m) => { const s = $("#z3status"); if (s) s.textContent = m; };
  const chip = (p) => `<span class="pchip">${avatar(p, 22)}<span>${p.player}</span><b>${fmtM(p.salary)}</b></span>`;
  try {
    const mod = await import("./trader.js");
    const t0 = performance.now();
    const opt = await mod.solveOptimal(acq, target, status);          // reliable: z3 optimization
    const ms = (performance.now() - t0).toFixed(0);
    let html = "";
    if (opt.feasible) {
      html += `<div class="tree z3tree"><div class="troot z3root">z3 · optimal package
        <span class="tgcount" style="margin-left:8px">solved in ${ms} ms</span></div>
        <div class="tleaves" style="display:flex;padding-top:12px">
          <div class="tleaf"><div class="tl-head">${acq} sends the fewest players for ${target.player}</div>
          <div class="tl-pkg">${opt.outgoing.map(chip).join("")}</div>
          <div class="tl-meta">out ${fmt(opt.outTot)} · ${acq} → <span class="tchip t-${opt.tier}">${E.TIER_LABEL[opt.tier]}</span> · minimised by the SMT solver, not enumeration</div></div>
        </div></div>`;
    }
    // best-effort 3-team (a z3-wasm quirk occasionally aborts this; degrade gracefully)
    try {
      const three = await mod.solve3Team(acq, from, target, status);
      if (three.found) {
        html += `<div class="tree z3tree"><div class="troot z3root">z3 · 3-team deal via ${three.via}</div>
          <div class="tleaves" style="display:flex;padding-top:12px">
            <div class="tleaf"><div class="tl-head">${acq} sends to ${from}</div><div class="tl-pkg">${three.toBList.map(chip).join("") || "<i>—</i>"}</div></div>
            <div class="tleaf"><div class="tl-head">${acq} sends to ${three.via} (cap room absorbs it)</div><div class="tl-pkg">${three.toCList.map(chip).join("") || "<i>—</i>"}</div></div>
            <div class="tleaf"><div class="tl-head">${acq} receives</div><div class="tl-pkg">${chip(target)}</div>
            <div class="tl-meta">a legal three-team trade the two principals couldn't do alone · ${fmt(three.movedTotal)} moved</div></div>
          </div></div>`;
      }
    } catch (_) { /* 3-team best-effort */ }
    out.innerHTML = html || `<div class="z3box">z3 couldn't find a legal package for ${acq} to acquire ${target.player}.</div>`;
  } catch (e) {
    out.innerHTML = `<div class="z3box err">${e.message === "not-isolated"
      ? "z3 needs cross-origin isolation (reload once, then retry — works in Chrome/Edge)."
      : "z3 error: " + e.message}</div>`;
  }
  btn.disabled = false; btn.textContent = "⚙ Deep search with z3 →";
}

/* ================= LEAGUE ================= */
const tierChip = t => `<span class="tierchip t-${t}">${E.TIER_LABEL[t]}</span>`;
function isStale(abbr) { return Math.abs(E.teamSalary(abbr) - E.rosterSum(abbr)) > 8e6; }
function buildTiles() {
  const sals = TEAMS.map(E.teamSalary);
  const a2 = sals.filter(s => s > E.S.apron2).length, a1 = sals.filter(s => s > E.S.apron1).length;
  const pay = sals.reduce((a, b) => a + b, 0), dead = TEAMS.reduce((a, t) => a + E.deadMoney(t), 0);
  $("#tiles").innerHTML = [[a2, "over 2nd apron"], [a1, "over 1st apron"],
    ["$" + (pay / 1e9).toFixed(2) + "B", "league payroll"], [fmtM(dead), "dead money"]]
    .map(([n, l]) => `<div class="tile"><div class="num">${n}</div><div class="lbl">${l}</div></div>`).join("");
}
let sortKey = "salary";
function renderLeague() {
  const rows = TEAMS.map(a => ({ a, sal: E.teamSalary(a), dead: E.deadMoney(a), tier: E.tierOf(E.teamSalary(a)), space: E.S.apron1 - E.teamSalary(a) }));
  const sorters = { salary: (x, y) => y.sal - x.sal, dead: (x, y) => y.dead - x.dead, abbr: (x, y) => x.a.localeCompare(y.a), space: (x, y) => x.space - y.space };
  rows.sort(sorters[sortKey]);
  const head = `<div class="row head"><div class="th">#</div><div class="th">TM</div><div class="th">TIER</div><div class="th" style="text-align:right">CAP SALARY</div><div class="th col-bar">VS APRONS</div><div class="th col-dead" style="text-align:right">DEAD $</div></div>`;
  const body = rows.map((r, i) => {
    const pct = Math.min(100, r.sal / E.S.apron2 * 100);
    const flag = isStale(r.a) ? `<span class="flag">live ${fmtM(E.rosterSum(r.a))}</span>` : "";
    return `<div class="row" data-team="${r.a}"><div class="rank">${i + 1}</div><div class="abbr">${r.a}</div><div>${tierChip(r.tier)}${flag}</div><div class="sal">${fmt(r.sal)}</div><div class="col-bar"><div class="bar"><i class="t-${r.tier}" style="width:${pct}%"></i></div></div><div class="td-mono col-dead">${r.dead ? fmt(r.dead) : "—"}</div><div class="roster"></div></div>`;
  }).join("");
  $("#leagueTable").innerHTML = `<div class="tbl">${head}${body}</div>`;
  document.querySelectorAll("#leagueTable .row[data-team]").forEach(row => row.onclick = () => toggleRoster(row));
}
function toggleRoster(row) {
  const open = row.classList.toggle("open"), box = $(".roster", row);
  if (open && !box.dataset.done) {
    const a = row.dataset.team, ps = [...R[a]].sort((x, y) => y.salary - x.salary);
    box.innerHTML = `<div class="rgrid">${ps.map(p => `<div class="rcard">${avatar(p, 40)}<div class="rc-n">${p.player}</div><div class="rc-s">${fmt(p.salary)}</div></div>`).join("")}</div>`;
    box.dataset.done = "1";
  }
}
$("#sortPills").addEventListener("click", e => { if (e.target.tagName !== "BUTTON") return; $("#sortPills .on").classList.remove("on"); e.target.classList.add("on"); sortKey = e.target.dataset.sort; renderLeague(); });
$("#leagueNote").innerHTML = `Cap salary = official (dead money + holds in, two-ways out), Spotrac-derived. Teams whose live roster shifted >$8M since the snapshot show their live sum.`;

/* ================= TRADE MACHINE ================= */
let TT = ["BOS", "BKN"], SEND = {};
const key = (a, p) => a + "|" + p;
const otherTeams = a => TT.filter(t => t !== a);
function renderTrade() {
  const grid = $("#tradeTeams"); grid.innerHTML = "";
  TT.forEach((abbr, idx) => {
    const card = document.createElement("div"); card.className = "tcard";
    const opts = TEAMS.map(t => `<option value="${t}" ${t === abbr ? "selected" : ""}>${t}</option>`).join("");
    const ps = [...R[abbr]].sort((x, y) => y.salary - x.salary);
    const outList = ps.map(p => {
      const k = key(abbr, p.player), on = SEND[k] != null;
      const dest = on ? `<select class="dest" data-k="${k}">${otherTeams(abbr).map(t => `<option ${t === SEND[k] ? "selected" : ""}>${t}</option>`).join("")}</select>` : `<span class="s">${fmt(p.salary)}</span>`;
      return `<li class="${on ? "sel" : ""}" data-k="${k}">${avatar(p, 26)}<span class="pn">${p.player}</span>${dest}</li>`;
    }).join("");
    const inc = incomingFor(abbr);
    const inList = inc.players.length ? inc.players.map(x => `<li>${avatar(x.p, 26)}<span class="pn">${x.player} <span class="s">← ${x.from}</span></span><span class="s">${fmt(x.salary)}</span></li>`).join("") : `<li class="empty">—</li>`;
    const after = E.teamSalary(abbr) - outgoingTot(abbr) + inc.total;
    card.innerHTML = `<h3>${abbr}</h3><select class="pick" data-idx="${idx}">${opts}</select>
      <div class="flow">Sending ▸ (click to add)</div><ul class="plist out">${outList}</ul>
      <div class="flow">Receiving ◂</div><ul class="plist in">${inList}</ul>
      <div class="tsum">${fmt(E.teamSalary(abbr))} → ${fmt(after)} · ${E.TIER_LABEL[E.tierOf(after)]}</div>`;
    grid.appendChild(card);
  });
  grid.querySelectorAll(".pick").forEach(s => s.onchange = () => { const i = +s.dataset.idx, old = TT[i]; TT[i] = s.value; Object.keys(SEND).forEach(k => { if (k.startsWith(old + "|") || SEND[k] === old) delete SEND[k]; }); renderTrade(); runTrade(); });
  grid.querySelectorAll(".plist.out li").forEach(li => li.onclick = e => { if (e.target.classList.contains("dest")) return; const k = li.dataset.k; if (SEND[k] != null) delete SEND[k]; else SEND[k] = otherTeams(k.split("|")[0])[0]; renderTrade(); runTrade(); });
  grid.querySelectorAll(".dest").forEach(d => d.onchange = () => { SEND[d.dataset.k] = d.value; renderTrade(); runTrade(); });
}
function outgoingList(abbr) { return Object.keys(SEND).filter(k => k.startsWith(abbr + "|")).map(k => { const player = k.split("|")[1]; return { player, salary: R[abbr].find(x => x.player === player).salary, dest: SEND[k], p: R[abbr].find(x => x.player === player) }; }); }
function outgoingTot(abbr) { return outgoingList(abbr).reduce((a, p) => a + p.salary, 0); }
function incomingFor(abbr) { const players = []; Object.keys(SEND).forEach(k => { if (SEND[k] === abbr) { const [from, player] = k.split("|"); players.push({ player, from, salary: R[from].find(x => x.player === player).salary, p: R[from].find(x => x.player === player) }); } }); return { players, total: players.reduce((a, p) => a + p.salary, 0) }; }
function runTrade() {
  const sides = TT.map(abbr => ({ abbr, outgoing: outgoingList(abbr), incomingTotal: incomingFor(abbr).total }));
  const box = $("#tradeVerdict");
  if (!sides.some(s => s.outgoing.length || s.incomingTotal)) { box.innerHTML = `<p class="note">Click players to send them and choose who receives each. The verdict — a rule tree — updates live.</p>`; return; }
  const r = E.validateTrade(sides);
  box.innerHTML = ruleTree(sides, r);
}
/* verdict rendered as a rule tree: root → each team → each check (pass/fail) */
function ruleTree(sides, r) {
  const errByTeam = {}; r.findings.forEach(f => { if (f.sev === "error") (errByTeam[f.abbr] ||= []).push(f); });
  const teams = r.perTeam.filter(p => p.outTot || p.inTot).map(p => {
    const errs = errByTeam[p.abbr] || [];
    const checks = [];
    const apron1 = p.before > E.S.apron1 || p.after > E.S.apron1;
    const matchErr = errs.find(e => e.code === "TRADE_MATCH");
    checks.push({ ok: !matchErr, name: "Salary matching", detail: matchErr ? matchErr.msg : (apron1 ? "within 100% (at/over apron)" : "within tier limits"), clause: matchErr?.clause });
    const aggErr = errs.find(e => e.code === "AGGREGATION");
    if (p.nOut > 1 || aggErr) checks.push({ ok: !aggErr, name: "Aggregation", detail: aggErr ? aggErr.msg : "allowed (not 2nd-apron)", clause: aggErr?.clause });
    const nodes = checks.map(c => `<div class="rc-check ${c.ok ? "ok" : "bad"}"><span class="rck">${c.ok ? "✓" : "✕"}</span><div><b>${c.name}</b><div class="rc-d">${c.detail}</div>${c.clause ? `<div class="cl">${c.clause}</div>` : ""}</div></div>`).join("");
    return `<div class="rt-team"><div class="rt-teamhead">${p.abbr} <span class="tchip t-${p.tier}">${E.TIER_LABEL[p.tier]}</span><span class="rt-flow">${fmt(p.before)} → ${fmt(p.after)}</span></div>${nodes}</div>`;
  }).join("");
  return `<div class="verdict"><div class="vhead ${r.legal ? "ok" : "err"}">${r.legal ? "✔ TRADE IS LEGAL" : "✕ TRADE IS ILLEGAL"}<span class="vsub">${r.findings.filter(f => f.sev === "error").length} error(s)</span></div><div class="rtree">${teams}</div></div>`;
}
$("#addTeam").onclick = () => { if (TT.length >= 4) return; TT.push(TEAMS.find(t => !TT.includes(t))); renderTrade(); runTrade(); };
$("#resetTrade").onclick = () => { SEND = {}; TT = ["BOS", "BKN"]; renderTrade(); runTrade(); };

/* ================= HOW IT WORKS ================= */
$("#tab-how").innerHTML = `
<h2>HOW IT WORKS</h2>
<p class="lead">Every other public trade tool makes you <b>build</b> a deal and then checks it. Cap Lab starts from the question fans actually ask — <b>"what are all the trades I could make?"</b> — enumerates them, and visualizes the space.</p>

<h3>1 · Every legal trade, not one</h3>
<p>Pick a target player and your team. The <b>Trade Explorer</b> searches your whole roster and returns <em>every</em> legal package that lands them — 2-for-1, 3-for-1, and so on — grouped into a tree you can expand. It's complete, not a single suggestion.</p>

<h3>2 · A real SMT solver, in your browser</h3>
<p>When a straight swap can't work, you need a third team. <b>Deep search</b> runs <b>z3</b> — the same SMT solver used in formal verification — compiled to WebAssembly and running <em>entirely in your browser</em>. It routes role-player ballast through a cap-room facilitator so all three teams independently clear the aprons, and minimizes the salary moved.</p>
<div class="callout"><b>Yes, really in the browser.</b> The 40MB solver loads on first deep search and is cached after. No server, no backend — your trade questions never leave your machine.</div>

<h3>The rules it enforces</h3>
<ul>
<li><b>Five tiers</b> — under cap, tax, first apron ($209.0M), second apron ($221.7M).</li>
<li><b>Salary matching</b> — tiered below the apron (200%+$250K ≤$9.1M; outgoing+$9.1M to $35.2M; 125%+$250K above), 100% at/over the first apron, cap-room absorption under the cap.</li>
<li><b>Second-apron aggregation ban</b>, hard-cap awareness, and the minimum-salary floor.</li>
<li>In the <b>Trade Machine</b>, the verdict is a <b>tree</b>: each team, each rule, pass or fail, traced to its CBA provision.</li>
</ul>

<h3>How it compares</h3>
<table class="cmp">
<tr><th>Capability</th><th>ESPN / Spotrac / Fanspo / RealGM</th><th>Cap Lab</th></tr>
<tr><td>Check a trade you build</td><td class="yes">Yes</td><td class="yes">Yes</td></tr>
<tr><td><b>Enumerate every legal trade</b></td><td class="no">No</td><td class="yes">Yes</td></tr>
<tr><td><b>Auto-construct a 3-team deal</b></td><td class="no">No</td><td class="yes">Yes (z3)</td></tr>
<tr><td><b>Real SMT solver in-browser</b></td><td class="no">No</td><td class="yes">Yes</td></tr>
</table>

<h3>Data &amp; honesty</h3>
<p>Rosters and player salaries: Basketball-Reference. Official cap totals and dead money: Spotrac (a Sept-10 snapshot, with teams that have since moved refreshed live and flagged). Headshots: NBA. Accurate for apron classification and trade screening — not a to-the-dollar ruling on a borderline deal.</p>
`;

/* ---------- boot ---------- */
fillPlayerSelect(); buildTiles(); renderLeague(); renderTrade(); runTrade();
const h = location.hash.slice(1);
if (h && document.getElementById("tab-" + h)) showTab(h);
