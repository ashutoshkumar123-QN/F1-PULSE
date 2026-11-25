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
def test_driver_race_with_session(client):
    # Mock OpenF1 /drivers, /laps, /stints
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
