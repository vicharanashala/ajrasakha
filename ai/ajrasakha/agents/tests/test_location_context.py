"""Tests for location field resolution and query state extraction."""

import pytest

from ajrasakha.agents.location_context import (
    extract_state_from_text,
    resolve_location_field,
)


def test_resolve_location_field_prefers_explicit_over_thread():
    assert resolve_location_field("Kerala", "Punjab") == "Kerala"
    assert resolve_location_field("all", "Punjab") == "Punjab"
    assert resolve_location_field("Not specified", "Punjab") == "Punjab"
    assert resolve_location_field(None, "Punjab") == "Punjab"
    assert resolve_location_field(None, None, default="all") == "all"


def test_extract_state_from_text_common_typos():
    assert extract_state_from_text("How can I grow paddy in kottayam kerla?") == "Kerala"
    assert extract_state_from_text("Weather in Ludhiana Punjab") == "Punjab"
