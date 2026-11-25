"""
F1 PULSE Backend — Seasons router.
GET /api/v1/seasons/{season}/summary
"""
from __future__ import annotations

from fastapi import APIRouter, Path

from models.schemas import ApiResponse
from services import jolpica

router = APIRouter(prefix="/seasons", tags=["Seasons"])


@router.get("/{season}/summary", response_model=ApiResponse)
async def get_season_summary(
    season: int = Path(..., ge=1950, le=2100, description="F1 Season Year")
) -> ApiResponse:
    data = await jolpica.get_season_summary(str(season))
    return ApiResponse(data=data)
