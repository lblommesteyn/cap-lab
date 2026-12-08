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
  window.capTrack && capTrack("tab_view", { tab: name });
  scrollTo(0, 0);
}
tabs.forEach(b => b.onclick = () => showTab(b.dataset.tab));
addEventListener("hashchange", () => { const h = location.hash.slice(1); if (document.getElementById("tab-" + h)) showTab(h); });

const REAL_TODAY = E.today();
const ASOF = [["2026-12-15", "Dec 15"], ["2027-01-15", "Jan 15"], ["2027-02-11", "Feb 11 · deadline"]].filter(([d]) => d > REAL_TODAY);
function renderTopbar() {
  $("#topbar").innerHTML = `<span class="chip">Season ${E.S.name}</span>
    <span>Cap <b style="color:var(--text)">${fmtM(E.S.cap)}</b></span>
    <span>Tax ${fmtM(E.S.tax)}</span>
    <span>1st apron ${fmtM(E.S.apron1)}</span>
    <span>2nd apron ${fmtM(E.S.apron2)}</span>
    <label class="asof">Trade rules as of <select id="asOf"><option value="">today (${E.niceDate(REAL_TODAY)})</option>${ASOF.map(([d, l]) => `<option value="${d}" ${window.CAP_TODAY === d ? "selected" : ""}>${l}</option>`).join("")}</select></label>`;
  $("#asOf").onchange = (e) => setAsOf(e.target.value);
}
function setAsOf(d) {
  window.CAP_TODAY = d || null;
  renderTopbar(); renderTargetPicker(); renderOptions(); renderLeague(); renderTrade(); runTrade(); rerunIfShown();
}
renderTopbar();

/* ================= TRADE EXPLORER ================= */
let TARGETS = [];                                  // [{team, player, salary, id, v}]
const XOPT = { sort: "fair", maxOut: 4, protect: [] };
const targetKey = (t) => t.team + "|" + t.player;
const fmtW = (x) => (x > 0.005 ? "+" : x < -0.005 ? "−" : "±") + Math.abs(x).toFixed(1) + "W";
const pW = (p) => (typeof p.v === "number" ? E.valOf(p).toFixed(1) + "W" : "no rating");
function restrictBadge(team, player) {
  const r = E.restrictionFor(team, player);
  if (!r) return "";
  return `<span class="rbadge" title="${r.why}">${r.kind === "ban" ? "tradable " + E.niceDate(r.until) : "no aggregation until " + E.niceDate(r.until)}</span>`;
}
const dChip = (team, x) => `<span class="dchip ${x > 0.05 ? "up" : x < -0.05 ? "down" : ""}">${team} ${fmtW(x)}</span>`;
function realism(f) {
  if (f <= 0.5) return { cls: "ok", label: "balanced" };
  if (f <= 1.5) return { cls: "meh", label: "lopsided" };
  return { cls: "bad", label: "unrealistic" };
}

function buildExplorer() {
  $("#xTeam").innerHTML = TEAMS.map(t => `<option value="${t}">${t} · ${fmt(E.teamSalary(t))}</option>`).join("");
  $("#xTeam").value = "BKN";
  $("#xTeam").onchange = () => { TARGETS = TARGETS.filter(t => t.team !== $("#xTeam").value); XOPT.protect = []; renderTargetPicker(); renderOptions(); };
  renderTargetPicker(); renderOptions();
  const seedTeam = TEAMS.find(t => t !== $("#xTeam").value);
  const seedTop = [...R[seedTeam]].sort((a, b) => b.salary - a.salary)[0];
  if (seedTop) addTarget(seedTeam + "|" + seedTop.player);
}
function renderTargetPicker() {
  const acq = $("#xTeam").value;
  const chosen = new Set(TARGETS.map(targetKey));
  const opts = TEAMS.filter(a => a !== acq).map(a => {
    const ps = [...R[a]].sort((x, y) => y.salary - x.salary).filter(p => !chosen.has(a + "|" + p.player))
      .map(p => `<option value="${a}|${p.player}">${p.player} · ${fmtM(p.salary)} · ${pW(p)}${E.restrictionFor(a, p.player)?.kind === "ban" ? " · restricted" : ""}</option>`).join("");
    return ps ? `<optgroup label="${a}">${ps}</optgroup>` : "";
  }).join("");
  const chips = TARGETS.map((t, i) => `<span class="tgt-chip">${avatar(t, 24)}<span>${t.player}</span>
    <span class="s">${t.team} · ${fmtM(t.salary)} · ${pW(t)}</span>${restrictBadge(t.team, t.player)}<button data-i="${i}" title="remove">×</button></span>`).join("");
  $("#xpWrap").innerHTML = `<div class="tgt-chips">${chips || '<span class="note" style="margin:0">Add one or more players to acquire…</span>'}</div>
    <select id="xAdd"><option value="">+ add a target player…</option>${opts}</select>`;
  $("#xAdd").onchange = (e) => { if (e.target.value) addTarget(e.target.value); };
  $("#xpWrap").querySelectorAll(".tgt-chip button").forEach(b => b.onclick = () => { TARGETS.splice(+b.dataset.i, 1); renderTargetPicker(); });
}
function addTarget(ref) {
  const { team, p } = playerById(ref);
  if (!p || team === $("#xTeam").value) return;
  if (!TARGETS.some(t => targetKey(t) === ref)) TARGETS.push({ team, ...p });
  renderTargetPicker();
}
function renderOptions() {
  const acq = $("#xTeam").value;
  const protOpts = [...R[acq]].sort((a, b) => E.valOf(b) - E.valOf(a)).filter(p => !XOPT.protect.includes(p.player))
    .map(p => `<option value="${p.player}">${p.player} · ${pW(p)}</option>`).join("");
  const prot = XOPT.protect.map((n, i) => `<span class="mini-chip">${n}<button data-i="${i}">×</button></span>`).join("");
  $("#xOpts").innerHTML = `
    <label>Rank by <select id="xSort">
      <option value="fair">Most realistic (balanced value)</option><option value="gain">Best for ${acq}</option>
      <option value="players">Fewest players</option><option value="salary">Least salary</option></select></label>
    <label>Send at most <select id="xMax">${[1, 2, 3, 4].map(k => `<option ${k === XOPT.maxOut ? "selected" : ""}>${k}</option>`).join("")}</select> players</label>
    <label class="grow">Keep (never trade) ${prot}<select id="xProt"><option value="">+ protect a ${acq} player…</option>${protOpts}</select></label>`;
  $("#xSort").value = XOPT.sort;
  $("#xSort").onchange = e => { XOPT.sort = e.target.value; rerunIfShown(); };
  $("#xMax").onchange = e => { XOPT.maxOut = +e.target.value; rerunIfShown(); };
  $("#xProt").onchange = e => { if (e.target.value) { XOPT.protect.push(e.target.value); renderOptions(); rerunIfShown(); } };
  $("#xOpts").querySelectorAll(".mini-chip button").forEach(b => b.onclick = () => { XOPT.protect.splice(+b.dataset.i, 1); renderOptions(); rerunIfShown(); });
}
function rerunIfShown() { if ($("#xResult").innerHTML.trim()) runExplorer(); }
$("#xRun").onclick = runExplorer;

function runExplorer() {
  const acq = $("#xTeam").value, box = $("#xResult");
  if (!TARGETS.length) { box.innerHTML = `<p class="note">Add at least one target player above.</p>`; return; }
  const t0 = performance.now();
  const res = E.enumerateAcquire(acq, TARGETS, XOPT);
  const ms = (performance.now() - t0).toFixed(0);
  window.capTrack && capTrack("explorer_run", { acq, targets: TARGETS.map((t) => t.player).join(", "), deals: res.trades ? res.trades.length : 0, blocked: !!res.blocked });
  if (res.error) { box.innerHTML = `<p class="note">${res.error}</p>`; return; }
  if (res.blocked) {
    const latest = res.blocked.map(b => b.until).sort().pop();
    box.innerHTML = `<div class="card notice"><b>Not tradable yet.</b> ${res.blocked.map(b => `${b.player} can't be traded until <b>${E.niceDate(b.until)}</b> (${b.why}).`).join(" ")}
      <div style="margin-top:10px"><button class="btn" id="seeLater">Preview deals as of ${E.niceDate(latest)} →</button></div></div>`;
    $("#seeLater").onclick = () => setAsOf(latest);
    return;
  }
  const tchips = TARGETS.map(t => `<span class="pchip">${avatar(t, 22)}<span>${t.player}</span><b>${fmtM(t.salary)} · ${pW(t)}</b></span>`).join("");
  const srcTxt = res.sources.length > 1 ? `${res.sources.length} teams · ${res.sources.join(", ")}` : res.sources[0];
  const fairest = res.trades.reduce((m, t) => Math.min(m, t.fairness), Infinity);
  let verdict = "";
  if (res.trades.length) {
    const r = realism(fairest);
    const loser = res.trades.find(t => t.fairness === fairest);
    const worstTeam = Object.entries(loser.delta).sort((a, b) => a[1] - b[1])[0];
    verdict = r.cls === "ok"
      ? `<div class="verdict-line ok">A balanced deal exists. The fairest legal package is within ${fairest.toFixed(1)} wins for every team.</div>`
      : `<div class="verdict-line ${r.cls}">No balanced two-way deal: even the fairest legal package costs <b>${worstTeam[0]}</b> ${Math.abs(worstTeam[1]).toFixed(1)} wins this season. Try the deal builder below. Letting more teams in can spread the cost.</div>`;
  }
  const head = `<div class="xhead"><div class="xh-target"><div>
      <div class="xh-name" style="font-size:18px;margin-bottom:6px">${acq} acquires</div>
      <div class="tl-pkg">${tchips}</div>
      <div class="xh-sub" style="margin-top:7px">from ${srcTxt} · ${fmt(res.totalIn)} incoming · ${res.vIn.toFixed(1)} wins this season</div></div></div>
    <div class="xh-count"><div class="num">${res.trades.length}</div><div class="lbl">legal packages (≤${XOPT.maxOut} out)</div></div></div>`;
  const excl = res.excluded ? `<p class="note">${res.excluded} ${acq} player${res.excluded > 1 ? "s" : ""} left out. Protected or not tradable until a later date (see the <b>as of</b> control at the top).</p>` : "";
  if (!res.trades.length) {
    box.innerHTML = head + excl + `<div class="xempty">No legal package of ≤${XOPT.maxOut} players. A third team usually fixes this. Use the deal builder below.</div>` + builderPanel(acq);
  } else {
    const top = res.trades.slice(0, 5).map((t, i) => tradeCard(acq, res, t, i + 1)).join("");
    box.innerHTML = head + verdict + excl + `<div class="sub-h">Top 5 · ${sortLabel(XOPT.sort)} <span class="note" style="margin:0">enumerated in ${ms} ms</span></div><div class="top5">${top}</div>` +
      `<div class="sub-h">Every legal package</div>` + renderTree(acq, res) + builderPanel(acq);
    wireTree();
  }
  wireBuilder(acq);
}
function sortLabel(s) { return { fair: "most realistic", gain: "best for you", players: "fewest players", salary: "least salary" }[s]; }
function tradeCard(acq, res, t, rank) {
  const dest = {};
  Object.entries(t.routing).forEach(([tm, ps]) => ps.forEach(p => dest[p.player] = tm));
  const chips = t.outgoing.map(p => `<span class="pchip">${avatar(p, 22)}<span>${p.player}</span><b>${pW(p)}</b>${t.multi ? `<span class="arrow">→ ${dest[p.player]}</span>` : ""}</span>`).join("");
  const r = realism(t.fairness);
  return `<div class="tcard2"><div class="rank">#${rank}</div><div class="tc-body">
    <div class="tl-pkg">${chips}</div>
    <div class="tc-meta"><span class="real ${r.cls}">${r.label}</span>${Object.entries(t.delta).map(([k, x]) => dChip(k, x)).join("")}<span class="note" style="margin:0">out ${fmt(t.outTot)}</span></div></div></div>`;
}
function renderTree(acq, res) {
  const byK = {};
  res.trades.forEach(t => { (byK[t.outgoing.length] ||= []).push(t); });
  const groups = Object.keys(byK).map(Number).sort((a, b) => a - b).map((k, gi) => {
    const list = byK[k];
    const leaves = list.slice(0, 24).map(t => {
      const dest = {};
      Object.entries(t.routing).forEach(([tm, ps]) => ps.forEach(p => dest[p.player] = tm));
      const chips = t.outgoing.map(p => `<span class="pchip">${avatar(p, 22)}<span>${p.player}</span><b>${fmtM(p.salary)}</b>${t.multi ? `<span class="arrow">→ ${dest[p.player]}</span>` : ""}</span>`).join("");
      return `<div class="tleaf"><div class="tl-pkg">${chips}</div><div class="tl-meta">${Object.entries(t.delta).map(([kk, x]) => dChip(kk, x)).join("")} · out ${fmt(t.outTot)}</div></div>`;
    }).join("");
    const more = list.length > 24 ? `<div class="tmore">+ ${list.length - 24} more</div>` : "";
    return `<div class="tgroup ${gi === 0 ? "open" : ""}"><div class="tglabel"><span class="tcaret">▸</span> Send ${k} player${k > 1 ? "s" : ""} <span class="tgcount">${list.length}</span></div><div class="tleaves">${leaves}${more}</div></div>`;
  }).join("");
  const rootChips = TARGETS.map(t => `<span class="pchip">${avatar(t, 24)}<span>${t.player}</span></span>`).join("");
  return `<div class="tree"><div class="troot"><div class="tl-pkg">${rootChips}</div><div class="note" style="margin:0">→ ${acq} · ${res.trades.length} ways · each group sorted by ${sortLabel(XOPT.sort)}</div></div><div class="tbranches">${groups}</div></div>`;
}
function wireTree() {
  document.querySelectorAll(".tgroup .tglabel").forEach(l => l.onclick = () => l.parentNode.classList.toggle("open"));
}

/* ---------- deal builder (z3) ---------- */
function builderPanel(acq) {
  const sources = new Set(TARGETS.map(t => t.team));
  const room = TEAMS.filter(t => t !== acq && !sources.has(t)).sort((a, b) => E.teamSalary(a) - E.teamSalary(b));
  const opt = (sel) => `<option value="">--</option>` + room.map(t => `<option value="${t}" ${t === sel ? "selected" : ""}>${t} · ${fmtM(E.teamSalary(t))}</option>`).join("");
  return `<div class="card builder" id="builder">
    <div class="b-head"><h3>Deal builder</h3><span class="tag">z3</span></div>
    <p class="b-help">The list above only lets ${acq} send players. The deal builder lets players move <b>in every direction</b> between up to four teams (a search space of roughly |teams|<sup>players</sup>, far too big to enumerate) and asks z3 for the fairest legal deal. When none exists, z3 <b>proves</b> it.</p>
    <div class="b-row">
      <label>Goal <select id="bMode"><option value="fairest">Fairest possible deal</option><option value="best">Best for ${acq}, others lose at most…</option></select></label>
      <label id="bTauWrap" style="display:none"><input id="bTau" type="number" min="0" max="5" step="0.25" value="0.5"> wins</label>
      <label>Also involve <select id="bX1">${opt(room[0])}</select><select id="bX2">${opt("")}</select></label>
      <label>Max players moved <select id="bMoves">${[4, 6, 8, 10].map(k => `<option ${k === 8 ? "selected" : ""}>${k}</option>`).join("")}</select></label>
      <button class="btn primary" id="bRun">Build deal</button>
    </div>
    <ol class="trace" id="bTrace"></ol>
    <div id="bOut"></div>
  </div>`;
}
function wireBuilder(acq) {
  const mode = $("#bMode"); if (!mode) return;
  mode.onchange = () => { $("#bTauWrap").style.display = mode.value === "best" ? "" : "none"; };
  $("#bRun").onclick = () => runBuilder(acq);
}
async function runBuilder(acq) {
  const btn = $("#bRun"), trace = $("#bTrace"), out = $("#bOut");
  btn.disabled = true; btn.textContent = "solving…"; trace.innerHTML = ""; out.innerHTML = "";
  const step = (msg) => {
    const [q, st] = msg.split(" → ");
    trace.insertAdjacentHTML("beforeend", `<li class="${st || "info"}"><span class="st">${st || "…"}</span>${q}</li>`);
  };
  const extra = [$("#bX1").value, $("#bX2").value].filter(Boolean);
  const args = { acq, targets: TARGETS, extraTeams: [...new Set(extra)], mode: $("#bMode").value,
                 tau: +$("#bTau").value, maxMoves: +$("#bMoves").value, protect: XOPT.protect };
  const t0 = performance.now();
  try {
    const mod = await import("./trader.js?v=" + (window.APP_V || "0"));
    const res = await mod.buildDeal(args, step);
    const ms = ((performance.now() - t0) / 1000).toFixed(1);
    out.innerHTML = renderBuilt(res, ms);
    window.capTrack && capTrack("z3_build", { acq, teams: res.model.K.join(","), status: res.status, proven: !!res.proven, secs: +ms, page: "app" });
  } catch (e) {
    out.innerHTML = `<div class="z3box err">${e.message === "not-isolated"
      ? "z3 needs cross-origin isolation. Reload the page once and retry (Chrome or Edge)."
      : "Solver error: " + e.message}</div>`;
  }
  btn.disabled = false; btn.textContent = "Build deal";
}
function renderBuilt(res, secs) {
  const teamsTxt = res.model.K.join(", ");
  const smt = `<details class="smt"><summary>View the SMT-LIB problem z3 solved (${res.model.P.length} variables, ${(res.model.base.length / 1024).toFixed(0)} KB)</summary><pre>${res.model.base.replace(/[<>&]/g, c => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" }[c]))}</pre></details>`;
  if (res.status === "unsat") return `<div class="z3box"><b>Proven: no legal deal exists</b> between ${teamsTxt} within these limits. Try involving another team or allowing more players to move.</div>${smt}`;
  if (res.status !== "sat") return `<div class="z3box">The solver ran out of time without finding a deal (${secs}s). Try fewer teams or fewer players moved.</div>${smt}`;
  const moves = res.deal.moves, v = window.SMT.verifyDeal(moves, res.model.K);
  if (!v.legal) return `<div class="z3box err">z3 returned a deal the engine rejects. Not shown. (${v.findings.filter(f => f.sev === "error").map(f => f.msg).join(" ")})</div>${smt}`;
  const cols = res.model.K.filter(t => moves.some(m => m.from === t || m.to === t)).map(t => {
    const gets = moves.filter(m => m.to === t).map(m => m.p.ref), sends = moves.filter(m => m.from === t).map(m => m.p.ref);
    const list = (ps) => ps.map(p => `<div class="bp">${avatar(p, 26)}<span>${p.player}</span><b>${pW(p)}</b></div>`).join("") || `<div class="note" style="margin:0">--</div>`;
    const x = v.delta[t];
    return `<div class="bcol"><div class="bcol-h">${t} <span class="dchip ${x > 0.05 ? "up" : x < -0.05 ? "down" : ""}">${fmtW(x)}</span></div><div class="bl">receives</div>${list(gets)}<div class="bl">sends</div>${list(sends)}</div>`;
  }).join("");
  const proof = res.proven
    ? (res.bound === undefined ? `<span class="real ok">proven best</span> for you within your fairness limit`
      : res.bound === 0 ? `<span class="real ok">perfectly even</span> no team loses any wins`
      : res.floor === 0 ? `<span class="real ok">balanced</span> no team loses more than ${(res.bound / 100).toFixed(2)} wins`
      : `<span class="real ok">proven fairest</span> no legal deal keeps every team's loss under ${(res.floor / 100).toFixed(2)} wins; this one costs at most ${(res.bound / 100).toFixed(2)}`)
    : `<span class="real meh">best found in time</span> some solver steps timed out, so this isn't proven optimal`;
  return `<div class="built"><div class="built-h">${proof} · <span class="real ok">engine-verified legal</span> · ${secs}s</div><div class="bcols">${cols}</div></div>${smt}`;
}

/* ================= LEAGUE ================= */
const tierChip = t => `<span class="tierchip t-${t}">${E.TIER_LABEL[t]}</span>`;
const hcChip = a => { const l = E.hardCapLine(a); return l ? `<span class="hcchip" title="Hard-capped: salary may not exceed ${fmtM(l)} this season">hard cap · ${l === E.S.apron2 ? "2nd" : "1st"}</span>` : ""; };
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
    return `<div class="row" data-team="${r.a}"><div class="rank">${i + 1}</div><div class="abbr">${r.a}</div><div>${tierChip(r.tier)}${hcChip(r.a)}${flag}</div><div class="sal">${fmt(r.sal)}</div><div class="col-bar"><div class="bar"><i class="t-${r.tier}" style="width:${pct}%"></i></div></div><div class="td-mono col-dead">${r.dead ? fmt(r.dead) : "--"}</div><div class="roster"></div></div>`;
  }).join("");
  $("#leagueTable").innerHTML = `<div class="tbl">${head}${body}</div>`;
  document.querySelectorAll("#leagueTable .row[data-team]").forEach(row => row.onclick = () => toggleRoster(row));
}
function toggleRoster(row) {
  const open = row.classList.toggle("open"), box = $(".roster", row);
  if (open && !box.dataset.done) {
    const a = row.dataset.team, ps = [...R[a]].sort((x, y) => y.salary - x.salary);
    box.innerHTML = `<div class="rgrid">${ps.map(p => `<div class="rcard">${avatar(p, 40)}<div class="rc-n">${p.player}</div><div class="rc-s">${fmt(p.salary)} · ${pW(p)}</div>${restrictBadge(a, p.player)}</div>`).join("")}</div>`;
    box.dataset.done = "1";
  }
}
$("#sortPills").addEventListener("click", e => { if (e.target.tagName !== "BUTTON") return; $("#sortPills .on").classList.remove("on"); e.target.classList.add("on"); sortKey = e.target.dataset.sort; renderLeague(); });
$("#leagueNote").innerHTML = `Cap salary = official (contracts + dead money, two-ways out), Spotrac-derived. A “hard cap” chip means the team may not exceed that apron this season. Teams whose live roster shifted >$8M since the snapshot show their live sum.`;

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
      return `<li class="${on ? "sel" : ""}" data-k="${k}">${avatar(p, 26)}<span class="pn">${p.player} <span class="pv">${pW(p)}</span>${restrictBadge(abbr, p.player)}</span>${dest}</li>`;
    }).join("");
    const inc = incomingFor(abbr);
    const inList = inc.players.length ? inc.players.map(x => `<li>${avatar(x.p, 26)}<span class="pn">${x.player} <span class="s">← ${x.from}</span></span><span class="s">${fmt(x.salary)}</span></li>`).join("") : `<li class="empty">--</li>`;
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
  if (!sides.some(s => s.outgoing.length || s.incomingTotal)) { box.innerHTML = `<p class="note">Click players to send them and choose who receives each. The verdict is a rule tree and updates live.</p>`; return; }
  const r = E.validateTrade(sides);
  box.innerHTML = ruleTree(sides, r);
}
/* verdict rendered as a rule tree: root → each team → each check (pass/fail) */
function matchFixes(p) {
  const apron1 = p.before > E.S.apron1 || p.after > E.S.apron1;
  const allowed = apron1 ? p.outTot : E.matchingCap(p.outTot);
  const shortfall = p.inTot - allowed;
  if (shortfall <= 0) return [];
  const needOut = apron1 ? p.inTot : E.minOutgoingFor(p.inTot);
  const extra = Math.max(0, needOut - p.outTot);
  const fixes = [`Take in about <b>${fmt(shortfall)}</b> less (swap a smaller incoming contract).`];
  if (!apron1) fixes.push(`Send more out. To match ${fmt(p.inTot)} you need to send ≥ <b>${fmt(needOut)}</b> (about ${fmt(extra)} more).`);
  else fixes.push(`At/over the first apron you can't take back more than you send. Send at least <b>${fmt(p.inTot)}</b> out.`);
  fixes.push(`Add a third team with cap room to absorb about <b>${fmt(shortfall)}</b> of the incoming.`);
  return fixes;
}
function aggFixes(p) {
  return [`${p.abbr} is over the second apron and can't combine ${p.nOut} salaries. Send a <b>single</b> contract that matches instead.`,
    `Or route the deal through a third team so ${p.abbr} only sends one player.`,
    `Or get ${p.abbr} under the second apron first.`];
}
function ruleTree(sides, r) {
  const errByTeam = {}; r.findings.forEach(f => { if (f.sev === "error") (errByTeam[f.abbr] ||= []).push(f); });
  const fixBlock = (fixes) => fixes.length ? `<div class="fixes"><div class="fixes-h">How to make it legal</div><ul>${fixes.map(x => `<li>${x}</li>`).join("")}</ul></div>` : "";
  const teams = r.perTeam.filter(p => p.outTot || p.inTot).map(p => {
    const errs = errByTeam[p.abbr] || [];
    const apron1 = p.before > E.S.apron1 || p.after > E.S.apron1;
    const checks = [];
    const matchErr = errs.find(e => e.code === "TRADE_MATCH");
    checks.push({ ok: !matchErr, name: "Salary matching", detail: matchErr ? matchErr.msg : (apron1 ? "within 100% (at/over apron)" : "within tier limits"), clause: matchErr?.clause, fixes: matchErr ? matchFixes(p) : [] });
    const aggErr = errs.find(e => e.code === "AGGREGATION");
    if (p.nOut > 1 || aggErr) checks.push({ ok: !aggErr, name: "Aggregation", detail: aggErr ? aggErr.msg : "allowed (not 2nd-apron)", clause: aggErr?.clause, fixes: aggErr ? aggFixes(p) : [] });
    const elig = errs.filter(e => e.code === "RESTRICTED" || e.code === "NO_AGG");
    if (p.nOut > 0) checks.push({ ok: !elig.length, name: "Trade eligibility",
      detail: elig.length ? elig.map(e => e.msg).join(" ") : "every outgoing player is eligible",
      clause: elig[0]?.clause, fixes: elig.flatMap(e => e.code === "RESTRICTED"
        ? [`Wait until <b>${E.niceDate(e.until)}</b>. Set “trade rules as of” at the top to preview it.`, `Or swap ${e.player} for an eligible player on a similar salary.`]
        : [`Send ${e.player} on his own, or wait until <b>${E.niceDate(e.until)}</b>.`]) });
    const hcErr = errs.find(e => e.code === "HARD_CAP"), line = E.hardCapLine(p.abbr);
    if (line) checks.push({ ok: !hcErr, name: "Hard cap", detail: hcErr ? hcErr.msg : `stays at or under ${fmtM(line)}`,
      clause: hcErr?.clause, fixes: hcErr ? [`Take in at least <b>${fmt(hcErr.over)}</b> less so ${p.abbr} stays at ${fmtM(line)}.`] : [] });
    const nodes = checks.map(c => `<div class="rc-check ${c.ok ? "ok" : "bad"}"><span class="rck">${c.ok ? "✓" : "✕"}</span><div style="flex:1"><b>${c.name}</b><div class="rc-d">${c.detail}</div>${c.clause ? `<div class="cl">${c.clause}</div>` : ""}${fixBlock(c.fixes || [])}</div></div>`).join("");
    return `<div class="rt-team"><div class="rt-teamhead">${p.abbr} <span class="tchip t-${p.tier}">${E.TIER_LABEL[p.tier]}</span><span class="rt-flow">${fmt(p.before)} → ${fmt(p.after)}</span></div>${nodes}</div>`;
  }).join("");
  return `<div class="verdict"><div class="vhead ${r.legal ? "ok" : "err"}">${r.legal ? "✔ TRADE IS LEGAL" : "✕ TRADE IS ILLEGAL"}<span class="vsub">${r.findings.filter(f => f.sev === "error").length} error(s)</span></div><div class="rtree">${teams}</div></div>`;
}
$("#addTeam").onclick = () => { if (TT.length >= 4) return; TT.push(TEAMS.find(t => !TT.includes(t))); renderTrade(); runTrade(); };
$("#resetTrade").onclick = () => { SEND = {}; TT = ["BOS", "BKN"]; renderTrade(); runTrade(); };

/* ================= HOW IT WORKS (technical) ================= */
$("#tab-how").innerHTML = `
<h1>How it works</h1>
<p class="lead">Cap Lab models the NBA Collective Bargaining Agreement as a set of formal constraints, then does three things over them: <b>enumerate</b> every legal trade, <b>validate</b> a trade you build (with each failing rule traced to its clause), and <b>solve</b> for an optimal trade with a real SMT solver. All client-side.</p>

<h3>System architecture</h3>
<div class="diagram"><div class="pipeline">
  <div class="pstack">
    <div class="pbox"><div class="pt">Basketball-Reference</div><div class="pd">rosters · per-player salaries</div></div>
    <div class="pbox"><div class="pt">Spotrac</div><div class="pd">official cap totals · dead money</div></div>
    <div class="pbox"><div class="pt">NBA CDN</div><div class="pd">headshots</div></div>
  </div>
  <div class="parrow">→</div>
  <div class="pbox accent"><div class="pt">data.js</div><div class="pd">inlined JSON · 30 teams, 466 players · no fetch</div></div>
  <div class="parrow">→</div>
  <div class="pbox ink"><div class="pt">engine.js</div><div class="pd">pure-JS cap model · a port of nba-cap-lint</div></div>
  <div class="parrow">→</div>
  <div class="pstack">
    <div class="pbox"><div class="pt">enumerate()</div><div class="pd">every legal package</div></div>
    <div class="pbox"><div class="pt">validate()</div><div class="pd">clause-traced verdict</div></div>
    <div class="pbox accent"><div class="pt">z3 (WASM)</div><div class="pd">SMT optimization</div></div>
  </div>
</div><div class="dcap">Fully static. The data and the solver run in your browser; nothing leaves the page.</div></div>

<h3>The cap model</h3>
<p>Each team is reduced to one number, its <b>cap salary</b> for apron purposes:</p>
<p style="text-align:center"><code class="k">cap&nbsp;salary = Σ active contracts + dead money &nbsp;(two-ways excluded)</code></p>
<p>That's why a waived player still on the books counts, and why the apron picture matches reality. The five tiers are thresholds on this number: under cap · luxury tax ($200.4M) · 1st apron ($209.0M) · 2nd apron ($221.7M).</p>

<h3>Trade legality as constraints</h3>
<p>For each team in a deal with outgoing <code>out</code> and incoming <code>in</code>, let <code>after = before − out + in</code>. The deal is legal for that team iff:</p>
<div class="diagram">
<svg viewBox="0 0 580 300" font-family="Inter" font-size="12.5">
  <defs><marker id="ah" markerWidth="9" markerHeight="9" refX="6.5" refY="3" orient="auto"><path d="M0 0l6 3-6 3z" fill="#9aa0ad"/></marker></defs>
  <g fill="#191c24">
  <rect x="190" y="12" width="200" height="34" rx="8" fill="#fff" stroke="#e7e9ef"/><text x="290" y="33" text-anchor="middle">after = before − out + in</text>
  <rect x="190" y="70" width="200" height="34" rx="8" fill="#eef3ff" stroke="#cfe0ff"/><text x="290" y="91" text-anchor="middle" fill="#2355d6">after ≤ cap ?</text>
  <rect x="430" y="70" width="140" height="34" rx="8" fill="#e8f7f0" stroke="#bfe6d4"/><text x="500" y="91" text-anchor="middle" fill="#17a673">cap-room absorb ✓</text>
  <rect x="190" y="128" width="200" height="34" rx="8" fill="#eef3ff" stroke="#cfe0ff"/><text x="290" y="149" text-anchor="middle" fill="#2355d6">at / over 1st apron ?</text>
  <rect x="430" y="128" width="140" height="34" rx="8" fill="#fff" stroke="#e7e9ef"/><text x="500" y="149" text-anchor="middle">in ≤ out&nbsp;&nbsp;(100%)</text>
  <rect x="190" y="186" width="200" height="34" rx="8" fill="#fff" stroke="#e7e9ef"/><text x="290" y="207" text-anchor="middle">in ≤ tiered(out)</text>
  <rect x="120" y="250" width="340" height="38" rx="8" fill="#fdecec" stroke="#f3c6c6"/><text x="290" y="267" text-anchor="middle" fill="#c0392b">over 2nd apron AND sends &gt; 1 player</text><text x="290" y="282" text-anchor="middle" fill="#c0392b" font-weight="600">→ aggregation ban ✗</text>
  </g>
  <g stroke="#9aa0ad" marker-end="url(#ah)" fill="none">
  <path d="M290 46v22"/><path d="M390 87h38" /><path d="M290 104v22"/><path d="M390 145h38"/><path d="M290 162v22"/>
  </g>
  <text x="400" y="83" fill="#9aa0ad" font-size="11">yes</text><text x="300" y="120" fill="#9aa0ad" font-size="11">no</text>
  <text x="400" y="141" fill="#9aa0ad" font-size="11">yes</text><text x="300" y="178" fill="#9aa0ad" font-size="11">no</text>
</svg>
<div class="dcap">The tiered bound: 200%+$250K up to $9.1M out · outgoing+$9.1M to $35.2M · 125%+$250K above. Trade eligibility dates and hard caps are checked as well. See below.</div>
</div>
<p>When a check fails, Cap Lab inverts it: the shortfall <code>in − allowed</code> tells you exactly how much less to take in, how much more to send, or how much a third team must absorb. That's the “how to make it legal” box in the Trade Machine.</p>

<h3>Trade rules beyond the cap</h3>
<p><b>Trade eligibility.</b> 118 players carry a date before which they can't be moved: free agents signed this off-season (Dec 15), Bird-rights re-signings with a 20%+ raise (Jan 15), extensions above the extend-and-trade limit, and late signings that can't move before the Feb 11 deadline. A few recently traded players can be moved but not <em>combined</em> with other salaries yet. The <b>trade rules as of</b> control at the top re-runs everything for a future date.</p>
<p><b>Hard caps.</b> 23 teams are hard-capped (18 at the 1st apron, 5 at the 2nd). Worth knowing: a trade can never push a team across the 1st apron while taking back more salary, because crossing it switches the team to 100% matching. So for trades the apron rules already enforce the hard cap; it mostly bites on free-agent signings. Cap Lab checks it anyway as a safety net.</p>

<h3>Player value</h3>
<p>Value comes from <b>DUNCAN</b>, a player-impact model, expressed as <b>wins above replacement for the rest of this season</b>, floored at zero (a team can always play a replacement-level player instead). A trade's realism is the largest win swing it hands any team: under 0.5 wins is <span class="real ok">balanced</span>, under 1.5 <span class="real meh">lopsided</span>, beyond that <span class="real bad">unrealistic</span>.</p>

<h3>Enumerating every trade</h3>
<div class="diagram"><div class="pipeline">
  <div class="pbox"><div class="pt">your roster</div><div class="pd">minus protected &amp; ineligible</div></div><div class="parrow">→</div>
  <div class="pbox"><div class="pt">C(n, ≤k) subsets</div><div class="pd">k = your max players out</div></div><div class="parrow">→</div>
  <div class="pbox"><div class="pt">every side legal?</div><div class="pd">matching · aprons · eligibility</div></div><div class="parrow">→</div>
  <div class="pbox"><div class="pt">route &amp; value</div><div class="pd">win swing per team</div></div><div class="parrow">→</div>
  <div class="pbox accent"><div class="pt">rank · tree</div><div class="pd">realistic first</div></div>
</div><div class="dcap">Complete up to 4 players out, in tens of milliseconds. Every result passes the same validator the Trade Machine uses.</div></div>

<h3>The deal builder: z3 over SMT-LIB</h3>
<p>Enumeration only lets <em>you</em> send players. The deal builder gives every tradable player on up to four teams a destination variable, so players can move in every direction. About |teams|<sup>players</sup> possibilities (4<sup>55</sup> for a four-team search), far too many to list. Cap Lab writes the problem as <b>SMT-LIB 2</b> text and hands it to <b>z3</b>, compiled to WebAssembly and running in your browser. You can open the exact problem under any result.</p>
<div class="diagram"><div class="pipeline">
  <div class="pbox"><div class="pt">d<sub>i</sub> ∈ teams</div><div class="pd">one per player</div></div><div class="parrow">→</div>
  <div class="pbox"><div class="pt">SMT-LIB constraints</div><div class="pd">per-team CBA rules · win swings</div></div><div class="parrow">→</div>
  <div class="pbox ink"><div class="pt">z3 · binary search</div><div class="pd">“can every team lose ≤ W wins?” (push/pop)</div></div><div class="parrow">→</div>
  <div class="pbox accent"><div class="pt">engine re-check</div><div class="pd">shown only if legal</div></div>
</div><div class="dcap">Each search step is a yes/no satisfiability question, which z3 answers far faster than one big optimisation. An “unsat” is a proof: no deal that fair exists. If a step times out, the result is labelled “best found”, never “optimal”.</div></div>

<h3>How it compares</h3>
<table class="cmp">
<tr><th>Capability</th><th>ESPN / Spotrac / Fanspo / RealGM</th><th>Cap Lab</th></tr>
<tr><td>Check a trade you build</td><td class="yes">Yes</td><td class="yes">Yes</td></tr>
<tr><td><b>Enumerate every legal trade</b></td><td class="no">No</td><td class="yes">Yes</td></tr>
<tr><td><b>Rank trades by player value</b></td><td class="no">No</td><td class="yes">Yes</td></tr>
<tr><td><b>Build multi-team deals, players moving every way</b></td><td class="no">No</td><td class="yes">Yes (z3)</td></tr>
<tr><td><b>Prove no fair deal exists</b></td><td class="no">No</td><td class="yes">Yes (z3)</td></tr>
<tr><td><b>Tell you how to fix an illegal trade</b></td><td class="no">No</td><td class="yes">Yes</td></tr>
</table>

<h3>Limitations</h3>
<ul>
<li><b>Value is this season's wins only.</b> No premium for stars, youth, contract length or playoff impact. That's why the builder can suggest trading an MVP for several useful role players. Treat “balanced” as “balanced for this season”.</li>
<li><b>No draft picks, cash, trade exceptions or sign-and-trades.</b> Real deals often balance value with picks; Cap Lab can't yet.</li>
<li><b>No roster limits.</b> A search can leave a team above 15 players.</li>
<li><b>No-trade clauses and player consent</b> aren't modeled (Hoops Rumors lists one explicit no-trade clause for 2026-27, Damian Lillard's).</li>
<li><b>Data is a snapshot.</b> Rosters from Basketball-Reference; cap totals from Spotrac (26 teams from a Sept 10 snapshot); restrictions from Hoops Rumors; hard caps from JJNBA (Dec 7), which disagrees with Hoops Rumors on CLE, MIL and NOP.</li>
<li>About 40 players have no DUNCAN rating yet (mostly injured all season); they count as zero wins. z3 needs Chrome or Edge.</li>
</ul>

<h3>Data &amp; honesty</h3>
<p>Player value: DUNCAN ratings from court-live (through ${window.DATA_META.value.through}). Rosters &amp; salaries: Basketball-Reference. Official cap totals &amp; dead money: Spotrac (a Sept-10 snapshot; teams that have since moved are refreshed live and flagged). Headshots: NBA. Cap salary is contracts + dead money. Accurate for apron classification and trade screening, <b>not</b> a to-the-dollar ruling on a borderline deal.</p>
`;

/* ---------- boot ---------- */
buildExplorer(); buildTiles(); renderLeague(); renderTrade(); runTrade();
const h = location.hash.slice(1);
if (h === "how") location.replace("how.html"); else if (h && document.getElementById("tab-" + h)) showTab(h); else showTab("league");
