"""Daily data refresh for Cap Lab. Runs on the PC from Task Scheduler.

    python tools/daily_refresh.py            # fetch, rebuild, test, deploy if anything changed
    python tools/daily_refresh.py --no-push  # everything except the commit and push

Steps: re-fetch Basketball-Reference contracts (with waived flags and draft slots),
this season's signings and player values (in-house APM from court-live play-by-play
plus BPM) using the nba-cap-lint scripts, copy them into sources/, rebuild data.js,
run the engine tests and sanity checks, then version the asset URLs, commit and push.
Nothing is deployed if any step fails. Output goes to refresh.log (not committed).
The Lean repo is a pinned Dec 8 snapshot and is not touched.
"""
import datetime
import json
import os
import re
import shutil
import subprocess
import sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LINT = os.environ.get("NBA_CAP_LINT", r"C:\Users\LukeB\dev\nba-cap-lint")
SRC = os.path.join(REPO, "sources")
LOG = os.path.join(REPO, "refresh.log")
PY = sys.executable
PUSH = "--no-push" not in sys.argv
try:                                   # Windows consoles default to cp1252; player names and test marks need UTF-8
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

ASSETS = ["fonts.css", "styles.css", "data.js", "engine.js", "smt.js", "app.js", "tm-variants.css", "tm-variants.js",
          "solver-variants.css", "solver-variants.js", "rg-theme.css", "goals.js", "fuzzy.js", "analytics.js",
          "nav.js", "mobile.css", "how.css", "how.js"]
PAGES = ["index.html", "machine.html", "classic.html", "how.html", "lean.html"]


def log(msg):
    line = f"{datetime.datetime.now():%Y-%m-%d %H:%M:%S}  {msg}"
    print(line, flush=True)
    with open(LOG, "a", encoding="utf-8") as f:
        f.write(line + "\n")


def run(cmd, cwd):
    log("$ " + " ".join(cmd))
    r = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, encoding="utf-8", errors="replace",
                       env={**os.environ, "PYTHONUTF8": "1"})
    tail = (r.stdout + r.stderr).strip().splitlines()[-6:]
    for t in tail:
        log("    " + t)
    if r.returncode != 0:
        raise RuntimeError(f"step failed ({r.returncode}): {' '.join(cmd)}")
    return r.stdout


def fetch():
    data = os.path.join(LINT, "data")
    run([PY, "-I", os.path.join(data, "fetch_bbref_full.py"), os.path.join(data, "contracts_full_2026_27.json")], LINT)
    run([PY, "-I", os.path.join(data, "fetch_signings.py")], LINT)
    run([PY, "-I", os.path.join(data, "value_build.py"), os.path.join(data, "value_2026_27.json")], LINT)
    shutil.copy(os.path.join(data, "contracts_full_2026_27.json"), os.path.join(SRC, "contracts_full_2026_27.json"))
    shutil.copy(os.path.join(data, "signings_2026_27.json"), os.path.join(SRC, "signings_2026_27.json"))
    shutil.copy(os.path.join(data, "value_2026_27.json"), os.path.join(SRC, "value_2026-27.json"))
    # rosters (names + this season's salary) come from the same contract pages
    con = json.load(open(os.path.join(SRC, "contracts_full_2026_27.json"), encoding="utf-8"))
    ros = {"season": "2026-27", "source": "Basketball-Reference /contracts/ pages (all players under contract)",
           "note": "2026-27 salaries, derived from contracts_full by tools/daily_refresh.py. Waived contracts are "
                   "kept here and removed in build_data.py.",
           "teams": {t: [{"player": c["player"], "salary": c["years"][0]} for c in cs] for t, cs in con["teams"].items()}}
    json.dump(ros, open(os.path.join(SRC, "rosters_2026_27.json"), "w", encoding="utf-8"), indent=1, ensure_ascii=False)


def sanity(before):
    """Refuse to deploy obviously broken data."""
    out = run(["node", "-e", """
global.window = {};
const fs = require('fs');
eval(fs.readFileSync('data.js', 'utf8')); eval(fs.readFileSync('engine.js', 'utf8'));
const R = window.ROSTERS, E = window.ENG;
console.log(JSON.stringify({ teams: Object.keys(R).length, players: Object.values(R).flat().length,
  payroll: Object.fromEntries(Object.keys(R).map((t) => [t, E.teamSalary(t)])),
  snapshot: Object.keys(R).filter((t) => (window.ADJ[t] || {}).src === "snapshot") }));
"""], REPO)
    now = json.loads(out.strip().splitlines()[-1])
    now.setdefault("snapshot", [])
    if now["teams"] != 30:
        raise RuntimeError(f"sanity: {now['teams']} teams")
    if not 380 <= now["players"] <= 500:
        raise RuntimeError(f"sanity: {now['players']} players")
    # Team Salary is rebuilt from the fetched contracts (build_data.py), so a broken fetch shows up here:
    # every team should sit between well under the salary floor and well over the second apron
    odd = [t for t, p in now["payroll"].items() if not 120e6 <= p <= 300e6]
    if odd:
        raise RuntimeError(f"sanity: payroll outside $120M-$300M for {odd}")
    if now["snapshot"]:
        log(f"sanity: payroll from the Spotrac snapshot (no contract rows) for {now['snapshot']}")
    if before:
        # a day's moves rarely shift a payroll by $40M; a bigger jump usually means a bad fetch
        jumps = [t for t in now["payroll"] if abs(now["payroll"][t] - before["payroll"].get(t, 0)) > 40e6]
        if jumps:
            raise RuntimeError(f"sanity: payroll moved by more than $40M for {jumps}")
        if abs(now["players"] - before["players"]) > 25:
            raise RuntimeError(f"sanity: player count {before['players']} -> {now['players']}")
    log(f"sanity ok: {now['teams']} teams, {now['players']} players")
    return now


def stamp():
    v = datetime.datetime.now().strftime("%Y%m%d%H%M%S")
    pat = re.compile(r'(href|src)="(' + "|".join(re.escape(a) for a in ASSETS) + r')(\?v=\d+)?"')
    for page in PAGES:
        p = os.path.join(REPO, page)
        if not os.path.exists(p):
            continue
        s = open(p, encoding="utf-8").read()
        s = pat.sub(lambda m: f'{m.group(1)}="{m.group(2)}?v={v}"', s)
        s = re.sub(r'window\.APP_V = "\d*"', f'window.APP_V = "{v}"', s)
        open(p, "w", encoding="utf-8").write(s)
    return v


def main():
    log("=== daily refresh start ===")
    run(["git", "pull", "-q", "--rebase"], REPO)
    try:
        before = sanity(None)
    except Exception:
        before = None
    fetch()
    try:                                   # injuries are a nice-to-have: an old list is better than no refresh
        run([PY, os.path.join(REPO, "tools", "fetch_injuries.py")], REPO)
    except Exception as e:
        log(f"injuries not refreshed, keeping the old list: {e}")
    # standings and this season's trades feed the Team value page; an old copy beats no refresh
    for tool in ("fetch_standings.py", "fetch_trades.py"):
        try:
            run([PY, os.path.join(REPO, "tools", tool)], REPO)
        except Exception as e:
            log(f"{tool} failed, keeping the old file: {e}")
    run([PY, os.path.join(REPO, "tools", "build_data.py")], REPO)
    run(["node", os.path.join("tests", "engine.test.js")], REPO)
    run(["node", os.path.join("tests", "payroll.test.js")], REPO)
    run(["node", os.path.join("tests", "machine.test.js")], REPO)      # the page itself still opens on the new data
    sanity(before)
    # the contract pages lag trades by weeks: stop (loudly) until a missed move is corrected by hand
    chk = subprocess.run([PY, os.path.join(REPO, "tools", "check_transactions.py")], cwd=REPO, capture_output=True, text=True)
    log(chk.stdout.strip() or chk.stderr.strip())
    if chk.returncode:
        raise RuntimeError("Basketball-Reference lists moves the data is missing (see above): add corrections")
    changed = subprocess.run(["git", "status", "--porcelain", "--", "data.js"], cwd=REPO, capture_output=True, text=True).stdout.strip()
    if not changed:
        log("no data changes; nothing to deploy")
        subprocess.run(["git", "checkout", "--", "."], cwd=REPO)   # discard refetched-but-identical sources
        return
    v = stamp()
    run(["git", "add", "-A", "sources", "data.js"] + PAGES, REPO)
    run(["git", "commit", "-q", "-m", f"Daily data refresh (v{v})"], REPO)
    if PUSH:
        run(["git", "push", "-q"], REPO)
        log(f"deployed v{v}")
    else:
        log(f"committed v{v} locally (--no-push)")


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        log(f"FAILED: {e}  (nothing deployed)")
        subprocess.run(["git", "checkout", "--", "."], cwd=REPO)
        sys.exit(1)
