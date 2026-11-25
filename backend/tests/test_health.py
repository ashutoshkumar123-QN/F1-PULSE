"""
Tests for /api/v1/health endpoint.
"""
import pytest
import respx
import httpx


@respx.mock
def test_health_all_ok(client):
    respx.get(url__startswith="https://api.jolpi.ca/ergast/f1/current.json").respond(status_code=200, json={})
    respx.get(url__startswith="https://api.openf1.org/v1/sessions").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.open-meteo.com/v1/forecast").respond(status_code=200, json={})

    resp = client.get("/api/v1/health")
    assert resp.status_code == 200
    body = resp.json()

    assert "data" in body
    assert "meta" in body
    assert body["meta"]["source"] == "backend"
    assert body["data"]["status"] == "ok"
    assert len(body["data"]["providers"]) == 3
    assert all(p["ok"] for p in body["data"]["providers"])


@respx.mock
def test_health_degraded(client):
    respx.get(url__startswith="https://api.jolpi.ca/ergast/f1/current.json").respond(status_code=500)
    respx.get(url__startswith="https://api.openf1.org/v1/sessions").respond(status_code=200, json=[])
    respx.get(url__startswith="https://api.open-meteo.com/v1/forecast").respond(status_code=200, json={})

    resp = client.get("/api/v1/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["data"]["status"] == "degraded"
