// Cap Lab analytics (PostHog, same project as lukeblom.fyi).
// Every event carries site: "cap-lab" so this site can be filtered apart.
// The key is PostHog's public, write-only project key, meant to sit in page source.
// GitHub Pages can't run a reverse proxy, so events go straight to us.i.posthog.com
// (ad blockers will drop some).
(function () {
  "use strict";
  var POSTHOG_KEY = "phc_ACsBYtqmSFYJWm23fkS7BCRZZav6rexiD3NjFXsSGeUq";
  var POSTHOG_HOST = "https://us.i.posthog.com";
  var SITE = "cap-lab";
  var local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  var queue = [];

  // window.capTrack(name, props, opts): the one call the rest of the site uses.
  // opts go to posthog.capture (e.g. sendBeacon when the page is closing).
  window.capTrack = function (name, props, opts) {
    props = Object.assign({ site: SITE }, props || {});
    if (local) { try { console.debug("[track]", name, props); } catch (_) {} return; }
    if (window.posthog && window.posthog.__loaded) window.posthog.capture(name, props, opts);
    else queue.push([name, props]);
  };
  // Every dropdown/checkbox change, with what was picked. Autocapture only records that a
  // select was clicked, not its value. Text inputs are skipped (search boxes, masked anyway).
  var fieldOf = function (el) {
    var d = el.dataset || {};
    var keys = ["g", "pl", "plc", "rf", "i", "k", "pk", "cashto"];
    for (var j = 0; j < keys.length; j++) if (d[keys[j]] !== undefined) return keys[j] + ":" + d[keys[j]];
    return el.id || el.getAttribute("aria-label") || (typeof el.className === "string" && el.className.trim().split(/\s+/)[0]) || el.name || "select";
  };
  var shown = function (el) {
    if (el.type === "checkbox" || el.type === "radio") return el.checked;
    var o = el.options && el.options[el.selectedIndex];
    return o ? o.text.trim().slice(0, 80) : el.value;
  };
  document.addEventListener("change", function (ev) {
    var el = ev.target;
    if (!el || !el.tagName) return;
    var tag = el.tagName.toLowerCase();
    if (!(tag === "select" || (tag === "input" && /^(checkbox|radio|range|number)$/.test(el.type)))) return;
    // the rest of the query this control belongs to, so one event tells the whole setup
    var box = el.closest(".aq, .g-opts, .rf, .la-h, .la-col, section, main") || document.body;
    var ctx = {};
    box.querySelectorAll("select").forEach(function (s, n) { if (n < 12) ctx[fieldOf(s)] = shown(s); });
    window.capTrack("control_changed", {
      field: fieldOf(el), value: el.type === "checkbox" ? el.checked : String(el.value).slice(0, 80), label: shown(el),
      view: (location.hash || "").slice(0, 40), context: ctx,
      teams: Array.prototype.map.call(document.querySelectorAll("select.tsel"), function (s) { return s.value; }).join(",") || undefined,
    });
  }, true);

  if (!POSTHOG_KEY || local) return;

  // PostHog's official loader stub.
  !function (t, e) { var o, n, p, r; e.__SV || (window.posthog = e, e._i = [], e.init = function (i, s, a) { function g(t, e) { var o = e.split("."); 2 == o.length && (t = t[o[0]], e = o[1]), t[e] = function () { t.push([e].concat(Array.prototype.slice.call(arguments, 0))) } } (p = t.createElement("script")).type = "text/javascript", p.crossOrigin = "anonymous", p.async = !0, p.src = s.api_host.replace(".i.posthog.com", "-assets.i.posthog.com") + "/static/array.js", (r = t.getElementsByTagName("script")[0]).parentNode.insertBefore(p, r); var u = e; for (void 0 !== a ? u = e[a] = [] : a = "posthog", u.people = u.people || [], u.toString = function (t) { var e = "posthog"; return "posthog" !== a && (e += "." + a), t || (e += " (stub)"), e }, u.people.toString = function () { return u.toString(1) + ".people (stub)" }, o = "init capture register register_once register_for_session unregister opt_out_capturing has_opted_out_capturing opt_in_capturing reset isFeatureEnabled getFeatureFlag onFeatureFlags identify setPersonProperties group startSessionRecording stopSessionRecording".split(" "), n = 0; n < o.length; n++)g(u, o[n]); e._i.push([i, s, a]) }, e.__SV = 1) }(document, window.posthog || []);

  window.posthog.init(POSTHOG_KEY, {
    api_host: POSTHOG_HOST,
    ui_host: "https://us.posthog.com",
    person_profiles: "identified_only",
    persistence: "localStorage",
    capture_pageview: true,
    capture_pageleave: true,
    autocapture: true,
    respect_dnt: true,
    session_recording: { maskAllInputs: true },
    loaded: function (ph) { queue.splice(0).forEach(function (e) { ph.capture(e[0], e[1]); }); },
  });
  // site tag on every event, including autocapture and pageviews
  window.posthog.register({ site: SITE, site_page: location.pathname.split("/").pop() || "index.html" });

  // Internal traffic, same convention as lukeblom.fyi:
  //   ?agent=1 (or automation) tags the session as an agent;
  //   ?me=1 once per device marks you as the owner (localStorage is per site,
  //   so this needs doing once here as well).
  var q = new URLSearchParams(location.search);
  if (q.get("agent") === "1" || navigator.webdriver === true) {
    window.posthog.register_for_session({ internal_traffic: true, traffic_source: "agent" });
  } else {
    if (q.get("me") === "1") { try { localStorage.setItem("cap_internal", "owner"); } catch (_) {} }
    var owner = false;
    try { owner = localStorage.getItem("cap_internal") === "owner"; } catch (_) {}
    if (owner) window.posthog.register({ internal_traffic: true, traffic_source: "owner" });
  }
  var ref = q.get("ref");
  if (ref) { try { localStorage.setItem("cap_ref", ref.toLowerCase().slice(0, 40)); } catch (_) {} }
  try { var r = localStorage.getItem("cap_ref"); if (r) window.posthog.register({ ref_source: r }); } catch (_) {}
})();
