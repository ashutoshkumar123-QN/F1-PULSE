"""
Tests for Calendar and Next Race endpoints.
"""
import pytest
import respx

MOCK_SCHEDULE = {
    "MRData": {
        "RaceTable": {
            "Races": [
                {
                    "season": "2024",
                    "round": "1",
                    "raceName": "Bahrain Grand Prix",
                    "Circuit": {
                        "circuitId": "bahrain",
                        "circuitName": "Bahrain International Circuit",
                        "Location": {"locality": "Sakhir", "country": "Bahrain", "lat": "26.0325", "long": "50.5106"},
                    },
                    "date": "2024-03-02",
                    "time": "15:00:00Z",
                },
                {
                    "season": "2024",
                    "round": "2",
                    "raceName": "Saudi Arabian Grand Prix",
                    "Circuit": {
                        "circuitId": "jeddah",
                        "circuitName": "Jeddah Corniche Circuit",
                        "Location": {"locality": "Jeddah", "country": "Saudi Arabia", "lat": "21.6319", "long": "39.1044"},
                    },
                    "date": "2024-03-09",
                    "time": "17:00:00Z",
                },
            ]
        }
    }
}

MOCK_NEXT_RACE = {
    "MRData": {
        "RaceTable": {
            "Races": [
                {
                    "season": "2024",
                    "round": "24",
                    "raceName": "Abu Dhabi Grand Prix",
                    "Circuit": {
                        "circuitId": "yas_marina",
                        "circuitName": "Yas Marina Circuit",
                        "Location": {"locality": "Abu Dhabi", "country": "UAE", "lat": "24.4672", "long": "54.6031"},
                    },
                    "date": "2024-12-08",
                    "time": "13:00:00Z",
                    "FirstPractice": {"date": "2024-12-06", "time": "09:30:00Z"},
                    "Qualifying": {"date": "2024-12-07", "time": "14:00:00Z"},
                }
            ]
        }
    }
}


@respx.mock
def test_calendar_success(client):
    respx.get("https://api.jolpi.ca/ergast/f1/2024.json").respond(
        status_code=200, json=MOCK_SCHEDULE
    )

    resp = client.get("/api/v1/calendar?season=2024")
    assert resp.status_code == 200
    body = resp.json()

    assert body["meta"]["source"] == "backend"
    races = body["data"]
    assert len(races) == 2
    assert races[0]["round"] == 1
    assert races[0]["country"] == "Bahrain"


@respx.mock
def test_next_race_success(client):
    respx.get("https://api.jolpi.ca/ergast/f1/2024/next.json").respond(
        status_code=200, json=MOCK_NEXT_RACE
    )

    resp = client.get("/api/v1/races/next?season=2024")
    assert resp.status_code == 200
    body = resp.json()

    data = body["data"]
    assert data["round"] == 24
    assert data["name"] == "Abu Dhabi Grand Prix"
    assert len(data["sessions"]) >= 2
    assert data["timezone"] == "Asia/Dubai"


@respx.mock
def test_calendar_2027_official_schedule(client):
    # Provider returns 404 for 2027; official 2027 dataset remains source of truth
    respx.get("https://api.jolpi.ca/ergast/f1/2027.json").respond(status_code=404)

    resp = client.get("/api/v1/calendar?season=2027")
    assert resp.status_code == 200
    races = resp.json()["data"]

    assert len(races) == 24
    assert [r["round"] for r in races] == list(range(1, 25))
    assert races[0]["name"] == "Bahrain Grand Prix"
    assert races[0]["weekendStart"] == "2027-03-12"
    assert races[0]["weekendEnd"] == "2027-03-14"
    assert races[0]["date"] == "2027-03-14"
    assert races[0]["timezone"] == "Asia/Bahrain"
    assert races[-1]["name"] == "Abu Dhabi Grand Prix"
    assert races[-1]["date"] == "2027-12-12"

    sprint_rounds = [r["round"] for r in races if r["sprint"]]
    assert len(sprint_rounds) == 10
    assert sprint_rounds == [1, 3, 4, 7, 8, 10, 14, 21, 23, 24]
    assert all(r["status"] in ("next", "upcoming") for r in races)


def test_preseason_testing_2027_separate_event(client):
    resp = client.get("/api/v1/calendar/testing?season=2027")
    assert resp.status_code == 200
    testing = resp.json()["data"]

    assert testing["round"] == 0
    assert testing["eventType"] == "testing"
    assert testing["country"] == "Bahrain"
    assert testing["weekendStart"] == "2027-02-24"
    assert testing["weekendEnd"] == "2027-02-27"


@respx.mock
def test_next_race_2027_bahrain_gp(client):
    respx.get("https://api.jolpi.ca/ergast/f1/2027/next.json").respond(status_code=404)

    resp = client.get("/api/v1/races/next?season=2027")
    assert resp.status_code == 200
    data = resp.json()["data"]

    assert data["round"] == 1
    assert data["name"] == "Bahrain Grand Prix"
    assert data["timezone"] == "Asia/Bahrain"
    assert data["sprint"] is True
    assert data["status"] == "upcoming"
    assert data["raceDate"] == "2027-03-14T15:00:00Z"


@respx.mock
def test_season_2027_summary_and_empty_standings(client):
    respx.get("https://api.jolpi.ca/ergast/f1/2027/driverStandings.json").respond(status_code=404)
    respx.get("https://api.jolpi.ca/ergast/f1/2027/constructorStandings.json").respond(status_code=404)

    sum_resp = client.get("/api/v1/seasons/2027/summary")
    assert sum_resp.status_code == 200
    s = sum_resp.json()["data"]
    assert s["season"] == 2027
    assert s["totalRaces"] == 24
    assert s["completedRaces"] == 0
    assert s["drivers"] == 0
    assert s["constructors"] == 0

    drv_resp = client.get("/api/v1/standings/drivers?season=2027")
    assert drv_resp.status_code == 200
    assert drv_resp.json()["data"] == []

    con_resp = client.get("/api/v1/standings/constructors?season=2027")
    assert con_resp.status_code == 200
    assert con_resp.json()["data"] == []
