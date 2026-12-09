"""
F1 PULSE Backend — Tyre Analysis router.
GET /api/v1/tyres/session?session_key=KEY[&driver=CODE][&compare=CODE]
"""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, HTTPException, Query

from models.schemas import ApiResponse, MetaBlock
from services import openf1

router = APIRouter(prefix="/tyres", tags=["Tyres"])


@router.get("/session", response_model=ApiResponse)
async def get_session_tyres(
    session_key: int = Query(..., description="OpenF1 session key"),
    driver: Optional[str] = Query(default=None, description="Primary driver acronym (e.g. VER, NOR)"),
    compare: Optional[str] = Query(default=None, description="Comparison driver acronym (e.g. HAM, LEC)"),
) -> ApiResponse:
    try:
        data, note = await openf1.get_session_tyre_analysis(
            session_key=session_key,
            driver_code=driver,
            compare_code=compare,
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Tyre analysis failed: {exc}")

    return ApiResponse(
        data=data,
        meta=MetaBlock(source="openf1", note=note),
    )
