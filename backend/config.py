"""
F1 PULSE Backend — Configuration
Loads settings from environment variables / .env file.
"""
from __future__ import annotations

import os
from functools import lru_cache

from dotenv import load_dotenv

load_dotenv()


class Settings:
    app_env: str = os.getenv("APP_ENV", "development")
    backend_host: str = os.getenv("BACKEND_HOST", "0.0.0.0")
    backend_port: int = int(os.getenv("BACKEND_PORT", "8000"))

    # Provider base URLs
    openf1_base_url: str = os.getenv("OPENF1_BASE_URL", "https://api.openf1.org/v1")
    jolpica_base_url: str = os.getenv("JOLPICA_BASE_URL", "https://api.jolpi.ca/ergast/f1")
    open_meteo_base_url: str = os.getenv(
        "OPEN_METEO_BASE_URL", "https://api.open-meteo.com/v1/forecast"
    )
    open_meteo_archive_url: str = os.getenv(
        "OPEN_METEO_ARCHIVE_URL", "https://archive-api.open-meteo.com/v1/archive"
    )

    # CORS origins — comma-separated in env
    frontend_origins: list[str] = [
        o.strip()
        for o in os.getenv(
            "FRONTEND_ORIGINS",
            "http://localhost:8090,http://127.0.0.1:8090,http://localhost:5500,http://127.0.0.1:5500,http://localhost:5501,http://127.0.0.1:5501,http://localhost:3000,http://127.0.0.1:3000,http://localhost:8000,http://127.0.0.1:8000",
        ).split(",")
        if o.strip()
    ]

    # HTTP client settings
    http_timeout: float = float(os.getenv("HTTP_TIMEOUT", "15.0"))

    # TTL (seconds)
    ttl_standings: int = 900       # 15 min
    ttl_calendar: int = 3600       # 60 min
    ttl_results: int = 3600        # 60 min
    ttl_sessions: int = 1800       # 30 min
    ttl_timing_live: int = 8       # 8 sec
    ttl_weather: int = 600         # 10 min

    # OpenF1 free-tier rate limits (3 req/sec, 30 req/min)
    openf1_rate_limit_per_second: int = int(os.getenv("OPENF1_RATE_LIMIT_PER_SECOND", "3"))
    openf1_rate_limit_per_minute: int = int(os.getenv("OPENF1_RATE_LIMIT_PER_MINUTE", "30"))

    # Tyre analysis statistical configuration (default 1.12 = 112% of stint median)
    tyre_outlier_threshold_ratio: float = float(os.getenv("TYRE_OUTLIER_THRESHOLD_RATIO", "1.12"))

    version: str = "1.0.0"


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()
