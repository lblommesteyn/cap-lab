// Team-specific value (teamvalue.js, prototype). Run: node tests/teamvalue.test.js
const fs = require("fs"), path = require("path");
global.window = {};
global.localStorage = { getItem: () => null, setItem() {} };
const root = path.join(__dirname, "..");
for (const f of ["data.js", "engine.js", "picks.js", "multiyear.js", "teamvalue.js"]) eval(fs.readFileSync(path.join(root, f), "utf8"));
window.CAP_TODAY = "2026-12-18";
const TV = window.TV, E = window.ENG, R = window.ROSTERS;

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (detail ? "  -- " + detail : "")); }
}
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const T = Object.keys(R);
const S = TV.sim0();

// 1. the simulation is a valid league: 16 playoff teams, one champion, 41 wins a team on average
const sumOf = (k) => T.reduce((a, t) => a + S[t][k], 0);
check("standings cover all 30 teams", T.every((t) => window.STANDINGS.teams[t]));
check("16 playoff teams per season", near(sumOf("playoff"), 16, 1e-9), sumOf("playoff"));
check("one champion per season", near(sumOf("title"), 1, 1e-9), sumOf("title"));
check("8 second-round teams, 2 finalists", near(sumOf("r2"), 8, 1e-9) && near(sumOf("finals"), 2, 1e-9));
check("league averages 41 wins", near(sumOf("w") / 30, 41, 0.6), (sumOf("w") / 30).toFixed(2));
check("draft slots 1..30 each used once", near(sumOf("slot"), 465, 1e-6), sumOf("slot"));
check("odds rise with strength (best team has the best title odds)", T.reduce((a, t) => (S[t].p > S[a].p ? t : a)) === T.reduce((a, t) => (S[t].title > S[a].title ? t : a)));

// 2. common random numbers: no change in, no change out
const z = TV.simulate({});
check("an empty trade changes no odds", T.every((t) => z[t].title === S[t].title && z[t].playoff === S[t].playoff && z[t].w === S[t].w));
const up = TV.simulate({ [T[10]]: 3 });
check("+3 wins of talent: more projected wins, odds don't fall", up[T[10]].w > S[T[10]].w && up[T[10]].playoff >= S[T[10]].playoff);

// 3. the pick-ownership sign flip: a team that holds its own 2027 first loses pick value when it gets better;
//    a team whose first is held elsewhere doesn't
const F1 = TV.firsts2027();
const ownBad = T.filter((t) => F1[t] && F1[t].holder === t).sort((a, b) => S[a].w - S[b].w)[0];
const owedBad = T.filter((t) => F1[t] && F1[t].holder !== t && F1[t].kind === "owned").sort((a, b) => S[a].w - S[b].w)[0];
const g1 = TV.simulate({ [ownBad]: 4 }), g2 = owedBad ? TV.simulate({ [owedBad]: 4 }) : null;
check(`${ownBad} (owns its 1st) loses pick value by winning`, g1[ownBad].pick < S[ownBad].pick - 0.05, `${S[ownBad].pick.toFixed(2)} -> ${g1[ownBad].pick.toFixed(2)}`);
if (g2) check(`${F1[owedBad].holder} (holds ${owedBad}'s 1st) loses value when ${owedBad} wins`, g2[F1[owedBad].holder].pick < S[F1[owedBad].holder].pick);

// 4. every team gets a mode and reasons
const L = TV.league();
check("every team has a mode and a reason", L.every((p) => TV.MODES[p.mode] && p.why.length));
check("a team with title odds of 10%+ contends", L.filter((p) => p.sim.title >= 0.1).every((p) => p.mode === "contend"));

// 5. the Dec 16 Denver trade, rewound: Denver leaves the 2nd apron and saves tax; the world is restored after
const before = JSON.stringify(Object.fromEntries(T.map((t) => [t, R[t].map((p) => p.player)])));
const adj0 = E.teamSalary("DEN");
const mv = (player, from, to) => ({ player, from, to });
const DEN_TRADE = { moves: [mv("Aaron Gordon", "DEN", "LAC"), mv("Zeke Nnaji", "DEN", "LAC"), mv("Rui Hachimura", "LAC", "DEN"), mv("Derrick Jones Jr.", "LAC", "DEN"), mv("Kris Dunn", "LAC", "DEN")],
  picks: [{ y: 2031, r: 1, orig: "CLE", from: "DEN", to: "LAC", label: "2031 CLE 1st" }, { y: 2032, r: 2, orig: "SAC", from: "DEN", to: "LAC", label: "2032 SAC 2nd" }], date: "2026-12-16" };
const den = TV.evaluateHistoric(DEN_TRADE, {}, { LAC: "keep" });
check("Denver: 2nd apron to 1st apron", den.DEN.D.tools.raw.tier0 === "second_apron" && den.DEN.D.tools.raw.tier1 === "first_apron", JSON.stringify(den.DEN.D.tools.raw));
check("Denver saves tax", den.DEN.D.money.raw.dTax < -20e6, den.DEN.D.money.raw.dTax);
check("wins this season are zero-sum between the two teams", near(den.DEN.D.now.we + den.LAC.D.now.we, 0, 0.15));
check("the pick moves value from Denver to the Clippers", den.DEN.D.picks.raw.traded < 0 && near(den.DEN.D.picks.raw.traded, -den.LAC.D.picks.raw.traded, 1e-9));
check("rosters and payroll restored after a rewind", JSON.stringify(Object.fromEntries(T.map((t) => [t, R[t].map((p) => p.player)]))) === before && E.teamSalary("DEN") === adj0 && window.ROSTERS === R);

// 6. history and intermediary trades
const hd = TV.history("DEN", "2026-12-16"), hn = TV.history("DEN");
check("history stops before the trade being scored", hn.list.length === hd.list.length + 1 && !hd.list.some((e) => e.date === "2026-12-16"));
const gordon = hn.list.find((e) => e.date === "2026-12-16");
check("Denver sent a first in the Gordon trade (history sees it)", gordon && gordon.sent.picks.some((r) => r.r === 1));
check("Charlotte (4 firsts in for Ball) reads as building", TV.history("CHA").lean === "selling");
check("Miami (Giannis for young players and 3 firsts) reads as buying", TV.history("MIA").lean === "buying");
const mia = TV.history("MIA");
check("Miami's biggest move is the Giannis trade", mia.big && mia.big.got.players.some((x) => x.n === "Giannis Antetokounmpo"));
check("a move counts less the older it is", mia.big.w < 0.35 && gordon.w > 0.9, `${mia.big.w} ${gordon.w}`);
const sig = TV.history("SAS").events.find((e) => e.kind !== "trade" && e.player.n === "Victor Wembanyama");
check("signings are in the history (Wembanyama's extension), at half size", sig && sig.mag > 0 && sig.dir > 0);
const all = TV.league();
check("bigger trades are bigger: the Giannis trade outsizes any two-second-round deal", mia.big.mag > 5 * TV.history("OKC").list[0].mag);
check("a team with under 15% playoff odds isn't nudged up to push", all.filter((p) => p.mode === "push").every((p) => p.sim.playoff >= 0.15 || p.inferred === "push"));
const flip = TV.evaluateHistoric(DEN_TRADE, {}, { LAC: "auto" });
check("a retooling Clippers flips Gordon by default", flip.LAC.D.plan.fl.some((p) => p.player === "Aaron Gordon"));
check("flipping takes Gordon's later salary off the Clippers' books", flip.LAC.D.money.raw.dPay < den.LAC.D.money.raw.dPay - 40e6);
check("a flip has a resale row with a named buyer", flip.LAC.D.resale.raw.length && flip.LAC.D.resale.raw[0].r.team);
check("a flipped player still counts toward this season's payroll lines", flip.LAC.D.tools.raw.tier1 === den.LAC.D.tools.raw.tier1, `${flip.LAC.D.tools.raw.tier1} vs ${den.LAC.D.tools.raw.tier1}`);
check("keep and flip give Denver the same score", near(flip.DEN.S.total, den.DEN.S.total, 1e-9));
const lev = T.map((t) => TV.leverage(t));
check("leverage is never negative", lev.every((x) => x >= -0.05), Math.min(...lev));

const stOf = Object.fromEntries(all.map((p) => [p.team, p]));
check("Knicks (3.5 firsts out, 90%+ pay on 29+) read all in", stOf.NYK.st.isAllIn && stOf.NYK.st.vet > 0.9);
check("an all-in team is never left retooling or rebuilding", all.filter((p) => p.st.isAllIn).every((p) => p.mode === "push" || p.mode === "contend"));
check("Phoenix (no picks, vets, 11% odds) is pushing, not retooling", stOf.PHX.mode === "push");
check("Charlotte (4.5 firsts in) reads as a stash", stOf.CHA.st.stash);

// fitted weights: off by default, on and off again restores the guesses exactly
check("page starts on the hand-set weights", TV.A.fitted === 0 && TV.A.titleWE === 30);
if (window.VALUE_WEIGHTS) {
  TV.useFit(true);
  const on = TV.A.titleWE === window.VALUE_WEIGHTS.titleWE && TV.A.mult.money === window.VALUE_WEIGHTS.mult.money;
  TV.useFit(false);
  check("the fitted weights switch on and back off cleanly", on && TV.A.titleWE === 30 && Object.values(TV.A.mult).every((x) => x === 1));
}

// 7. the score: weights scale it, and the break-even weight really flips the answer
const lac = den.LAC;
if (lac.S.flip && lac.S.flip.at >= 0) {
  const P = { ...lac.P, w: { ...lac.P.w, [lac.S.flip.k]: lac.S.flip.at - 1e-6 } };
  check("at the break-even weight the Clippers say yes", TV.score(lac.D, P).yes);
} else check("Clippers have a break-even weight", false, JSON.stringify(lac.S.flip));
const zeroW = { ...lac.P, w: Object.fromEntries(TV.BUILT.map((k) => [k, 0])) };
check("all-zero weights score zero", TV.score(lac.D, zeroW).total === 0);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
