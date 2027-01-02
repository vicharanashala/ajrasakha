"""Offline unit tests for IndicOCR vLLM recognizer and FastAPI server (#1505, #1517)."""

from __future__ import annotations

import importlib.util
import sys
import types
from pathlib import Path
from unittest.mock import MagicMock

from fastapi.testclient import TestClient

INDIC_OCR_DIR = Path(__file__).resolve().parents[2] / "models" / "indic-ocr"


def _install_fake_vllm_deps(monkeypatch):
    class FakeRecognizerConfig:
        def __init__(self, **kw):
            self.temperature = kw.get("temperature", 0.0)
            self.max_tokens = kw.get("max_tokens", 1024)
            self.dtype = kw.get("dtype", "bfloat16")
            self.max_model_len = kw.get("max_model_len", 4096)
            self.gpu_memory_utilization = kw.get("gpu_memory_utilization", 0.85)
            self.enforce_eager = kw.get("enforce_eager", False)
            self.batch_size = kw.get("batch_size", 2)

        def merged(self, **overrides):
            data = dict(self.__dict__)
            for k, v in overrides.items():
                if v is not None:
                    data[k] = v
            return FakeRecognizerConfig(**data)

    class FakeIndicBlockOCR:
        def __init__(self, backend, config):
            self.backend = backend
            self.config = config

        def run(self, image_path, layout_res):
            return types.SimpleNamespace(
                as_record=lambda: {"image": image_path, "width": 800, "height": 600, "blocks": layout_res},
                markdown="# Sample Heading",
            )

    class FakeIndicDocLayout:
        def __init__(self, ckpt):
            self.ckpt = ckpt

        def detect(self, image_path):
            return [{"order": 1, "label": "text", "text": "hello"}]

    class FakeLLM:
        instances = []

        def __init__(self, **kwargs):
            self.kwargs = kwargs
            self.generate_calls = []
            FakeLLM.instances.append(self)

        def generate(self, prompts, sampling, use_tqdm=False):
            self.generate_calls.append(prompts)
            return [
                types.SimpleNamespace(outputs=[types.SimpleNamespace(text=f" decoded_{idx} ")])
                for idx, _ in enumerate(prompts)
            ]

    class FakeAutoProcessor:
        @staticmethod
        def from_pretrained(ckpt):
            proc = MagicMock()
            proc.apply_chat_template.side_effect = (
                lambda msgs, add_generation_prompt=True, tokenize=False: f"PROMPT:{msgs[0]['content'][1]['text']}"
            )
            return proc

    monkeypatch.setitem(
        sys.modules,
        "idp_offline",
        types.SimpleNamespace(IndicBlockOCR=FakeIndicBlockOCR, IndicDocLayout=FakeIndicDocLayout),
    )
    monkeypatch.setitem(
        sys.modules,
        "idp_recognizer",
        types.SimpleNamespace(CropRequest=lambda prompt, image: types.SimpleNamespace(prompt=prompt, image=image)),
    )
    monkeypatch.setitem(sys.modules, "idp_types", types.SimpleNamespace(RecognizerConfig=FakeRecognizerConfig))
    monkeypatch.setitem(
        sys.modules,
        "transformers",
        types.SimpleNamespace(AutoProcessor=FakeAutoProcessor),
    )
    monkeypatch.setitem(
        sys.modules,
        "vllm",
        types.SimpleNamespace(LLM=FakeLLM, SamplingParams=lambda **kw: kw),
    )
    return FakeLLM


def test_sc_ocr_001_vllm_recognizer_batches_requests_and_formats_parse_output(monkeypatch):
    """SC-OCR-001: VllmRecognizer batches crop prompts, parses via VllmIndicOCR, and honors GPU utilization env."""
    fake_llm_cls = _install_fake_vllm_deps(monkeypatch)
    monkeypatch.setenv("VLLM_GPU_MEMORY_UTILIZATION", "0.72")

    spec = importlib.util.spec_from_file_location("vllm_recognizer", INDIC_OCR_DIR / "vllm_recognizer.py")
    mod = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(mod)

    ocr_system = mod.VllmIndicOCR("/tmp/repo")
    assert ocr_system.ocr.backend.config.gpu_memory_utilization == 0.72

    reqs = [
        types.SimpleNamespace(prompt="p1", image="img1"),
        types.SimpleNamespace(prompt="p2", image="img2"),
        types.SimpleNamespace(prompt="p3", image="img3"),
    ]
    out = ocr_system.ocr.backend.transcribe(reqs)
    assert out == ["decoded_0", "decoded_1", "decoded_0"]
    assert len(fake_llm_cls.instances[-1].generate_calls) == 2

    parsed = ocr_system.parse("page.png")
    assert parsed["markdown"] == "# Sample Heading"
    assert parsed["width"] == 800
    assert parsed["height"] == 600

    ocr_system.ocr.backend.close()
    assert ocr_system.ocr.backend._llm is None
    assert ocr_system.ocr.backend._processor is None


def test_ec_ocr_001_server_health_and_uninitialized_parser_return_expected_codes(monkeypatch):
    """EC-OCR-001 [EDGE CASE]: IndicOCR FastAPI server reports /health ok and returns 503 when model is not warm."""
    monkeypatch.setitem(sys.modules, "indic_ocr", types.SimpleNamespace(IndicOCR=object))
    spec = importlib.util.spec_from_file_location("indic_ocr_server_test", INDIC_OCR_DIR / "server.py")
    srv = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(srv)

    # Clear parser to test 503 guard cleanly without lifespan warm-up
    srv._parser = None
    client = TestClient(srv.app)
    health_res = client.get("/health")
    assert health_res.status_code == 200
    assert health_res.json() == {"status": "ok", "recognizer": "vllm"}

    parse_res = client.post("/parse", files={"image": ("sample.png", b"not-an-image", "image/png")})
    assert parse_res.status_code == 503
