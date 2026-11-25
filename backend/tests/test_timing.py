"""
Tests for Timing endpoints (sessions list, live timing feed, status logic, and partial failure).
"""
from datetime import datetime, timezone, timedelta
import pytest
import respx

from services.openf1 import calculate_session_status

MOCK_SESSIONS = [
    {
        "session_key": 9158,
        "session_name": "Race",
        "session_type": "Race",
        "circuit_short_name": "Bahrain",
        "year": 2024,
        "date_start": "2024-03-02T15:00:00Z",
        "date_end": "2024-03-02T17:00:00Z",
    }
]


def test_session_status_calculation():
    """Verify session status calculation for Upcoming, Live, Completed, and missing timestamps."""
    now = datetime(2024, 6, 15, 14, 0, 0, tzinfo=timezone.utc)

    # 1. Upcoming: now < date_start
    start_future = (now + timedelta(hours=2)).isoformat()
    end_future = (now + timedelta(hours=4)).isoformat()
    assert calculate_session_status(start_future, end_future, now=now) == "Upcoming"

    # 2. Live: date_start <= now <= date_end
    start_past = (now - timedelta(hours=1)).isoformat()
    end_future = (now + timedelta(hours=1)).isoformat()
    assert calculate_session_status(start_past, end_future, now=now) == "Live"

    # 3. Completed: now > date_end
    start_old = (now - timedelta(hours=4)).isoformat()
    end_old = (now - timedelta(hours=2)).isoformat()
    assert calculate_session_status(start_old, end_old, now=now) == "Completed"

    # 4. Edge case: missing timestamps
    assert calculate_session_status(None, None, now=now) == "Archived"
    assert calculate_session_status(start_past, None, now=now) == "Live"


@respx.mock
def test_timing_sessions_success(client):
    respx.get(url__startswith="https://api.openf1.org/v1/sessions").respond(
        status_code=200, json=MOCK_SESSIONS
    )

    resp = client.get("/api/v1/timing/sessions?year=2024")
    assert resp.status_code == 200
    body = resp.json()

    sessions = body["data"]
    assert len(sessions) == 1
    assert sessions[0]["sessionKey"] == 9158
    assert sessions[0]["circuitName"] == "Bahrain"
    assert sessions[0]["status"] == "Completed"


@respx.mock
def test_timing_feed_success(client):
    respx.get(url__startswith="https://api.openf1.org/v1/sessions").respond(status_code=200, json=MOCK_SESSIONS)
    respx.get(url__startswith="https://api.openf1.org/v1/drivers").respond(
        status_code=200,
        json=[{"driver_number": 1, "name_acronym": "VER", "full_name": "Max Verstappen", "team_name": "Red Bull Racing", "team_colour": "3671C6"}],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/intervals").respond(
        status_code=200,
        json=[{"driver_number": 1, "gap_to_leader": 0.0, "interval": 0.0, "position": 1, "date": "2024-03-02T15:30:00Z"}],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/laps").respond(
        status_code=200,
        json=[{"driver_number": 1, "lap_number": 10, "lap_duration": 92.5, "duration_sector_1": 29.1, "duration_sector_2": 38.2, "duration_sector_3": 25.2}],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/stints").respond(
        status_code=200,
        json=[{"driver_number": 1, "stint_number": 1, "compound": "MEDIUM", "tyre_age_at_start": 3}],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/race_control").respond(
        status_code=200,
        json=[{"date": "2024-03-02T15:05:00Z", "lap_number": 2, "flag": "YELLOW", "message": "Yellow flag in Sector 2"}],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/weather").respond(
        status_code=200,
        json=[{"air_temperature": 24.5, "track_temperature": 32.1, "humidity": 55.0, "wind_speed": 4.2}],
    )

    resp = client.get("/api/v1/timing/feed?session=9158")
    assert resp.status_code == 200
    body = resp.json()

    data = body["data"]
    assert "session" in data
    assert "drivers" in data
    assert len(data["drivers"]) == 1
    assert data["drivers"][0]["code"] == "VER"
    assert data["drivers"][0]["position"] == 1
    assert data["drivers"][0]["gap"] == "LEADER"
    assert len(data["raceControl"]) == 1
    assert data["raceControl"][0]["flag"] == "YELLOW"
    assert body["meta"]["note"] is None


@respx.mock
def test_timing_feed_partial_failure(client):
    """When some OpenF1 providers fail, partial data is preserved and meta.note contains the note."""
    respx.get(url__startswith="https://api.openf1.org/v1/sessions").respond(status_code=200, json=MOCK_SESSIONS)
    respx.get(url__startswith="https://api.openf1.org/v1/drivers").respond(
        status_code=200,
        json=[{"driver_number": 4, "name_acronym": "NOR", "full_name": "Lando Norris", "team_name": "McLaren", "team_colour": "FF8000"}],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/intervals").respond(
        status_code=200,
        json=[{"driver_number": 4, "gap_to_leader": 0.0, "interval": 0.0, "position": 1}],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/laps").respond(
        status_code=200,
        json=[{"driver_number": 4, "lap_number": 5, "lap_duration": 91.2}],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/stints").respond(
        status_code=200,
        json=[{"driver_number": 4, "stint_number": 1, "compound": "HARD", "tyre_age_at_start": 1}],
    )
    # Fail race_control and weather
    respx.get(url__startswith="https://api.openf1.org/v1/race_control").respond(status_code=500)
    respx.get(url__startswith="https://api.openf1.org/v1/weather").respond(status_code=502)

    resp = client.get("/api/v1/timing/feed?session=9158")
    assert resp.status_code == 200
    body = resp.json()

    assert body["data"]["drivers"][0]["code"] == "NOR"
    assert body["meta"]["note"] is not None
    assert "race_control" in body["meta"]["note"]
    assert "weather" in body["meta"]["note"]


def test_timing_feed_invalid_session(client):
    resp = client.get("/api/v1/timing/feed?session=sample_qatar_race")
    assert resp.status_code == 400


@respx.mock
def test_timing_feed_missing_sectors_and_unknown_status(client):
    """When sectors or race control are unavailable, defaults to unknown/none without errors."""
    respx.get(url__startswith="https://api.openf1.org/v1/sessions").respond(status_code=200, json=MOCK_SESSIONS)
    respx.get(url__startswith="https://api.openf1.org/v1/drivers").respond(
        status_code=200,
        json=[{"driver_number": 44, "name_acronym": "HAM", "full_name": "Lewis Hamilton", "team_name": "Mercedes"}],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/intervals").respond(
        status_code=200,
        json=[{"driver_number": 44, "position": 2, "gap_to_leader": 1.450, "interval": 1.450}],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/laps").respond(
        status_code=200,
        json=[{"driver_number": 44, "lap_number": 1, "lap_duration": None, "duration_sector_1": None}],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/stints").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/race_control").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/weather").respond(status_code=200, json=[])

    resp = client.get("/api/v1/timing/feed?session=9158")
    assert resp.status_code == 200
    data = resp.json()["data"]

    # When no race control events indicate track condition, defaults to Unknown
    assert data["session"]["trackStatus"] == "Unknown"
    assert data["drivers"][0]["gap"] == "+1.450"
    assert data["drivers"][0]["lastLap"] is None
    assert data["sectorBest"]["s1"]["time"] is None
