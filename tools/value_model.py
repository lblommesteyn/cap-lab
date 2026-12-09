"""The wins model's pieces, shared by build_data.py and tests/wins.test.js. Priors: tune_value.py."""
from datetime import date

REPL = -2.0          # replacement level, BPM scale (BPM averages -2 to -3 for 20-300 minute players)
IMPACT_K = 120       # minutes of prior weight on BPM; empirical Bayes fit gives 106-126
AVAIL_P, AVAIL_K = 0.85, 25   # prior share of games played, and its weight in games
AVAIL_LO, AVAIL_HI = 0.2, 0.95  # nobody is projected for every game (binds after about 50 team games), or almost none


def availability(g, team_games):
    """Projected share of remaining games played: smoothed games-played rate, clamped."""
    a = (g + AVAIL_P * AVAIL_K) / (team_games + AVAIL_K)
    return min(AVAIL_HI, max(AVAIL_LO, a))


def shrink_bpm(bpm, mp):
    """BPM pulled toward replacement for small samples (IMPACT_K minutes of prior)."""
    return (bpm * mp + REPL * IMPACT_K) / (mp + IMPACT_K)


def injury_games(entry, left, cfg):
    """Games left he can still play, given a known absence (None if the entry doesn't apply).
    No schedule here, so games are spread evenly over the calendar days to season_end."""
    d = lambda s: date.fromisoformat(s)
    if entry["out_until"] == "season": return 0
    if (d(entry["out_until"]) - d(cfg["as_of"])).days < cfg.get("min_days", 14): return None
    span = (d(cfg["season_end"]) - d(cfg["as_of"])).days
    return max(0, round(left * (d(cfg["season_end"]) - d(entry["out_until"])).days / span))
