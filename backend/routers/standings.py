"""
F1 PULSE Backend — Standings router.
GET /api/v1/standings/drivers?season=2026
GET /api/v1/standings/constructors?season=2026
"""
from __future__ import annotations

from fastapi import APIRouter, Query

from models.schemas import ApiResponse
from services import jolpica

router = APIRouter(prefix="/standings", tags=["Standings"])


@router.get("/drivers", response_model=ApiResponse)
async def get_driver_standings(
    season: str = Query(default="current", description="Season year or 'current'")
) -> ApiResponse:
    data = await jolpica.get_driver_standings(season)
    return ApiResponse(data=data)


@router.get("/constructors", response_model=ApiResponse)
async def get_constructor_standings(
    season: str = Query(default="current", description="Season year or 'current'")
) -> ApiResponse:
    data = await jolpica.get_constructor_standings(season)
    return ApiResponse(data=data)
