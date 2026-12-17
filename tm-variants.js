/* Trade Machine: four UI variants over one shared deal state and the real engine. */
const E = window.ENG, R = window.ROSTERS, TEAMS = Object.keys(R).sort();
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

/* ---------------- shared state ---------------- */
const EXAMPLE = { teams: ["ATL", "BKN"], send: { "ATL|Jalen Johnson": "BKN", "ATL|Asa Newell": "BKN", "BKN|Julius Randle": "ATL", "BKN|Danny Wolf": "ATL" }, picks: {} };
/* A saved trade (or the example) can name a player who has since been traded or waived. Drop him
   instead of crashing the page: returns the names left out, or null if the state is unusable. */
function cleanState(st) {
  if (!st || !Array.isArray(st.teams) || st.teams.length < 2 || st.teams.length > 4 || new Set(st.teams).size !== st.teams.length
    || !st.teams.every((t) => Object.hasOwn(R, t)) || !st.send || typeof st.send !== "object") return null;
  const gone = [];
  for (const [key, to] of Object.entries(st.send)) {
    const i = key.indexOf("|"), t = key.slice(0, i), n = key.slice(i + 1);
    if (st.teams.includes(t) && st.teams.includes(to) && t !== to && R[t].some((p) => p.player === n)) continue;
    delete st.send[key]; gone.push(n);
  }
  if (!st.picks || typeof st.picks !== "object") st.picks = {};     // draft picks: "2028-1-ATL" -> {from, to, prot}
  const slots = window.PICKS && window.PICKS_ENG ? new Set(window.PICKS.picks.map((p) => window.PICKS_ENG.key(p))) : null;
  for (const [pk, v] of Object.entries(st.picks))
    if (!v || !st.teams.includes(v.from) || !st.teams.includes(v.to) || v.from === v.to || (slots && !slots.has(pk))) delete st.picks[pk];
  return gone;
}
let SHARED_NOTE = "", ST = null, GONE = null;
try { ST = JSON.parse(localStorage.getItem("tmv-state") || "null"); } catch (e) { ST = null; }
if (ST) GONE = cleanState(ST);
if (GONE && GONE.length) SHARED_NOTE = `No longer on that roster, so left out of your saved trade: ${GONE.join(", ")}.`;
if (!GONE) { ST = structuredClone(EXAMPLE); cleanState(ST); }
/* a shared link (#t=...) opens that exact trade */
function openShared() {
  const m = location.hash.match(/[#&]t=([^&]*)/);
  if (!m) return false;
  const d = window.SHARE && SHARE.decode(m[1]);
  if (d) {
    ST = d.st;
    if (!ST.picks) ST.picks = {};
    SHARED_NOTE = d.dropped.length ? `Opened a shared trade. ${d.dropped.join(", ")} ${d.dropped.length > 1 ? "are" : "is"} no longer on that roster, so ${d.dropped.length > 1 ? "they were" : "he was"} left out.` : "Opened a shared trade.";
    window.capTrack && capTrack("share_link_opened", { teams: ST.teams.join(","), dropped: d.dropped.length });
  } else SHARED_NOTE = "That share link is broken or out of date, so your last trade is shown instead.";
  return true;
}
openShared();
const save = () => localStorage.setItem("tmv-state", JSON.stringify(ST));
const k = (t, p) => t + "|" + p;
const P = (key) => { const [t, n] = key.split("|"); return { team: t, ...R[t].find((x) => x.player === n) }; };
const others = (t) => ST.teams.filter((x) => x !== t);

function toggleSend(team, player, dest) {
  const key = k(team, player);
  if (dest === team || (dest === undefined && ST.send[key])) delete ST.send[key];
  else ST.send[key] = dest || others(team)[0];
  if (!ST.send[key]) delete ST.send[key];
  changed();
}
function setTeam(i, t) {
  const old = ST.teams[i]; if (ST.teams.includes(t)) return;
  ST.teams[i] = t;
  if (ST.cash) { delete ST.cash[old]; for (const c of Object.values(ST.cash)) if (c && c.to === old) c.to = t; }   // cash to the old team goes to the new one
  for (const key of Object.keys(ST.send)) if (key.startsWith(old + "|") || ST.send[key] === old) delete ST.send[key];
  dropPicks(old);
  changed();
}
function addTeam(t) {
  if (ST.teams.length >= 4) return;
  ST.teams.push(t || TEAMS.find((x) => !ST.teams.includes(x)));
  changed();
}
function removeTeam(t) {
  if (ST.teams.length <= 2) return;
  ST.teams = ST.teams.filter((x) => x !== t);
  if (ST.cash) { delete ST.cash[t]; for (const [s, c] of Object.entries(ST.cash)) if (c && c.to === t) delete ST.cash[s]; }
  for (const key of Object.keys(ST.send)) if (key.startsWith(t + "|") || ST.send[key] === t) delete ST.send[key];
  dropPicks(t);
  changed();
}
function dropPicks(t) { for (const [pk, v] of Object.entries(ST.picks)) if (v.from === t || v.to === t) delete ST.picks[pk]; }

/* ---------------- derived ---------------- */
const outOf = (t) => Object.keys(ST.send).filter((key) => key.startsWith(t + "|")).map((key) => ({ ...P(key), dest: ST.send[key] }));
const inOf = (t) => Object.keys(ST.send).filter((key) => ST.send[key] === t).map((key) => P(key));
const sum = (ps) => ps.reduce((a, p) => a + p.salary, 0);
const wins = (ps) => ps.reduce((a, p) => a + E.valOf(p), 0);
const pW = (p) => (typeof p.v === "number" ? E.valOf(p).toFixed(1) + "W" : "--");
const fmtW = (x) => (x > 0.05 ? "+" : x < -0.05 ? "−" : "±") + Math.abs(x).toFixed(1) + "W";
const restr = (t, n) => E.restrictionFor(t, n);
/* draft picks (picks.js): refs for the engine, value in rookie-deal wins (approximate) */
const PE = window.PICKS_ENG;
const pkRef = (pk) => { const [y, r, orig] = pk.split("-"), v = ST.picks[pk]; return v.prot ? { y: +y, r: +r, orig, prot: v.prot } : { y: +y, r: +r, orig }; };
const picksOut = (t) => Object.keys(ST.picks).filter((pk) => ST.picks[pk].from === t).map(pkRef);
const picksIn = (t) => Object.keys(ST.picks).filter((pk) => ST.picks[pk].to === t).map(pkRef);
const pkVal = (refs) => (PE ? refs.reduce((a, p) => a + PE.pickValue(p).value, 0) : 0);

/* biggest incoming salary this team can legally take for a given outgoing total
   (matching + aprons + hard cap, straight from the engine, by bisection). An existing traded
   player exception can absorb one player on top of matching, so the incoming salary is also tried
   as two players: one filling an exception (amount, or amount + $250K below the 1st apron) and
   the rest matched. */
function maxIn(t, outTot) {
  const fills = [...new Set(E.usableTpesFor(t).flatMap((x) => [x.amount, x.amount + 250000]))];
  const bad = (inc) => E.validateTrade([{ abbr: t, outgoing: outTot ? [{ salary: outTot }] : [], ...inc }], { side: true })
    .findings.some((f) => f.sev === "error" && (f.code === "TRADE_MATCH" || f.code === "HARD_CAP"));
  const ok = (x) => !bad({ incomingTotal: x }) || fills.some((r) => r < x && !bad({ incoming: [{ salary: x - r }, { salary: r }] }));
  if (!ok(0)) return 0;
  let lo = 0, hi = 2e8;
  for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; ok(m) ? (lo = m) : (hi = m); }
  return Math.floor(lo);
}
/* smallest outgoing total that lets the team take in inTot */
function needOut(t, inTot) {
  if (maxIn(t, 0) >= inTot) return 0;
  let lo = 0, hi = 2e8;
  if (maxIn(t, hi) < inTot) return null;
  for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; maxIn(t, m) >= inTot ? (hi = m) : (lo = m); }
  return Math.ceil(hi);
}
/* cash sent in the trade: ST.cash[team] = {amt (dollars), to}; the receiver defaults to the other team */
const cashOf = (t) => { const c = ST.cash && ST.cash[t]; return c && c.amt > 0 ? { amt: c.amt, to: ST.teams.includes(c.to) && c.to !== t ? c.to : others(t)[0] } : null; };
// store the receiver cashOf uses, so the saved state and the share link match what the page shows
function normCash() { for (const [t, c] of Object.entries(ST.cash || {})) { const n = ST.teams.includes(t) && cashOf(t); if (n) c.to = n.to; else delete ST.cash[t]; } }
normCash();
const cashIn = (t) => ST.teams.reduce((a, x) => { const c = cashOf(x); return a + (c && c.to === t ? c.amt : 0); }, 0);
function setCash(t, amt, to) {
  ST.cash = ST.cash || {};
  const v = Math.round(Math.max(0, +amt || 0) * 1e6);
  if (!v) delete ST.cash[t]; else ST.cash[t] = { amt: v, to: to || (ST.cash[t] && ST.cash[t].to) || others(t)[0] };
  changed();
}
/* how a team's Apron Team Salary moves: salaries plus each player's unlikely incentives (p.ui) */
const apronMove = (inc, out) => inc.reduce((a, p) => a + p.salary + (p.ui || 0), 0) - out.reduce((a, p) => a + p.salary + (p.ui || 0), 0);
function analyze() {
  const sides = ST.teams.map((t) => ({ abbr: t, outgoing: outOf(t), incoming: inOf(t), cashOut: cashOf(t)?.amt || 0, cashIn: cashIn(t), picksOut: picksOut(t), picksIn: picksIn(t) }));
  // checked at our payroll estimates and at both ends of every team's range (engine.robustVerdict)
  const rv = E.robustVerdict(sides), r = rv.r;
  const team = {};
  for (const t of ST.teams) {
    const out = outOf(t), inc = inOf(t), before = E.teamSalary(t);
    const outTot = sum(out), inTot = sum(inc), after = before - outTot + inTot;
    const errs = r.findings.filter((f) => f.abbr === t && f.sev === "error");
    // warnings (roster size, a new hard cap, the poison pill) and notes (an exception used)
    const notes = r.findings.filter((f) => f.abbr === t && (f.sev === "warn" || f.code === "TPE_USED" || f.code === "POISON_PILL"));
    const room = maxIn(t, outTot);
    const pOut = picksOut(t), pIn = picksIn(t);
    team[t] = { t, out, inc, before, outTot, inTot, after, room, errs, notes, pOut, pIn, dP: pkVal(pIn) - pkVal(pOut),
      ok: !errs.length, dW: wins(inc) - wins(out), rg: E.winsRange(inc, out),
      tier: E.tierFor(after, E.apronSalary(t) + apronMove(inc, out)), tr: E.tierRange(t, inTot - outTot, apronMove(inc, out)), fz: E.fuzzNote(t), fixes: fixesFor(t, errs, outTot, inTot, room) };
  }
  const active = sides.some((s) => s.outgoing.length || s.cashOut || s.picksOut.length);
  return { r, rv, team, active, legal: active && rv.legal, close: active && rv.close };
}
/* concrete, clickable fixes: {text, action?} */
function fixesFor(t, errs, outTot, inTot, room) {
  const fx = [];
  for (const e of errs) {
    if (e.code === "TRADE_MATCH" || e.code === "HARD_CAP") {
      fx.push({ text: `Take in ${E.fmtM(inTot - room)} less` });
      const need = needOut(t, inTot);
      if (need != null && e.code === "TRADE_MATCH") {
        const gap = need - outTot;
        fx.push({ text: `or send ${E.fmtM(gap)} more:` });
        const sent = new Set(outOf(t).map((p) => p.player));
        R[t].filter((p) => !sent.has(p.player) && !(restr(t, p.player)?.kind === "ban") && p.salary >= gap)
          .sort((a, b) => a.salary - b.salary).slice(0, 3)
          .forEach((p) => fx.push({ text: `add ${p.player} (${E.fmtM(p.salary)})`, add: k(t, p.player) }));
      }
    } else if (e.code === "AGGREGATION") fx.push({ text: `Send one contract, or take back less so ${t} ends under the 2nd apron` });
    else if (e.code === "RESTRICTED") fx.push({ text: `Remove ${e.player} (eligible ${E.niceDate(e.until)})`, remove: k(t, e.player) });
    else if (e.code === "NO_AGG") fx.push({ text: `Send ${e.player} alone (until ${E.niceDate(e.until)})` });
    else if (e.code === "CASH_LIMIT") fx.push({ text: e.k === "received" ? `Take at most ${E.fmtM(Math.max(0, e.left))} in cash (the sender sends less)` : `Send at most ${E.fmtM(Math.max(0, e.left))} in cash` });
    else if (e.code === "CASH_APRON2") fx.push({ text: "Remove the cash" });
  }
  return fx;
}
const shortMsg = (e) => ({
  TRADE_MATCH: "Salaries don't match", AGGREGATION: "Can't combine salaries", HARD_CAP: "Over hard cap",
  RESTRICTED: `${e.player} not tradable until ${E.niceDate(e.until || "2026-12-15")}`, NO_AGG: `${e.player} must go alone`,
  CASH_LIMIT: "Over the cash limit", CASH_APRON2: "Can't send cash over the 2nd apron", CASH_UNBALANCED: "Cash doesn't add up",
}[e.code] || (/^PICK|STEPIEN/.test(e.code) ? e.msg : e.code));
const noteList = (x) => x.notes.length ? `<div class="vnote">${x.notes.map((f) => `<div class="${f.sev === "warn" ? "w" : ""}">${f.sev === "warn" ? "! " : ""}${esc(f.msg)}</div>`).join("")}</div>` : "";
/* cash this team sends: an amount in $M and, in a 3-4 team deal, who gets it */
function cashRow(t) {
  const c = cashOf(t), hist = E.cashSoFar(t), lim = E.S.cashLimit;
  const left = hist ? lim - hist.sent : null;
  return `<div class="la-cash"><label>Cash sent ($M)</label><input class="cash-in" type="number" min="0" step="0.1" data-cash="${t}" value="${c ? +(c.amt / 1e6).toFixed(3) : ""}" placeholder="0">
    ${c && others(t).length > 1 ? `<select class="cash-to" data-cashto="${t}">${others(t).map((x) => `<option ${x === c.to ? "selected" : ""}>${x}</option>`).join("")}</select>` : c ? `<span class="dto">→ ${c.to}</span>` : ""}
    <small>${left == null ? "cash sent so far: unavailable" : `${E.fmtM(Math.max(0, left))} left of ${E.fmtM(lim)}`}</small></div>`;
}

/* ---------------- small shared bits ---------------- */
function av(p, s = 28) {
  const url = E.headshot(p.id);
  return `<span class="av" style="width:${s}px;height:${s}px">${url ? `<img src="${url}" loading="lazy" alt="" onerror="this.remove()">` : ""}<span class="av-ini" style="display:flex;position:absolute;z-index:-1">${E.initials(p.player)}</span></span>`;
}
const teamSel = (i, t, cls = "") => `<select class="tsel ${cls}" data-i="${i}">${TEAMS.map((x) => `<option ${x === t ? "selected" : ""} ${x !== t && ST.teams.includes(x) ? "disabled" : ""}>${x}</option>`).join("")}</select>`;
const destSel = (p) => others(p.team).length > 1
  ? `<select class="dsel" data-k="${esc(k(p.team, p.player))}">${others(p.team).map((x) => `<option ${x === ST.send[k(p.team, p.player)] ? "selected" : ""}>${x}</option>`).join("")}</select>`
  : `<span class="dto">→ ${others(p.team)[0]}</span>`;
const rbadge = (t, n) => { const r = restr(t, n); return r ? `<span class="vr">${r.kind === "ban" ? "from " + E.niceDate(r.until) : "alone until " + E.niceDate(r.until)}</span>` : ""; };
const tierTag = (tier, x) => (x && x.tr && !x.tr.sure
  ? `<span class="vtier t-${tier} unsure" title="Somewhere from ${E.TIER_LABEL[x.tr.lo]} to ${E.TIER_LABEL[x.tr.hi]}: this team's payroll is a range. ${x.fz ? x.fz.title : ""}">${E.TIER_LABEL[tier]}?</span>`
  : `<span class="vtier t-${tier}" title="${E.APRON_NOTE}">${E.TIER_LABEL[tier]}</span>`);
/* payroll with its uncertainty: "±$0.8M" when sources disagree, a hover with the details */
const fzTag = (x) => (x.fz && (x.fz.label || /not checked/.test(x.fz.title)) ? `<span class="unc" title="${esc(x.fz.title)}">${x.fz.label || "~"}</span>` : "");
/* the verdict, with "close call" when it flips inside the payroll ranges */
/* four verdicts (engine withStatus): legal, conditional (needs another move), uncertain, illegal */
const vCls = (A) => (!A.active ? "" : { legal: "ok", conditional: "cond", uncertain: "close", illegal: "bad" }[A.rv.status]);
const vTxt = (A) => (!A.active ? "" : A.rv.status === "uncertain"
  ? (A.rv.close ? `≈ Uncertain: ${A.rv.r.legal ? "legal" : "not legal"} on our numbers, depends on ${A.rv.teams.join(", ")}'s exact payroll` : `≈ Uncertain: ${A.rv.caveats.join(", ")} would end close to a line`)
  : A.rv.status === "conditional" ? `✓ Legal once ${A.rv.needs.map((n) => n.what).join(" and ")}`
  : A.rv.status === "legal" ? "✓ Legal trade" : `✕ Not legal · ${A.r.findings.filter((f) => f.sev === "error").length} problem(s)`);
const caveatNote = (A) => (A.active && A.rv.caveats && A.rv.caveats.length ? `<p class="unc-note">! ${A.rv.caveats.join(", ")} would end within $2M of an apron or hard cap, and ${A.rv.caveats.length > 1 ? "their" : "its"} unlikely incentives aren't checked, so this could go either way.</p>` : "");
const dW = (x) => `<span class="vdw ${x > 0.05 ? "up" : x < -0.05 ? "down" : ""}">${fmtW(x)}</span>`;
function fixList(fx) {
  return fx.length ? `<div class="vfix">${fx.map((f) => f.add ? `<button class="fxb" data-add="${esc(f.add)}">+ ${esc(f.text.slice(4))}</button>`
    : f.remove ? `<button class="fxb" data-rm="${esc(f.remove)}">${esc(f.text)}</button>` : `<span>${esc(f.text)}</span>`).join("")}</div>` : "";
}
function wireCommon(root) {
  root.querySelectorAll(".tsel").forEach((s) => (s.onchange = () => setTeam(+s.dataset.i, s.value)));
  root.querySelectorAll(".dsel").forEach((s) => { s.onclick = (e) => e.stopPropagation(); s.onchange = () => { ST.send[s.dataset.k] = s.value; changed(); }; });
  root.querySelectorAll("[data-add]").forEach((b) => (b.onclick = (e) => { e.stopPropagation(); const [t, n] = b.dataset.add.split("|"); toggleSend(t, n); }));
  root.querySelectorAll("[data-rm]").forEach((b) => (b.onclick = (e) => { e.stopPropagation(); delete ST.send[b.dataset.rm]; changed(); }));
  root.querySelectorAll("[data-tog]").forEach((b) => (b.onclick = (e) => { if (e.target.closest("select,.fxb")) return; const [t, n] = b.dataset.tog.split("|"); toggleSend(t, n); }));
  root.querySelectorAll("[data-addteam]").forEach((b) => (b.onclick = () => addTeam()));
  root.querySelectorAll("[data-cash]").forEach((i) => (i.onchange = () => setCash(i.dataset.cash, i.value)));
  root.querySelectorAll("[data-cashto]").forEach((s) => (s.onchange = () => setCash(s.dataset.cashto, (ST.cash[s.dataset.cashto] || {}).amt / 1e6, s.value)));
  root.querySelectorAll("[data-rmteam]").forEach((b) => (b.onclick = () => removeTeam(b.dataset.rmteam)));
}
const sortRoster = (t) => [...R[t]].sort((a, b) => b.salary - a.salary);

/* draft picks block, shared by every view: what this team sends and gets, and a menu of its
   tradable picks. A team's own first can get a protection (top N; if kept: gone, a 2nd, or a roll). */
const PROT_N = [4, 8, 10, 14, 20];
const pkName = (p) => `${p.y} ${p.orig} ${p.r === 1 ? "1st" : "2nd"}`;
const pkW = (p) => (PE ? "≈" + PE.pickValue(p).value.toFixed(1) + "W" : "");
function picksBlock(t, x) {
  if (!PE || !window.PICKS) return `<div class="pk"><div class="pk-h">Draft picks</div><div class="pk-none">Pick data unavailable.</div></div>`;
  const sent = new Set(Object.keys(ST.picks));
  const mine = PE.teamPicks(t).held.filter((s) => PE.tradable(s) && !sent.has(PE.key(s)));
  const out = x.pOut.map((p) => {
    const pk = PE.key(p), v = ST.picks[pk], s = PE.slot(p), ownFirst = s && s.kind === "own" && p.r === 1;
    const dest = others(t).length > 1 ? `<select class="pk-dest" data-pk="${pk}">${others(t).map((o) => `<option ${o === v.to ? "selected" : ""}>${o}</option>`).join("")}</select>` : `<span class="dto">→ ${v.to}</span>`;
    const prot = ownFirst ? `<select class="pk-prot" data-pk="${pk}" aria-label="Protection"><option value="">unprotected</option>${PROT_N.map((n) => `<option value="${n}" ${v.prot && v.prot.top === n ? "selected" : ""}>${n === 14 ? "lottery" : "top " + n}</option>`).join("")}</select>` +
      (v.prot ? `<select class="pk-conv" data-pk="${pk}" aria-label="If kept"><option value="none" ${v.prot.conv === "none" && !v.prot.roll ? "selected" : ""}>if kept: gone</option><option value="2nd" ${v.prot.conv === "2nd" ? "selected" : ""}>if kept: a 2nd</option><option value="roll" ${v.prot.roll ? "selected" : ""}>if kept: rolls a year</option></select>` : "")
      : s && s.prot ? `<small>${esc(PE.protText(s.prot))}</small>` : "";
    return `<div class="pk-chip out"><b>${pkName(p)}</b><small>${pkW(p)}</small>${prot}${dest}<button class="x" data-pkrm="${pk}" title="remove">×</button></div>`;
  }).join("");
  const inc = x.pIn.map((p) => `<div class="pk-chip in">← <b>${pkName(p)}</b><small>${esc(PE.protText(PE.protOf(p, PE.slot(p))))} · ${pkW(p)} · from ${ST.picks[PE.key(p)].from}</small></div>`).join("");
  // picks are added from the strip at the top of the card; this block holds the ones in the trade
  if (!x.pOut.length && !x.pIn.length) return "";
  const menu = "";
  const dP = x.pOut.length || x.pIn.length ? `<span class="pk-dv">picks ${x.dP >= 0 ? "+" : "−"}${Math.abs(x.dP).toFixed(1)}W</span>` : "";
  return `<div class="pk"><div class="pk-h">Draft picks ${dP}</div>${out}${inc}${menu}</div>`;
}
/* the team's picks as a row of chips at the top of its card: click one it holds to add it to the
   trade (or take it out), hover for the details. Picks it owes to others show faded. */
const pkShort = (s) => `'${String(s.y).slice(2)} ${s.r === 1 ? "1st" : "2nd"}${s.orig !== s.holder ? " " + s.orig : ""}`;
function pickStrip(t) {
  if (!PE || !window.PICKS) return "";
  const tp = PE.teamPicks(t), byKey = (a, b) => a.y - b.y || a.r - b.r || a.orig.localeCompare(b.orig);
  const held = tp.held.filter((s) => s.y <= PE.LAST).sort(byKey), owed = tp.owed.filter((s) => s.y <= PE.LAST && s.r === 1).sort(byKey);
  if (!held.length && !owed.length) return "";
  const chip = (s, own) => {
    const k = PE.key(s), inT = ST.picks[k], ok = own && PE.tradable(s);
    const cls = ["pks-c", s.r === 1 ? "r1" : "r2", own ? "" : "owed", inT ? "in" : "", ok ? "add" : "", PE.isFrozen(s) ? "frozen" : "", s.prot ? "prot" : ""].filter(Boolean).join(" ");
    return `<span class="${cls}" data-pkh="${k}|${own ? "h" : "o"}|${t}" ${ok ? `data-pkadd="${k}|${t}"` : ""} tabindex="0">${own ? pkShort(s) : `'${String(s.y).slice(2)} 1st → ${s.holder}`}</span>`;
  };
  return `<div class="pks" aria-label="${t} draft picks">${held.map((s) => chip(s, true)).join("")}${owed.map((s) => chip(s, false)).join("")}</div>`;
}
/* the hover card: who holds it, protection, value, chance it conveys, where it should land */
function pickCard(k, mode, t) {
  const all = window.PICKS.picks, s = all.find((x) => PE.key(x) === k && (mode === "h" ? x.holder === t : x.orig === t)) || all.find((x) => PE.key(x) === k);
  if (!s) return "";
  const inT = ST.picks[k], ref = inT && inT.prot ? { y: s.y, r: s.r, orig: s.orig, prot: inT.prot } : s;
  const pv = PE.pickValue(ref), pr = PE.protOf(ref, s), odds = s.r === 1 ? PE.slotOdds(s.y, s.orig) : null;
  const exp = odds ? odds.reduce((a, p, i) => a + p * (i + 1), 0) / Math.max(1e-9, odds.reduce((a, p) => a + p, 0)) : null;
  const bars = odds ? `<svg class="pkt-odds" viewBox="0 0 120 26" aria-hidden="true">${odds.map((p, i) => { const h = Math.max(1, Math.min(24, p * 140)), kept = pr && i + 1 >= pr.lo && i + 1 <= pr.hi; return `<rect x="${i * 4}" y="${25 - h}" width="3" height="${h}" class="${kept ? "kept" : ""}"/>`; }).join("")}</svg><div class="pkt-ax"><span>#1</span><span>where it could land</span><span>#30</span></div>` : "";
  const who = mode === "o" ? `${s.orig}'s pick, owed to ${s.holder}` : s.orig === s.holder ? `${s.holder}'s own pick` : `Held by ${s.holder}, from ${s.orig}`;
  const status = PE.isFrozen(s) ? `<div class="pkt-st bad">Frozen: ${s.orig} finished a season above the second apron, so it can't be traded</div>`
    : mode === "o" ? `<div class="pkt-st">Not ${t}'s to trade</div>`
    : !PE.tradable(s) ? `<div class="pkt-st bad">Can't be traded here (its terms depend on another pick)</div>`
    : inT ? `<div class="pkt-st on">In this trade, going to ${inT.to}. Click to take it out</div>` : `<div class="pkt-st on">Click to add it to the trade</div>`;
  return `<div class="pkt-h"><b>${s.y} ${s.orig} ${s.r === 1 ? "1st" : "2nd"}</b><span>≈${pv.value.toFixed(1)}W</span></div>
    <div class="pkt-r">${who}</div>
    <div class="pkt-r">${esc(PE.protText(pr))[0].toUpperCase() + esc(PE.protText(pr)).slice(1)}${pr ? ` · conveys ${Math.round(pv.convey * 100)}% of the time` : ""}</div>
    ${exp ? `<div class="pkt-r">Expected around pick #${Math.round(exp)} (a projection from roster values)</div>` : ""}
    ${bars}${!pr && s.notes && s.notes.length ? `<div class="pkt-n">${esc(s.notes.join(" ").replace(/\s*;\s*/g, "; ").replace(/;\s*;/g, ";"))}</div>` : ""}${status}`;
}
let _pkTip = null;
function showPickTip(el) {
  const [k, mode, t] = el.dataset.pkh.split("|");
  if (!_pkTip) { _pkTip = document.createElement("div"); _pkTip.className = "pkt"; document.body.appendChild(_pkTip); }
  _pkTip.innerHTML = pickCard(k, mode, t);
  const r = el.getBoundingClientRect(), w = 280;
  _pkTip.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + scrollX + "px";
  _pkTip.style.top = r.bottom + 8 + scrollY + "px";
  _pkTip.classList.add("on");
}
const hidePickTip = () => _pkTip && _pkTip.classList.remove("on");
function wirePicks(root) {
  root.querySelectorAll("[data-pkh]").forEach((c) => {
    c.addEventListener("mouseenter", () => showPickTip(c)); c.addEventListener("focus", () => showPickTip(c));
    c.addEventListener("mouseleave", hidePickTip); c.addEventListener("blur", hidePickTip);
  });
  root.querySelectorAll("[data-pkadd]").forEach((c) => (c.onclick = (e) => {
    e.stopPropagation(); hidePickTip();
    const [k, t] = c.dataset.pkadd.split("|");
    if (ST.picks[k]) delete ST.picks[k]; else ST.picks[k] = { from: t, to: others(t)[0] };
    changed();
  }));
  root.querySelectorAll(".pk-add").forEach((s) => (s.onchange = () => { if (s.value) { ST.picks[s.value] = { from: s.dataset.t, to: others(s.dataset.t)[0] }; changed(); } }));
  root.querySelectorAll(".pk-dest").forEach((s) => (s.onchange = () => { ST.picks[s.dataset.pk].to = s.value; changed(); }));
  root.querySelectorAll("[data-pkrm]").forEach((b) => (b.onclick = (e) => { e.stopPropagation(); delete ST.picks[b.dataset.pkrm]; changed(); }));
  root.querySelectorAll(".pk-prot").forEach((s) => (s.onchange = () => { const v = ST.picks[s.dataset.pk]; v.prot = s.value ? { top: +s.value, conv: (v.prot && v.prot.conv) || "none", ...(v.prot && v.prot.roll ? { roll: 1 } : {}) } : undefined; if (!v.prot) delete v.prot; changed(); }));
  root.querySelectorAll(".pk-conv").forEach((s) => (s.onchange = () => { const v = ST.picks[s.dataset.pk]; v.prot = s.value === "roll" ? { top: v.prot.top, roll: 1, conv: "none" } : { top: v.prot.top, conv: s.value }; changed(); }));
  root.querySelectorAll(".pk select, .pk button").forEach((el) => el.addEventListener("click", (e) => e.stopPropagation()));
}
const pickFoot = () => (PE && window.PICKS ? `<p class="pk-foot">Draft picks: SalarySwish, fetched ${E.niceDate(window.PICKS.fetched)}, ${window.PICKS.fetched.slice(0, 4)}. Pick value (W) is an approximation: expected wins above replacement over a rookie deal, from a roster-value standings projection and the lottery odds; it ignores the standings so far. Swaps and "more or less favorable of" picks can't be traded here.</p>` : "");

/* ======================= A. LEDGER =======================
   Dense, spreadsheet-like columns. Every number visible, nothing hidden. */
function viewA(A) {
  const cols = ST.teams.map((t, i) => {
    const x = A.team[t], pct = x.room ? Math.min(100, (x.inTot / x.room) * 100) : x.inTot ? 100 : 0;
    const sent = new Set(x.out.map((p) => p.player));
    const rows = sortRoster(t).map((p) => {
      const on = sent.has(p.player), ban = restr(t, p.player)?.kind === "ban";
      return `<tr class="${on ? "on" : ""} ${ban ? "ban" : ""}" data-tog="${esc(k(t, p.player))}">
        <td class="ck"><span class="box">${on ? "✓" : ""}</span></td><td class="nm">${av(p, 24)}<span>${esc(p.player)}${rbadge(t, p.player)}</span></td>
        <td class="vv">${pW(p)}</td><td class="ss">${on ? destSel({ ...p, team: t }) : E.fmtM(p.salary)}</td></tr>`;
    }).join("");
    const incoming = x.inc.length ? x.inc.map((p) => `<tr class="inc"><td class="ck">←</td><td class="nm">${av(p, 24)}<span>${esc(p.player)} <em>${p.team}</em></span></td><td class="vv">${pW(p)}</td><td class="ss">${E.fmtM(p.salary)}</td></tr>`).join("")
      : `<tr class="inc empty"><td colspan="4">Nothing incoming yet</td></tr>`;
    return `<section class="la-col ${A.active ? (x.ok ? "ok" : "bad") : ""}">
      <div class="la-h">${teamSel(i, t, "big")}${ST.teams.length > 2 ? `<button class="x" data-rmteam="${t}" title="remove team">×</button>` : ""}</div>${pickStrip(t)}
      <div class="la-stats">
        <div><label>Payroll${fzTag(x)}</label><b>${E.fmtM(x.before)} → ${E.fmtM(x.after)}</b></div>
        <div><label>Tier after</label>${tierTag(x.tier, x)}</div>
        <div><label>Wins</label>${dW(x.dW)}${E.rangeTag(x.rg)}${E.unratedTag([...x.inc, ...x.out])}</div>
      </div>
      <div class="la-room"><div class="la-room-t"><span>Incoming ${E.fmtM(x.inTot)}</span><span>limit ${E.fmtM(x.room)}</span></div>
        <div class="meter"><i class="${x.inTot > x.room ? "over" : ""}" style="width:${pct}%"></i></div></div>
      <div class="la-status">${!A.active ? "" : x.ok ? "✓ This side is legal" : x.errs.map((e) => "✕ " + esc(e.msg)).join("<br>")}${fixList(x.fixes)}${A.active ? noteList(x) : ""}</div>
      ${cashRow(t)}
      ${picksBlock(t, x)}
      <table class="la-t"><thead><tr><th colspan="2">Receiving</th><th>Value</th><th>Salary</th></tr></thead><tbody>${incoming}</tbody>
      <thead><tr><th colspan="2">Roster · click to send</th><th>Value</th><th>Salary</th></tr></thead><tbody>${rows}</tbody></table>
    </section>`;
  }).join("");
  return `<div class="la">${cols}${ST.teams.length < 4 ? `<button class="la-add" data-addteam>+ Add a team</button>` : ""}</div>
    ${pickFoot()}${caveatNote(A)}<div class="la-foot ${vCls(A)}">${!A.active ? "Click players to start a trade." : vTxt(A)}</div>`;
}

/* ======================= B. DEAL SHEET =======================
   Search-first. No rosters until you ask. The deal reads like a sentence;
   the verdict is a sticky panel with one-click fixes. */
let bQuery = "", bFocus = false;
function viewB(A) {
  const lines = ST.teams.map((t, i) => {
    const x = A.team[t];
    const chips = x.out.map((p) => `<span class="bchip">${av(p, 24)}<span>${esc(p.player)}<small>${E.fmtM(p.salary)} · ${pW(p)}</small></span>${destSel(p)}<button class="x" data-rm="${esc(k(t, p.player))}">×</button></span>`).join("")
      || `<span class="bnone">sends nobody yet</span>`;
    return `<div class="bline"><div class="bteam">${teamSel(i, t)}${ST.teams.length > 2 ? `<button class="x" data-rmteam="${t}">×</button>` : ""}</div><div class="bverb">sends</div><div class="bchips">${chips}</div><div></div><div></div><div class="bpks">${pickStrip(t)}</div>${picksBlock(t, x)}</div>`;
  }).join("");
  const panel = ST.teams.map((t) => {
    const x = A.team[t];
    return `<div class="bp-team"><div class="bp-h"><b>${t}</b>${dW(x.dW)}${E.rangeTag(x.rg)}${E.unratedTag([...x.inc, ...x.out])}<span class="bp-sal">${E.fmtM(x.before)} → ${E.fmtM(x.after)}${fzTag(x)}</span></div>
      ${!A.active ? "" : x.ok ? `<div class="bp-ok">✓ Legal · can take in up to ${E.fmtM(x.room)}</div>` : x.errs.map((e) => `<div class="bp-bad">✕ ${esc(shortMsg(e))}</div>`).join("") + fixList(x.fixes)}${A.active ? noteList(x) : ""}</div>`;
  }).join("");
  return `<div class="bwrap"><div class="bmain">
      <div class="bsearch"><input id="bq" placeholder="Add any player in the league…" value="${esc(bQuery)}" autocomplete="off"><div id="bdrop"></div></div>
      <div class="bsheet">${lines}${ST.teams.length < 4 ? `<button class="bline-add" data-addteam>+ add a team</button>` : ""}</div>
      <p class="bhint">Type a name. Players from a team that isn't in the deal bring their team in with them.</p>${pickFoot()}
    </div>
    <aside class="bpanel"><div class="bp-v ${vCls(A)}">${!A.active ? "No trade yet" : { legal: "Legal trade", conditional: "Legal with a move", uncertain: "Uncertain", illegal: "Not legal" }[A.rv.status]}</div>${caveatNote(A)}${panel}</aside></div>`;
}
const ALL_PLAYERS = TEAMS.flatMap((t) => R[t].map((p) => ({ team: t, ...p })));
function searchPlayers(q) { return window.FUZZ.search(q, ALL_PLAYERS, { limit: 8, exclude: new Set(Object.keys(ST.send)) }); }
function drawDrop() {
  const box = $("#bdrop"); if (!box) return;
  const res = bFocus && bQuery.trim().length >= 1 ? searchPlayers(bQuery) : [];
  box.innerHTML = res.length ? `<div class="bdrop">${res.map((p) => `<button data-pick="${esc(k(p.team, p.player))}" ${restr(p.team, p.player)?.kind === "ban" ? "class=dim" : ""}>${av(p, 26)}<span>${esc(p.player)}</span><em>${p.team}</em><small>${E.fmtM(p.salary)} · ${pW(p)}</small>${rbadge(p.team, p.player)}</button>`).join("")}</div>` : "";
  box.querySelectorAll("[data-pick]").forEach((b) => (b.onmousedown = (e) => {
    e.preventDefault(); const [t, n] = b.dataset.pick.split("|");
    if (!ST.teams.includes(t)) { if (ST.teams.length >= 4) return; ST.teams.push(t); }
    bQuery = ""; bFocus = false; toggleSend(t, n);
    setTimeout(() => $("#bq")?.focus(), 0);   // keep typing the next name
  }));
}
function wireB(root) {
  const q = $("#bq", root);
  q.oninput = () => { bQuery = q.value; bFocus = true; drawDrop(); };
  q.onfocus = () => { bFocus = true; drawDrop(); };
  q.onblur = () => { bFocus = false; drawDrop(); };
  window.FUZZ.keys(q, () => $("#bdrop"), (b) => b.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
}

/* ======================= C. CAP GAUGE =======================
   Every team is a salary bar against the cap, tax and aprons.
   You see the matching limit as a line you can't cross. */
const G0 = 120e6, G1 = 240e6, gx = (s) => Math.max(0, Math.min(100, ((s - G0) / (G1 - G0)) * 100));
let cOpen = null;
function viewC(A) {
  const lines = [["cap", E.S.cap, "cap"], ["tax", E.S.tax, "tax"], ["1st apron", E.S.apron1, "1A"], ["2nd apron", E.S.apron2, "2A"]];
  const rows = ST.teams.map((t, i) => {
    const x = A.team[t], base = x.before - x.outTot, limit = base + x.room;
    const hc = E.hardCapLine(t);
    const gauge = `<div class="cg">
      ${lines.map(([n, s, sh]) => `<span class="cg-l" style="left:${gx(s)}%"><em><span class="l-long">${n}</span><span class="l-short">${sh}</span></em></span>`).join("")}
      ${hc ? `<span class="cg-hc" style="left:${gx(hc)}%" title="hard cap"></span>` : ""}
      <span class="cg-base" style="width:${gx(base)}%"></span>
      <span class="cg-out" style="left:${gx(base)}%;width:${gx(x.before) - gx(base)}%"></span>
      <span class="cg-in ${x.inTot > x.room + 0.5 ? "over" : ""}" style="left:${gx(base)}%;width:${gx(x.after) - gx(base)}%"></span>
      <span class="cg-lim" style="left:${gx(limit)}%"><em>limit ${E.fmtM(limit)}</em></span>
    </div>`;
    const chip = (p, dir) => `<span class="cchip ${dir}">${av(p, 22)}${esc(p.player)} <small>${E.fmtM(p.salary)}</small>${dir === "out" ? destSel(p) + `<button class="x" data-rm="${esc(k(t, p.player))}">×</button>` : `<small>from ${p.team}</small>`}</span>`;
    const sent = new Set(x.out.map((p) => p.player));
    const pick = cOpen === t ? `<div class="cpick">${sortRoster(t).filter((p) => !sent.has(p.player)).map((p) => `<button data-tog="${esc(k(t, p.player))}" ${restr(t, p.player)?.kind === "ban" ? "class=dim" : ""}>${av(p, 22)}<span>${esc(p.player)}</span><small>${E.fmtM(p.salary)} · ${pW(p)}</small>${rbadge(t, p.player)}</button>`).join("")}</div>` : "";
    return `<section class="crow ${A.active ? (x.ok ? "ok" : "bad") : ""}">
      <div class="crow-h">${teamSel(i, t)}<span class="c-num">${E.fmtM(x.before)} <span>→</span> <b>${E.fmtM(x.after)}</b>${fzTag(x)}</span>${tierTag(x.tier, x)}${dW(x.dW)}${E.rangeTag(x.rg)}${E.unratedTag([...x.inc, ...x.out])}
        ${hc ? `<span class="c-hc">hard-capped</span>` : ""}<span class="sp"></span>${ST.teams.length > 2 ? `<button class="x" data-rmteam="${t}">×</button>` : ""}</div>
      ${pickStrip(t)}${gauge}
      <div class="cchips">${x.out.map((p) => chip(p, "out")).join("")}${x.inc.map((p) => chip(p, "in")).join("")}
        <button class="cadd" data-open="${t}">${cOpen === t ? "done" : "+ send a player"}</button></div>${pick}${picksBlock(t, x)}
      ${A.active && !x.ok ? `<div class="cerr">${x.errs.map((e) => esc(e.msg)).join(" ")}${fixList(x.fixes)}</div>` : ""}
    </section>`;
  }).join("");
  return `<div class="cwrap">${rows}${ST.teams.length < 4 ? `<button class="cadd-team" data-addteam>+ Add a team</button>` : ""}
    <div class="ckey"><span><i class="k-base"></i>kept salary</span><span><i class="k-out"></i>sent out</span><span><i class="k-in"></i>taken in</span><span><i class="k-lim"></i>most it can take in</span></div>${pickFoot()}</div>`;
}
function wireC(root) {
  root.querySelectorAll("[data-open]").forEach((b) => (b.onclick = () => { cOpen = cOpen === b.dataset.open ? null : b.dataset.open; render(); }));
}

/* ======================= D. BOARD =======================
   Drag players between team columns. The column you drop on is where they go. */
function viewD(A) {
  const cols = ST.teams.map((t, i) => {
    const x = A.team[t], sent = new Set(x.out.map((p) => p.player));
    const card = (p, team, ghost) => `<div class="dcard ${ghost ? "ghost" : ""} ${restr(team, p.player)?.kind === "ban" ? "ban" : ""}" draggable="${restr(team, p.player)?.kind === "ban" ? "false" : "true"}" data-drag="${esc(k(team, p.player))}">
      ${av(p, 30)}<div class="dc-t"><b>${esc(p.player)}</b><small>${E.fmtM(p.salary)} · ${pW(p)}${ghost ? ` · to ${ST.send[k(team, p.player)]}` : ""}</small>${rbadge(team, p.player)}</div>
      ${restr(team, p.player)?.kind === "ban" ? "" : `<select class="dmove" data-k="${esc(k(team, p.player))}" aria-label="Send ${esc(p.player)} to"><option value="${team}">keep</option>${others(team).map((x) => `<option value="${x}" ${ST.send[k(team, p.player)] === x ? "selected" : ""}>→ ${x}</option>`).join("")}</select>`}</div>`;
    const incoming = x.inc.map((p) => `<div class="dcard in" draggable="true" data-drag="${esc(k(p.team, p.player))}">${av(p, 30)}<div class="dc-t"><b>${esc(p.player)}</b><small>${E.fmtM(p.salary)} · from ${p.team}</small></div></div>`).join("");
    return `<section class="dcol ${A.active ? (x.ok ? "ok" : "bad") : ""}" data-drop="${t}">
      <div class="dcol-h">${teamSel(i, t)}${ST.teams.length > 2 ? `<button class="x" data-rmteam="${t}">×</button>` : ""}</div>${pickStrip(t)}
      <div class="dcol-s"><span>${E.fmtM(x.after)}${fzTag(x)}</span>${tierTag(x.tier, x)}${dW(x.dW)}${E.rangeTag(x.rg)}${E.unratedTag([...x.inc, ...x.out])}</div>
      <div class="dzone">${incoming || `<div class="dz-empty">Drop players here to send them to ${t}</div>`}</div>
      ${picksBlock(t, x)}
      <div class="dverd">${!A.active ? "" : x.ok ? `✓ legal · room ${E.fmtM(Math.max(0, x.room - x.inTot))}` : x.errs.map((e) => "✕ " + esc(shortMsg(e))).join("<br>") + fixList(x.fixes)}</div>
      <div class="dlist">${sortRoster(t).map((p) => card(p, t, sent.has(p.player))).join("")}</div>
    </section>`;
  }).join("");
  return `<div class="dboard">${cols}${ST.teams.length < 4 ? `<button class="dcol-add" data-addteam>+<br>team</button>` : ""}</div>${pickFoot()}`;
}
function wireD(root) {
  let dragging = null;
  root.querySelectorAll("[data-drag]").forEach((c) => {
    c.ondragstart = (e) => { dragging = c.dataset.drag; e.dataTransfer.effectAllowed = "move"; c.classList.add("lift"); };
    c.ondragend = () => { c.classList.remove("lift"); root.querySelectorAll(".dcol").forEach((d) => d.classList.remove("hover")); };
    c.ondblclick = () => { const [t, n] = c.dataset.drag.split("|"); toggleSend(t, n); };
  });
  root.querySelectorAll(".dmove").forEach((s) => { s.onclick = (e) => e.stopPropagation(); s.onchange = () => { if (s.value === s.dataset.k.split("|")[0]) delete ST.send[s.dataset.k]; else ST.send[s.dataset.k] = s.value; changed(); }; });
  root.querySelectorAll("[data-drop]").forEach((col) => {
    col.ondragover = (e) => { e.preventDefault(); col.classList.add("hover"); };
    col.ondragleave = (e) => { if (!col.contains(e.relatedTarget)) col.classList.remove("hover"); };
    col.ondrop = (e) => {
      e.preventDefault(); if (!dragging) return;
      const [t, n] = dragging.split("|"), dest = col.dataset.drop;
      if (dest === t) delete ST.send[dragging]; else ST.send[dragging] = dest;
      dragging = null; changed();
    };
  });
}

/* ---------------- shell ---------------- */
const VIEWS = {
  a: [viewA, null, "Every number on screen: payroll before and after, how much salary each team may still take in, and the full roster to tick."],
  b: [viewB, wireB, "Search any player to add him. The deal reads as lines of who sends whom, and the verdict offers one-tap fixes."],
  c: [viewC, wireC, "Each team as a salary bar against the cap, tax and aprons. The black line is the most it can take in."],
  d: [viewD, wireD, "Drag a player onto another team to send him there (on a phone, use the menu on each card)."],
};
let V = (location.hash.match(/v=([abcd])/) || [])[1] || "a";
/* Log the trade someone built (event "trade_built"), once they pause for 4 seconds or leave, so it
   is one event per finished idea and not one per click. The example and repeats are skipped. */
let logTimer = null, logEdits = 0, lastLogged = "";
function tradeText() {
  return SHARE.sides(ST).map((s) => {
    const got = [...s.sends.map((p) => p.player + (ST.teams.length > 2 ? ` to ${p.to}` : "")),
      ...Object.entries(ST.picks).filter(([, v]) => v.from === s.team).map(([pk, v]) => { const [y, r, o] = pk.split("-"); return `${y} ${o} ${r === "1" ? "1st" : "2nd"}${ST.teams.length > 2 ? ` to ${v.to}` : ""}`; }),
      ...(cashOf(s.team) ? [`${E.fmtM(cashOf(s.team).amt)} cash`] : [])];
    return got.length ? `${s.team} sends ${got.join(", ")}` : "";
  }).filter(Boolean).join("; ");
}
function queueLog() { logEdits++; clearTimeout(logTimer); logTimer = setTimeout(logTrade, 4000); }
function logTrade(leaving) {
  clearTimeout(logTimer); logTimer = null;
  try {
    if (!logEdits || !window.capTrack) return;
    const senders = ST.teams.filter((t) => outOf(t).length || picksOut(t).length || cashOf(t));
    if (!senders.length) return;
    const code = SHARE.encode(ST), ex = structuredClone(EXAMPLE); cleanState(ex);
    if (code === lastLogged || code === SHARE.encode(ex)) return;
    const v = SHARE.verdict(ST);
    capTrack("trade_built", {
      trade: tradeText(), teams: [...ST.teams].sort().join(","), team_count: ST.teams.length,
      players: Object.keys(ST.send), picks: Object.keys(ST.picks), two_way: senders.length > 1,
      status: v.status || (v.legal ? "legal" : "illegal"), reasons: [...new Set((v.errors || []).map((f) => f.code))],
      edits: logEdits, view: V, code,
    }, leaving === true ? { transport: "sendBeacon", send_instantly: true } : undefined);
    lastLogged = code; logEdits = 0;
  } catch (e) { /* logging must never break the page */ }
}
addEventListener("pagehide", () => { if (logTimer) logTrade(true); });
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden" && logTimer) logTrade(true); });
function changed() { normCash(); save(); SHARED_NOTE = ""; if (/[#&]t=/.test(location.hash)) history.replaceState(null, "", "#v=" + V); render(); queueLog(); }
function render(keepFocus) {
  const root = $("#vroot"), A = analyze();
  const [view, wire, blurb] = VIEWS[V];
  const pos = keepFocus && document.activeElement?.id === "bq" ? document.activeElement.selectionStart : null;
  root.className = "v-" + V;
  const share = A.active ? `<div class="shr-bar">${SHARED_NOTE ? `<span class="shr-opened">${esc(SHARED_NOTE)}</span>` : ""}${SHARE.button(ST, "machine", "Share this trade")}</div>` : (SHARED_NOTE ? `<div class="shr-bar"><span class="shr-opened">${esc(SHARED_NOTE)}</span></div>` : "");
  root.innerHTML = share + view(A) + (A.active ? SHARE.futureTable(ST) : "");
  $("#vblurb").textContent = blurb;
  wireCommon(root); wirePicks(root); wire && wire(root);
  // next seasons' books for every team in the deal, before and after (multiyear.js)
  if (window.MY) MY.renderTrade($("#vfuture"), ST.teams.map((t) => ({ abbr: t, outgoing: outOf(t), incoming: inOf(t) })));
  if (pos !== null) { const q = $("#bq"); q.focus(); q.setSelectionRange(pos, pos); }
  document.querySelectorAll("#vtabs button").forEach((b) => b.classList.toggle("on", b.dataset.v === V));
}
document.querySelectorAll("#vtabs button").forEach((b) => (b.onclick = () => { V = b.dataset.v; window.capTrack && capTrack("variant_switch", { page: "trade_machine", variant: V }); history.replaceState(null, "", "#v=" + V); cOpen = null; render(); }));
$("#vExample").onclick = () => { ST = structuredClone(EXAMPLE); cleanState(ST); changed(); };
$("#vReset").onclick = () => { ST = { teams: ST.teams.slice(0, 2), send: {}, picks: {} }; changed(); };
render();
addEventListener("hashchange", () => { if (openShared()) { cOpen = null; render(); return; } const m = location.hash.match(/v=([abcd])/); if (m && m[1] !== V) { V = m[1]; cOpen = null; render(); } });
