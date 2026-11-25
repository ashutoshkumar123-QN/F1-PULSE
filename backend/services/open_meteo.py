"""
F1 PULSE Backend — Open-Meteo weather service adapter.
Docs: https://open-meteo.com/en/docs
"""
from __future__ import annotations

import time
from typing import Optional

import httpx
from fastapi import HTTPException

from cache import cache
from config import get_settings
from models.schemas import WeatherData

# WMO weather code → description
_WMO: dict[int, str] = {
    0: "Clear sky",
    1: "Mainly clear",
    2: "Partly cloudy",
    3: "Overcast",
    45: "Foggy",
    48: "Icy fog",
    51: "Light drizzle",
    53: "Moderate drizzle",
    55: "Heavy drizzle",
    61: "Slight rain",
    63: "Moderate rain",
    65: "Heavy rain",
    71: "Slight snow",
    73: "Moderate snow",
    75: "Heavy snow",
    80: "Slight showers",
    81: "Moderate showers",
    82: "Violent showers",
    95: "Thunderstorm",
    96: "Thunderstorm with hail",
    99: "Thunderstorm with heavy hail",
}


def _describe(code: Optional[int]) -> Optional[str]:
    if code is None:
        return None
    return _WMO.get(code, f"Code {code}")


async def get_forecast(lat: float, lon: float) -> WeatherData:
    cache_key = f"weather:{lat:.4f}:{lon:.4f}"
    cached = await cache.get(cache_key)
    if cached is not None:
        return cached

    cfg = get_settings()
    params = {
        "latitude": lat,
        "longitude": lon,
        "current": ",".join([
            "temperature_2m",
            "relative_humidity_2m",
            "wind_speed_10m",
            "wind_direction_10m",
            "precipitation",
            "weather_code",
        ]),
        "hourly": ",".join([
            "temperature_2m",
            "precipitation_probability",
            "weather_code",
            "wind_speed_10m",
        ]),
        "forecast_days": 3,
        "timezone": "auto",
    }

    try:
        t0 = time.monotonic()
        async with httpx.AsyncClient(timeout=cfg.http_timeout) as client:
            resp = await client.get(cfg.open_meteo_base_url, params=params)
            resp.raise_for_status()
            raw = resp.json()
    except httpx.TimeoutException:
        raise HTTPException(status_code=504, detail="Open-Meteo timed out")
    except httpx.HTTPStatusError as exc:
        raise HTTPException(status_code=502, detail=f"Open-Meteo error {exc.response.status_code}")
    except httpx.RequestError as exc:
        raise HTTPException(status_code=502, detail=f"Open-Meteo unreachable: {exc}")

    current = raw.get("current", {})
    hourly = raw.get("hourly", {})

    # Build 24-hour forecast (next 24 hourly entries)
    times = hourly.get("time", [])
    temps = hourly.get("temperature_2m", [])
    precip_prob = hourly.get("precipitation_probability", [])
    h_codes = hourly.get("weather_code", [])
    wind_speeds = hourly.get("wind_speed_10m", [])

    forecast_entries = []
    for i in range(min(24, len(times))):
        forecast_entries.append({
            "time": times[i],
            "temp": temps[i] if i < len(temps) else None,
            "precipProb": precip_prob[i] if i < len(precip_prob) else None,
            "weatherCode": h_codes[i] if i < len(h_codes) else None,
            "condition": _describe(h_codes[i]) if i < len(h_codes) else None,
            "windSpeed": wind_speeds[i] if i < len(wind_speeds) else None,
        })

    result = WeatherData(
        airTemp=current.get("temperature_2m"),
        trackTemp=None,  # Open-Meteo doesn't provide track temp
        humidity=current.get("relative_humidity_2m"),
        windSpeed=current.get("wind_speed_10m"),
        windDirection=current.get("wind_direction_10m"),
        precipitation=current.get("precipitation"),
        weatherCode=current.get("weather_code"),
        condition=_describe(current.get("weather_code")),
        forecast=forecast_entries,
    )

    await cache.set(cache_key, result, cfg.ttl_weather)
    return result


async def ping() -> tuple[bool, Optional[float]]:
    """Check Open-Meteo reachability."""
    import time as _time
    cfg = get_settings()
    try:
        t0 = _time.monotonic()
        async with httpx.AsyncClient(timeout=5.0) as client:
            resp = await client.get(cfg.open_meteo_base_url, params={"latitude": 51.5, "longitude": -0.1, "current": "temperature_2m"})
        latency = (_time.monotonic() - t0) * 1000
        return resp.status_code < 500, latency
    except Exception:
        return False, None
