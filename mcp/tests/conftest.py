"""Shared test helpers, module isolation, and lightweight dependency shims for Layer 1 MCP tests."""

from __future__ import annotations

import importlib
import math
import os
import sys
import types
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator
from unittest.mock import MagicMock

MCP_ROOT = Path(__file__).resolve().parent.parent
MCP_CONTAINERS_DIR = MCP_ROOT / "mcp_containers"
OTHER_MARKETS_DIR = MCP_ROOT / "other_markets"

# Safe dummy defaults so import-time checks never crash before test mocks take over
os.environ.setdefault("MONGODB_URI", "mongodb://localhost:27017")
os.environ.setdefault("REVIEWER_MONGODB_URI", "mongodb://localhost:27017")
os.environ.setdefault("REVIEWER_MONGODB_DATABASE", "test_agriai")
os.environ.setdefault("REVIEWER_MONGODB_COLLECTION", "questions")
os.environ.setdefault("REVIEWER_MONGODB_INDEX", "test_vector_index")
os.environ.setdefault("POP_MONGODB_COLLECTION", "pop_test")
os.environ.setdefault("EMBEDDING_MODEL", "BAAI/bge-large-en-v1.5")
os.environ.setdefault("DEVICE", "cpu")

_CONFLICTING_LOCAL_MODULES = {
    "constants",
    "models",
    "functions",
    "common",
    "server",
    "mcp_app",
    "api_app",
    "golden_query_function",
    "chemical_guard",
    "data",
    "service",
    "metadata_cache",
    "retrieval",
    "pop_service",
    "embedding_client",
    "logging_config",
    "domains",
    "reviewer_values",
    "crop_name_lookup",
    "crop_variants",
    "reviewer_rag_tool",
    "context_validator",
    "crop_requirement_validator",
    "reviewer_exact_match",
    "normalised_crop_names",
    "vector_retrieval",
    "commodities",
    "market_data_gov",
    "spices_board",
    "azadpur_apmc",
    "get_data",
    "unified_mandi_prices",
    "pop",
    "gd",
    "faq",
    "market",
    "weather",
    "server_agmarknet",
    "review_search_mcp",
    "reviewer_mcp",
}


def install_lightweight_optional_stubs() -> None:
    """Install minimal pure-Python shims ONLY for heavy/absent optional packages."""
    # 1. Minimal numpy shim if numpy is not installed
    if "numpy" not in sys.modules:
        try:
            importlib.import_module("numpy")
        except ImportError:
            np_mod = types.ModuleType("numpy")

            class _FakeArray(list):
                def reshape(self, *args):
                    return self

                @property
                def shape(self):
                    if self and isinstance(self[0], list):
                        return (len(self), len(self[0]))
                    return (len(self),)

            def _to_list(x):
                if isinstance(x, _FakeArray):
                    return list(x)
                if isinstance(x, (list, tuple)):
                    return [list(v) if isinstance(v, (list, tuple)) else float(v) for v in x]
                return [float(x)]

            def array(x, dtype=None):
                return _FakeArray(_to_list(x))

            def asarray(x, dtype=None):
                return _FakeArray(_to_list(x))

            def dot(a, b):
                va = [float(x) for x in a]
                vb = [float(x) for x in b]
                return sum(x * y for x, y in zip(va, vb))

            def _norm(a):
                va = [float(x) for x in a]
                return math.sqrt(sum(x * x for x in va))

            linalg_mod = types.ModuleType("numpy.linalg")
            linalg_mod.norm = _norm

            np_mod.ndarray = _FakeArray
            np_mod.float32 = float
            np_mod.array = array
            np_mod.asarray = asarray
            np_mod.dot = dot
            np_mod.linalg = linalg_mod
            sys.modules["numpy"] = np_mod
            sys.modules["numpy.linalg"] = linalg_mod

    # 2. sklearn cosine_similarity shim if absent
    if "sklearn" not in sys.modules:
        try:
            importlib.import_module("sklearn.metrics.pairwise")
        except ImportError:
            sk_mod = types.ModuleType("sklearn")
            sk_metrics = types.ModuleType("sklearn.metrics")
            sk_pair = types.ModuleType("sklearn.metrics.pairwise")

            def cosine_similarity(a, b):
                va = a[0] if (a and isinstance(a[0], (list, tuple))) else a
                vb = b[0] if (b and isinstance(b[0], (list, tuple))) else b
                va_f = [float(x) for x in va]
                vb_f = [float(x) for x in vb]
                na = math.sqrt(sum(x * x for x in va_f))
                nb = math.sqrt(sum(x * x for x in vb_f))
                val = 0.0 if (na == 0 or nb == 0) else sum(x * y for x, y in zip(va_f, vb_f)) / (na * nb)
                return [[val]]

            sk_pair.cosine_similarity = cosine_similarity
            sk_metrics.pairwise = sk_pair
            sk_mod.metrics = sk_metrics
            sys.modules["sklearn"] = sk_mod
            sys.modules["sklearn.metrics"] = sk_metrics
            sys.modules["sklearn.metrics.pairwise"] = sk_pair

    # 3. sentence_transformers shim if absent
    if "sentence_transformers" not in sys.modules:
        try:
            importlib.import_module("sentence_transformers")
        except ImportError:
            st_mod = types.ModuleType("sentence_transformers")

            class _StubSentenceTransformer:
                def __init__(self, *args, **kwargs):
                    self.model_name = args[0] if args else "stub"

                def encode(self, text, normalize_embeddings=True):
                    import numpy as np

                    return np.array([0.6, 0.8, 0.0])

            st_mod.SentenceTransformer = _StubSentenceTransformer
            sys.modules["sentence_transformers"] = st_mod

    # 4. llama_index & llama_cloud shims if absent
    if "llama_index" not in sys.modules:
        try:
            importlib.import_module("llama_index.core")
        except ImportError:
            li_mod = types.ModuleType("llama_index")
            li_mod.__path__ = []
            li_core = types.ModuleType("llama_index.core")
            li_core.__path__ = []
            li_settings = types.ModuleType("llama_index.core.settings")
            li_prompts = types.ModuleType("llama_index.core.prompts")
            li_base = types.ModuleType("llama_index.core.base")
            li_base.__path__ = []
            li_base_ret = types.ModuleType("llama_index.core.base.base_retriever")
            li_schema = types.ModuleType("llama_index.core.schema")
            li_emb = types.ModuleType("llama_index.embeddings")
            li_emb.__path__ = []
            li_emb_hf = types.ModuleType("llama_index.embeddings.huggingface")
            li_vs = types.ModuleType("llama_index.vector_stores")
            li_vs.__path__ = []
            li_vs_mg = types.ModuleType("llama_index.vector_stores.mongodb")

            class _Settings:
                embed_model = None

            class _PromptTemplate:
                def __init__(self, template="", *args, **kwargs):
                    self.template = template

            class _FakeHFEmbedding:
                def __init__(self, *args, **kwargs):
                    pass

                def get_text_embedding(self, text: str):
                    return [0.1, 0.2, 0.3]

            class _FakeVectorStoreIndex:
                @classmethod
                def from_vector_store(cls, vs):
                    return cls()

                def as_retriever(self, similarity_top_k=3):
                    return MagicMock()

            class _NodeWithScore:
                def __init__(self, text="", metadata=None, score=0.9):
                    self.text = text
                    self.metadata = metadata or {}
                    self.score = score

            li_core.Settings = _Settings
            li_core.VectorStoreIndex = _FakeVectorStoreIndex
            li_core.PromptTemplate = _PromptTemplate
            li_settings.Settings = _Settings
            li_prompts.PromptTemplate = _PromptTemplate
            li_base_ret.BaseRetriever = object
            li_schema.NodeWithScore = _NodeWithScore
            li_emb_hf.HuggingFaceEmbedding = _FakeHFEmbedding
            li_vs_mg.MongoDBAtlasVectorSearch = MagicMock()

            sys.modules["llama_index"] = li_mod
            sys.modules["llama_index.core"] = li_core
            sys.modules["llama_index.core.settings"] = li_settings
            sys.modules["llama_index.core.prompts"] = li_prompts
            sys.modules["llama_index.core.base"] = li_base
            sys.modules["llama_index.core.base.base_retriever"] = li_base_ret
            sys.modules["llama_index.core.schema"] = li_schema
            sys.modules["llama_index.embeddings"] = li_emb
            sys.modules["llama_index.embeddings.huggingface"] = li_emb_hf
            sys.modules["llama_index.vector_stores"] = li_vs
            sys.modules["llama_index.vector_stores.mongodb"] = li_vs_mg

    if "llama_cloud" not in sys.modules:
        try:
            importlib.import_module("llama_cloud")
        except ImportError:
            lc_mod = types.ModuleType("llama_cloud")
            lc_mod.TextNode = object
            sys.modules["llama_cloud"] = lc_mod

    # 5. bs4 minimal shim if absent (only when needed for import)
    if "bs4" not in sys.modules:
        try:
            importlib.import_module("bs4")
        except ImportError:
            bs4_mod = types.ModuleType("bs4")

            class _FakeBeautifulSoup:
                def __init__(self, html="", parser="html.parser"):
                    self.html = html

                def find(self, *args, **kwargs):
                    return None

                def select(self, *args, **kwargs):
                    return []

            bs4_mod.BeautifulSoup = _FakeBeautifulSoup
            sys.modules["bs4"] = bs4_mod

    # 6. playwright shim if absent (for other_markets/server.py import)
    if "playwright" not in sys.modules:
        try:
            importlib.import_module("playwright.async_api")
        except ImportError:
            pw_mod = types.ModuleType("playwright")
            pw_async = types.ModuleType("playwright.async_api")
            pw_async.async_playwright = MagicMock()
            pw_mod.async_api = pw_async
            sys.modules["playwright"] = pw_mod
            sys.modules["playwright.async_api"] = pw_async


install_lightweight_optional_stubs()


@contextmanager
def isolated_container_env(
    container_dir: Path,
    *,
    mock_pymongo: bool = False,
) -> Iterator[Path]:
    """Temporarily isolate sys.path and local module cache for a specific MCP container."""
    saved_sys_path = list(sys.path)
    saved_modules: dict[str, Any] = {}

    for name in list(sys.modules.keys()):
        if name in _CONFLICTING_LOCAL_MODULES:
            saved_modules[name] = sys.modules.pop(name)

    sys.path.insert(0, str(container_dir))

    patch_targets = []
    if mock_pymongo:
        import pymongo

        orig_mongo = pymongo.MongoClient
        fake_client = MagicMock()
        fake_client.server_info.return_value = {"ok": 1}
        pymongo.MongoClient = MagicMock(return_value=fake_client)
        patch_targets.append((pymongo, "MongoClient", orig_mongo))

    try:
        yield container_dir
    finally:
        for mod, attr, orig in patch_targets:
            setattr(mod, attr, orig)
        # Remove modules loaded from this container to avoid cross-container pollution
        for name in list(sys.modules.keys()):
            if name in _CONFLICTING_LOCAL_MODULES:
                sys.modules.pop(name, None)
        sys.modules.update(saved_modules)
        sys.path[:] = saved_sys_path


def load_from_dir(
    target_dir: Path,
    module_name: str,
    *,
    mock_pymongo: bool = False,
) -> tuple[Any, dict[str, Any]]:
    """Import a module inside an isolated container directory and return (module, sibling_modules_snapshot)."""
    with isolated_container_env(target_dir, mock_pymongo=mock_pymongo):
        mod = importlib.import_module(module_name)
        snapshot = {
            name: m
            for name, m in sys.modules.items()
            if name in _CONFLICTING_LOCAL_MODULES or name == module_name
        }
        return mod, snapshot
