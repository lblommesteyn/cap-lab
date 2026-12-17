/* Trade Solver: four UI variants over one shared query and the real engine + z3 builder. */
const E = window.ENG, R = window.ROSTERS, TEAMS = Object.keys(R).sort();
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

/* ---------------- shared query ---------------- */
let Q = JSON.parse(localStorage.getItem("sv-q") || "null") || { acq: "BKN", targets: ["ATL|Jalen Johnson"], maxOut: 4 };
const saveQ = () => localStorage.setItem("sv-q", JSON.stringify(Q));
const P = (key) => { const [t, n] = key.split("|"); const p = R[t].find((x) => x.player === n); return p && { team: t, ...p }; };
const targets = () => Q.targets.map(P).filter(Boolean);
const pW = (p) => (typeof p.v === "number" ? E.valOf(p).toFixed(1) + "W" : "--");
const fmtW = (x) => (x > 0.05 ? "+" : x < -0.05 ? "−" : "±") + Math.abs(x).toFixed(1) + "W";
const dW = (x) => `<span class="vdw ${x > 0.05 ? "up" : x < -0.05 ? "down" : ""}">${fmtW(x)}</span>`;
const real = (f) => (f <= 0.5 ? ["ok", "even"] : f <= 1.5 ? ["meh", "tilted"] : ["bad", "one-sided"]);
const realTag = (f, ps) => { const [c, l] = real(f); return `<span class="real ${c}" title="Biggest win swing for any team this season: ${f.toFixed(1)}W">${l}</span>${E.unratedTag(ps)}`; };
/* a deal that is legal on our payroll estimates but not at one end of a team's payroll range */
const _closeMemo = new WeakMap(), _stMemo = new Map();
/* the same tag for any share state: goals.js (sell, dump, under) and the z3 builder use it too */
const stTag = (st) => {
  const k = JSON.stringify(st);
  if (!_stMemo.has(k)) { let v = null; try { v = SHARE.verdict(st); } catch (e) {} _stMemo.set(k, v); }
  const v = _stMemo.get(k);
  if (!v) return "";
  if (v.close) return `<span class="real meh" title="Legal on our payroll numbers, but not at one end of a team's payroll range (our total and the published ones disagree, or unlikely incentives). Check before relying on it.">close call</span>`;
  if (v.status === "conditional") return `<span class="real cond" title="Legal, but only with another move: ${esc(v.needs.map((n) => n.what).join(" and "))} (roster limits)">needs a move</span>`;
  return "";
};
const closeTag = (t) => {
  if (!_closeMemo.has(t)) { let h = ""; try { h = stTag(stOf(t)); } catch (e) {} _closeMemo.set(t, h); }
  return _closeMemo.get(t);
};
const EVEN_NOTE = `<p class="even-note"><b>How to read these.</b> Every deal is legal under the CBA on our payroll numbers; <span class="real meh">close call</span> marks one that depends on a team's exact payroll. <span class="real ok">even</span> means no team gives up more than half a win of value <i>this season</i>. It does not mean a team would say yes: <span class="real ok">even</span> ignores age, contract length and draft picks, so check <b>why they might say no</b>. The grey <span class="my-lt">contract</span> figure is the separate long-term view: wins over each player's remaining contract, with a simple aging curve. A player at <b>0.0W</b> rates at or below replacement level this season; <b>--</b> means no value yet (no minutes this season), which the wins math counts as 0 and the deal flags. Click any player to keep him off the table.</p>`;

/* ---------------- keep list: players you say a team won't move ---------------- */
let KEEP = new Set(JSON.parse(localStorage.getItem("sv-keep") || "[]"));
let ALLOW_CORE = false;
const saveKeep = () => localStorage.setItem("sv-keep", JSON.stringify([...KEEP]));
function toggleKeep(key) { KEEP.has(key) ? KEEP.delete(key) : KEEP.add(key); saveKeep(); cache = null; if (typeof gCache !== "undefined") gCache = null; render(); }
const keepKey = (team, p) => team + "|" + p.player;
/* a player row that can be kept */
const prow = (p, team, size = 26, extra = "") => `<div class="zp kp" data-keep="${esc(keepKey(team, p))}" title="Click to keep ${esc(p.player)} with ${team}">${av(p, size)}<span>${esc(p.player)}${extra}<small class="cn">${E.contractNote(p)}${p.age ? " · age " + p.age : ""}</small></span><small>${E.fmtM(p.salary)} · ${pW(p)}</small><i class="kpi">keep</i></div>`;
function keepBar() {
  const list = [...KEEP];
  return `<div class="keepbar ${list.length ? "" : "empty"}"><span class="kb-l">Off the table</span>${list.length ? list.map((k) => `<button class="kb-chip" data-keep="${esc(k)}">${esc(k.split("|")[1])} <em>${k.split("|")[0]}</em> ×</button>`).join("") : `<span class="kb-none">nobody yet. Click a player in any result</span>`}
    <label class="kb-core"><input type="checkbox" id="allowCore" ${ALLOW_CORE ? "checked" : ""}> allow cornerstones (top picks, best players)</label></div>`;
}
function wireKeep(root) {
  root.querySelectorAll("[data-keep]").forEach((b) => (b.onclick = (e) => { e.stopPropagation(); toggleKeep(b.dataset.keep); }));
  const ac = $("#allowCore", root); if (ac) ac.onchange = () => { ALLOW_CORE = ac.checked; cache = null; if (typeof gCache !== "undefined") gCache = null; render(); };
}
/* why a team might say no. A young or core player only counts against a deal
   when the team gets back nobody at least as valuable this season and close in
   age (within 6 years): Dëmin for Jalen Johnson is a fair swap, not a red flag. */
function flagsFor(sides) {
  const lines = [];
  for (const { team, players, gets = [] } of sides) for (const p of players) {
    const k = E.keepReason(team, p);
    if (!k) continue;
    const offset = gets.some((q) => E.valOf(q) >= E.valOf(p) && (q.age ?? 99) <= (p.age ?? 0) + 6);
    if (offset) continue;
    const back = gets.length ? "gets back nobody as good who is close in age" : "gets no player back";
    lines.push(`<li><b>${team}</b> gives up ${esc(p.player)} (${esc(k.text)}) and ${back}.</li>`);
  }
  return lines.length ? `<div class="flags"><div class="flags-h">Why they might say no</div><ul>${lines.join("")}</ul></div>` : "";
}
const restr = (t, n) => E.restrictionFor(t, n);
function av(p, s = 28) {
  const url = E.headshot(p.id);
  return `<span class="av" style="width:${s}px;height:${s}px">${url ? `<img src="${url}" loading="lazy" alt="" onerror="this.remove()">` : `<span class="av-ini" style="display:flex">${E.initials(p.player)}</span>`}</span>`;
}
const faces = (ps, s = 26) => `<span class="faces">${ps.map((p) => av(p, s)).join("")}</span>`;
const names = (ps) => ps.map((p) => esc(p.player)).join(", ");

/* ---------------- session cache: an identical search is answered from memory ---------------- */
const MEMO = new Map();
function memo(key, fn) {
  const k = key + "|" + (window.CAP_TODAY || "");
  if (MEMO.has(k)) { const v = MEMO.get(k); MEMO.delete(k); MEMO.set(k, v); return v; }
  const v = fn();
  MEMO.set(k, v);
  if (MEMO.size > 40) MEMO.delete(MEMO.keys().next().value);
  return v;
}

/* ---------------- return filters: the players you'd take back ----------------
   Applied inside the searches (sell, dump, get under a line, and the z3 deal builder, where a
   filtered player can't be sent to you), not just to the results. Unknown age or position fails. */
let RF = JSON.parse(localStorage.getItem("sv-ret") || "null") || {};
const saveRF = () => localStorage.setItem("sv-ret", JSON.stringify(RF));
const retF = () => (E.retActive(RF) ? RF : null);
const RF_OPTS = [
  ["maxAge", [["", "any age"], [24, "age ≤ 24"], [27, "age ≤ 27"], [30, "age ≤ 30"], [33, "age ≤ 33"]]],
  ["minV", [["", "any value"], [0.5, "≥ 0.5W"], [1, "≥ 1W"], [2, "≥ 2W"], [3, "≥ 3W"]]],
  ["maxSal", [["", "any salary"], [5e6, "≤ $5M each"], [10e6, "≤ $10M each"], [20e6, "≤ $20M each"], [35e6, "≤ $35M each"]]],
  ["maxTot", [["", "any total"], [10e6, "≤ $10M total"], [20e6, "≤ $20M total"], [35e6, "≤ $35M total"], [50e6, "≤ $50M total"]]],
  ["maxYrs", [["", "any length"], [1, "expiring"], [2, "≤ 2 seasons"], [3, "≤ 3 seasons"]]],
  ["pos", [["", "any position"], ["G", "guards"], ["F", "forwards"], ["C", "centers"]]],
];
let zBusy = false;                                    // a z3 search is running: filters wait (changing one redraws the page)
const rfLock = (on) => { zBusy = on; document.querySelectorAll("select[data-rf], .rf-x").forEach((x) => (x.disabled = on)); };
function retBar(label = "Take back only") {
  const on = !!retF(), dis = zBusy ? "disabled" : "";
  return `<div class="rf ${on ? "on" : ""}" title="Players coming back to you must match every filter. Age and position unknown (position is from 2025-26 NBA stats) count as not matching."><span class="rf-l">${label}</span>${RF_OPTS.map(([k, opts]) =>
    `<select data-rf="${k}" ${dis} class="${RF[k] !== undefined && RF[k] !== "" ? "set" : ""}">${opts.map(([v, l]) => `<option value="${v}" ${String(RF[k] ?? "") === String(v) ? "selected" : ""}>${l}</option>`).join("")}</select>`).join("")}${on ? `<button class="rf-x" ${dis}>clear</button>` : ""}${RF.pos ? posGap() : ""}</div>`;
}
/* positions come from 2025-26 NBA stats: anyone who didn't play then (rookies, and veterans out all
   season) has none, and a position filter leaves them out. Say so on the page, with the biggest names. */
let _noPos = null;
function posGap() {
  _noPos = _noPos || TEAMS.flatMap((t) => R[t].filter((p) => !p.pos)).sort((a, b) => b.salary - a.salary);
  return _noPos.length ? `<span class="rf-n">${_noPos.length} players with no 2025-26 games have no listed position and are left out (${_noPos.slice(0, 3).map((p) => esc(p.player)).join(", ")}…).</span>` : "";
}
/* under results: say when the return filters narrowed them */
const rfNote = () => retF() ? `<p class="note">Only deals that match your return filters.</p>` : "";
function wireRF(root) {
  const upd = () => { saveRF(); if (typeof gCache !== "undefined") gCache = null; render(); window.capTrack && capTrack("return_filter", { ...RF }); };
  root.querySelectorAll("select[data-rf]").forEach((s) => (s.onchange = () => { const k = s.dataset.rf, v = s.value; RF[k] = v === "" ? "" : k === "pos" ? v : +v; upd(); }));
  root.querySelectorAll(".rf-x").forEach((b) => (b.onclick = () => { RF = {}; upd(); }));
}

/* one set of filters for a team's acquire deals: the Teams grid counts and the deals listed both use it */
const protectOf = (team) => [...KEEP].filter((k) => k.startsWith(team + "|")).map((k) => k.split("|")[1]);
const acqOpts = (team) => ({ maxOut: Q.maxOut, sort: "fair", protect: protectOf(team) });
let cache = null;
function solve() {
  const key = JSON.stringify(Q) + (window.CAP_TODAY || "") + [...KEEP].join();
  if (cache && cache.key === key) return cache.res;
  const res = memo("acq" + key, () => {
    const t0 = performance.now();
    const r = E.enumerateAcquire(Q.acq, targets(), acqOpts(Q.acq));
    r.ms = Math.round(performance.now() - t0);
    return r;
  });
  cache = { key, res };
  return res;
}
const destOf = (t) => { const d = {}; Object.entries(t.routing).forEach(([tm, ps]) => ps.forEach((p) => (d[p.player] = tm))); return d; };
const stOf = (t) => SHARE.fromSolver(Q.acq, targets(), t.routing);
/* long-term (contract) win change per team, shown next to this season's (multiyear.js) */
const _lt = new WeakMap();
function ltOf(t) {
  if (!window.MY) return null;
  if (!_lt.has(t)) _lt.set(t, MY.ltDeltas(Object.keys(t.delta).map((tm) => tm === Q.acq ? { team: tm, gets: targets(), sends: t.outgoing }
    : { team: tm, gets: t.routing[tm], from: Q.acq, sends: targets().filter((p) => p.team === tm) })));
  return _lt.get(t);
}
const lt = (t, tm) => { const d = ltOf(t); return d && tm in d ? MY.ltTag(d[tm], d.unrated && d.unrated[tm]) : ""; };
const otherWorst = (t) => Math.min(...Object.entries(t.delta).filter(([k]) => k !== Q.acq).map(([, v]) => v));

/* ---------------- shared search box (any player in the league) ---------------- */
const ALL_PLAYERS = TEAMS.flatMap((t) => R[t].map((p) => ({ team: t, ...p })));
function searchPlayers(q, exclude) { return window.FUZZ.search(q, ALL_PLAYERS, { limit: 8, exclude }); }
function wireSearch(root, onPick) {
  const q = $(".ssearch input", root), box = $(".ssearch .sdrop", root);
  if (!q) return;
  const draw = () => {
    const res = document.activeElement === q && q.value.trim().length >= 1 ? searchPlayers(q.value, new Set(Q.targets)) : [];
    box.innerHTML = res.length ? `<div class="bdrop">${res.map((p) => `<button data-pick="${esc(p.team + "|" + p.player)}">${av(p, 26)}<span>${esc(p.player)}</span><em>${p.team}</em><small>${E.fmtM(p.salary)} · ${pW(p)}</small>${restr(p.team, p.player) ? `<span class="vr">${restr(p.team, p.player).kind === "ban" ? "from " + E.niceDate(restr(p.team, p.player).until) : "alone"}</span>` : ""}</button>`).join("")}</div>` : "";
    box.querySelectorAll("[data-pick]").forEach((b) => (b.onmousedown = (e) => { e.preventDefault(); q.value = ""; onPick(b.dataset.pick); }));
  };
  q.oninput = draw; q.onfocus = draw; q.onblur = () => setTimeout(draw, 0);
  window.FUZZ.keys(q, () => box, (b) => b.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
}
const searchBox = (ph) => `<div class="ssearch"><input placeholder="${ph}" autocomplete="off"><div class="sdrop"></div></div>`;
function addTarget(key) {
  if (Q.targets.includes(key)) return;
  const [t] = key.split("|");
  if (t === Q.acq) Q.acq = TEAMS.find((x) => x !== t && !Q.targets.some((k) => k.startsWith(x + "|")));
  setTimeout(() => document.querySelector(".ssearch input")?.focus(), 0);   // keep typing the next name
  Q.targets.push(key); window.capTrack && capTrack("target_added", { player: key, goal: GOAL }); changed();
}
const rmTarget = (key) => { Q.targets = Q.targets.filter((k) => k !== key); changed(); };
const acqSel = (cls = "") => `<select class="acq ${cls}">${TEAMS.filter((t) => !Q.targets.some((k) => k.startsWith(t + "|"))).map((t) => `<option ${t === Q.acq ? "selected" : ""}>${t}</option>`).join("")}</select>`;
const maxSel = () => `<select class="maxo">${[1, 2, 3, 4].map((n) => `<option value="${n}" ${n === Q.maxOut ? "selected" : ""}>up to ${n} out</option>`).join("")}</select>`;
const tchips = () => targets().map((p) => `<span class="schip">${av(p, 24)}<span>${esc(p.player)}<small>${p.team} · ${E.fmtM(p.salary)} · ${pW(p)}</small></span><button class="x" data-rmt="${esc(p.team + "|" + p.player)}">×</button></span>`).join("");
function wireQuery(root) {
  root.querySelectorAll("select.acq").forEach((s) => (s.onchange = () => { Q.acq = s.value; changed(); }));
  root.querySelectorAll("select.maxo").forEach((s) => (s.onchange = () => { Q.maxOut = +s.value; changed(); }));
  root.querySelectorAll("[data-rmt]").forEach((b) => (b.onclick = () => rmTarget(b.dataset.rmt)));
  wireSearch(root, addTarget);
}
function blockedMsg(res) {
  return `<div class="sv-empty"><b>Not tradable yet.</b> ${res.blocked.map((b) => `${esc(b.player)} can be traded from ${E.niceDate(b.until)} (${esc(b.why)}).`).join(" ")}
    <button class="btn" data-asof="${res.blocked.map((b) => b.until).sort().pop()}">Show deals as of ${E.niceDate(res.blocked.map((b) => b.until).sort().pop())}</button></div>`;
}
function wireAsOf(root) { root.querySelectorAll("[data-asof]").forEach((b) => (b.onclick = () => { window.CAP_TODAY = b.dataset.asof; cache = null; render(); })); }

/* ---------------- shared z3 builder block ---------------- */
function builderBlock(res, compact) {
  const used = new Set([Q.acq, ...res.sources]);
  const pool = TEAMS.filter((t) => !used.has(t)).sort((a, b) => E.teamSalary(a) - E.teamSalary(b));
  return `<div class="zb ${compact ? "compact" : ""}">
    <div class="zb-h"><b>Bring in more teams</b><span class="tag">z3</span></div>
    <p>Players can move in every direction between up to four teams. z3 looks for the most even legal deal, then a few genuinely different alternatives. It leaves every team's cornerstones alone unless you allow them, and skips anyone you've taken off the table. Draft picks aren't part of its search.</p>
    ${retBar()}
    <div class="zb-row">Bring in <select class="zx">${pool.map((t, i) => `<option ${i === 0 ? "selected" : ""}>${t}</option>`).join("")}</select>
      <select class="zx"><option value="">and no one else</option>${pool.map((t) => `<option>${t}</option>`).join("")}</select>
      <button class="btn primary zgo">Build deal</button><button class="btn zstop" hidden>Cancel</button></div>
    <div class="zout"></div></div>`;
}
function wireBuilder(root) {
  root.querySelectorAll(".zb").forEach((zb) => {
    const go = $(".zgo", zb); if (!go) return;
    const stop = $(".zstop", zb);
    go.onclick = async () => {
      const out = $(".zout", zb), extra = [...zb.querySelectorAll(".zx")].map((s) => s.value).filter(Boolean);
      go.disabled = true; go.textContent = "Solving…"; rfLock(true);
      let mod = null;
      stop.hidden = false; stop.disabled = false;
      stop.onclick = () => { stop.disabled = true; mod && mod.cancel(); };
      out.innerHTML = `<ol class="ztrace"></ol>`;
      const tr = $(".ztrace", out);
      const step = (m) => { const [q, st] = m.split(" → "); tr.insertAdjacentHTML("beforeend", `<li class="${st || ""}"><b>${st || "…"}</b> ${esc(q)}</li>`); };
      const t0 = performance.now();
      try {
        mod = await import("./trader.js?v=" + (window.APP_V || "1"));
        const tk = new Set(Q.targets);
        const keep = [...KEEP, ...(ALLOW_CORE ? [] : TEAMS.filter((t) => t !== Q.acq).flatMap((t) => R[t].filter((p) => E.isCore(t, p)).map((p) => keepKey(t, p))))].filter((k) => !tk.has(k) && !k.startsWith(Q.acq + "|"));
        const protect = protectOf(Q.acq);
        const r = await mod.buildDeal({ acq: Q.acq, targets: targets(), extraTeams: [...new Set(extra)], mode: "fairest", maxMoves: 8, protect, keep, ret: retF() }, step);
        out.innerHTML = builtResult(r, ((performance.now() - t0) / 1000).toFixed(1), !!retF());
        window.capTrack && capTrack("z3_build", { acq: Q.acq, teams: r.model.K.join(","), status: r.status, proven: !!r.proven, options: 1 + (r.alts || []).length, page: "solver" });
        wireKeep(out);
      } catch (e) {
        out.innerHTML = e.message === "cancelled" ? `<div class="sv-empty">Search stopped.</div>` : `<div class="sv-empty">${e.message === "not-isolated" ? (/Twitter|FBAN|FBAV|Instagram|LinkedInApp|Snapchat|; wv\)/.test(navigator.userAgent) ? "The multi-team solver can't run inside this app's browser. Tap ··· and choose <b>Open in browser</b>; everything else here works as is." : "The multi-team solver needs one page reload to start. Use Safari, Chrome or Edge.") : "Solver error: " + esc(e.message)}</div>`;
      }
      go.disabled = false; go.textContent = "Build deal"; stop.hidden = true;
      if (!mod || !mod.running()) rfLock(false);
    };
  });
}
function builtResult(r, secs, filtered) {
  if (r.status === "unsat") return `<div class="sv-empty"><b>No deal found</b> between ${r.model.K.join(", ")} within 8 player moves, with the players you've kept off the table${filtered ? " and your return filters" : ""}. z3 proved it, on our payroll numbers (a team whose payroll is a range could differ).</div>`;
  if (r.status !== "sat") return `<div class="sv-empty">Ran out of time (${secs}s) without a deal. Try fewer teams.</div>`;
  const opts = [{ deal: r.deal, without: [] }, ...(r.alts || [])];
  // the deal's own worst loss (at most the search's bound): the claim "within X of the most even" uses it
  const worst = Math.min(r.bound, r.deal.worstAll), n = r.deal.moves.length;
  const few = r.movesProven && n > 1 ? ` ${n} players move, and z3 proved no deal with fewer keeps every team's loss within ${(r.bound / 100).toFixed(2)} wins.` : "";
  const head = r.proven
    ? `The most even legal deal with these teams, to within ${((worst - r.floor) / 100 + 0.01).toFixed(2)} wins: no team loses more than ${(worst / 100).toFixed(2)} wins this season, and z3 proved no deal keeps every team's loss under ${(r.floor / 100).toFixed(2)}.${few} The proof uses our payroll numbers and player values. Each option is re-checked by the rules engine, and tagged when it depends on a team's exact payroll or needs another move (a waiver or signing for roster limits).`
    : `The most even deal z3 found in time (the search didn't finish, so a more even one may exist).`;
  const cards = opts.map((o, i) => {
    const v = window.SMT.verifyDeal(o.deal.moves, r.model.K);
    if (!v.legal) {   // shouldn't happen: z3 and the engine encode the same rules. Say so instead of hiding it.
      window.capTrack && capTrack("z3_mismatch", { acq: Q.acq, codes: v.findings.filter((f) => f.sev === "error").map((f) => f.code).join(",") });
      return i ? "" : `<div class="sv-empty">z3 proposed a deal the rules engine rejects (${v.findings.filter((f) => f.sev === "error").map((f) => f.msg).join(" ")}). This is a bug; it has been logged.</div>`;
    }
    const mv = o.deal.moves;
    const cols = r.model.K.filter((t) => mv.some((m) => m.from === t || m.to === t)).map((t) => {
      const gets = mv.filter((m) => m.to === t);
      return `<div class="zcol"><div class="zcol-h"><b>${t} gets</b><span>${dW(v.delta[t])}${E.rangeTag(E.winsRange(gets.map((m) => m.p.ref), mv.filter((m) => m.from === t).map((m) => m.p.ref)))}</span></div>${gets.map((m) => prow(m.p.ref, m.from, 24, ` <em>from ${m.from}</em>`)).join("") || `<div class="of-none">nothing: ${t} only sends players</div>`}</div>`;
    }).join("");
    const gives = r.model.K.map((t) => ({ team: t, players: mv.filter((m) => m.from === t && !m.p.target).map((m) => m.p.ref), gets: mv.filter((m) => m.to === t).map((m) => m.p.ref) }));
    return `<div class="zopt"><div class="zopt-h"><b>${i === 0 ? "Option 1" : "Option " + (i + 1)}</b>${stTag(SHARE.fromMoves(r.model.K, mv))}${i ? `<small>a different deal that keeps ${esc(o.without[o.without.length - 1])} where he is</small>` : `<small>${head}</small>`}</div>
      <div class="zcols">${cols}</div>${flagsFor(gives)}<div class="shr-inline">${SHARE.button(SHARE.fromMoves(r.model.K, mv), "solver-z3")}</div></div>`;
  }).join("");
  return `<div class="zres"><div class="zres-h"><span class="real ok">every option legal under the trade rules</span>${filtered ? `<span class="real ok">matches your return filters</span>` : ""}<small>${r.cached ? "same search earlier this session" : secs + "s"}</small></div>${cards}</div>`;
}

/* ======================= A. RESULTS LIST =======================
   One sentence to ask the question, then a filterable ranked table. */
let aFilter = { k: 0, real: "" }, aOpen = -1;
function viewA() {
  const res = solve();
  const q = `<div class="aq"><span class="aq-w">Get</span><div class="aq-t">${tchips()}${searchBox(Q.targets.length ? "+ another player" : "Search any player…")}</div>
    <span class="aq-w">for</span>${acqSel("big")}<span class="aq-w">sending</span>${maxSel()}</div>`;
  if (res.blocked) return q + blockedMsg(res);
  if (!Q.targets.length) return q + `<div class="sv-empty">Pick a player to see every legal way to get him.</div>`;
  let rows = res.trades;
  const counts = [1, 2, 3, 4].map((n) => rows.filter((t) => t.outgoing.length === n).length);
  if (aFilter.k) rows = rows.filter((t) => t.outgoing.length === aFilter.k);
  if (aFilter.real) rows = rows.filter((t) => real(t.fairness)[0] === aFilter.real);
  const bal = res.trades.filter((t) => t.fairness <= 0.5).length;
  const head = `<div class="a-sum"><div><b class="big">${res.trades.length}</b> legal deals<small>${res.ms} ms · every combination of up to ${Q.maxOut} ${Q.acq} players checked</small></div>
    <div><b class="big ${bal ? "g" : "r"}">${bal}</b> even<small>no team gives up over half a win this season</small></div>
    <div><b class="big">${res.trades.length ? "±" + res.trades[0].fairness.toFixed(1) + "W" : "--"}</b> most even<small>smallest win swing any deal needs</small></div></div>
    <div class="a-filt"><button class="${!aFilter.k ? "on" : ""}" data-k="0">All</button>${counts.map((c, i) => c ? `<button class="${aFilter.k === i + 1 ? "on" : ""}" data-k="${i + 1}">${i + 1} out · ${c}</button>` : "").join("")}
      <span class="sep"></span>${[["", "Any"], ["ok", "Even"], ["meh", "Tilted"], ["bad", "One-sided"]].map(([c, l]) => `<button class="${aFilter.real === c ? "on" : ""}" data-r="${c}">${l}</button>`).join("")}</div>`;
  const trs = rows.slice(0, 60).map((t, i) => {
    const d = destOf(t), open = aOpen === i;
    return `<tr class="${open ? "open" : ""}" data-i="${i}"><td class="rk">${i + 1}</td><td class="pk">${faces(t.outgoing)}<span>${names(t.outgoing)}${t.multi ? `<small>${t.outgoing.map((p) => `${esc(p.player.split(" ").pop())} → ${d[p.player]}`).join(" · ")}</small>` : ""}</span></td>
      <td class="num" data-l="out">${E.fmtM(t.outTot)}</td>${Object.keys(t.delta).map((k) => `<td class="num" data-l="${k}">${dW(t.delta[k])}${lt(t, k)}</td>`).join("")}<td>${realTag(t.fairness, [...t.outgoing, ...targets()])}${closeTag(t)}</td></tr>
      ${open ? `<tr class="det"><td></td><td colspan="${3 + Object.keys(t.delta).length}">${detail(t, res)}</td></tr>` : ""}`;
  }).join("");
  const teamsH = res.trades[0] ? Object.keys(res.trades[0].delta).map((k) => `<th class="num">${k}</th>`).join("") : "";
  return q + head + (rows.length ? `<table class="a-t"><thead><tr><th>#</th><th>${Q.acq} sends</th><th class="num">Salary</th>${teamsH}<th>Realism</th></tr></thead><tbody>${trs}</tbody></table>
    ${rows.length > 60 ? `<p class="note">Showing the 60 most realistic of ${rows.length}.</p>` : ""}` : `<div class="sv-empty">No deals match these filters.</div>`) + builderBlock(res);
}
function detail(t, res) {
  const after = (tm) => E.teamSalary(tm) - (tm === Q.acq ? t.outTot : targets().filter((p) => p.team === tm).reduce((a, p) => a + p.salary, 0)) + (tm === Q.acq ? res.totalIn : t.routing[tm].reduce((a, p) => a + p.salary, 0));
  return `<div class="det-in">${Object.keys(t.delta).map((tm) => `<div><b>${tm}</b> payroll ${E.fmtM(E.teamSalary(tm))} → ${E.fmtM(after(tm))} <span class="vtier t-${E.tierOfTeam(tm, after(tm))}" title="${E.APRON_NOTE}">${E.TIER_LABEL[E.tierOfTeam(tm, after(tm))]}</span></div>`).join("")}
    <a class="btn" href="${esc(SHARE.link(stOf(t)))}">Open in the Trade Machine</a>${SHARE.button(stOf(t), "solver-list")}</div>
    <div class="det-p">${t.outgoing.map((p) => prow(p, Q.acq, 24)).join("")}</div>${flagsFor([{ team: Q.acq, players: t.outgoing, gets: targets() }])}${futureOf(t)}`;
}
/* next seasons' books for every team in the deal (multiyear.js) */
const futureOf = (t) => window.MY ? MY.tradeHTML(Object.keys(t.delta).map((tm) => tm === Q.acq ? { abbr: tm, outgoing: t.outgoing, incoming: targets() }
  : { abbr: tm, outgoing: targets().filter((p) => p.team === tm), incoming: t.routing[tm].map((p) => ({ team: Q.acq, ...p })) })) : "";
function wireA(root) {
  if (window.MY) MY.wirePicker(root, render);
  root.querySelectorAll(".a-filt [data-k]").forEach((b) => (b.onclick = () => { aFilter.k = +b.dataset.k; aOpen = -1; render(); }));
  root.querySelectorAll(".a-filt [data-r]").forEach((b) => (b.onclick = () => { aFilter.real = b.dataset.r; aOpen = -1; render(); }));
  root.querySelectorAll(".a-t tr[data-i]").forEach((r) => (r.onclick = () => { aOpen = aOpen === +r.dataset.i ? -1 : +r.dataset.i; render(); }));
}

/* ======================= B. TRADE MAP =======================
   Every legal deal is a dot. Left/right = who wins the trade, up = salary sent.
   The fair zone is the band in the middle. */
let bSel = 0;
function viewB() {
  const res = solve();
  const top = `<div class="bq">${tchips()}${searchBox("+ add a player")}<span class="aq-w">→</span>${acqSel()}${maxSel()}</div>`;
  if (res.blocked) return top + blockedMsg(res);
  if (!res.trades.length) return top + `<div class="sv-empty">No legal deals with these settings.</div>` + (Q.targets.length ? builderBlock(res) : "");
  const pw = Math.min(760, Math.max(300, (document.querySelector("#vroot")?.clientWidth || 760) - (innerWidth < 760 ? 20 : 360)));
  const W = pw, H = pw < 520 ? 300 : 420, pad = pw < 520 ? 46 : 60;
  const xs = res.trades.map((t) => t.delta[Q.acq]), ys = res.trades.map((t) => t.outTot);
  const xm = Math.max(1, ...xs.map(Math.abs)) * 1.12, y0 = 0, y1 = Math.max(...ys) * 1.08;
  const X = (v) => pad + ((v + xm) / (2 * xm)) * (W - 2 * pad), Y = (v) => H - pad - ((v - y0) / (y1 - y0)) * (H - 2 * pad);
  const col = { 1: "#2f6bff", 2: "#8b5cf6", 3: "#f06a2b", 4: "#17a673" };
  const dots = res.trades.map((t, i) => `<circle cx="${X(t.delta[Q.acq]).toFixed(1)}" cy="${Y(t.outTot).toFixed(1)}" r="${i === bSel ? 8 : 4.5}" fill="${col[t.outgoing.length]}" fill-opacity="${i === bSel ? 1 : 0.55}" stroke="${i === bSel ? "#191c24" : "none"}" stroke-width="2" data-i="${i}"/>`).join("");
  const ticks = [-xm, -xm / 2, 0, xm / 2, xm].map((v) => `<text x="${X(v)}" y="${H - pad + 18}" text-anchor="middle">${fmtW(v)}</text>`).join("");
  const yt = [0, y1 / 2, y1].map((v) => `<text x="${pad - 8}" y="${Y(v) + 4}" text-anchor="end">${E.fmtM(v)}</text><line x1="${pad}" x2="${W - pad}" y1="${Y(v)}" y2="${Y(v)}" class="grid"/>`).join("");
  const svg = `<svg class="map" viewBox="0 0 ${W} ${H}">
    <rect x="${X(-0.5)}" y="${pad}" width="${X(0.5) - X(-0.5)}" height="${H - 2 * pad}" class="fair"/>
    <text x="${X(0)}" y="${pad - 8}" text-anchor="middle" class="fl">balanced</text>
    ${yt}<line x1="${X(0)}" x2="${X(0)}" y1="${pad}" y2="${H - pad}" class="zero"/>${ticks}
    <text x="${pad}" y="${H - 6}" class="ax">← ${Q.acq} gives up value</text><text x="${W - pad}" y="${H - 6}" text-anchor="end" class="ax">${Q.acq} wins the trade →</text>
    <text x="14" y="${pad - 8}" class="ax">salary sent</text>${dots}</svg>`;
  const t = res.trades[Math.min(bSel, res.trades.length - 1)], d = destOf(t);
  const card = `<div class="bcard"><div class="bc-h">${realTag(t.fairness, [...t.outgoing, ...targets()])}${closeTag(t)}<small>deal ${bSel + 1} of ${res.trades.length}</small></div>
    <div class="bc-l">${Q.acq} sends</div>${t.outgoing.map((p) => prow(p, Q.acq, 30, t.multi ? ` <em>→ ${d[p.player]}</em>` : "")).join("")}
    <div class="bc-l">${Q.acq} gets</div>${targets().map((p) => `<div class="zp">${av(p, 30)}<span>${esc(p.player)}</span><small>${E.fmtM(p.salary)} · ${pW(p)}</small></div>`).join("")}
    <div class="bc-d">${Object.entries(t.delta).map(([k, v]) => `<span>${k} ${dW(v)}</span>`).join("")}</div>
    ${flagsFor([{ team: Q.acq, players: t.outgoing, gets: targets() }])}<div class="bc-nav"><button class="btn" data-step="-1">← prev</button><button class="btn" data-step="1">next fairest →</button>${SHARE.button(stOf(t), "solver-map")}</div></div>`;
  const legend = `<div class="blg">${[1, 2, 3, 4].filter((n) => res.trades.some((t) => t.outgoing.length === n)).map((n) => `<span><i style="background:${col[n]}"></i>${n} player${n > 1 ? "s" : ""} out</span>`).join("")}<span class="muted">${res.trades.length} legal deals · click any dot</span></div>`;
  return top + `<div class="bgrid"><div class="bplot">${svg}${legend}</div>${card}</div>` + builderBlock(res, true);
}
function wireB(root) {
  root.querySelectorAll(".map circle").forEach((c) => (c.onclick = () => { bSel = +c.dataset.i; render(); }));
  root.querySelectorAll("[data-step]").forEach((b) => (b.onclick = () => { const n = solve().trades.length; bSel = (bSel + +b.dataset.step + n) % n; render(); }));
}

/* ======================= C. INBOX =======================
   Compact list on the left, one deal in full on the right. */
let cSel = 0, cTab = "deal";
function viewC() {
  const res = solve();
  const side = `<div class="c-q">${tchips()}${searchBox("+ add a player")}<div class="c-q2">${acqSel()}${maxSel()}</div></div>`;
  if (res.blocked) return `<div class="cgrid"><aside class="clist">${side}</aside><section class="cdet">${blockedMsg(res)}</section></div>`;
  const list = res.trades.slice(0, 120).map((t, i) => `<button class="citem ${i === cSel && cTab === "deal" ? "on" : ""}" data-i="${i}">${faces(t.outgoing, 24)}<span class="ci-n">${names(t.outgoing)}<small>${E.fmtM(t.outTot)} · ${Q.acq} ${fmtW(t.delta[Q.acq])}</small></span><i class="rdot ${real(t.fairness)[0]}"></i></button>`).join("");
  let det = "";
  if (cTab === "z3" || !res.trades.length) det = builderBlock(res);
  else {
    const t = res.trades[Math.min(cSel, res.trades.length - 1)], d = destOf(t);
    const teamsIn = Object.keys(t.delta);
    det = `<div class="cd-h">${realTag(t.fairness, [...t.outgoing, ...targets()])}${closeTag(t)}<span class="muted">Deal ${cSel + 1} of ${res.trades.length}, ranked by fairness</span></div>
      <div class="cd-teams">${teamsIn.map((tm) => {
        const gets = tm === Q.acq ? targets() : t.routing[tm], sends = tm === Q.acq ? t.outgoing : targets().filter((p) => p.team === tm);
        const after = E.teamSalary(tm) + gets.reduce((a, p) => a + p.salary, 0) - sends.reduce((a, p) => a + p.salary, 0);
        return `<div class="cd-team"><div class="cd-th"><b>${tm}</b>${dW(t.delta[tm])}${lt(t, tm)}</div>
          <div class="bc-l">gets</div>${gets.map((p) => prow(p, tm === Q.acq ? p.team : Q.acq, 34)).join("")}
          <div class="cd-pay">Payroll ${E.fmtM(E.teamSalary(tm))} → <b>${E.fmtM(after)}</b> <span class="vtier t-${E.tierOfTeam(tm, after)}" title="${E.APRON_NOTE}">${E.TIER_LABEL[E.tierOfTeam(tm, after)]}</span></div></div>`;
      }).join("")}</div>
      ${t.multi ? `<p class="muted">Routing: ${t.outgoing.map((p) => `${esc(p.player)} → ${d[p.player]}`).join(" · ")}</p>` : ""}
      ${flagsFor([{ team: Q.acq, players: t.outgoing, gets: targets() }])}<div class="cd-why"><b>Why it's legal.</b> Each team's incoming salary is within its matching limit, nobody crosses an apron or hard cap they can't, and every player sent is eligible today.</div><div class="shr-inline">${SHARE.button(stOf(t), "solver-detail", "Share this deal")}<a class="btn" href="${esc(SHARE.link(stOf(t)))}">Open in the Trade Machine</a></div>${SHARE.futureTable(stOf(t))}`;
  }
  return `<div class="cgrid"><aside class="clist">${side}
      <div class="c-tabs"><button class="${cTab === "deal" ? "on" : ""}" data-tab="deal">${res.trades.length} deals</button><button class="${cTab === "z3" ? "on" : ""}" data-tab="z3">Multi-team (z3)</button></div>
      <div class="c-items">${list || `<div class="sv-empty">No legal deals.</div>`}</div></aside>
    <section class="cdet">${det}</section></div>`;
}
function wireC(root) {
  root.querySelectorAll(".citem").forEach((b) => (b.onclick = () => { cSel = +b.dataset.i; cTab = "deal"; render(); if (matchMedia("(max-width:760px)").matches) $(".cdet")?.scrollIntoView({ behavior: "smooth", block: "start" }); }));
  root.querySelectorAll(".c-tabs button").forEach((b) => (b.onclick = () => { cTab = b.dataset.tab; render(); }));
}

/* ======================= D. WHO CAN TRADE? =======================
   Start from the player. Every team gets a tile: can it make a legal deal,
   and how fair is the best one? Pick a tile to see its deals. */
let dGrid = null;
function viewD() {
  const tg = targets();
  const hero = tg.length ? `<div class="d-hero">${tg.map((p) => `<div class="d-pl">${av(p, 64)}<div><b>${esc(p.player)}</b><small>${p.team} · ${E.fmtM(p.salary)} · ${pW(p)} this season</small></div><button class="x" data-rmt="${esc(p.team + "|" + p.player)}">×</button></div>`).join("")}${searchBox("+ package another player")}</div>`
    : `<div class="d-hero">${searchBox("Who do you want to trade for?")}</div>`;
  if (!tg.length) return hero;
  const key = JSON.stringify(Q.targets) + Q.maxOut + (window.CAP_TODAY || "") + [...KEEP].join();
  if (!dGrid || dGrid.key !== key) { dGrid = { key, rows: MEMO.get("grid" + key) || null }; if (!dGrid.rows) setTimeout(computeGrid, 30); }
  const tiles = dGrid.rows ? dGrid.rows.map((r) => {
    const cls = r.blocked ? "blk" : !r.n ? "none" : real(r.fair)[0];
    return `<button class="d-tile ${cls} ${r.t === Q.acq ? "on" : ""}" data-t="${r.t}"><b>${r.t}</b>
      <span>${r.blocked ? "not yet" : r.n ? `${r.n} deal${r.n > 1 ? "s" : ""}` : "no deal"}</span><small>${r.n ? `<span class="me">most even </span>±${r.fair.toFixed(1)}W` : E.fmtM(E.teamSalary(r.t))}</small></button>`;
  }).join("") : `<div class="muted d-prog" style="padding:30px">Checking all ${TEAMS.length - 1} teams…</div>`;
  let pick = "";
  if (dGrid.rows && !Q.targets.some((k) => k.startsWith(Q.acq + "|"))) {
    const res = solve();
    pick = res.blocked ? blockedMsg(res) : `<div class="d-pick"><h3>${Q.acq}'s best options</h3><div class="d-cards">${res.trades.slice(0, 3).map((t, i) => {
      const d = destOf(t);
      return `<div class="d-card"><div class="d-rank">${["Most even", "2nd", "3rd"][i]}</div>${t.outgoing.map((p) => prow(p, Q.acq, 34, t.multi ? ` <em>→ ${d[p.player]}</em>` : "")).join("")}
        <div class="bc-d">${realTag(t.fairness, [...t.outgoing, ...targets()])}${closeTag(t)}${Object.entries(t.delta).map(([k, v]) => `<span>${k} ${dW(v)}${lt(t, k)}</span>`).join("")}</div>${flagsFor([{ team: Q.acq, players: t.outgoing, gets: targets() }])}<div class="shr-inline">${SHARE.button(stOf(t), "solver-teams")}</div></div>`;
    }).join("") || `<div class="sv-empty">No legal two-team deal for ${Q.acq}.</div>`}</div>${res.trades.length > 3 ? `<p class="note">+ ${res.trades.length - 3} more legal deals.</p>` : ""}${builderBlock(res, true)}</div>`;
  }
  const keyTxt = `<div class="d-key"><span><i class="ok"></i>an even deal exists</span><span><i class="meh"></i>best is tilted</span><span><i class="bad"></i>only one-sided</span><span><i class="none"></i>no legal deal</span></div>`;
  return hero + `<h3 class="d-h">Which teams can make a legal deal? <small>${maxSel()}</small></h3>${keyTxt}<div class="d-grid">${tiles}</div>` + pick;
}
function computeGrid() {
  const tg = targets(), src = new Set(tg.map((p) => p.team)), todo = TEAMS.filter((t) => !src.has(t)), rows = [], key = dGrid && dGrid.key;
  const step = () => {
    if (!dGrid || dGrid.key !== key) return;                  // query changed, abandon
    const t0 = performance.now();
    while (todo.length && performance.now() - t0 < 30) {      // ~30ms slices keep phones responsive
      const t = todo.shift(), r = E.enumerateAcquire(t, tg, acqOpts(t));
      rows.push({ t, n: r.trades.length, fair: r.trades[0]?.fairness ?? 99, blocked: !!r.blocked });
    }
    if (todo.length) { dGrid.progress = rows.length; requestAnimationFrame(step); if (V === "d" && GOAL === "get" && rows.length % 6 === 0) { const p = document.querySelector(".d-prog"); if (p) p.textContent = `Checking all ${TEAMS.length - src.size} teams… ${rows.length}`; } return; }
    rows.sort((a, b) => (b.n > 0) - (a.n > 0) || a.fair - b.fair || b.n - a.n);
    dGrid.rows = rows; MEMO.set("grid" + key, rows);
    if (V === "d" && GOAL === "get") render();
  };
  requestAnimationFrame(step);
}
function wireD(root) { root.querySelectorAll(".d-tile").forEach((b) => (b.onclick = () => { Q.acq = b.dataset.t; saveQ(); render(); $(".d-pick")?.scrollIntoView({ behavior: "smooth", block: "start" }); })); }

/* ---------------- shell ---------------- */
const VIEWS = {
  a: [viewA, wireA, "Every legal package, ranked by how even it is. Filter by size or evenness; tap a row for details."],
  b: [viewB, wireB, "Every legal deal as a dot: left to right is who wins the trade, height is the salary sent. Tap a dot."],
  c: [viewC, wireC, "One deal at a time, in full: what each team gets, payroll after, and why it is legal."],
  d: [viewD, wireD, "Pick a player. Every team gets a tile: can it make a legal deal for him, and how even is the best one?"],
};
let GOAL = (location.hash.match(/g=(get|sell|dump|under|plan)/) || [])[1] || "get";
const GOALS = [["get", "Get a player"], ["sell", "Sell a player"], ["dump", "Dump salary"], ["under", "Get under a line"], ["plan", "Plan"]];
let V = (location.hash.match(/v=([abcd])/) || [])[1] || "d";
function changed() { saveQ(); cache = null; aOpen = -1; bSel = 0; cSel = 0; render(); }
function render() {
  const root = $("#vroot"), isGet = GOAL === "get";
  const [view, wire, blurb] = isGet ? VIEWS[V] : GOAL_VIEWS[GOAL];
  root.className = "sv sv-" + (isGet ? V : GOAL);
  $("#vtabs").style.display = "none";   // view tabs live under the goal bar now
  const goalBar = `<div class="goalbar"><span>What are you trying to do?</span>${GOALS.map(([g, l]) => `<button class="${g === GOAL ? "on" : ""}" data-goal="${g}">${l}</button>`).join("")}</div>` +
    (isGet ? `<nav class="vtabs vtabs-in" id="vtabsIn" aria-label="View">${[["d", "Teams"], ["a", "List"], ["b", "Map"], ["c", "Detail"]].map(([v, l]) => `<button data-v="${v}" class="${v === V ? "on" : ""}">${l}</button>`).join("")}</nav>` : "");
  root.innerHTML = goalBar + keepBar() + view() + EVEN_NOTE + (window.CAP_TODAY ? `<p class="note">Rules shown as of ${E.niceDate(window.CAP_TODAY)}. <a href="#" id="asToday">Back to today</a></p>` : "");
  $("#vblurb").textContent = blurb;
  root.querySelectorAll("[data-goal]").forEach((b) => (b.onclick = () => { GOAL = b.dataset.goal; gCache = null; gOpen = {}; window.capTrack && capTrack("goal_switch", { goal: GOAL }); history.replaceState(null, "", GOAL === "get" ? "#v=" + V : "#g=" + GOAL); render(); }));
  if (isGet) wireQuery(root);
  root.querySelectorAll("#vtabsIn button").forEach((b) => (b.onclick = () => { V = b.dataset.v; window.capTrack && capTrack("variant_switch", { page: "solver", variant: V }); history.replaceState(null, "", "#v=" + V); render(); }));
  wireAsOf(root); wireBuilder(root); wireKeep(root); wireRF(root); wire && wire(root);
  const at = $("#asToday"); if (at) at.onclick = (e) => { e.preventDefault(); window.CAP_TODAY = null; cache = null; dGrid = null; render(); };
  document.querySelectorAll("#vtabs button").forEach((b) => b.classList.toggle("on", b.dataset.v === V));
}
document.querySelectorAll("#vtabs button").forEach((b) => (b.onclick = () => { V = b.dataset.v; window.capTrack && capTrack("variant_switch", { page: "solver", variant: V }); history.replaceState(null, "", "#v=" + V); render(); }));
addEventListener("hashchange", () => { const m = location.hash.match(/v=([abcd])/); if (m && m[1] !== V) { V = m[1]; render(); } });
/* first render happens in goals.js, which defines GOAL_VIEWS */
