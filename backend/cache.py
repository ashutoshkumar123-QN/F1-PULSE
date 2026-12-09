"""
F1 PULSE Backend — Simple asyncio-safe TTL cache.
"""
from __future__ import annotations

import asyncio
import time
from typing import Any, Optional


class TTLCache:
    """In-process TTL cache using a plain dict protected by an asyncio.Lock."""

    def __init__(self) -> None:
        self._store: dict[str, tuple[Any, float]] = {}  # key -> (value, expires_at)
        self._lock = asyncio.Lock()

    async def get(self, key: str) -> Optional[Any]:
        async with self._lock:
            entry = self._store.get(key)
            if entry is None:
                return None
            value, expires_at = entry
            if time.monotonic() > expires_at:
                del self._store[key]
                return None
            return value

    async def set(self, key: str, value: Any, ttl_seconds: int) -> None:
        async with self._lock:
            self._store[key] = (value, time.monotonic() + ttl_seconds)

    async def invalidate(self, key: str) -> None:
        async with self._lock:
            self._store.pop(key, None)

    def clear_sync(self) -> None:
        """Synchronously clear the cache store (for test resets)."""
        self._store.clear()
        self._lock = asyncio.Lock()

    async def clear(self) -> None:
        async with self._lock:
            self._store.clear()


# Module-level singleton
cache = TTLCache()
