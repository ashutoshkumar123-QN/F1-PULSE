"""
F1 PULSE Backend — Drivers router.
GET /api/v1/drivers/{code}/race?season=2024
GET /api/v1/drivers/{code}/results?season=2024
"""
from __future__ import annotations

from typing import Optional
from fastapi import APIRouter, HTTPException, Path, Query

from models.schemas import ApiResponse, MetaBlock
from services import jolpica, openf1

router = APIRouter(prefix="/drivers", tags=["Drivers"])


@router.get("/{code}/results", response_model=ApiResponse)
async def get_driver_results(
    code: str = Path(..., description="Driver code (e.g. VER, NOR, HAM) or driver ID"),
    season: str = Query(default="current", description="Season year or 'current'"),
) -> ApiResponse:
    data = await jolpica.get_driver_results(code, season)
    return ApiResponse(data=data)


@router.get("/{code}/race", response_model=ApiResponse)
async def get_driver_race(
    code: str = Path(..., description="Driver code (e.g. VER, NOR)"),
    season: str = Query(default="current", description="Season year or 'current'"),
    session: Optional[int] = Query(default=None, description="OpenF1 session key"),
) -> ApiResponse:
    # If session is explicitly provided, fetch that session's lap/stint data
    if session:
        data, note = await openf1.get_driver_race_data(code, session)
        meta = MetaBlock(note=note) if note else MetaBlock()
        return ApiResponse(data=data, meta=meta)

    # Determine target year from season (no hardcoded fallback)
    if season.lower() == "current":
        from datetime import datetime, timezone
        year = datetime.now(timezone.utc).year
    elif season.isdigit():
        year = int(season)
    else:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid season '{season}'. Expected 4-digit year or 'current'.",
        )

    try:
        sessions = await openf1.get_sessions(year)
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Failed to fetch sessions from OpenF1 for year {year}: {exc}",
        )

    if not sessions:
        raise HTTPException(
            status_code=404,
            detail=f"No sessions found for year {year}",
        )

    # Prefer latest Completed or Live Race session over Upcoming race sessions
    race_sessions = [s for s in sessions if s.sessionType.lower() == "race"]
    completed_or_live_races = [
        s for s in race_sessions if (s.status or "").lower() in ("live", "completed")
    ]
    target_session = (
        completed_or_live_races[0]
        if completed_or_live_races
        else (race_sessions[0] if race_sessions else sessions[0])
    )

    data, note = await openf1.get_driver_race_data(code, target_session.sessionKey)
    meta = MetaBlock(source="openf1", note=note) if note else MetaBlock(source="openf1")
    return ApiResponse(data=data, meta=meta)
