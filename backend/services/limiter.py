"""
Rate limiting and concurrency control for external APIs.
Implements:
- OpenF1RateLimiter: Sliding window rate limiter enforcing free-tier limits
  (max 3 req/sec, max 30 req/min) with HTTP 429 cooldown support.
- SingleFlight: Deduplicates identical in-flight concurrent requests.
- parse_retry_after: Parses Retry-After header (seconds or HTTP date).
"""
from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import time
from typing import Any, Callable, Coroutine, Optional


def parse_retry_after(header_val: Optional[str]) -> Optional[float]:
    """Parse Retry-After header as numeric seconds or HTTP-date."""
    if not header_val:
        return None
    header_val = header_val.strip()
    try:
        val = float(header_val)
        return max(0.0, val)
    except ValueError:
        pass
    try:
        from email.utils import parsedate_to_datetime
        dt = parsedate_to_datetime(header_val)
        if dt:
            now = datetime.now(timezone.utc)
            delta = (dt - now).total_seconds()
            return max(0.0, delta)
    except Exception:
        pass
    return None


class OpenF1RateLimiter:
    """
    Thread-safe and asyncio-safe rate limiter enforcing:
      - Burst limit: max_per_second (default 3)
      - Sustained limit: max_per_minute (default 30)
      - Cooldown tracking when HTTP 429 is encountered
    """

    def __init__(
        self,
        max_per_second: int = 3,
        max_per_minute: int = 30,
    ) -> None:
        self.max_per_second = max_per_second
        self.max_per_minute = max_per_minute
        self.second_window: list[float] = []
        self.minute_window: list[float] = []
        self._cooldown_until: float = 0.0
        self._lock = asyncio.Lock()

    def set_cooldown(self, seconds: float) -> None:
        """Enforce a temporary cooldown (e.g. from Retry-After header)."""
        now = time.monotonic()
        self._cooldown_until = max(self._cooldown_until, now + max(0.0, seconds))

    def reset(self) -> None:
        """Clear all windows and cooldowns (useful for test isolation)."""
        self.second_window.clear()
        self.minute_window.clear()
        self._cooldown_until = 0.0
        self._lock = asyncio.Lock()

    async def acquire(self) -> None:
        """Wait until a request slot is available under both second and minute limits."""
        while True:
            async with self._lock:
                now = time.monotonic()

                # Honor active 429 cooldown if present
                wait_cd = 0.0
                if self._cooldown_until > now:
                    wait_cd = self._cooldown_until - now

                # Slide windows
                self.second_window = [t for t in self.second_window if now - t < 1.0]
                self.minute_window = [t for t in self.minute_window if now - t < 60.0]

                wait_sec = wait_cd
                if len(self.second_window) >= self.max_per_second:
                    wait_sec = max(wait_sec, (self.second_window[0] + 1.0) - now)
                if len(self.minute_window) >= self.max_per_minute:
                    wait_sec = max(wait_sec, (self.minute_window[0] + 60.0) - now)

                if wait_sec <= 0.0:
                    # Slot granted under lock
                    self.second_window.append(now)
                    self.minute_window.append(now)
                    return

            # Sleep OUTSIDE the lock so other tasks are not serialized/blocked while waiting
            await asyncio.sleep(wait_sec + 0.005)


class SingleFlight:
    """
    Prevents duplicate concurrent upstream requests for identical keys.
    Subsequent callers await the in-flight leader rather than making duplicate calls.
    """

    def __init__(self) -> None:
        self._in_flight: dict[str, asyncio.Future] = {}
        self._lock = asyncio.Lock()

    def reset(self) -> None:
        """Clear all in-flight entries (useful for test isolation)."""
        self._in_flight.clear()
        self._lock = asyncio.Lock()

    async def execute(self, key: str, coro_fn: Callable[[], Coroutine[Any, Any, Any]]) -> Any:
        async with self._lock:
            if key in self._in_flight:
                fut = self._in_flight[key]
                leader = False
            else:
                loop = asyncio.get_running_loop()
                fut = loop.create_future()
                # Suppress "Future exception was never retrieved" if no followers await fut
                fut.add_done_callback(lambda f: f.exception() if not f.cancelled() else None)
                self._in_flight[key] = fut
                leader = True

        if not leader:
            return await asyncio.shield(fut)

        try:
            result = await coro_fn()
            if not fut.done():
                fut.set_result(result)
            return result
        except BaseException as exc:
            if not fut.done():
                fut.set_exception(exc)
            raise
        finally:
            async with self._lock:
                self._in_flight.pop(key, None)
