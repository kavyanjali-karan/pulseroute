"""Live data sources.

Weather and air quality come from Open-Meteo (https://open-meteo.com, free for
non-commercial use, no key). Places come from OpenStreetMap through the public
Overpass API. Both are cached so that we stay well inside their fair-use limits.
"""
import math
import re
import threading
import time

import httpx

WEATHER_URL = "https://api.open-meteo.com/v1/forecast"
AIR_URL = "https://air-quality-api.open-meteo.com/v1/air-quality"
# Public Overpass servers, tried in order. The first is for light community use only; see README for production.
OVERPASS_URLS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
]
HEADERS = {"User-Agent": "PulseRoute/1.0 (student hackathon project)"}

WEATHER_TTL = 10 * 60          # seconds to reuse a weather reading
PLACES_TTL = 6 * 60 * 60       # seconds to reuse an OpenStreetMap lookup
GRID = 0.02                    # degrees (about 2 km): places are fetched per grid cell
RADIUS_M = 3000                # search radius around the centre of a grid cell
MAX_PLACES = 40

_cache: dict = {}
_lock = threading.Lock()


def get_json(url: str, params: dict | None = None, data: dict | None = None, timeout: float = 20) -> dict:
    with httpx.Client(timeout=timeout, headers=HEADERS) as client:
        response = client.post(url, data=data) if data is not None else client.get(url, params=params)
        response.raise_for_status()
        return response.json()


def cached(key, ttl: float, loader):
    now = time.time()
    with _lock:
        hit = _cache.get(key)
        if hit and now - hit[0] < ttl:
            return hit[1]
    value = loader()
    with _lock:
        _cache[key] = (now, value)
    return value


def fetch_conditions(lat: float, lon: float) -> dict:
    """Current temperature, wind, visibility and PM2.5 for a point (modelled values)."""

    def load() -> dict:
        weather = get_json(WEATHER_URL, {
            "latitude": lat, "longitude": lon, "timezone": "Asia/Kolkata",
            "current": "temperature_2m,wind_speed_10m,visibility",
        })["current"]
        pm25 = None
        try:
            air = get_json(AIR_URL, {
                "latitude": lat, "longitude": lon, "timezone": "Asia/Kolkata", "current": "pm2_5",
            })["current"]
            pm25 = air.get("pm2_5")
        except Exception:
            pass  # air quality is optional; the app then asks the rider for it
        return {
            "temp_c": weather.get("temperature_2m"),
            "wind_kmh": weather.get("wind_speed_10m"),
            "visibility_m": weather.get("visibility"),
            "pm25": pm25,
            "observed_at": weather.get("time"),
            "source": "Open-Meteo (weather model and CAMS air-quality model, not a ground sensor)",
        }

    return cached(("wx", round(lat, 2), round(lon, 2)), WEATHER_TTL, load)


_INTERVAL = re.compile(r"(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})")


def opens_at_night(hours: str) -> bool:
    """True if OpenStreetMap opening_hours include 02:00 (day-of-week is ignored)."""
    if hours.strip() == "24/7":
        return True
    for sh, sm, eh, em in _INTERVAL.findall(hours):
        start, end = int(sh) * 60 + int(sm), int(eh) * 60 + int(em)
        if end <= start:
            end += 1440  # the interval runs past midnight
        if any(start <= t <= end for t in (120, 1560)):
            return True
    return False


def overpass_query(lat: float, lon: float, radius_m: int) -> str:
    around = f"(around:{radius_m},{lat},{lon})"
    return (
        "[out:json][timeout:15];("
        f"nwr{around}[amenity=fuel];"
        f'nwr{around}[amenity~"^(pharmacy|hospital|police)$"];'
        f'nwr{around}[amenity~"^(cafe|fast_food|restaurant)$"][opening_hours];'
        ");out center tags;"
    )


def parse_place(element: dict) -> dict | None:
    """Turn one Overpass element into a warm-stop record, or None if it should not be listed."""
    tags = element.get("tags", {})
    amenity = tags.get("amenity")
    lat = element.get("lat") or element.get("center", {}).get("lat")
    lon = element.get("lon") or element.get("center", {}).get("lon")
    if lat is None or lon is None:
        return None
    hours = tags.get("opening_hours", "").strip()
    always = hours == "24/7"
    night = bool(hours) and opens_at_night(hours)

    if amenity == "fuel":
        kind = "Fuel station"
        if always:
            base, note = 70, "Listed as 24/7 on OpenStreetMap"
        elif night:
            base, note = 55, "OpenStreetMap hours include 2 AM"
        elif hours:
            return None
        else:
            base, note = 30, "Opening hours not listed on OpenStreetMap; ask or verify"
    elif amenity == "pharmacy":
        kind = "Pharmacy"
        if always:
            base, note = 70, "Listed as 24/7 on OpenStreetMap"
        elif night:
            base, note = 55, "OpenStreetMap hours include 2 AM"
        else:
            return None
    elif amenity == "hospital":
        kind = "Hospital"
        base, note = (65, "Listed as 24/7 on OpenStreetMap") if always else (50, "Emergency desk is usually staffed; not verified")
        if hours and not (always or night):
            return None
    elif amenity == "police":
        kind = "Police station"
        base, note = 50, "Usually staffed around the clock; not verified"
    elif amenity in ("cafe", "fast_food", "restaurant"):
        kind = "Tea stall" if amenity == "cafe" else "Dhaba"
        if always:
            base, note = 70, "Listed as 24/7 on OpenStreetMap"
        elif night:
            base, note = 55, "OpenStreetMap hours include 2 AM"
        else:
            return None
    else:
        return None

    name = tags.get("name") or tags.get("brand") or tags.get("operator") or kind
    return {
        "node_id": f"osm-{element['type'][0]}{element['id']}",
        "name": name[:60], "type": kind, "lat": float(lat), "lon": float(lon),
        "listing_base": base, "hours": hours[:80], "note": note,
    }


def distance_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2, dl = math.radians(lat1), math.radians(lat2), math.radians(lon2 - lon1)
    dp = p2 - p1
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 6371 * 2 * math.asin(math.sqrt(h))


def fetch_places(lat: float, lon: float) -> list[dict]:
    """Warm-stop candidates around a point, fetched for the surrounding ~2 km grid cell."""
    cell_lat = round(round(lat / GRID) * GRID, 4)
    cell_lon = round(round(lon / GRID) * GRID, 4)

    def load() -> list[dict]:
        query = {"data": overpass_query(cell_lat, cell_lon, RADIUS_M)}
        failure: Exception | None = None
        for url in OVERPASS_URLS:
            try:
                result = get_json(url, data=query, timeout=20)
                break
            except Exception as error:  # try the next server
                failure = error
        else:
            raise failure
        places = [p for p in map(parse_place, result.get("elements", [])) if p]
        places.sort(key=lambda p: distance_km(cell_lat, cell_lon, p["lat"], p["lon"]))
        return places[:MAX_PLACES]

    return cached(("osm", cell_lat, cell_lon), PLACES_TTL, load)
