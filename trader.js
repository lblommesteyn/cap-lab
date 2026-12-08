/* z3 in the browser, via its SMT-LIB text interface.
   Lazy-loads the WASM solver on first use. Problems are built as SMT-LIB 2 text
   by smt.js and evaluated with Z3_eval_smtlib2_string on one context per search
   (incremental push/pop). No JS-side AST objects, so no AST-lifetime bugs. */

let _api = null;

export async function loadZ3(onProgress) {
  if (_api) return _api;
  if (!self.crossOriginIsolated) throw new Error("not-isolated");
  onProgress && onProgress("loading the z3 solver (first run downloads ~40MB, cached after)…");
  if (typeof globalThis.initZ3 === "undefined") {
    await new Promise((res, rej) => {
      const sc = document.createElement("script");
      sc.src = "z3-built.js"; sc.onload = res; sc.onerror = () => rej(new Error("z3-built.js failed to load"));
      document.head.appendChild(sc);
    });
  }
  const mod = await import("./z3-api.js");
  const init = mod.init || mod.default.init;
  _api = await init();
  return _api;
}

/* Run a deal search (see smt.js). Returns smt.runDeal's result. */
export async function buildDeal(args, onProgress) {
  const { Z3 } = await loadZ3(onProgress);
  const cfg = Z3.mk_config();
  const ctx = Z3.mk_context(cfg);
  Z3.del_config(cfg);
  try {
    return await window.SMT.runDeal((txt) => Z3.eval_smtlib2_string(ctx, txt), args, onProgress);
  } finally {
    Z3.del_context(ctx);
  }
}
