"""Where the wins model's two prior strengths come from. Prints the fits; build_data.py
hard-codes the chosen values (AVAIL_K, IMPACT_K) so data.js does not move when this is rerun.

    python3 tools/tune_value.py

1. Availability prior K (games). Rate = (games played + P*K) / (team games + K), P = 0.85.
   There are no in-season game logs here, so the target is a proxy: the same player's
   2025-26 games played / 82 (sources/nba_stats_2025-26.csv, a full season: GP up to 82).
   That target runs low (it counts games before a signing, G League stints, two-way limits),
   so the free fit of P (about 0.75) is biased down; P stays at 0.85 and only K is chosen.
2. Impact prior K (minutes). BPM this season = true + noise, noise variance c / minutes.
   Within minute bins, var(BPM) = tau^2 + c * mean(1/minutes); a line through the bins gives
   c and tau^2, and the empirical-Bayes prior weight is K = c / tau^2 minutes.
"""
import csv, json, os, re, statistics as st, unicodedata

SRC = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "sources")


def norm(s):
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode()
    s = re.sub(r"[^a-z0-9 ]", " ", s.lower())
    s = re.sub(r"\b(jr|sr|ii|iii|iv|v)\b", " ", s)
    return re.sub(r"\s+", " ", s).strip()


val = json.load(open(os.path.join(SRC, "value_2026-27.json")))
rows = [r for r in val["bpm"] if r["team"]]
tg = {}
for r in rows:
    if not r["team"].endswith("TM"): tg[r["team"]] = max(tg.get(r["team"], 0), r["g"])
TG = max(tg.values())
cur = {}
for r in rows:
    n = norm(r["name"])
    if r["team"].endswith("TM") or n not in cur: cur[n] = (r["g"], tg.get(r["team"], TG), r["mp"])

csvr = list(csv.reader(open(os.path.join(SRC, "nba_stats_2025-26.csv"), encoding="utf-8-sig"), delimiter=";"))
h = csvr[0]
last = {norm(r[h.index("PLAYER_NAME")]): (int(r[h.index("GP")]), float(r[h.index("MIN")].replace(",", "."))) for r in csvr[1:]}
print(f"2025-26 file: max GP {max(g for g, _ in last.values())} (a full season, not this one)")

P = 0.85
pairs = [(cur[n], last[n]) for n in cur if n in last]
for label, keep in [("all players in both seasons", lambda c, l: True), ("15+ mpg last season", lambda c, l: l[1] >= 15)]:
    ps = [(c, min(1, l[0] / 82)) for c, l in pairs if keep(c, l)]
    mse = lambda K: sum(((c[0] + P * K) / (c[1] + K) - y) ** 2 for c, y in ps) / len(ps)
    raw = sum((c[0] / c[1] - y) ** 2 for c, y in ps) / len(ps)
    print(f"availability, {label} (n={len(ps)}): raw rate MSE {raw:.4f}, flat {P} MSE {sum((P - y) ** 2 for _, y in ps) / len(ps):.4f}; "
          + ", ".join(f"K={K} {mse(K):.4f}" for K in (10, 15, 20, 25, 30, 40, 60)))

xs = sorted([r for r in rows if r["mp"] >= 20], key=lambda r: r["mp"])
for nb in (6, 8, 10):
    sz = len(xs) // nb
    X = [st.mean(1 / r["mp"] for r in xs[i * sz:(i + 1) * sz]) for i in range(nb)]
    Y = [st.pvariance([r["bpm"] for r in xs[i * sz:(i + 1) * sz]]) for i in range(nb)]
    mx, my = st.mean(X), st.mean(Y)
    c = sum((x - mx) * (y - my) for x, y in zip(X, Y)) / sum((x - mx) ** 2 for x in X)
    t2 = my - c * mx
    print(f"impact, {nb} minute bins: noise c {c:.0f}, talent var {t2:.2f}, K = {c / t2:.0f} minutes")
for lo, hi in ((20, 150), (150, 300), (300, 500), (500, 2000)):
    b = [r["bpm"] for r in rows if lo <= r["mp"] < hi]
    print(f"BPM mean, {lo}-{hi} minutes: {st.mean(b):+.2f} (n={len(b)})")
