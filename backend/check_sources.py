"""Smoke test for the LIVE data sources. Run it on a machine with internet access."""
import sources

SPOTS = {
    "Bhubaneswar NH-16": (20.2961, 85.8245),
    "Delhi NCR Ring Road": (28.5700, 77.2400),
    "Kanpur GT Road": (26.4499, 80.3319),
    "Lucknow Gomti Nagar": (26.8500, 81.0000),
}


def main() -> None:
    print("Open-Meteo (live weather and air quality):")
    for name, (lat, lon) in SPOTS.items():
        try:
            c = sources.fetch_conditions(lat, lon)
            print(f"  OK   {name}: {c['temp_c']} C, visibility {c['visibility_m']} m, PM2.5 {c['pm25']}, at {c['observed_at']}")
        except Exception as error:
            print(f"  FAIL {name}: {type(error).__name__}: {error}")
    print("OpenStreetMap via Overpass (places that could be open at 2 AM):")
    for name, (lat, lon) in SPOTS.items():
        try:
            places = sources.fetch_places(lat, lon)
            kinds = {}
            for p in places:
                kinds[p["type"]] = kinds.get(p["type"], 0) + 1
            print(f"  OK   {name}: {len(places)} places {kinds}")
        except Exception as error:
            print(f"  FAIL {name}: {type(error).__name__}: {error}")


if __name__ == "__main__":
    main()
