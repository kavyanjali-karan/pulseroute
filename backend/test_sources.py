import sources
from sources import opens_at_night, parse_place


def test_opening_hours_at_night():
    assert opens_at_night("24/7")
    assert opens_at_night("Mo-Su 00:00-24:00")
    assert opens_at_night("Mo-Su 18:00-03:00")
    assert not opens_at_night("Mo-Sa 08:00-21:00")
    assert not opens_at_night("")


def element(kind="node", **tags):
    return {"type": kind, "id": 7, "lat": 20.3, "lon": 85.8, "tags": tags}


def test_always_open_pharmacy_is_listed():
    place = parse_place(element(amenity="pharmacy", name="City Med", opening_hours="24/7"))
    assert place["node_id"] == "osm-n7" and place["type"] == "Pharmacy" and place["listing_base"] == 70


def test_day_only_places_are_skipped():
    assert parse_place(element(amenity="pharmacy", opening_hours="Mo-Sa 09:00-20:00")) is None
    assert parse_place(element(amenity="cafe", opening_hours="08:00-22:00")) is None
    assert parse_place(element(amenity="fuel", opening_hours="06:00-22:00")) is None


def test_fuel_without_hours_is_low_confidence_and_ways_use_center():
    way = {"type": "way", "id": 9, "center": {"lat": 20.31, "lon": 85.81}, "tags": {"amenity": "fuel", "brand": "Indian Oil"}}
    place = parse_place(way)
    assert place["node_id"] == "osm-w9" and place["name"] == "Indian Oil" and place["listing_base"] == 30


def test_fetch_places_uses_cache(monkeypatch):
    calls = []

    def fake(url, params=None, data=None, timeout=20):
        calls.append(url)
        return {"elements": [element(amenity="police", name="Station")]}

    sources._cache.clear()
    monkeypatch.setattr(sources, "get_json", fake)
    assert len(sources.fetch_places(20.301, 85.801)) == 1
    assert len(sources.fetch_places(20.302, 85.802)) == 1
    assert len(calls) == 1


def test_second_server_is_used_when_first_fails(monkeypatch):
    tried = []

    def flaky(url, params=None, data=None, timeout=20):
        tried.append(url)
        if "overpass-api.de" in url:
            raise TimeoutError("slow")
        return {"elements": [element(amenity="police", name="Station")]}

    sources._cache.clear()
    monkeypatch.setattr(sources, "get_json", flaky)
    assert len(sources.fetch_places(20.3, 85.8)) == 1
    assert len(tried) == 2
