"""
F1 PULSE Backend — Strategy Lab router.
GET  /api/v1/strategy/session?session_key=KEY[&season=YEAR][&round=ROUND]
POST /api/v1/strategy/simulate
"""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, HTTPException, Query

from models.schemas import ApiResponse, MetaBlock, StrategySimulateRequest
from services import strategy

router = APIRouter(prefix="/strategy", tags=["Strategy Lab"])


@router.get("/session", response_model=ApiResponse)
async def get_session_strategy(
    session_key: int = Query(..., description="OpenF1 session key"),
    season: Optional[int] = Query(default=None, ge=1950, le=2030, description="Optional season year for classification lookup"),
    round_num: Optional[int] = Query(default=None, alias="round", ge=1, le=35, description="Optional round number for classification lookup"),
) -> ApiResponse:
    try:
        data, note = await strategy.get_session_strategy(
            session_key=session_key,
            season=season,
            round_num=round_num,
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Strategy analysis failed: {exc}")

    return ApiResponse(
        data=data,
        meta=MetaBlock(source="openf1", note=note),
    )


@router.post("/simulate", response_model=ApiResponse)
async def simulate_strategy(req: StrategySimulateRequest) -> ApiResponse:
    try:
        data = strategy.simulate_strategies(req)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Strategy simulation failed: {exc}")

    return ApiResponse(
        data=data,
        meta=MetaBlock(
            source="simulation",
            note="SIMULATED STRATEGY — NOT OFFICIAL RACE DATA",
        ),
    )
