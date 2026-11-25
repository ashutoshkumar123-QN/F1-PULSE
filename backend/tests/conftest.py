
"""
Pytest configuration and shared fixtures for F1 PULSE Backend.
"""

import pytest
import pytest_asyncio
from fastapi.testclient import TestClient

from cache import cache
from main import app


@pytest_asyncio.fixture(autouse=True)
async def clear_cache():
    """Clear the memory cache before and after every test."""

    await cache.clear()

    yield

    await cache.clear()


@pytest.fixture
def client():
    """Synchronous FastAPI test client."""

    with TestClient(app) as test_client:
        yield test_client

