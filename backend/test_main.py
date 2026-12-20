from main import assess, decayed_confidence, RiskInput


def run(temp, speed, vis, pm, hours):
    return assess(RiskInput(temp_c=temp, speed_kmh=speed, visibility_m=vis, pm25=pm, shift_hours=hours))


def test_dense_fog_night_is_critical():
    result = run(8, 40, 50, 180, 7)
    assert (result["wind_chill_c"], result["score"], result["level"], result["safe_minutes"]) == (3.3, 81, "CRITICAL", 15)


def test_normal_evening_is_low():
    result = run(18, 30, 2000, 60, 2)
    assert (result["score"], result["level"], result["safe_minutes"]) == (4, "LOW", 120)


def test_confidence_halves_every_hour():
    assert decayed_confidence(80, 0, 0) == 80
    assert decayed_confidence(80, 0, 3600) == 40
