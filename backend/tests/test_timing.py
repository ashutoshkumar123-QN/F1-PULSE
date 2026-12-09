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
    assert data["drivers"][0]["pitStatus"] == "FINISHED"
    assert data["drivers"][0]["inPit"] is False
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


# ===========================================================================
# Driver status calculation tests for completed / live / upcoming / archived
# ===========================================================================

@respx.mock
def test_timing_driver_status_completed_session(client):
    """
    Completed sessions:
    - Drivers with participation show FINISHED (not ON TRACK or IN PIT).
    - Retired drivers show RETIRED.
    - Drivers without participation show UNKNOWN.
    """
    past_session = [
        {
            "session_key": 9910,
            "session_name": "Race",
            "date_start": "2024-03-02T15:00:00Z",
            "date_end": "2024-03-02T17:00:00Z",
        }
    ]
    respx.get(url__startswith="https://api.openf1.org/v1/sessions").respond(status_code=200, json=past_session)
    respx.get(url__startswith="https://api.openf1.org/v1/drivers").respond(
        status_code=200,
        json=[
            {"driver_number": 1, "name_acronym": "VER", "full_name": "Max Verstappen"},
            {"driver_number": 11, "name_acronym": "PER", "full_name": "Sergio Perez"},
            {"driver_number": 2, "name_acronym": "SAR", "full_name": "Logan Sargeant"},
        ],
    )
    # VER finished, PER retired, SAR did not participate (no interval/laps/stints)
    respx.get(url__startswith="https://api.openf1.org/v1/intervals").respond(
        status_code=200,
        json=[
            {"driver_number": 1, "position": 1, "gap_to_leader": 0.0},
            {"driver_number": 11, "position": 20, "retired": True, "status": "Retired"},
        ],
    )
    # VER has an archived pit in lap from last lap of session — must NOT cause IN PIT or ON TRACK in completed session
    respx.get(url__startswith="https://api.openf1.org/v1/laps").respond(
        status_code=200,
        json=[
            {"driver_number": 1, "lap_number": 57, "lap_duration": None, "is_pit_in_lap": True},
            {"driver_number": 11, "lap_number": 15, "lap_duration": 94.0, "is_pit_in_lap": False},
        ],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/stints").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/race_control").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/weather").respond(status_code=200, json=[])

    resp = client.get("/api/v1/timing/feed?session=9910")
    assert resp.status_code == 200
    drivers = resp.json()["data"]["drivers"]

    driver_by_code = {d["code"]: d for d in drivers}
    # 1. VER participated and completed -> FINISHED, inPit=False (despite pit-in lap)
    assert driver_by_code["VER"]["pitStatus"] == "FINISHED"
    assert driver_by_code["VER"]["inPit"] is False
    assert driver_by_code["VER"]["retired"] is False

    # 2. PER retired -> RETIRED, inPit=False
    assert driver_by_code["PER"]["pitStatus"] == "RETIRED"
    assert driver_by_code["PER"]["retired"] is True
    assert driver_by_code["PER"]["inPit"] is False

    # 3. SAR no participation established -> UNKNOWN
    assert driver_by_code["SAR"]["pitStatus"] == "UNKNOWN"
    assert driver_by_code["SAR"]["inPit"] is False


@respx.mock
def test_timing_driver_status_live_session(client):
    """
    Live sessions:
    - Current track activity and pit status used only when available.
    - Retired drivers show RETIRED.
    """
    now = datetime.now(timezone.utc)
    live_session = [
        {
            "session_key": 9920,
            "session_name": "Race",
            "date_start": (now - timedelta(minutes=30)).isoformat(),
            "date_end": (now + timedelta(minutes=60)).isoformat(),
        }
    ]
    respx.get(url__startswith="https://api.openf1.org/v1/sessions").respond(status_code=200, json=live_session)
    respx.get(url__startswith="https://api.openf1.org/v1/drivers").respond(
        status_code=200,
        json=[
            {"driver_number": 4, "name_acronym": "NOR", "full_name": "Lando Norris"},
            {"driver_number": 81, "name_acronym": "PIA", "full_name": "Oscar Piastri"},
            {"driver_number": 44, "name_acronym": "HAM", "full_name": "Lewis Hamilton"},
        ],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/intervals").respond(
        status_code=200,
        json=[
            {"driver_number": 4, "position": 1, "gap_to_leader": 0.0},
            {"driver_number": 81, "position": 2, "gap_to_leader": 2.1},
            {"driver_number": 44, "position": 19, "retired": True},
        ],
    )
    # NOR on track (normal lap), PIA currently in pit (pit in lap)
    respx.get(url__startswith="https://api.openf1.org/v1/laps").respond(
        status_code=200,
        json=[
            {"driver_number": 4, "lap_number": 20, "lap_duration": 91.5, "is_pit_in_lap": False, "is_pit_out_lap": False},
            {"driver_number": 81, "lap_number": 19, "lap_duration": None, "is_pit_in_lap": True, "is_pit_out_lap": False},
        ],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/stints").respond(
        status_code=200,
        json=[
            {"driver_number": 4, "stint_number": 2, "compound": "HARD"},
            {"driver_number": 81, "stint_number": 2, "compound": "HARD"},
        ],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/race_control").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/weather").respond(status_code=200, json=[])

    resp = client.get("/api/v1/timing/feed?session=9920")
    assert resp.status_code == 200
    drivers = resp.json()["data"]["drivers"]
    by_code = {d["code"]: d for d in drivers}

    # NOR -> ON TRACK
    assert by_code["NOR"]["pitStatus"] == "ON TRACK"
    assert by_code["NOR"]["inPit"] is False

    # PIA -> IN PIT
    assert by_code["PIA"]["pitStatus"] == "IN PIT"
    assert by_code["PIA"]["inPit"] is True

    # HAM -> RETIRED
    assert by_code["HAM"]["pitStatus"] == "RETIRED"
    assert by_code["HAM"]["retired"] is True
    assert by_code["HAM"]["inPit"] is False


@respx.mock
def test_timing_driver_status_upcoming_session(client):
    """Upcoming sessions: must never show ON TRACK or IN PIT."""
    now = datetime.now(timezone.utc)
    future_session = [
        {
            "session_key": 9930,
            "session_name": "Race",
            "date_start": (now + timedelta(days=2)).isoformat(),
            "date_end": (now + timedelta(days=2, hours=2)).isoformat(),
        }
    ]
    respx.get(url__startswith="https://api.openf1.org/v1/sessions").respond(status_code=200, json=future_session)
    respx.get(url__startswith="https://api.openf1.org/v1/drivers").respond(
        status_code=200,
        json=[{"driver_number": 1, "name_acronym": "VER", "full_name": "Max Verstappen"}],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/intervals").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/laps").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/stints").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/race_control").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/weather").respond(status_code=200, json=[])

    resp = client.get("/api/v1/timing/feed?session=9930")
    assert resp.status_code == 200
    drivers = resp.json()["data"]["drivers"]
    assert len(drivers) == 1
    assert drivers[0]["pitStatus"] == "UNKNOWN"
    assert drivers[0]["inPit"] is False


@respx.mock
def test_timing_driver_status_missing_metadata(client):
    """Missing status information: shows UNKNOWN, never infers ON TRACK from historical data."""
    respx.get(url__startswith="https://api.openf1.org/v1/sessions").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/drivers").respond(
        status_code=200,
        json=[{"driver_number": 1, "name_acronym": "VER", "full_name": "Max Verstappen"}],
    )
    # Laps exist in the archive, but session status is Unknown
    respx.get(url__startswith="https://api.openf1.org/v1/intervals").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/laps").respond(
        status_code=200,
        json=[{"driver_number": 1, "lap_number": 10, "lap_duration": 92.0}],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/stints").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/race_control").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/weather").respond(status_code=200, json=[])

    resp = client.get("/api/v1/timing/feed?session=9940")
    assert resp.status_code == 200
    drivers = resp.json()["data"]["drivers"]
    assert len(drivers) == 1
    # Must show UNKNOWN, never ON TRACK
    assert drivers[0]["pitStatus"] == "UNKNOWN"
    assert drivers[0]["inPit"] is False


@respx.mock
def test_timing_feed_session_metadata_and_status(client):
    """Verify session metadata fields (status, dateStart, dateEnd, gmtOffset) are exposed on feed."""
    now = datetime.now(timezone.utc)
    future_start = (now + timedelta(days=5)).isoformat()
    future_end = (now + timedelta(days=5, hours=2)).isoformat()
    sessions_payload = [
        {
            "session_key": 9950,
            "session_name": "Race",
            "session_type": "Race",
            "circuit_short_name": "Yas Marina",
            "country_name": "United Arab Emirates",
            "date_start": future_start,
            "date_end": future_end,
            "gmt_offset": "+04:00",
        }
    ]
    respx.get(url__startswith="https://api.openf1.org/v1/sessions").respond(status_code=200, json=sessions_payload)
    respx.get(url__startswith="https://api.openf1.org/v1/drivers").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/intervals").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/laps").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/stints").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/race_control").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/weather").respond(status_code=200, json=[])

    resp = client.get("/api/v1/timing/feed?session=9950")
    assert resp.status_code == 200
    sess = resp.json()["data"]["session"]
    assert sess["status"] == "Upcoming"
    assert sess["country"] == "United Arab Emirates"
    assert sess["dateStart"] == future_start
    assert sess["dateEnd"] == future_end
    assert sess["gmtOffset"] == "+04:00"


# ===========================================================================
# Historical Session Retrieval & State Management Tests
# ===========================================================================

@respx.mock
def test_historical_completed_qualifying_session(client):
    """
    Scenario 2 & 6: Historical Qualifying session classification.
    When intervals endpoint is empty (standard for qualifying), drivers are ranked
    by overall fastest lap, gap to pole is calculated, and pitStatus is FINISHED.
    """
    hungary_qual_session = [
        {
            "session_key": 9574,
            "session_name": "Qualifying",
            "session_type": "Qualifying",
            "circuit_short_name": "Hungaroring",
            "country_name": "Hungary",
            "date_start": "2024-07-20T14:00:00Z",
            "date_end": "2024-07-20T15:00:00Z",
            "gmt_offset": "+02:00",
            "year": 2024,
        }
    ]
    respx.get(url__startswith="https://api.openf1.org/v1/sessions").respond(status_code=200, json=hungary_qual_session)
    respx.get(url__startswith="https://api.openf1.org/v1/drivers").respond(
        status_code=200,
        json=[
            {"driver_number": 4, "name_acronym": "NOR", "full_name": "Lando Norris", "team_name": "McLaren", "team_colour": "FF8000"},
            {"driver_number": 1, "name_acronym": "VER", "full_name": "Max Verstappen", "team_name": "Red Bull Racing", "team_colour": "3671C6"},
        ],
    )
    # Qualifying has empty intervals
    respx.get(url__startswith="https://api.openf1.org/v1/intervals").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/laps").respond(
        status_code=200,
        json=[
            {"driver_number": 4, "lap_number": 12, "lap_duration": 75.227, "duration_sector_1": 27.420, "duration_sector_2": 24.110, "duration_sector_3": 23.697},
            {"driver_number": 1, "lap_number": 14, "lap_duration": 75.273, "duration_sector_1": 27.435, "duration_sector_2": 24.125, "duration_sector_3": 23.713},
        ],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/stints").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/race_control").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/weather").respond(status_code=200, json=[])

    resp = client.get("/api/v1/timing/feed?session=9574")
    assert resp.status_code == 200
    body = resp.json()
    data = body["data"]

    # Session metadata verification
    sess = data["session"]
    assert sess["sessionName"] == "Qualifying"
    assert sess["sessionType"] == "Qualifying"
    assert sess["country"] == "Hungary"
    assert sess["circuitName"] == "Hungaroring"
    assert sess["status"] == "Completed"
    assert sess["fastestDriver"] == "NOR"

    # Driver ranking verification
    drivers = data["drivers"]
    assert len(drivers) == 2
    assert drivers[0]["code"] == "NOR"
    assert drivers[0]["position"] == 1
    assert drivers[0]["gap"] == "LEADER"
    assert drivers[0]["pitStatus"] == "FINISHED"

    assert drivers[1]["code"] == "VER"
    assert drivers[1]["position"] == 2
    assert drivers[1]["gap"] == "+0.046"
    assert drivers[1]["pitStatus"] == "FINISHED"


@respx.mock
def test_switching_session_keys_isolation(client):
    """
    Scenario 5: Switching from UAE Race to Hungary Qualifying.
    Verifies that session retrieval for 9574 (Hungary) does not contain cached 9950 (UAE) data.
    """
    # 1. Fetch UAE session
    respx.get("https://api.openf1.org/v1/sessions?session_key=9950").respond(
        status_code=200,
        json=[{
            "session_key": 9950,
            "session_name": "Race",
            "session_type": "Race",
            "circuit_short_name": "Yas Marina",
            "country_name": "United Arab Emirates",
            "date_start": "2026-12-06T13:00:00Z",
            "date_end": "2026-12-06T15:00:00Z",
        }],
    )
    respx.get("https://api.openf1.org/v1/drivers?session_key=9950").respond(status_code=200, json=[])
    respx.get("https://api.openf1.org/v1/intervals?session_key=9950").respond(status_code=200, json=[])
    respx.get("https://api.openf1.org/v1/laps?session_key=9950").respond(status_code=200, json=[])
    respx.get("https://api.openf1.org/v1/stints?session_key=9950").respond(status_code=200, json=[])
    respx.get("https://api.openf1.org/v1/race_control?session_key=9950").respond(status_code=200, json=[])
    respx.get("https://api.openf1.org/v1/weather?session_key=9950").respond(status_code=200, json=[])

    resp1 = client.get("/api/v1/timing/feed?session=9950")
    assert resp1.status_code == 200
    assert resp1.json()["data"]["session"]["country"] == "United Arab Emirates"

    # 2. Fetch Hungary Qualifying session
    respx.get("https://api.openf1.org/v1/sessions?session_key=9574").respond(
        status_code=200,
        json=[{
            "session_key": 9574,
            "session_name": "Qualifying",
            "session_type": "Qualifying",
            "circuit_short_name": "Hungaroring",
            "country_name": "Hungary",
            "date_start": "2024-07-20T14:00:00Z",
            "date_end": "2024-07-20T15:00:00Z",
        }],
    )
    respx.get("https://api.openf1.org/v1/drivers?session_key=9574").respond(status_code=200, json=[])
    respx.get("https://api.openf1.org/v1/intervals?session_key=9574").respond(status_code=200, json=[])
    respx.get("https://api.openf1.org/v1/laps?session_key=9574").respond(status_code=200, json=[])
    respx.get("https://api.openf1.org/v1/stints?session_key=9574").respond(status_code=200, json=[])
    respx.get("https://api.openf1.org/v1/race_control?session_key=9574").respond(status_code=200, json=[])
    respx.get("https://api.openf1.org/v1/weather?session_key=9574").respond(status_code=200, json=[])

    resp2 = client.get("/api/v1/timing/feed?session=9574")
    assert resp2.status_code == 200
    assert resp2.json()["data"]["session"]["country"] == "Hungary"
    assert resp2.json()["data"]["session"]["sessionName"] == "Qualifying"


@respx.mock
def test_timing_feed_isolated_from_external_calendar_failure(client):
    """
    Scenario 7: Historical session retrieval when calendar / schedule fails.
    The timing feed endpoint functions normally regardless of schedule status.
    """
    respx.get(url__startswith="https://api.openf1.org/v1/sessions").respond(
        status_code=200,
        json=[{
            "session_key": 9574,
            "session_name": "Qualifying",
            "session_type": "Qualifying",
            "circuit_short_name": "Hungaroring",
            "country_name": "Hungary",
            "date_start": "2024-07-20T14:00:00Z",
            "date_end": "2024-07-20T15:00:00Z",
        }],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/drivers").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/intervals").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/laps").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/stints").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/race_control").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/weather").respond(status_code=200, json=[])

    resp = client.get("/api/v1/timing/feed?session=9574")
    assert resp.status_code == 200
    assert resp.json()["data"]["session"]["sessionName"] == "Qualifying"


@respx.mock
def test_empty_historical_session_handling(client):
    """
    Scenario 10: Empty historical API responses.
    Verifies that an empty session response returns a clean schema with empty drivers.
    """
    respx.get(url__startswith="https://api.openf1.org/v1/sessions").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/drivers").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/intervals").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/laps").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/stints").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/race_control").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/weather").respond(status_code=200, json=[])

    resp = client.get("/api/v1/timing/feed?session=9899")
    assert resp.status_code == 200
    body = resp.json()
    assert body["data"]["drivers"] == []
    assert body["data"]["session"]["status"] == "Unknown"


@respx.mock
def test_timing_feed_completed_session_lap_boundary_and_missing_tyre_age(client):
    qatar_race = [{
        "session_key": 11428,
        "meeting_key": 1275,
        "session_name": "Race",
        "session_type": "Race",
        "circuit_short_name": "Lusail",
        "country_name": "Qatar",
        "date_start": "2026-11-29T16:00:00Z",
        "date_end": "2026-11-29T18:00:00Z",
        "total_laps": 57,
        "year": 2026,
    }]
    respx.get(url__startswith="https://api.openf1.org/v1/sessions").respond(status_code=200, json=qatar_race)
    respx.get(url__startswith="https://api.openf1.org/v1/drivers").respond(
        status_code=200,
        json=[{"driver_number": 1, "name_acronym": "VER", "full_name": "Max Verstappen", "team_name": "Red Bull Racing", "team_colour": "3671C6"}],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/intervals").respond(status_code=200, json=[{"driver_number": 1, "position": 1, "gap_to_leader": 0.0}])
    # Simulate a cooldown/extra lap_number=58 in /laps for a 57-lap completed race
    respx.get(url__startswith="https://api.openf1.org/v1/laps").respond(
        status_code=200,
        json=[{"driver_number": 1, "lap_number": 58, "lap_duration": 86.5}],
    )
    # No stint records -> tyreAge must stay None (not fabricated)
    respx.get(url__startswith="https://api.openf1.org/v1/stints").respond(
        status_code=200,
        json=[],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/race_control").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/weather").respond(status_code=200, json=[])

    resp = client.get("/api/v1/timing/feed?session=11428")
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["session"]["status"] == "Completed"
    assert data["session"]["totalLaps"] == 57
    assert data["session"]["currentLap"] <= 57
    assert data["drivers"][0]["tyreAge"] is None


@respx.mock
def test_timing_feed_qatar_scheduled_57_via_jolpica_preserves_recorded_58(client):
    # OpenF1 omits total_laps, while /laps has an extra lap 58 record
    qatar_race = [{
        "session_key": 11430,
        "meeting_key": 1275,
        "session_name": "Race",
        "session_type": "Race",
        "circuit_short_name": "Lusail",
        "country_name": "Qatar",
        "date_start": "2026-11-29T16:00:00Z",
        "date_end": "2026-11-29T18:00:00Z",
        "year": 2026,
    }]
    respx.get(url__startswith="https://api.openf1.org/v1/sessions").respond(status_code=200, json=qatar_race)
    respx.get(url__startswith="https://api.openf1.org/v1/drivers").respond(
        status_code=200,
        json=[{"driver_number": 12, "name_acronym": "ANT", "full_name": "Andrea Kimi Antonelli", "team_name": "Mercedes", "team_colour": "27F4D2"}],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/intervals").respond(status_code=200, json=[{"driver_number": 12, "position": 1, "gap_to_leader": 0.0}])
    respx.get(url__startswith="https://api.openf1.org/v1/laps").respond(
        status_code=200,
        json=[{"driver_number": 12, "lap_number": 58, "lap_duration": 85.407}],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/stints").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/race_control").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/weather").respond(status_code=200, json=[])

    # Jolpica calendar + race results provide official 57-lap scheduled distance
    respx.get("https://api.jolpi.ca/ergast/f1/2026.json").respond(
        status_code=200,
        json={
            "MRData": {
                "RaceTable": {
                    "Races": [{
                        "round": "22",
                        "raceName": "Qatar Grand Prix",
                        "date": "2026-11-29",
                        "Circuit": {"circuitName": "Lusail International Circuit", "Location": {"country": "Qatar"}},
                    }]
                }
            }
        },
    )
    respx.get("https://api.jolpi.ca/ergast/f1/2026/22/results.json").respond(
        status_code=200,
        json={
            "MRData": {
                "RaceTable": {
                    "Races": [{
                        "round": "22",
                        "Results": [{"Driver": {"code": "ANT"}, "position": "1", "laps": "57"}],
                    }]
                }
            }
        },
    )

    resp = client.get("/api/v1/timing/feed?session=11430")
    assert resp.status_code == 200
    data = resp.json()["data"]
    sess = data["session"]
    assert sess["scheduledLaps"] == 57
    assert sess["totalLaps"] == 57
    assert sess["lastRecordedLap"] == 58
    assert sess["currentLap"] == 57
    # Actual historical lap record on driver row is preserved
    assert data["drivers"][0]["lap"] == 58


@respx.mock
def test_timing_feed_missing_scheduled_distance_from_all_providers(client):
    race = [{
        "session_key": 11431,
        "meeting_key": 1275,
        "session_name": "Race",
        "session_type": "Race",
        "circuit_short_name": "Lusail",
        "country_name": "Qatar",
        "date_start": "2026-11-29T16:00:00Z",
        "date_end": "2026-11-29T18:00:00Z",
        "year": 2026,
    }]
    respx.get(url__startswith="https://api.openf1.org/v1/sessions").respond(status_code=200, json=race)
    respx.get(url__startswith="https://api.openf1.org/v1/drivers").respond(
        status_code=200,
        json=[{"driver_number": 1, "name_acronym": "VER", "full_name": "Max Verstappen", "team_name": "Red Bull Racing", "team_colour": "3671C6"}],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/intervals").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/laps").respond(
        status_code=200,
        json=[{"driver_number": 1, "lap_number": 58, "lap_duration": 86.0}],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/stints").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/race_control").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/weather").respond(status_code=200, json=[])
    respx.get("https://api.jolpi.ca/ergast/f1/2026.json").respond(status_code=404)

    resp = client.get("/api/v1/timing/feed?session=11431")
    assert resp.status_code == 200
    sess = resp.json()["data"]["session"]
    # Must NOT guess or copy lastRecordedLap into scheduledLaps/totalLaps
    assert sess["scheduledLaps"] is None
    assert sess["totalLaps"] is None
    assert sess["lastRecordedLap"] == 58


@respx.mock
def test_timing_feed_live_session_lap_progression(client):
    from datetime import datetime, timedelta, timezone
    now = datetime.now(timezone.utc)
    live_race = [{
        "session_key": 11432,
        "meeting_key": 1276,
        "session_name": "Race",
        "session_type": "Race",
        "circuit_short_name": "Yas Marina",
        "country_name": "United Arab Emirates",
        "date_start": (now - timedelta(minutes=45)).isoformat(),
        "date_end": (now + timedelta(minutes=60)).isoformat(),
        "total_laps": 58,
        "year": 2026,
    }]
    respx.get(url__startswith="https://api.openf1.org/v1/sessions").respond(status_code=200, json=live_race)
    respx.get(url__startswith="https://api.openf1.org/v1/drivers").respond(
        status_code=200,
        json=[{"driver_number": 4, "name_acronym": "NOR", "full_name": "Lando Norris", "team_name": "McLaren", "team_colour": "FF8000"}],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/intervals").respond(status_code=200, json=[{"driver_number": 4, "position": 1, "gap_to_leader": 0.0}])
    respx.get(url__startswith="https://api.openf1.org/v1/laps").respond(
        status_code=200,
        json=[{"driver_number": 4, "lap_number": 34, "lap_duration": 87.2}],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/stints").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/race_control").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/weather").respond(status_code=200, json=[])

    resp = client.get("/api/v1/timing/feed?session=11432")
    assert resp.status_code == 200
    sess = resp.json()["data"]["session"]
    assert sess["status"] == "Live"
    assert sess["scheduledLaps"] == 58
    assert sess["lastRecordedLap"] == 34
    assert sess["currentLap"] == 34
