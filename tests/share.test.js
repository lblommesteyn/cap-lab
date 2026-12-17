// Share links, future-money sums and post text. Run: node tests/share.test.js [n]
const fs = require("fs"), path = require("path");
global.window = global;
global.location = { href: "https://lblommesteyn.github.io/cap-lab/index.html#v=d" };
global.document = { addEventListener() {} };
global.btoa = (s) => Buffer.from(s, "binary").toString("base64");
global.atob = (s) => Buffer.from(s, "base64").toString("binary");
const root = path.join(__dirname, "..");
// Scenario tests on frozen data (tests/fixtures/data-20261211.js): their trades name real players and
// depend on teams' payrolls, so the daily data (trades, signings) would otherwise break them.
for (const f of ["tests/fixtures/data-20261211.js", "engine.js", "share.js"]) eval(fs.readFileSync(path.join(root, f), "utf8"));
const E = window.ENG, R = window.ROSTERS, S = window.SHARE, TEAMS = Object.keys(R).sort();
window.CAP_TODAY = "2026-12-08";

let pass = 0, fail = 0;
const check = (name, ok, detail = "") => { if (ok) pass++; else { fail++; console.log("  FAIL " + name + (detail ? "  " + detail : "")); } };

// deterministic random trades
let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = (a) => a[Math.floor(rnd() * a.length)];
function randomTrade() {
  const n = 2 + Math.floor(rnd() * 3), teams = [];
  while (teams.length < n) { const t = pick(TEAMS); if (!teams.includes(t)) teams.push(t); }
  const send = {};
  for (const t of teams) {
    const k = 1 + Math.floor(rnd() * 2);
    for (let i = 0; i < k; i++) { const p = pick(R[t]); send[t + "|" + p.player] = pick(teams.filter((x) => x !== t)); }
  }
  return { teams, send };
}
const N = +process.argv[2] || 2000;

// 1. every trade survives encode -> decode unchanged (names with accents, apostrophes, periods)
let rt = 0;
for (let i = 0; i < N; i++) {
  const st = randomTrade(), d = S.decode(S.encode(st));
  if (d && JSON.stringify(d.st) === JSON.stringify(st) && !d.dropped.length) rt++;
}
check(`round trip ${N} random trades`, rt === N, `${rt}/${N}`);
const odd = TEAMS.flatMap((t) => R[t].filter((p) => /[^\x00-\x7f'.]/.test(p.player) || /['.]/.test(p.player)).map((p) => [t, p.player]));
const oddOk = odd.every(([t, n]) => { const o = pick(TEAMS.filter((x) => x !== t)), st = { teams: [t, o], send: { [t + "|" + n]: o } }; return S.decode(S.encode(st))?.st.send[t + "|" + n] === o; });
check(`${odd.length} names with accents or punctuation round-trip`, oddOk);

// 2. links are URL-safe and point at the Trade Machine
const st0 = { teams: ["ATL", "BKN"], send: { "ATL|Jalen Johnson": "BKN", "BKN|Egor Dëmin": "ATL" } };
const url = S.link(st0);
check("link is the Trade Machine", url.startsWith("https://lblommesteyn.github.io/cap-lab/machine.html#t="), url);
check("link has only URL-safe characters", /^[A-Za-z0-9_-]+$/.test(url.split("#t=")[1]));

// 3. bad input is rejected, never throws
const bad = ["", "%%%", "bm90IGpzb24", S.encode({ teams: ["ATL"], send: {} }), S.encode({ teams: ["ATL", "XXX"], send: {} }),
  S.encode({ teams: ["ATL", "BKN"], send: { "ATL|Jalen Johnson": "ATL" } }), S.encode({ teams: ["ATL", "BKN"], send: { "ATL|Jalen Johnson": "LAL" } }),
  Buffer.from(JSON.stringify({ t: ["ATL", "BKN"], m: [["ATL"]] })).toString("base64"), Buffer.from("null").toString("base64")];
let threw = 0, accepted = 0;
for (const b of bad) { try { if (S.decode(b)) accepted++; } catch (e) { threw++; } }
check("malformed links rejected", accepted === 0 && threw === 0, `accepted ${accepted}, threw ${threw}`);
// a player who left the roster is dropped and reported, the rest still opens
const gone = Buffer.from(JSON.stringify({ t: ["ATL", "BKN"], m: [["ATL", "Jalen Johnson", "BKN"], ["BKN", "Nobody Real", "ATL"]] })).toString("base64").replace(/=+$/, "");
const gd = S.decode(gone);
check("stale player dropped, trade still opens", gd && gd.dropped[0] === "Nobody Real" && gd.st.send["ATL|Jalen Johnson"] === "BKN");

// 4. future money: per season, net = incoming minus outgoing; this season equals the payroll change
let fm = 0, fmBad = [];
for (let i = 0; i < 500; i++) {
  const st = randomTrade(), rows = S.future(st);
  for (const r of rows) {
    const inn = Object.keys(st.send).filter((k) => st.send[k] === r.team).map((k) => { const f = k.slice(0, 3); return R[f].find((p) => p.player === k.slice(4)); });
    const out = Object.keys(st.send).filter((k) => k.startsWith(r.team + "|")).map((k) => R[r.team].find((p) => p.player === k.slice(4)));
    const now = inn.reduce((a, p) => a + p.salary, 0) - out.reduce((a, p) => a + p.salary, 0);
    const y = (ps, j) => ps.reduce((a, p) => a + (p.yrs[j] || 0), 0);
    const ok = Math.abs(r.net[0] - now) < 1 && [1, 2, 3, 4, 5].every((j) => Math.abs(r.net[j] - (y(inn, j) - y(out, j))) < 1);
    ok ? fm++ : fmBad.push(r.team);
  }
}
check("future money matches contracts season by season", !fmBad.length, fmBad.slice(0, 3).join(","));
// worked example: a known contract
const cw = R.OKC.find((p) => p.player === "Cason Wallace");
const fw = S.future({ teams: ["OKC", "BKN"], send: { "OKC|Cason Wallace": "BKN" } });
check("Cason Wallace's extension shows up in BKN's 2027-28", fw.find((r) => r.team === "BKN").net[1] === cw.yrs[1] && cw.yrs[1] > cw.yrs[0]);
// the table renders and labels options
const html = S.futureTable({ teams: ["OKC", "BKN"], send: { "OKC|Cason Wallace": "BKN" } });
check("future table renders each season the deal touches", html.includes("2031-32") && !html.includes("2032-33"));
const po = TEAMS.flatMap((t) => R[t].map((p) => [t, p])).find(([, p]) => p.opt && p.opt.indexOf("P", 1) > 0);
const poHtml = S.futureTable({ teams: [po[0], po[0] === "ATL" ? "BKN" : "ATL"], send: { [po[0] + "|" + po[1].player]: po[0] === "ATL" ? "BKN" : "ATL" } });
check(`player option marked (${po[1].player})`, poHtml.includes(">P<"));
check("this season's option is not marked", !S.futureTable({ teams: ["OKC", "BKN"], send: { "OKC|Cason Wallace": "BKN" } }).includes(">T<"));

// 5. post text fits on X with the link (any URL counts as 23)
let longest = 0;
for (let i = 0; i < N; i++) longest = Math.max(longest, S.summary(randomTrade()).length + 24);
check("post text + link always under 280", longest <= 280, `longest ${longest}`);
const sum0 = S.summary(st0);
check("post names what each team gets", sum0.includes("BKN gets Jalen Johnson") && sum0.includes("ATL gets Egor Dëmin"), sum0);
check("intent URL is X's post intent", S.xIntent(st0).startsWith("https://x.com/intent/post?text="));

// 6. the verdict the card shows is the engine's verdict
let vAgree = 0;
for (let i = 0; i < 300; i++) {
  const st = randomTrade();
  const sides = st.teams.map((t) => ({ abbr: t,
    outgoing: Object.keys(st.send).filter((k) => k.startsWith(t + "|")).map((k) => ({ team: t, ...R[t].find((p) => p.player === k.slice(4)) })),
    incoming: Object.keys(st.send).filter((k) => st.send[k] === t).map((k) => ({ team: k.slice(0, 3), ...R[k.slice(0, 3)].find((p) => p.player === k.slice(4)) })) }));
  if (S.verdict(st).legal === E.robustVerdict(sides).legal) vAgree++;   // the range-aware verdict (close calls are not "legal")
}
check("share verdict == engine verdict (300 trades)", vAgree === 300, `${vAgree}/300`);

// 7. draft picks and cash ride along in the link, and the verdict sees them (picks.js loaded here)
eval(fs.readFileSync(path.join(root, "picks.js"), "utf8"));
const PE = window.PICKS_ENG;
const ownFirst = (t) => PE && window.PICKS.picks.find((s) => s.orig === t && s.holder === t && s.kind === "own" && s.r === 1 && s.y >= 2028);
const pa = ownFirst("ATL"), pkKey = pa && `${pa.y}-1-ATL`;
const stPk = { teams: ["ATL", "BKN"], send: { "ATL|Jalen Johnson": "BKN", "BKN|Terance Mann": "ATL", "BKN|Egor Dëmin": "ATL", "BKN|Danny Wolf": "ATL" },
  picks: { [pkKey]: { from: "ATL", to: "BKN", prot: { top: 10, conv: "none" } } }, cash: { BKN: { amt: 1000000, to: "ATL" } } };
const dPk = S.decode(S.encode(stPk));
check("picks and cash survive encode -> decode", !!pa && dPk && JSON.stringify(dPk.st) === JSON.stringify(stPk), JSON.stringify(dPk && dPk.st));
check("a link without picks or cash decodes without those keys", !("picks" in S.decode(S.encode({ teams: ["ATL", "BKN"], send: {} })).st));
const badPk = [{ ...stPk, picks: { "2028-3-ATL": { from: "ATL", to: "BKN" } } }, { ...stPk, picks: { [pkKey]: { from: "ATL", to: "LAL" } } },
  { ...stPk, cash: { BKN: { amt: 1e6, to: "BKN" } } }, { ...stPk, cash: { LAL: { amt: 1e6, to: "ATL" } } }];
check("bad pick or cash entries make the link invalid", badPk.every((b) => S.decode(S.encode(b)) === null));
const sidesOf = (st) => st.teams.map((t) => ({ abbr: t,
  outgoing: Object.keys(st.send).filter((k) => k.startsWith(t + "|")).map((k) => ({ team: t, ...R[t].find((p) => p.player === k.slice(4)) })),
  incoming: Object.keys(st.send).filter((k) => st.send[k] === t).map((k) => ({ team: k.slice(0, 3), ...R[k.slice(0, 3)].find((p) => p.player === k.slice(4)) })),
  cashOut: (st.cash && st.cash[t] && st.cash[t].amt) || 0, cashIn: Object.values(st.cash || {}).reduce((a, c) => a + (c.to === t ? c.amt : 0), 0),
  picksOut: Object.entries(st.picks || {}).filter(([, v]) => v.from === t).map(([k, v]) => ({ y: +k.slice(0, 4), r: +k[5], orig: k.slice(7), ...(v.prot ? { prot: v.prot } : {}) })),
  picksIn: Object.entries(st.picks || {}).filter(([, v]) => v.to === t).map(([k, v]) => ({ y: +k.slice(0, 4), r: +k[5], orig: k.slice(7), ...(v.prot ? { prot: v.prot } : {}) })) }));
check("share verdict == engine verdict with picks and cash", S.verdict(stPk).legal === E.robustVerdict(sidesOf(stPk)).legal);
// a pick ATL doesn't hold makes the trade illegal in the engine, and the card must say so too
const notHeld = PE && window.PICKS.picks.find((s) => s.holder !== "ATL" && s.orig !== "ATL" && s.kind === "own" && s.r === 1);
const stBad = notHeld && { ...stPk, picks: { [`${notHeld.y}-1-${notHeld.orig}`]: { from: "ATL", to: "BKN" } }, cash: undefined };
check("a pick the sender doesn't hold makes the shared verdict illegal", !!stBad && S.verdict(stBad).legal === false && E.validateTrade(sidesOf(stBad)).legal === false);
// picks and cash a team receives are on the card and in the post, not only in the link
{
  const cade = R.DET.find((p) => p.player === "Cade Cunningham"), iq = R.TOR.find((p) => p.player === "Immanuel Quickley"), jp = R.TOR.find((p) => p.player === "Jakob Poeltl");
  const st = { teams: ["DET", "TOR"], send: { "DET|Cade Cunningham": "TOR", "TOR|Immanuel Quickley": "DET", "TOR|Jakob Poeltl": "DET" },
    picks: { "2028-1-TOR": { from: "TOR", to: "DET", prot: { top: 10, conv: "none" } } }, cash: { TOR: { amt: 2000000, to: "DET" } } };
  const det = S.sides(st).find((x) => x.team === "DET");
  check("DET's side lists the pick with its protection", det.extras.some((e) => e.label === "2028 TOR 1st" && /top-10 protected/.test(e.sub)));
  check("DET's side lists the cash", det.extras.some((e) => e.label === "$2.0M cash" && /from TOR/.test(e.sub)));
  check("the post text names the pick", /DET gets .*2028 TOR 1st/.test(S.summary(st)));
  check("a pick-only team still gets a column", S.sides({ teams: ["DET", "TOR"], send: { "TOR|Jakob Poeltl": "DET" }, picks: { "2029-2-DET": { from: "DET", to: "TOR" } } }).some((x) => x.team === "TOR" && x.extras.length === 1));
  check("the round trip keeps them", JSON.stringify(S.decode(S.encode(st)).st.picks) === JSON.stringify(st.picks));
}

console.log(`share: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
