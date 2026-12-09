
"""
F1 PULSE — Backend Central REST API
FastAPI application aggregating OpenF1, Jolpica F1, and Open-Meteo.
"""

from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from typing import AsyncGenerator

from fastapi import FastAPI, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from config import get_settings
from routers import (
    calendar,
    drivers,
    health,
    seasons,
    standings,
    strategy,
    timing,
    tyres,
    weather,
)


# --------------------------------------------------
# LOGGING CONFIGURATION
# --------------------------------------------------

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)

logger = logging.getLogger("f1pulse")


# --------------------------------------------------
# APPLICATION LIFESPAN
# --------------------------------------------------

@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncGenerator[None, None]:

    logger.info("F1 PULSE Backend starting up...")

    yield

    logger.info("F1 PULSE Backend shut down.")


# --------------------------------------------------
# APPLICATION CONFIGURATION
# --------------------------------------------------

settings = get_settings()


app = FastAPI(
    title="F1 PULSE REST API",
    description="Centralized Formula 1 analytics and live timing backend",
    version=settings.version,
    lifespan=lifespan,
    docs_url="/docs",
    redoc_url="/redoc",
)


# --------------------------------------------------
# CORS CONFIGURATION
# --------------------------------------------------

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.frontend_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)


# --------------------------------------------------
# GLOBAL EXCEPTION HANDLER
# --------------------------------------------------

@app.exception_handler(Exception)
async def global_exception_handler(
    request: Request,
    exc: Exception
) -> JSONResponse:

    logger.error(
        "Unhandled exception processing %s: %s",
        request.url.path,
        exc,
        exc_info=True,
    )

    return JSONResponse(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        content={
            "error": "Internal Server Error",
            "detail": (
                str(exc)
                if settings.app_env == "development"
                else "An unexpected error occurred."
            ),
            "path": request.url.path,
        },
    )


# --------------------------------------------------
# API ROUTERS
# --------------------------------------------------

API_V1_PREFIX = "/api/v1"

app.include_router(
    health.router,
    prefix=API_V1_PREFIX,
)

app.include_router(
    seasons.router,
    prefix=API_V1_PREFIX,
)

app.include_router(
    standings.router,
    prefix=API_V1_PREFIX,
)

app.include_router(
    calendar.router,
    prefix=API_V1_PREFIX,
)

app.include_router(
    drivers.router,
    prefix=API_V1_PREFIX,
)

app.include_router(
    timing.router,
    prefix=API_V1_PREFIX,
)

app.include_router(
    weather.router,
    prefix=API_V1_PREFIX,
)

app.include_router(
    tyres.router,
    prefix=API_V1_PREFIX,
)

app.include_router(
    strategy.router,
    prefix=API_V1_PREFIX,
)


# --------------------------------------------------
# ROOT ENDPOINT
# --------------------------------------------------

@app.get("/")
async def root():

    return {
        "app": "F1 PULSE API",
        "version": settings.version,
        "docs": "/docs",
        "api": "/api/v1",
    }
