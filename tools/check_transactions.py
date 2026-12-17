"""Compare Basketball-Reference's transactions page with the built data.js; exit 1 on a move we miss.

    python3 tools/check_transactions.py [saved transactions.html]

Basketball-Reference's contract pages (the roster source) update about monthly, so a trade or
signing can sit on the transactions page for weeks before it reaches the rosters. This catches:
  - a trade on a date we have not acknowledged in sources/transactions_checked_2026-27.json
    (the page's trade entries carry no player links, so they are counted per date: apply the trade
    with "trade" corrections in salary_corrections_2026-27.json, then add the date there)
  - a standard signing after opening night whose player is not on the signing team
  - a waiver after opening night whose player is still on the team's tradable roster
"""
import html, json, os, re, subprocess, sys, unicodedata, urllib.request
from datetime import datetime

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.join(HERE, "..")
URL = "https://www.basketball-reference.com/leagues/NBA_2027_transactions.html"
SEASON_START = "2026-10-20"
BBR = {"BRK": "BKN", "CHO": "CHA", "PHO": "PHX"}


def norm(s):
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode()
    s = re.sub(r"[^a-z0-9 ]", " ", s.lower())
    s = re.sub(r"\b(jr|sr|ii|iii|iv|v)\b", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def page():
    if len(sys.argv) > 1:
        return open(sys.argv[1], encoding="utf-8").read()
    req = urllib.request.Request(URL, headers={"User-Agent": "Mozilla/5.0 (cap-lab data check)"})
    return urllib.request.urlopen(req, timeout=60).read().decode("utf-8")


def entries(src):
    """(iso date, paragraph html) for every transaction."""
    out = []
    for m in re.finditer(r"<li><span>([A-Z][a-z]+ \d{1,2}, \d{4})</span>(.*?)</li>", src, re.S):
        d = datetime.strptime(m.group(1), "%B %d, %Y").date().isoformat()
        for p in re.findall(r"<p>(.*?)</p>", m.group(2), re.S):
            out.append((d, p))
    return out


def rosters():
    out = subprocess.run(["node", "-e", "global.window={};eval(require('fs').readFileSync('data.js','utf8'));"
                          "console.log(JSON.stringify(Object.fromEntries(Object.entries(window.ROSTERS)"
                          ".map(([t,ps])=>[t,ps.map(p=>p.player)]))))"],
                         cwd=REPO, capture_output=True, text=True, check=True).stdout
    return {t: {norm(n) for n in ns} for t, ns in json.loads(out).items()}


def main():
    ack = json.load(open(os.path.join(REPO, "sources", "transactions_checked_2026-27.json")))
    seen = ack["trades"]
    ros = rosters()
    problems, trades, last = [], {}, {}
    for d, p in sorted(entries(page()), key=lambda e: e[0]):   # stable: same-day order kept
        text = html.unescape(re.sub(r"<[^>]+>", "", p))
        if " traded " in text:
            trades[d] = trades.get(d, 0) + 1
            continue
        if d < SEASON_START:
            continue
        team = re.search(r'data-attr-(to|from)="([A-Z]{3})"', p)
        who = re.search(r'href="/players/[a-z]/[a-z0-9]+\.html">([^<]+)</a>', p)
        if not (team and who):
            continue
        t, name = BBR.get(team.group(2), team.group(2)), html.unescape(who.group(1))
        if " signed " in text and team.group(1) == "to":
            if re.search(r"two-way|10-day|exhibit|extension|hardship", text, re.I):
                continue
            last[norm(name)] = (d, "signed", t, name)
        elif " waived " in text and team.group(1) == "from":
            last[norm(name)] = (d, "waived", t, name)
    for n, (d, what, t, name) in last.items():   # only a player's latest move counts (signed, then waived)
        if what == "signed" and n not in ros.get(t, set()):
            problems.append(f"{d}: {t} signed {name}, who is not on {t} here (add an 'add' correction)")
        if what == "waived" and n in ros.get(t, set()):
            problems.append(f"{d}: {t} waived {name}, who is still on {t} here (add a 'dead' correction)")
    for d, n in sorted(trades.items()):
        if n > seen.get(d, 0):
            problems.append(f"{d}: Basketball-Reference lists {n} trade(s), {seen.get(d, 0)} acknowledged. Apply it with "
                            "'trade' corrections (plus restrictions, TPE, picks), then record the date in "
                            "sources/transactions_checked_2026-27.json")
    print(f"transactions: {sum(trades.values())} trades on {len(trades)} dates; {len(problems)} problem(s)")
    for x in problems:
        print("  MISSED " + x)
    sys.exit(1 if problems else 0)


if __name__ == "__main__":
    main()
