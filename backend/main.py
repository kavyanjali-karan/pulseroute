"""PulseRoute API: live rider winter-risk scoring and a crowd-verified Warm-Node grid.

Data: Open-Meteo (live weather and air quality), OpenStreetMap (places) and rider reports.
Storage: Amazon DynamoDB Local with a TTL attribute, accessed with boto3 (the AWS SDK for Python).
"""
import math
import os
import threading
import time
import uuid
from contextlib import asynccontextmanager
from decimal import Decimal
from concurrent.futures import ThreadPoolExecutor
from typing import Literal

import boto3
from botocore.config import Config
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

import sources

ENDPOINT = os.getenv("DYNAMODB_ENDPOINT", "http://localhost:8000")
NODES_TABLE = "PulseRouteWarmNodes"
TELEMETRY_TABLE = "PulseRouteTelemetry"
NODE_TTL = 2 * 60 * 60          # seconds a rider report lives unless re-verified
OSM_TTL = 24 * 60 * 60          # seconds an OpenStreetMap listing is kept without a refresh
HALF_LIFE = 60 * 60             # rider-verified confidence halves every hour
VERIFY_BOOST = 15
REFERENCE_SPEED_KMH = 40        # reference ride used for the live corridor table
REFERENCE_SHIFT_HOURS = 4

# Approximate reference point for each corridor.
CORRIDORS = {
    "Bhubaneswar NH-16": (20.2961, 85.8245),
    "Delhi NCR Ring Road": (28.5700, 77.2400),
    "Kanpur GT Road": (26.4499, 80.3319),
    "Lucknow Gomti Nagar": (26.8500, 81.0000),
}
City = Literal["Bhubaneswar NH-16", "Delhi NCR Ring Road", "Kanpur GT Road", "Lucknow Gomti Nagar", "Other location"]
NodeType = Literal["Tea stall", "Dhaba", "Bonfire (alav)", "Pharmacy", "Delivery hub",
                   "Fuel station", "Hospital", "Police station"]

# What-if scenarios for testing the scoring. They are NOT live data.
PRESETS = [
    {"name": "2:00 AM Dense Fog Shift", "city": "Bhubaneswar NH-16", "temp_c": 8,
     "speed_kmh": 40, "visibility_m": 50, "pm25": 180, "shift_hours": 7},
    {"name": "Cold Wave High-Speed Corridor", "city": "Delhi NCR Ring Road", "temp_c": 5,
     "speed_kmh": 60, "visibility_m": 300, "pm25": 220, "shift_hours": 5},
    {"name": "Normal Evening Shift", "city": "Lucknow Gomti Nagar", "temp_c": 18,
     "speed_kmh": 30, "visibility_m": 2000, "pm25": 60, "shift_hours": 2},
]


class RiskInput(BaseModel):
    city: City = "Bhubaneswar NH-16"
    rider_id: str = Field("anonymous", min_length=1, max_length=40, pattern=r"^[A-Za-z0-9-]+$")
    share_with_fleet: bool = False
    temp_c: float = Field(..., ge=-20, le=50)
    speed_kmh: float = Field(..., ge=0, le=120)
    visibility_m: float = Field(..., ge=0, le=10000)
    pm25: float = Field(..., ge=0, le=1000)
    shift_hours: float = Field(..., ge=0, le=24)


class NewNode(BaseModel):
    name: str = Field(..., min_length=2, max_length=60)
    type: NodeType
    lat: float = Field(..., ge=-90, le=90)
    lon: float = Field(..., ge=-180, le=180)


def clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def wind_chill(temp_c: float, speed_kmh: float) -> float:
    """Standard metric wind-chill formula, valid at <=10 C and wind above 4.8 km/h."""
    if temp_c > 10 or speed_kmh <= 4.8:
        return temp_c
    v = speed_kmh ** 0.16
    return 13.12 + 0.6215 * temp_c - 11.37 * v + 0.3965 * temp_c * v


def action_brief(level: str) -> list[str]:
    briefs = {
        "LOW": ["Carry on, and recheck conditions in an hour.",
                "Wear a windproof layer, gloves and a clear visor.",
                "Take a warm drink break within two hours."],
        "MODERATE": ["Slow down and plan a warm stop soon.",
                     "Cover hands, neck and ears; use a reflective vest and low beam.",
                     "Rest 10 minutes in a warm place before the next long run."],
        "HIGH": ["Reduce speed now and head to the nearest warm stop.",
                 "Use low beam, keep a long gap and add a dry layer.",
                 "Pause new orders until you have warmed up for 20 minutes."],
        "CRITICAL": ["Stop riding at a safe, lit place off the road.",
                     "Get warm and stay visible; do not wait on the carriageway.",
                     "Call 112 for confusion, slurred speech or uncontrollable shivering."],
    }
    return briefs[level]


def assess(data: RiskInput) -> dict:
    """0-100 project heuristic. Not a validated medical or road-safety measure."""
    chill = wind_chill(data.temp_c, data.speed_kmh)
    points = {
        "cold": clamp((15 - chill) * 2.5, 0, 35),
        "fog": clamp((1000 - data.visibility_m) * 0.03, 0, 30),
        "air": clamp((data.pm25 - 60) * 15 / 190, 0, 15),
        "shift": clamp(data.shift_hours * 2, 0, 20),
    }
    score = int(sum(points.values()) + 0.5)
    if score >= 70:
        level, minutes = "CRITICAL", 15
    elif score >= 50:
        level, minutes = "HIGH", 45
    elif score >= 30:
        level, minutes = "MODERATE", 75
    else:
        level, minutes = "LOW", 120
    return {
        "wind_chill_c": round(chill, 1),
        "points": {name: round(value, 1) for name, value in points.items()},
        "score": score,
        "level": level,
        "safe_minutes": minutes,
        "brief": action_brief(level),
    }


def decayed_confidence(base: float, verified_at: int, now: int) -> int:
    return int(base * 0.5 ** (max(0, now - verified_at) / HALF_LIFE) + 0.5)


def node_confidence(item: dict, now: int) -> int:
    """Listing confidence (OpenStreetMap) is a floor; rider verification decays on top of it."""
    listing = float(item.get("listing_base", 0))
    rider = float(item.get("rider_base", 0))
    verified_at = int(item.get("verified_at", 0))
    recent = decayed_confidence(rider, verified_at, now) if verified_at else 0
    return int(min(100, max(listing, recent)))


def distance_km(a: tuple, b: tuple) -> float:
    return sources.distance_km(a[0], a[1], b[0], b[1])


def database():
    # DynamoDB Local accepts any credentials; these are placeholders, not real keys.
    return boto3.resource(
        "dynamodb", endpoint_url=ENDPOINT, region_name="ap-south-1",
        aws_access_key_id="local", aws_secret_access_key="local",
        config=Config(connect_timeout=3, read_timeout=5, retries={"max_attempts": 2}),
    )


def scan_live(table_name: str) -> list[dict]:
    """Return unexpired items. TTL deletion is not instant, so filter on read too."""
    table = database().Table(table_name)
    now = int(time.time())
    response = table.scan()
    items = response["Items"]
    while "LastEvaluatedKey" in response:
        response = table.scan(ExclusiveStartKey=response["LastEvaluatedKey"])
        items += response["Items"]
    return [item for item in items if int(item["expires_at"]) > now]


def create_tables() -> None:
    db = database()
    existing = {table.name for table in db.tables.all()}
    for name, key in ((NODES_TABLE, "node_id"), (TELEMETRY_TABLE, "rider_id")):
        if name in existing:
            continue
        db.create_table(
            TableName=name,
            KeySchema=[{"AttributeName": key, "KeyType": "HASH"}],
            AttributeDefinitions=[{"AttributeName": key, "AttributeType": "S"}],
            BillingMode="PAY_PER_REQUEST",
        ).wait_until_exists()
        db.meta.client.update_time_to_live(
            TableName=name,
            TimeToLiveSpecification={"Enabled": True, "AttributeName": "expires_at"},
        )


_import_state: dict = {}   # grid cell -> {"at": time, "status": str, "running": bool}
_import_lock = threading.Lock()
FAILED_RETRY_SECONDS = 120


def _run_import(cell: tuple, lat: float, lon: float) -> None:
    try:
        places = sources.fetch_places(lat, lon)
        table = database().Table(NODES_TABLE)
        expires = int(time.time()) + OSM_TTL
        for p in places:
            table.update_item(
                Key={"node_id": p["node_id"]},
                UpdateExpression=(
                    "SET #n=:n, #t=:t, lat=:lat, lon=:lon, #s=:s, listing_base=:lb, #h=:h, note=:note, "
                    "expires_at=:e, rider_base=if_not_exists(rider_base, :z), "
                    "verified_at=if_not_exists(verified_at, :z)"
                ),
                ExpressionAttributeNames={"#n": "name", "#t": "type", "#s": "source", "#h": "hours"},
                ExpressionAttributeValues={
                    ":n": p["name"], ":t": p["type"], ":lat": Decimal(str(p["lat"])), ":lon": Decimal(str(p["lon"])),
                    ":s": "osm", ":lb": p["listing_base"], ":h": p["hours"], ":note": p["note"],
                    ":e": expires, ":z": 0,
                },
            )
        status = "ok"
    except Exception as error:
        status = f"unavailable ({type(error).__name__})"
    with _import_lock:
        _import_state[cell] = {"at": time.time(), "status": status, "running": False}


def import_places(lat: float, lon: float) -> str:
    """Start copying nearby OpenStreetMap places into DynamoDB in the background.

    Returns "ok", "loading" or "unavailable (...)" at once, so a slow public server never blocks a request.
    """
    cell = (round(lat / sources.GRID), round(lon / sources.GRID))
    with _import_lock:
        state = _import_state.get(cell)
        if state and state["running"]:
            return "loading"
        if state:
            ttl = sources.PLACES_TTL if state["status"] == "ok" else FAILED_RETRY_SECONDS
            if time.time() - state["at"] < ttl:
                return state["status"]
        _import_state[cell] = {"at": 0, "status": "loading", "running": True}
    threading.Thread(target=_run_import, args=(cell, lat, lon), daemon=True).start()
    return "loading"


def present(item: dict, origin: tuple) -> dict:
    now = int(time.time())
    lat, lon = float(item["lat"]), float(item["lon"])
    verified_at = int(item.get("verified_at", 0))
    return {
        "node_id": item["node_id"], "name": item["name"], "type": item["type"],
        "source": item.get("source", "rider"), "note": item.get("note", ""), "hours": item.get("hours", ""),
        "lat": lat, "lon": lon,
        "confidence": node_confidence(item, now),
        "distance_km": round(distance_km(origin, (lat, lon)), 2),
        "minutes_since_rider_check": (now - verified_at) // 60 if verified_at else None,
        "minutes_to_expiry": (int(item["expires_at"]) - now) // 60,
    }


def live_corridors() -> list[dict]:
    """Real current conditions for each corridor, scored for a reference ride."""

    def one(name: str) -> dict:
        lat, lon = CORRIDORS[name]
        try:
            c = sources.fetch_conditions(lat, lon)
            if c["temp_c"] is None or c["visibility_m"] is None:
                raise ValueError("incomplete reading")
            result = assess(RiskInput(
                city=name, temp_c=c["temp_c"], speed_kmh=REFERENCE_SPEED_KMH,
                visibility_m=min(c["visibility_m"], 10000), pm25=min(c["pm25"] or 0, 1000),
                shift_hours=REFERENCE_SHIFT_HOURS,
            ))
            return {"city": name, "available": True, "temp_c": c["temp_c"], "visibility_m": c["visibility_m"],
                    "pm25": c["pm25"], "observed_at": c["observed_at"],
                    "score": result["score"], "level": result["level"]}
        except Exception:
            return {"city": name, "available": False}

    with ThreadPoolExecutor(max_workers=4) as pool:
        return list(pool.map(one, CORRIDORS))


@asynccontextmanager
async def lifespan(_: FastAPI):
    try:
        create_tables()
    except Exception as error:
        raise RuntimeError(f"Cannot use DynamoDB Local at {ENDPOINT}. Is it running?") from error
    yield


app = FastAPI(title="PulseRoute API", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"http://(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+):5173",
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health():
    return {"status": "ok", "storage": "DynamoDB Local", "endpoint": ENDPOINT}


@app.get("/api/presets")
def presets():
    return PRESETS


@app.get("/api/conditions")
def conditions(lat: float = Query(..., ge=-90, le=90), lon: float = Query(..., ge=-180, le=180)):
    try:
        return sources.fetch_conditions(lat, lon)
    except Exception:
        raise HTTPException(503, "Live weather is unavailable right now. Enter the conditions by hand.")


@app.post("/api/risk")
def risk(data: RiskInput):
    result = assess(data)
    if data.share_with_fleet:
        now = int(time.time())
        database().Table(TELEMETRY_TABLE).put_item(Item={
            "rider_id": data.rider_id, "city": data.city, "score": result["score"],
            "level": result["level"], "wind_chill_c": Decimal(str(result["wind_chill_c"])),
            "visibility_m": int(data.visibility_m), "updated_at": now, "expires_at": now + NODE_TTL,
        })
    return result


@app.get("/api/nodes")
def list_nodes(lat: float = Query(..., ge=-90, le=90), lon: float = Query(..., ge=-180, le=180),
               radius_km: float = Query(5, gt=0, le=20)):
    status = import_places(lat, lon)
    origin = (lat, lon)
    nodes = [present(i, origin) for i in scan_live(NODES_TABLE) if "source" in i]
    nodes = [n for n in nodes if n["distance_km"] <= radius_km]
    # Each km away costs as much as 10 confidence points.
    nodes.sort(key=lambda n: n["confidence"] - 10 * n["distance_km"], reverse=True)
    return {"import_status": status, "nodes": nodes[:20]}


@app.post("/api/nodes", status_code=201)
def pin_node(node: NewNode):
    now = int(time.time())
    item = {
        "node_id": str(uuid.uuid4()), "name": node.name, "type": node.type, "source": "rider",
        "note": "Pinned by a rider", "hours": "",
        "lat": Decimal(str(node.lat)), "lon": Decimal(str(node.lon)),
        "listing_base": 0, "rider_base": 70, "verified_at": now, "expires_at": now + NODE_TTL,
    }
    database().Table(NODES_TABLE).put_item(Item=item)
    return present(item, (node.lat, node.lon))


@app.post("/api/nodes/{node_id}/verify")
def verify_node(node_id: str, lat: float = Query(..., ge=-90, le=90), lon: float = Query(..., ge=-180, le=180)):
    table = database().Table(NODES_TABLE)
    item = table.get_item(Key={"node_id": node_id}).get("Item")
    now = int(time.time())
    if not item or int(item["expires_at"]) <= now:
        raise HTTPException(404, "Warm-node not found or expired")
    current = node_confidence(item, now)
    item.update(rider_base=min(100, max(current, 60) + VERIFY_BOOST), verified_at=now,
                expires_at=max(int(item["expires_at"]), now + NODE_TTL))
    table.put_item(Item=item)
    return present(item, (lat, lon))


@app.get("/api/fleet")
def fleet():
    now = int(time.time())
    riders = sorted(scan_live(TELEMETRY_TABLE), key=lambda r: int(r["score"]), reverse=True)
    rows = [{
        "rider_id": r["rider_id"], "city": r["city"], "score": int(r["score"]), "level": r["level"],
        "wind_chill_c": float(r["wind_chill_c"]), "visibility_m": int(r["visibility_m"]),
        "minutes_ago": (now - int(r["updated_at"])) // 60,
    } for r in riders]
    nodes = [n for n in scan_live(NODES_TABLE) if "source" in n]
    corridors = live_corridors()
    return {
        "checkins": len(rows),
        "high_risk_checkins": sum(r["level"] in ("HIGH", "CRITICAL") for r in rows),
        "corridors_at_high_risk": sum(c.get("level") in ("HIGH", "CRITICAL") for c in corridors),
        "rider_verified_nodes": sum(int(n.get("verified_at", 0)) > now - NODE_TTL for n in nodes),
        "reference_ride": f"{REFERENCE_SPEED_KMH} km/h, {REFERENCE_SHIFT_HOURS} h into the shift",
        "corridors": corridors,
        "telemetry": rows,
    }
