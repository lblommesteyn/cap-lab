"""Build data.js from the source files in ../sources. Reproducible; prints a match report.

    python3 tools/build_data.py

Inputs (sources/):
  rosters_2026_27.json        Basketball-Reference contracts (per-player salary)
  contracts_full_2026_27.json  Basketball-Reference contracts: Team Salary is rebuilt from these + dead money
  waived_2026-27.json          waived-player overrides + dead money that is on no contract page
  cap_adjustments_2026_27.json Spotrac cap-total snapshot (fallback + comparison only)
  signings_2026_27.json        this season's signings (mid-season minimums, hard-cap check)
  nba_ids.json                 NBA person ids (name, team, id) for headshots
  value_*.json                 player value: in-house APM (court-live play-by-play) + Basketball-Reference BPM
  nba_stats_2025-26.csv        fallback NBA person ids for headshots
  rules_2026-27.json           hard caps (with sources) + per-player trade restrictions + season-end dates
  injuries_2026-27.json        known long absences (override availability); may be empty
  picks.json                   future draft picks 2027-2033 (SalarySwish, via tools/fetch_picks.py)
  frozen_picks_2026-27.json    frozen firsts (finished above the second apron), Hoops Rumors tracker
"""
import csv, glob, json, os, re, unicodedata
from datetime import date

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, "..", "sources")
OUT = os.path.join(HERE, "..", "data.js")


def norm(s):
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode()
    s = re.sub(r"[^a-z0-9 ]", " ", s.lower())
    s = re.sub(r"\b([a-z]) (?=[a-z]\b)", r"\1", s)        # initials: "A.J. Green" and "AJ Green" are one name
    s = re.sub(r"\b(jr|sr|ii|iii|iv|v)\b", " ", s)
    return re.sub(r"\s+", " ", s).strip()


ros = json.load(open(os.path.join(SRC, "rosters_2026_27.json")))["teams"]
adj_src = json.load(open(os.path.join(SRC, "cap_adjustments_2026_27.json")))
adj = adj_src["adjustments"]           # Spotrac snapshot: fallback + comparison only
rules = json.load(open(os.path.join(SRC, "rules_2026-27.json")))
dun = json.load(open(os.path.join(SRC, "nba_ids.json")))     # NBA person ids only (headshots)

# NBA id lookups: by (team, name) then name
by_team_name, by_name = {}, {}
for p in dun["players"]:
    by_team_name[(p["team"], norm(p["name"]))] = p
    by_name.setdefault(norm(p["name"]), []).append(p)


def id_by_short_name(t, n):
    """NBA id entry on team t with the same surname whose first name is a short form of the other's
    ("Ron Holland" / "Ronald Holland II"); only when exactly one fits."""
    f, l = n.split()[0], n.split()[-1]
    c = [p for p in dun["players"] if p["team"] == t and norm(p["name"]).split()[-1] == l
         and (norm(p["name"]).split()[0].startswith(f) or f.startswith(norm(p["name"]).split()[0]))]
    return c[0] if len(c) == 1 else None

# player value: Cap Lab APM (ridge, from play-by-play) averaged with BPM, turned into
# rest-of-season wins with Basketball-Reference's VORP conversion:
#   rating = (BPM shrunk toward replacement by minutes + APM) / 2
#   wins per game played = (rating + 2) * (minutes per game / 48) * 2.7 / 82
#   wins = wins per game played * availability * games he can play (gl)
# The expected value stays linear in the players, so the z3 encoding is unchanged; the site
# simulates games played (binomial, gl games at rate a) for a range. Priors: tools/tune_value.py.
import sys; sys.path.insert(0, HERE)
from value_model import REPL, IMPACT_K, AVAIL_P, AVAIL_K, AVAIL_LO, AVAIL_HI, SEASON_START, availability, shrink_bpm, injury_games, availability_after_return, team_games_since

_inj_path = os.path.join(SRC, "injuries_2026-27.json")
inj_cfg = json.load(open(_inj_path, encoding="utf-8")) if os.path.exists(_inj_path) else {"injuries": []}
inj_by = {(e["team"], norm(e["player"])): e for e in inj_cfg["injuries"]}
inj_used, inj_short = [], 0
val_file = sorted(glob.glob(os.path.join(SRC, "value_*.json")))[-1]
val = json.load(open(val_file))
VAL_NOW = val["built"]                          # games so far, and games left, are as of this date
INJ_STALE_DAYS = 7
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
_cf_doc = json.load(open(_cf[-1], encoding="utf-8")) if _cf else {}
contracts = _cf_doc.get("teams", {})
con_by = {(t, norm(c["player"])): c for t, cs in contracts.items() for c in cs}

# ---- hand corrections, each with a source (sources/salary_corrections_2026-27.json) -------------
# Basketball-Reference lags or rounds some figures: placeholder max extensions, missing signings,
# waivers before a guarantee date, trade bonuses, likely incentives. Ops:
#   set    : this season's cap hit (and optionally every year) for a player on the roster
#   add    : a player Basketball-Reference doesn't list (skipped, with a note, once it does)
#   remove : a player no longer under contract (retired, option declined)
#   dead   : a waived player's dead money this season (replaces his row; he leaves the roster)
#   decline: a later team option was turned down: the contract ends after this season
#   trade  : move a player, contract and all, from team to "to" (moot once Basketball-Reference has him there)
_corr_path = os.path.join(SRC, "salary_corrections_2026-27.json")
corrections_applied, corrections_moot = [], []
if os.path.exists(_corr_path):
    for e in json.load(open(_corr_path))["corrections"]:
        t, n, op = e["team"], norm(e["player"]), e["op"]
        assert e.get("why") and e.get("url"), f"correction without a source: {e}"
        rp = [p for p in ros.get(t, []) if norm(p["player"]) == n]
        cr = [c for c in contracts.get(t, []) if norm(c["player"]) == n]
        if op == "set":
            if not (rp or cr): corrections_moot.append(f"{t} {e['player']}: not on the roster any more"); continue
            if cr and abs(cr[0]["years"][0] - e["salary"]) <= 1: corrections_moot.append(f"{t} {e['player']}: Basketball-Reference now agrees"); continue
            for p in rp: p["salary"] = e["salary"]
            for c in cr:
                if e.get("years"): c["years"] = (list(e["years"]) + [0.0] * 6)[:6]
                else: c["years"][0] = e["salary"]
        elif op == "add":
            if rp or cr: corrections_moot.append(f"{t} {e['player']}: Basketball-Reference lists him now"); continue
            yrs = (list(e.get("years") or [e["salary"]]) + [0.0] * 6)[:6]
            ros.setdefault(t, []).append({"player": e["player"], "salary": e["salary"]})
            contracts.setdefault(t, []).append({"player": e["player"], "bbref": e.get("bbref"), "age": e.get("age"), "years": yrs, "options": [None] * 6, "waived": False})
        elif op == "remove":
            if not (rp or cr): corrections_moot.append(f"{t} {e['player']}: already gone"); continue
            ros[t] = [p for p in ros.get(t, []) if norm(p["player"]) != n]
            contracts[t] = [c for c in contracts.get(t, []) if norm(c["player"]) != n]
        elif op == "dead":
            ros[t] = [p for p in ros.get(t, []) if norm(p["player"]) != n]
            if cr:
                for c in cr:   # this season's amount; later stretched years stay unless given
                    c["waived"] = True
                    if e.get("years"): c["years"] = (list(e["years"]) + [0.0] * 6)[:6]
                    else: c["years"][0] = e["amount"]
            else:
                contracts.setdefault(t, []).append({"player": e["player"], "years": (list(e.get("years") or [e["amount"]]) + [0.0] * 6)[:6], "options": [None] * 6, "waived": True})
        elif op == "decline":
            if not cr: corrections_moot.append(f"{t} {e['player']}: not on the roster any more"); continue
            if not any(cr[0]["years"][1:]): corrections_moot.append(f"{t} {e['player']}: Basketball-Reference has the option declined now"); continue
            for c in cr:
                c["years"] = [c["years"][0]] + [0.0] * (len(c["years"]) - 1)
                c["options"] = [c["options"][0]] + [None] * (len(c["options"]) - 1)
        elif op == "trade":
            to = e["to"]
            if not (rp or cr):
                if any(norm(p["player"]) == n for p in ros.get(to, [])): corrections_moot.append(f"{t}->{to} {e['player']}: Basketball-Reference has the trade now"); continue
                raise ValueError(f"trade correction: {e['player']} is on neither {t} nor {to}")
            ros[t] = [p for p in ros.get(t, []) if norm(p["player"]) != n]
            contracts[t] = [c for c in contracts.get(t, []) if norm(c["player"]) != n]
            ros.setdefault(to, []).extend(rp)
            contracts.setdefault(to, []).extend(cr)
        else: raise ValueError(f"unknown correction op {op}")
        corrections_applied.append(f"{t} {op} {e['player']}")
    con_by = {(t, norm(c["player"])): c for t, cs in contracts.items() for c in cs}
OPTC = {"player": "P", "team": "T", "eto": "E"}
MIN_SCALE = list(rules["minimum_scale"]["by_years_of_service"].values())
# standard contracts signed after opening night (Basketball-Reference transactions): prorated minimums
_sg = json.load(open(os.path.join(SRC, "signings_2026_27.json")))
MIDSEASON = {i for o in _sg if o["date"] >= "2026-10-20" and "extension" not in o["text"] and "two-way" not in o["text"] for i in o["bbref"][:1]}
midseason_min = []
# signing date after opening night, by bbref id and by name: games before it are not missed games
SIGNED = {}
for o in _sg:
    if o["date"] < SEASON_START or "extension" in o["text"]: continue
    m = re.search(r" signed (.+?)(?: to a .*)?\.?$", o["text"].rstrip("."))
    for k in o["bbref"][:1] + ([norm(m.group(1))] if m else []):
        if o["date"] > SIGNED.get(k, ""): SIGNED[k] = o["date"]
avail_signed = []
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
# waived and re-signed by the same team: one Basketball-Reference row holds both amounts; the dead part comes off his salary
split_amt = {(e["team"], norm(e["player"])): e["dead"] for e in waived_cfg.get("split", [])}
for (t, n), d in split_amt.items():   # stop if Basketball-Reference has already split or moved the row
    c = con_by.get((t, n))
    assert c and c["years"] and c["years"][0] - d >= MIN_SCALE[0], \
        f"split entry {t} {n}: contract row {c and c['years'][:1]} cannot hold ${d:,.0f} dead; update waived_2026-27.json split"
# one-year veteran minimum (CBA minimum-salary rules; Hoops Rumors minimum-salary explainer): a player with 3+ years of service on a one-year minimum
# contract counts at the 2-year minimum; the league pays him the rest. Basketball-Reference shows
# his full salary. One-year row at a 3+ year scale value, signed in the off-season (not multi-year).
_offseason = {i for o in _sg if "2026-06-30" <= o["date"] < "2026-10-20" and not re.search(r"multi-year|two-way|10-day|extension", o["text"]) for i in o["bbref"][:1]}
vet_min = {(t, norm(c["player"])): MIN_SCALE[2] for t, cs in contracts.items() for c in cs
           if not c.get("waived") and c["years"] and not any(c["years"][1:]) and c.get("bbref") in _offseason
           and c.get("bbref") not in MIDSEASON and any(abs(c["years"][0] - v) <= 1 for v in MIN_SCALE[3:])}
unresolved = [n for n, ts in listed.items() if len(ts) > 1 and not any((t, n) in dead for t in ts)]

teams, no_value = {}, []
for t, ps in ros.items():
    out = []
    for p in ps:
        n = norm(p["player"])
        if (t, n) in dead: continue          # dead money, not a tradable player
        d = by_team_name.get((t, n)) or (by_name.get(n, [None])[0] if len(by_name.get(n, [])) == 1 else None) or id_by_short_name(t, n)
        rec = {"player": p["player"], "salary": vet_min.get((t, n), p["salary"] - split_amt.get((t, n), 0))}
        pid = (d and d.get("pid")) or ids.get(n)
        if pid: rec["id"] = int(pid)
        b = bpm_n.get(n) if n in bpm_n and bpm_n[n]["team"].endswith("TM") else (bpm_tn.get((t, n)) or bpm_n.get(n))
        a = apm_by_id.get(str(pid)) if pid else None
        if b and b["g"] > 0:
            apm = a["apm"] if a else 0.0                         # ridge APM: its own prior (toward average)
            rating = (shrink_bpm(b["bpm"], b["mp"]) + apm) / 2
            left = max(0, 82 - team_gp.get(t, max(team_gp.values())))
            mpg = b["mp"] / b["g"]                               # minutes on his current team's role; no fit model
            # games his team(s) played so far; a combined (2TM) row counts the full season
            tg = team_gp.get(b["team"], max(team_gp.values()))
            # signed after opening night to this team: only team games since signing count
            c0 = con_by.get((t, n)) or {}
            sd = SIGNED.get(c0.get("bbref")) or SIGNED.get(n)
            if sd and b["team"] == t:
                tg2 = max(b["g"], team_games_since(tg, sd, VAL_NOW))
                if tg2 < tg: avail_signed.append(f"{t} {p['player']} {b['g']}/{tg2} (not {tg})"); tg = tg2
            avail = availability(b["g"], tg)
            gl = left
            e = inj_by.get((t, n))
            if e:
                g2 = injury_games(e, left, inj_cfg, VAL_NOW)
                if g2 is None: inj_short += 1
                else:
                    gl = g2
                    # his games-played rate already counts this absence; gl removes it, so not twice
                    avail = availability_after_return(b["g"], tg)
                    rec["inj"] = "out for the season" if e["out_until"] == "season" else "out until " + e["out_until"]
                    inj_used.append(f"{t} {p['player']} ({gl}/{left})")
            per_game = (rating + 2) * (mpg / 48) * 2.7 / 82
            rec["v"] = round(per_game * avail * gl, 2)          # wins above replacement, rest of season (expected)
            rec["a"] = round(avail, 2)                           # chance he plays any one remaining game
            rec["gl"] = gl                                       # remaining games he can play
            rec["r"] = round(rating, 2)
            rec["bpm"] = b["bpm"]
            if a: rec["apm"] = a["apm"]
        else:
            no_value.append(f"{t} {p['player']}")
        c = con_by.get((t, n))
        if c:
            yrs = list(c["years"])
            if yrs: yrs[0] = vet_min.get((t, n), yrs[0] - split_amt.get((t, n), 0))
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

# positions (G, F, C, G-F, F-C...) from the 2025-26 NBA stats table, by NBA id, else by unique name.
# Players with no 2025-26 row get no position: rookies, and veterans who missed the season (e.g. Kyrie
# Irving, Tyrese Haliburton, Fred VanVleet, Damian Lillard). The return filter treats them as unknown and
# the page says how many a position filter leaves out.
def add_positions(teams):
    pos_id, pos_n = {}, {}
    hdr = rows[0]
    if "POSITION" not in hdr: return 0
    qi = hdr.index("POSITION")
    for r in rows[1:]:
        if len(r) <= max(pi, ni, qi) or not r[qi].strip(): continue
        pos_id[int(r[pi])] = r[qi].strip()
        pos_n.setdefault(norm(r[ni]), set()).add(r[qi].strip())
    hit = 0
    for ps in teams.values():
        for rec in ps:
            q = pos_id.get(rec.get("id")) or (next(iter(pos_n[norm(rec["player"])])) if len(pos_n.get(norm(rec["player"]), ())) == 1 else None)
            if q: rec["pos"] = q; hit += 1
    return hit
pos_hits = add_positions(teams)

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

# ---- Team Salary, rebuilt from our own contract rows ---------------------------------------
# Team Salary (CBA Art. VII 1(a), 2(a)) in season = this season's Salary of every player under
# contract (two-way contracts don't count, 2(a)(1), and Basketball-Reference leaves them out)
# + amounts still owed to waived players, including stretched ones (2(a)(4), 7(k)): the italic
# Basketball-Reference rows, players listed on two teams that we put on the waiving team (see
# `dead` above), the few charges that are on no contract page (waived_2026-27.json dead_money,
# each with a source), and the dead part of a waived-then-re-signed player's row (split). A one-year
# veteran minimum counts at the 2-year minimum (vet_min above). Not included: cap holds (none matter in season for an over-cap team),
# incomplete-roster charges, set-off when a waived player signs elsewhere (7(e); his old team's
# charge falls by half the excess over the minimum), and incentive adjustments. The Spotrac
# snapshot (cap_adjustments_2026_27.json) is a fallback for a team with no contract rows.
extra_dead = waived_cfg.get("dead_money", [])
for e in extra_dead:
    assert (e["team"], norm(e["player"])) not in con_by, f"dead_money entry double counts a contract row: {e}"


def rebuild_payroll():
    out, rows = {}, []
    for t in sorted(set(ros) | set(adj)):
        cs = contracts.get(t) or []
        snap = adj.get(t, {})
        if not cs:                                 # no contract rows (a broken fetch): Spotrac snapshot, flagged in the UI
            out[t] = {"official_salary": snap.get("official_salary", 0), "dead_money": snap.get("dead_money", 0), "src": "snapshot"}
            rows.append((t, None, None, snap.get("official_salary")))
            continue
        dead_amt = sum(vet_min.get((t, norm(c["player"])), c["years"][0]) for c in cs if (t, norm(c["player"])) in dead)
        dead_amt += sum(e["amount"] for e in extra_dead if e["team"] == t) + sum(v for (st, _), v in split_amt.items() if st == t)
        total = sum(vet_min.get((t, norm(c["player"])), c["years"][0]) for c in cs) + sum(e["amount"] for e in extra_dead if e["team"] == t)
        rec = {"official_salary": round(total), "dead_money": round(dead_amt), "src": "contracts"}
        if snap.get("official_salary"): rec["snap"] = round(snap["official_salary"])
        out[t] = rec
        rows.append((t, total, dead_amt, snap.get("official_salary")))
    return out, rows


adj_built, payroll_rows = rebuild_payroll()

# ---- uncertainty: a range for every team's Team Salary and Apron Team Salary --------------------
# Team Salary: our rebuild and every recent published total (reference_totals) bound it, so the
# range is as wide as the sources disagree. Apron Team Salary adds unlikely incentives
# (sources/incentives_2026-27.json, a range per player); the point estimate uses the midpoint.
# Teams with no researched incentives get apron = Team Salary and a flag saying so.
_inc_src = json.load(open(os.path.join(SRC, "incentives_2026-27.json"))) if os.path.exists(os.path.join(SRC, "incentives_2026-27.json")) else {"entries": []}
_refs_by = {}
_explained = json.load(open(_corr_path)).get("gaps_explained", {}) if os.path.exists(_corr_path) else {}
for r in adj_src.get("reference_totals", []):
    if r["team"] not in _explained: _refs_by.setdefault(r["team"], []).append(r["total"])   # a gap traced to a stale published total doesn't widen the range
_roster_names = {t: {norm(p["player"]) for p in ros.get(t, [])} for t in ros}
for t, rec in adj_built.items():
    pts = [rec["official_salary"]] + [x for x in _refs_by.get(t, []) if x]
    rec["band"] = [round(min(pts)), round(max(pts))]
    inc = [e for e in _inc_src["entries"] if e["team"] == t]
    for e in inc: assert norm(e["player"]) in _roster_names.get(t, set()), f"incentive for a player not on {t}: {e['player']}"
    if inc:
        lo, hi = sum(e["lo"] for e in inc), sum(e["hi"] for e in inc)
        rec["apron_salary"] = round(rec["official_salary"] + (lo + hi) / 2)
        rec["apron_band"] = [rec["band"][0] + lo, rec["band"][1] + hi]
        rec["incentives"] = [{"player": e["player"], "lo": e["lo"], "hi": e["hi"]} for e in inc]
        # each player carries his own: traded, his unlikely incentives leave the team's apron salary with him
        for e in inc:
            hit = [p for p in teams.get(t, []) if norm(p["player"]) == norm(e["player"])]
            assert hit, f"incentive for a player not in {t}'s tradable roster: {e['player']}"
            for p in hit: p["ui"] = round((e["lo"] + e["hi"]) / 2)
    else:
        rec["apron_band"] = list(rec["band"])
        if t not in (_inc_src.get("checked_none") or {}).get("teams", []): rec["inc_unknown"] = 1

# ---- hard caps: is anyone missing from the manual list? --------------------------------------
# The list in rules_2026-27.json comes from the Hoops Rumors tracker. Our signings data doesn't
# say which exception was used, so this only flags likely triggers to check by hand (not an error):
# a new player (other 2025-26 team) signed in the off-season at exactly the bi-annual amount, or
# above the taxpayer MLE and up to the non-taxpayer MLE, by a team that is over the cap without him
# (so not cap room). Sign-and-trades, expanded TPEs and aggregation can't be seen in signings.
BAE, MLE_TAX, MLE_NON, CAP = 5477000, 6064000, 15044000, 164961000
TEAM_NAMES = {"Atlanta Hawks": "ATL", "Boston Celtics": "BOS", "Brooklyn Nets": "BKN", "Charlotte Hornets": "CHA",
    "Chicago Bulls": "CHI", "Cleveland Cavaliers": "CLE", "Dallas Mavericks": "DAL", "Denver Nuggets": "DEN",
    "Detroit Pistons": "DET", "Golden State Warriors": "GSW", "Houston Rockets": "HOU", "Indiana Pacers": "IND",
    "Los Angeles Clippers": "LAC", "Los Angeles Lakers": "LAL", "Memphis Grizzlies": "MEM", "Miami Heat": "MIA",
    "Milwaukee Bucks": "MIL", "Minnesota Timberwolves": "MIN", "New Orleans Pelicans": "NOP", "New York Knicks": "NYK",
    "Oklahoma City Thunder": "OKC", "Orlando Magic": "ORL", "Philadelphia 76ers": "PHI", "Phoenix Suns": "PHX",
    "Portland Trail Blazers": "POR", "Sacramento Kings": "SAC", "San Antonio Spurs": "SAS", "Toronto Raptors": "TOR",
    "Utah Jazz": "UTA", "Washington Wizards": "WAS"}


def implied_hard_caps():
    prev = {}                                              # 2025-26 team by name, from the stats table
    for r in rows[1:]:
        if len(r) > max(pi, ni) + 1: prev[norm(r[ni])] = r[ni + 1]
    by_bb = {c.get("bbref"): (t, c) for t, cs in contracts.items() for c in cs}
    hits = {}
    for o in _sg:
        m = re.match(r"The (.+?) signed", o["text"])
        team = TEAM_NAMES.get(m.group(1)) if m else None
        if not team or o["date"] >= "2026-10-20" or re.search(r"two-way|10-day|Exhibit 10|extension", o["text"]): continue
        tc = by_bb.get((o["bbref"] or [None])[0])
        if not tc or tc[0] != team or tc[1].get("waived") or (tc[1].get("draft") or {}).get("year") == 2026: continue
        c = tc[1]; sal = c["years"][0]; n = norm(c["player"])
        if prev.get(n) == team: continue                   # re-signed his own player (Bird rights): no trigger
        if adj_built[team]["official_salary"] - sal < CAP: continue   # likely signed with cap room
        if abs(sal - BAE) <= 1: why = "bi-annual amount"
        elif MLE_TAX < sal <= MLE_NON: why = "above the taxpayer MLE (non-taxpayer MLE?)"
        else: continue
        hits.setdefault(team, []).append(f"{c['player']} ${sal:,.0f} ({why}, {o['date']})")
    return hits


hard_cap_flags = {t: h for t, h in implied_hard_caps().items() if t not in rules["hard_caps"]}
for t in rules["hard_caps"]:
    e = rules.get("hard_cap_entries", {}).get(t)
    assert e and e["line"] == rules["hard_caps"][t] and e.get("source") and e.get("checked"), f"hard cap {t} needs a source entry"

# ---- season-end dates (RULES.seasonOver) ----------------------------------------------------
# After the deadline a team may trade again from the day after its season ends. Dates go in
# rules_2026-27.json season_over; until then the engine assumes after the Finals for everyone.
season_over = rules.get("season_over", {})
for t, d in season_over.items():
    assert t in ros and re.fullmatch(r"2027-0[4-6]-\d\d", d), f"season_over {t}: {d}"
assert not season_over or rules.get("season_over_source"), "season_over dates need season_over_source"
# rookie scale extensions signed this league year (the "poison pill" applies until the extension
# starts): a 2023 first-round pick (4th season in 2026-27) whose extension was signed from Jul 1, 2026
by_bbref = {c["bbref"]: (t, norm(c["player"])) for t, cs in contracts.items() for c in cs if c.get("bbref")}
rookie_ext = []
for o in _sg:
    if "extension" not in o["text"] or o["date"] < "2026-07-01": continue
    key = by_bbref.get(o["bbref"][0]) if o["bbref"] else None
    rec = next((p for p in teams.get(key[0], []) if norm(p["player"]) == key[1]), None) if key else None
    if rec and rec.get("dr") and rec["dr"][0] == 2023 and rec["dr"][1] <= 30 and len(rec.get("yrs", [])) > 1:
        rec["rx"] = True
        rookie_ext.append(f"{key[0]} {rec['player']}")

# existing traded player exceptions and cash sent/received this season (Hoops Rumors trackers,
# imported by tools/hoopsrumors_import.py). A missing file means "no data", not "none".
def _load(name):
    p = os.path.join(SRC, name)
    return json.load(open(p, encoding="utf-8")) if os.path.exists(p) else None
tpe_src, cash_src = _load("tpe_2026-27.json"), _load("cash_2026-27.json")
tpe = {}
for e in (tpe_src or {}).get("exceptions", []):
    tpe.setdefault(e["team"], []).append({k: e[k] for k in ("amount", "expires", "from", "prior", "sign_and_trade") if k in e})
cash = {}
for x in (cash_src or {}).get("trades", []):
    cash.setdefault(x["from"], {"sent": 0, "received": 0})["sent"] += x["amount"]
    cash.setdefault(x["to"], {"sent": 0, "received": 0})["received"] += x["amount"]

# ---- value check: rostered players with real minutes whose value shows as 0.0W or "--" -----------
# The site floors value at 0 (engine.js valOf) and shows "--" when there is none. Both are fine for a
# player who hasn't played (injured) or plays at replacement level, but a name or id that fails to match
# between the roster, the BPM table and the APM ids looks exactly the same. Those stop the build.
VALUE_MIN_MP = 150          # this season's minutes (BPM table) that count as meaningful
VALUE_MIN_MP_LAST = 500     # or last season's (2025-26 NBA stats: games x minutes per game)
_last_mp = {}
for r in rows[1:]:
    try: _last_mp[norm(r[ni])] = int(r[rows[0].index("GP")]) * float(r[rows[0].index("MIN")].replace(",", "."))
    except (ValueError, IndexError): pass
_ros_names = {norm(p["player"]) for ps in teams.values() for p in ps}
_apm_ids = {p["id"] for ps in teams.values() for p in ps if "id" in p}
value_gaps, value_bugs = [], []
for t, ps in teams.items():
    for p in ps:
        n = norm(p["player"])
        b = bpm_n.get(n) if n in bpm_n and bpm_n[n]["team"].endswith("TM") else (bpm_tn.get((t, n)) or bpm_n.get(n))
        mp, mp_last = (b["mp"] if b else 0), _last_mp.get(n, 0)
        a = apm_by_id.get(str(p.get("id"))) if p.get("id") else None
        tag = f"{t} {p['player']}"
        # matching bugs, whatever his value: BPM minutes but no APM (an id mismatch leaves APM at 0)
        if b and mp >= 250 and not a:
            value_bugs.append(f"{tag}: {mp:.0f} BPM minutes but no APM row ({'no NBA id' if 'id' not in p else 'id ' + str(p['id'])})")
        if isinstance(p.get("v"), (int, float)):
            if p["v"] >= 0.05 or (mp < VALUE_MIN_MP and mp_last < VALUE_MIN_MP_LAST): continue
            mpg = b["mp"] / b["g"]
            why = ("out for the season" if p.get("gl") == 0
                   else f"below replacement (rating {p['r']:+.2f} <= {REPL}: BPM {p['bpm']:+.1f} over {mp:.0f} min, APM {p['apm'] if 'apm' in p else 'none'})" if p["r"] <= REPL
                   else f"few minutes ({mpg:.1f} a game on {b['team']}, rating {p['r']:+.2f})" if mpg < 12
                   else f"near replacement (rating {p['r']:+.2f}: BPM {p['bpm']:+.1f} over {mp:.0f} min, APM {p['apm'] if 'apm' in p else 'none'})")
            value_gaps.append(f"{tag} {p['v']:+.2f}W: {why}")
            continue
        if mp < VALUE_MIN_MP and mp_last < VALUE_MIN_MP_LAST: continue
        # no value: no BPM row matched. A bug if he did play (APM) or a same-surname row on his team is unclaimed.
        near = [r["name"] for r in val["bpm"] if r["team"] == t and norm(r["name"]) not in _ros_names
                and norm(r["name"]).split()[-1] == n.split()[-1]]
        if a and a.get("poss", 0) > 0: value_bugs.append(f"{tag}: APM has {a['poss']} possessions but no BPM row matched the name")
        elif near: value_bugs.append(f"{tag}: no BPM row, but {t} has an unmatched row for {', '.join(near)}")
        else:
            e = inj_by.get((t, n))
            value_gaps.append(f"{tag} --: no 2026-27 minutes ({mp_last:.0f} last season); " +
                              (f"injured, out {'for the season' if e['out_until'] == 'season' else 'until ' + e['out_until']}" if e else "no injury listed"))
# an APM id with real possessions that no rostered player carries: a roster name the id lookup missed
_apm_names = {p["pid"]: p["name"] for p in dun["players"]}
for k, a in apm_by_id.items():
    if a.get("poss", 0) < 300 or int(k) in _apm_ids: continue
    nm = _apm_names.get(int(k)) or next((nn for nn, i in ids.items() if i == int(k)), None)
    if nm and norm(nm) in listed and not any((t, norm(nm)) in dead for t in listed[norm(nm)]):
        value_bugs.append(f"{nm}: APM id {k} ({a['poss']} possessions) matches no rostered player's id")

js = "// Auto-generated by tools/build_data.py. Do not edit by hand.\n"
js += "window.ROSTERS=%s;\n" % json.dumps(teams, separators=(",", ":"))
js += "window.ADJ=%s;\n" % json.dumps(adj_built, separators=(",", ":"))
js += "window.RULES=%s;\n" % json.dumps({"hardCaps": rules["hard_caps"], "taxpayerMLE": rules.get("taxpayer_mle", []), "restrict": restrict,
                                          "sources": rules["sources"], "asOf": rules["as_of"],
                                          "repeaters": rules["repeaters"], "tax": rules["tax"],
                                          "hardCapWhy": {t: e["why"] for t, e in rules.get("hard_cap_entries", {}).items()},
                                          **({"seasonOver": season_over} if season_over else {})}, separators=(",", ":"))
js += "window.RULES.tpe=%s;\n" % (json.dumps(tpe, separators=(",", ":")) if tpe_src else "null")
js += "window.RULES.tpeMeta=%s;\n" % json.dumps({"asOf": tpe_src["as_of"], "source": tpe_src["source"]} if tpe_src else None)
js += "window.RULES.cash=%s;\n" % (json.dumps(cash, separators=(",", ":")) if cash_src else "null")
js += "window.RULES.cashMeta=%s;\n" % json.dumps({"limit": cash_src["limit"], "source": cash_src["source"]} if cash_src else None)
# current standings for the team-value model (teamvalue.js), from tools/fetch_standings.py
_st = os.path.join(SRC, "standings_2026-27.json")
if os.path.exists(_st):
    _sj = json.load(open(_st, encoding="utf-8"))
    js += "window.STANDINGS=%s;\n" % json.dumps({"fetched": _sj["fetched"], "url": _sj["url"], "teams": _sj["teams"]}, separators=(",", ":"))
# this season's trades for the team-value model's history, from tools/fetch_trades.py
_tr = os.path.join(SRC, "trades_2026-27.json")
if os.path.exists(_tr):
    _tj = json.load(open(_tr, encoding="utf-8"))
    js += "window.TRADES=%s;\n" % json.dumps({"fetched": _tj["fetched"], "missing": _tj["missing"], "trades": [
        {"date": t["date"], "src": t["src"], "moves": t["moves"]} for t in _tj["trades"]], "signings": _tj.get("signings", [])}, separators=(",", ":"))
# team-value weights fitted to real trades (tools/fit_value_weights.js)
_vw = os.path.join(SRC, "team_value_weights_2026-27.json")
if os.path.exists(_vw):
    _vj = json.load(open(_vw, encoding="utf-8"))
    js += "window.VALUE_WEIGHTS=%s;\n" % json.dumps({**_vj["fitted"], "fitted_at": _vj["fitted_at"], "n_trades": _vj["n_trades"], "n_decoys": _vj["n_decoys"],
        "guesses": _vj["guesses"], "metrics": _vj["metrics"],
        "trades": [{"date": t["date"], "teams": t["teams"], "guesses": t["guesses"]["accept"], "fitted": t["fitted"]["accept"], "held_out": t["held_out"]["accept"],
                    "beats": t["held_out"]["beats"]} for t in _vj["trades"]]}, separators=(",", ":"))
js += "window.DATA_META=%s;\n" % json.dumps({
    "season": "2026-27",
    "value": {"model": "Cap Lab APM + BPM", "through": val["built"], "file": os.path.basename(val_file),
              "apm": val["apm_meta"],
              "prior": {"repl": REPL, "impact_k_min": IMPACT_K, "avail_p": AVAIL_P, "avail_k_games": AVAIL_K, "avail_clamp": [AVAIL_LO, AVAIL_HI]},
              "injuries": {"source": inj_cfg.get("source"), "as_of": inj_cfg.get("as_of"), "used": len(inj_used)}},
    # no public source splits Apron Team Salary (2(e)(1): unlikely incentives in, likely out) from Team Salary
    "payroll": {"method": "contracts + dead money", "contracts": _cf_doc.get("fetched"),
                "snapshot": "Spotrac, Sept 10 (BKN, CHA, DET, SAC Dec 8)", "apronApprox": True}})
_inj_miss = [f"{e['team']} {e['player']}" for e in inj_cfg["injuries"] if not any(norm(p["player"]) == norm(e["player"]) for p in teams.get(e["team"], []))]
# an unmatched injury name whose surname is on that team's roster is almost surely a spelling miss
_last = lambda s: norm(s).split()[-1] if norm(s) else ""
_inj_near = [f"{e['team']} {e['player']} ~ " + ", ".join(p["player"] for p in teams.get(e["team"], []) if _last(p["player"]) == _last(e["player"]))
             for e in inj_cfg["injuries"] if f"{e['team']} {e['player']}" in _inj_miss and any(_last(p["player"]) == _last(e["player"]) for p in teams.get(e["team"], []))]
if _inj_near:   # loud, not fatal: a daily refresh should not stop on a waived player who shares a surname
    print("WARNING: injuries_2026-27.json names not on the roster, but the surname is (use the roster spelling): " + "; ".join(_inj_near), file=sys.stderr)
if inj_cfg.get("as_of") and (date.fromisoformat(VAL_NOW) - date.fromisoformat(inj_cfg["as_of"])).days > INJ_STALE_DAYS:
    print(f"WARNING: injuries_2026-27.json is from {inj_cfg['as_of']}, games are through {VAL_NOW}: refresh it (return dates past {VAL_NOW} are ignored)", file=sys.stderr)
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
# ---- frozen firsts (sources/frozen_picks_2026-27.json, from the Hoops Rumors tracker) -------------
# A finish above the second apron freezes the team's first-round pick seven drafts out: it can't be traded.
_fz_path = os.path.join(SRC, "frozen_picks_2026-27.json")
if os.path.exists(_pk_path) and os.path.exists(_fz_path):
    _fz = json.load(open(_fz_path))
    for f in _fz["frozen"]:
        if f["team"] not in teams: raise SystemExit(f"frozen_picks: unknown team {f['team']}")
    js += "window.PICKS.frozen=%s;\n" % json.dumps({"source": _fz["source"], "as_of": _fz["as_of"],
                                                   "picks": [{"team": f["team"], "y": f["y"], "season": f["season"]} for f in _fz["frozen"]]}, separators=(",", ":"))
    print(f"frozen firsts {len(_fz['frozen'])} ({_fz['as_of']})")
elif os.path.exists(_pk_path):
    print("frozen picks: sources/frozen_picks_2026-27.json missing; frozen firsts not checked")


# ---- multi-year books (multiyear.js) ----
# Future dead money: every contract row for a waived/stretched player (Basketball-Reference italic
# rows, or a player now on another team), salary per season from 2026-27. Minutes per game and
# games left feed the long-term value model; the rest of the record is already in ROSTERS.
def future_block():
    fdead = {}
    for t, cs in contracts.items():
        for c in cs:
            if (t, norm(c["player"])) not in dead: continue
            yrs = [round(y) for y in c["years"]]
            while yrs and not yrs[-1]: yrs.pop()
            if any(yrs[1:]): fdead.setdefault(t, []).append({"player": c["player"], "yrs": yrs})
    mpg = {}
    for t, ps in teams.items():
        for p in ps:
            n = norm(p["player"])
            b = bpm_n.get(n) if n in bpm_n and bpm_n[n]["team"].endswith("TM") else (bpm_tn.get((t, n)) or bpm_n.get(n))
            if b and b["g"] > 0: mpg[t + "|" + p["player"]] = round(b["mp"] / b["g"], 1)
    left = {t: max(0, 82 - team_gp.get(t, max(team_gp.values()))) for t in teams}
    avg = sum(p["salary"] for ps in teams.values() for p in ps) / max(1, sum(len(ps) for ps in teams.values()))
    meta = json.load(open(_cf[-1], encoding="utf-8")) if _cf else {}
    return {"seasons": meta.get("seasons", []), "fetched": meta.get("fetched"),
            "dead": fdead, "mpg": mpg, "left": left, "avgSalary": round(avg)}
FUTURE = future_block()
js += "window.FUTURE=%s;\n" % json.dumps(FUTURE, separators=(",", ":"))
if value_bugs:   # before data.js is written, so the daily refresh deploys nothing
    sys.exit(f"ERROR: value looks mis-matched for {len(value_bugs)} player(s) (fix the name in sources/nba_ids.json or the roster):\n  "
             + "\n  ".join(value_bugs))
open(OUT, "w").write(js)

nplayers = sum(len(v) for v in teams.values())
print(f"players {nplayers} | with value {nplayers - len(no_value)} | with headshot id "
      f"{sum(1 for v in teams.values() for p in v if 'id' in p)}")
print(f"waived contracts removed from rosters ({len(dead)}): " + "; ".join(f"{t} {n}" for (t, n) in dead) + (f" | UNRESOLVED duplicates: {unresolved}" if unresolved else ""))
print(f"mid-season signings counted as minimum contracts ({len(midseason_min)}): {'; '.join(midseason_min)}")
print(f"contracts matched {sum(1 for v in teams.values() for p in v if 'yrs' in p)} | no contract row ({len(no_contract)}): {'; '.join(no_contract[:12])}")
print(f"one-year veteran minimums counted at the 2-year minimum ({len(vet_min)}): " + "; ".join(f"{t} {n} ${con_by[(t, n)]['years'][0]:,.0f}" for (t, n) in vet_min))
print(f"positions {pos_hits}/{nplayers} (2025-26 NBA stats; the rest have no position)")
print(f"restrictions matched {len(restrict)}/{len(rules['restrictions'])} | hard caps {len(rules['hard_caps'])}")
print(f"rookie scale extensions (poison pill) {len(rookie_ext)}: {'; '.join(rookie_ext)}")
print(f"traded player exceptions {sum(len(v) for v in tpe.values())} on {len(tpe)} teams" + (f" (as of {tpe_src['as_of']})" if tpe_src else " (NO FILE)")
      + f" | cash in trades: {len(cash)} teams" + ("" if cash_src else " (NO FILE)"))
if unmatched: print("UNMATCHED restrictions (not on a roster here):", "; ".join(unmatched))
if no_value: print(f"no value, no 2026-27 minutes ({len(no_value)}):", "; ".join(no_value[:25]), "..." if len(no_value) > 25 else "")
print(f"value 0.0W or -- with {VALUE_MIN_MP}+ minutes this season or {VALUE_MIN_MP_LAST}+ last ({len(value_gaps)}; matching checked, these are real):")
for g in value_gaps: print("  " + g)
refs = {}
for r in adj_src.get("reference_totals", []):
    refs.setdefault(r["team"], {})["fanspo" if "fanspo" in r["source"] else "spotrac_live"] = r
print("Team Salary rebuilt from contracts + dead money, vs published totals ($M; snapshot = Spotrac Sept 10,")
print("Spotrac Dec 8 for BKN CHA DET SAC; Fanspo checked Dec 9). '<- check' marks a gap over $5M to both.")
print("  team  rebuilt   dead | snapshot   diff | fanspo  diff  dead")
for t, tot, d, snap in payroll_rows:
    if tot is None: print(f"  {t}   -- no contract rows, snapshot {snap/1e6:8.2f} used"); continue
    sp = refs.get(t, {}).get("spotrac_live", {}).get("total") or snap
    f = refs.get(t, {}).get("fanspo")
    gaps = [abs(tot - x) for x in (sp, f and f["total"]) if x]
    fs = f"{f['total']/1e6:7.2f} {(tot - f['total'])/1e6:+5.2f} {f['dead']/1e6:5.2f}" if f else ""
    print(f"  {t}  {tot/1e6:7.2f} {d/1e6:6.2f} | {(sp or 0)/1e6:8.2f} {(tot - (sp or 0))/1e6:+6.2f} | {fs}" + ("  <- check" if gaps and min(gaps) > 5e6 else ""))
if hard_cap_flags: print("possible hard-cap triggers for teams NOT in the hard-cap list (check by hand):", "; ".join(f"{t}: {', '.join(h)}" for t, h in hard_cap_flags.items()))
else: print("hard caps: no signing implies a hard cap missing from the list")
print(f"season-end dates: {len(season_over)} teams (default 2027-06-24 for the rest)")
if avail_signed: print(f"availability over games since signing ({len(avail_signed)}): {'; '.join(avail_signed)}")
print(f"injuries applied {len(inj_used)} | short (left to the games-played rate) {inj_short} | not on a roster here ({len(_inj_miss)}): {'; '.join(_inj_miss)}")
print("  " + "; ".join(inj_used))
print(f"future books: dead money rows past 2026-27 {sum(len(v) for v in FUTURE['dead'].values())} | minutes for {len(FUTURE['mpg'])} players")
print(f"salary corrections applied {len(corrections_applied)}" + (f" | no longer needed ({len(corrections_moot)}): {'; '.join(corrections_moot)}" if corrections_moot else ""))
print(f"wrote {OUT} ({os.path.getsize(OUT)} bytes)")
