"""Polite, cached HTTP for the importer.

Responses are cached on disk keyed by URL+params so re-running a stage makes
no network calls; a per-host minimum interval keeps us within public API
etiquette. A generic User-Agent is used (no personal contact details).
"""

from __future__ import annotations

import hashlib
import json
import threading
import time
from pathlib import Path
from typing import Any

import httpx
import orjson

USER_AGENT = "BookmarkedCatalogueBuilder/1.0 (personal, non-commercial; +https://openlibrary.org/developers)"


class CachedClient:
    def __init__(self, cache_dir: Path, min_interval: dict[str, float] | None = None):
        self.cache_dir = cache_dir
        cache_dir.mkdir(parents=True, exist_ok=True)
        self.client = httpx.Client(headers={"User-Agent": USER_AGENT}, timeout=120, follow_redirects=True)
        self.min_interval = min_interval or {}
        self._last: dict[str, float] = {}
        self._lock = threading.Lock()
        self.network_calls = 0

    def _key(self, method: str, url: str, params: dict | None, data: dict | None) -> Path:
        raw = json.dumps([method, url, params or {}, data or {}], sort_keys=True).encode()
        h = hashlib.sha256(raw).hexdigest()
        return self.cache_dir / h[:2] / f"{h}.json"

    def _throttle(self, host: str) -> None:
        gap = self.min_interval.get(host, 0.5)
        with self._lock:
            wait = self._last.get(host, 0) + gap - time.monotonic()
            if wait > 0:
                time.sleep(wait)
            self._last[host] = time.monotonic()

    def get_json(self, url: str, params: dict | None = None, *, method: str = "GET",
                 data: dict | None = None, headers: dict | None = None, cache: bool = True,
                 retries: int = 6) -> Any:
        path = self._key(method, url, params, data)
        if cache and path.exists():
            return orjson.loads(path.read_bytes())
        host = httpx.URL(url).host
        for attempt in range(retries):
            self._throttle(host)
            try:
                self.network_calls += 1
                r = self.client.request(method, url, params=params, data=data, headers=headers)
                if r.status_code == 404:
                    return None
                if r.status_code in (429, 500, 502, 503, 504):
                    retry_after = float(r.headers.get("retry-after", 0) or 0)
                    time.sleep(max(retry_after, 2 ** attempt * 2))
                    continue
                r.raise_for_status()
                payload = r.json()
                if cache:
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_bytes(orjson.dumps(payload))
                return payload
            except (httpx.TransportError, json.JSONDecodeError, ValueError):
                time.sleep(2 ** attempt * 2)
        raise RuntimeError(f"giving up on {url} {params}")
