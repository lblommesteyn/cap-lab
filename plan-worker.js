/* The Plan goal's search (planner.js), off the page's main thread (a dedicated Web Worker).
   A search makes a few dozen engine calls that each take up to a second, so on the page it froze
   the tab and Cancel couldn't be pressed. The worker loads the same data, engine, picks and planner
   as the page and runs PLAN.search exactly as the page would; the page cancels by terminating it.
   Plans come back as their steps only (no league states): the page replays each one with
   PLAN.verifyPlan on its own snapshot of the same data and date, which is what search() itself
   does before it returns a plan, so the plans shown are the same.
   Messages in:  {type:"run", id, goal, opts, today}
   Messages out: {type:"ready"}, {type:"progress", id, checked}, {type:"done", id, res}, {type:"error", id, message} */
const V = new URLSearchParams(self.location.search).get("v") || "1";
self.window = self;                                   // data.js, engine.js and planner.js write to window.*
importScripts(`data.js?v=${V}`, `engine.js?v=${V}`, `picks.js?v=${V}`, `planner.js?v=${V}`);

self.onmessage = async (e) => {
  const m = e.data;
  if (m.type !== "run") return;
  const { id } = m;
  try {
    const PL = self.PLAN;
    self.CAP_TODAY = m.today;                         // the page's date (today, or the date it previews)
    let last = 0;
    const res = await PL.search(m.goal, {
      ...m.opts,
      start: PL.snapshot(m.today),
      onProgress: (st) => { const now = Date.now(); if (now - last > 100) { last = now; self.postMessage({ type: "progress", id, checked: st.checked }); } },
    });
    const plans = res.plans.map((p) => ({ goal: p.goal, team: p.team, steps: p.steps, cost: p.cost, net: p.net, score: p.score, preps: p.preps }));
    self.postMessage({ type: "done", id, res: { plans, stats: res.stats, direct: res.direct, bounds: res.bounds, closed: res.closed || false } });
  } catch (err) {
    self.postMessage({ type: "error", id, message: String((err && err.message) || err) });
  }
};
self.postMessage({ type: "ready" });
