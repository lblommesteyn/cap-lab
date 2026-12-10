"""Fetch future draft pick ownership (2027-2033) from SalarySwish and write sources/picks.json.

    python3 tools/fetch_picks.py              # fetch the seven draft pages
    python3 tools/fetch_picks.py --cache DIR  # parse saved pages DIR/sw2027.html ... instead

One row per pick slot (draft year, round, original team). For each slot we keep:
  holder  team that acquired the pick in its most recent trade (the original team if never traded)
  cands   teams SalarySwish lists while the owner is still to be determined (swap, "least favorable of")
  kind    own     never traded, no pending condition
          owned   traded outright to holder
          prot    protected: conveys to holder unless it lands in the protected range
          swap    subject to a pending swap right
          cond    pending condition (more/less favorable of several picks), or tied to another pick
  prot    {lo, hi, roll:[{y,lo,hi}], conv} when the protection text parses (pick numbers, 1-60)
  notes   the pending condition text, as published
Slots whose notes name other teams but not the original team are printed for a hand check (unclear()),
and build_data.py marks them "unclear" so the site can say the terms may be misread.
Only pending terms are kept; resolved ones (past drafts) are dropped.
"""
import datetime, html, json, os, re, sys, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "sources", "picks.json")
YEARS = range(2027, 2034)
URL = "https://www.salaryswish.com/draft/{}"
NAMES = {
    "Atlanta Hawks": "ATL", "Boston Celtics": "BOS", "Brooklyn Nets": "BKN", "Charlotte Hornets": "CHA",
    "Chicago Bulls": "CHI", "Cleveland Cavaliers": "CLE", "Dallas Mavericks": "DAL", "Denver Nuggets": "DEN",
    "Detroit Pistons": "DET", "Golden State Warriors": "GSW", "Houston Rockets": "HOU", "Indiana Pacers": "IND",
    "LA Clippers": "LAC", "Los Angeles Lakers": "LAL", "Memphis Grizzlies": "MEM", "Miami Heat": "MIA",
    "Milwaukee Bucks": "MIL", "Minnesota Timberwolves": "MIN", "New Orleans Pelicans": "NOP", "New York Knicks": "NYK",
    "Oklahoma City Thunder": "OKC", "Orlando Magic": "ORL", "Philadelphia 76ers": "PHI", "Phoenix Suns": "PHX",
    "Portland Trail Blazers": "POR", "Sacramento Kings": "SAC", "San Antonio Spurs": "SAS", "Toronto Raptors": "TOR",
    "Utah Jazz": "UTA", "Washington Wizards": "WAS",
}


def text(x):
    x = re.sub(r"<br\s*/?>", "\n", x)
    x = re.sub(r"<[^>]+>", "", x)
    return re.sub(r"[ \t]+", " ", html.unescape(x)).strip()


def page(year, cache):
    if cache:
        return open(os.path.join(cache, f"sw{year}.html"), encoding="utf-8").read()
    req = urllib.request.Request(URL.format(year), headers={"User-Agent": "Mozilla/5.0 (cap-lab data build)"})
    return urllib.request.urlopen(req, timeout=60).read().decode("utf-8")


# other spellings SalarySwish uses in its notes
ALIASES = {"WAS": ["WSH"], "UTA": ["UTH"], "PHX": ["PHO"], "GSW": ["GS"], "NOP": ["NO"], "SAS": ["SA"], "NYK": ["NY"], "BKN": ["BRK"]}


def team_words(abbr):
    name = next(n for n, a in NAMES.items() if a == abbr)
    return [abbr, *ALIASES.get(abbr, []), name.split()[-1], " ".join(name.split()[:-1])]


def mentions(text_, abbr):
    return any(re.search(rf"\b{re.escape(w)}\b", text_) for w in team_words(abbr))


def unclear(rec):
    """notes that name other teams but never this slot's original team: probably filed under the
    wrong slot when the page was parsed, so the slot's terms may be misread"""
    t = " ".join(rec.get("notes", []))
    if not t or mentions(t, rec["orig"]):
        return False
    return any(mentions(t, a) for a in NAMES.values() if a != rec["orig"])


def parse_prot(notes, year, rnd):
    """protection for this year's slot from the published text, in pick numbers (1-60), or None"""
    t = " ".join(notes)
    base = 30 if rnd == 2 else 0
    sched = {}
    for y, a, b in re.findall(r"(20\d\d)\s*[:\-]\s*(?:Top\s+)?(\d+)\s*-\s*(\d+)", t):
        sched[int(y)] = (int(a), int(b))
    for y, n in re.findall(r"(20\d\d)\s*:\s*Top\s+(\d+)", t, flags=re.I):
        sched[int(y)] = (1, int(n))
    for y, a, b in re.findall(r"[Ll]ottery protected in (20\d\d)\s*\((\d+)-(\d+)\)", t):
        sched[int(y)] = (int(a), int(b))
    lo = hi = None
    if year in sched:
        lo, hi = sched[year]
    else:
        m = re.search(r"[Pp]rotected\s+(\d+)\s*-\s*(\d+)", t) or re.search(r"(\d+)\s*-\s*(\d+)\s+[Pp]rotected", t)
        if m:
            lo, hi = int(m.group(1)), int(m.group(2))
        else:
            m = re.search(r"[Tt]op[ -](\d+)", t)
            if m:
                lo, hi = 1, int(m.group(1))
                if rnd == 2 and hi > 30:            # "Top 55 protected" on a 2nd = picks 31-55
                    lo = 31
    if lo is None:
        return None
    if rnd == 2 and hi <= 30:                    # a 2nd-round range written within the round
        lo, hi = lo + base, hi + base
    roll = [{"y": y, "lo": a, "hi": b} for y, (a, b) in sorted(sched.items()) if y > year]
    conv = None
    if re.search(r"unprotected in (20\d\d)", t):
        conv = "free"
    elif re.search(r"2nd (round|RD)|second-round|2nd-round", t, flags=re.I):
        conv = "2nd"
    elif rnd == 2 or re.search(r"[Nn]ot conveyed|extinguish|no longer", t):
        conv = "none"
    return {"lo": lo, "hi": hi, "roll": roll, "conv": conv}


def parse_year(year, src):
    slots = []
    rows = re.split(r'(?=<tr id="dp_\d+")', src)[1:]
    for row in rows:
        cls = re.match(r'<tr id="dp_\d+" class="([^"]*)"', row).group(1)
        rnd = int(re.search(r"\br_(\d)_", cls).group(1))
        cells = re.findall(r'<td class="[^"]*">(.*?)</td>', row.split('<table class="draft_trade')[0], flags=re.S)
        own_cell, orig_cell = cells[1], cells[2]
        cand = [NAMES[n] for n in re.findall(r'title="([^"]+)"', own_cell) if n in NAMES]
        orig = [NAMES[n] for n in re.findall(r'title="([^"]+)"', orig_cell) if n in NAMES]
        tbd = "TBD" in own_cell
        orig = orig[0] if orig else cand[0]
        # trade history: one table per trade; the holder is whoever acquired this pick most recently
        trades = []
        for tb in re.findall(r'<table class="draft_trade.*?</table>', row, flags=re.S):
            dm = re.search(r'<h6 class="pl5">([^<]+)</h6>', tb)
            try:
                d = datetime.datetime.strptime(dm.group(1).strip(), "%b %d, %Y").date()
            except Exception:
                d = datetime.date(1900, 1, 1)
            for blk in re.split(r'(?=<h6 class="mb10">)', tb)[1:]:
                who = re.search(r'>([^<]+?) Acquire:', blk)
                bold = [text(b) for b in re.findall(r"<b>(.*?)</b>", blk, flags=re.S)]
                bold = [b for b in bold if b]
                if who and any(re.match(rf"{year} (1st|2nd) round pick \({orig}\)", b) for b in bold):
                    trades.append((d, NAMES.get(who.group(1).strip()), bold))
        trades.sort(key=lambda x: x[0], reverse=True)
        holder = trades[0][1] if trades else orig
        # pending terms of the slot, from every trade that touched it (dedup, keep order)
        notes, seen = [], set()
        for _, _, bold in trades:
            marks = {}
            for b in bold:
                m = re.match(r"(\*+)(.*)", b, flags=re.S)
                if m:
                    marks.setdefault(m.group(1), []).append(m.group(2).strip())
            for mk, lines in marks.items():
                if not any("Result: Pending" in l for l in lines):
                    continue
                for l in lines:
                    if "Result:" in l or l in seen:
                        continue
                    seen.add(l)
                    notes.append(re.sub(r"\s*\n\s*", " ; ", l))
        joined = " ".join(notes)
        if "Swap Option" in joined:
            kind = "swap"
        elif re.search(r"favou?rable|Conditions: (?!Lottery protected)|least|most|higher|lower", joined, flags=re.I):
            kind = "cond"                            # depends on other teams' picks: not modelled as a structure
        elif re.search(r"[Pp]rotected", joined):
            kind = "prot"
        elif notes or tbd:
            kind = "cond"
        else:
            kind = "owned" if holder != orig else "own"
        rec = {"y": year, "r": rnd, "orig": orig, "holder": holder, "kind": kind}
        if tbd:
            rec["cands"] = sorted(set(cand))
        if kind == "prot":
            p = parse_prot(notes, year, rnd)
            if p:
                rec["prot"] = p
        if notes:
            rec["notes"] = notes
        slots.append(rec)
    return slots


def main():
    cache = sys.argv[sys.argv.index("--cache") + 1] if "--cache" in sys.argv else None
    picks = []
    for y in YEARS:
        ys = parse_year(y, page(y, cache))
        assert len(ys) == 60, f"{y}: {len(ys)} rows"
        for r in (1, 2):
            got = sorted(s["orig"] for s in ys if s["r"] == r)
            assert got == sorted(NAMES.values()), f"{y} round {r}: teams {got}"
        picks += ys
    out = {
        "source": "SalarySwish draft pages (salaryswish.com/draft/2027 ... /2033)",
        "url": URL.format("YYYY"),
        "fetched": datetime.date.today().isoformat(),
        "note": "Ownership, swaps and protections as published. Pending terms only.",
        "picks": picks,
    }
    json.dump(out, open(OUT, "w"), indent=1)
    from collections import Counter
    print("slots", len(picks), Counter(p["kind"] for p in picks))
    print("protected without a parsed range:", [(p["y"], p["r"], p["orig"]) for p in picks if p["kind"] == "prot" and "prot" not in p])
    print("notes that don't name the original team (check by hand):", [(p["y"], p["r"], p["orig"], p["holder"]) for p in picks if unclear(p)])


if __name__ == "__main__":
    main()
