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
