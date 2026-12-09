"""
Tests for Drivers endpoints (results and race lap performance).
"""
import pytest
import respx

MOCK_DRIVER_RESULTS = {
    "MRData": {
        "RaceTable": {
            "Races": [
                {
                    "season": "2024",
                    "round": "1",
                    "raceName": "Bahrain Grand Prix",
                    "Circuit": {
                        "circuitName": "Bahrain International Circuit",
                        "Location": {"country": "Bahrain"},
                    },
                    "Results": [
                        {
                            "number": "1",
                            "position": "1",
                            "positionText": "1",
                            "points": "26",
                            "grid": "1",
                            "status": "Finished",
                            "FastestLap": {
                                "rank": "1",
                                "Time": {"time": "1:32.608"},
                            },
                        }
                    ],
                }
            ]
        }
    }
}


@respx.mock
def test_driver_results_success(client):
    respx.get("https://api.jolpi.ca/ergast/f1/2024/drivers/VER/results.json").respond(
        status_code=200, json=MOCK_DRIVER_RESULTS
    )

    resp = client.get("/api/v1/drivers/VER/results?season=2024")
    assert resp.status_code == 200
    body = resp.json()

    results = body["data"]
    assert len(results) == 1
    assert results[0]["round"] == 1
    assert results[0]["position"] == 1
    assert results[0]["points"] == 26.0
    assert results[0]["fastestLap"] == "1:32.608"


@respx.mock
def test_driver_results_slug_mapping(client):
    # Jolpica uses driverId slugs like 'max_verstappen' for VER
    respx.get("https://api.jolpi.ca/ergast/f1/2024/drivers/max_verstappen/results.json").respond(
        status_code=200, json=MOCK_DRIVER_RESULTS
    )

    resp = client.get("/api/v1/drivers/VER/results?season=2024")
    assert resp.status_code == 200
    body = resp.json()

    results = body["data"]
    assert len(results) == 1
    assert results[0]["round"] == 1
    assert results[0]["position"] == 1


@respx.mock
def test_driver_race_with_session(client):
    # Mock OpenF1 /drivers, /laps, /stints, /sessions (Completed session)
    respx.get(url__startswith="https://api.openf1.org/v1/sessions").respond(
        status_code=200,
        json=[{
            "session_key": 9158,
            "session_name": "Race",
            "date_start": "2024-03-02T15:00:00Z",
            "date_end": "2024-03-02T17:00:00Z",
        }],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/drivers").respond(
        status_code=200,
        json=[{"driver_number": 1, "name_acronym": "VER", "full_name": "Max Verstappen"}],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/laps").respond(
        status_code=200,
        json=[
            {"lap_number": 1, "lap_duration": 93.456, "is_pit_out_lap": False, "is_pit_in_lap": False, "compound": "MEDIUM"},
            {"lap_number": 2, "lap_duration": 92.890, "is_pit_out_lap": False, "is_pit_in_lap": False, "compound": "MEDIUM"},
        ],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/stints").respond(
        status_code=200,
        json=[{"stint_number": 1, "lap_start": 1, "lap_end": 20, "compound": "MEDIUM"}],
    )

    resp = client.get("/api/v1/drivers/VER/race?session=9158")
    assert resp.status_code == 200
    body = resp.json()

    data = body["data"]
    assert data["code"] == "VER"
    assert len(data["laps"]) == 2
    assert len(data["stints"]) == 1
    # Numeric float seconds as required by API contract
    assert isinstance(data["fastestLap"], float)
    assert data["fastestLap"] == 92.89
    assert isinstance(data["averageLap"], float)
    assert data["averageLap"] == 93.173
    assert isinstance(data["laps"][0]["time"], float)
    assert data["laps"][0]["time"] == 93.456
    # Pace Coefficient of Variation (CV%): (std_dev / mean) * 100
    assert isinstance(data["consistency"], float)
    assert data["consistency"] == 0.3


@respx.mock
def test_driver_race_driver_not_in_session(client):
    respx.get(url__startswith="https://api.openf1.org/v1/drivers").respond(
        status_code=200, json=[]
    )
    resp = client.get("/api/v1/drivers/UNKNOWN/race?session=9158")
    assert resp.status_code == 404


@respx.mock
def test_driver_race_partial_failure(client):
    # Mock /sessions as Completed session so that only stints is the failed upstream source
    respx.get(url__startswith="https://api.openf1.org/v1/sessions").respond(
        status_code=200,
        json=[{
            "session_key": 9158,
            "session_name": "Race",
            "date_start": "2024-03-02T15:00:00Z",
            "date_end": "2024-03-02T17:00:00Z",
        }],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/drivers").respond(
        status_code=200,
        json=[{"driver_number": 4, "name_acronym": "NOR", "full_name": "Lando Norris"}],
    )
    # Laps succeed with sector 1 and sector 2 present, but sector 3 missing
    respx.get(url__startswith="https://api.openf1.org/v1/laps").respond(
        status_code=200,
        json=[
            {
                "lap_number": 1,
                "lap_duration": 88.5,
                "duration_sector_1": 28.5,
                "duration_sector_2": 30.0,
                "duration_sector_3": None,
                "is_pit_out_lap": False,
                "is_pit_in_lap": False,
            }
        ],
    )
    # Stints fail with 500 error
    respx.get(url__startswith="https://api.openf1.org/v1/stints").respond(
        status_code=500
    )

    resp = client.get("/api/v1/drivers/NOR/race?session=9158")
    assert resp.status_code == 200
    body = resp.json()
    assert body["data"]["code"] == "NOR"
    assert len(body["data"]["laps"]) == 1
    # Sector averages computed independently: S1 and S2 present, S3 is None
    assert body["data"]["sectorAverages"] == [28.5, 30.0, None]
    # Meta note surfaces partial telemetry failure
    assert body["meta"]["note"] is not None
    assert "Partial telemetry available" in body["meta"]["note"]
    assert "stints" in body["meta"]["note"]


def test_driver_race_invalid_season(client):
    resp = client.get("/api/v1/drivers/VER/race?season=invalid_season")
    assert resp.status_code == 400


# ===========================================================================
# Cache classification tests (Requirement 1)
# ===========================================================================
from datetime import datetime, timezone, timedelta
from unittest.mock import patch
from cache import cache
from config import get_settings


@respx.mock
def test_driver_race_cache_live_session(client):
    """1. Successful Live session -> 8-second cache (ttl_timing_live)."""
    now = datetime.now(timezone.utc)
    start_str = (now - timedelta(minutes=30)).isoformat()
    end_str = (now + timedelta(minutes=60)).isoformat()

    respx.get(url__startswith="https://api.openf1.org/v1/sessions").respond(
        status_code=200,
        json=[{"session_key": 9901, "date_start": start_str, "date_end": end_str}],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/drivers").respond(
        status_code=200,
        json=[{"driver_number": 1, "name_acronym": "VER", "full_name": "Max Verstappen"}],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/laps").respond(
        status_code=200,
        json=[{"lap_number": 1, "lap_duration": 92.0, "is_pit_out_lap": False, "is_pit_in_lap": False}],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/stints").respond(
        status_code=200, json=[{"stint_number": 1, "lap_start": 1, "lap_end": 10, "compound": "MEDIUM"}],
    )

    with patch.object(cache, "set", wraps=cache.set) as mock_cache_set:
        resp = client.get("/api/v1/drivers/VER/race?session=9901")
        assert resp.status_code == 200
        assert mock_cache_set.called
        ttl_arg = mock_cache_set.call_args[0][2]
        assert ttl_arg == get_settings().ttl_timing_live
        assert ttl_arg == 8


@respx.mock
def test_driver_race_cache_completed_session(client):
    """2. Completed session -> historical cache TTL (ttl_results, 3600s)."""
    now = datetime.now(timezone.utc)
    start_str = (now - timedelta(hours=5)).isoformat()
    end_str = (now - timedelta(hours=3)).isoformat()

    respx.get(url__startswith="https://api.openf1.org/v1/sessions").respond(
        status_code=200,
        json=[{"session_key": 9902, "date_start": start_str, "date_end": end_str}],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/drivers").respond(
        status_code=200,
        json=[{"driver_number": 1, "name_acronym": "VER", "full_name": "Max Verstappen"}],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/laps").respond(
        status_code=200,
        json=[{"lap_number": 1, "lap_duration": 92.0, "is_pit_out_lap": False, "is_pit_in_lap": False}],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/stints").respond(
        status_code=200, json=[{"stint_number": 1, "lap_start": 1, "lap_end": 10, "compound": "MEDIUM"}],
    )

    with patch.object(cache, "set", wraps=cache.set) as mock_cache_set:
        resp = client.get("/api/v1/drivers/VER/race?session=9902")
        assert resp.status_code == 200
        assert mock_cache_set.called
        ttl_arg = mock_cache_set.call_args[0][2]
        assert ttl_arg == get_settings().ttl_results
        assert ttl_arg == 3600


@respx.mock
def test_driver_race_cache_session_failure(client):
    """3. Session-information request failure -> 8-second cache and partial-data warning."""
    respx.get(url__startswith="https://api.openf1.org/v1/sessions").respond(
        status_code=500
    )
    respx.get(url__startswith="https://api.openf1.org/v1/drivers").respond(
        status_code=200,
        json=[{"driver_number": 1, "name_acronym": "VER", "full_name": "Max Verstappen"}],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/laps").respond(
        status_code=200,
        json=[{"lap_number": 1, "lap_duration": 92.0, "is_pit_out_lap": False, "is_pit_in_lap": False}],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/stints").respond(
        status_code=200, json=[{"stint_number": 1, "lap_start": 1, "lap_end": 10, "compound": "MEDIUM"}],
    )

    with patch.object(cache, "set", wraps=cache.set) as mock_cache_set:
        resp = client.get("/api/v1/drivers/VER/race?session=9903")
        assert resp.status_code == 200
        body = resp.json()
        # Failed sources note must include "sessions"
        assert body["meta"]["note"] is not None
        assert "sessions" in body["meta"]["note"]
        assert mock_cache_set.called
        ttl_arg = mock_cache_set.call_args[0][2]
        assert ttl_arg == get_settings().ttl_timing_live
        assert ttl_arg == 8


@respx.mock
def test_driver_race_cache_missing_session_metadata(client):
    """4. Missing session metadata -> conservative short cache (8 seconds)."""
    # Empty sessions list or missing date timestamps
    respx.get(url__startswith="https://api.openf1.org/v1/sessions").respond(
        status_code=200, json=[]
    )
    respx.get(url__startswith="https://api.openf1.org/v1/drivers").respond(
        status_code=200,
        json=[{"driver_number": 1, "name_acronym": "VER", "full_name": "Max Verstappen"}],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/laps").respond(
        status_code=200,
        json=[{"lap_number": 1, "lap_duration": 92.0, "is_pit_out_lap": False, "is_pit_in_lap": False}],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/stints").respond(
        status_code=200, json=[{"stint_number": 1, "lap_start": 1, "lap_end": 10, "compound": "MEDIUM"}],
    )

    with patch.object(cache, "set", wraps=cache.set) as mock_cache_set:
        resp = client.get("/api/v1/drivers/VER/race?session=9904")
        assert resp.status_code == 200
        assert mock_cache_set.called
        ttl_arg = mock_cache_set.call_args[0][2]
        assert ttl_arg == get_settings().ttl_timing_live
        assert ttl_arg == 8


@respx.mock
def test_driver_results_dnf_unclassified_and_zero_grid_and_zero_points(client):
    respx.get("https://api.jolpi.ca/ergast/f1/2025/drivers/hulkenberg/results.json").respond(
        status_code=200,
        json={
            "MRData": {
                "RaceTable": {
                    "Races": [
                        {
                            "round": "1",
                            "raceName": "Australian Grand Prix",
                            "Circuit": {"circuitName": "Albert Park", "Location": {"country": "Australia"}},
                            "Results": [
                                {
                                    "grid": "0",  # Pit lane start in Jolpica -> must become None
                                    "position": "15",
                                    "positionText": "R",  # Retired / DNF -> position must be None
                                    "points": "0",
                                    "status": "Engine",
                                }
                            ],
                        },
                        {
                            "round": "2",
                            "raceName": "Chinese Grand Prix",
                            "Circuit": {"circuitName": "Shanghai", "Location": {"country": "China"}},
                            "Results": [
                                {
                                    "grid": "12",
                                    "position": "11",
                                    "positionText": "11",
                                    "points": "0",
                                    "status": "Finished",
                                }
                            ],
                        },
                    ]
                }
            }
        },
    )

    resp = client.get("/api/v1/drivers/HUL/results?season=2025")
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert len(data) == 2

    # Round 1: pit lane grid="0" -> None, DNF positionText="R" -> position None, points 0.0
    assert data[0]["grid"] is None
    assert data[0]["position"] is None
    assert data[0]["positionText"] == "R"
    assert data[0]["points"] == 0.0

    # Round 2: valid grid 12, classified P11, 0 points
    assert data[1]["grid"] == 12
    assert data[1]["position"] == 11
    assert data[1]["points"] == 0.0


@respx.mock
def test_driver_race_season_prefers_completed_over_upcoming_and_computes_metrics(client):
    # Newest session is Upcoming Abu Dhabi; second is Completed Qatar -> must select Completed Qatar
    respx.get("https://api.openf1.org/v1/sessions?year=2026").respond(
        status_code=200,
        json=[
            {
                "session_key": 11436,
                "session_name": "Race",
                "session_type": "Race",
                "circuit_short_name": "Yas Marina",
                "country_name": "United Arab Emirates",
                "year": 2026,
                "date_start": "2099-12-06T13:00:00Z",
                "date_end": "2099-12-06T15:00:00Z",
            },
            {
                "session_key": 11428,
                "session_name": "Race",
                "session_type": "Race",
                "circuit_short_name": "Lusail",
                "country_name": "Qatar",
                "year": 2026,
                "date_start": "2026-11-29T16:00:00Z",
                "date_end": "2026-11-29T18:00:00Z",
            },
        ],
    )
    respx.get("https://api.openf1.org/v1/sessions?session_key=11428").respond(
        status_code=200,
        json=[{
            "session_key": 11428,
            "session_name": "Race",
            "session_type": "Race",
            "date_start": "2026-11-29T16:00:00Z",
            "date_end": "2026-11-29T18:00:00Z",
        }],
    )
    respx.get("https://api.openf1.org/v1/drivers?session_key=11428").respond(
        status_code=200,
        json=[{"driver_number": 12, "name_acronym": "ANT", "full_name": "Andrea Kimi Antonelli"}],
    )
    respx.get("https://api.openf1.org/v1/laps?session_key=11428&driver_number=12").respond(
        status_code=200,
        json=[
            {"lap_number": 1, "lap_duration": 86.0, "is_pit_out_lap": False, "is_pit_in_lap": False, "compound": "MEDIUM"},
            {"lap_number": 2, "lap_duration": 85.0, "is_pit_out_lap": False, "is_pit_in_lap": False, "compound": "MEDIUM"},
            {"lap_number": 3, "lap_duration": 84.0, "is_pit_out_lap": False, "is_pit_in_lap": False, "compound": "MEDIUM"},
        ],
    )
    respx.get("https://api.openf1.org/v1/stints?session_key=11428&driver_number=12").respond(
        status_code=200,
        json=[{"stint_number": 1, "lap_start": 1, "lap_end": 3, "compound": "MEDIUM"}],
    )

    resp = client.get("/api/v1/drivers/ANT/race?season=2026")
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["code"] == "ANT"
    assert len(data["laps"]) == 3
    assert data["averageLap"] == 85.0
    assert data["fastestLap"] == 84.0
    # Population std dev of [86, 85, 84] = sqrt(2/3) = 0.8165; CV% = (0.8165 / 85) * 100 = 0.96
    assert data["consistency"] == 0.96
    # 1 stint -> 0 pit stops
    assert len(data["stints"]) == 1


@respx.mock
def test_driver_race_429_and_502_error_handling(client):
    from unittest.mock import patch, AsyncMock

    respx.get("https://api.openf1.org/v1/sessions?year=2026").respond(status_code=502)
    resp_502 = client.get("/api/v1/drivers/ANT/race?season=2026")
    assert resp_502.status_code == 502

    respx.get("https://api.openf1.org/v1/sessions?year=2025").respond(status_code=429)
    with patch("services.openf1.asyncio.sleep", new_callable=AsyncMock):
        resp_429 = client.get("/api/v1/drivers/ANT/race?season=2025")
    assert resp_429.status_code == 502
    assert "429" in resp_429.json()["detail"]
