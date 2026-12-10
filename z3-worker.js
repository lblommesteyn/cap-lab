/* The deal builder's z3 search, off the page's main thread (a dedicated Web Worker).
   The worker loads the same data, engine and SMT encoder as the page, plus the z3 WASM build,
   and runs smt.runDeal on its own z3 context per search, one search at a time (runs queue). z3's own threads (pthreads) are nested
   workers, which need cross-origin isolation here too: the worker script comes through
   coi-serviceworker.js like every other file, so it gets the same COEP/COOP headers.
   Messages in:  {type:"run", id, args, today} | {type:"cancel", id}
   Messages out: {type:"progress"|"done"|"error", id, ...} and {type:"unavailable", message}
   when z3 can't start here (the page then falls back to running it on the main thread). */
const V = new URLSearchParams(self.location.search).get("v") || "1";
self.window = self;                                   // data.js, engine.js and smt.js write to window.*
importScripts(`data.js?v=${V}`, `engine.js?v=${V}`, `smt.js?v=${V}`, "z3-built.js");

let api = null;
const ctxs = new Map(), cancelled = new Set();         // run id -> its own z3 context; ids asked to stop
let queue = Promise.resolve();                        // one search at a time: z3's async calls can't overlap
async function load(post) {
  if (api) return api;
  // the page checked its own isolation before sending a run, so a worker that isn't isolated just
  // can't host z3 here: report it as unavailable and the page runs z3 itself
  if (!self.crossOriginIsolated) throw new Error("worker not cross-origin isolated");
  post("loading the z3 solver (first run downloads ~40MB, cached after)…");
  const mod = await import("./z3-api.js");
  // z3-built.js finds its own URL from document.currentScript, which a worker doesn't have:
  // tell it where it lives so it can start its pthread workers
  api = await (mod.init || mod.default.init)({ mainScriptUrlOrBlob: new URL("z3-built.js", self.location.href).href });
  return api;
}

async function run(m) {
  const { id, args } = m, post = (msg) => self.postMessage({ type: "progress", id, msg });
  if (cancelled.has(id)) { cancelled.delete(id); self.postMessage({ type: "error", id, message: "cancelled" }); return; }
  self.CAP_TODAY = m.today || null;
  let Z3;
  try { Z3 = (await load(post)).Z3; }
  catch (err) { self.postMessage({ type: "unavailable", id, message: String(err && err.message || err) }); return; }
  const cfg = Z3.mk_config();
  const ctx = Z3.mk_context(cfg);
  Z3.del_config(cfg);
  ctxs.set(id, ctx);
  try {
    const evalFn = async (txt) => {
      if (cancelled.has(id)) throw new Error("cancelled");
      const out = await Z3.eval_smtlib2_string(ctx, txt);
      if (cancelled.has(id)) throw new Error("cancelled");
      return out;
    };
    const result = await self.SMT.runDeal(evalFn, args, post);
    self.postMessage({ type: "done", id, result });
  } catch (err) {
    self.postMessage({ type: "error", id, message: String(err && err.message || err) });
  } finally {
    ctxs.delete(id); cancelled.delete(id);
    Z3.del_context(ctx);
  }
}

self.onmessage = (e) => {
  const m = e.data;
  if (m.type === "cancel") {
    cancelled.add(m.id);
    const c = ctxs.get(m.id);
    if (api && c) try { api.Z3.interrupt(c); } catch (err) { /* the context may have just closed */ }
    return;
  }
  if (m.type !== "run") return;
  queue = queue.then(() => run(m), () => run(m));
};
self.postMessage({ type: "ready" });
