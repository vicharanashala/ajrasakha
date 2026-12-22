"""Pytest configuration for offline multilingual evaluation tests."""

from __future__ import annotations

import dotenv


def pytest_configure(config) -> None:  # noqa: ARG001
    """Prevent module-import load_dotenv() calls from reading host .env files during offline tests."""
    dotenv.load_dotenv = lambda *args, **kwargs: False
