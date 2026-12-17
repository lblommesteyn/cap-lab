// Opens the real Trade Machine script (small DOM stand-in, live data.js) the way a visitor would:
// first visit, a saved trade whose player has moved, broken storage; then checks the trade_built log.
// Run: node tests/machine.test.js   (run on every deploy: it catches data changes that break the page)
const fs = require("fs"), path = require("path"), vm = require("vm");
const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
let pass = 0, fail = 0;
const check = (name, ok, detail = "") => { if (ok) { pass++; console.log("  ok   " + name); } else { fail++; console.log("  FAIL " + name + (detail ? "  -- " + detail : "")); } };

function open({ saved = null, hash = "" } = {}) {
  const els = {}, on = {}, timers = [], events = [], store = saved === null ? {} : { "tmv-state": saved };
  const el = () => ({ innerHTML: "", textContent: "", className: "", dataset: {}, style: {}, classList: { toggle() {}, add() {}, remove() {} }, querySelectorAll: () => [], querySelector: () => el(), addEventListener() {}, appendChild() {}, focus() {}, setSelectionRange() {} });
  const get = (s) => (els[s] = els[s] || el());
  const c = { console, structuredClone, URLSearchParams, setTimeout: (f, ms) => timers.push({ f, ms }), clearTimeout: (i) => { if (i) timers[i - 1].f = null; },
    btoa: (s) => Buffer.from(s, "binary").toString("base64"), atob: (s) => Buffer.from(s, "base64").toString("binary"), escape, unescape,
    location: { href: "https://x.test/cap-lab/machine.html" + hash, hash, search: "", pathname: "/cap-lab/machine.html" }, history: { replaceState() {} }, navigator: {},
    localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = v; }, removeItem: (k) => { delete store[k]; } },
    document: { querySelector: get, querySelectorAll: () => [], getElementById: (i) => get("#" + i), createElement: el, addEventListener: (n, f) => { on["doc:" + n] = f; }, visibilityState: "visible", activeElement: null, body: el(), head: el() },
    addEventListener: (n, f) => { on[n] = f; }, matchMedia: () => ({ matches: false, addEventListener() {} }) };
  c.window = c; c.globalThis = c;
  vm.createContext(c);
  c.capTrack = (name, props, opts) => events.push({ name, props, opts });
  const scripts = [...read("machine.html").matchAll(/<script src="([^"?]+)/g)].map((m) => m[1]).filter((f) => !/^(https?:|analytics|nav|coi-)/.test(f));
  let error = null;
  try { for (const f of scripts) vm.runInContext(read(f), c, { filename: f }); } catch (e) { error = e; }
  const run = (code) => vm.runInContext(code, c);
  return { error, els, on, events, run, store, flush: () => timers.forEach((t) => { const f = t.f; t.f = null; if (f && t.ms === 4000) f(); }) };
}
const shown = (p) => !p.error && (p.els["#vroot"] || {}).innerHTML.length > 500 && !/NaN|undefined/.test(p.els["#vroot"].innerHTML);
const why = (p) => (p.error ? String(p.error.stack).split("\n").slice(0, 3).join(" ") : ((p.els["#vroot"] || {}).innerHTML || "").slice(0, 200));

// ---- the page opens
const first = open();
check("a first-time visitor sees the Trade Machine", shown(first), why(first));
// a stale example is only a warning: it must not hold up a data refresh
if (!first.error && !(first.run("Object.keys(ST.send).length === Object.keys(EXAMPLE.send).length") && first.run("analyze().legal")))
  console.log("  WARN the example trade names a player who moved, or is no longer legal: update EXAMPLE in tm-variants.js");
for (const v of "abcd") { const p = open({ hash: "#v=" + v }); check(`view ${v} opens`, shown(p), why(p)); }
const A = first.run("R.ATL[0].player"), B = first.run("R.BKN[0].player");
const moved = open({ saved: JSON.stringify({ teams: ["ATL", "BKN"], send: { ["ATL|" + A]: "BKN", "BKN|Nobody Real": "ATL" }, picks: { "2028-1-ZZZ": { from: "ATL", to: "BKN" } } }) });
check("a saved trade with a player who moved still opens", shown(moved), why(moved));
check("...keeps the rest and says who was left out", !moved.error && moved.run("Object.keys(ST.send).length") === 1 && /Nobody Real/.test(moved.els["#vroot"].innerHTML));
check("...and drops a pick that doesn't exist", !moved.error && moved.run("Object.keys(ST.picks).length") === 0);
for (const [n, s] of [["unreadable", "{oops"], ["an unknown team", '{"teams":["ATL","XXX"],"send":{}}'], ["an odd shape", "[1,2]"]]) { const p = open({ saved: s }); check(`storage with ${n} falls back to the example`, shown(p) && p.run("ST.teams.length") === 2, why(p)); }

// ---- trade_built
const logs = (p) => p.events.filter((e) => e.name === "trade_built");
first.run("changed()"); first.flush();
check("the untouched example isn't logged", logs(first).length === 0);
const p = open();
p.run(`ST = { teams: ["ATL", "BKN"], send: {}, picks: {} }; toggleSend("ATL", ${JSON.stringify(A)})`);
p.run(`toggleSend("BKN", ${JSON.stringify(B)})`);
check("nothing is logged while someone is still clicking", logs(p).length === 0);
p.flush();
const e = (logs(p)[0] || {}).props || {};
check("one event per finished trade", logs(p).length === 1 && e.edits === 2, JSON.stringify(logs(p).map((x) => x.props)));
check("...naming teams, players and result", e.teams === "ATL,BKN" && e.players.includes("ATL|" + A) && e.trade.includes(`ATL sends ${A}`) && e.trade.includes(`BKN sends ${B}`) && e.two_way === true && !!e.status, JSON.stringify(e));
check("...with a code that reopens the trade", !!p.run(`SHARE.decode(${JSON.stringify(e.code || "")})`));
p.run("changed()"); p.flush();
check("the same trade isn't logged twice", logs(p).length === 1);
p.run(`setCash("ATL", 1)`); p.on.pagehide();
check("leaving before the pause still logs it", logs(p).length === 2 && /cash/.test(logs(p)[1].props.trade) && logs(p)[1].opts.transport === "sendBeacon", JSON.stringify(logs(p)[1]));
p.run(`ST = { teams: ["ATL", "BKN"], send: {}, picks: {} }; changed()`); p.flush();
check("clearing the trade isn't logged", logs(p).length === 2);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
