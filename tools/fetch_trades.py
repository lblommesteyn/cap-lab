"""This season's trades, for the team-value model's trade history (teamvalue.js). Reads the
Basketball-Reference transactions page and fills the trades it lists without names from
sources/trades_manual_2026-27.json (ESPN). Writes sources/trades_2026-27.json.
Run: python3 tools/fetch_trades.py [saved_page.html]"""
import datetime, html, json, os, re, sys, urllib.request

URL = "https://www.basketball-reference.com/leagues/NBA_2027_transactions.html"
HERE = os.path.dirname(__file__)
SRC = os.path.join(HERE, "..", "sources")
FIX = {"BRK": "BKN", "CHO": "CHA", "PHO": "PHX"}
MONTHS = {m: i + 1 for i, m in enumerate(["January", "February", "March", "April", "May", "June", "July", "August",
                                         "September", "October", "November", "December"])}


def iso(d):
    m, day, y = re.match(r"(\w+) (\d+), (\d+)", d).groups()
    return "%s-%02d-%02d" % (y, MONTHS[m], int(day))


def items(s):
    """'A, B and a 2028 1st round draft pick' -> players, picks, cash"""
    s = re.sub(r"\(.*?\)", "", s)
    parts = [x.strip() for x in re.split(r",\s*(?:and\s+)?|\s+and\s+", s) if x.strip()]
    players, picks, cash = [], [], False
    for x in parts:
        m = re.search(r"(\d{4}) (1st|2nd) round draft pick", x)
        if m:
            picks.append({"y": int(m.group(1)), "r": 1 if m.group(2) == "1st" else 2, "orig": None})
        elif x.lower().startswith("cash"):
            cash = True
        else:
            players.append(re.sub(r"^a\s+", "", x))
    return players, picks, cash


def parse(page):
    trades = []
    for d, body in re.findall(r"<li><span>([^<]+)</span>(.*?)</li>", page, re.S):
        for p in re.findall(r"<p>(.*?)</p>", body, re.S):
            if "traded" not in p:
                continue
            t = re.sub(r'<a data-attr-(?:from|to)="([A-Z]{3})"[^>]*>[^<]*</a>', r"[\1]", p)
            t = html.unescape(re.sub("<[^>]+>", "", t))
            if "[" not in t:                       # names not in the static page
                trades.append({"date": iso(d), "moves": None, "text": t.strip()})
                continue
            moves = []
            mk = lambda a, b, x: moves.append(dict(zip(("players", "picks", "cash"), items(x)), **{"from": FIX.get(a, a), "to": FIX.get(b, b)}))
            body1 = t.split(".  ")[0]
            m2 = re.match(r"The \[([A-Z]{3})\] traded (.*?) to the \[([A-Z]{3})\] for (.*?)\.?$", body1)
            if m2 and "-team trade" not in body1:
                a, x, b, y = m2.groups()
                mk(a, b, x); mk(b, a, y)
            else:
                for a, x, b in re.findall(r"the \[([A-Z]{3})\] traded (.*?) to the \[([A-Z]{3})\]", body1):
                    mk(a, b, x)
            trades.append({"date": iso(d), "moves": moves, "text": t.strip()[:400]})
    return trades


if __name__ == "__main__":
    if len(sys.argv) > 1:
        page = open(sys.argv[1], encoding="utf-8").read()
    else:
        req = urllib.request.Request(URL, headers={"User-Agent": "Mozilla/5.0 (cap-lab trades)"})
        page = urllib.request.urlopen(req, timeout=30).read().decode("utf-8")
    trades = parse(page)
    man = json.load(open(os.path.join(SRC, "trades_manual_2026-27.json"), encoding="utf-8"))
    by_date = {}
    for m in man["trades"]:
        by_date.setdefault(m["date"], []).append(m)
    missing = []
    for t in trades:
        if t["moves"] is not None:
            t["src"] = "bbref"
            continue
        # Basketball-Reference dates a trade by when it was processed, sometimes a day after it was announced
        d = datetime.date.fromisoformat(t["date"])
        cands = [x for k in (d, d - datetime.timedelta(days=1)) for x in by_date.get(k.isoformat(), [])]
        if cands:
            m = cands[0]; by_date[m["date"]].remove(m)
            ts = list(m["gets"])          # ESPN's are two-team trades: each side sent what the other got
            t.update({"moves": [{"from": ts[1 - i], "to": k, "players": m["gets"][k]["players"], "picks": m["gets"][k]["picks"],
                                 "cash": m["gets"][k].get("cash", False)} for i, k in enumerate(ts)], "src": "espn", "date": m["date"]})
        else:
            t["src"] = "missing"; missing.append(t["date"])
    # multi-year signings and extensions (sources/signings_2026_27.json, Basketball-Reference text)
    st = json.load(open(os.path.join(SRC, "standings_2026-27.json"), encoding="utf-8"))
    names = {}
    for m in re.finditer(r'<a [^>]*href="/teams/([A-Z]{3})/2027.html">([^<]+)</a>', page):
        names[html.unescape(m.group(2))] = FIX.get(m.group(1), m.group(1))
    sig = []
    for x in json.load(open(os.path.join(SRC, "signings_2026_27.json"), encoding="utf-8")):
        m = re.match(r"The (.+?) signed (.+?) to a (multi-year contract|contract extension)", x["text"])
        if m and m.group(1) in names:
            sig.append({"date": x["date"], "team": names[m.group(1)], "player": m.group(2),
                        "kind": "extension" if "extension" in m.group(3) else "multi-year"})
    out = {"source": "Basketball-Reference transactions; ESPN trade tracker for trades it lists without names", "url": URL,
           "fetched": datetime.date.today().isoformat(), "missing": missing, "trades": trades, "signings": sig}
    json.dump(out, open(os.path.join(SRC, "trades_2026-27.json"), "w", encoding="utf-8"), indent=1, ensure_ascii=False)
    print("trades: %d (%d without details: %s) | multi-year signings and extensions: %d" % (len(trades), len(missing), ", ".join(missing), len(sig)))
