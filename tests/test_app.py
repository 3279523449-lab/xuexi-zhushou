from __future__ import annotations

import json
from pathlib import Path

import pytest
import requests

import app as app_module


PROJECT_ROOT = Path(__file__).resolve().parents[1]
TEST_KEY = "sk-test-never-leak-123456"
TEST_SESSION = "f7eea37f0c734c20998a021b688d6de2"


class FakeResponse:
    def __init__(
        self,
        *,
        status_code: int = 200,
        headers: dict[str, str] | None = None,
        lines: list[bytes] | None = None,
        json_body: object | None = None,
        stream_error: Exception | None = None,
    ) -> None:
        self.status_code = status_code
        self.headers = headers or {}
        self._lines = lines or []
        self._json_body = json_body
        self._stream_error = stream_error
        self.closed = False

    def iter_lines(self, chunk_size: int = 512, decode_unicode: bool = False):
        assert chunk_size == 1
        assert decode_unicode is False
        if self._stream_error:
            raise self._stream_error
        yield from self._lines

    def json(self):
        if isinstance(self._json_body, Exception):
            raise self._json_body
        if self._json_body is None:
            raise ValueError("no json")
        return self._json_body

    def close(self) -> None:
        self.closed = True


def sse_frame(payload: object, *, event: str = "result", ident: int = 1) -> list[bytes]:
    return [
        f"id:{ident}".encode(),
        f"event:{event}".encode(),
        b":HTTP_STATUS/200",
        f"data:{json.dumps(payload, ensure_ascii=False)}".encode(),
        b"",
    ]


def parse_sse(text: str) -> list[tuple[str, dict]]:
    events: list[tuple[str, dict]] = []
    for block in text.strip().split("\n\n"):
        event = "message"
        data_lines: list[str] = []
        for line in block.splitlines():
            if line.startswith("event:"):
                event = line[6:].strip()
            elif line.startswith("data:"):
                data_lines.append(line[5:].lstrip())
        if data_lines:
            events.append((event, json.loads("\n".join(data_lines))))
    return events


def install_post(monkeypatch: pytest.MonkeyPatch, responses: list[FakeResponse] | FakeResponse):
    calls: list[dict] = []
    queue = responses if isinstance(responses, list) else [responses]

    def fake_post(url, **kwargs):
        calls.append({"url": url, **kwargs})
        if not queue:
            raise AssertionError("Unexpected upstream request")
        result = queue.pop(0)
        if isinstance(result, Exception):
            raise result
        return result

    monkeypatch.setattr(app_module.requests, "post", fake_post)
    return calls


@pytest.fixture(autouse=True)
def configured_environment(monkeypatch: pytest.MonkeyPatch):
    app_module.app.config.update(TESTING=True)
    app_module.limiter.reset()
    monkeypatch.setenv("DASHSCOPE_API_KEY", TEST_KEY)
    monkeypatch.delenv("BAILIAN_APP_ID", raising=False)
    monkeypatch.delenv("DASHSCOPE_API_BASE", raising=False)
    monkeypatch.delenv("BAILIAN_MODEL_LABEL", raising=False)
    monkeypatch.delenv("MAX_MESSAGE_CHARS", raising=False)
    monkeypatch.delenv("CHAT_RATE_LIMIT", raising=False)
    monkeypatch.delenv("CHAT_RATE_WINDOW", raising=False)
    monkeypatch.delenv("UPSTREAM_CONNECT_TIMEOUT", raising=False)
    monkeypatch.delenv("UPSTREAM_READ_TIMEOUT", raising=False)
    yield
    app_module.limiter.reset()


@pytest.fixture
def client():
    return app_module.app.test_client()


def test_index_is_served_with_security_headers(client):
    response = client.get("/")

    assert response.status_code == 200
    assert response.content_type.startswith("text/html")
    page = response.get_data(as_text=True)
    assert "学习助手" in page
    assert "把不懂的" in page
    assert 'id="composerForm"' in page
    assert 'id="conversation"' in page
    assert "vendor/katex/katex.min.css" in page
    assert "vendor/katex/katex.min.js" in page
    assert "cdn.jsdelivr.net" not in page
    assert "script-src 'self'" in response.headers["Content-Security-Policy"]
    assert "style-src 'self' 'unsafe-inline'" in response.headers["Content-Security-Policy"]
    assert response.headers["X-Content-Type-Options"] == "nosniff"
    assert response.headers["X-Frame-Options"] == "DENY"
    assert response.headers["Referrer-Policy"] == "no-referrer"


def test_frontend_never_contains_app_id_or_secret_material():
    frontend_files = [
        PROJECT_ROOT / "templates" / "index.html",
        *list((PROJECT_ROOT / "static").rglob("*")),
    ]
    combined = "\n".join(
        path.read_text(encoding="utf-8")
        for path in frontend_files
        if path.is_file() and path.suffix in {".html", ".js", ".css", ".svg"}
    )
    folded = combined.lower()

    assert "9755beddfa9242bfae886289f43bcf2b" not in folded
    assert "dashscope" not in folded
    assert "bailian" not in folded
    assert "api_key" not in folded
    assert "app_id" not in folded
    assert "sk-" not in folded
    assert "authorization" not in folded
    assert "/api/v1/apps/" not in folded


def test_health_hides_backend_configuration(client):
    response = client.get("/api/health")

    assert response.status_code == 200
    assert response.get_json() == {
        "status": "ok",
        "configured": True,
        "model": "Qwen3.8-Flash",
    }
    raw = response.get_data(as_text=True)
    assert TEST_KEY not in raw
    assert "9755beddfa9242bfae886289f43bcf2b" not in raw
    assert response.headers["Cache-Control"] == "no-store"


def test_health_reports_missing_key_without_leaking_details(client, monkeypatch):
    monkeypatch.delenv("DASHSCOPE_API_KEY")

    response = client.get("/api/health")

    assert response.status_code == 200
    assert response.get_json()["configured"] is False


def test_chat_requires_server_side_key(client, monkeypatch):
    monkeypatch.delenv("DASHSCOPE_API_KEY")
    calls = install_post(monkeypatch, [])

    response = client.post("/api/chat", json={"message": "你好"})

    assert response.status_code == 503
    assert response.get_json()["error"]["code"] == "not_configured"
    assert calls == []
    assert "sk-" not in response.get_data(as_text=True)


@pytest.mark.parametrize(
    ("kwargs", "status", "code"),
    [
        ({"data": "hello", "content_type": "text/plain"}, 415, "unsupported_media_type"),
        ({"json": {"message": "   "}}, 400, "empty_message"),
        ({"json": {"message": "问" * 4001}}, 400, "message_too_long"),
        ({"json": {"message": "你好", "session_id": "../bad"}}, 400, "invalid_session"),
        ({"json": {"message": 123}}, 400, "empty_message"),
    ],
)
def test_chat_validates_user_input(client, kwargs, status, code):
    response = client.post("/api/chat", **kwargs)

    assert response.status_code == status
    assert response.get_json()["error"]["code"] == code


def test_chat_streams_normalised_sse_and_keeps_secret_on_server(client, monkeypatch):
    frames = sse_frame({"output": {"session_id": TEST_SESSION, "text": "", "finish_reason": "null"}}, ident=1)
    frames += sse_frame({"output": {"session_id": TEST_SESSION, "text": "你好", "finish_reason": "null"}}, ident=2)
    frames += sse_frame({"output": {"session_id": TEST_SESSION, "text": "，同学！", "finish_reason": "stop"}, "usage": {"input_tokens": 8, "output_tokens": 5, "total_tokens": 13}}, ident=3)
    upstream = FakeResponse(
        headers={"Content-Type": "text/event-stream; charset=utf-8", "x-request-id": "req-test-001"},
        lines=frames,
    )
    calls = install_post(monkeypatch, upstream)

    response = client.post("/api/chat", json={"message": "你好，请介绍一下自己"})

    assert response.status_code == 200
    assert response.content_type.startswith("text/event-stream")
    assert response.headers["Cache-Control"] == "no-cache, no-store, no-transform"
    assert response.headers["X-Accel-Buffering"] == "no"
    events = parse_sse(response.get_data(as_text=True))
    assert [event for event, _ in events] == ["meta", "delta", "delta", "done"]
    assert events[0][1]["session_id"] == TEST_SESSION
    assert events[0][1]["request_id"] == "req-test-001"
    assert "".join(data["text"] for event, data in events if event == "delta") == "你好，同学！"
    assert events[-1][1] == {
        "session_id": TEST_SESSION,
        "finish_reason": "stop",
        "usage": {"input_tokens": 8, "output_tokens": 5, "total_tokens": 13},
    }
    raw = response.get_data(as_text=True)
    assert TEST_KEY not in raw
    assert "9755beddfa9242bfae886289f43bcf2b" not in raw
    assert upstream.closed is True

    assert len(calls) == 1
    call = calls[0]
    assert call["url"] == "https://dashscope.aliyuncs.com/api/v1/apps/9755beddfa9242bfae886289f43bcf2b/completion"
    assert call["headers"] == {
        "Authorization": f"Bearer {TEST_KEY}",
        "Content-Type": "application/json",
        "Accept": "text/event-stream",
        "X-DashScope-SSE": "enable",
    }
    assert call["json"] == {
        "input": {"prompt": "你好，请介绍一下自己"},
        "parameters": {"incremental_output": True},
        "debug": {},
    }
    assert call["stream"] is True
    assert call["timeout"] == (10.0, 180.0)


def test_chat_forwards_session_id_for_follow_up(client, monkeypatch):
    frames = sse_frame({"output": {"session_id": TEST_SESSION, "text": "当然可以。"}})
    calls = install_post(
        monkeypatch,
        FakeResponse(headers={"Content-Type": "text/event-stream"}, lines=frames),
    )

    response = client.post(
        "/api/chat",
        json={"message": "继续讲讲", "session_id": TEST_SESSION},
    )

    assert response.status_code == 200
    assert calls[0]["json"]["input"] == {
        "prompt": "继续讲讲",
        "session_id": TEST_SESSION,
    }
    assert parse_sse(response.get_data(as_text=True))[0][1]["session_id"] == TEST_SESSION


def test_chat_supports_json_fallback_from_compatible_gateway(client, monkeypatch):
    upstream = FakeResponse(
        headers={"Content-Type": "application/json; charset=utf-8"},
        json_body={
            "request_id": "req-json-001",
            "output": {"session_id": TEST_SESSION, "text": "一次性返回的完整回答"},
            "usage": {"input_tokens": 3, "output_tokens": 10, "total_tokens": 13},
        },
    )
    calls = install_post(monkeypatch, upstream)

    response = client.post("/api/chat", json={"message": "测试 JSON 回退"})

    events = parse_sse(response.get_data(as_text=True))
    assert [event for event, _ in events] == ["meta", "delta", "done"]
    assert events[1][1] == {"text": "一次性返回的完整回答"}
    assert events[-1][1]["finish_reason"] == "stop"
    assert upstream.closed is True
    assert calls[0]["headers"]["X-DashScope-SSE"] == "enable"


@pytest.mark.parametrize(
    ("status", "body", "expected_status", "expected_code"),
    [
        (
            401,
            {"code": "InvalidApiKey", "message": f"Incorrect API key provided: {TEST_KEY}", "request_id": "req-401"},
            502,
            "upstream_auth_error",
        ),
        (
            403,
            {"code": "AccessDenied", "message": "forbidden", "request_id": "req-403"},
            502,
            "upstream_auth_error",
        ),
        (
            429,
            {"code": "Throttling.RateQuota", "message": "too many requests", "request_id": "req-429"},
            429,
            "upstream_rate_limited",
        ),
        (
            402,
            {"code": "Arrearage", "message": "balance insufficient", "request_id": "req-402"},
            503,
            "upstream_quota_error",
        ),
        (
            400,
            {"code": "InvalidParameter", "message": "session_id is invalid or expired", "request_id": "req-409"},
            409,
            "session_expired",
        ),
        (
            400,
            {"code": "InvalidParameter", "message": "unexpected bad parameter", "request_id": "req-400"},
            502,
            "upstream_rejected",
        ),
    ],
)
def test_chat_maps_upstream_http_errors_safely(
    client, monkeypatch, status, body, expected_status, expected_code
):
    upstream = FakeResponse(status_code=status, json_body=body)
    install_post(monkeypatch, upstream)

    response = client.post("/api/chat", json={"message": "触发上游错误"})

    assert response.status_code == expected_status
    payload = response.get_json()
    assert payload["error"]["code"] == expected_code
    assert payload["error"]["request_id"] == body["request_id"]
    raw = response.get_data(as_text=True)
    assert TEST_KEY not in raw
    assert "Incorrect API key" not in raw
    assert "balance insufficient" not in raw
    assert upstream.closed is True


def test_chat_emits_error_event_for_midstream_failure_without_leaking_detail(client, monkeypatch):
    lines = sse_frame({"output": {"session_id": TEST_SESSION, "text": "先讲一半"}}, ident=1)
    lines += sse_frame(
        {"code": "InternalError", "message": f"secret stack detail {TEST_KEY}", "request_id": "req-mid-002"},
        event="error",
        ident=2,
    )
    upstream = FakeResponse(headers={"Content-Type": "text/event-stream"}, lines=lines)
    install_post(monkeypatch, upstream)

    response = client.post("/api/chat", json={"message": "中途失败"})

    events = parse_sse(response.get_data(as_text=True))
    assert [event for event, _ in events] == ["meta", "delta", "error"]
    error = events[-1][1]
    assert error["code"] == "upstream_stream_error"
    assert error["message"] == "回答生成中断，请稍后重试。"
    assert error["request_id"] == "req-mid-002"
    assert TEST_KEY not in response.get_data(as_text=True)
    assert "secret stack detail" not in response.get_data(as_text=True)
    assert upstream.closed is True


def test_chat_reports_empty_upstream_stream_as_error(client, monkeypatch):
    frames = sse_frame({"output": {"session_id": TEST_SESSION, "text": ""}})
    install_post(monkeypatch, FakeResponse(headers={"Content-Type": "text/event-stream"}, lines=frames))

    response = client.post("/api/chat", json={"message": "空回答"})

    events = parse_sse(response.get_data(as_text=True))
    assert [event for event, _ in events] == ["meta", "error"]
    assert events[-1][1]["code"] == "empty_upstream_response"


def test_chat_reports_interrupted_upstream_connection(client, monkeypatch):
    upstream = FakeResponse(
        headers={"Content-Type": "text/event-stream"},
        stream_error=requests.exceptions.ChunkedEncodingError("connection dropped"),
    )
    install_post(monkeypatch, upstream)

    response = client.post("/api/chat", json={"message": "连接中断"})

    assert response.status_code == 200
    events = parse_sse(response.get_data(as_text=True))
    assert events == [
        (
            "error",
            {
                "code": "upstream_interrupted",
                "message": "回答中途断开，请重新试试。",
                "request_id": None,
            },
        )
    ]
    assert upstream.closed is True


@pytest.mark.parametrize(
    ("exception", "status", "code"),
    [
        (requests.exceptions.ConnectTimeout("slow"), 504, "upstream_timeout"),
        (requests.exceptions.ConnectionError("offline"), 502, "upstream_unreachable"),
    ],
)
def test_chat_handles_unreachable_upstream(client, monkeypatch, exception, status, code):
    install_post(monkeypatch, [exception])

    response = client.post("/api/chat", json={"message": "连接测试"})

    assert response.status_code == status
    assert response.get_json()["error"]["code"] == code
    assert TEST_KEY not in response.get_data(as_text=True)


def test_chat_rate_limiter_returns_retry_after(client, monkeypatch):
    monkeypatch.setenv("CHAT_RATE_LIMIT", "1")
    monkeypatch.setenv("CHAT_RATE_WINDOW", "60")
    upstream = FakeResponse(
        headers={"Content-Type": "text/event-stream"},
        lines=sse_frame({"output": {"session_id": TEST_SESSION, "text": "好的"}}),
    )
    calls = install_post(monkeypatch, [upstream])

    first = client.post("/api/chat", json={"message": "第一条"})
    second = client.post("/api/chat", json={"message": "第二条"})

    assert first.status_code == 200
    assert second.status_code == 429
    assert second.get_json()["error"]["code"] == "rate_limited"
    assert int(second.headers["Retry-After"]) >= 1
    assert len(calls) == 1


def test_json_api_errors_and_payload_limit(client):
    missing = client.get("/api/does-not-exist")
    wrong_method = client.get("/api/chat")
    too_large = client.post(
        "/api/chat",
        data=json.dumps({"message": "x" * 17000}),
        content_type="application/json",
    )

    assert missing.status_code == 404
    assert missing.get_json()["error"]["code"] == "not_found"
    assert wrong_method.status_code == 405
    assert wrong_method.get_json()["error"]["code"] == "method_not_allowed"
    assert too_large.status_code == 413
    assert too_large.get_json()["error"]["code"] == "payload_too_large"


def test_unknown_non_api_route_is_plain_404(client):
    response = client.get("/not-a-real-page")

    assert response.status_code == 404
    assert response.content_type.startswith("text/plain")
