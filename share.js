/* Sharing a trade: a link that reopens it in the Trade Machine, a PNG card, a
   pre-filled post on X, and each team's salary change in future seasons.
   A trade is the Trade Machine's state: { teams: [abbr], send: { "TEAM|Player": destAbbr },
   picks?: { "2028-1-ATL": { from, to, prot? } }, cash?: { TEAM: { amt, to } } }. The card and
   the card and the post text list picks and cash with the players; the future table is salaries only. */
(function () {
  const E = () => window.ENG, R = () => window.ROSTERS;
  const SEASON0 = 2026, NSEASONS = 6;
  const season = (i) => `${SEASON0 + i}-${String(SEASON0 + i + 1).slice(2)}`;
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const find = (team, name) => (R()[team] || []).find((p) => p.player === name);

  /* ---------- link encoding: base64url of a compact JSON ---------- */
  const b64u = (s) => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const unb64u = (s) => decodeURIComponent(escape(atob(s.replace(/-/g, "+").replace(/_/g, "/"))));
  function encode(st) {
    const moves = Object.entries(st.send).map(([key, to]) => { const i = key.indexOf("|"); return [key.slice(0, i), key.slice(i + 1), to]; });
    const o = { t: st.teams, m: moves };
    // draft picks ["2028-1-ATL", from, to, prot?] and cash [team, dollars, to], only when present
    const pk = Object.entries(st.picks || {}).map(([key, v]) => (v.prot ? [key, v.from, v.to, v.prot] : [key, v.from, v.to]));
    const cs = Object.entries(st.cash || {}).filter(([, c]) => c && c.amt > 0).map(([t, c]) => [t, c.amt, c.to]);
    if (pk.length) o.p = pk;
    if (cs.length) o.c = cs;
    return b64u(JSON.stringify(o));
  }
  /* Returns { st, dropped } or null. Unknown teams make it null; players no longer on
     that roster (traded, waived) are dropped and reported, so an old link still opens. */
  function decode(str) {
    let o;
    try { o = JSON.parse(unb64u(String(str))); } catch (e) { return null; }
    if (!o || !Array.isArray(o.t) || !Array.isArray(o.m)) return null;
    const teams = [...new Set(o.t)];
    if (teams.length < 2 || teams.length > 4 || !teams.every((t) => typeof t === "string" && R()[t])) return null;
    const send = {}, dropped = [];
    for (const mv of o.m) {
      if (!Array.isArray(mv) || mv.length !== 3) return null;
      const [from, name, to] = mv.map(String);
      if (!teams.includes(from) || !teams.includes(to) || from === to) return null;
      if (!find(from, name)) { dropped.push(name); continue; }
      send[from + "|" + name] = to;
    }
    const picks = {}, cash = {};
    for (const x of Array.isArray(o.p) ? o.p : []) {
      if (!Array.isArray(x) || x.length < 3 || !/^\d{4}-[12]-[A-Z]{3}$/.test(String(x[0]))) return null;
      const [key, from, to, prot] = x;
      if (!teams.includes(from) || !teams.includes(to) || from === to) return null;
      if (prot !== undefined && (!prot || typeof prot !== "object" || Array.isArray(prot))) return null;
      picks[key] = prot ? { from, to, prot } : { from, to };
    }
    for (const x of Array.isArray(o.c) ? o.c : []) {
      if (!Array.isArray(x) || x.length !== 3) return null;
      const [t, amt, to] = x;
      if (!teams.includes(t) || !teams.includes(to) || t === to || !(Number.isFinite(amt) && amt > 0)) return null;
      cash[t] = { amt: Math.round(amt), to };
    }
    return { st: { teams, send, ...(Object.keys(picks).length ? { picks } : {}), ...(Object.keys(cash).length ? { cash } : {}) }, dropped };
  }
  const base = () => location.href.replace(/[#?].*$/, "").replace(/[^/]*$/, "");
  const link = (st) => base() + "machine.html#t=" + encode(st);

  /* ---------- who gets what ---------- */
  function sides(st) {
    return st.teams.map((t) => {
      const gets = [], sends = [];
      for (const [key, to] of Object.entries(st.send)) {
        const i = key.indexOf("|"), from = key.slice(0, i), name = key.slice(i + 1), p = find(from, name);
        if (!p) continue;
        if (to === t) gets.push({ team: from, ...p });
        if (from === t) sends.push({ team: from, ...p, to });
      }
      return { team: t, gets, sends, extras: extrasFor(st, t) };
    }).filter((s) => s.gets.length || s.sends.length || s.extras.length);
  }
  /* picks and cash a team receives, labelled for the card and the post: "2028 TOR 1st" + "top-10 protected · from TOR" */
  // protection wording comes from picks.js, exactly as the Trade Machine shows it
  const protWords = (ref) => {
    const PE = window.PICKS_ENG;
    try { if (PE) return PE.protText(PE.protOf(ref, PE.slot(ref))); } catch (e) {}
    return ref.prot ? `top-${ref.prot.top} protected` : "";
  };
  function extrasFor(st, t) {
    const out = [];
    for (const [key, v] of Object.entries(st.picks || {})) {
      if (v.to !== t) continue;
      const [y, r, orig] = key.split("-");
      const ref = v.prot ? { y: +y, r: +r, orig, prot: v.prot } : { y: +y, r: +r, orig };
      out.push({ kind: "pick", label: `${y} ${orig} ${+r === 1 ? "1st" : "2nd"}`, sub: [protWords(ref), `from ${v.from}`].filter(Boolean).join(" · ") });
    }
    for (const [from, c] of Object.entries(st.cash || {}))
      if (c && c.to === t && c.amt > 0) out.push({ kind: "cash", label: `$${(c.amt / 1e6).toFixed(1)}M cash`, sub: `from ${from}` });
    return out;
  }
  /* picks and cash in the Trade Machine's shape, so the verdict here matches the Trade Machine's */
  const pkRefs = (st, t, dir) => Object.entries(st.picks || {}).filter(([, v]) => v[dir] === t).map(([key, v]) => {
    const [y, r, orig] = key.split("-");
    return v.prot ? { y: +y, r: +r, orig, prot: v.prot } : { y: +y, r: +r, orig };
  });
  const cashTo = (st, t) => Object.values(st.cash || {}).reduce((a, c) => a + (c && c.to === t ? c.amt : 0), 0);
  function verdict(st) {
    const v = E().robustVerdict(st.teams.map((t) => ({
      abbr: t,
      cashOut: (st.cash && st.cash[t] && st.cash[t].amt) || 0, cashIn: cashTo(st, t),
      picksOut: pkRefs(st, t, "from"), picksIn: pkRefs(st, t, "to"),
      outgoing: Object.keys(st.send).filter((k) => k.startsWith(t + "|")).map((k) => ({ team: t, ...find(t, k.slice(t.length + 1)) })),
      incoming: Object.keys(st.send).filter((k) => st.send[k] === t).map((k) => { const f = k.slice(0, k.indexOf("|")); return { team: f, ...find(f, k.slice(f.length + 1)) }; }),
    })).filter((s) => s.outgoing.length || s.incoming.length || s.cashOut || s.cashIn || s.picksOut.length || s.picksIn.length));
    // legal only when our numbers and both ends of every payroll range agree; close when they don't
    return { legal: v.legal, close: v.close || v.status === "uncertain", status: v.status, needs: v.needs, errors: v.r.findings.filter((f) => f.sev === "error"), teams: v.teams };
  }

  /* ---------- future seasons: salary in minus salary out, per team ---------- */
  const yrsOf = (p) => (p.yrs && p.yrs.length ? p.yrs : [p.salary]);
  const optAt = (p, i) => (i > 0 && p.opt && (p.opt[i] === "P" || p.opt[i] === "T") ? p.opt[i] : "");   // this season's options are already decided
  function future(st) {
    return sides(st).map((s) => {
      const net = Array(NSEASONS).fill(0), inn = Array(NSEASONS).fill(0), out = Array(NSEASONS).fill(0);
      for (const p of s.gets) yrsOf(p).forEach((y, i) => { if (i < NSEASONS) { inn[i] += y; net[i] += y; } });
      for (const p of s.sends) yrsOf(p).forEach((y, i) => { if (i < NSEASONS) { out[i] += y; net[i] -= y; } });
      return { team: s.team, net, inn, out, gets: s.gets, sends: s.sends };
    });
  }
  const lastSeason = (rows) => {
    let last = 0;
    for (const r of rows) for (const p of [...r.gets, ...r.sends]) last = Math.max(last, yrsOf(p).length - 1);
    return Math.min(last, NSEASONS - 1);
  };
  const m1 = (x) => (Math.abs(x) < 5e4 ? "--" : (x < 0 ? "−" : "+") + "$" + (Math.abs(x) / 1e6).toFixed(1) + "M");
  function futureTable(st) {
    const rows = future(st);
    if (!rows.length) return "";
    const n = lastSeason(rows) + 1;
    const cell = (p, i) => {
      const y = yrsOf(p)[i];
      return y == null ? `<td class="num fz-none">--</td>` : `<td class="num">$${(y / 1e6).toFixed(1)}M${optAt(p, i) ? `<sup title="${optAt(p, i) === "P" ? "player" : "team"} option">${optAt(p, i)}</sup>` : ""}</td>`;
    };
    const body = rows.map((r) => `<tbody>
      <tr class="fz-team"><th>${r.team}</th>${r.net.slice(0, n).map((x) => `<td class="num ${x > 5e4 ? "fz-up" : x < -5e4 ? "fz-down" : ""}"><b>${m1(x)}</b></td>`).join("")}</tr>
      ${r.gets.map((p) => `<tr><td class="fz-p">+ ${esc(p.player)} <small>from ${p.team}</small></td>${Array.from({ length: n }, (_, i) => cell(p, i)).join("")}</tr>`).join("")}
      ${r.sends.map((p) => `<tr class="fz-out"><td class="fz-p">− ${esc(p.player)} <small>to ${p.to}</small></td>${Array.from({ length: n }, (_, i) => cell(p, i)).join("")}</tr>`).join("")}
    </tbody>`).join("");
    return `<section class="fz"><div class="fz-h"><b>Future money</b><small>each team's salary change by season if this trade happens. P / T = player / team option.</small></div>
      <div class="fz-scroll"><table class="fz-t"><thead><tr><th></th>${Array.from({ length: n }, (_, i) => `<th class="num">${season(i)}</th>`).join("")}</tr></thead>${body}</table></div></section>`;
  }

  /* ---------- text for a post ---------- */
  function summary(st) {
    const s = sides(st), v = verdict(st);
    const lines = s.filter((x) => x.gets.length || x.extras.length).map((x) => `${x.team} gets ${[...x.gets.map((p) => p.player), ...x.extras.map((e) => e.label)].join(", ")}`);
    const tail = v.close ? "Close call under the 2026-27 CBA (depends on exact payrolls)." : v.status === "conditional" ? `Legal under the 2026-27 CBA once ${v.needs.map((n) => n.what).join(" and ")}.` : v.legal ? "Legal under the 2026-27 CBA." : "Not legal yet under the 2026-27 CBA.";
    let txt = lines.join("\n") + "\n\n" + tail + " Checked on Cap Lab:";
    // X counts any link as 23 characters; keep the post under 280
    while (txt.length + 24 > 280 && lines.length) { lines[lines.length - 1] = lines[lines.length - 1].replace(/, [^,]*$/, " + more"); txt = lines.join("\n") + "\n\n" + tail + " Checked on Cap Lab:"; if (!/,/.test(lines.join(""))) break; }
    return txt.slice(0, 255);
  }
  const xIntent = (st) => "https://x.com/intent/post?text=" + encodeURIComponent(summary(st)) + "&url=" + encodeURIComponent(link(st));

  /* ---------- PNG card (1200x675, the 16:9 X shows uncropped) ---------- */
  /* everything read from the league is read before the first await, so a caller can run card()
     inside a temporary league state (a plan step, planner.js) and get that state's verdict */
  async function card(st, label) {
    const s = sides(st), v = verdict(st), fut = future(st);
    const W = 1200, H = 675, c = document.createElement("canvas");
    c.width = W; c.height = H;
    const g = c.getContext("2d");
    try { await document.fonts.ready; } catch (e) {}
    const F = (w, s) => `${w} ${s}px Inter, system-ui, -apple-system, Segoe UI, sans-serif`;
    g.fillStyle = "#eceef2"; g.fillRect(0, 0, W, H);
    // header
    g.fillStyle = "#1b1f2b"; g.font = F(800, 30); g.fillText("Cap Lab", 56, 74);
    g.fillStyle = "#6b7180"; g.font = F(500, 20); g.fillText(label || "NBA trade check · 2026-27 rules", 196, 74);
    const badge = v.close ? "CLOSE CALL" : v.status === "conditional" ? "LEGAL WITH A MOVE" : v.legal ? "LEGAL" : "NOT LEGAL";
    g.font = F(800, 20); const bw = g.measureText(badge).width + 36;
    g.fillStyle = v.close ? "#b7791f" : v.status === "conditional" ? "#2d6cdf" : v.legal ? "#17a673" : "#e0483e"; roundRect(g, W - 56 - bw, 46, bw, 40, 20); g.fill();
    g.fillStyle = "#fff"; g.fillText(badge, W - 56 - bw + 18, 73);
    // team columns: who each team gets, then its salary change in every season the deal touches
    const cols = s.filter((x) => x.gets.length || x.sends.length || x.extras.length), gap = 20, small = cols.length >= 4;
    const items = (x) => [...x.gets, ...x.extras];
    const cw = (W - 112 - gap * (cols.length - 1)) / Math.max(1, cols.length);
    const last = lastSeason(fut), seasons = Array.from({ length: last + 1 }, (_, i) => i);
    const maxRows = 4, rowsUsed = Math.min(maxRows, Math.max(1, ...cols.map((x) => items(x).length)));
    const listH = 70 + rowsUsed * 60 + (cols.some((x) => items(x).length > maxRows) ? 26 : 0);
    const futH = 40 + seasons.length * 26, ch = Math.min(H - 116 - 120, listH + futH + 24), top = Math.round(110 + (H - 110 - 120 - ch) / 2);
    cols.forEach((x, i) => {
      const x0 = 56 + i * (cw + gap);
      g.fillStyle = "#fff"; roundRect(g, x0, top, cw, ch, 18); g.fill();
      g.fillStyle = "#1b1f2b"; g.font = F(800, 28); g.fillText(x.team + " gets", x0 + 24, top + 48);
      let y = top + 92;
      items(x).slice(0, maxRows).forEach((p) => {
        if (p.kind) {   // a pick or cash: a tag instead of initials, then its label and terms
          g.fillStyle = p.kind === "pick" ? "#fff4e5" : "#e8f6ef"; g.beginPath(); g.arc(x0 + 44, y - 8, 20, 0, Math.PI * 2); g.fill();
          g.fillStyle = p.kind === "pick" ? "#c2410c" : "#17a673"; g.font = F(800, 13); g.textAlign = "center"; g.fillText(p.kind === "pick" ? "PICK" : "$", x0 + 44, y - 3); g.textAlign = "left";
          g.fillStyle = "#1b1f2b"; g.font = F(700, small ? 18 : 21); g.fillText(fit(g, p.label, cw - 96), x0 + 76, y - 6);
          g.fillStyle = "#6b7180"; g.font = F(500, small ? 14 : 16); g.fillText(fit(g, p.sub, cw - 96), x0 + 76, y + 16);
          y += 60; return;
        }
        g.fillStyle = "#edf1fe"; g.beginPath(); g.arc(x0 + 44, y - 8, 20, 0, Math.PI * 2); g.fill();
        g.fillStyle = "#3d63d9"; g.font = F(700, 15); g.textAlign = "center"; g.fillText(E().initials(p.player), x0 + 44, y - 3); g.textAlign = "left";
        g.fillStyle = "#1b1f2b"; g.font = F(700, small ? 18 : 21); g.fillText(fit(g, p.player, cw - 96), x0 + 76, y - 6);
        const n = yrsOf(p).length;
        g.fillStyle = "#6b7180"; g.font = F(500, small ? 14 : 16);
        g.fillText(fit(g, small ? `${E().fmtM(p.salary)} · ${n === 1 ? "expiring" : n + " yrs"}` : `${E().fmtM(p.salary)} · ${n === 1 ? "expiring" : n + " yrs left"} · from ${p.team}`, cw - 96), x0 + 76, y + 16);
        y += 60;
      });
      if (items(x).length > maxRows) { g.fillStyle = "#6b7180"; g.font = F(600, 17); g.fillText(`+ ${items(x).length - maxRows} more`, x0 + 76, y - 12); }
      if (!items(x).length) { g.fillStyle = "#9ba1ad"; g.font = F(500, 18); g.fillText("nobody back (salary dump)", x0 + 24, y - 6); }
      // salary change by season
      const f = fut.find((r) => r.team === x.team), fy = top + listH;
      g.fillStyle = "#f4f5f8"; roundRect(g, x0 + 16, fy, cw - 32, futH, 12); g.fill();
      g.font = F(600, 14); g.fillStyle = "#6b7180"; g.fillText("Salary change", x0 + 32, fy + 24);
      seasons.forEach((si, k) => {
        const ry = fy + 50 + k * 26, val = f ? f.net[si] : 0;
        g.font = F(500, 15); g.fillStyle = "#6b7180"; g.fillText(season(si), x0 + 32, ry);
        g.font = F(800, 17); g.fillStyle = val > 5e4 ? "#c2410c" : val < -5e4 ? "#17a673" : "#9ba1ad";
        g.textAlign = "right"; g.fillText(m1(val), x0 + cw - 32, ry); g.textAlign = "left";
      });
    });
    // footer
    g.fillStyle = "#6b7180"; g.font = F(500, 18);
    const why = v.status === "conditional" ? `Legal once ${v.needs.map((n) => n.what).join(" and ")} (roster limits).` : v.close ? `Legal or not depends on ${v.teams.join(", ")}'s exact payroll: our total and the published ones disagree.` : v.legal ? "Every team is within its salary-matching limit, aprons and hard caps." : "Blocked: " + [...new Set(v.errors.map(shortWhy))].join("; ") + ".";
    g.fillText(fit(g, why, W - 112), 56, H - 74);
    g.fillStyle = "#1b1f2b"; g.font = F(700, 18); g.fillText("lblommesteyn.github.io/cap-lab", 56, H - 42);
    return new Promise((res) => c.toBlob(res, "image/png"));
  }
  const shortWhy = (e) => ({
    TRADE_MATCH: `${e.abbr} takes in more salary than it can match`, AGGREGATION: `${e.abbr} can't combine salaries`, HARD_CAP: `${e.abbr} would go over its hard cap`,
    RESTRICTED: `${e.player || "a player"} can't be traded yet`, NO_AGG: `${e.player || "a player"} has to be traded alone`,
  }[e.code] || e.msg);
  function roundRect(g, x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }
  function fit(g, s, w) { if (g.measureText(s).width <= w) return s; while (s.length > 1 && g.measureText(s + "…").width > w) s = s.slice(0, -1); return s + "…"; }

  /* ---------- share sheet ---------- */
  const track = (name, props) => window.capTrack && window.capTrack(name, props);
  /* ctx (optional, a plan step): { url, run(fn) runs fn in the step's league state, label, note } */
  async function open(st, from, ctx) {
    close();
    const run = (ctx && ctx.run) || ((f) => f());
    const url = (ctx && ctx.url) || link(st), d = document.createElement("div");
    const text = run(() => summary(st)), xUrl = "https://x.com/intent/post?text=" + encodeURIComponent(text) + "&url=" + encodeURIComponent(url);
    d.className = "shr-back";
    d.innerHTML = `<div class="shr" role="dialog" aria-label="Share this trade">
      <div class="shr-h"><b>Share this trade</b><button class="shr-x" aria-label="Close">×</button></div>
      <div class="shr-img"><span class="muted">Drawing the card…</span></div>
      <div class="shr-row">
        <a class="btn primary shr-xpost" href="${esc(xUrl)}" target="_blank" rel="noopener">Post on X</a>
        <button class="btn shr-copy">Copy link</button>
        <button class="btn shr-save">Save image</button>
        ${navigator.share ? `<button class="btn shr-native">More…</button>` : ""}
        ${!ctx && window.LEAN_CERT ? `<button class="btn shr-lean" title="A Lean file that machine-checks this trade's verdict">Lean certificate</button>` : ""}
      </div>
      <p class="shr-note shr-lean-note" hidden></p>
      <input class="shr-url" readonly value="${esc(url)}">
      <p class="shr-note">${ctx && ctx.note ? esc(ctx.note) : "The link reopens this exact trade in the Trade Machine."} Attach the image to your post so people see the deal without clicking.</p></div>`;
    document.body.appendChild(d);
    track("share_opened", { from });
    const blob = await run(() => card(st, ctx && ctx.label)), file = new File([blob], "cap-lab-trade.png", { type: "image/png" }), obj = URL.createObjectURL(blob);
    d.querySelector(".shr-img").innerHTML = `<img src="${obj}" alt="Trade card">`;
    d.onclick = (e) => { if (e.target === d || e.target.closest(".shr-x")) close(); };
    d.querySelector(".shr-xpost").onclick = () => track("share_x", { from });
    d.querySelector(".shr-copy").onclick = async (e) => {
      try { await navigator.clipboard.writeText(url); } catch (err) { const i = d.querySelector(".shr-url"); i.select(); document.execCommand("copy"); }
      e.target.textContent = "Copied"; track("share_link_copied", { from });
    };
    d.querySelector(".shr-save").onclick = () => { const a = document.createElement("a"); a.href = obj; a.download = "cap-lab-trade.png"; a.click(); track("share_image_saved", { from }); };
    const nat = d.querySelector(".shr-native");
    if (nat) nat.onclick = async () => {
      const data = { title: "Cap Lab trade", text, url };
      try { await navigator.share(navigator.canShare && navigator.canShare({ files: [file] }) ? { ...data, files: [file] } : data); track("share_native", { from }); } catch (e) {}
    };
    // a Lean file proving this trade's verdict on today's books (lean-cert.js)
    const ln = d.querySelector(".shr-lean");
    if (ln) ln.onclick = () => {
      const note = d.querySelector(".shr-lean-note");
      note.hidden = false;
      try {
        const c = window.LEAN_CERT.tradeCert(window.LEAN_CERT.fromMachine(st));
        window.LEAN_CERT.download(c);
        note.innerHTML = `Downloaded <b>${esc(c.filename)}</b> (${c.lines} lines). It proves this trade is <b>${{ legal: "legal", conditional: "legal with a roster move", illegal: "not legal" }[c.status]}</b> on our books${c.shown === "uncertain" ? " at our payroll estimates (the close call itself isn't in Lean)" : ""}. Check it in <a href="https://github.com/lblommesteyn/cap-lab-lean#check-a-certificate" target="_blank" rel="noopener">cap-lab-lean</a> with <code>tools/check-cert.sh</code>.`;
        track("share_lean_cert", { from, status: c.status });
      } catch (e) { note.textContent = "Couldn't write a certificate for this trade: " + e.message; }
    };
    addEventListener("keydown", escKey);
  }
  function escKey(e) { if (e.key === "Escape") close(); }
  function close() { document.querySelector(".shr-back")?.remove(); removeEventListener("keydown", escKey); }

  /* a solver deal (acquirer sends `outgoing`, routed to source teams) as Trade Machine state */
  function fromSolver(acq, targets, routing) {
    const send = {};
    targets.forEach((p) => (send[p.team + "|" + p.player] = acq));
    Object.entries(routing).forEach(([to, ps]) => ps.forEach((p) => (send[acq + "|" + p.player] = to)));
    return { teams: [acq, ...new Set(targets.map((p) => p.team))], send };
  }
  /* a z3 deal: moves [{from, to, p: {ref}}] */
  function fromMoves(teams, moves) {
    const send = {};
    moves.forEach((m) => (send[m.from + "|" + m.p.ref.player] = m.to));
    return { teams: teams.filter((t) => moves.some((m) => m.from === t || m.to === t)), send };
  }
  // plan (optional): { code, step } for a step of a plan (planner.js), shared in the state before it
  const button = (st, from, label = "Share", plan) => `<button class="btn shr-btn" data-share="${esc(encode(st))}" data-from="${esc(from)}"${plan ? ` data-plan="${esc(plan.code)}" data-pstep="${plan.step}"` : ""}>${label}</button>`;
  // one delegated handler for every share button on the page
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-share]");
    if (!b) return;
    e.preventDefault(); e.stopPropagation();
    if (b.dataset.plan && window.PLAN_UI) return window.PLAN_UI.shareStep(b.dataset.plan, +b.dataset.pstep, b.dataset.from || "plan");
    const d = decode(b.dataset.share);
    if (d) open(d.st, b.dataset.from || "page");
  }, true);

  window.SHARE = { encode, decode, link, sides, verdict, future, futureTable, summary, xIntent, card, open, close, fromSolver, fromMoves, button, season };
})();
