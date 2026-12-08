/* Fuzzy player search shared by every search box on the site.
   Matches typos, prefixes, initials ("sga"), common nicknames ("wemby") and teams
   ("lakers"), ignoring accents and punctuation. Also wires keyboard navigation
   (up/down, Enter, Escape) onto a suggestion dropdown. */
(function () {
  "use strict";
  const norm = (s) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[.'’]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
  const SUFFIX = new Set(["jr", "sr", "ii", "iii", "iv"]);
  const tokens = (s) => norm(s).split(" ").filter((t) => t && !SUFFIX.has(t));

  // nickname -> full name (only used when that player is in the data)
  const ALIAS = {
    "wemby": "Victor Wembanyama", "sga": "Shai Gilgeous-Alexander", "shai": "Shai Gilgeous-Alexander",
    "joker": "Nikola Jokić", "the joker": "Nikola Jokić", "greek freak": "Giannis Antetokounmpo",
    "steph": "Stephen Curry", "chef curry": "Stephen Curry", "kd": "Kevin Durant", "slim reaper": "Kevin Durant",
    "bron": "LeBron James", "king james": "LeBron James", "lbj": "LeBron James", "ad": "Anthony Davis",
    "kat": "Karl-Anthony Towns", "ant": "Anthony Edwards", "ant man": "Anthony Edwards", "ja": "Ja Morant",
    "dame": "Damian Lillard", "book": "Devin Booker", "jt": "Jayson Tatum", "jb": "Jaylen Brown",
    "pg": "Paul George", "pg13": "Paul George", "cp3": "Chris Paul", "spida": "Donovan Mitchell",
    "the process": "Joel Embiid", "jimmy buckets": "Jimmy Butler", "the beard": "James Harden",
    "kawhi": "Kawhi Leonard", "the klaw": "Kawhi Leonard", "zo": "Lonzo Ball", "melo": "LaMelo Ball",
    "jjj": "Jaren Jackson Jr.", "trae": "Trae Young", "ice trae": "Trae Young", "flagg": "Cooper Flagg",
    "dlo": "D'Angelo Russell", "bam": "Bam Adebayo", "jokic": "Nikola Jokić", "luka": "Luka Dončić",
  };
  const TEAM_NAMES = {
    ATL: "atlanta hawks", BOS: "boston celtics", BKN: "brooklyn nets", CHA: "charlotte hornets", CHI: "chicago bulls",
    CLE: "cleveland cavaliers cavs", DAL: "dallas mavericks mavs", DEN: "denver nuggets", DET: "detroit pistons",
    GSW: "golden state warriors dubs", HOU: "houston rockets", IND: "indiana pacers", LAC: "la clippers los angeles clippers",
    LAL: "la lakers los angeles lakers", MEM: "memphis grizzlies grizz", MIA: "miami heat", MIL: "milwaukee bucks",
    MIN: "minnesota timberwolves wolves", NOP: "new orleans pelicans pels", NYK: "new york knicks", OKC: "oklahoma city thunder okc",
    ORL: "orlando magic", PHI: "philadelphia 76ers sixers philly", PHX: "phoenix suns", POR: "portland trail blazers blazers",
    SAC: "sacramento kings", SAS: "san antonio spurs", TOR: "toronto raptors raps", UTA: "utah jazz", WAS: "washington wizards wiz",
  };

  // Damerau-Levenshtein distance, early exit above `max`
  function dist(a, b, max) {
    if (Math.abs(a.length - b.length) > max) return max + 1;
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
      let rowMin = Infinity;
      for (let j = 1; j <= b.length; j++) {
        const c = a[i - 1] === b[j - 1] ? 0 : 1;
        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + c);
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
        rowMin = Math.min(rowMin, d[i][j]);
      }
      if (rowMin > max) return max + 1;
    }
    return d[a.length][b.length];
  }
  const subseq = (q, s) => { let i = 0; for (const ch of s) if (ch === q[i]) i++; return i === q.length; };

  // how well one query token matches one name token (0 = not at all)
  function tokScore(qt, nt) {
    if (qt === nt) return 1;
    if (nt.startsWith(qt)) return qt.length === 1 ? 0.55 : 0.92 - 0.02 * Math.min(4, nt.length - qt.length);
    if (qt.length >= 3 && nt.includes(qt)) return 0.72;
    const max = qt.length >= 7 ? 2 : qt.length >= 4 ? 1 : 0;
    if (max) {
      const d = dist(qt, nt.slice(0, Math.max(qt.length, nt.length)), max);
      if (d <= max) return 0.8 - 0.12 * d;
      const dp = dist(qt, nt.slice(0, qt.length), max);         // typo inside a prefix: "wembanya"
      if (dp <= max && nt.length > qt.length) return 0.7 - 0.12 * dp;
    }
    if (qt.length >= 3 && subseq(qt, nt) && qt[0] === nt[0]) return 0.45;
    return 0;
  }

  function scorePlayer(q, qts, p) {
    const nts = tokens(p.player), full = nts.join(" ");
    if (full === q) return 2;
    if (ALIAS[q] && norm(ALIAS[q]) === norm(p.player)) return 1.9;
    let best = 0;
    // every query token must match some name token
    let sum = 0;
    for (const qt of qts) {
      let s = 0;
      for (const nt of nts) s = Math.max(s, tokScore(qt, nt));
      if (!s) { sum = -1; break; }
      sum += s;
    }
    if (sum > 0) {
      best = sum / qts.length;
      if (tokScore(qts[0], nts[0]) >= 0.9 || tokScore(qts[0], nts[nts.length - 1]) >= 0.9) best += 0.05;
      if (qts.length > 1) best += 0.05;
    }
    // initials: "sga", "kat", "jjj"
    if (qts.length === 1 && q.length >= 2 && q.length <= 4) {
      const ini = norm(p.player).split(" ").map((t) => t[0]).join("");
      if (ini === q) best = Math.max(best, 0.88);
    }
    // whole-name typo: "jokich", "lebronjames"
    if (!best && q.length >= 5) {
      const compact = full.replace(/ /g, ""), qc = q.replace(/ /g, "");
      const d = dist(qc, compact, 2);
      if (d <= 2) best = 0.6 - 0.1 * d;
    }
    return best;
  }

  /** items: [{team, player, salary, ...}]; returns the best matches first. */
  function search(query, items, { limit = 8, exclude } = {}) {
    const q = norm(query);
    if (!q) return [];
    const qts = q.split(" ");
    const teamHits = Object.entries(TEAM_NAMES).filter(([abbr, names]) =>
      abbr.toLowerCase() === q || names.split(" ").some((w) => w.length >= 3 && (w === q || (q.length >= 3 && w.startsWith(q)))) || names.startsWith(q)).map(([a]) => a);
    const scored = [];
    for (const p of items) {
      if (exclude && exclude.has(p.team + "|" + p.player)) continue;
      let s = scorePlayer(q, qts, p);
      if (!s && teamHits.includes(p.team)) s = 0.5;          // "lakers" lists the Lakers
      if (s > 0) scored.push([s, p]);
    }
    scored.sort((a, b) => b[0] - a[0] || b[1].salary - a[1].salary);
    return scored.slice(0, limit).map((x) => x[1]);
  }

  /** Arrow keys / Enter / Escape on an input whose dropdown holds [data-pick] buttons. */
  function keys(input, getBox, pick) {
    if (input._fuzzKeys) return; input._fuzzKeys = true;
    let active = 0;
    const btns = () => [...(getBox()?.querySelectorAll("[data-pick]") || [])];
    const mark = () => btns().forEach((b, i) => b.classList.toggle("active", i === active));
    input.addEventListener("input", () => { active = 0; setTimeout(mark, 0); });
    input.addEventListener("keydown", (e) => {
      const bs = btns();
      if (e.key === "ArrowDown" && bs.length) { active = (active + 1) % bs.length; mark(); e.preventDefault(); }
      else if (e.key === "ArrowUp" && bs.length) { active = (active - 1 + bs.length) % bs.length; mark(); e.preventDefault(); }
      else if (e.key === "Enter" && bs.length) { e.preventDefault(); pick(bs[Math.min(active, bs.length - 1)]); active = 0; }
      else if (e.key === "Escape") { input.blur(); }
    });
  }

  window.FUZZ = { search, keys, norm };
})();
