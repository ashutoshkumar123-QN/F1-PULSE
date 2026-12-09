"""
F1 PULSE Backend — Open-Meteo weather service adapter.
Docs: https://open-meteo.com/en/docs
"""
from __future__ import annotations

from datetime import date, datetime, timezone
import time
from typing import Any, Optional

import httpx
from fastapi import HTTPException

from cache import cache
from config import get_settings
from models.schemas import WeatherData
from services.limiter import SingleFlight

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

single_flight = SingleFlight()


def _describe(code: Optional[int]) -> Optional[str]:
    if code is None:
        return None
    return _WMO.get(code, f"Code {code}")


async def _fetch_open_meteo(url: str, params: dict[str, Any]) -> dict[str, Any]:
    cfg = get_settings()
    p_tuple = tuple(sorted((k, str(v)) for k, v in params.items()))
    flight_key = f"open_meteo:{url}:{p_tuple}"

    async def _do_fetch() -> dict[str, Any]:
        try:
            async with httpx.AsyncClient(timeout=cfg.http_timeout) as client:
                resp = await client.get(url, params=params)
                if resp.status_code == 429:
                    raise HTTPException(
                        status_code=502,
                        detail="Open-Meteo error 429: Rate limit exceeded",
                    )
                resp.raise_for_status()
                return resp.json()
        except HTTPException:
            raise
        except httpx.TimeoutException:
            raise HTTPException(status_code=504, detail="Open-Meteo timed out")
        except httpx.HTTPStatusError as exc:
            raise HTTPException(
                status_code=502,
                detail=f"Open-Meteo error {exc.response.status_code}",
            )
        except httpx.RequestError as exc:
            raise HTTPException(status_code=502, detail=f"Open-Meteo unreachable: {exc}")

    return await single_flight.execute(flight_key, _do_fetch)


def _build_hourly_entries(hourly: dict[str, Any], max_items: int = 24) -> list[dict[str, Any]]:
    times = hourly.get("time", []) or []
    temps = hourly.get("temperature_2m", []) or []
    humidity = hourly.get("relative_humidity_2m", []) or []
    precip_prob = hourly.get("precipitation_probability", []) or []
    precip = hourly.get("precipitation", []) or []
    h_codes = hourly.get("weather_code", []) or []
    wind_speeds = hourly.get("wind_speed_10m", []) or []
    wind_dirs = hourly.get("wind_direction_10m", []) or []

    entries = []
    limit = min(max_items, len(times)) if max_items > 0 else len(times)
    for i in range(limit):
        entries.append({
            "time": times[i],
            "temp": temps[i] if (i < len(temps) and temps[i] is not None) else None,
            "humidity": humidity[i] if (i < len(humidity) and humidity[i] is not None) else None,
            "precipProb": precip_prob[i] if (i < len(precip_prob) and precip_prob[i] is not None) else None,
            "precipitation": precip[i] if (i < len(precip) and precip[i] is not None) else None,
            "weatherCode": h_codes[i] if (i < len(h_codes) and h_codes[i] is not None) else None,
            "condition": _describe(h_codes[i]) if (i < len(h_codes) and h_codes[i] is not None) else None,
            "windSpeed": wind_speeds[i] if (i < len(wind_speeds) and wind_speeds[i] is not None) else None,
            "windDirection": wind_dirs[i] if (i < len(wind_dirs) and wind_dirs[i] is not None) else None,
        })
    return entries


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
            "relative_humidity_2m",
            "precipitation_probability",
            "precipitation",
            "weather_code",
            "wind_speed_10m",
            "wind_direction_10m",
        ]),
        "forecast_days": 3,
        "timezone": "auto",
    }

    raw = await _fetch_open_meteo(cfg.open_meteo_base_url, params)

    current = raw.get("current", {}) or {}
    hourly = raw.get("hourly", {}) or {}
    forecast_entries = _build_hourly_entries(hourly, max_items=24)

    curr_time = current.get("time")
    matching_f = next((f for f in forecast_entries if f.get("time") == curr_time), None)
    if not matching_f and curr_time and forecast_entries:
        prefix = str(curr_time)[:13]
        matching_f = next((f for f in forecast_entries if str(f.get("time", "")).startswith(prefix)), None)
    rep_f = matching_f or (forecast_entries[0] if forecast_entries else {})

    result = WeatherData(
        airTemp=current.get("temperature_2m"),
        trackTemp=None,  # Open-Meteo doesn't provide track temp
        humidity=current.get("relative_humidity_2m"),
        windSpeed=current.get("wind_speed_10m"),
        windDirection=current.get("wind_direction_10m"),
        precipitation=current.get("precipitation"),
        rainProbability=rep_f.get("precipProb"),
        weatherCode=current.get("weather_code"),
        condition=_describe(current.get("weather_code")),
        forecast=forecast_entries,
    )

    await cache.set(cache_key, result, cfg.ttl_weather)
    return result


def _pick_representative_hour(entries: list[dict[str, Any]], target_hour: int = 14) -> dict[str, Any]:
    """Pick the representative race-afternoon hour (default 14:00) or middle non-empty entry."""
    valid = [e for e in entries if e.get("temp") is not None]
    if not valid:
        return entries[0] if entries else {}
    for e in valid:
        t_str = str(e.get("time", ""))
        if len(t_str) >= 13:
            try:
                hr = int(t_str[11:13])
                if hr >= target_hour:
                    return e
            except ValueError:
                pass
    return valid[len(valid) // 2]


async def get_event_weather(
    lat: float,
    lon: float,
    event_date: str,
    session_key: Optional[int] = None,
) -> dict[str, Any]:
    """
    Fetch historical or forecast weather for a specific Grand Prix date (YYYY-MM-DD),
    optionally enriched with OpenF1 track-surface telemetry if session_key is provided.
    """
    try:
        target_date = date.fromisoformat(event_date[:10])
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid date '{event_date}'. Expected YYYY-MM-DD format.",
        )

    cache_key = f"weather:event:{lat:.4f}:{lon:.4f}:{target_date.isoformat()}:{session_key or 'none'}"
    cached = await cache.get(cache_key)
    if cached is not None:
        return cached

    cfg = get_settings()
    today = datetime.now(timezone.utc).date()
    delta_days = (target_date - today).days

    mode: str
    forecast_available: bool = True
    notes: list[str] = []
    open_meteo_hourly: list[dict[str, Any]] = []
    summary_now: dict[str, Any] = {}
    ttl = cfg.ttl_weather

    if delta_days < -5:
        mode = "historical"
        ttl = cfg.ttl_results  # 1h immutable historical weather
        params = {
            "latitude": lat,
            "longitude": lon,
            "start_date": target_date.isoformat(),
            "end_date": target_date.isoformat(),
            "hourly": ",".join([
                "temperature_2m",
                "relative_humidity_2m",
                "precipitation",
                "weather_code",
                "wind_speed_10m",
                "wind_direction_10m",
            ]),
            "timezone": "auto",
        }
        raw = await _fetch_open_meteo(cfg.open_meteo_archive_url, params)
        hourly = raw.get("hourly", {}) or {}
        open_meteo_hourly = _build_hourly_entries(hourly, max_items=24)
        rep = _pick_representative_hour(open_meteo_hourly)
        total_precip = round(
            sum(float(e["precipitation"]) for e in open_meteo_hourly if e.get("precipitation") is not None),
            2,
        ) if any(e.get("precipitation") is not None for e in open_meteo_hourly) else None
        summary_now = {
            "airTemp": round(rep["temp"]) if rep.get("temp") is not None else None,
            "trackTemp": None,
            "humidity": rep.get("humidity"),
            "rainProbability": None,
            "rainfall": total_precip if total_precip is not None else rep.get("precipitation"),
            "windSpeed": round(rep["windSpeed"]) if rep.get("windSpeed") is not None else None,
            "windDirection": rep.get("windDirection"),
            "weatherCode": rep.get("weatherCode"),
            "conditionLabel": rep.get("condition"),
            "condition": "Rain" if (total_precip is not None and total_precip > 0) else "Dry",
        }
        notes.append(f"Historical atmospheric weather for {target_date.isoformat()} from Open-Meteo Archive.")
    elif delta_days <= 15:
        mode = "historical_recent" if delta_days < 0 else "forecast"
        ttl = cfg.ttl_results if delta_days < 0 else cfg.ttl_weather
        params = {
            "latitude": lat,
            "longitude": lon,
            "start_date": target_date.isoformat(),
            "end_date": target_date.isoformat(),
            "hourly": ",".join([
                "temperature_2m",
                "relative_humidity_2m",
                "precipitation_probability",
                "precipitation",
                "weather_code",
                "wind_speed_10m",
                "wind_direction_10m",
            ]),
            "timezone": "auto",
        }
        raw = await _fetch_open_meteo(cfg.open_meteo_base_url, params)
        hourly = raw.get("hourly", {}) or {}
        open_meteo_hourly = _build_hourly_entries(hourly, max_items=24)
        rep = _pick_representative_hour(open_meteo_hourly)
        summary_now = {
            "airTemp": round(rep["temp"]) if rep.get("temp") is not None else None,
            "trackTemp": None,
            "humidity": rep.get("humidity"),
            "rainProbability": rep.get("precipProb"),
            "rainfall": rep.get("precipitation"),
            "windSpeed": round(rep["windSpeed"]) if rep.get("windSpeed") is not None else None,
            "windDirection": rep.get("windDirection"),
            "weatherCode": rep.get("weatherCode"),
            "conditionLabel": rep.get("condition"),
            "condition": "Rain" if (rep.get("precipitation") and rep["precipitation"] > 0) else "Dry",
        }
        if delta_days < 0:
            notes.append(f"Recent event atmospheric weather for {target_date.isoformat()} from Open-Meteo.")
        else:
            notes.append(f"Event-day forecast for {target_date.isoformat()} from Open-Meteo.")
    else:
        mode = "far_future"
        forecast_available = False
        w = await get_forecast(lat, lon)
        first_f = w.forecast[0] if w.forecast else {}
        open_meteo_hourly = w.forecast
        summary_now = {
            "airTemp": round(w.airTemp) if w.airTemp is not None else None,
            "trackTemp": None,
            "humidity": w.humidity,
            "rainProbability": first_f.get("precipProb"),
            "rainfall": w.precipitation,
            "windSpeed": round(w.windSpeed) if w.windSpeed is not None else None,
            "windDirection": w.windDirection,
            "weatherCode": w.weatherCode,
            "conditionLabel": w.condition,
            "condition": "Rain" if (w.precipitation and w.precipitation > 0) else "Dry",
        }
        notes.append(
            f"Race-day forecast for {target_date.isoformat()} is not yet available "
            f"(Open-Meteo forecasts extend 16 days ahead). Showing current circuit conditions for reference."
        )

    # Optionally enrich with OpenF1 session track-surface telemetry if session_key is provided
    session_weather: Optional[dict[str, Any]] = None
    if session_key is not None:
        try:
            from services import openf1
            raw_of1 = await openf1._get("/weather", {"session_key": session_key})
            if isinstance(raw_of1, list) and raw_of1:
                latest = raw_of1[-1]
                track_temps = [float(x["track_temperature"]) for x in raw_of1 if x.get("track_temperature") is not None]
                air_temps = [float(x["air_temperature"]) for x in raw_of1 if x.get("air_temperature") is not None]
                session_weather = {
                    "sessionKey": session_key,
                    "samples": len(raw_of1),
                    "trackTemp": latest.get("track_temperature"),
                    "trackTempMin": round(min(track_temps), 1) if track_temps else None,
                    "trackTempMax": round(max(track_temps), 1) if track_temps else None,
                    "airTemp": latest.get("air_temperature"),
                    "airTempMin": round(min(air_temps), 1) if air_temps else None,
                    "airTempMax": round(max(air_temps), 1) if air_temps else None,
                    "humidity": latest.get("humidity"),
                    "windSpeed": latest.get("wind_speed"),
                    "windDirection": latest.get("wind_direction"),
                    "rainfall": latest.get("rainfall"),
                    "timeline": [
                        {
                            "date": x.get("date"),
                            "airTemp": x.get("air_temperature"),
                            "trackTemp": x.get("track_temperature"),
                            "humidity": x.get("humidity"),
                            "windSpeed": x.get("wind_speed"),
                            "windDirection": x.get("wind_direction"),
                            "rainfall": x.get("rainfall"),
                        }
                        for x in raw_of1
                    ],
                }
                if summary_now.get("trackTemp") is None and latest.get("track_temperature") is not None:
                    summary_now["trackTemp"] = round(float(latest["track_temperature"]), 1)
                notes.append("Session track-surface telemetry retrieved from OpenF1.")
        except Exception as exc:
            notes.append(f"OpenF1 session weather unavailable ({exc}).")

    if summary_now.get("trackTemp") is None:
        notes.append("Track-surface temperature is not provided by Open-Meteo (2m air temperature only).")

    forecast_block = {
        "hours": [str(f["time"])[11:16] for f in open_meteo_hourly if f.get("time")],
        "times": [f.get("time") for f in open_meteo_hourly],
        "airTemp": [f.get("temp") for f in open_meteo_hourly],
        "trackTemp": None,
        "humidity": [f.get("humidity") for f in open_meteo_hourly],
        "rainProbability": [f.get("precipProb") for f in open_meteo_hourly],
        "precipitation": [f.get("precipitation") for f in open_meteo_hourly],
        "windSpeed": [f.get("windSpeed") for f in open_meteo_hourly],
        "windDirection": [f.get("windDirection") for f in open_meteo_hourly],
        "conditions": [f.get("condition") for f in open_meteo_hourly],
    }

    payload = {
        "mode": mode,
        "eventDate": target_date.isoformat(),
        "forecastAvailable": forecast_available,
        "now": summary_now,
        "forecast": forecast_block,
        "sessionWeather": session_weather,
        "note": " ".join(notes),
    }

    # Only cache if we actually retrieved hourly or current values
    if open_meteo_hourly or summary_now.get("airTemp") is not None:
        await cache.set(cache_key, payload, ttl)

    return payload


async def ping() -> tuple[bool, Optional[float]]:
    """Check Open-Meteo reachability."""
    import time as _time
    cfg = get_settings()
    try:
        t0 = _time.monotonic()
        async with httpx.AsyncClient(timeout=5.0) as client:
            resp = await client.get(
                cfg.open_meteo_base_url,
                params={"latitude": 51.5, "longitude": -0.1, "current": "temperature_2m"},
            )
        latency = (_time.monotonic() - t0) * 1000
        return resp.status_code < 500, latency
    except Exception:
        return False, None
