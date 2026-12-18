/* Shared site nav. A top bar on desktop, an app-style bottom tab bar on phones.
   Injected first thing in <body> so every page carries the same navigation. */
(function () {
  "use strict";
  var I = {
    solver: '<path d="M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-5.2-5.2"/>',
    machine: '<path d="M7 7h12l-3-3M17 17H5l3 3"/>',
    league: '<path d="M4 6h16M4 12h16M4 18h10"/>',
    books: '<path d="M4 5h16v15H4zM4 10h16M9 5v15M15 5v15"/>',
    value: '<path d="M4 19h16M7 16V9M12 16V5M17 16v-4"/>',
    how: '<path d="M4 5a2 2 0 0 1 2-2h12v18H6a2 2 0 0 1-2-2zM8 7h6"/>',
  };
  var ITEMS = [
    ["index.html", "", "Trade solver", "Solver", "solver"],
    ["machine.html", "", "Trade Machine", "Machine", "machine"],
    ["books.html", "", "Future books", "Books", "books"],
    ["value.html", "", "Team value", "Value", "value"],
    ["classic.html", "league", "League", "League", "league"],
    ["how.html", "", "How it works", "How", "how"],
  ];
  var page = location.pathname.split("/").pop() || "index.html";
  function isOn(it) {
    if (it[0] !== page) return false;
    if (!it[1]) return true;
    return (location.hash.slice(1) || "league") === it[1];
  }
  function html() {
    return '<a class="cl-brand" href="./">' +
      '<svg viewBox="0 0 32 32" width="28" height="28" aria-hidden="true"><rect width="32" height="32" rx="9" fill="#191c24"/><circle cx="16" cy="16" r="9" fill="none" stroke="#ff7a33" stroke-width="1.8"/><path d="M7 16h18M16 7v18M9.6 9.6c3.6 3.6 3.6 9.2 0 12.8M22.4 9.6c-3.6 3.6-3.6 9.2 0 12.8" fill="none" stroke="#ff7a33" stroke-width="1.5"/></svg>' +
      '<span>Cap Lab</span></a><nav class="cl-tabs" aria-label="Sections">' +
      ITEMS.map(function (it) {
        var href = it[0] + (it[1] ? "#" + it[1] : "");
        return '<a href="' + href + '" class="' + (isOn(it) ? "on" : "") + '"><svg viewBox="0 0 24 24" aria-hidden="true">' + I[it[4]] +
          '</svg><span class="l-long">' + it[2] + '</span><span class="l-short">' + it[3] + "</span></a>";
      }).join("") + "</nav>";
  }
  var el = document.createElement("header");
  el.className = "cl-nav";
  el.innerHTML = html();
  document.body.insertBefore(el, document.body.firstChild);
  document.documentElement.classList.add("has-cl-nav");
  addEventListener("hashchange", function () { el.innerHTML = html(); });
})();
