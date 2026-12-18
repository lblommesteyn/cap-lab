/* Fit the team-value weights (teamvalue.js) to the trades teams actually made.
   Revealed preference: every logged trade (window.TRADES) was accepted by every team in it, so each
   of those teams should score it >= 0. Random legal trades between the same teams, which didn't
   happen, should mostly have at least one team saying no. We fit a scale per dimension (and what a
   playoff berth and a title are worth) to tell the two apart, pulled toward the hand-set guesses
   so a handful of trades can't send them anywhere wild. Then each trade is left out in turn to see
   whether the weights fitted on the rest still accept it.
   Run: node tools/fit_value_weights.js [negatives per trade, default 8]
   Writes sources/team_value_weights_2026-27.json (read by tools/build_data.py into window.VALUE_WEIGHTS). */
const fs = require("fs"), path = require("path");
global.window = {};
global.localStorage = { getItem: () => null, setItem() {} };
const root = path.join(__dirname, "..");
for (const f of ["data.js", "engine.js", "picks.js", "multiyear.js", "teamvalue.js"]) eval(fs.readFileSync(path.join(root, f), "utf8"));
const TV = window.TV, E = window.ENG;
TV.useFit(false);
TV.A.nsim = 1500;
const NNEG = +(process.argv[2] || 8);

// deterministic sampler, so a refit on the same data gives the same answer
let seed = 12345;
const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 4294967296; };
const pickN = (a, n) => { const c = a.slice(), o = []; while (o.length < n && c.length) o.push(c.splice(Math.floor(rnd() * c.length), 1)[0]); return o; };

/* features for one team-side: the weighted dimension changes at scale 1, odds split into playoff
   and title probability so their worth can be fitted directly */
const KEYS = ["now", "po", "ti", "future", "picks", "money", "tools", "flex", "resale"];
const GUESS = { now: 1, po: TV.A.playoffWE, ti: TV.A.titleWE, future: 1, picks: 1, money: 1, tools: 1, flex: 1, resale: 1 };
function features(sides) {
  const D = TV.deltas(sides);
  return sides.map((s) => {
    const P = TV.profile(s.abbr), d = D[s.abbr], w = P.w;
    return { team: s.abbr, mode: P.mode, x: { now: w.now * d.now.we, po: w.odds * d.odds.raw.playoff, ti: w.odds * d.odds.raw.title,
      future: w.future * d.future.discFor(P.disc), picks: w.picks * d.picks.we, money: w.money * d.money.we, tools: w.tools * d.tools.we,
      flex: w.flex * d.flex.we, resale: w.resale * d.resale.we } };
  });
}
function heldPicks(t) {
  return (window.PICKS ? window.PICKS.picks : []).filter((s) => s.holder === t && (s.kind === "own" || s.kind === "owned"))
    .map((s) => ({ y: s.y, r: s.r, orig: s.orig, label: `${s.y} ${s.orig} ${s.r === 1 ? "1st" : "2nd"}` }));
}
// a random legal two-team trade between a and b (players by salary matching, maybe a pick each way)
function randomTrade(a, b) {
  const pool = (t) => window.ROSTERS[t].filter((p) => p.salary > 2.5e6);
  for (let k = 0; k < 300; k++) {
    const oa = pickN(pool(a), 1 + Math.floor(rnd() * 2)), ob = pickN(pool(b), 1 + Math.floor(rnd() * 3));
    if (!oa.length || !ob.length) return null;
    const sides = [{ abbr: a, outgoing: oa, incoming: ob }, { abbr: b, outgoing: ob, incoming: oa }];
    let ok = false;
    try { ok = E.validateTrade(sides).legal; } catch (e) { ok = false; }
    if (!ok) continue;
    const pa = rnd() < 0.35 ? pickN(heldPicks(a), 1) : [], pb = rnd() < 0.35 ? pickN(heldPicks(b), 1) : [];
    sides[0].picksOut = pa; sides[0].picksIn = pb; sides[1].picksOut = pb; sides[1].picksIn = pa;
    return sides;
  }
  return null;
}

// ---- build the data set (FIT_CACHE=file reuses one built earlier) ----
const CACHE = process.env.FIT_CACHE;
const LOG = window.TRADES.trades.filter((t) => t.moves && t.moves.length);
let data = [], skippedAll = [];
const cached = CACHE && fs.existsSync(CACHE);
if (cached) ({ data, skippedAll } = JSON.parse(fs.readFileSync(CACHE, "utf8")));
const t0 = Date.now();
for (const tr of cached ? [] : LOG) {
  const w = TV.worldBefore(tr.date);
  skippedAll.push(...w.skipped);
  TV.withWorld(w, () => {
    const sides = TV.logSides(tr, w).filter((s) => s.outgoing.length || s.incoming.length || s.picksOut.length || s.picksIn.length);
    if (sides.length < 2) return;
    const real = features(sides);
    const teamsIn = sides.map((s) => s.abbr), neg = [];
    for (let i = 0; i < NNEG * 3 && neg.length < NNEG; i++) {
      const [a, b] = pickN(teamsIn, 2);
      const rs = randomTrade(a, b);
      if (rs) neg.push(features(rs));
    }
    data.push({ date: tr.date, teams: teamsIn, real, neg });
    console.log(`${tr.date} ${teamsIn.join("/")}: ${neg.length} decoys (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
  });
}

if (CACHE && !cached) fs.writeFileSync(CACHE, JSON.stringify({ data, skippedAll }));

// ---- the fit ----
const sig = (z) => 1 / (1 + Math.exp(-z));
/* parameters (log scale, 0 = the guess): a scale per dimension for every team, then a further
   scale per mode and dimension (how a contender's weights differ from a rebuilder's), pulled
   harder toward zero (LAMBDA_MODE) since each rests on fewer trades */
const MODES = ["contend", "push", "retool", "rebuild"], NK = KEYS.length;
const U = (f, m) => KEYS.reduce((a, k) => a + m[f.mode || "contend"][k] * f.x[k], 0);
function multOf(th) {
  const g = Object.fromEntries(KEYS.map((k, i) => [k, GUESS[k] * Math.exp(th[i])]));
  const o = {};
  MODES.forEach((md, j) => (o[md] = Object.fromEntries(KEYS.map((k, i) => [k, g[k] * Math.exp(th[NK + j * NK + i] || 0)]))));
  o.global = g;
  return o;
}
const LAMBDA = 1.5, LAMBDA_MODE = 4;
// per-mode scales overfit on 18 trades (in sample up, held out flat), so they are opt-in
const PER_MODE = process.env.FIT_PER_MODE ? 1 : 0;
/* Choice model (FIT_MODEL=choice; conditional logit): each team in a real trade chose it over its alternatives:
   doing nothing (worth 0) and the decoy trades it was part of. Loss = minus the log-probability of
   those choices, plus the pull toward the guesses. (Asking both sides of a trade to score above
   zero on their own, as a plain logistic does, fights the fact that most of what one team gains
   the other gives up, and just shrinks every scale toward zero.) */
const MODEL = process.env.FIT_MODEL || "logistic";
function loss(th, set) { return MODEL === "choice" ? lossChoice(th, set) : lossLogit(th, set); }
/* Logistic (the default; best held out so far): every team in a real trade should score it >= 0,
   every decoy should have at least one team below 0. Decoys are down-weighted to count about as
   much as the real trade's teams. */
function lossLogit(th, set) {
  const m = multOf(th);
  let L = th.reduce((a, x, i) => a + (i < NK ? LAMBDA : LAMBDA_MODE) * x * x, 0);
  for (const d of set) {
    for (const f of d.real) L -= Math.log(sig(U(f, m)) + 1e-12);
    for (const n of d.neg) L -= Math.log(1 - n.reduce((a, f) => a * sig(U(f, m)), 1) + 1e-12) / Math.max(1, d.neg.length / 2);
  }
  return L;
}
function lossChoice(th, set) {
  const m = multOf(th);
  let L = th.reduce((a, x, i) => a + (i < NK ? LAMBDA : LAMBDA_MODE) * x * x, 0);
  for (const d of set) for (const f of d.real) {
    const alts = [0, ...d.neg.flatMap((n) => n.filter((g) => g.team === f.team).map((g) => U(g, m)))];
    const u = U(f, m), mx = Math.max(u, ...alts);
    L -= u - mx - Math.log(Math.exp(u - mx) + alts.reduce((a, x) => a + Math.exp(x - mx), 0));
  }
  return L;
}
function fit(set) {
  let th = Array(PER_MODE ? NK * (1 + MODES.length) : NK).fill(0);
  const mo = th.map(() => 0), ve = th.map(() => 0), lr = 0.05, h = 1e-4;
  for (let it = 1; it <= 1500; it++) {
    const L0 = loss(th, set), g = th.map((_, i) => { const t2 = th.slice(); t2[i] += h; return (loss(t2, set) - L0) / h; });
    th = th.map((x, i) => {
      mo[i] = 0.9 * mo[i] + 0.1 * g[i]; ve[i] = 0.999 * ve[i] + 0.001 * g[i] * g[i];
      const mh = mo[i] / (1 - 0.9 ** it), vh = ve[i] / (1 - 0.999 ** it);
      return Math.max(-3, Math.min(3, x - lr * mh / (Math.sqrt(vh) + 1e-8)));
    });
  }
  return th;
}
// how a set of weights does on one trade: does every team say yes, and how many decoys does it beat
function judge(d, m) {
  const minU = (fs) => Math.min(...fs.map((f) => U(f, m)));
  const r = minU(d.real);
  return { accept: d.real.every((f) => U(f, m) >= 0), minU: r, beats: d.neg.length ? d.neg.filter((n) => minU(n) < r).length / d.neg.length : null,
    teams: d.real.map((f) => ({ team: f.team, mode: f.mode, U: +U(f, m).toFixed(2) })) };
}
function summary(rows) {
  const b = rows.filter((x) => x.beats !== null);
  return { accept: +(rows.filter((x) => x.accept).length / rows.length).toFixed(3), beats: +(b.reduce((a, x) => a + x.beats, 0) / b.length).toFixed(3) };
}

const m0 = multOf(Array(NK).fill(0));
const th = fit(data), mF = multOf(th);
const loo = data.map((d, i) => judge(d, multOf(fit(data.filter((_, j) => j !== i)))));
const res = {
  fitted_at: new Date().toISOString().slice(0, 10),
  model: MODEL + (PER_MODE ? " + per-mode" : ""),
  method: "revealed preference: " + MODEL + " fit of per-dimension scales so every team in a logged trade scores it >= 0 and random legal trades between the same teams (decoys) mostly don't, with an L2 pull (lambda " + LAMBDA + ") toward the hand-set guesses; leave-one-trade-out for the held-out numbers",
  n_trades: data.length, n_decoys: data.reduce((a, d) => a + d.neg.length, 0), skipped_players: skippedAll,
  guesses: GUESS,
  fitted: { titleWE: +mF.global.ti.toFixed(2), playoffWE: +mF.global.po.toFixed(2),
    mult: Object.fromEntries(KEYS.filter((k) => k !== "po" && k !== "ti").map((k) => [k, +mF.global[k].toFixed(3)])),
    // per mode, relative to the global scale (odds as one factor: the playoff part's)
    byMode: PER_MODE ? Object.fromEntries(MODES.map((md) => [md, Object.fromEntries(KEYS.filter((k) => k !== "ti").map((k) => [k === "po" ? "odds" : k, +(mF[md][k] / mF.global[k]).toFixed(3)]))])) : null },
  metrics: { guesses_in_sample: summary(data.map((d) => judge(d, m0))), fitted_in_sample: summary(data.map((d) => judge(d, mF))), fitted_held_out: summary(loo) },
  trades: data.map((d, i) => ({ date: d.date, teams: d.teams, guesses: judge(d, m0), fitted: judge(d, mF), held_out: loo[i] })),
};
res.fitted.mult.odds = 1;
fs.writeFileSync(path.join(root, "sources", "team_value_weights_2026-27.json"), JSON.stringify(res, null, 1));
console.log(JSON.stringify({ fitted: res.fitted, metrics: res.metrics }, null, 1));
