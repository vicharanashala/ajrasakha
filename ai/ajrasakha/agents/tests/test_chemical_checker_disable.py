"""Tests for ENABLE_CHEMICAL_CHECKER kill switch in plan_executor."""

from __future__ import annotations

import json

import pytest
from langchain_core.messages import HumanMessage, ToolMessage

from ajrasakha.agents.plan_executor import (
    ENABLE_CHEMICAL_CHECKER,
)
from ajrasakha.agents.prompts import PLANNER_SYSTEM_PROMPT


def test_planner_prompt_says_chemical_checker_disabled():
    assert "chemical_checker" in PLANNER_SYSTEM_PROMPT.lower()
    assert "always leave false" in PLANNER_SYSTEM_PROMPT.lower()
