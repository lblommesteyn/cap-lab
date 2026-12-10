"""Build data.js from the source files in ../sources. Reproducible; prints a match report.

    python3 tools/build_data.py

Inputs (sources/):
  rosters_2026_27.json        Basketball-Reference contracts (per-player salary)
  cap_adjustments_2026_27.json official cap salary + dead money (Spotrac)
  nba_ids.json                 NBA person ids (name, team, id) for headshots
  value_*.json                 player value: in-house APM (court-live play-by-play) + Basketball-Reference BPM
  nba_stats_2025-26.csv        fallback NBA person ids for headshots
  rules_2026-27.json           hard caps + per-player trade restrictions
  picks.json                   future draft picks 2027-2033 (SalarySwish, via tools/fetch_picks.py)
"""
import csv, glob, json, os, re, unicodedata

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, "..", "sources")
OUT = os.path.join(HERE, "..", "data.js")


def norm(s):
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode()
    s = re.sub(r"[^a-z0-9 ]", " ", s.lower())
    s = re.sub(r"\b(jr|sr|ii|iii|iv|v)\b", " ", s)
    return re.sub(r"\s+", " ", s).strip()


ros = json.load(open(os.path.join(SRC, "rosters_2026_27.json")))["teams"]
adj = json.load(open(os.path.join(SRC, "cap_adjustments_2026_27.json")))["adjustments"]
rules = json.load(open(os.path.join(SRC, "rules_2026-27.json")))
dun = json.load(open(os.path.join(SRC, "nba_ids.json")))     # NBA person ids only (headshots)

# NBA id lookups: by (team, name) then name
by_team_name, by_name = {}, {}
for p in dun["players"]:
    by_team_name[(p["team"], norm(p["name"]))] = p
    by_name.setdefault(norm(p["name"]), []).append(p)

# player value: Cap Lab APM (ridge, from play-by-play) averaged with BPM, turned into
# rest-of-season wins with Basketball-Reference's VORP conversion:
#   rating = (BPM shrunk by minutes + APM) / 2
#   wins = (rating + 2) * (minutes per game / 48) * (games left / 82) * 2.7
val_file = sorted(glob.glob(os.path.join(SRC, "value_*.json")))[-1]
val = json.load(open(val_file))
apm_by_id = val["apm"]
bpm_tn, bpm_n, team_gp = {}, {}, {}
for r in val["bpm"]:
    n = norm(r["name"])
    if r["team"] in ("2TM", "3TM", "4TM"):
        bpm_n[n] = r                                   # combined row wins for traded players
    else:
        bpm_tn[(r["team"], n)] = r
        bpm_n.setdefault(n, r)
        team_gp[r["team"]] = max(team_gp.get(r["team"], 0), r["g"])

# fallback ids from the 2025-26 stats table
ids = {}
rows = list(csv.reader(open(os.path.join(SRC, "nba_stats_2025-26.csv"), encoding="utf-8-sig"), delimiter=";"))
pi, ni = rows[0].index("PLAYER_ID"), rows[0].index("PLAYER_NAME")
for r in rows[1:]:
    if len(r) > max(pi, ni):
        ids[norm(r[ni])] = int(r[pi])

# full contracts (age, future years, options, draft slot) from Basketball-Reference
import glob as _g
_cf = sorted(_g.glob(os.path.join(SRC, "contracts_full_*.json")))
contracts = json.load(open(_cf[-1], encoding="utf-8"))["teams"] if _cf else {}
con_by = {(t, norm(c["player"])): c for t, cs in contracts.items() for c in cs}
OPTC = {"player": "P", "team": "T", "eto": "E"}
MIN_SCALE = list(rules["minimum_scale"]["by_years_of_service"].values())
# standard contracts signed after opening night (Basketball-Reference transactions): prorated minimums
_sg = json.load(open(os.path.join(SRC, "signings_2026_27.json")))
MIDSEASON = {i for o in _sg if o["date"] >= "2026-10-20" and "extension" not in o["text"] and "two-way" not in o["text"] for i in o["bbref"][:1]}
midseason_min = []
no_contract = []

# waived contracts: a player listed on two teams is tradable only by the team he plays for
waived_cfg = json.load(open(os.path.join(SRC, "waived_2026-27.json")))
listed = {}
for t, ps in ros.items():
    for p in ps: listed.setdefault(norm(p["player"]), []).append(t)
played = {}
for r in val["bpm"]:
    if not r["team"].endswith("TM"): played.setdefault(norm(r["name"]), set()).add(r["team"])
dead = {}                                      # (team, norm name) -> reason
for n, ts in listed.items():
    if len(ts) < 2: continue
    cur = [t for t in ts if t in played.get(n, set())]
    if len(cur) == 1:
        for t in ts:
            if t != cur[0]: dead[(t, n)] = f"waived; now plays for {cur[0]}"
for o in waived_cfg["overrides"]:
    dead[(o["dead_team"], norm(o["player"]))] = o["why"]
# Basketball-Reference marks waived and stretched contracts (italic rows): dead money, not players
for t, cs in contracts.items():
    for c in cs:
        if c.get("waived"): dead.setdefault((t, norm(c["player"])), "waived or stretched (Basketball-Reference)")
unresolved = [n for n, ts in listed.items() if len(ts) > 1 and not any((t, n) in dead for t in ts)]

teams, no_value = {}, []
for t, ps in ros.items():
    out = []
    for p in ps:
        n = norm(p["player"])
        if (t, n) in dead: continue          # dead money, not a tradable player
        d = by_team_name.get((t, n)) or (by_name.get(n, [None])[0] if len(by_name.get(n, [])) == 1 else None)
        rec = {"player": p["player"], "salary": p["salary"]}
        pid = (d and d.get("pid")) or ids.get(n)
        if pid: rec["id"] = int(pid)
        b = bpm_n.get(n) if n in bpm_n and bpm_n[n]["team"].endswith("TM") else (bpm_tn.get((t, n)) or bpm_n.get(n))
        a = apm_by_id.get(str(pid)) if pid else None
        if b and b["g"] > 0:
            apm = a["apm"] if a else 0.0
            bpm_s = b["bpm"] * b["mp"] / (b["mp"] + 300)        # small samples pulled toward average (300-minute prior)
            rating = (bpm_s + apm) / 2
            left = max(0, 82 - team_gp.get(t, max(team_gp.values())))
            mpg = b["mp"] / b["g"]
            rec["v"] = round((rating + 2) * (mpg / 48) * (left / 82) * 2.7, 2)   # wins above replacement, rest of season
            rec["r"] = round(rating, 2)
            rec["bpm"] = b["bpm"]
            if a: rec["apm"] = a["apm"]
        else:
            no_value.append(f"{t} {p['player']}")
        c = con_by.get((t, n))
        if c:
            yrs = list(c["years"])
            while yrs and not yrs[-1]: yrs.pop()
            if c.get("age") is not None: rec["age"] = c["age"]
            rec["yrs"] = [round(y) for y in yrs]                  # salary per season from 2026-27
            opt = "".join(OPTC.get(o, "-") if o else "-" for o in c["options"][:len(yrs)])
            if opt.strip("-"): rec["opt"] = opt                  # e.g. "-P" = player option in year 2
            if c.get("draft"): rec["dr"] = [c["draft"]["year"], c["draft"]["pick"]]
            # minimum-salary contract for this season, any length (a "Minimum Traded Player", 6(j)(4)(ii))
            if any(abs(rec["salary"] - v) <= 1 for v in MIN_SCALE) or (c.get("bbref") in MIDSEASON and rec["salary"] <= max(MIN_SCALE)): rec["ms"] = True
            # minimum contract: salary exactly on the 2026-27 minimum scale, two years or fewer
            if len(yrs) <= 2 and any(abs(rec["salary"] - v) <= 1 for v in MIN_SCALE): rec["min"] = True
            # or signed mid-season (a prorated minimum) for two years or fewer, at or below the top minimum
            elif len(yrs) <= 2 and c.get("bbref") in MIDSEASON and rec["salary"] <= max(MIN_SCALE): rec["min"] = True; midseason_min.append(f"{t} {p['player']} ${rec['salary']:,.0f}")
        else:
            no_contract.append(f"{t} {p['player']}")
        out.append(rec)
    teams[t] = out

# restrictions: match to roster names (team-scoped)
restrict, unmatched = {}, []
for r in rules["restrictions"]:
    roster = teams.get(r["team"], [])
    hit = next((p for p in roster if norm(p["player"]) == norm(r["player"])), None)
    if not hit:  # last-name fallback within the team (e.g. "Bones" Hyland)
        last = norm(r["player"]).split()[-1]
        cands = [p for p in roster if norm(p["player"]).split()[-1] == last]
        hit = cands[0] if len(cands) == 1 else None
    if hit:
        restrict[r["team"] + "|" + hit["player"]] = {"until": r["until"], "kind": r["kind"], "why": r["why"]}
    else:
        unmatched.append(f"{r['team']} {r['player']}")

js = "// Auto-generated by tools/build_data.py. Do not edit by hand.\n"
js += "window.ROSTERS=%s;\n" % json.dumps(teams, separators=(",", ":"))
js += "window.ADJ=%s;\n" % json.dumps(adj, separators=(",", ":"))
js += "window.RULES=%s;\n" % json.dumps({"hardCaps": rules["hard_caps"], "taxpayerMLE": rules.get("taxpayer_mle", []), "restrict": restrict,
                                          "sources": rules["sources"], "asOf": rules["as_of"],
                                          "repeaters": rules["repeaters"], "tax": rules["tax"]}, separators=(",", ":"))
js += "window.DATA_META=%s;\n" % json.dumps({
    "season": "2026-27",
    "value": {"model": "Cap Lab APM + BPM", "through": val["built"], "file": os.path.basename(val_file),
              "apm": val["apm_meta"]}})
# ---- future draft picks (sources/picks.json, from tools/fetch_picks.py) -----------------------
# One record per pick slot. Per-team coverage counts the slots we model as a structure (own, owned,
# protected) and the ones left as published text (swaps, "more/less favorable of" conditions).
_pk_path = os.path.join(SRC, "picks.json")
if os.path.exists(_pk_path):
    _pk = json.load(open(_pk_path))
    _cov = {t: {"modelled": 0, "text": 0} for t in teams}
    for s in _pk["picks"]:
        for t in {s["orig"], s["holder"], *s.get("cands", [])}:
            if t in _cov: _cov[t]["text" if s["kind"] in ("swap", "cond") else "modelled"] += 1
    import importlib.util as _ilu           # fetch_picks.unclear: notes that never name the slot's own team
    _spec = _ilu.spec_from_file_location("fetch_picks", os.path.join(os.path.dirname(os.path.abspath(__file__)), "fetch_picks.py"))
    _fp = _ilu.module_from_spec(_spec); _spec.loader.exec_module(_fp)
    for s in _pk["picks"]:
        if _fp.unclear(s): s["unclear"] = True
    js += "window.PICKS=%s;\n" % json.dumps({"source": _pk["source"], "fetched": _pk["fetched"], "years": [2027, 2033],
                                             "picks": _pk["picks"], "coverage": _cov}, separators=(",", ":"))
    print(f"picks {len(_pk['picks'])} slots ({_pk['fetched']}) | conditional, kept as text: {sum(1 for s in _pk['picks'] if s['kind'] in ('swap', 'cond'))} | notes may be misread: {sum(1 for s in _pk['picks'] if s.get('unclear'))}")
else:
    print("picks: sources/picks.json missing (run tools/fetch_picks.py); window.PICKS not written")

open(OUT, "w").write(js)

nplayers = sum(len(v) for v in teams.values())
print(f"players {nplayers} | with value {nplayers - len(no_value)} | with headshot id "
      f"{sum(1 for v in teams.values() for p in v if 'id' in p)}")
print(f"waived contracts removed from rosters ({len(dead)}): " + "; ".join(f"{t} {n}" for (t, n) in dead) + (f" | UNRESOLVED duplicates: {unresolved}" if unresolved else ""))
print(f"mid-season signings counted as minimum contracts ({len(midseason_min)}): {'; '.join(midseason_min)}")
print(f"contracts matched {sum(1 for v in teams.values() for p in v if 'yrs' in p)} | no contract row ({len(no_contract)}): {'; '.join(no_contract[:12])}")
print(f"restrictions matched {len(restrict)}/{len(rules['restrictions'])} | hard caps {len(rules['hard_caps'])}")
if unmatched: print("UNMATCHED restrictions (not on a roster here):", "; ".join(unmatched))
if no_value: print(f"no value, no 2026-27 minutes ({len(no_value)}):", "; ".join(no_value[:25]), "..." if len(no_value) > 25 else "")
print(f"wrote {OUT} ({os.path.getsize(OUT)} bytes)")
