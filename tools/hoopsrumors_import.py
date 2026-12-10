"""Turn two Hoops Rumors tracker pages into source files (run by hand when the pages change).

    curl -sL -o /tmp/tpe.html https://hoopsrumors.com/2012/02/outstanding-trade-exceptions.html
    python3 tools/hoopsrumors_import.py tpe /tmp/tpe.html  > sources/tpe_2026-27.json
    curl -sL -o /tmp/cash.html https://www.hoopsrumors.com/2026/08/cash-sent-received-in-nba-trades-for-2026-27.html
    python3 tools/hoopsrumors_import.py cash /tmp/cash.html > sources/cash_2026-27.json

The pages are parsed as text; anything the parser can't read stops it with an error rather than
writing a partial file.
"""
import html, json, re, sys

TEAMS = {
    "Atlanta Hawks": "ATL", "Boston Celtics": "BOS", "Brooklyn Nets": "BKN", "Charlotte Hornets": "CHA",
    "Chicago Bulls": "CHI", "Cleveland Cavaliers": "CLE", "Dallas Mavericks": "DAL", "Denver Nuggets": "DEN",
    "Detroit Pistons": "DET", "Golden State Warriors": "GSW", "Houston Rockets": "HOU", "Indiana Pacers": "IND",
    "Los Angeles Clippers": "LAC", "LA Clippers": "LAC", "Los Angeles Lakers": "LAL", "Memphis Grizzlies": "MEM",
    "Miami Heat": "MIA", "Milwaukee Bucks": "MIL", "Minnesota Timberwolves": "MIN", "New Orleans Pelicans": "NOP",
    "New York Knicks": "NYK", "Oklahoma City Thunder": "OKC", "Orlando Magic": "ORL", "Philadelphia 76ers": "PHI",
    "Phoenix Suns": "PHX", "Portland Trail Blazers": "POR", "Sacramento Kings": "SAC", "San Antonio Spurs": "SAS",
    "Toronto Raptors": "TOR", "Utah Jazz": "UTA", "Washington Wizards": "WAS",
}
REG_END_2026 = "2026-04-12"
# exceptions created by sending a player out in a sign-and-trade (using one hard-caps the team at the
# second apron). Denver sent Peyton Watson to Cleveland in a sign-and-trade (sources/rules_2026-27.json).
SIGN_AND_TRADE = {("DEN", "Peyton Watson")}
NICK = {v.split()[-1]: a for v, a in TEAMS.items()}
NICK.update({"Sixers": "PHI", "Blazers": "POR", "Trail Blazers": "POR", "Wolves": "MIN", "Cavs": "CLE"})


def text_of(path, italics=False):
    t = open(path, encoding="utf-8", errors="ignore").read()
    if italics:
        t = re.sub(r"<(em|i)>", "{I}", t)
        t = re.sub(r"</(em|i)>", "{/I}", t)
    t = re.sub(r"<(br|/p|/li|/tr|/h\d)[^>]*>", "\n", t)
    return html.unescape(re.sub(r"<[^>]+>", "", t))


def money(s):
    return int(s.replace("$", "").replace(",", ""))


def date(s):
    m, d, y = s.split("/")
    return f"20{y}-{int(m):02d}-{int(d):02d}"


def tpe(path):
    t = text_of(path, italics=True)
    upd = re.search(r"List updated (\d+)-(\d+)-(\d+)", t)
    if not upd: sys.exit("no 'List updated' date on the page")
    start = t.find("List updated")
    end = t.find("Information from", start)
    body = t[start:end]
    out, team = [], None
    for raw in body.split("\n"):
        line = raw.strip()
        name = line.replace("{I}", "").replace("{/I}", "").strip()
        if name in TEAMS: team = TEAMS[name]; continue
        m = re.match(r"(\{I\})?Amount: (\$[\d,]+)", line)
        if m:
            if not team: sys.exit("amount before any team heading")
            out.append({"team": team, "amount": money(m.group(2)), "prior": bool(m.group(1))})
            continue
        if not out: continue
        cur = out[-1]
        if name.startswith("Obtained:"): cur["from"] = name[len("Obtained:"):].strip()
        elif name.startswith("Initial amount:"): cur["initial"] = money(name.split(":")[1].strip())
        elif name.startswith("Used:"): cur["used"] = name[len("Used:"):].strip()
        elif name.startswith("Expires"): cur["expires"] = date(re.search(r"(\d+/\d+/\d+)", name).group(1))
    for e in out:
        if "expires" not in e or "from" not in e: sys.exit(f"incomplete entry: {e}")
        # Italic on the page means "this team can't use it right now". What the CBA keys on is when it
        # was created: an exception lasts one year, so created = expires - 1 year. Created on or before
        # the last day of the 2025/26 regular season (Apr 12, 2026) = a prior-year exception.
        e["listed_ineligible"] = e.pop("prior")
        created = str(int(e["expires"][:4]) - 1) + e["expires"][4:]
        e["prior"] = created <= REG_END_2026
        if (e["team"], e["from"].split(" (")[0]) in SIGN_AND_TRADE: e["sign_and_trade"] = True
    m, d, y = upd.groups()
    return {
        "season": "2026-27",
        "as_of": f"20{y}-{int(m):02d}-{int(d):02d}",
        "source": "https://hoopsrumors.com/2012/02/outstanding-trade-exceptions.html (Hoops Rumors, Outstanding NBA Trade Exceptions)",
        "note": "Existing traded player exceptions. amount = what is left. prior = created during the 2025/26 regular season or earlier "
                "(italic on the page): a team above either apron can't use it, and using it hard-caps a team at the first apron. "
                "An exception can't be combined with another; it absorbs players whose salaries fit in it (plus $250K below the first apron).",
        "format": {"team": "team code", "amount": "dollars left", "expires": "yyyy-mm-dd (last listed day)", "from": "player (team) it came from",
                   "prior": "true if created on or before the last day of the 2025/26 regular season (expires - 1 year <= 2026-04-12)", "listed_ineligible": "italic on the page (the team cannot use it right now)", "sign_and_trade": "optional, created by a sign-and-trade (using it hard-caps the team at the second apron)", "initial": "optional, original amount", "used": "optional, what used part of it"},
        "exceptions": out,
    }


def cash(path):
    t = text_of(path)
    lim = re.search(r"For the 2026/27 NBA season, the limit is (\$[\d,]+)", t)
    if not lim: sys.exit("cash limit sentence not found")
    start = lim.end()
    end = t.find("Hoops Rumors Originals", start)
    trades, team = [], None
    for raw in t[start:end].split("\n"):
        line = raw.strip()
        if line in TEAMS: team = TEAMS[line]; continue
        m = re.match(r"Sent (\$[\d,]+) to (.+)\.$", line)
        if m:
            to = NICK.get(m.group(2).strip())
            if not to: sys.exit(f"unknown team {m.group(2)}")
            trades.append({"from": team, "to": to, "amount": money(m.group(1))})
    # every "Received" line must match a "Sent" line
    rec = sorted((who, NICK[n], money(a)) for who, a, n in _received(t[start:end]))
    sent = sorted((x["to"], x["from"], x["amount"]) for x in trades)
    if rec != sent: sys.exit(f"sent and received lines disagree: {rec} vs {sent}")
    return {
        "season": "2026-27",
        "limit": money(lim.group(1)),
        "source": "https://www.hoopsrumors.com/2026/08/cash-sent-received-in-nba-trades-for-2026-27.html (Hoops Rumors, read 2026-12-09)",
        "note": "Cash sent and received in trades this league year. The limits on sending and receiving are separate (5.15% of the cap each). "
                "A team above the second apron can't send cash.",
        "trades": trades,
    }


def _received(body):
    team = None
    for raw in body.split("\n"):
        line = raw.strip()
        if line in TEAMS: team = TEAMS[line]; continue
        m = re.match(r"Received (\$[\d,]+) from (.+)\.$", line)
        if m: yield team, m.group(1), m.group(2).strip()


if __name__ == "__main__":
    kind, path = sys.argv[1], sys.argv[2]
    print(json.dumps({"tpe": tpe, "cash": cash}[kind](path), indent=1, ensure_ascii=False))
