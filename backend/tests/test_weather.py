"""
Tests for Weather endpoint (forecast, historical archive, far-future horizon, OpenF1 enrichment, errors, caching).
"""
from datetime import datetime, timedelta, timezone
import httpx
import pytest
import respx

MOCK_METEO = {
    "current": {
        "temperature_2m": 27.4,
        "relative_humidity_2m": 42.0,
        "wind_speed_10m": 12.3,
        "wind_direction_10m": 180.0,
        "precipitation": 0.0,
        "weather_code": 0,
    },
    "hourly": {
        "time": ["2024-11-25T12:00", "2024-11-25T13:00"],
        "temperature_2m": [27.4, 28.1],
        "relative_humidity_2m": [42.0, 40.0],
        "precipitation_probability": [0, 5],
        "precipitation": [0.0, 0.0],
        "weather_code": [0, 1],
        "wind_speed_10m": [12.3, 11.8],
        "wind_direction_10m": [180.0, 185.0],
    },
}

MOCK_ARCHIVE = {
    "hourly": {
        "time": ["2024-07-21T13:00", "2024-07-21T14:00", "2024-07-21T15:00"],
        "temperature_2m": [28.0, 29.2, 28.8],
        "relative_humidity_2m": [44.0, 41.0, 43.0],
        "precipitation": [0.0, 0.2, 0.0],
        "weather_code": [1, 51, 2],
        "wind_speed_10m": [10.0, 11.5, 9.8],
        "wind_direction_10m": [210.0, 215.0, 220.0],
    }
}


@respx.mock
def test_weather_success(client):
    route = respx.get("https://api.open-meteo.com/v1/forecast").respond(
        status_code=200, json=MOCK_METEO
    )

    resp = client.get("/api/v1/weather?latitude=26.0325&longitude=50.5106")
    assert resp.status_code == 200
    body = resp.json()

    data = body["data"]
    assert "now" in data
    assert "forecast" in data
    assert data["now"]["airTemp"] == 27
    assert data["now"]["trackTemp"] is None
    assert data["now"]["condition"] == "Dry"
    assert len(data["forecast"]["hours"]) == 2
    assert body["meta"]["source"] == "open-meteo"

    # Second call should use cache (still 1 upstream call)
    resp2 = client.get("/api/v1/weather?latitude=26.0325&longitude=50.5106")
    assert resp2.status_code == 200
    assert route.call_count == 1


@respx.mock
def test_weather_historical_archive_and_cache(client):
    archive_route = respx.get("https://archive-api.open-meteo.com/v1/archive").respond(
        status_code=200, json=MOCK_ARCHIVE
    )

    resp = client.get("/api/v1/weather?latitude=47.5789&longitude=19.2486&date=2024-07-21")
    assert resp.status_code == 200
    body = resp.json()
    data = body["data"]

    assert data["mode"] == "historical"
    assert data["eventDate"] == "2024-07-21"
    assert data["forecastAvailable"] is True
    assert data["now"]["airTemp"] == 29
    assert data["now"]["trackTemp"] is None  # Open-Meteo never claims track temp
    assert data["now"]["rainProbability"] is None
    assert data["now"]["rainfall"] == 0.2
    assert data["now"]["condition"] == "Rain"
    assert len(data["forecast"]["hours"]) == 3

    # Verify cached
    resp2 = client.get("/api/v1/weather?latitude=47.5789&longitude=19.2486&date=2024-07-21")
    assert resp2.status_code == 200
    assert archive_route.call_count == 1


@respx.mock
def test_weather_upcoming_forecast_window(client):
    upcoming_date = (datetime.now(timezone.utc).date() + timedelta(days=5)).isoformat()
    forecast_payload = {
        "hourly": {
            "time": [f"{upcoming_date}T13:00", f"{upcoming_date}T14:00"],
            "temperature_2m": [23.1, 24.4],
            "relative_humidity_2m": [55.0, 52.0],
            "precipitation_probability": [20, 35],
            "precipitation": [0.0, 0.4],
            "weather_code": [2, 61],
            "wind_speed_10m": [14.0, 16.2],
            "wind_direction_10m": [270.0, 275.0],
        }
    }
    respx.get("https://api.open-meteo.com/v1/forecast").respond(status_code=200, json=forecast_payload)

    resp = client.get(f"/api/v1/weather?latitude=52.0786&longitude=-1.0169&date={upcoming_date}")
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["mode"] == "forecast"
    assert data["forecastAvailable"] is True
    assert data["now"]["airTemp"] == 24
    assert data["now"]["rainProbability"] == 35
    assert data["now"]["trackTemp"] is None


@respx.mock
def test_weather_far_future_beyond_forecast_horizon(client):
    far_date = (datetime.now(timezone.utc).date() + timedelta(days=45)).isoformat()
    respx.get("https://api.open-meteo.com/v1/forecast").respond(status_code=200, json=MOCK_METEO)

    resp = client.get(f"/api/v1/weather?latitude=24.4672&longitude=54.6031&date={far_date}")
    assert resp.status_code == 200
    body = resp.json()
    assert body["data"]["mode"] == "far_future"
    assert body["data"]["forecastAvailable"] is False
    assert "16 days" in body["meta"]["note"]


@respx.mock
def test_weather_openf1_session_enrichment_and_isolation(client):
    respx.get("https://archive-api.open-meteo.com/v1/archive").respond(
        status_code=200, json=MOCK_ARCHIVE
    )
    respx.get(url__startswith="https://api.openf1.org/v1/weather").respond(
        status_code=200,
        json=[
            {
                "date": "2024-07-21T13:05:00Z",
                "air_temperature": 28.5,
                "track_temperature": 44.2,
                "humidity": 42.0,
                "wind_speed": 2.4,
                "wind_direction": 210,
                "rainfall": 0,
            }
        ],
    )

    resp = client.get("/api/v1/weather?latitude=47.5789&longitude=19.2486&date=2024-07-21&session_key=9566")
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["now"]["trackTemp"] == 44.2
    assert data["sessionWeather"] is not None
    assert data["sessionWeather"]["trackTempMax"] == 44.2


@respx.mock
def test_weather_openf1_failure_does_not_break_open_meteo(client):
    respx.get("https://archive-api.open-meteo.com/v1/archive").respond(
        status_code=200, json=MOCK_ARCHIVE
    )
    respx.get(url__startswith="https://api.openf1.org/v1/weather").respond(status_code=500)

    resp = client.get("/api/v1/weather?latitude=47.5789&longitude=19.2486&date=2024-07-21&session_key=9567")
    assert resp.status_code == 200
    body = resp.json()
    assert body["data"]["now"]["airTemp"] == 29
    assert body["data"]["now"]["trackTemp"] is None
    assert body["data"]["sessionWeather"] is None
    assert "OpenF1 session weather unavailable" in body["meta"]["note"]


def test_weather_invalid_date(client):
    resp = client.get("/api/v1/weather?latitude=26.0&longitude=50.5&date=not-a-date")
    assert resp.status_code == 400


@respx.mock
def test_weather_empty_response(client):
    respx.get("https://archive-api.open-meteo.com/v1/archive").respond(
        status_code=200, json={"hourly": {}}
    )
    resp = client.get("/api/v1/weather?latitude=26.0&longitude=50.5&date=2024-03-02")
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["now"]["airTemp"] is None
    assert data["forecast"]["hours"] == []


@respx.mock
def test_weather_provider_error_and_timeout(client):
    respx.get("https://api.open-meteo.com/v1/forecast").respond(status_code=502)
    resp = client.get("/api/v1/weather?latitude=10.0&longitude=20.0")
    assert resp.status_code == 502

    respx.get("https://api.open-meteo.com/v1/forecast").mock(
        side_effect=httpx.TimeoutException("timed out")
    )
    resp2 = client.get("/api/v1/weather?latitude=11.0&longitude=21.0")
    assert resp2.status_code == 504


@respx.mock
def test_weather_zero_precipitation_probability_preserved(client):
    zero_prob_payload = {
        "current": {
            "time": "2026-07-05T14:00",
            "temperature_2m": 25.0,
            "relative_humidity_2m": 50.0,
            "wind_speed_10m": 10.0,
            "wind_direction_10m": 90.0,
            "precipitation": 0.0,
            "weather_code": 0,
        },
        "hourly": {
            "time": ["2026-07-05T13:00", "2026-07-05T14:00"],
            "temperature_2m": [24.5, 25.0],
            "relative_humidity_2m": [52.0, 50.0],
            "precipitation_probability": [0, 0],
            "precipitation": [0.0, 0.0],
            "weather_code": [0, 0],
            "wind_speed_10m": [9.5, 10.0],
            "wind_direction_10m": [85.0, 90.0],
        },
    }
    respx.get("https://api.open-meteo.com/v1/forecast").respond(
        status_code=200, json=zero_prob_payload
    )

    resp = client.get("/api/v1/weather?latitude=52.0786&longitude=-1.0169")
    assert resp.status_code == 200
    data = resp.json()["data"]

    # Verify genuinely zero values are preserved as 0, not None
    assert data["now"]["rainProbability"] == 0
    assert data["now"]["rainProbability"] is not None
    assert data["forecast"]["rainProbability"] == [0, 0]
    assert data["now"]["trackTemp"] is None


@respx.mock
def test_weather_missing_precipitation_probability_is_none(client):
    archive_payload = {
        "hourly": {
            "time": ["2024-05-19T14:00"],
            "temperature_2m": [22.0],
            "relative_humidity_2m": [60.0],
            # Note: Open-Meteo Archive does NOT provide precipitation_probability
            "precipitation": [0.0],
            "weather_code": [1],
            "wind_speed_10m": [8.0],
            "wind_direction_10m": [180.0],
        }
    }
    respx.get("https://archive-api.open-meteo.com/v1/archive").respond(
        status_code=200, json=archive_payload
    )

    resp = client.get("/api/v1/weather?latitude=44.3439&longitude=11.7167&date=2024-05-19")
    assert resp.status_code == 200
    body = resp.json()
    data = body["data"]

    # Missing probability in archive must be None, NOT coerced to 0
    assert data["now"]["rainProbability"] is None
    assert data["forecast"]["rainProbability"] == [None]
    # Track temp must be None, NOT mislabeled as air temp
    assert data["now"]["trackTemp"] is None
    assert body["meta"]["source"] == "open-meteo"
    assert "fetchedAt" in body["meta"]
    assert "2024-05-19" in body["meta"]["note"]
