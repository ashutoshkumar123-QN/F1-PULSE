"""
Tests for Standings and Season Summary endpoints.
"""
import pytest
import respx

MOCK_DRIVER_STANDINGS = {
    "MRData": {
        "StandingsTable": {
            "StandingsLists": [
                {
                    "DriverStandings": [
                        {
                            "position": "1",
                            "points": "429",
                            "wins": "9",
                            "Driver": {
                                "driverId": "max_verstappen",
                                "code": "VER",
                                "permanentNumber": "1",
                                "givenName": "Max",
                                "familyName": "Verstappen",
                                "nationality": "Dutch",
                            },
                            "Constructors": [{"constructorId": "red_bull", "name": "Red Bull"}],
                        },
                        {
                            "position": "2",
                            "points": "366",
                            "wins": "3",
                            "Driver": {
                                "driverId": "norris",
                                "code": "NOR",
                                "permanentNumber": "4",
                                "givenName": "Lando",
                                "familyName": "Norris",
                                "nationality": "British",
                            },
                            "Constructors": [{"constructorId": "mclaren", "name": "McLaren"}],
                        },
                    ]
                }
            ]
        }
    }
}

MOCK_CONSTRUCTOR_STANDINGS = {
    "MRData": {
        "StandingsTable": {
            "StandingsLists": [
                {
                    "ConstructorStandings": [
                        {
                            "position": "1",
                            "points": "666",
                            "wins": "5",
                            "Constructor": {
                                "constructorId": "mclaren",
                                "name": "McLaren",
                            },
                        },
                        {
                            "position": "2",
                            "points": "652",
                            "wins": "5",
                            "Constructor": {
                                "constructorId": "ferrari",
                                "name": "Ferrari",
                            },
                        },
                    ]
                }
            ]
        }
    }
}


@respx.mock
def test_driver_standings_success(client):
    respx.get("https://api.jolpi.ca/ergast/f1/2024/driverStandings.json").respond(
        status_code=200, json=MOCK_DRIVER_STANDINGS
    )

    resp = client.get("/api/v1/standings/drivers?season=2024")
    assert resp.status_code == 200
    body = resp.json()

    assert body["meta"]["source"] == "backend"
    drivers = body["data"]
    assert len(drivers) == 2
    assert drivers[0]["code"] == "VER"
    assert drivers[0]["teamId"] == "red_bull"
    assert drivers[0]["points"] == 429.0
    assert drivers[1]["code"] == "NOR"
    assert drivers[1]["teamId"] == "mclaren"


@respx.mock
def test_constructor_standings_success(client):
    respx.get("https://api.jolpi.ca/ergast/f1/2024/constructorStandings.json").respond(
        status_code=200, json=MOCK_CONSTRUCTOR_STANDINGS
    )

    resp = client.get("/api/v1/standings/constructors?season=2024")
    assert resp.status_code == 200
    body = resp.json()

    teams = body["data"]
    assert len(teams) == 2
    assert teams[0]["id"] == "mclaren"
    assert teams[0]["points"] == 666.0
    assert teams[0]["short"] == "MCL"


@respx.mock
def test_standings_provider_error(client):
    respx.get("https://api.jolpi.ca/ergast/f1/2024/driverStandings.json").respond(
        status_code=500
    )

    resp = client.get("/api/v1/standings/drivers?season=2024")
    assert resp.status_code == 502
