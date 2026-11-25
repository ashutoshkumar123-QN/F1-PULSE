"""
Tests for Weather endpoint.
"""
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
        "precipitation_probability": [0, 5],
        "weather_code": [0, 1],
        "wind_speed_10m": [12.3, 11.8],
    },
}


@respx.mock
def test_weather_success(client):
    respx.get("https://api.open-meteo.com/v1/forecast").respond(
        status_code=200, json=MOCK_METEO
    )

    resp = client.get("/api/v1/weather?latitude=26.0325&longitude=50.5106")
    assert resp.status_code == 200
    body = resp.json()

    data = body["data"]
    assert "now" in data
    assert "forecast" in data
    assert data["now"]["airTemp"] == 27
    assert data["now"]["condition"] == "Dry"
    assert len(data["forecast"]["hours"]) == 2
