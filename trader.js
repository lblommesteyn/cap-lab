/* z3 in the browser, via its SMT-LIB text interface.
   Problems are built as SMT-LIB 2 text by smt.js and evaluated with Z3_eval_smtlib2_string on
   one context per search (incremental push/pop). No JS-side AST objects, so no AST-lifetime bugs.
   The search runs in a Web Worker (z3-worker.js) so the page stays responsive; if a worker can't
   start z3 in this browser it runs here, on the main thread, as before. Identical searches in one
   session are answered from a cache. cancel() stops the running search. */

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

/* ---- session cache: same question, same answer (until the page reloads) ---- */
const _cache = new Map(), CACHE_MAX = 24;
export function cacheKey(args) {
  const a = { ...args, targets: (args.targets || []).map((t) => t.team + "|" + t.player) };
  return JSON.stringify([a, window.CAP_TODAY || window.ENG.today(), window.APP_V || ""]);
}
export const cacheSize = () => _cache.size;

/* ---- the worker ---- */
let _worker = null, _workerBroken = false, _seq = 0, _job = null;
function worker() {
  if (_worker) return _worker;
  const w = new Worker("z3-worker.js?v=" + (window.APP_V || "1"));
  w.onmessage = (e) => {
    const m = e.data, j = _job;
    if (m.type === "ready" || !j || m.id !== j.id) return;
    if (m.type === "progress") j.onProgress(m.msg);
    else if (m.type === "done") j.resolve(m.result);
    else if (m.type === "unavailable" || (m.type === "error" && m.message === "not-isolated")) { _workerBroken = true; j.reject(new Error("worker-unavailable")); }
    else if (m.type === "error") j.reject(new Error(m.message));
  };
  // the script itself failed (e.g. importScripts or nested workers unsupported)
  w.onerror = (e) => { e.preventDefault && e.preventDefault(); _workerBroken = true; _worker = null; w.terminate(); if (_job) _job.reject(new Error("worker-unavailable")); };
  return (_worker = w);
}
function viaWorker(args, onProgress) {
  return new Promise((resolve, reject) => {
    if (_job) _job.reject(new Error("cancelled"));          // never orphan a promise (buildDeal already waits)
    const id = ++_seq, done = (f) => (x) => { if (_job && _job.id === id) { clearTimeout(_job.kill); _job = null; } f(x); };
    _job = { id, onProgress, resolve: done(resolve), reject: done(reject), kill: null };
    let w;
    try { w = worker(); } catch (e) { _workerBroken = true; _job.reject(new Error("worker-unavailable")); return; }
    w.postMessage({ type: "run", id, args, today: window.CAP_TODAY || null });
  });
}

/* ---- main-thread fallback ---- */
let _mainCancel = null;
async function onMainThread(args, onProgress) {
  // cancel works from the start, including while z3 is still downloading
  let stop = false, Z3 = null, ctx = null;
  _mainCancel = () => { stop = true; if (ctx) try { Z3.interrupt(ctx); } catch (e) { /* closed */ } };
  try { Z3 = (await loadZ3(onProgress)).Z3; }
  catch (e) { _mainCancel = null; throw e; }
  if (stop) { _mainCancel = null; throw new Error("cancelled"); }
  const cfg = Z3.mk_config();
  ctx = Z3.mk_context(cfg);
  Z3.del_config(cfg);
  try {
    return await window.SMT.runDeal(async (txt) => {
      if (stop) throw new Error("cancelled");
      const out = await Z3.eval_smtlib2_string(ctx, txt);
      if (stop) throw new Error("cancelled");
      // between steps, let the page paint and take clicks
      await new Promise((r) => setTimeout(r, 0));
      return out;
    }, args, onProgress);
  } finally {
    _mainCancel = null;
    Z3.del_context(ctx);
  }
}

/* Run a deal search (see smt.js). Returns smt.runDeal's result, plus cached:true on a repeat.
   One search at a time: a new one cancels the running one (its promise rejects "cancelled") and
   starts once it has stopped, so two searches never share z3. */
let _last = Promise.resolve(), _gen = 0, _active = 0;
export function buildDeal(args, onProgress = () => {}) {
  if (!self.crossOriginIsolated) return Promise.reject(new Error("not-isolated"));
  if (running()) cancel();
  const g = ++_gen;
  _active++;
  const p = _last.then(() => runOne(g, args, onProgress)).finally(() => _active--);
  _last = p.catch(() => {});
  return p;
}
async function runOne(g, args, onProgress) {
  if (g !== _gen) throw new Error("cancelled");               // cancelled or replaced while it waited
  const key = cacheKey(args);
  if (_cache.has(key)) {
    const r = _cache.get(key);
    _cache.delete(key); _cache.set(key, r);                    // most recently used last
    onProgress("same search as before in this session: cached result");
    return { ...r, cached: true };
  }
  let r = null, where = "worker";
  if (!_workerBroken && typeof Worker !== "undefined") {
    try { r = await viaWorker(args, onProgress); }
    catch (e) { if (e.message !== "worker-unavailable") throw e; if (_worker) { _worker.terminate(); _worker = null; } }
  }
  if (!r) { where = "main"; r = await onMainThread(args, onProgress); }
  // a search that found nothing in time isn't reused: it might finish next time
  if (r.status === "sat" || r.status === "unsat") {
    _cache.set(key, r);
    if (_cache.size > CACHE_MAX) _cache.delete(_cache.keys().next().value);
  }
  return { ...r, cached: false, where };
}

/* Stop the running search. The worker interrupts z3 and stops after the current step; if it
   doesn't answer within 1.5s it is shut down (the next search starts a fresh one). */
export function cancel() {
  _gen++;
  if (_mainCancel) { _mainCancel(); return; }
  const j = _job;
  if (!j || !_worker) return;
  _worker.postMessage({ type: "cancel", id: j.id });
  j.kill = setTimeout(() => {
    if (_job !== j) return;
    _worker.terminate(); _worker = null;
    j.reject(new Error("cancelled"));
  }, 1500);
}
export const running = () => _active > 0;
