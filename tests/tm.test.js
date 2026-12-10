// Trade Machine state and fix text: cash receivers after team changes, the share link they make,
// and the fix offered for each cash limit. Run: node tests/tm.test.js
const fs = require("fs"), path = require("path");
global.window = global;
global.location = { href: "https://lblommesteyn.github.io/cap-lab/tm-variants.html" };
global.document = { addEventListener() {} };
global.btoa = (s) => Buffer.from(s, "binary").toString("base64");
global.atob = (s) => Buffer.from(s, "base64").toString("binary");
const root = path.join(__dirname, "..");
for (const f of ["data.js", "engine.js", "picks.js", "share.js"]) eval(fs.readFileSync(path.join(root, f), "utf8"));
const E = window.ENG, R = window.ROSTERS, SH = window.SHARE;
window.CAP_TODAY = "2026-12-08";

let pass = 0, fail = 0;
const check = (name, ok, detail = "") => { if (ok) { pass++; console.log("  ok   " + name); } else { fail++; console.log("  FAIL " + name + (detail ? "  -- " + detail : "")); } };

// pull the state helpers out of tm-variants.js (the page itself needs a DOM)
const src = fs.readFileSync(path.join(root, "tm-variants.js"), "utf8");
const grab = (re) => { const m = src.match(re); if (!m) throw new Error("not found: " + re); return m[0]; };
const code = [
  grab(/const others = [^\n]*\n/),
  grab(/function setTeam[\s\S]*?\n}\n/), grab(/function removeTeam[\s\S]*?\n}\n/), grab(/function dropPicks[^\n]*\n/),
  grab(/const cashOf = [^\n]*\n/), grab(/function normCash[^\n]*\n/), grab(/function fixesFor[\s\S]*?\n}\n/),
].join("");
const TM = new Function("E", "R", "needOut", "k", "restr", `let ST; const changed = () => normCash();\n${code}
  return { set: (s) => (ST = s), get: () => ST, setTeam, removeTeam, cashOf, normCash, fixesFor };`)(E, R, () => null, (t, p) => t + "|" + p, () => null);

const one = (t) => R[t][R[t].length - 1].player;
const state = () => ({ teams: ["ATL", "BKN"], send: { ["ATL|" + one("ATL")]: "BKN", ["BKN|" + one("BKN")]: "ATL" }, picks: {}, cash: { ATL: { amt: 1000000, to: "BKN" } } });

// ---- cash receivers follow team changes
{
  const st = TM.set(state());
  TM.setTeam(1, "CHI");
  check("switching the receiving team re-points its cash to the new team", st.cash.ATL && st.cash.ATL.to === "CHI", JSON.stringify(st.cash));
  st.send = { ["ATL|" + one("ATL")]: "CHI", ["CHI|" + one("CHI")]: "ATL" };
  const d = SH.decode(SH.encode(st));
  check("...and the share link opens", !!d && d.st.cash.ATL.to === "CHI");
  check("...and the shared verdict has no cash imbalance", !SH.verdict(st).errors.some((f) => f.code === "CASH_UNBALANCED"), JSON.stringify(SH.verdict(st).errors.map((f) => f.code)));
}
{
  const st = TM.set({ ...state(), teams: ["ATL", "BKN", "CHI"], cash: { ATL: { amt: 1000000, to: "BKN" }, CHI: { amt: 500000, to: "ATL" } } });
  TM.removeTeam("BKN");
  check("removing the receiving team drops cash sent to it", !st.cash.ATL && st.cash.CHI && st.cash.CHI.to === "ATL", JSON.stringify(st.cash));
}
{
  // a stale receiver saved by an older version: normCash stores what the page shows
  const st = TM.set({ ...state(), teams: ["ATL", "CHI"], send: { ["ATL|" + one("ATL")]: "CHI", ["CHI|" + one("CHI")]: "ATL" } });
  check("a stale receiver shows as the other team", TM.cashOf("ATL").to === "CHI");
  check("...and the raw state would make a broken link", SH.decode(SH.encode(st)) === null);
  TM.normCash();
  check("normCash fixes it so the link opens", st.cash.ATL.to === "CHI" && !!SH.decode(SH.encode(st)));
  st.cash.LAL = { amt: 1, to: "ATL" };
  TM.normCash();
  check("normCash drops cash from a team not in the trade", !st.cash.LAL);
}

// ---- fix text for cash limits names the right side
{
  TM.set(state());
  const p = (t) => R[t][R[t].length - 1];
  const r = E.validateTrade([
    { abbr: "ATL", outgoing: [p("ATL")], incoming: [p("CHA")], cashOut: 5000000, cashIn: 0 },
    { abbr: "CHA", outgoing: [p("CHA")], incoming: [p("ATL")], cashOut: 0, cashIn: 5000000 },
  ]);
  const lim = r.findings.find((f) => f.code === "CASH_LIMIT" && f.abbr === "CHA");
  check("the receiver's CASH_LIMIT says it is the received limit", lim && lim.k === "received", JSON.stringify(lim));
  const fx = lim ? TM.fixesFor("CHA", [lim], 0, 0, 0).map((f) => f.text) : [];
  check("...and its fix says take at most, not send", fx.length === 1 && /^Take at most/.test(fx[0]) && !/^Send/.test(fx[0]), JSON.stringify(fx));
  const sent = { sev: "error", code: "CASH_LIMIT", abbr: "ATL", left: 2e6, k: "sent" };
  check("a sender's CASH_LIMIT fix says send at most", /^Send at most \$2\.0M/.test(TM.fixesFor("ATL", [sent], 0, 0, 0)[0].text));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
