// z3-worker.js in Node, with the website's own z3 WASM build and a stand-in worker global.
//   1. a worker that isn't cross-origin isolated reports "unavailable" (the page then runs z3 itself)
//   2. two runs sent back to back each get their own z3 context and both finish (runs queue)
//   3. a cancelled run stops, and the run queued behind it still finishes
//   4. a run cancelled before it starts never touches z3
// Run: node tests/worker.test.js
const fs = require("fs"), path = require("path"), { pathToFileURL } = require("url");
const site = path.join(__dirname, "..");
globalThis.self = globalThis; globalThis.crossOriginIsolated = false;
globalThis.location = { search: "?v=1", href: pathToFileURL(path.join(site, "z3-worker.js")).href };
globalThis.importScripts = (...files) => {
  for (const f of files) {
    const n = f.split("?")[0];
    if (n === "z3-built.js") globalThis.initZ3 = require(path.join(site, n));
    else (0, eval)(fs.readFileSync(path.join(site, n), "utf8"));
  }
};
const out = [];
globalThis.postMessage = (m) => out.push(m);
// the worker's relative import and its z3-built.js URL, made absolute for Node
const src = fs.readFileSync(path.join(site, "z3-worker.js"), "utf8")
  .replace('"./z3-api.js"', JSON.stringify(pathToFileURL(path.join(site, "z3-api.js")).href))
  .replace('new URL("z3-built.js", self.location.href).href', JSON.stringify(path.join(site, "z3-built.js")));
(0, eval)(src);

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (detail ? "  -- " + detail : "")); }
}
const send = (m) => self.onmessage({ data: m });
const final = (id) => out.find((m) => m.id === id && m.type !== "progress");
async function waitFor(ids, ms = 300000) {
  const t0 = Date.now();
  while (!ids.every(final)) { if (Date.now() - t0 > ms) throw new Error("timed out waiting for " + ids); await new Promise((r) => setTimeout(r, 50)); }
  return ids.map(final);
}
const short = (m) => m.type === "done" ? "done " + m.result.status : m.type + " " + (m.message || "");

(async () => {
  const R = window.ROSTERS, E = window.ENG;
  const jj = R.ATL.find((p) => p.player === "Zuby Ejiofor") || R.ATL.find((p) => p.salary < 5e6 && !E.restrictionFor("ATL", p.player));
  const tp = R.SAC.find((p) => p.player === "Keegan Murray") || R.SAC.find((p) => p.salary > 5e6 && !E.restrictionFor("SAC", p.player));
  const a1 = { acq: "BKN", targets: [{ team: "ATL", player: jj.player, yrs: jj.yrs }], maxMoves: 4, alts: 0, mode: "fairest", stepTimeoutMs: 30000 };   // a busy machine mustn't turn a step into "unknown"
  const a2 = { acq: "UTA", targets: [{ team: "SAC", player: tp.player, yrs: tp.yrs }], extraTeams: ["CHA"], maxMoves: 6, alts: 1, mode: "fairest", stepTimeoutMs: 30000 };
  const big = { acq: "BKN", targets: [{ team: "ATL", player: jj.player, yrs: jj.yrs }], extraTeams: ["CHA", "UTA"], maxMoves: 8, alts: 3, mode: "fairest", stepTimeoutMs: 30000 };
  const today = "2026-12-08";

  // ---- 1. not isolated
  send({ type: "run", id: 1, args: a1, today });
  const [u] = await waitFor([1]);
  check(`not isolated: reported as unavailable (${short(u)})`, u.type === "unavailable");
  globalThis.crossOriginIsolated = true;

  // ---- 2. back to back
  send({ type: "run", id: 2, args: a1, today });
  await new Promise((r) => setTimeout(r, 50));
  send({ type: "run", id: 3, args: a2, today });
  const [d2, d3] = await waitFor([2, 3]);
  check(`back to back: first finishes (${short(d2)})`, d2.type === "done" && /^(sat|unsat)$/.test(d2.result.status));
  check(`back to back: second finishes (${short(d3)})`, d3.type === "done" && /^(sat|unsat)$/.test(d3.result.status));
  // the second answer must be the same as a run on its own
  send({ type: "run", id: 4, args: a2, today });
  const [d4] = await waitFor([4]);
  // (same status; the exact deal can differ, since step time limits make the search order-sensitive)
  const legal = (r) => r.status !== "sat" || window.SMT.verifyDeal(r.deal.moves, r.model.K).legal;
  check(`second matches a solo run (${short(d4)})`, d4.type === "done" && d4.result.status === d3.result.status && legal(d3.result) && legal(d4.result));

  // ---- 3. cancel the running one, the queued one still runs
  send({ type: "run", id: 5, args: big, today });
  send({ type: "run", id: 6, args: a1, today });
  await new Promise((r) => { const iv = setInterval(() => { if (out.some((m) => m.id === 5 && m.type === "progress" && /\?/.test(m.msg))) { clearInterval(iv); r(); } }, 10); });
  send({ type: "cancel", id: 5 });
  const [c5, d6] = await waitFor([5, 6]);
  check(`cancelled run stops (${short(c5)})`, c5.type === "error" && c5.message === "cancelled");
  check(`run queued behind it finishes (${short(d6)})`, d6.type === "done" && d6.result.status === d2.result.status);

  // ---- 4. cancelled while queued
  send({ type: "run", id: 7, args: a1, today });
  send({ type: "run", id: 8, args: a2, today });
  send({ type: "cancel", id: 8 });
  const [d7, c8] = await waitFor([7, 8]);
  check(`run ahead finishes (${short(d7)})`, d7.type === "done");
  check(`cancelled while queued: no z3 work (${short(c8)})`, c8.type === "error" && c8.message === "cancelled" && !out.some((m) => m.id === 8 && m.type === "progress"));

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log("ERROR", e.stack); process.exit(1); });
