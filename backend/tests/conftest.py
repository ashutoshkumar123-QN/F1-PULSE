
"""
Pytest configuration and shared fixtures for F1 PULSE Backend.
"""

import pytest
import pytest_asyncio
from fastapi.testclient import TestClient

from cache import cache
from main import app
from services.open_meteo import single_flight as meteo_single_flight
from services.openf1 import rate_limiter, single_flight


@pytest.fixture(autouse=True)
def reset_state():
    """Clear the memory cache, rate limiter windows, and in-flight flight deduplicator."""
    cache.clear_sync()
    rate_limiter.reset()
    single_flight.reset()
    meteo_single_flight.reset()

    yield

    cache.clear_sync()
    rate_limiter.reset()
    single_flight.reset()
    meteo_single_flight.reset()


@pytest.fixture
def client(reset_state):
    """Synchronous FastAPI test client."""

    with TestClient(app) as test_client:
        yield test_client

