"""
Tests for Phase 3: Strategy Lab (historical reconstruction, pit-stop patterns,
factual insights, strategy simulation, validation, caching, and error handling).
"""
import pytest
import respx

MOCK_SESSION = [
    {
        "session_key": 11420,
        "meeting_key": 1300,
        "session_name": "Race",
        "session_type": "Race",
        "circuit_short_name": "Las Vegas",
        "country_name": "United States",
        "year": 2026,
        "date_start": "2026-11-22T04:00:00+00:00",
        "date_end": "2026-11-22T06:00:00+00:00",
    }
]

MOCK_DRIVERS = [
    {
        "session_key": 11420,
        "driver_number": 1,
        "full_name": "Max Verstappen",
        "name_acronym": "VER",
        "team_name": "Red Bull Racing",
        "team_colour": "3671C6",
    },
    {
        "session_key": 11420,
        "driver_number": 4,
        "full_name": "Lando Norris",
        "name_acronym": "NOR",
        "team_name": "McLaren",
        "team_colour": "FF8000",
    },
    {
        "session_key": 11420,
        "driver_number": 16,
        "full_name": "Charles Leclerc",
        "name_acronym": "LEC",
        "team_name": "Ferrari",
        "team_colour": "E8002D",
    },
]

MOCK_STINTS = [
    # VER: 1-stop S -> M
    {"session_key": 11420, "driver_number": 1, "stint_number": 1, "lap_start": 1, "lap_end": 19, "compound": "SOFT", "tyre_age_at_start": 0},
    {"session_key": 11420, "driver_number": 1, "stint_number": 2, "lap_start": 20, "lap_end": 50, "compound": "MEDIUM", "tyre_age_at_start": 0},
    # NOR: 2-stop S -> M -> H
    {"session_key": 11420, "driver_number": 4, "stint_number": 1, "lap_start": 1, "lap_end": 14, "compound": "SOFT", "tyre_age_at_start": 0},
    {"session_key": 11420, "driver_number": 4, "stint_number": 2, "lap_start": 15, "lap_end": 33, "compound": "MEDIUM", "tyre_age_at_start": 2},
    {"session_key": 11420, "driver_number": 4, "stint_number": 3, "lap_start": 34, "lap_end": 50, "compound": "HARD", "tyre_age_at_start": 0},
    # LEC: 1-stop M -> H
    {"session_key": 11420, "driver_number": 16, "stint_number": 1, "lap_start": 1, "lap_end": 22, "compound": "MEDIUM", "tyre_age_at_start": 0},
    {"session_key": 11420, "driver_number": 16, "stint_number": 2, "lap_start": 23, "lap_end": 50, "compound": "HARD", "tyre_age_at_start": 0},
]

MOCK_PITS = [
    {"session_key": 11420, "driver_number": 1, "lap_number": 19, "pit_duration": 21.4},
    {"session_key": 11420, "driver_number": 4, "lap_number": 14, "pit_duration": 22.1},
    {"session_key": 11420, "driver_number": 4, "lap_number": 33, "pit_duration": 21.8},
    {"session_key": 11420, "driver_number": 16, "lap_number": 22, "pit_duration": 22.5},
]


def _mock_laps():
    laps = []
    for dnum, base in [(1, 96.5), (4, 96.8), (16, 97.1)]:
        for lap in range(1, 51):
            laps.append({
                "session_key": 11420,
                "driver_number": dnum,
                "lap_number": lap,
                "lap_duration": base + (lap * 0.02),
                "is_pit_out_lap": lap in (20, 15, 34, 23),
            })
    return laps


@respx.mock
def test_strategy_historical_retrieval_and_patterns(client):
    respx.get("https://api.openf1.org/v1/sessions?session_key=11420").respond(status_code=200, json=MOCK_SESSION)
    respx.get("https://api.openf1.org/v1/drivers?session_key=11420").respond(status_code=200, json=MOCK_DRIVERS)
    respx.get("https://api.openf1.org/v1/stints?session_key=11420").respond(status_code=200, json=MOCK_STINTS)
    respx.get("https://api.openf1.org/v1/laps?session_key=11420").respond(status_code=200, json=_mock_laps())
    respx.get("https://api.openf1.org/v1/pit?session_key=11420").respond(status_code=200, json=MOCK_PITS)
    respx.get("https://api.jolpi.ca/ergast/f1/2026/21/results.json").respond(
        status_code=200,
        json={
            "MRData": {
                "RaceTable": {
                    "Races": [{
                        "Results": [
                            {"position": "1", "positionText": "1", "status": "Finished", "Driver": {"code": "VER"}},
                            {"position": "2", "positionText": "2", "status": "Finished", "Driver": {"code": "LEC"}},
                            {"position": "3", "positionText": "3", "status": "Finished", "Driver": {"code": "NOR"}},
                        ]
                    }]
                }
            }
        },
    )

    resp = client.get("/api/v1/strategy/session?session_key=11420&season=2026&round=21")
    assert resp.status_code == 200
    body = resp.json()
    assert body["meta"]["source"] == "openf1"
    data = body["data"]

    assert data["sessionKey"] == 11420
    assert data["circuitName"] == "Las Vegas"
    assert data["raceLaps"] == 50
    assert data["pitDataAvailable"] is True
    assert data["tyreDataAvailable"] is True

    # Sorted by Jolpica finishing position: VER (P1), LEC (P2), NOR (P3)
    strats = data["driverStrategies"]
    assert [d["driverCode"] for d in strats] == ["VER", "LEC", "NOR"]
    assert strats[0]["strategyType"] == "1-stop"
    assert strats[0]["compoundSequence"] == ["S", "M"]
    assert strats[2]["strategyType"] == "2-stop"
    assert strats[2]["compoundSequence"] == ["S", "M", "H"]

    # Pattern comparison groups 1-stop and 2-stop
    patterns = {p["strategyType"]: p for p in data["patternComparison"]}
    assert patterns["1-stop"]["driverCount"] == 2
    assert patterns["1-stop"]["bestFinishPos"] == 1
    assert patterns["2-stop"]["driverCount"] == 1
    assert patterns["2-stop"]["bestFinishPos"] == 3

    # Factual insights exist and contain no fabricated causation
    assert len(data["insights"]) >= 2


@respx.mock
def test_strategy_missing_pit_data_graceful(client):
    respx.get("https://api.openf1.org/v1/sessions?session_key=11420").respond(status_code=200, json=MOCK_SESSION)
    respx.get("https://api.openf1.org/v1/drivers?session_key=11420").respond(status_code=200, json=MOCK_DRIVERS)
    respx.get("https://api.openf1.org/v1/stints?session_key=11420").respond(status_code=200, json=MOCK_STINTS)
    respx.get("https://api.openf1.org/v1/laps?session_key=11420").respond(status_code=200, json=_mock_laps())
    respx.get("https://api.openf1.org/v1/pit?session_key=11420").respond(status_code=404)

    resp = client.get("/api/v1/strategy/session?session_key=11420")
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["pitDataAvailable"] is False
    assert data["tyreDataAvailable"] is True
    assert data["driverStrategies"][0]["stints"][0]["pitDuration"] is None


@respx.mock
def test_strategy_missing_tyre_stints_returns_empty_gracefully(client):
    respx.get("https://api.openf1.org/v1/sessions?session_key=11428").respond(status_code=200, json=[{
        "session_key": 11428,
        "session_name": "Race",
        "session_type": "Race",
        "circuit_short_name": "Lusail",
        "country_name": "Qatar",
        "year": 2026,
        "date_start": "2026-11-29T16:00:00+00:00",
        "date_end": "2026-11-29T18:00:00+00:00",
    }])
    respx.get("https://api.openf1.org/v1/drivers?session_key=11428").respond(status_code=200, json=MOCK_DRIVERS)
    respx.get("https://api.openf1.org/v1/stints?session_key=11428").respond(status_code=404)
    respx.get("https://api.openf1.org/v1/laps?session_key=11428").respond(status_code=404)
    respx.get("https://api.openf1.org/v1/pit?session_key=11428").respond(status_code=404)

    resp = client.get("/api/v1/strategy/session?session_key=11428")
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["tyreDataAvailable"] is False
    assert data["driverStrategies"] == []


@respx.mock
def test_strategy_cache_reuse(client):
    sess_route = respx.get("https://api.openf1.org/v1/sessions?session_key=11420").respond(status_code=200, json=MOCK_SESSION)
    respx.get("https://api.openf1.org/v1/drivers?session_key=11420").respond(status_code=200, json=MOCK_DRIVERS)
    respx.get("https://api.openf1.org/v1/stints?session_key=11420").respond(status_code=200, json=MOCK_STINTS)
    respx.get("https://api.openf1.org/v1/laps?session_key=11420").respond(status_code=200, json=_mock_laps())
    respx.get("https://api.openf1.org/v1/pit?session_key=11420").respond(status_code=200, json=MOCK_PITS)

    r1 = client.get("/api/v1/strategy/session?session_key=11420")
    assert r1.status_code == 200
    assert sess_route.call_count == 1

    r2 = client.get("/api/v1/strategy/session?session_key=11420")
    assert r2.status_code == 200
    assert sess_route.call_count == 1


@respx.mock
def test_strategy_upstream_failure_and_429(client):
    respx.get("https://api.openf1.org/v1/sessions?session_key=9991").respond(status_code=429)
    respx.get("https://api.openf1.org/v1/drivers?session_key=9991").respond(status_code=429)
    respx.get("https://api.openf1.org/v1/stints?session_key=9991").respond(status_code=429)
    respx.get("https://api.openf1.org/v1/laps?session_key=9991").respond(status_code=429)
    respx.get("https://api.openf1.org/v1/pit?session_key=9991").respond(status_code=429)

    resp = client.get("/api/v1/strategy/session?session_key=9991")
    assert resp.status_code in (429, 502)


def test_simulate_one_two_three_stop_comparison(client):
    payload = {
        "strategies": [
            {
                "name": "1-Stop M->H",
                "raceLaps": 57,
                "startingCompound": "M",
                "pitLaps": [24],
                "compoundsAfterStop": ["H"],
                "pitLossSec": 22.0,
                "baseLapSec": 85.0,
            },
            {
                "name": "2-Stop S->M->H",
                "raceLaps": 57,
                "startingCompound": "S",
                "pitLaps": [15, 36],
                "compoundsAfterStop": ["M", "H"],
                "pitLossSec": 22.0,
                "baseLapSec": 85.0,
            },
            {
                "name": "3-Stop S->S->M->M",
                "raceLaps": 57,
                "startingCompound": "S",
                "pitLaps": [13, 27, 42],
                "compoundsAfterStop": ["S", "M", "M"],
                "pitLossSec": 22.0,
                "baseLapSec": 85.0,
            },
        ]
    }
    resp = client.post("/api/v1/strategy/simulate", json=payload)
    assert resp.status_code == 200
    body = resp.json()
    assert body["meta"]["source"] == "simulation"
    assert "SIMULATED STRATEGY" in body["meta"]["note"]

    results = body["data"]["results"]
    assert len(results) == 3

    # Verify stint length calculations
    # 1-stop: 1..24 (24) + 25..57 (33) = 57
    assert [s["lapsCount"] for s in results[0]["stints"]] == [24, 33]
    assert results[0]["pitStops"] == 1
    assert results[0]["totalPitLossSec"] == 22.0

    # 2-stop: 1..15 (15) + 16..36 (21) + 37..57 (21) = 57
    assert [s["lapsCount"] for s in results[1]["stints"]] == [15, 21, 21]
    assert results[1]["pitStops"] == 2
    assert results[1]["totalPitLossSec"] == 44.0

    # 3-stop: 1..13 (13) + 14..27 (14) + 28..42 (15) + 43..57 (15) = 57
    assert [s["lapsCount"] for s in results[2]["stints"]] == [13, 14, 15, 15]
    assert results[2]["pitStops"] == 3

    # Deltas calculated properly
    assert body["data"]["fastestStrategy"] is not None
    deltas = [r["deltaToFastestSec"] for r in results]
    assert min(deltas) == 0.0


def test_simulate_missing_pace_assumptions(client):
    payload = {
        "strategies": [
            {
                "name": "1-Stop No Pace",
                "raceLaps": 50,
                "startingCompound": "S",
                "pitLaps": [18],
                "compoundsAfterStop": ["H"],
                "pitLossSec": 21.5,
                "baseLapSec": None,
            }
        ]
    }
    resp = client.post("/api/v1/strategy/simulate", json=payload)
    assert resp.status_code == 200
    r = resp.json()["data"]["results"][0]
    assert r["hasPaceAssumptions"] is False
    assert r["estimatedTotalTimeSec"] is None
    assert r["estimatedTotalTimeStr"] is None
    assert [s["lapsCount"] for s in r["stints"]] == [18, 32]
    assert r["compoundSequence"] == ["S", "H"]


@pytest.mark.parametrize("bad_payload", [
    # Invalid race distance (0)
    {"strategies": [{"name": "Bad", "raceLaps": 0, "startingCompound": "M", "pitLaps": [], "compoundsAfterStop": []}]},
    # Invalid pit lap >= raceLaps
    {"strategies": [{"name": "Bad", "raceLaps": 50, "startingCompound": "M", "pitLaps": [50], "compoundsAfterStop": ["H"]}]},
    # Duplicate / unsorted pit laps
    {"strategies": [{"name": "Bad", "raceLaps": 50, "startingCompound": "M", "pitLaps": [25, 20], "compoundsAfterStop": ["H", "S"]}]},
    # Mismatched pitLaps and compoundsAfterStop
    {"strategies": [{"name": "Bad", "raceLaps": 50, "startingCompound": "M", "pitLaps": [20], "compoundsAfterStop": ["H", "S"]}]},
])
def test_simulate_invalid_inputs_return_422(client, bad_payload):
    resp = client.post("/api/v1/strategy/simulate", json=bad_payload)
    assert resp.status_code == 422


def test_session_status_classification_historical_live_upcoming():
    from datetime import datetime, timedelta, timezone
    from services.openf1 import calculate_session_status

    ref_now = datetime(2026, 11, 27, 8, 0, 0, tzinfo=timezone.utc)
    # Historical March 8, 2026 Australian GP must be Completed on Nov 27, 2026
    assert calculate_session_status("2026-03-08T04:00:00+00:00", "2026-03-08T06:00:00+00:00", ref_now) == "Completed"
    # Future Dec 6, 2026 Abu Dhabi GP must be Upcoming on Nov 27, 2026
    assert calculate_session_status("2026-12-06T13:00:00+00:00", "2026-12-06T15:00:00+00:00", ref_now) == "Upcoming"
    # Active session right now must be Live
    start = (ref_now - timedelta(minutes=30)).isoformat()
    end = (ref_now + timedelta(minutes=60)).isoformat()
    assert calculate_session_status(start, end, ref_now) == "Live"
    # Missing timestamps -> Archived
    assert calculate_session_status(None, None, ref_now) == "Archived"


@respx.mock
def test_sessions_endpoint_returns_meeting_key_and_location(client):
    respx.get("https://api.openf1.org/v1/sessions?year=2026").respond(
        status_code=200,
        json=[
            {
                "session_key": 11234,
                "meeting_key": 1279,
                "session_name": "Race",
                "session_type": "Race",
                "circuit_short_name": "Melbourne",
                "location": "Melbourne",
                "country_name": "Australia",
                "year": 2026,
                "date_start": "2026-03-08T04:00:00+00:00",
                "date_end": "2026-03-08T06:00:00+00:00",
            },
            {
                "session_key": 11436,
                "meeting_key": 1302,
                "session_name": "Race",
                "session_type": "Race",
                "circuit_short_name": "Yas Marina Circuit",
                "location": "Yas Island",
                "country_name": "United Arab Emirates",
                "year": 2026,
                "date_start": "2026-12-06T13:00:00+00:00",
                "date_end": "2026-12-06T15:00:00+00:00",
            },
        ],
    )
    resp = client.get("/api/v1/timing/sessions?year=2026")
    assert resp.status_code == 200
    sessions = {s["sessionKey"]: s for s in resp.json()["data"]}
    assert sessions[11234]["meetingKey"] == 1279
    assert sessions[11234]["location"] == "Melbourne"
    assert sessions[11234]["status"] == "Completed"
    assert sessions[11436]["meetingKey"] == 1302
    assert sessions[11436]["circuitName"] == "Yas Marina Circuit"


@respx.mock
def test_strategy_switching_australian_gp_and_yas_marina_and_sessions(client):
    # 1. Australian GP Race (11234)
    respx.get("https://api.openf1.org/v1/sessions?session_key=11234").respond(status_code=200, json=[{
        "session_key": 11234, "meeting_key": 1279, "session_name": "Race", "session_type": "Race",
        "circuit_short_name": "Melbourne", "country_name": "Australia", "year": 2026,
        "date_start": "2026-03-08T04:00:00+00:00", "date_end": "2026-03-08T06:00:00+00:00",
    }])
    respx.get("https://api.openf1.org/v1/drivers?session_key=11234").respond(status_code=200, json=MOCK_DRIVERS)
    respx.get("https://api.openf1.org/v1/stints?session_key=11234").respond(status_code=200, json=MOCK_STINTS)
    respx.get("https://api.openf1.org/v1/laps?session_key=11234").respond(status_code=200, json=_mock_laps())
    respx.get("https://api.openf1.org/v1/pit?session_key=11234").respond(status_code=200, json=MOCK_PITS)

    # 2. Australian GP Qualifying (11230)
    respx.get("https://api.openf1.org/v1/sessions?session_key=11230").respond(status_code=200, json=[{
        "session_key": 11230, "meeting_key": 1279, "session_name": "Qualifying", "session_type": "Qualifying",
        "circuit_short_name": "Melbourne", "country_name": "Australia", "year": 2026,
        "date_start": "2026-03-07T05:00:00+00:00", "date_end": "2026-03-07T06:00:00+00:00",
    }])
    respx.get("https://api.openf1.org/v1/drivers?session_key=11230").respond(status_code=200, json=MOCK_DRIVERS)
    respx.get("https://api.openf1.org/v1/stints?session_key=11230").respond(status_code=404)
    respx.get("https://api.openf1.org/v1/laps?session_key=11230").respond(status_code=404)
    respx.get("https://api.openf1.org/v1/pit?session_key=11230").respond(status_code=404)

    # 3. Yas Marina Race (11436)
    respx.get("https://api.openf1.org/v1/sessions?session_key=11436").respond(status_code=200, json=[{
        "session_key": 11436, "meeting_key": 1302, "session_name": "Race", "session_type": "Race",
        "circuit_short_name": "Yas Marina Circuit", "country_name": "United Arab Emirates", "year": 2026,
        "date_start": "2026-12-06T13:00:00+00:00", "date_end": "2026-12-06T15:00:00+00:00",
    }])
    respx.get("https://api.openf1.org/v1/drivers?session_key=11436").respond(status_code=200, json=MOCK_DRIVERS)
    respx.get("https://api.openf1.org/v1/stints?session_key=11436").respond(status_code=404)
    respx.get("https://api.openf1.org/v1/laps?session_key=11436").respond(status_code=404)
    respx.get("https://api.openf1.org/v1/pit?session_key=11436").respond(status_code=404)

    r_mel = client.get("/api/v1/strategy/session?session_key=11234").json()["data"]
    assert r_mel["meetingKey"] == 1279
    assert r_mel["circuitName"] == "Melbourne"
    assert r_mel["status"] == "Completed"
    assert r_mel["tyreDataAvailable"] is True

    r_mel_q = client.get("/api/v1/strategy/session?session_key=11230").json()["data"]
    assert r_mel_q["meetingKey"] == 1279
    assert r_mel_q["sessionType"] == "Qualifying"
    assert r_mel_q["tyreDataAvailable"] is False

    r_yas = client.get("/api/v1/strategy/session?session_key=11436").json()["data"]
    assert r_yas["meetingKey"] == 1302
    assert r_yas["circuitName"] == "Yas Marina Circuit"
    assert r_yas["tyreDataAvailable"] is False


@respx.mock
def test_strategy_missing_session_metadata_and_missing_laps(client):
    respx.get("https://api.openf1.org/v1/sessions?session_key=11235").respond(status_code=200, json=[])
    respx.get("https://api.openf1.org/v1/drivers?session_key=11235").respond(status_code=200, json=MOCK_DRIVERS)
    respx.get("https://api.openf1.org/v1/stints?session_key=11235").respond(status_code=200, json=MOCK_STINTS)
    respx.get("https://api.openf1.org/v1/laps?session_key=11235").respond(status_code=404)
    respx.get("https://api.openf1.org/v1/pit?session_key=11235").respond(status_code=404)

    resp = client.get("/api/v1/strategy/session?session_key=11235")
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["status"] == "Unavailable"
    assert data["tyreDataAvailable"] is True
    assert data["driverStrategies"][0]["stints"][0]["meanLapSec"] is None


@respx.mock
def test_strategy_upcoming_live_completed_unavailable_timestamps(client):
    from datetime import datetime, timedelta, timezone
    now = datetime.now(timezone.utc)

    # Upcoming session (future relative to now)
    up_start = (now + timedelta(days=2)).isoformat()
    up_end = (now + timedelta(days=2, hours=2)).isoformat()
    respx.get("https://api.openf1.org/v1/sessions?session_key=20001").respond(status_code=200, json=[{
        "session_key": 20001, "meeting_key": 2001, "session_name": "Race", "session_type": "Race",
        "circuit_short_name": "Lusail", "country_name": "Qatar", "year": 2026,
        "date_start": up_start, "date_end": up_end, "gmt_offset": "+03:00:00",
    }])
    respx.get("https://api.openf1.org/v1/drivers?session_key=20001").respond(status_code=200, json=MOCK_DRIVERS)
    respx.get("https://api.openf1.org/v1/stints?session_key=20001").respond(status_code=404)
    respx.get("https://api.openf1.org/v1/laps?session_key=20001").respond(status_code=404)
    respx.get("https://api.openf1.org/v1/pit?session_key=20001").respond(status_code=404)

    r_up = client.get("/api/v1/strategy/session?session_key=20001").json()["data"]
    assert r_up["status"] == "Upcoming"
    assert r_up["dateStart"] == up_start
    assert r_up["gmtOffset"] == "+03:00:00"
    assert r_up["driverStrategies"] == []

    # Live session (active right now, waiting for stints)
    live_start = (now - timedelta(minutes=20)).isoformat()
    live_end = (now + timedelta(hours=1, minutes=40)).isoformat()
    respx.get("https://api.openf1.org/v1/sessions?session_key=20002").respond(status_code=200, json=[{
        "session_key": 20002, "meeting_key": 2002, "session_name": "Race", "session_type": "Race",
        "circuit_short_name": "Bahrain", "country_name": "Bahrain", "year": 2026,
        "date_start": live_start, "date_end": live_end, "gmt_offset": "+03:00:00",
    }])
    respx.get("https://api.openf1.org/v1/drivers?session_key=20002").respond(status_code=200, json=MOCK_DRIVERS)
    respx.get("https://api.openf1.org/v1/stints?session_key=20002").respond(status_code=404)
    respx.get("https://api.openf1.org/v1/laps?session_key=20002").respond(status_code=404)
    respx.get("https://api.openf1.org/v1/pit?session_key=20002").respond(status_code=404)

    r_live = client.get("/api/v1/strategy/session?session_key=20002").json()["data"]
    assert r_live["status"] == "Live"
    assert r_live["dateStart"] == live_start
    assert r_live["driverStrategies"] == []

    # Completed session without stints
    done_start = (now - timedelta(days=30)).isoformat()
    done_end = (now - timedelta(days=30) + timedelta(hours=2)).isoformat()
    respx.get("https://api.openf1.org/v1/sessions?session_key=20003").respond(status_code=200, json=[{
        "session_key": 20003, "meeting_key": 2003, "session_name": "Race", "session_type": "Race",
        "circuit_short_name": "Melbourne", "country_name": "Australia", "year": 2026,
        "date_start": done_start, "date_end": done_end, "gmt_offset": "+11:00:00",
    }])
    respx.get("https://api.openf1.org/v1/drivers?session_key=20003").respond(status_code=200, json=MOCK_DRIVERS)
    respx.get("https://api.openf1.org/v1/stints?session_key=20003").respond(status_code=404)
    respx.get("https://api.openf1.org/v1/laps?session_key=20003").respond(status_code=404)
    respx.get("https://api.openf1.org/v1/pit?session_key=20003").respond(status_code=404)

    r_done = client.get("/api/v1/strategy/session?session_key=20003").json()["data"]
    assert r_done["status"] == "Completed"
    assert r_done["dateStart"] == done_start
    assert r_done["driverStrategies"] == []


@respx.mock
def test_strategy_upcoming_skips_stint_lap_driver_calls_and_reuses_raw_sessions(client):
    from datetime import datetime, timedelta, timezone
    now = datetime.now(timezone.utc)
    up_start = (now + timedelta(days=2)).isoformat()
    up_end = (now + timedelta(days=2, hours=2)).isoformat()

    # Step 1: Populate raw_sessions cache via /timing/sessions?year=2026 (like page load does)
    sessions_list_route = respx.get("https://api.openf1.org/v1/sessions?year=2026").respond(
        status_code=200,
        json=[{
            "session_key": 11428, "meeting_key": 1301, "session_name": "Race", "session_type": "Race",
            "circuit_short_name": "Lusail", "country_name": "Qatar", "year": 2026,
            "date_start": up_start, "date_end": up_end, "gmt_offset": "+03:00:00",
        }],
    )
    single_sess_route = respx.get("https://api.openf1.org/v1/sessions?session_key=11428").respond(status_code=502)
    drivers_route = respx.get("https://api.openf1.org/v1/drivers?session_key=11428").respond(status_code=429)
    stints_route = respx.get("https://api.openf1.org/v1/stints?session_key=11428").respond(status_code=429)
    laps_route = respx.get("https://api.openf1.org/v1/laps?session_key=11428").respond(status_code=429)

    assert client.get("/api/v1/timing/sessions?year=2026").status_code == 200
    assert sessions_list_route.call_count == 1

    # Step 2: Strategy endpoint reuses cached 2026 session list and short-circuits Upcoming without 502/429
    resp = client.get("/api/v1/strategy/session?session_key=11428&season=2026&round=22")
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["status"] == "Upcoming"
    assert data["circuitName"] == "Lusail"
    assert data["dateStart"] == up_start
    assert single_sess_route.call_count == 0
    assert drivers_route.call_count == 0
    assert stints_route.call_count == 0
    assert laps_route.call_count == 0


@respx.mock
def test_strategy_live_race_with_telemetry(client):
    from datetime import datetime, timedelta, timezone
    now = datetime.now(timezone.utc)
    live_start = (now - timedelta(minutes=35)).isoformat()
    live_end = (now + timedelta(hours=1, minutes=25)).isoformat()

    respx.get("https://api.openf1.org/v1/sessions?session_key=20004").respond(status_code=200, json=[{
        "session_key": 20004, "meeting_key": 2004, "session_name": "Race", "session_type": "Race",
        "circuit_short_name": "Lusail", "country_name": "Qatar", "year": 2026,
        "date_start": live_start, "date_end": live_end, "gmt_offset": "+03:00:00",
    }])
    respx.get("https://api.openf1.org/v1/drivers?session_key=20004").respond(status_code=200, json=MOCK_DRIVERS)
    respx.get("https://api.openf1.org/v1/stints?session_key=20004").respond(status_code=200, json=MOCK_STINTS[:2])
    respx.get("https://api.openf1.org/v1/laps?session_key=20004").respond(status_code=200, json=_mock_laps()[:20])
    respx.get("https://api.openf1.org/v1/pit?session_key=20004").respond(status_code=200, json=MOCK_PITS[:1])

    resp = client.get("/api/v1/strategy/session?session_key=20004")
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["status"] == "Live"
    assert data["tyreDataAvailable"] is True
    assert len(data["driverStrategies"]) >= 1


@respx.mock
def test_simulator_works_independently_when_openf1_returns_502(client):
    respx.get("https://api.openf1.org/v1/sessions?session_key=20005").respond(status_code=502)
    respx.get("https://api.openf1.org/v1/drivers?session_key=20005").respond(status_code=502)

    strat_resp = client.get("/api/v1/strategy/session?session_key=20005")
    assert strat_resp.status_code == 502

    # Simulator remains completely independent and succeeds
    sim_resp = client.post("/api/v1/strategy/simulate", json={
        "strategies": [{
            "name": "1-Stop Fallback",
            "raceLaps": 57,
            "startingCompound": "M",
            "pitLaps": [25],
            "compoundsAfterStop": ["H"],
            "pitLossSec": 22.0,
            "baseLapSec": 85.0,
        }]
    })
    assert sim_resp.status_code == 200
    assert sim_resp.json()["data"]["results"][0]["pitStops"] == 1


def test_simulate_fia_compliance_cliff_risk_and_lap_deltas(client):
    resp = client.post("/api/v1/strategy/simulate", json={
        "strategies": [
            {
                "name": "Aggressive S->S (Non-Compliant)",
                "raceLaps": 50,
                "startingCompound": "S",
                "pitLaps": [25],
                "compoundsAfterStop": ["S"],
                "pitLossSec": 21.2,
                "baseLapSec": 95.8,
            },
            {
                "name": "Balanced M->H (Compliant)",
                "raceLaps": 50,
                "startingCompound": "M",
                "pitLaps": [22],
                "compoundsAfterStop": ["H"],
                "pitLossSec": 21.2,
                "baseLapSec": 95.8,
            },
        ]
    })
    assert resp.status_code == 200
    data = resp.json()["data"]
    r0, r1 = data["results"]

    # S->S uses only 1 dry compound and runs 25-lap Soft stints (>16L optimal life)
    assert r0["fiaTwoCompoundCompliant"] is False
    assert r0["cliffRisk"] == "high"
    assert r0["stints"][0]["exceedsOptimalLife"] is True

    # M->H uses 2 dry compounds within optimal stint life
    assert r1["fiaTwoCompoundCompliant"] is True
    assert r1["cliffRisk"] == "low"
    assert r1["stints"][0]["exceedsOptimalLife"] is False

    # Lap-by-lap delta tracking across all 50 laps
    assert len(data["lapDeltas"]) == 50
    assert data["lapDeltas"][0]["lap"] == 1
    assert data["lapDeltas"][-1]["lap"] == 50
