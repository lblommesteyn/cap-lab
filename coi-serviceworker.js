/*! Cross-origin isolation via service worker (COEP credentialless), based on
    gzuidhof/coi-serviceworker (MIT). Lets z3's WASM threads run on GitHub Pages
    while cross-origin images (NBA headshots) still load. */
if (typeof window === "undefined") {
  self.addEventListener("install", () => self.skipWaiting());
  self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
  self.addEventListener("fetch", function (event) {
    const r = event.request;
    if (r.cache === "only-if-cached" && r.mode !== "same-origin") return;
    const request = r.mode === "no-cors" ? new Request(r, { credentials: "omit" }) : r;
    event.respondWith(
      fetch(request).then((response) => {
        if (response.status === 0) return response;
        const h = new Headers(response.headers);
        h.set("Cross-Origin-Embedder-Policy", "credentialless");
        h.set("Cross-Origin-Opener-Policy", "same-origin");
        return new Response(response.body, { status: response.status, statusText: response.statusText, headers: h });
      }).catch((e) => console.error(e))
    );
  });
} else {
  (() => {
    if (window.crossOriginIsolated) return;                 // already isolated
    const reloaded = sessionStorage.getItem("coiReloaded");
    if (reloaded) return;                                   // tried once; browser may not support credentialless
    if (!window.isSecureContext || !navigator.serviceWorker) return;
    navigator.serviceWorker.register(document.currentScript.src).then((reg) => {
      const reload = () => { sessionStorage.setItem("coiReloaded", "1"); window.location.reload(); };
      reg.addEventListener("updatefound", reload);
      if (reg.active && !navigator.serviceWorker.controller) reload();
    }).catch((e) => console.error("COI SW registration failed:", e));
  })();
}
