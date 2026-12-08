/* Real z3 (SMT) in the browser. Lazy-loads the WASM on first use, then solves
   two things no public trade tool does:
     1. the OPTIMAL legal package (fewest players) for one team to acquire a player;
     2. a legal 3-TEAM deal, routing ballast through a cap-room facilitator.
   Constraints are inlined per solve (a shared helper tripped a z3-wasm AST quirk).
   2026-27 CBA rules; results re-checked by the same engine the Trade Machine uses. */

let _z3 = null;
export function z3Ready() { return _z3 != null; }

export async function loadZ3(onProgress) {
  if (_z3) return _z3;
  if (!self.crossOriginIsolated) throw new Error("not-isolated");
  onProgress && onProgress("loading solver (first run downloads ~40MB)…");
  if (typeof globalThis.initZ3 === "undefined") {
    await new Promise((res, rej) => {
      const sc = document.createElement("script");
      sc.src = "z3-built.js"; sc.onload = res; sc.onerror = () => rej(new Error("z3-built.js failed"));
      document.head.appendChild(sc);
    });
  }
  const mod = await import("./z3-api.js");
  const init = mod.init || mod.default.init;
  const { Context } = await init();
  _z3 = Context("main");
  return _z3;
}

/* OPTIMAL single-team package: fewest players (tiebreak least salary) for `acq`
   to legally take in `target`. Returns {feasible, outgoing, outTot, after, tier}. */
export async function solveOptimal(acq, target, onProgress) {
  const z = await loadZ3(onProgress);
  const s = window.ENG.S, TS = window.ENG.teamSalary;
  const R0 = z.Real.val(0), I0 = z.Int.val(0);
  const rv = (n) => z.Real.val(Math.round(n)), rp = (n) => z.Real.val(n);
  const roster = window.ROSTERS[acq];
  const opt = new z.Optimize();
  const b = roster.map((_, i) => z.Bool.const("o" + i));
  const out = roster.map((p, i) => z.If(b[i], rv(p.salary), R0)).reduce((x, y) => x.add(y), R0);
  const cnt = roster.map((_, i) => z.If(b[i], z.Int.val(1), z.Int.val(0))).reduce((x, y) => x.add(y), I0);
  const after = rv(TS(acq)).sub(out).add(rv(target.salary));
  const t = s.tiers;
  const tcap = z.If(out.le(rv(t[0].ub)), out.mul(rp(t[0].pct)).add(rv(t[0].flat)),
    z.If(out.le(rv(t[1].ub)), out.add(rv(t[1].flat)), out.mul(rp(t[2].pct)).add(rv(t[2].flat))));
  const apron1 = (TS(acq) > s.apron1) ? z.Bool.val(true) : after.gt(rv(s.apron1));
  opt.add(z.Or(after.le(rv(s.cap)), z.If(apron1, rv(target.salary).le(out), rv(target.salary).le(tcap))));
  const apron2 = (TS(acq) > s.apron2) ? z.Bool.val(true) : after.gt(rv(s.apron2));
  opt.add(z.Implies(apron2, cnt.le(z.Int.val(1))));
  opt.minimize(cnt);
  opt.minimize(out);
  if (await opt.check() !== "sat") return { feasible: false };
  const m = opt.model();
  const outgoing = roster.filter((_, i) => m.eval(b[i]).toString() === "true");
  const outTot = outgoing.reduce((a, p) => a + p.salary, 0);
  const after2 = TS(acq) - outTot + target.salary;
  return { feasible: true, outgoing, outTot, after: after2, tier: window.ENG.tierOf(after2) };
}

/* 3-TEAM: `acq` acquires `target` from `from`; acq's package is split between
   `from` and a cap-room facilitator; minimise salary sent out. */
export async function solve3Team(acq, from, target, onProgress) {
  const z = await loadZ3(onProgress);
  const s = window.ENG.S, TS = window.ENG.teamSalary;
  const room = Object.keys(window.ROSTERS)
    .filter((t) => t !== acq && t !== from)
    .map((t) => ({ t, room: s.cap - TS(t) }))
    .filter((x) => x.room > 2e6).sort((a, b) => b.room - a.room).slice(0, 4);
  for (const cand of room) {
    onProgress && onProgress(`z3 routing a deal via ${cand.t}…`);
    const built = buildFacilitator(z, acq, from, target, cand.t);   // synchronous build
    if (await built.opt.check() !== "sat") continue;
    const m = built.opt.model();
    const toBList = built.Ap.filter((_, i) => m.eval(built.toB[i]).toString() === "true");
    const toCList = built.Ap.filter((_, i) => m.eval(built.toC[i]).toString() === "true");
    return { found: true, via: cand.t, A: acq, B: from, target, toBList, toCList,
      movedTotal: toBList.concat(toCList).reduce((a, p) => a + p.salary, 0) + target.salary };
  }
  return { found: false };
}

function buildFacilitator(z, A, B, C, target) {
  const s = window.ENG.S, TS = window.ENG.teamSalary, MC = window.ENG.matchingCap;
  const R0 = z.Real.val(0), I0 = z.Int.val(0);
  const rv = (n) => z.Real.val(Math.round(n)), rp = (n) => z.Real.val(n);
  const opt = new z.Optimize();
  const Ap = window.ROSTERS[A];
  const toB = Ap.map((_, i) => z.Bool.const("b" + i));
  const toC = Ap.map((_, i) => z.Bool.const("c" + i));
  Ap.forEach((_, i) => opt.add(z.Not(z.And(toB[i], toC[i]))));
  const moved = Ap.map((_, i) => z.Or(toB[i], toC[i]));
  const Aout = Ap.map((p, i) => z.If(moved[i], rv(p.salary), R0)).reduce((x, y) => x.add(y), R0);
  const Acnt = Ap.map((_, i) => z.If(moved[i], z.Int.val(1), z.Int.val(0))).reduce((x, y) => x.add(y), I0);
  const toBsum = Ap.map((p, i) => z.If(toB[i], rv(p.salary), R0)).reduce((x, y) => x.add(y), R0);
  const toCsum = Ap.map((p, i) => z.If(toC[i], rv(p.salary), R0)).reduce((x, y) => x.add(y), R0);

  // A acquires target (symbolic outgoing) — full matching + aggregation
  const aAfter = rv(TS(A)).sub(Aout).add(rv(target.salary)), t = s.tiers;
  const aTcap = z.If(Aout.le(rv(t[0].ub)), Aout.mul(rp(t[0].pct)).add(rv(t[0].flat)),
    z.If(Aout.le(rv(t[1].ub)), Aout.add(rv(t[1].flat)), Aout.mul(rp(t[2].pct)).add(rv(t[2].flat))));
  const aAp1 = (TS(A) > s.apron1) ? z.Bool.val(true) : aAfter.gt(rv(s.apron1));
  opt.add(z.Or(aAfter.le(rv(s.cap)), z.If(aAp1, rv(target.salary).le(Aout), rv(target.salary).le(aTcap))));
  const aAp2 = (TS(A) > s.apron2) ? z.Bool.val(true) : aAfter.gt(rv(s.apron2));
  opt.add(z.Implies(aAp2, Acnt.le(z.Int.val(1))));

  // B sends only the target (constant outgoing) — matching bound computed in JS
  const bAfter = rv(TS(B)).sub(rv(target.salary)).add(toBsum), bTcap = MC(target.salary);
  const bAp1 = (TS(B) > s.apron1) ? z.Bool.val(true) : bAfter.gt(rv(s.apron1));
  opt.add(z.Or(bAfter.le(rv(s.cap)), z.If(bAp1, toBsum.le(rv(target.salary)), toBsum.le(rv(bTcap)))));

  // C: cap-room facilitator that must actually absorb salary
  opt.add(rv(TS(C)).add(toCsum).le(rv(s.cap)));
  opt.add(toCsum.gt(R0));
  opt.minimize(Aout);
  return { opt, Ap, toB, toC };
}
