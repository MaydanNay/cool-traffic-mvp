"""Общие фикстуры для изоляции тестов от локального .env."""
import pytest


@pytest.fixture(autouse=True)
def _isolate_api_token_env(monkeypatch):
    """Сбрасывает API_TOKEN из локального .env перед каждым тестом."""
    monkeypatch.delenv("API_TOKEN", raising=False)
