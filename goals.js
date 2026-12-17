/* Trade goals beyond "get a player": sell, dump salary, get under a line.
   Shares helpers and state with solver-variants.js (loaded first). */
let G = JSON.parse(localStorage.getItem("sv-goal") || "null") || {
  sell: ["ATL|Jalen Johnson"], dump: ["ATL|CJ McCollum"], maxIn: 2, sort: "gain", tol: 0.5,
  team: "GSW", line: "tax", maxOut: 2,
};
let gCache = null, gOpen = {}, gPending = null;   // gPending: the "under" search scheduled to run
const saveG = () => localStorage.setItem("sv-goal", JSON.stringify(G));
const gChanged = () => { saveG(); gCache = null; gOpen = {}; render(); window.capTrack && capTrack("goal_query", { goal: GOAL, team: GOAL === "under" ? G.team : (G[GOAL] || [])[0], line: GOAL === "under" ? G.line : undefined }); };
const keepOf = () => [...KEEP];
/* the session cache key for a goal search: everything the search reads */
const gKey = (goal) => goal + JSON.stringify([G, [...KEEP], ALLOW_CORE, retF()]);
const money = (x) => (x >= 0 ? "" : "−") + E.fmtM(Math.abs(x));
const plusMoney = (x) => (x > 0 ? "+" : x < 0 ? "−" : "") + E.fmtM(Math.abs(x));

function playersOf(keys) { return keys.map(P).filter(Boolean); }
function pickerFor(listKey, ph) {
  const ps = playersOf(G[listKey]);
  return `<div class="aq-t">${ps.map((p) => `<span class="schip">${av(p, 24)}<span>${esc(p.player)}<small>${p.team} · ${E.fmtM(p.salary)} · ${E.contractNote(p)}</small></span><button class="x" data-grm="${esc(p.team + "|" + p.player)}">×</button></span>`).join("")}
    <div class="ssearch g-search"><input placeholder="${ps.length ? "+ add another " + ps[0].team + " player" : ph}" autocomplete="off"><div class="sdrop"></div></div></div>`;
}
function wirePicker(root, listKey) {
  root.querySelectorAll("[data-grm]").forEach((b) => (b.onclick = () => { G[listKey] = G[listKey].filter((k) => k !== b.dataset.grm); gChanged(); }));
  const q = $(".g-search input", root), box = $(".g-search .sdrop", root);
  if (!q) return;
  const team = G[listKey][0]?.split("|")[0];
  const draw = () => {
    let res = document.activeElement === q && q.value.trim().length >= 1 ? searchPlayers(q.value, new Set(G[listKey])) : [];
    if (team) res = res.filter((p) => p.team === team);   // a package comes from one team
    box.innerHTML = res.length ? `<div class="bdrop">${res.map((p) => `<button data-pick="${esc(p.team + "|" + p.player)}">${av(p, 26)}<span>${esc(p.player)}</span><em>${p.team}</em><small>${E.fmtM(p.salary)} · ${E.contractNote(p)}</small></button>`).join("")}</div>` : "";
    box.querySelectorAll("[data-pick]").forEach((b) => (b.onmousedown = (e) => { e.preventDefault(); G[listKey].push(b.dataset.pick); gChanged(); setTimeout(() => document.querySelector(".g-search input")?.focus(), 0); }));
  };
  q.oninput = draw; q.onfocus = draw; q.onblur = () => setTimeout(draw, 0);
  window.FUZZ.keys(q, () => box, (b) => b.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
}
const sel = (key, opts) => `<select data-g="${key}">${opts.map(([v, l]) => `<option value="${v}" ${String(G[key]) === String(v) ? "selected" : ""}>${l}</option>`).join("")}</select>`;
function wireSels(root) {
  root.querySelectorAll("select[data-g]").forEach((s) => (s.onchange = () => { const v = s.value; G[s.dataset.g] = isNaN(+v) || v === "" ? v : +v; gChanged(); }));
  root.querySelectorAll("[data-gopen]").forEach((b) => (b.onclick = () => { gOpen[b.dataset.gopen] = !gOpen[b.dataset.gopen]; render(); }));
}
const tolSel = () => sel("tol", [[0.25, "a quarter win"], [0.5, "half a win"], [1, "1 win"], [2, "2 wins"]]);
/* group offers by partner: best first, the rest behind "more" */
function byPartner(trades) {
  const m = new Map();
  for (const t of trades) { if (!m.has(t.partner)) m.set(t.partner, []); m.get(t.partner).push(t); }
  return [...m.values()];
}
const futureNote = (outs, ins) => {
  const d = outs.reduce((a, p) => a + E.owedTotal(p), 0) - ins.reduce((a, p) => a + E.owedTotal(p), 0);
  return Math.abs(d) < 5e5 ? "" : `<span class="fnote">${d > 0 ? "sheds" : "adds"} ${E.fmtM(Math.abs(d))} across all contract years</span>`;
};

/* a goal result as Trade Machine state, for sharing */
const sellSt = (team, outs, t) => {
  const send = {};
  outs.forEach((p) => (send[team + "|" + p.player] = t.partner));
  t.incoming.forEach((p) => (send[t.partner + "|" + p.player] = team));
  return { teams: [team, t.partner], send };
};
const underSt = (t) => {
  const send = {};
  t.legs.forEach((l) => { l.outgoing.forEach((p) => (send[G.team + "|" + p.player] = l.partner)); l.incoming.forEach((p) => (send[l.partner + "|" + p.player] = G.team)); });
  return { teams: [G.team, ...t.legs.map((l) => l.partner)], send };
};

/* ======================= SELL ======================= */
function viewSell() {
  const outs = playersOf(G.sell), team = outs[0]?.team;
  const q = `<div class="aq"><span class="aq-w">Sell</span>${pickerFor("sell", "Search a player you'd move…")}
    <span class="aq-w">for up to</span>${sel("maxIn", [[1, "1 player"], [2, "2 players"], [3, "3 players"]])}</div>
    <div class="g-opts">Rank by ${sel("sort", [["gain", "best for " + (team || "you")], ["star", "best single player back"], ["fair", "most even"], ["saved", "most salary shed"], ["young", "youngest back"], ["owed", "least money owed back"]])}
      <span>Partner gives up at most ${tolSel()} this season</span></div>${retBar()}`;
  if (!outs.length) return q + `<div class="sv-empty">Pick one or more players from the same team. Cap Lab checks every team in the league for what it could legally send back.</div>`;
  gCache = gCache || memo(gKey("sell"), () => E.enumerateSell(team, outs, { maxIn: G.maxIn, sort: G.sort, tol: G.tol, keep: keepOf(), allowCore: ALLOW_CORE, ret: retF() }));
  const res = gCache;
  if (res.blocked) return q + `<div class="sv-empty">${res.blocked.map((b) => `${esc(b.player)} ${b.kind === "ban" ? "can't be traded until" : "can't be packaged with others until"} ${E.niceDate(b.until)} (${esc(b.why)}).`).join(" ")}</div>`;
  const groups = byPartner(res.trades);
  const head = `<div class="a-sum"><div><b class="big">${groups.length}</b> teams<small>could legally take ${outs.length > 1 ? "them" : esc(outs[0].player)}</small></div>
    <div><b class="big">${res.trades.length}</b> offers<small>${res.checked.toLocaleString()} packages checked in total</small></div>
    <div><b class="big">${E.fmtM(res.outTot)}</b> outgoing<small>${outs.map((p) => E.contractNote(p)).join(" · ")}</small></div></div>`;
  const rows = groups.map((g) => offerCard(team, outs, g, "sell")).join("");
  return q + head + rfNote() + (rows || `<div class="sv-empty">No team can make a legal offer within these limits. Allow more players back or a bigger win swing${retF() ? ", or loosen your return filters" : ""}.</div>`);
}
function offerCard(team, outs, g, mode) {
  const best = g[0], more = g.slice(1), open = gOpen[best.partner];
  const line = (t, tag = stTag(sellSt(team, outs, t))) => `<div class="offer">
      <div class="of-in">${t.incoming.length ? t.incoming.map((p) => prow(p, t.partner, 30)).join("") : `<div class="of-none">nothing back: ${t.partner} absorbs the salary</div>`}</div>
      <div class="of-meta">${tag ? `<div class="of-tag">${tag}</div>` : ""}
        <div><label>${team}</label>${dW(t.delta[team])}</div>
        <div><label>${t.partner}</label>${dW(t.delta[t.partner])}</div>
        <div><label>${team} payroll</label><b>${plusMoney(-t.saved)}</b></div>
        ${t.taxSaved > 1e5 ? `<div><label>tax saved</label><b class="g">${E.fmtM(t.taxSaved)}</b></div>` : ""}
      </div>${futureNote(outs, t.incoming)}
      ${flagsFor([{ team: t.partner, players: t.incoming, gets: outs }])}<div class="shr-inline">${SHARE.button(sellSt(team, outs, t), "goal-" + mode)}</div></div>`;
  return `<div class="ocard"><div class="oc-h"><b>${best.partner}</b>${realTag(best.fairness, [...outs, ...best.incoming])}<small>${E.fmtM(E.teamSalary(best.partner))} payroll · ${E.TIER_LABEL[E.tierOfTeam(best.partner)]}</small></div>
    ${line(best)}${more.length ? (open ? more.map((t) => line(t)).join("") : "") + `<button class="more" data-gopen="${best.partner}">${open ? "fewer" : `${more.length} more ${best.partner} offer${more.length > 1 ? "s" : ""}`}</button>` : ""}</div>`;
}

/* ======================= DUMP ======================= */
function viewDump() {
  const outs = playersOf(G.dump), team = outs[0]?.team;
  const q = `<div class="aq"><span class="aq-w">Move off</span>${pickerFor("dump", "Search a contract you want gone…")}
    <span class="aq-w">taking back</span>${sel("maxIn", [[0, "nobody"], [1, "at most 1 player"], [2, "at most 2 players"]])}</div>
    <div class="g-opts"><span>Partner gives up at most ${tolSel()} this season</span></div>${retBar()}`;
  if (!outs.length) return q + `<div class="sv-empty">Pick the contract you want to move. Cap Lab finds every team that could legally take it, and what it would have to send back.</div>`;
  gCache = gCache || memo(gKey("dump"), () => E.enumerateSell(team, outs, { maxIn: G.maxIn, sort: "saved", allowEmpty: true, tol: G.tol, keep: keepOf(), allowCore: ALLOW_CORE, ret: retF() }));
  const res = gCache;
  if (res.blocked) return q + `<div class="sv-empty">${res.blocked.map((b) => `${esc(b.player)} can't be traded until ${E.niceDate(b.until)} (${esc(b.why)}).`).join(" ")}</div>`;
  const groups = byPartner(res.trades);
  const top = res.trades[0];
  const taxNow = E.teamTax(team, res.before);
  const head = `<div class="a-sum"><div><b class="big">${top ? E.fmtM(top.saved) : "--"}</b> most shed this season<small>${top ? "via " + top.partner : "no legal taker"}</small></div>
    <div><b class="big">${groups.length}</b> teams could take it<small>${res.trades.filter((t) => !t.incoming.length).length ? "some with nothing back" : "all must send salary back to match"}</small></div>
    <div><b class="big">${taxNow ? E.fmtM(taxNow) : "$0"}</b> ${team} tax bill now<small>estimate${E.isRepeater(team) ? ", repeater rates" : ""}; the real bill uses season-end payroll</small></div></div>
    <p class="caveat">Real salary dumps usually cost draft picks. The searches move players only (add picks in the Trade Machine), so read this as <b>who could legally absorb the contract</b>, not who would.</p>`;
  return q + head + rfNote() + (groups.map((g) => offerCard(team, outs, g, "dump")).join("") || `<div class="sv-empty">No team can legally take this contract within these limits${retF() ? ". Try loosening your return filters" : ""}.</div>`);
}

/* ======================= GET UNDER A LINE ======================= */
function viewUnder() {
  const teams = TEAMS.map((t) => [t, `${t} · ${E.fmtM(E.teamSalary(t))}`]);
  const q = `<div class="aq"><span class="aq-w">Get</span>${sel("team", teams)}<span class="aq-w">under</span>${sel("line", [["tax", "the tax"], ["apron1", "the 1st apron"], ["apron2", "the 2nd apron"], ["cap", "the cap"]])}
    <span class="aq-w">sending each partner up to</span>${sel("maxOut", [[1, "1 player"], [2, "2 players"], [3, "3 players"]])}</div>
    <div class="g-opts"><span>Partners give up at most ${tolSel()} this season</span></div>${retBar()}`;
  const key = gKey("under"), mk = key + "|" + (window.CAP_TODAY || "");
  const run = () => E.enumerateUnder(G.team, G.line, { maxOut: G.maxOut, maxIn: 1, tol: G.tol, keep: keepOf(), allowCore: ALLOW_CORE, ret: retF(),
    protect: keepOf().filter((k) => k.startsWith(G.team + "|")).map((k) => k.split("|")[1]) });
  if (!gCache && MEMO.has(mk)) gCache = memo(key, run);
  if (!gCache) {
    // the search can take seconds (3 players per partner, far over a line): paint a searching
    // state first, then run it once the browser has drawn that
    if (gPending !== mk) {
      gPending = mk;
      requestAnimationFrame(() => setTimeout(() => {
        if (gPending !== mk) return;
        const v = memo(key, run); gPending = null;
        if (GOAL === "under" && gKey("under") + "|" + (window.CAP_TODAY || "") === mk) { gCache = v; render(); }
      }, 0));
    }
    return q + `<div class="sv-empty">Searching ${G.team}'s trades${G.maxOut >= 3 ? " (3 players per partner can take a few seconds)" : ""}…</div>`;
  }
  const u = gCache, lineName = E.LINE_LABEL[G.line];
  if (u.already) return q + `<div class="sv-empty">${G.team} is already under ${lineName}: ${E.fmtM(u.before)} against ${E.fmtM(u.L)}.</div>`;
  const taxNow = E.teamTax(G.team, E.teamSalary(G.team));   // tax is on Team Salary (u.before is apron salary for apron lines)
  const head = `<div class="a-sum"><div><b class="big r">${E.fmtM(u.need)}</b> over ${lineName}<small>${/apron/.test(G.line) ? "apron salary " : ""}${E.fmtM(u.before)} against ${E.fmtM(u.L)}</small></div>
    <div><b class="big">${taxNow ? E.fmtM(taxNow) : "$0"}</b> tax bill now<small>estimate${E.isRepeater(G.team) ? ", repeater rates" : ""}</small></div>
    <div><b class="big">${u.trades.length}${u.more ? "+" : ""}</b> ways under<small>${u.more ? `the ${u.trades.length} cheapest in wins given up; there are more` : "cheapest found first, in wins given up"}</small></div></div>
    <p class="caveat">Almost no team has cap room in December, so a partner has to send salary back to match, and one partner can only absorb about $9–10M. Bigger cuts need two partners: a three-team deal. ${G.team}'s cornerstones stay put unless you allow them.</p>`;
  if (!u.trades.length) {
    const c = u.closest;
    return q + head + rfNote() + `<div class="sv-empty"><b>No legal deal gets ${G.team} under ${lineName} with these limits${retF() ? " and your return filters" : ""}.</b> ${!c ? "" : c.after <= u.L + 0.5 && c.why && c.why.length ? `The closest deal would get ${G.team} there on paper, but it isn't legal: ${esc(c.why[0].msg)}` : `The closest sheds ${E.fmtM(u.before - c.after)} and still leaves ${G.team} ${E.fmtM(c.after - u.L)} over:`}</div>${c ? underCard(c, 0, u) : ""}`;
  }
  return q + head + rfNote() + u.trades.slice(0, 25).map((t, i) => underCard(t, i, u)).join("") + (u.trades.length > 25 ? `<p class="note">Showing the 25 cheapest of the ${u.trades.length}${u.more ? "+" : ""} found.</p>` : "");
}
function underCard(t, i, u) {
  const legs = t.legs.map((l) => `<div class="leg"><div class="leg-h">to <b>${l.partner}</b>${dW(l.cost)}</div>
      <div class="leg-c"><div><div class="bc-l">${G.team} sends</div>${l.outgoing.map((p) => prow(p, G.team, 26)).join("")}</div>
      <div><div class="bc-l">${l.partner} sends back</div>${l.incoming.length ? l.incoming.map((p) => prow(p, l.partner, 26)).join("") : `<div class="of-none">nothing</div>`}</div></div></div>`).join("");
  const notLegal = t.why && t.why.length ? `<span class="real bad">not legal for ${G.team}</span>` : stTag(underSt(t));
  return `<div class="ocard"><div class="oc-h"><b>${t.legs.length > 1 ? "Three-team deal" : "Two-team deal"}</b>${notLegal}<small>${G.team} ${dW(-t.cost)} · ${/apron/.test(G.line) ? "apron salary" : "payroll"} ${E.fmtM(t.after)} · ${t.after > u.L + 0.5 ? E.fmtM(t.after - u.L) + " still over" : E.fmtM(u.L - t.after) + " under"}</small>
      ${t.taxSaved > 1e5 && !(t.why && t.why.length) ? `<span class="real ok">saves ~${E.fmtM(t.taxSaved)} in tax</span>` : ""}</div>
    <div class="legs">${legs}</div>${futureNote(t.legs.flatMap((l) => l.outgoing), t.legs.flatMap((l) => l.incoming))}
    ${flagsFor(t.legs.map((l) => ({ team: l.partner, players: l.incoming, gets: l.outgoing })))}${t.why && t.why.length ? "" : `<div class="shr-inline">${SHARE.button(underSt(t), "goal-under")}</div>`}</div>`;
}

const GOAL_VIEWS = {
  sell: [viewSell, (r) => { wirePicker(r, "sell"); wireSels(r); }, "Sell. What could you get for a player or package? Every team, every legal return of up to three players, best offer per team first."],
  dump: [viewDump, (r) => { wirePicker(r, "dump"); wireSels(r); }, "Dump salary. Who could legally take a contract off your books, and what would they have to send back?"],
  plan: [viewPlan, wirePlan, PLAN_BLURB],
  under: [viewUnder, (r) => wireSels(r), "Get under a line. Cheap ways, in wins, to get below the tax or an apron, including three-team deals when one partner can't absorb enough. Every deal shown is legal; the search skips deals beaten on both salary shed and wins lost by another with the same partner, so it can occasionally miss the cheapest."],
};
render();
