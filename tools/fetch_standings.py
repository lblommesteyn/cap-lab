"""Current NBA standings (wins, losses, conference) from Basketball-Reference, for the team-value
model (teamvalue.js). Writes sources/standings_2026-27.json. Run: python3 tools/fetch_standings.py"""
import datetime, json, os, re, sys, urllib.request

URL = "https://www.basketball-reference.com/leagues/NBA_2027_standings.html"
OUT = os.path.join(os.path.dirname(__file__), "..", "sources", "standings_2026-27.json")
FIX = {"BRK": "BKN", "CHO": "CHA", "PHO": "PHX"}       # Basketball-Reference abbreviations to Cap Lab's


def parse(html):
    teams = {}
    for conf, tag in (("E", "confs_standings_E"), ("W", "confs_standings_W")):
        i = html.find('id="%s"' % tag)
        if i < 0:
            raise SystemExit("standings table %s not found" % tag)
        part = html[i:html.find("</table>", i)]
        for a, w, l in re.findall(r'<a href="/teams/([A-Z]{3})/2027.html">[^<]+</a>.*?data-stat="wins"\s*>(\d+)<.*?data-stat="losses"\s*>(\d+)<', part):
            teams[FIX.get(a, a)] = {"w": int(w), "l": int(l), "conf": conf}
    if len(teams) != 30:
        raise SystemExit("expected 30 teams, got %d" % len(teams))
    return teams


if __name__ == "__main__":
    src = sys.argv[1] if len(sys.argv) > 1 else None
    if src:
        html = open(src, encoding="utf-8").read()
    else:
        req = urllib.request.Request(URL, headers={"User-Agent": "Mozilla/5.0 (cap-lab standings)"})
        html = urllib.request.urlopen(req, timeout=30).read().decode("utf-8")
    out = {"source": "Basketball-Reference conference standings", "url": URL,
           "fetched": datetime.date.today().isoformat(), "teams": parse(html)}
    json.dump(out, open(OUT, "w", encoding="utf-8"), indent=1)
    print("standings: %d teams -> %s" % (len(out["teams"]), os.path.normpath(OUT)))
