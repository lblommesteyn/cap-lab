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

/* ================= TRADE EXPLORER (multi-target) ================= */
let TARGETS = [];   // [{team, player, salary, id}]
const targetKey = (t) => t.team + "|" + t.player;

function buildExplorer() {
  $("#xTeam").innerHTML = TEAMS.map(t => `<option value="${t}">${t} · ${fmt(E.teamSalary(t))}</option>`).join("");
  $("#xTeam").value = "BKN";
  $("#xTeam").onchange = () => { TARGETS = TARGETS.filter(t => t.team !== $("#xTeam").value); renderTargetPicker(); };
  renderTargetPicker();
  // seed with a real star (top-salary player not on the acquiring team)
  const seedTeam = TEAMS.find(t => t !== $("#xTeam").value);
  const seedTop = [...R[seedTeam]].sort((a, b) => b.salary - a.salary)[0];
  if (seedTop) addTarget(seedTeam + "|" + seedTop.player);
}
function renderTargetPicker() {
  const acq = $("#xTeam").value;
  const chosen = new Set(TARGETS.map(targetKey));
  const opts = TEAMS.filter(a => a !== acq).map(a => {
    const ps = [...R[a]].sort((x, y) => y.salary - x.salary)
      .filter(p => !chosen.has(a + "|" + p.player))
      .map(p => `<option value="${a}|${p.player}">${p.player} — ${fmtM(p.salary)}</option>`).join("");
    return ps ? `<optgroup label="${a}">${ps}</optgroup>` : "";
  }).join("");
  const chips = TARGETS.map((t, i) => `<span class="tgt-chip">${avatar(t, 24)}<span>${t.player}</span>
    <span class="s">${t.team} · ${fmtM(t.salary)}</span><button data-i="${i}" title="remove">×</button></span>`).join("");
  $("#xpWrap").innerHTML = `<div class="tgt-chips">${chips || '<span class="note" style="margin:0">Add one or more players to acquire…</span>'}</div>
    <select id="xAdd"><option value="">+ add a target player…</option>${opts}</select>`;
  $("#xAdd").onchange = (e) => { if (e.target.value) addTarget(e.target.value); };
  $("#xpWrap").querySelectorAll(".tgt-chip button").forEach(b => b.onclick = () => { TARGETS.splice(+b.dataset.i, 1); renderTargetPicker(); });
}
function addTarget(ref) {
  const { team, p } = playerById(ref);
  if (!p || team === $("#xTeam").value) return;
  if (!TARGETS.some(t => targetKey(t) === ref)) TARGETS.push({ team, player: p.player, salary: p.salary, id: p.id });
  renderTargetPicker();
}
$("#xRun").onclick = runExplorer;

function runExplorer() {
  const acq = $("#xTeam").value, box = $("#xResult");
  if (!TARGETS.length) { box.innerHTML = `<p class="note">Add at least one target player above.</p>`; return; }
  const t0 = performance.now();
  const res = E.enumerateAcquire(acq, TARGETS, 4);
  const ms = (performance.now() - t0).toFixed(0);
  if (res.error) { box.innerHTML = `<p class="note">${res.error}</p>`; return; }

  const tchips = TARGETS.map(t => `<span class="pchip">${avatar(t, 22)}<span>${t.player}</span><b>${fmtM(t.salary)}</b></span>`).join("");
  const srcTxt = res.sources.length > 1 ? `${res.sources.length} teams · ${res.sources.join(", ")}` : res.sources[0];
  const head = `<div class="xhead"><div class="xh-target"><div>
      <div class="xh-name" style="font-size:18px;margin-bottom:6px">${acq} acquires</div>
      <div class="tl-pkg">${tchips}</div>
      <div class="xh-sub" style="margin-top:7px">from ${srcTxt} · ${fmt(res.totalIn)} incoming</div></div></div>
    <div class="xh-count"><div class="num">${res.trades.length}</div><div class="lbl">legal packages (≤4 out)</div></div>
    <div class="xh-z3"><button id="z3btn" class="btn">⚙ Deep search with z3 →</button><div class="note" style="margin-top:6px">z3 finds the optimal package · solved in your browser</div></div></div>`;

  if (!res.trades.length) {
    box.innerHTML = head + `<div class="xempty">No legal package in ≤4 players. ${res.sources.length === 1 ? "That's often when a third team is needed — try the z3 deep search." : "Try fewer targets or a different team."}</div><div id="z3out"></div>`;
  } else {
    box.innerHTML = head + `<p class="note">enumerated in ${ms} ms · grouped as a tree · click a branch to expand</p>` + renderTree(acq, res) + `<div id="z3out"></div>`;
    wireTree();
  }
  const synthTarget = { player: TARGETS.map(t => t.player).join(" + "), salary: res.totalIn, id: TARGETS[0].id };
  $("#z3btn").onclick = () => runZ3(acq, res.sources[0], synthTarget, res.trades[0], res.trades.length);
}

/* trade tree: root = targets → groups by #players out → leaf packages (with routing) */
function renderTree(acq, res) {
  const byK = {};
  res.trades.forEach(t => { const k = t.outgoing.length; (byK[k] ||= []).push(t); });
  const label = (k) => k === 1 ? "Send 1 player" : `Send ${k} players`;
  const groups = Object.keys(byK).map(Number).sort((a, b) => a - b).map((k, gi) => {
    const list = byK[k];
    const leaves = list.slice(0, 24).map(t => {
      const dest = {};
      Object.entries(t.routing).forEach(([tm, ps]) => ps.forEach(p => dest[p.player] = tm));
      const chips = t.outgoing.map(p => `<span class="pchip">${avatar(p, 22)}<span>${p.player}</span><b>${fmtM(p.salary)}</b>${t.multi ? `<span class="arrow">→ ${dest[p.player]}</span>` : ""}</span>`).join("");
      const after = E.teamSalary(acq) - t.outTot + res.totalIn, tier = E.tierOf(after);
      return `<div class="tleaf"><div class="tl-pkg">${chips}</div><div class="tl-meta">out ${fmt(t.outTot)} · ${acq} → <span class="tchip t-${tier}">${E.TIER_LABEL[tier]}</span></div></div>`;
    }).join("");
    const more = list.length > 24 ? `<div class="tmore">+ ${list.length - 24} more</div>` : "";
    return `<div class="tgroup ${gi === 0 ? "open" : ""}"><div class="tglabel"><span class="tcaret">▸</span> ${label(k)} <span class="tgcount">${list.length}</span></div><div class="tleaves">${leaves}${more}</div></div>`;
  }).join("");
  const rootChips = TARGETS.map(t => `<span class="pchip">${avatar(t, 24)}<span>${t.player}</span></span>`).join("");
  return `<div class="tree"><div class="troot"><div class="tl-pkg">${rootChips}</div><div class="note" style="margin:0">→ ${acq} · ${res.trades.length} ways</div></div><div class="tbranches">${groups}</div></div>`;
}
function wireTree() {
  document.querySelectorAll(".tgroup .tglabel").forEach(l => l.onclick = () => l.parentNode.classList.toggle("open"));
}

/* z3 deep search */
async function runZ3(acq, from, target, enumBest, enumCount) {
  const out = $("#z3out"); const btn = $("#z3btn");
  btn.disabled = true; btn.textContent = "solving…";
  out.innerHTML = `<div class="z3box"><div class="z3status" id="z3status">starting z3…</div></div>`;
  const status = (m) => { const s = $("#z3status"); if (s) s.textContent = m; };
  const chip = (p) => `<span class="pchip">${avatar(p, 22)}<span>${p.player}</span><b>${fmtM(p.salary)}</b></span>`;
  const sum = (a) => a.reduce((x, p) => x + p.salary, 0);
  try {
    const mod = await import("./trader.js?v=" + (window.APP_V || "0"));
    const t0 = performance.now();
    const opt = await mod.solveOptimal(acq, target, status);
    const ms = (performance.now() - t0).toFixed(0);
    let html = "";
    if (opt.feasible) {
      // z3 models the acquiring side; re-verify every side with the same engine the tree uses
      const route = E.routePackage(acq, TARGETS, opt.outgoing);
      if (route) {
        const k = opt.outgoing.length;
        const vs = enumBest
          ? (enumBest.outgoing.length === k ? `agrees with the enumerator's best (${k} player${k > 1 ? "s" : ""})` : `enumerator's best uses ${enumBest.outgoing.length}`)
          : `no package of ≤4 players exists — z3 searched the full roster`;
        html += `<div class="tree z3tree"><div class="troot z3root">z3 · smallest legal package
          <span class="tgcount" style="margin-left:8px">${ms} ms</span></div>
          <div class="tleaves" style="display:flex;padding-top:12px"><div class="tleaf">
            <div class="tl-pkg">${opt.outgoing.map(chip).join("")}</div>
            <div class="tl-meta">out ${fmt(opt.outTot)} · ${acq} → <span class="tchip t-${opt.tier}">${E.TIER_LABEL[opt.tier]}</span> · ${vs} · verified for every team</div>
          </div></div></div>`;
      } else {
        html += `<div class="z3box">z3's smallest package for ${acq} (${opt.outgoing.map((p) => p.player).join(", ")}) works on ${acq}'s side but not for the team(s) sending the player — the solver here only models the acquiring side. ${enumBest ? "The first leaf in the tree above is the smallest package that is legal for every team." : ""}</div>`;
      }
    }
    // 3-team search only when no 2-team deal exists (otherwise a facilitator isn't needed)
    if (!enumCount && TARGETS.length === 1) {
      try {
        const three = await mod.solve3Team(acq, from, target, status);
        if (three.found) {
          const ok = E.validateTrade([
            { abbr: acq, outgoing: three.toBList.concat(three.toCList), incomingTotal: target.salary },
            { abbr: from, outgoing: [{ salary: target.salary }], incomingTotal: sum(three.toBList) },
            { abbr: three.via, outgoing: [], incomingTotal: sum(three.toCList) }]).legal;
          if (ok) html += `<div class="tree z3tree"><div class="troot z3root">z3 · 3-team deal via ${three.via}</div>
            <div class="tleaves" style="display:flex;padding-top:12px">
              <div class="tleaf"><div class="tl-head">${acq} sends to ${from}</div><div class="tl-pkg">${three.toBList.map(chip).join("") || "<i>—</i>"}</div></div>
              <div class="tleaf"><div class="tl-head">${acq} sends to ${three.via} (cap room absorbs it)</div><div class="tl-pkg">${three.toCList.map(chip).join("") || "<i>—</i>"}</div></div>
              <div class="tleaf"><div class="tl-head">${acq} receives</div><div class="tl-pkg">${chip(target)}</div>
              <div class="tl-meta">no two-team package works; this three-team route does · verified for all three teams</div></div>
            </div></div>`;
        }
      } catch (_) { /* 3-team search is best-effort */ }
    }
    out.innerHTML = html || `<div class="z3box">z3 found no legal package for ${acq}.</div>`;
  } catch (e) {
    out.innerHTML = `<div class="z3box err">${e.message === "not-isolated"
      ? "z3 needs cross-origin isolation (reload once, then retry — Chrome/Edge)."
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
function matchFixes(p) {
  const apron1 = p.before > E.S.apron1 || p.after > E.S.apron1;
  const allowed = apron1 ? p.outTot : E.matchingCap(p.outTot);
  const shortfall = p.inTot - allowed;
  if (shortfall <= 0) return [];
  const needOut = apron1 ? p.inTot : E.minOutgoingFor(p.inTot);
  const extra = Math.max(0, needOut - p.outTot);
  const fixes = [`Take in about <b>${fmt(shortfall)}</b> less (swap a smaller incoming contract).`];
  if (!apron1) fixes.push(`Send more out — to match ${fmt(p.inTot)} you need to send ≥ <b>${fmt(needOut)}</b> (about ${fmt(extra)} more).`);
  else fixes.push(`At/over the first apron you can't take back more than you send — send at least <b>${fmt(p.inTot)}</b> out.`);
  fixes.push(`Add a third team with cap room to absorb about <b>${fmt(shortfall)}</b> of the incoming.`);
  return fixes;
}
function aggFixes(p) {
  return [`${p.abbr} is over the second apron and can't combine ${p.nOut} salaries — send a <b>single</b> contract that matches instead.`,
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
<p>Each team is reduced to one number — its <b>cap salary</b> for apron purposes:</p>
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
<div class="dcap">The tiered bound: 200%+$250K up to $9.1M out · outgoing+$9.1M to $35.2M · 125%+$250K above. Hard caps, roster limits and trade restrictions are <b>not</b> modeled yet — see Limitations.</div>
</div>
<p>When a check fails, Cap Lab inverts it: the shortfall <code>in − allowed</code> tells you exactly how much less to take in, how much more to send, or how much a third team must absorb — that's the “how to make it legal” box in the Trade Machine.</p>

<h3>Enumerating every trade</h3>
<div class="diagram"><div class="pipeline">
  <div class="pbox"><div class="pt">your roster</div><div class="pd">C(n, ≤4) subsets</div></div><div class="parrow">→</div>
  <div class="pbox"><div class="pt">filter</div><div class="pd">every side legal?</div></div><div class="parrow">→</div>
  <div class="pbox"><div class="pt">route</div><div class="pd">assign to source teams</div></div><div class="parrow">→</div>
  <div class="pbox"><div class="pt">rank &amp; group</div><div class="pd">by players sent</div></div><div class="parrow">→</div>
  <div class="pbox accent"><div class="pt">trade tree</div><div class="pd">the whole space</div></div>
</div><div class="dcap">Bounded subset search — complete up to 4 players out, which covers essentially all real trades. ~30ms for a single target.</div></div>

<h3>The solver: z3, in WebAssembly</h3>
<p><b>Deep search</b> builds the same constraints as a satisfiability-modulo-theories problem and hands it to <b>z3</b> — the solver used in program verification — compiled to WebAssembly (v5.5). It <code>minimize()</code>s the number of players sent across your <em>whole</em> roster (the enumerator stops at 4), and every result is re-checked against every team before it's shown. In practice it usually agrees with the first leaf of the tree; its real value is searching past 4 players and — when no two-team deal exists — routing a three-team one.</p>
<div class="diagram"><div class="pipeline">
  <div class="pbox"><div class="pt">booleans</div><div class="pd">send player i?</div></div><div class="parrow">→</div>
  <div class="pbox"><div class="pt">real-arith constraints</div><div class="pd">matching · aprons · aggregation</div></div><div class="parrow">→</div>
  <div class="pbox ink"><div class="pt">z3 Optimize</div><div class="pd">40MB WASM · worker threads</div></div><div class="parrow">→</div>
  <div class="pbox accent"><div class="pt">optimal package</div><div class="pd">SAT model</div></div>
</div><div class="dcap">z3's pthreads need cross-origin isolation, which GitHub Pages can't set directly — a service worker injects COEP (credentialless, so NBA headshots still load). Chrome/Edge.</div></div>

<h3>How it compares</h3>
<table class="cmp">
<tr><th>Capability</th><th>ESPN / Spotrac / Fanspo / RealGM</th><th>Cap Lab</th></tr>
<tr><td>Check a trade you build</td><td class="yes">Yes</td><td class="yes">Yes</td></tr>
<tr><td><b>Enumerate every legal trade</b></td><td class="no">No</td><td class="yes">Yes</td></tr>
<tr><td><b>Tell you how to fix an illegal trade</b></td><td class="no">No</td><td class="yes">Yes</td></tr>
<tr><td><b>Real SMT solver in-browser</b></td><td class="no">No</td><td class="yes">Yes</td></tr>
</table>

<h3>Limitations</h3>
<ul>
<li><b>Hard caps aren't enforced.</b> Spotrac lists CHA, DET and SAC as hard-capped at the 1st apron; a trade that pushes them past $209.0M will show as legal here.</li>
<li><b>Trade restrictions aren't modeled</b> — players signed this off-season can't be traded until Dec 15, no-trade clauses, recently-acquired rules.</li>
<li><b>No roster limits, trade exceptions, cash, picks or sign-and-trades.</b> Teams can end a search above 15 players.</li>
<li><b>Data is a snapshot.</b> Rosters from Basketball-Reference (Dec 2026); 26 teams' cap totals from a Sept-10 Spotrac snapshot, four refreshed live.</li>
<li><b>The enumerator stops at 4 players out</b>, and ranks only by players and salary — not by player value, so many results are legal but implausible.</li>
<li>Headshots are missing for ~60 players (mostly 2026 rookies). z3 needs Chrome or Edge.</li>
</ul>

<h3>Data &amp; honesty</h3>
<p>Rosters &amp; salaries: Basketball-Reference. Official cap totals &amp; dead money: Spotrac (a Sept-10 snapshot; teams that have since moved are refreshed live and flagged). Headshots: NBA. Cap salary is contracts + dead money — accurate for apron classification and trade screening, <b>not</b> a to-the-dollar ruling on a borderline deal.</p>
`;

/* ---------- boot ---------- */
buildExplorer(); buildTiles(); renderLeague(); renderTrade(); runTrade();
const h = location.hash.slice(1);
if (h && document.getElementById("tab-" + h)) showTab(h);
