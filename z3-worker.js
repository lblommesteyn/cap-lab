/* The deal builder's z3 search, off the page's main thread (a dedicated Web Worker).
   The worker loads the same data, engine and SMT encoder as the page, plus the z3 WASM build,
   and runs smt.runDeal on one z3 context per search. z3's own threads (pthreads) are nested
   workers, which need cross-origin isolation here too: the worker script comes through
   coi-serviceworker.js like every other file, so it gets the same COEP/COOP headers.
   Messages in:  {type:"run", id, args, today} | {type:"cancel", id}
   Messages out: {type:"progress"|"done"|"error", id, ...} and {type:"unavailable", message}
   when z3 can't start here (the page then falls back to running it on the main thread). */
const V = new URLSearchParams(self.location.search).get("v") || "1";
self.window = self;                                   // data.js, engine.js and smt.js write to window.*
importScripts(`data.js?v=${V}`, `engine.js?v=${V}`, `smt.js?v=${V}`, "z3-built.js");

let api = null, ctx = null, cancelled = null;
async function load(post) {
  if (api) return api;
  if (!self.crossOriginIsolated) throw new Error("not-isolated");
  post("loading the z3 solver (first run downloads ~40MB, cached after)…");
  const mod = await import("./z3-api.js");
  // z3-built.js finds its own URL from document.currentScript, which a worker doesn't have:
  // tell it where it lives so it can start its pthread workers
  api = await (mod.init || mod.default.init)({ mainScriptUrlOrBlob: new URL("z3-built.js", self.location.href).href });
  return api;
}

self.onmessage = async (e) => {
  const m = e.data;
  if (m.type === "cancel") {
    cancelled = m.id;
    if (api && ctx) try { api.Z3.interrupt(ctx); } catch (err) { /* the context may have just closed */ }
    return;
  }
  if (m.type !== "run") return;
  const { id, args } = m, post = (msg) => self.postMessage({ type: "progress", id, msg });
  self.CAP_TODAY = m.today || null;
  cancelled = null;
  let Z3;
  try { Z3 = (await load(post)).Z3; }
  catch (err) { self.postMessage(err.message === "not-isolated" ? { type: "error", id, message: "not-isolated" } : { type: "unavailable", id, message: String(err && err.message || err) }); return; }
  const cfg = Z3.mk_config();
  ctx = Z3.mk_context(cfg);
  Z3.del_config(cfg);
  try {
    const evalFn = async (txt) => {
      if (cancelled === id) throw new Error("cancelled");
      const out = await Z3.eval_smtlib2_string(ctx, txt);
      if (cancelled === id) throw new Error("cancelled");
      return out;
    };
    const result = await self.SMT.runDeal(evalFn, args, post);
    self.postMessage({ type: "done", id, result });
  } catch (err) {
    self.postMessage({ type: "error", id, message: String(err && err.message || err) });
  } finally {
    const c = ctx; ctx = null;
    Z3.del_context(c);
  }
};
self.postMessage({ type: "ready" });
