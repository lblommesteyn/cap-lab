"""Rebuild the injuries list in sources/injuries_2026-27.json from CBS Sports' injury page.

    python3 tools/fetch_injuries.py [saved page.html]

Keeps the file's settings (season_end, min_days, note). Only entries with a return date or
"Out for the season" are kept; "game time decision" and similar are short and already in the
games-played rate. Team codes come from the page's team links; names use our roster's spelling.
"""
import datetime, html, json, os, re, sys, unicodedata, urllib.request

REPO = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
OUT = os.path.join(REPO, "sources", "injuries_2026-27.json")
URL = "https://www.cbssports.com/nba/injuries/"
FIX = {"GS": "GSW", "NO": "NOP", "NY": "NYK", "SA": "SAS", "PHO": "PHX", "UTH": "UTA", "BRK": "BKN", "CHO": "CHA", "WSH": "WAS"}
ALIAS = {"moe wagner": "moritz wagner", "gregory jackson": "gg jackson"}     # CBS name -> Basketball-Reference name
SEASON = 2026


def norm(s):
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()
    s = re.sub(r"\b(jr|sr|ii|iii|iv)\b", "", re.sub(r"[^a-z ]", "", s))
    return re.sub(r"\s+", " ", s).strip()


def text(x):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", x))).strip()


def iso(md):
    d = datetime.datetime.strptime(md + " 2028", "%b %d %Y")          # a leap year, so Feb 29 parses
    return f"{SEASON if d.month >= 8 else SEASON + 1}-{d.month:02d}-{d.day:02d}"


def main():
    if len(sys.argv) > 1:
        page = open(sys.argv[1], encoding="utf-8").read()
    else:
        page = urllib.request.urlopen(urllib.request.Request(URL, headers={"User-Agent": "Mozilla/5.0"}), timeout=60).read().decode("utf-8")
    data = json.load(open(os.path.join(REPO, "sources", "contracts_full_2026_27.json"), encoding="utf-8"))["teams"]
    spell = {norm(c["player"]): c["player"] for cs in data.values() for c in cs}
    rows, skipped, teams = [], [], 0
    for blk in page.split('class="TeamName"')[1:]:
        m = re.search(r'href="/nba/teams/([A-Z]+)/', blk)
        if not m:
            continue
        teams += 1
        team = FIX.get(m.group(1), m.group(1))
        for tr in re.findall(r'<tr class="TableBase-bodyTr".*?</tr>', blk, re.S):
            td = [text(x) for x in re.findall(r"<td.*?</td>", tr, re.S)]
            name = text(re.search(r'CellPlayerName--long">(.*?)</a>', tr, re.S).group(1))
            status = td[4]
            until = "season" if re.search(r"out for the season", status, re.I) else None
            d = re.search(r"until at least ([A-Z][a-z]{2}) (\d{1,2})", status)
            if d:
                until = iso(f"{d.group(1)} {d.group(2)}")
            if not until:
                skipped.append(f"{team} {name}: {status}")
                continue
            rows.append({"team": team, "player": spell.get(ALIAS.get(norm(name), norm(name)), name), "out_until": until, "injury": td[3],
                         "updated": iso(re.search(r"([A-Z][a-z]{2}) (\d{1,2})$", td[2]).group(0))})
    if teams < 15 or len(rows) < 30:
        sys.exit(f"page looks wrong: {teams} teams, {len(rows)} dated injuries (nothing written)")
    cfg = json.load(open(OUT, encoding="utf-8"))
    today = datetime.date.today().isoformat()
    cfg["as_of"] = today
    cfg["source"] = f'{URL} (read {today}; "Expected to be out until at least" dates and "Out for the season" as written there)'
    cfg["injuries"] = rows
    open(OUT, "w", encoding="utf-8").write(json.dumps(cfg, indent=1, ensure_ascii=False) + "\n")
    print(f"{teams} teams, {len(rows)} dated injuries; skipped {len(skipped)}: " + "; ".join(skipped))


if __name__ == "__main__":
    main()
