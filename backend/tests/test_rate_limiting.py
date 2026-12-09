"""
Tests for OpenF1 API rate limiting, SingleFlight deduplication,
HTTP 429 retry with exponential backoff & Retry-After header,
session drivers caching, and failure-caching prevention.
"""
import asyncio
import time
from datetime import datetime, timezone, timedelta
from unittest.mock import patch

import httpx
import pytest
import respx

from cache import cache
from config import get_settings
from services.limiter import OpenF1RateLimiter, SingleFlight, parse_retry_after
from services.openf1 import (
    _get,
    get_driver_race_data,
    get_session_drivers,
    get_timing_feed,
    rate_limiter,
    single_flight,
)


# ===========================================================================
# 1. Unit tests for Rate Limiter (3 req/sec, 30 req/min, cooldown)
# ===========================================================================

@pytest.mark.asyncio
async def test_rate_limiter_burst_and_sustained():
    """Verify rate limiter allows max 3 requests per second without delay, and delays the 4th."""
    limiter = OpenF1RateLimiter(max_per_second=3, max_per_minute=30)

    t0 = time.monotonic()
    # First 3 requests should acquire immediately
    await limiter.acquire()
    await limiter.acquire()
    await limiter.acquire()
    t1 = time.monotonic()
    assert (t1 - t0) < 0.2  # Immediate burst

    # 4th request must wait for the 1.0s window to roll
    await limiter.acquire()
    t2 = time.monotonic()
    assert (t2 - t0) >= 0.95  # Delayed by ~1.0s


@pytest.mark.asyncio
async def test_rate_limiter_cooldown_from_429():
    """Verify rate limiter honors cooldown when set (e.g. after 429)."""
    limiter = OpenF1RateLimiter(max_per_second=10, max_per_minute=100)
    limiter.set_cooldown(0.2)

    t0 = time.monotonic()
    await limiter.acquire()
    t1 = time.monotonic()
    assert (t1 - t0) >= 0.18


def test_parse_retry_after():
    """Verify parse_retry_after handles numeric seconds and HTTP date strings."""
    assert parse_retry_after("5") == 5.0
    assert parse_retry_after("2.5") == 2.5
    assert parse_retry_after(None) is None
    assert parse_retry_after("") is None
    assert parse_retry_after("invalid") is None

    # HTTP date format
    future = datetime.now(timezone.utc) + timedelta(seconds=10)
    http_date = future.strftime("%a, %d %b %Y %H:%M:%S GMT")
    parsed = parse_retry_after(http_date)
    assert parsed is not None
    assert 8.0 <= parsed <= 12.0


# ===========================================================================
# 2. HTTP 429 Retry & Backoff tests
# ===========================================================================

@respx.mock
@pytest.mark.asyncio
async def test_openf1_retry_on_429_with_retry_after():
    """When OpenF1 returns 429 with Retry-After, wait and retry successfully."""
    route = respx.get("https://api.openf1.org/v1/test_429").mock(
        side_effect=[
            httpx.Response(429, headers={"Retry-After": "0.05"}),
            httpx.Response(200, json=[{"status": "ok"}]),
        ]
    )

    data = await _get("/test_429")
    assert data == [{"status": "ok"}]
    assert len(route.calls) == 2


@respx.mock
@pytest.mark.asyncio
async def test_openf1_retry_on_429_exponential_backoff():
    """When OpenF1 returns 429 without Retry-After, exponential backoff retries and succeeds."""
    route = respx.get("https://api.openf1.org/v1/test_429_nobackoff").mock(
        side_effect=[
            httpx.Response(429),
            httpx.Response(200, json=[{"status": "recovered"}]),
        ]
    )

    data = await _get("/test_429_nobackoff")
    assert data == [{"status": "recovered"}]
    assert len(route.calls) == 2


@respx.mock
@pytest.mark.asyncio
async def test_openf1_retry_on_429_exhausted():
    """When OpenF1 returns 429 continuously, retries exhaust and raise 502."""
    respx.get("https://api.openf1.org/v1/test_429_exhausted").mock(
        return_value=httpx.Response(429, headers={"Retry-After": "0.01"})
    )

    with pytest.raises(Exception) as exc_info:
        await _get("/test_429_exhausted")
    assert "429" in str(exc_info.value) or "Rate limit" in str(exc_info.value)


# ===========================================================================
# 3. SingleFlight Concurrent Request Deduplication
# ===========================================================================

@respx.mock
@pytest.mark.asyncio
async def test_single_flight_deduplication():
    """Multiple concurrent calls for the exact same endpoint trigger only 1 upstream request."""
    call_count = 0

    async def mock_response(request):
        nonlocal call_count
        call_count += 1
        await asyncio.sleep(0.05)  # Simulate network latency so concurrent callers overlap
        return httpx.Response(200, json=[{"driver_number": 1, "name_acronym": "VER"}])

    respx.get("https://api.openf1.org/v1/drivers?session_key=5555").mock(side_effect=mock_response)

    # Launch 5 concurrent calls for the identical session key
    results = await asyncio.gather(
        _get("/drivers", {"session_key": 5555}),
        _get("/drivers", {"session_key": 5555}),
        _get("/drivers", {"session_key": 5555}),
        _get("/drivers", {"session_key": 5555}),
        _get("/drivers", {"session_key": 5555}),
    )

    # All 5 calls got the data
    assert len(results) == 5
    for r in results:
        assert r == [{"driver_number": 1, "name_acronym": "VER"}]

    # Upstream HTTP request was made ONLY once!
    assert call_count == 1


# ===========================================================================
# 4. Session Drivers Caching by Session Key
# ===========================================================================

@respx.mock
@pytest.mark.asyncio
async def test_session_drivers_cached_by_session_key():
    """get_session_drivers caches drivers by session key so multiple driver queries reuse it."""
    route = respx.get("https://api.openf1.org/v1/drivers?session_key=7777").respond(
        status_code=200,
        json=[
            {"driver_number": 1, "name_acronym": "VER"},
            {"driver_number": 4, "name_acronym": "NOR"},
        ],
    )

    # First call: hits upstream and caches
    d1 = await get_session_drivers(7777)
    assert len(d1) == 2
    assert len(route.calls) == 1

    # Second call for the same session: served from cache
    d2 = await get_session_drivers(7777)
    assert len(d2) == 2
    assert len(route.calls) == 1  # No additional upstream call!

    # Verify cache key exists
    cached = await cache.get("openf1:session_drivers:7777")
    assert cached is not None
    assert len(cached) == 2


# ===========================================================================
# 5. Do Not Cache Failed API Responses as Successful Empty Data
# ===========================================================================

@respx.mock
@pytest.mark.asyncio
async def test_do_not_cache_failed_drivers_response():
    """When /drivers fails upstream, do not store empty/failed data in cache."""
    respx.get("https://api.openf1.org/v1/drivers?session_key=8888").respond(status_code=500)

    with pytest.raises(Exception):
        await get_session_drivers(8888)

    # Cache must NOT have an entry for session 8888
    cached = await cache.get("openf1:session_drivers:8888")
    assert cached is None


@respx.mock
@pytest.mark.asyncio
async def test_do_not_cache_driver_race_when_laps_fail():
    """In get_driver_race_data, if laps request fails upstream, do not cache empty telemetry."""
    respx.get(url__startswith="https://api.openf1.org/v1/drivers").respond(
        status_code=200,
        json=[{"driver_number": 1, "name_acronym": "VER"}],
    )
    # Laps fail with 500 error
    respx.get(url__startswith="https://api.openf1.org/v1/laps").respond(status_code=500)
    respx.get(url__startswith="https://api.openf1.org/v1/stints").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.openf1.org/v1/sessions").respond(
        status_code=200,
        json=[{"date_start": "2024-03-02T15:00:00Z", "date_end": "2024-03-02T17:00:00Z"}],
    )

    data, note = await get_driver_race_data("VER", 6666)
    assert data.code == "VER"
    assert note is not None
    assert "laps" in note

    # Cache must NOT store the empty telemetry
    cached = await cache.get("openf1:driver_race:6666:VER")
    assert cached is None


# ===========================================================================
# 6. Driver race HTTP 429 recovery in full router flow
# ===========================================================================

@respx.mock
def test_driver_race_endpoint_recovers_from_transient_429(client):
    """
    Simulates the exact observed error:
    GET /drivers?session_key=11436 returns 429 on first attempt, then succeeds on retry.
    Verify the router returns HTTP 200 instead of HTTP 502!
    """
    drivers_route = respx.get("https://api.openf1.org/v1/drivers?session_key=11436").mock(
        side_effect=[
            httpx.Response(429, headers={"Retry-After": "0.05"}),
            httpx.Response(200, json=[{"driver_number": 1, "name_acronym": "VER"}]),
        ]
    )
    respx.get(url__startswith="https://api.openf1.org/v1/laps").respond(
        status_code=200,
        json=[{"lap_number": 1, "lap_duration": 90.5, "is_pit_out_lap": False, "is_pit_in_lap": False}],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/stints").respond(
        status_code=200,
        json=[{"stint_number": 1, "lap_start": 1, "lap_end": 10, "compound": "MEDIUM"}],
    )
    respx.get(url__startswith="https://api.openf1.org/v1/sessions").respond(
        status_code=200,
        json=[{
            "session_key": 11436,
            "session_name": "Race",
            "date_start": "2024-03-02T15:00:00Z",
            "date_end": "2024-03-02T17:00:00Z",
        }],
    )

    resp = client.get("/api/v1/drivers/VER/race?session=11436")
    assert resp.status_code == 200
    body = resp.json()
    assert body["data"]["code"] == "VER"
    assert len(drivers_route.calls) == 2
