/* Trade solver, "Plan" goal: a short sequence of trades toward a goal, each checked on the league
   the earlier trades leave behind (planner.js). Loaded after solver-variants.js and before goals.js,
   which registers viewPlan / wirePlan in GOAL_VIEWS. */
/* The built-in example (shown until someone changes the form). The old one, DEN under the 2nd apron
   then Derrick White, stopped finding a plan as DEN's payroll moved. Each example here is "get under
   the 1st apron, then get a player", picked on the Dec 17 data because the plan it finds clears the
   line with room to spare: DEN ends step 1 about $3M under the 1st apron and $8.5M under after the
   Norman Powell trade, both steps legal; the others clear it by $2M or more. Daily data drift (trades,
   signings) can still break one, so: the page shows the first example whose team is still over its
   line and whose target is still on the team named, and if the search for an untouched example finds
   no plan, it moves on to the next one and says so (runPlan). The last is a plain "get a player". */
const PLAN_EXAMPLES = [
  { kind: "under", team: "DEN", targets: ["CHI|Norman Powell", ""], line: "apron1" },
  { kind: "under", team: "NYK", targets: ["OKC|Aday Mara", ""], line: "apron1" },
  { kind: "under", team: "OKC", targets: ["POR|Robert Williams", ""], line: "apron1" },
  { kind: "under", team: "GSW", targets: ["IND|Kelly Oubre Jr.", ""], line: "apron1" },
  { kind: "get", team: "DEN", targets: ["CHI|Norman Powell", ""], line: "apron1" },
].map((x) => ({ stay: true, maxMoves: 2, tol: 0.5, maxOut: 3, ...x }));
const plExampleOk = (x) => {
  if (!R[x.team] || !x.targets[0] || !P(x.targets[0])) return false;
  if (x.kind !== "under") return true;
  return (x.line === "tax" ? E.teamSalary(x.team) : E.apronSalary(x.team)) > E.LINES[x.line]();
};
const plExampleAt = (from) => { for (let i = from; i < PLAN_EXAMPLES.length; i++) if (plExampleOk(PLAN_EXAMPLES[i])) return i; return -1; };
let plExample = plExampleAt(0);      // index of the example on the form, or -1 once the form is changed
const PLAN_SAVED = JSON.parse(localStorage.getItem("sv-plan") || "null");
let PLQ = PLAN_SAVED ? Object.assign(structuredClone(PLAN_EXAMPLES[0]), PLAN_SAVED) : structuredClone(PLAN_EXAMPLES[Math.max(0, plExample)]);
if (PLAN_SAVED) plExample = -1;
let PLR = null, plSel = 0, plFocus = null, plCancel = false;
const savePLQ = () => { plExample = -1; localStorage.setItem("sv-plan", JSON.stringify(PLQ)); };
const PLAN_BLURB = "Plan. A short sequence of trades toward a goal, such as getting under an apron and then trading for a player. Each trade is checked on the league the earlier trades leave behind: payroll, aprons, hard caps it triggers, exceptions used and players who can't be combined yet.";
const plKey = () => JSON.stringify([PLQ, [...KEEP], ALLOW_CORE, window.CAP_TODAY || ""]);
const plTargets = () => (PLQ.kind === "two" ? PLQ.targets.slice(0, 2) : PLQ.targets.slice(0, 1)).filter(Boolean);
const plGoal = () => ({ kind: PLQ.kind, team: PLQ.team, targets: plTargets(), line: PLQ.kind === "under" ? PLQ.line : null, stay: PLQ.kind === "under" && !!PLQ.stay });
const STATUS_TAG = {
  legal: `<span class="real ok">legal</span>`,
  conditional: `<span class="real cond" title="Legal once a team waives a player or signs one (roster limits)">needs a roster move</span>`,
  uncertain: `<span class="real meh" title="Legal on our payroll numbers, but not at one end of a team's payroll range">close call</span>`,
};
const plSelect = (key, opts) => `<select data-pl="${key}">${opts.map(([v, l]) => `<option value="${v}" ${String(PLQ[key]) === String(v) ? "selected" : ""}>${l}</option>`).join("")}</select>`;
function plSlot(i) {
  const k = PLQ.targets[i], p = k ? P(k) : null;
  if (p) return `<span class="schip">${av(p, 24)}<span>${esc(p.player)}<small>${p.team} · ${E.fmtM(p.salary)} · ${pW(p)}</small></span><button class="x" data-plrm="${i}" aria-label="Remove">×</button></span>`;
  return `<div class="ssearch pl-search" data-slot="${i}"><input placeholder="${i ? "Second player…" : "Search a player…"}" autocomplete="off"><div class="sdrop"></div></div>`;
}

function viewPlan() {
  const teams = TEAMS.map((t) => [t, `${t} · ${E.fmtM(E.teamSalary(t))}`]);
  const goal = PLQ.kind === "under"
    ? `<span class="aq-w">get under</span>${plSelect("line", [["apron2", "the 2nd apron"], ["apron1", "the 1st apron"], ["tax", "the tax"]])}<span class="aq-w">then get</span><div class="aq-t">${plSlot(0)}</div>
       <label class="pl-chk"><input type="checkbox" data-plc="stay" ${PLQ.stay ? "checked" : ""}> and stay under</label>`
    : PLQ.kind === "two" ? `<span class="aq-w">get</span><div class="aq-t">${plSlot(0)}</div><span class="aq-w">and</span><div class="aq-t">${plSlot(1)}</div>`
    : `<span class="aq-w">get</span><div class="aq-t">${plSlot(0)}</div>`;
  const q = `<div class="aq pl-q"><span class="aq-w">Plan for</span>${plSelect("team", teams)}<span class="aq-w">to</span>${plSelect("kind", [["get", "get a player"], ["under", "get under, then get a player"], ["two", "get two players"]])}</div>
    <div class="aq pl-q pl-q2">${goal}</div>
    <div class="g-opts"><span>Up to ${plSelect("maxMoves", [[2, "2 trades"], [3, "3 trades"]])}</span><span>Send up to ${plSelect("maxOut", [[2, "2 players"], [3, "3 players"], [4, "4 players"]])} for a target</span>
      <span>Partners give up at most ${plSelect("tol", [[0.25, "a quarter win"], [0.5, "half a win"], [1, "1 win"], [2, "2 wins"]])} per trade</span>
      <span class="pl-run"><button class="btn primary pl-go" ${PLR && PLR.running ? "disabled" : ""}>${PLR && PLR.running ? "Searching…" : "Find a plan"}</button>${PLR && PLR.running ? `<button class="btn pl-stop">Cancel</button>` : ""}</span></div>`;
  const ready = plTargets().length === (PLQ.kind === "two" ? 2 : 1);
  if (!ready) return q + `<div class="sv-empty">Pick ${PLQ.kind === "two" ? "two players" : "the player you want"}. Cap Lab looks for a short sequence of legal trades that gets ${PLQ.team} there, including a trade that makes room first when that's what it takes.</div>`;
  if (!PLR) return q + `<div class="sv-empty">Press <b>Find a plan</b>. The search takes a few seconds.</div>`;
  if (PLR.running) return q + `<div class="sv-empty pl-prog">Searching ${PLQ.team}'s plans…</div>`;
  if (PLR.error) return q + `<div class="sv-empty">${esc(PLR.error)}</div>`;
  const res = PLR.res, stale = !PLR.shared && PLR.key !== plKey();
  const note = (stale ? `<p class="note">Your settings changed since this search. Press Find a plan to search again.</p>` : "")
    + (PLR.skipped && !stale ? `<p class="note">The example (${esc(PLR.skipped)}) found no plan on today's league, so this is the next example.</p>` : "");
  const bounded = `<p class="caveat"><b>A bounded search, not a proof.</b> Up to ${res.bounds.maxMoves} trades, the ${res.bounds.perStep} cheapest options at each step and the ${res.bounds.beam} cheapest partial plans at each depth, so a cheaper plan can exist. Ranked by wins ${PLQ.team} gives up this season, trade by trade (a gain in one trade doesn't offset a loss in another), plus half a win for each trade beyond one per player. A trade that makes room is kept only when the next trade is illegal without it. Every plan shown was replayed from ${PLR.shared ? "today's" : "the starting"} league, each trade checked on the league the trades before it leave.</p>`;
  if (res.closed) return q + `<div class="sv-empty">The trade deadline (Feb 11) has passed, so there is nothing to plan until the season ends.</div>`;
  if (!res.plans.length) return q + note + `<div class="sv-empty"><b>No plan found within these limits.</b> Try 3 trades, sending more players, or letting partners give up more. ${res.stats.complete ? "" : `Checked ${res.stats.checked.toLocaleString()} trades.`}</div>` + bounded;
  const sel = Math.min(plSel, res.plans.length - 1), plan = res.plans[sel];
  const best = res.plans[0];
  const head = PLR.shared ? `<div class="a-sum pl-sum"><div><b class="big">${plan.steps.length}</b> trade${plan.steps.length > 1 ? "s" : ""}<small>a shared plan, replayed on today's league</small></div><div><b class="big">${fmtW(plan.net)}</b> for ${plan.team}<small>net wins this season, all trades</small></div><div><b class="big">${STATUS_WORD[plan.verified.status]}</b><small>worst step</small></div></div>`
    : `<div class="a-sum pl-sum"><div><b class="big">${res.plans.length}</b> plan${res.plans.length > 1 ? "s" : ""}<small>${res.stats.checked.toLocaleString()} trades checked in ${(res.stats.ms / 1000).toFixed(1)}s</small></div>
    <div><b class="big">${best.cost.toFixed(1)}W</b> given up<small>by ${PLQ.team} in the top plan (net ${fmtW(best.net)})</small></div>
    <div><b class="big">${res.direct === 0 ? "No" : res.direct == null ? "--" : "Yes"}</b> one trade enough?<small>${res.direct === 0 ? "no single legal trade found within these limits" : res.direct ? "a single trade works too" : "the goal needs a first step"}</small></div></div>`;
  const tabs = res.plans.length > 1 ? `<div class="a-filt pl-tabs">${res.plans.map((p, i) => `<button class="${i === sel ? "on" : ""}" data-plan="${i}">Plan ${i + 1} · ${p.steps.length} trade${p.steps.length > 1 ? "s" : ""} · ${fmtW(p.net)}</button>`).join("")}</div>` : "";
  return q + note + head + bounded + tabs + planView(plan);
}
const STATUS_WORD = { legal: "Legal", conditional: "Legal + move", uncertain: "Close call" };
/* wins change per team in a step */
function stepDelta(plan, i) {
  const d = {}, s = plan.verified.steps[i];
  for (const side of s.sides) d[side.abbr] = side.incoming.reduce((a, p) => a + E.valOf(p), 0) - side.outgoing.reduce((a, p) => a + E.valOf(p), 0);
  return d;
}
function planView(plan) {
  const code = PLAN.encode(plan), team = plan.team, ver = plan.verified, n = plan.steps.length;
  const cards = plan.steps.map((s, i) => stepCard(plan, i, code)).join("");
  const fin = PLAN.teamView(ver.final, team), start = PLAN.teamView(PLR.res.start, team);
  const got = plTargetsOf(plan).map((k) => k.split("|")[1]);
  const total = plan.steps.reduce((a, s, i) => a + stepDelta(plan, i)[team], 0);
  const final = `<div class="ocard pl-final"><div class="oc-h"><b>Where ${team} ends</b>${STATUS_TAG[ver.status] || ""}</div>
    <p class="ps-why">${got.length ? `${esc(got.join(" and "))} ${got.length > 1 ? "are" : "is"} on ${team}` : ""}${plan.goal.kind === "under" ? `${got.length ? ", " : ""}${plan.goal.stay ? "and it stays" : "after getting"} under ${E.LINE_LABEL[plan.goal.line]}` : ""}, after ${n} trade${n > 1 ? "s" : ""} (${E.niceDate(ver.steps[0].date)}${n > 1 ? " to " + E.niceDate(ver.steps[n - 1].date) : ""}). ${team} ${dW(total)} this season.</p>
    ${booksRows([[team, start, fin]])}
    <div class="shr-inline">${window.LEAN_CERT ? `<button class="btn pl-lean">Download Lean certificate</button>` : ""}<button class="btn pl-cert">Download plan certificate (JSON)</button><button class="btn pl-link">Copy plan link</button></div>
    <p class="note">The JSON certificate lists every trade, its date and the starting books of each team involved, so the plan can be checked again elsewhere. The Lean certificate is a file Lean machine-checks: every step legal on the books the steps before it leave, in date order (<a href="https://github.com/lblommesteyn/cap-lab-lean#check-a-certificate" target="_blank" rel="noopener">how to check it</a>).</p>
    <p class="note pl-lean-note" hidden></p></div>`;
  return `<div class="pl-steps">${cards}</div>${final}`;
}
const plTargetsOf = (plan) => plan.goal.targets || [];
function booksRows(rows) {
  const hc = (v) => (v.hardCap ? `hard cap: ${v.hardCap === "apron2" ? "2nd" : "1st"} apron` : "no hard cap");
  return `<div class="pl-books">${rows.map(([t, b, a]) => `<div class="pl-brow"><b>${t}</b>
    <span>payroll ${E.fmtM(b.teamSalary)} → <b>${E.fmtM(a.teamSalary)}</b></span>
    <span>apron salary ${E.fmtM(b.apronSalary)} → <b>${E.fmtM(a.apronSalary)}</b></span>
    <span class="vtier t-${a.tier}">${E.TIER_LABEL[a.tier]}</span>
    <span class="${a.hardCap !== b.hardCap ? "pl-new" : ""}">${hc(a)}${a.hardCap !== b.hardCap ? " (new)" : ""}</span></div>`).join("")}</div>`;
}
function stepCard(plan, i, code) {
  const s = plan.steps[i], v = plan.verified.steps[i], team = plan.team, d = stepDelta(plan, i);
  const partners = v.teams.filter((t) => t !== team);
  const mine = v.sides.find((x) => x.abbr === team);
  const legs = partners.map((P_) => {
    const sends = s.trade.moves.filter((m) => m.from === team && m.to === P_).map((m) => mine.outgoing.find((p) => p.player === m.player));
    const gets = s.trade.moves.filter((m) => m.from === P_ && m.to === team).map((m) => mine.incoming.find((p) => p.player === m.player));
    const other = s.trade.moves.filter((m) => m.from === P_ && m.to !== team);
    return `<div class="leg"><div class="leg-h">with <b>${P_}</b>${dW(d[P_] || 0)}</div>
      <div class="leg-c"><div><div class="bc-l">${team} sends</div>${sends.length ? sends.map((p) => prow(p, team, 26)).join("") : `<div class="of-none">nothing</div>`}</div>
      <div><div class="bc-l">${P_} sends</div>${gets.length ? gets.map((p) => prow(p, P_, 26)).join("") : `<div class="of-none">nothing</div>`}${other.length ? `<div class="of-none">${other.map((m) => esc(m.player) + " to " + m.to).join(", ")}</div>` : ""}</div></div></div>`;
  }).join("");
  // what the engine noted: hard caps triggered, exceptions used, roster moves, restrictions added
  const notes = v.r.findings.filter((f) => ["HARD_CAP_NEW", "TPE_USED", "ROSTER_MAX", "ROSTER_MIN", "POISON_PILL", "ROOM"].includes(f.code)).map((f) => esc(f.msg));
  const added = v.added.filter((x) => x.team === team);
  if (added.length) notes.push(`${esc(added.map((x) => x.player).join(", "))} can't be combined with other salaries until ${E.niceDate(added[0].until)} (acquired by trade).`);
  if (v.status === "uncertain" && v.v.teams && v.v.teams.length) notes.push(`Close call: depends on ${v.v.teams.join(", ")}'s exact payroll.`);
  const first = i === 0;
  return `<div class="ocard pstep ${plFocus === i ? "focus" : ""}" id="pstep-${i}">
    <div class="oc-h"><span class="ps-n">${i + 1}</span><b>${E.niceDate(v.date)}</b><small>with ${partners.join(", ")} · ${team} ${dW(d[team] || 0)}</small>${STATUS_TAG[v.status] || ""}</div>
    <p class="ps-why">${esc(PLAN.whyText(plan, i, plan.verified))}</p>
    <div class="legs">${legs}</div>
    ${notes.length ? `<ul class="ps-notes">${notes.map((x) => `<li>${x}</li>`).join("")}</ul>` : ""}
    <div class="bc-l">After this trade</div>${booksRows(v.teams.map((t) => [t, v.before[t], v.after[t]]))}
    <div class="shr-inline">${SHARE.button(PLAN.stepSt(s.trade), "plan", "Share step " + (i + 1), { code, step: i })}${first ? `<a class="btn" href="${esc(SHARE.link(PLAN.stepSt(s.trade)))}">Open in the Trade Machine</a>` : ""}</div>
    ${first ? "" : `<p class="note">Checked on the league after step${i > 1 ? "s 1 to " + i : " 1"}. The Trade Machine checks today's league, so later steps open as a plan link instead.</p>`}</div>`;
}

/* The search runs in plan-worker.js so the page stays responsive and Cancel stops it at once (the
   worker is terminated). The worker sends back each plan's steps; they are replayed here with
   PLAN.verifyPlan on the page's own snapshot of the same data and date, as search() does itself.
   Where a worker can't start, the search runs on the page, yielding between its engine calls. */
let plWorker = null, plWorkerBroken = false, plJob = null, plSeq = 0;
function plWorkerGet() {
  if (plWorker) return plWorker;
  const w = new Worker("plan-worker.js?v=" + (window.APP_V || "1"));
  w.onmessage = (e) => {
    const m = e.data, j = plJob;
    if (!j || m.id !== j.id) return;
    if (m.type === "progress") j.onProgress({ checked: m.checked });
    else if (m.type === "done") j.resolve(m.res);
    else if (m.type === "error") j.reject(new Error(m.message));
  };
  // the script itself failed to load (importScripts or workers unsupported): run on the page instead
  w.onerror = (e) => { e.preventDefault && e.preventDefault(); plWorkerBroken = true; plWorker = null; w.terminate(); if (plJob) plJob.reject(new Error("worker-unavailable")); };
  return (plWorker = w);
}
function plViaWorker(goal, opts, today, onProgress) {
  return new Promise((resolve, reject) => {
    const id = ++plSeq, done = (f) => (x) => { if (plJob && plJob.id === id) plJob = null; f(x); };
    plJob = { id, onProgress, resolve: done(resolve), reject: done(reject) };
    let w;
    try { w = plWorkerGet(); } catch (e) { plWorkerBroken = true; plJob.reject(new Error("worker-unavailable")); return; }
    w.postMessage({ type: "run", id, goal, opts, today });
  });
}
function plStop() {
  plCancel = true;
  if (plJob) { if (plWorker) { plWorker.terminate(); plWorker = null; } plJob.reject(new Error("cancelled")); }
}
async function plSearch(goal, opts, onProgress) {
  const today = window.CAP_TODAY || E.today(), start = PLAN.snapshot(today);
  if (!plWorkerBroken && typeof Worker !== "undefined") {
    try {
      const w = await plViaWorker(goal, opts, today, onProgress), plans = [];
      for (const p of w.plans) { const ver = PLAN.verifyPlan(p, start); if (ver.ok) { p.verified = ver; plans.push(p); } }
      return { ...w, plans, start };
    } catch (e) { if (e.message !== "worker-unavailable") throw e; }
  }
  return PLAN.search(goal, { ...opts, start, onProgress,
    pause: () => new Promise((r, j) => setTimeout(() => (plCancel ? j(new Error("cancelled")) : r()), 0)) });
}
async function runPlan() {
  const key = plKey();
  PLR = { running: true, key };
  plSel = 0; plFocus = null; plCancel = false;
  render();
  const t0 = performance.now();
  try {
    const res = await plSearch(plGoal(), { maxMoves: +PLQ.maxMoves, tol: +PLQ.tol, maxOut: +PLQ.maxOut, keep: [...KEEP], allowCore: ALLOW_CORE },
      (st) => { const el = document.querySelector(".pl-prog"); if (el) el.textContent = `Searching ${PLQ.team}'s plans… ${st.checked.toLocaleString()} trades checked`; });
    // an untouched example that finds nothing on today's data: show the next one that does
    if (!res.plans.length && !res.closed && plExample >= 0 && GOAL === "plan") {
      const next = plExampleAt(plExample + 1);
      if (next >= 0) {
        const was = `${PLQ.team}: ${PLQ.kind === "under" ? "get under " + E.LINE_LABEL[PLQ.line] + ", then get " : "get "}${plTargets().map((k) => k.split("|")[1]).join(" and ")}`;
        plExample = next; PLQ = structuredClone(PLAN_EXAMPLES[next]);
        await runPlan();
        if (PLR && PLR.res) PLR.skipped = was;
        if (GOAL === "plan") render();
        return;
      }
    }
    PLR = { key, res };
    window.capTrack && capTrack("plan_search", { team: PLQ.team, kind: PLQ.kind, plans: res.plans.length, moves: res.plans[0] ? res.plans[0].steps.length : 0, ms: Math.round(performance.now() - t0) });
  } catch (e) {
    PLR = e.message === "cancelled" ? null : { key, error: "Search error: " + e.message };
  }
  if (GOAL === "plan") render();
}
function wirePlan(root) {
  root.querySelectorAll("select[data-pl]").forEach((s) => (s.onchange = () => {
    const k = s.dataset.pl, v = s.value;
    PLQ[k] = ["maxMoves", "maxOut", "tol"].includes(k) ? +v : v;
    if (k === "team") PLQ.targets = PLQ.targets.map((x) => (x && x.startsWith(v + "|") ? "" : x));
    if (k === "kind" && v === "two" && PLQ.maxMoves < 2) PLQ.maxMoves = 2;
    savePLQ(); if (PLR && PLR.shared) PLR = null; render();
  }));
  root.querySelectorAll("[data-plc]").forEach((c) => (c.onchange = () => { PLQ[c.dataset.plc] = c.checked; savePLQ(); render(); }));
  root.querySelectorAll("[data-plrm]").forEach((b) => (b.onclick = () => { PLQ.targets[+b.dataset.plrm] = ""; savePLQ(); render(); }));
  root.querySelectorAll(".pl-search").forEach((box) => {
    const q = $("input", box), drop = $(".sdrop", box), slot = +box.dataset.slot;
    const draw = () => {
      const res = document.activeElement === q && q.value.trim().length >= 1 ? searchPlayers(q.value, new Set(PLQ.targets.filter(Boolean))).filter((p) => p.team !== PLQ.team) : [];
      drop.innerHTML = res.length ? `<div class="bdrop">${res.map((p) => `<button data-pick="${esc(p.team + "|" + p.player)}">${av(p, 26)}<span>${esc(p.player)}</span><em>${p.team}</em><small>${E.fmtM(p.salary)} · ${pW(p)}</small></button>`).join("")}</div>` : "";
      drop.querySelectorAll("[data-pick]").forEach((b) => (b.onmousedown = (e) => { e.preventDefault(); while (PLQ.targets.length <= slot) PLQ.targets.push(""); PLQ.targets[slot] = b.dataset.pick; savePLQ(); render(); }));
    };
    q.oninput = draw; q.onfocus = draw; q.onblur = () => setTimeout(draw, 0);
    window.FUZZ.keys(q, () => drop, (b) => b.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
  });
  const go = $(".pl-go", root); if (go) go.onclick = runPlan;
  const stop = $(".pl-stop", root); if (stop) stop.onclick = () => { stop.disabled = true; plStop(); };
  root.querySelectorAll(".pl-tabs [data-plan]").forEach((b) => (b.onclick = () => { plSel = +b.dataset.plan; plFocus = null; render(); }));
  const plan = PLR && PLR.res && PLR.res.plans[Math.min(plSel, PLR.res.plans.length - 1)];
  const cert = $(".pl-cert", root);
  if (cert && plan) cert.onclick = () => {
    const c = PLAN.certificate(plan, PLR.res.start), blob = new Blob([JSON.stringify(c, null, 2)], { type: "application/json" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `cap-lab-plan-${plan.team}-${c.start.date}.json`; a.click();
    window.capTrack && capTrack("plan_certificate", { team: plan.team, steps: plan.steps.length });
  };
  const lc = $(".pl-lean", root);
  if (lc && plan) lc.onclick = () => {
    const note = $(".pl-lean-note", root);
    note.hidden = false;
    try {
      const c = LEAN_CERT.planCert(plan, PLR.res.start);
      LEAN_CERT.download(c);
      note.textContent = `Downloaded ${c.filename} (${c.lines} lines).`;
      window.capTrack && capTrack("plan_lean_certificate", { team: plan.team, steps: plan.steps.length });
    } catch (e) { note.textContent = "Couldn't write a Lean certificate for this plan: " + e.message; }
  };
  const ln = $(".pl-link", root);
  if (ln && plan) ln.onclick = async () => {
    const url = planLink(PLAN.encode(plan));
    try { await navigator.clipboard.writeText(url); ln.textContent = "Copied"; } catch (e) { prompt("Plan link", url); }
  };
  if (plFocus !== null) { const el = document.getElementById("pstep-" + plFocus); if (el) setTimeout(() => el.scrollIntoView({ block: "start" }), 0); }
}
const planLink = (code, step) => location.href.replace(/[#?].*$/, "").replace(/[^/]*$/, "") + "index.html#g=plan&p=" + code + (step !== undefined ? "&s=" + step : "");
/* a shared plan (#g=plan&p=...): replay it on today's league and show it */
function openSharedPlan() {
  const m = location.hash.match(/[#&]p=([A-Za-z0-9_-]+)/);
  if (!m) return;
  const plan = PLAN.decode(m[1]);
  if (!plan) { PLR = { error: "This plan link can't be read." }; return; }
  const start = PLAN.snapshot(), ver = PLAN.verifyPlan(plan, start);
  plExample = -1;
  Object.assign(PLQ, { team: plan.team, kind: plan.goal.kind, line: plan.goal.line || PLQ.line, stay: plan.goal.stay, targets: [...plan.goal.targets, "", ""].slice(0, 2) });
  if (!ver.ok) { PLR = { error: `This plan no longer works on today's league (${ver.error}). Rosters or payrolls have changed since it was shared.` }; return; }
  plan.verified = ver;
  const ds = plan.steps.map((s, i) => stepDelta(plan, i)[plan.team] || 0);
  plan.cost = ds.reduce((a, d) => a + Math.max(0, -d), 0); plan.net = ds.reduce((a, d) => a + d, 0);
  PLR = { shared: true, res: { plans: [plan], start, stats: { checked: 0, ms: 0, complete: 1 }, bounds: { maxMoves: 3, perStep: 6, beam: 8 } } };
  const s = location.hash.match(/[#&]s=(\d)/);
  plFocus = s ? Math.min(+s[1], plan.steps.length - 1) : null;
}
/* share one step: the card and verdict use the league state before that step */
window.PLAN_UI = {
  shareStep(code, i, from) {
    const plan = PLAN.decode(code);
    const ver = plan && PLAN.verifyPlan(plan, PLAN.snapshot());
    const st = plan && PLAN.stepSt(plan.steps[i].trade);
    if (!ver || !ver.ok || !ver.steps[i]) { if (st) SHARE.open(st, from); return; }
    SHARE.open(st, from, { url: planLink(code, i), run: (f) => PLAN.withState(ver.steps[i].stateBefore, f),
      label: `Plan step ${i + 1} of ${plan.steps.length} · ${E.niceDate(ver.steps[i].date)}`,
      note: "The link reopens the whole plan at this step. Each step is checked on the league the steps before it leave." });
  },
};
if (/g=plan/.test(location.hash)) openSharedPlan();
