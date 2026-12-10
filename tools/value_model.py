"""The wins model's pieces, shared by build_data.py and tests/wins.test.js. Priors: tune_value.py."""
from datetime import date

REPL = -2.0          # replacement level, BPM scale (BPM averages -2 to -3 for 20-300 minute players)
IMPACT_K = 120       # minutes of prior weight on BPM; empirical Bayes fit gives 106-126
AVAIL_P, AVAIL_K = 0.85, 25   # prior share of games played, and its weight in games
AVAIL_LO, AVAIL_HI = 0.2, 0.95  # nobody is projected for every game (binds after about 50 team games), or almost none
SEASON_START = "2026-10-20"  # 2026-27 opening night, as in build_data.py's MIDSEASON cutoff


def availability(g, team_games):
    """Projected share of remaining games played: smoothed games-played rate, clamped."""
    a = (g + AVAIL_P * AVAIL_K) / (team_games + AVAIL_K)
    return min(AVAIL_HI, max(AVAIL_LO, a))


def shrink_bpm(bpm, mp):
    """BPM pulled toward replacement for small samples (IMPACT_K minutes of prior)."""
    return (bpm * mp + REPL * IMPACT_K) / (mp + IMPACT_K)


def injury_games(entry, left, cfg, now=None):
    """Games left he can still play, given a known absence (None if the entry doesn't apply).
    now is the date the games-left count is through (the value file's build date); it defaults
    to the injury file's as_of. An entry whose return is under min_days after now, or already
    past, does not apply. No schedule here, so games are spread evenly over the calendar days
    from now to season_end."""
    d = lambda s: date.fromisoformat(s)
    now = now or cfg["as_of"]
    if entry["out_until"] == "season": return 0
    if (d(entry["out_until"]) - d(now)).days < cfg.get("min_days", 14): return None
    span = (d(cfg["season_end"]) - d(now)).days
    if span <= 0: return 0
    return max(0, round(left * (d(cfg["season_end"]) - d(entry["out_until"])).days / span))


def availability_after_return(g, team_games):
    """Availability for a player with a long injury override. His games-played rate already counts
    this absence, and the override removes those games from gl, so it would be counted twice.
    The routine rate after he returns is the prior, or his own rate if that is higher."""
    return max(AVAIL_P, availability(g, team_games))


def team_games_since(team_games, signed, now, season_start=SEASON_START):
    """Team games a mid-season signing could have played: team games so far, scaled by the share
    of calendar days since opening night that came after he signed (no schedule here)."""
    d = lambda s: date.fromisoformat(s)
    total = (d(now) - d(season_start)).days
    if total <= 0 or signed <= season_start: return team_games
    return round(team_games * max(0, (d(now) - d(signed)).days) / total)
