"""AjraSakha farmer agent: answer from the knowledge base, else queue for an expert.

planner ─┬─ abusive_word_reply
         ├─ follow_up ─────────────────────────────┐
         ├─ ui_redirect (weather / mandi tabs)     │
         ├─ clarify (which crop?)                  │
         ├─ upload_reviewer_only → non_agriculture │
         └─ execute_plan (knowledge base + upload) │
                ├─ assemble_answer_body ───────────┤
                └─ empty_gdb_reply (expert queue) ─┴─ translate_answer
"""

from langchain_core.messages import AIMessage
from langgraph.graph import END, START, StateGraph

from ajrasakha.agents.agent_logging import configure_logging
from ajrasakha.agents.abusive_word_reply import abusive_word_reply_node
from ajrasakha.agents.assemble_answer_body import assemble_answer_body_node
from ajrasakha.agents.follow_up_node import follow_up_node
from ajrasakha.agents.non_agriculture_reply import non_agriculture_reply_node
from ajrasakha.agents.plan_executor import (
    execute_plan_node,
    route_after_execute,
    upload_reviewer_only_node,
)
from ajrasakha.agents.planner import clarify_node, planner_node, route_after_planner
from ajrasakha.agents.state import TRANSLATE_PATH_EMPTY_GDB, AjraSakhaState
from ajrasakha.agents.thread_logging import with_thread_logging
from ajrasakha.agents.translate_answer import translate_answer_node
from ajrasakha.agents.ui_redirect import ui_redirect_node


async def empty_gdb_reply_node(state: AjraSakhaState) -> dict:
    """Empty body; translate_answer adds the two-hour message and testing notice."""
    plan = {
        **(state.get("plan") or {}),
        "translate_path": TRANSLATE_PATH_EMPTY_GDB,
        "expert_queue": False,
    }
    return {
        "messages": [AIMessage(content="")],
        "plan": plan,
        "location": state.get("location"),
    }


def _build_graph():
    builder = StateGraph(AjraSakhaState)
    nodes = {
        "planner": planner_node,
        "clarify": clarify_node,
        "abusive_word_reply": abusive_word_reply_node,
        "follow_up": follow_up_node,
        "ui_redirect": ui_redirect_node,
        "upload_reviewer_only": upload_reviewer_only_node,
        "non_agriculture_reply": non_agriculture_reply_node,
        "execute_plan": execute_plan_node,
        "assemble_answer_body": assemble_answer_body_node,
        "empty_gdb_reply": empty_gdb_reply_node,
        "translate_answer": translate_answer_node,
    }
    for name, node in nodes.items():
        builder.add_node(name, with_thread_logging(node, name))

    builder.add_edge(START, "planner")
    builder.add_conditional_edges(
        "planner",
        route_after_planner,
        [
            "abusive_word_reply",
            "follow_up",
            "ui_redirect",
            "clarify",
            "upload_reviewer_only",
            "execute_plan",
        ],
    )
    builder.add_conditional_edges(
        "execute_plan",
        route_after_execute,
        ["assemble_answer_body", "empty_gdb_reply", "translate_answer"],
    )
    builder.add_edge("upload_reviewer_only", "non_agriculture_reply")
    builder.add_edge("follow_up", "translate_answer")
    builder.add_edge("assemble_answer_body", "translate_answer")
    builder.add_edge("empty_gdb_reply", "translate_answer")
    for name in ("clarify", "abusive_word_reply", "ui_redirect", "non_agriculture_reply", "translate_answer"):
        builder.add_edge(name, END)
    return builder.compile()


configure_logging()
graph = _build_graph()
