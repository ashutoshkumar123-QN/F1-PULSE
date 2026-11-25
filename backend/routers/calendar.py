"""
F1 PULSE Backend — Calendar & Races router.
GET /api/v1/calendar?season=2026
GET /api/v1/races/next?season=2026
"""
from __future__ import annotations

from fastapi import APIRouter, Query

from models.schemas import ApiResponse
from services import jolpica

router = APIRouter(tags=["Calendar & Races"])


@router.get("/calendar", response_model=ApiResponse)
async def get_calendar(
    season: str = Query(default="current", description="Season year or 'current'")
) -> ApiResponse:
    data = await jolpica.get_schedule(season)
    return ApiResponse(data=data)


@router.get("/races/next", response_model=ApiResponse)
async def get_next_race(
    season: str = Query(default="current", description="Season year or 'current'")
) -> ApiResponse:
    data = await jolpica.get_next_race(season)
    return ApiResponse(data=data)
