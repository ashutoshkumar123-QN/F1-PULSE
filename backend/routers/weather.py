"""
F1 PULSE Backend — Weather router.
GET /api/v1/weather?latitude=LAT&longitude=LON[&date=YYYY-MM-DD][&session_key=KEY]
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Query

from models.schemas import ApiResponse, MetaBlock
from services import open_meteo

router = APIRouter(prefix="/weather", tags=["Weather"])


@router.get("", response_model=ApiResponse)
async def get_weather(
    latitude: float = Query(..., ge=-90.0, le=90.0, description="Latitude"),
    longitude: float = Query(..., ge=-180.0, le=180.0, description="Longitude"),
    date: Optional[str] = Query(default=None, description="Optional ISO event date (YYYY-MM-DD)"),
    session_key: Optional[int] = Query(default=None, description="Optional OpenF1 session_key for track weather"),
) -> ApiResponse:
    if date or session_key is not None:
        event_date = date or datetime.now(timezone.utc).date().isoformat()
        payload = await open_meteo.get_event_weather(
            latitude, longitude, event_date, session_key=session_key
        )
        note = payload.pop("note", None)
        src = "open-meteo, openf1" if payload.get("sessionWeather") is not None else "open-meteo"
        return ApiResponse(
            data=payload,
            meta=MetaBlock(source=src, note=note),
        )

    w = await open_meteo.get_forecast(latitude, longitude)

    # Format into { now, forecast } matching frontend expectations
    rain_prob = getattr(w, "rainProbability", None)
    if rain_prob is None and w.forecast:
        rain_prob = w.forecast[0].get("precipProb")

    now_block = {
        "airTemp": round(w.airTemp) if w.airTemp is not None else None,
        "trackTemp": None,
        "humidity": w.humidity,
        "rainProbability": rain_prob,
        "rainfall": w.precipitation,
        "windSpeed": round(w.windSpeed) if w.windSpeed is not None else None,
        "windDirection": w.windDirection,
        "weatherCode": w.weatherCode,
        "conditionLabel": w.condition,
        "condition": "Rain" if (w.precipitation and w.precipitation > 0) else "Dry",
    }

    forecast_block = {
        "hours": [f["time"][11:16] for f in w.forecast if "time" in f],
        "times": [f.get("time") for f in w.forecast],
        "airTemp": [f.get("temp") for f in w.forecast],
        "trackTemp": None,
        "humidity": [f.get("humidity") for f in w.forecast],
        "rainProbability": [f.get("precipProb") for f in w.forecast],
        "precipitation": [f.get("precipitation") for f in w.forecast],
        "windSpeed": [f.get("windSpeed") for f in w.forecast],
        "windDirection": [f.get("windDirection") for f in w.forecast],
        "conditions": [f.get("condition") for f in w.forecast],
    }

    return ApiResponse(
        data={"mode": "current", "forecastAvailable": True, "now": now_block, "forecast": forecast_block},
        meta=MetaBlock(
            source="open-meteo",
            note="Track-surface temperature is not provided by Open-Meteo (2m air temperature only).",
        ),
    )
