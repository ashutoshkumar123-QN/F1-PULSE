"""
F1 PULSE Backend — Live Timing router.
GET /api/v1/timing/sessions?year=2024
GET /api/v1/timing/feed?session={sessionKey}
"""
from __future__ import annotations

from typing import Optional
from fastapi import APIRouter, HTTPException, Query

from models.schemas import ApiResponse, MetaBlock
from services import openf1

router = APIRouter(prefix="/timing", tags=["Live Timing"])


@router.get("/sessions", response_model=ApiResponse)
async def get_sessions(
    year: int = Query(default=2026, ge=2020, le=2030, description="Season year")
) -> ApiResponse:
    data = await openf1.get_sessions(year)
    return ApiResponse(data=data)


@router.get("/feed", response_model=ApiResponse)
async def get_timing_feed(
    session: str = Query(..., description="OpenF1 session key or session identifier")
) -> ApiResponse:
    if not session.isdigit():
        raise HTTPException(
            status_code=400,
            detail=f"Invalid session key '{session}'. Expected numeric OpenF1 session_key."
        )

    feed, note = await openf1.get_timing_feed(int(session))
    meta = MetaBlock(note=note) if note else MetaBlock()
    return ApiResponse(data=feed, meta=meta)
