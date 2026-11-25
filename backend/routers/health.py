"""
F1 PULSE Backend — Health router.
GET /api/v1/health
"""
from __future__ import annotations

import asyncio
from fastapi import APIRouter

from config import get_settings
from models.schemas import ApiResponse, HealthData, ProviderStatus
from services import openf1, open_meteo
import httpx

router = APIRouter(prefix="/health", tags=["Health"])


async def _ping_jolpica() -> tuple[bool, float | None]:
    import time
    cfg = get_settings()
    url = f"{cfg.jolpica_base_url}/current.json"
    try:
        t0 = time.monotonic()
        async with httpx.AsyncClient(timeout=5.0) as client:
            resp = await client.get(url)
        lat = (time.monotonic() - t0) * 1000
        return resp.status_code < 500, lat
    except Exception:
        return False, None


@router.get("", response_model=ApiResponse)
async def get_health() -> ApiResponse:
    cfg = get_settings()

    j_task = asyncio.create_task(_ping_jolpica())
    o_task = asyncio.create_task(openf1.ping())
    m_task = asyncio.create_task(open_meteo.ping())

    results = await asyncio.gather(
        j_task, o_task, m_task, return_exceptions=True
    )

    def _parse_res(res):
        if isinstance(res, Exception) or not isinstance(res, tuple):
            return False, None
        return res

    j_ok, j_lat = _parse_res(results[0])
    o_ok, o_lat = _parse_res(results[1])
    m_ok, m_lat = _parse_res(results[2])

    providers = [
        ProviderStatus(name="Jolpica F1", ok=j_ok, latencyMs=round(j_lat, 1) if j_lat else None),
        ProviderStatus(name="OpenF1", ok=o_ok, latencyMs=round(o_lat, 1) if o_lat else None),
        ProviderStatus(name="Open-Meteo", ok=m_ok, latencyMs=round(m_lat, 1) if m_lat else None),
    ]

    all_ok = all(p.ok for p in providers)
    status_str = "ok" if all_ok else "degraded"

    return ApiResponse(
        data=HealthData(
            status=status_str,
            version=cfg.version,
            providers=providers,
        )
    )
