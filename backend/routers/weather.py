"""
F1 PULSE Backend — Weather router.
GET /api/v1/weather?latitude=LAT&longitude=LON
"""
from __future__ import annotations

from fastapi import APIRouter, Query

from config import get_settings
from models.schemas import ApiResponse
from services import open_meteo

router = APIRouter(prefix="/weather", tags=["Weather"])


@router.get("", response_model=ApiResponse)
async def get_weather(
    latitude: float = Query(..., ge=-90.0, le=90.0, description="Latitude"),
    longitude: float = Query(..., ge=-180.0, le=180.0, description="Longitude"),
) -> ApiResponse:
    w = await open_meteo.get_forecast(latitude, longitude)

    # Format into { now, forecast } matching frontend expectations
    first_f = w.forecast[0] if w.forecast else {}
    rain_prob = first_f.get("precipProb")

    now_block = {
        "airTemp": round(w.airTemp) if w.airTemp is not None else None,
        "trackTemp": None,
        "humidity": w.humidity,
        "rainProbability": rain_prob,
        "rainfall": w.precipitation,
        "windSpeed": round(w.windSpeed) if w.windSpeed is not None else None,
        "windDirection": w.windDirection,
        "condition": "Rain" if (w.precipitation and w.precipitation > 0) else "Dry",
    }

    forecast_block = {
        "hours": [f["time"][11:16] for f in w.forecast if "time" in f],
        "airTemp": [f.get("temp") for f in w.forecast],
        "trackTemp": None,
        "rainProbability": [f.get("precipProb") for f in w.forecast],
        "windSpeed": [f.get("windSpeed") for f in w.forecast],
    }

    return ApiResponse(
        data={"now": now_block, "forecast": forecast_block},
        meta={"source": "backend", "note": "Track temperature is not provided by Open-Meteo."}
    )
