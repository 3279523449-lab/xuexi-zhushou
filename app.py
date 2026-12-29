"""学习助手：Flask 后端代理 + 静态前端。

浏览器只与本站的 /api/chat 通信；百炼的应用 ID 和 API Key 只存在于服务端。
"""

from __future__ import annotations

import json
import logging
import os
import re
import time
from collections import defaultdict, deque
from threading import Lock
from typing import Any, Iterator

import requests
from flask import Flask, Response, jsonify, render_template, request, stream_with_context
from werkzeug.middleware.proxy_fix import ProxyFix

from config import Settings, get_settings


app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 16 * 1024
app.json.ensure_ascii = False

if os.getenv("TRUST_PROXY", "").strip().lower() in {"1", "true", "yes"}:
    app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=1)

logger = logging.getLogger("xuexi_assistant")

SESSION_ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]{8,128}$")
REQUEST_ID_PATTERN = re.compile(r"[^A-Za-z0-9_.:-]")


class SlidingWindowLimiter:
    """轻量进程内限流，防止公开链接被单个访客批量刷请求。"""

    def __init__(self) -> None:
        self._events: dict[str, deque[float]] = defaultdict(deque)
        self._lock = Lock()

    def check(self, key: str, limit: int, window: int) -> tuple[bool, int]:
        now = time.monotonic()
        with self._lock:
            events = self._events[key]
            while events and now - events[0] >= window:
                events.popleft()
            if len(events) >= limit:
                retry_after = max(1, int(window - (now - events[0])) + 1)
                return False, retry_after
            events.append(now)
            if len(self._events) > 4096:
                self._prune(now, window)
            return True, 0

    def _prune(self, now: float, window: int) -> None:
        stale = [
            key
            for key, events in self._events.items()
            if not events or now - events[-1] >= window
        ]
        for key in stale:
            self._events.pop(key, None)

    def reset(self) -> None:
        with self._lock:
            self._events.clear()


limiter = SlidingWindowLimiter()


def _json_error(
    status: int,
    code: str,
    message: str,
    *,
    request_id: str | None = None,
    retry_after: int | None = None,
) -> Response:
    payload: dict[str, Any] = {"error": {"code": code, "message": message}}
    if request_id:
        payload["error"]["request_id"] = request_id
    response = jsonify(payload)
    response.status_code = status
    if retry_after is not None:
        response.headers["Retry-After"] = str(retry_after)
    return response


def _clean_request_id(value: Any) -> str | None:
    if value is None:
        return None
    cleaned = REQUEST_ID_PATTERN.sub("", str(value))[:128]
    return cleaned or None


def _sse(event: str, data: dict[str, Any]) -> str:
    serialized = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    return f"event: {event}\ndata: {serialized}\n\n"


def _extract_text(output: dict[str, Any]) -> str | None:
    """兼容新版应用 output.text 以及可能出现的 choices 结构。"""

    text = output.get("text")
    if isinstance(text, str):
        return text

    choices = output.get("choices")
    if isinstance(choices, list) and choices:
        first = choices[0] if isinstance(choices[0], dict) else {}
        message = first.get("message") if isinstance(first.get("message"), dict) else {}
        delta = first.get("delta") if isinstance(first.get("delta"), dict) else {}
        for candidate in (message.get("content"), delta.get("content")):
            if isinstance(candidate, str):
                return candidate
    return None


def _extract_finish_reason(output: dict[str, Any]) -> str | None:
    reason = output.get("finish_reason")
    if reason is not None:
        return str(reason)
    choices = output.get("choices")
    if isinstance(choices, list) and choices and isinstance(choices[0], dict):
        choice_reason = choices[0].get("finish_reason")
        if choice_reason is not None:
            return str(choice_reason)
    return None


def _normalise_usage(value: Any) -> dict[str, int] | None:
    if not isinstance(value, dict):
        return None
    usage: dict[str, int] = {}
    for source, target in (
        ("input_tokens", "input_tokens"),
        ("output_tokens", "output_tokens"),
        ("total_tokens", "total_tokens"),
    ):
        number = value.get(source)
        if isinstance(number, int) and not isinstance(number, bool) and number >= 0:
            usage[target] = number
    return usage or None


def _upstream_error_payload(response: requests.Response) -> tuple[str, str, str | None]:
    try:
        body = response.json()
    except ValueError:
        body = {}
    if not isinstance(body, dict):
        body = {}

    code = str(body.get("code") or f"http_{response.status_code}")[:80]
    detail = str(body.get("message") or "")[:500]
    request_id = _clean_request_id(
        body.get("request_id") or response.headers.get("x-request-id")
    )
    return code, detail, request_id


def _friendly_upstream_error(
    http_status: int, code: str, detail: str
) -> tuple[int, str, str]:
    lowered_code = code.lower()
    lowered_detail = detail.lower()

    if (
        http_status in {401, 403}
        or "invalidapikey" in lowered_code
        or "invalid_api_key" in lowered_code
        or "api key" in lowered_detail
        or "apikey" in lowered_detail
    ):
        return (
            502,
            "upstream_auth_error",
            "百炼服务鉴权失败，请检查服务端的 DASHSCOPE_API_KEY 配置。",
        )
    if http_status == 429 or "throttl" in lowered_code or "rate" in lowered_code:
        return 429, "upstream_rate_limited", "访问有些频繁，请稍等片刻再试。"
    if http_status == 402 or "arrear" in lowered_code or "balance" in lowered_code:
        return 503, "upstream_quota_error", "百炼账号额度不足或服务暂不可用，请联系服务管理员。"
    if ("session" in lowered_code and ("invalid" in lowered_code or "expire" in lowered_code)) or (
        "session" in lowered_detail
        and any(
            marker in lowered_detail
            for marker in ("expired", "invalid", "not exist", "不存在", "过期", "失效")
        )
    ):
        return 409, "session_expired", "这段对话的上下文已过期，请重试一次，助手会自动开启新的连续对话。"
    if 400 <= http_status < 500:
        return 502, "upstream_rejected", "这次请求未被百炼应用接受，请稍后重试或换一种问法。"
    return 502, "upstream_unavailable", "百炼服务暂时不可用，请稍后再试。"


def _relay_json_response(
    response: requests.Response, fallback_request_id: str | None
) -> Iterator[str]:
    """部分兼容网关可能忽略 SSE 并直接返回 JSON，这里统一转换成前端事件。"""

    try:
        body = response.json()
    except ValueError:
        yield _sse(
            "error",
            {
                "code": "upstream_invalid_response",
                "message": "百炼返回了无法识别的响应，请稍后重试。",
                "request_id": fallback_request_id,
            },
        )
        return

    if not isinstance(body, dict):
        body = {}
    output = body.get("output") if isinstance(body.get("output"), dict) else {}
    session_id = _clean_request_id(output.get("session_id") or body.get("session_id"))
    request_id = _clean_request_id(body.get("request_id") or fallback_request_id)

    if not output and (body.get("code") or body.get("message")):
        yield _sse(
            "error",
            {
                "code": _clean_request_id(body.get("code")) or "upstream_error",
                "message": "百炼未能完成这次回答，请稍后重试。",
                "request_id": request_id,
            },
        )
        return

    if session_id:
        yield _sse("meta", {"session_id": session_id, "request_id": request_id})
    text = _extract_text(output)
    if not text:
        yield _sse(
            "error",
            {
                "code": "empty_upstream_response",
                "message": "百炼这次没有返回有效内容，请稍后重试。",
                "request_id": request_id,
            },
        )
        return
    yield _sse("delta", {"text": text})
    yield _sse(
        "done",
        {
            "session_id": session_id,
            "finish_reason": _extract_finish_reason(output) or "stop",
            "usage": _normalise_usage(body.get("usage")),
        },
    )


def _relay_sse_response(
    response: requests.Response, fallback_request_id: str | None
) -> Iterator[str]:
    event_name: str | None = None
    data_lines: list[str] = []
    session_id: str | None = None
    request_id: str | None = fallback_request_id
    finish_reason: str | None = None
    usage: dict[str, int] | None = None
    sent_text = False
    terminal_error = False
    done = False

    def handle_frame(raw_data: str) -> tuple[list[str], bool]:
        nonlocal event_name, data_lines, session_id, request_id
        nonlocal finish_reason, usage, sent_text, terminal_error, done
        emitted: list[str] = []
        data = raw_data.strip()
        current_event = event_name
        event_name = None
        data_lines = []

        if not data:
            return emitted, False
        if data == "[DONE]":
            done = True
            return emitted, True

        try:
            payload = json.loads(data)
        except json.JSONDecodeError:
            logger.warning("Ignored malformed upstream SSE frame")
            return emitted, False
        if not isinstance(payload, dict):
            return emitted, False

        output_value = payload.get("output")
        output_request_id = (
            output_value.get("request_id") if isinstance(output_value, dict) else None
        )
        frame_request_id = _clean_request_id(
            payload.get("request_id") or output_request_id
        )
        if frame_request_id:
            request_id = frame_request_id

        output = payload.get("output") if isinstance(payload.get("output"), dict) else {}
        error_code = payload.get("code") if not output and payload.get("code") else None
        if current_event == "error" or error_code:
            code = _clean_request_id(error_code or "upstream_stream_error") or "upstream_error"
            logger.warning("Upstream stream error code=%s request_id=%s", code, request_id)
            emitted.append(
                _sse(
                    "error",
                    {
                        "code": "upstream_stream_error",
                        "message": "回答生成中断，请稍后重试。",
                        "request_id": request_id,
                    },
                )
            )
            terminal_error = True
            return emitted, True

        incoming_session = _clean_request_id(
            output.get("session_id") or payload.get("session_id")
        )
        if incoming_session and incoming_session != session_id:
            session_id = incoming_session
            emitted.append(
                _sse("meta", {"session_id": session_id, "request_id": request_id})
            )

        text = _extract_text(output)
        if text:
            sent_text = True
            emitted.append(_sse("delta", {"text": text}))

        reason = _extract_finish_reason(output)
        if reason:
            finish_reason = reason
        frame_usage = _normalise_usage(payload.get("usage"))
        if frame_usage:
            usage = frame_usage

        return emitted, False

    for raw_line in response.iter_lines(chunk_size=1, decode_unicode=False):
        if isinstance(raw_line, bytes):
            line = raw_line.decode("utf-8", errors="replace")
        else:
            line = raw_line

        if line == "":
            if data_lines:
                emitted, should_stop = handle_frame("\n".join(data_lines))
                for item in emitted:
                    yield item
                if should_stop:
                    break
            else:
                event_name = None
            continue
        if line.startswith(":"):
            continue
        if line.startswith("event:"):
            event_name = line[6:].strip()
        elif line.startswith("data:"):
            value = line[5:]
            data_lines.append(value[1:] if value.startswith(" ") else value)

    if data_lines and not (terminal_error or done):
        emitted, _ = handle_frame("\n".join(data_lines))
        for item in emitted:
            yield item

    if terminal_error:
        return

    if not sent_text:
        yield _sse(
            "error",
            {
                "code": "empty_upstream_response",
                "message": "百炼这次没有返回有效内容，请稍后重试。",
                "request_id": request_id,
            },
        )
        return

    yield _sse(
        "done",
        {
            "session_id": session_id,
            "finish_reason": finish_reason or "stop",
            "usage": usage,
        },
    )


def _relay_upstream(
    response: requests.Response, fallback_request_id: str | None
) -> Iterator[str]:
    content_type = (response.headers.get("Content-Type") or "").lower()
    try:
        if "text/event-stream" in content_type:
            yield from _relay_sse_response(response, fallback_request_id)
        else:
            yield from _relay_json_response(response, fallback_request_id)
    except requests.exceptions.Timeout:
        logger.warning("Upstream response timed out request_id=%s", fallback_request_id)
        yield _sse(
            "error",
            {
                "code": "upstream_timeout",
                "message": "回答等待超时，请稍后重试。",
                "request_id": fallback_request_id,
            },
        )
    except (requests.exceptions.RequestException, OSError):
        logger.warning(
            "Upstream connection interrupted request_id=%s", fallback_request_id
        )
        yield _sse(
            "error",
            {
                "code": "upstream_interrupted",
                "message": "回答中途断开，请重新试试。",
                "request_id": fallback_request_id,
            },
        )
    finally:
        response.close()


@app.after_request
def set_security_headers(response: Response) -> Response:
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    response.headers.setdefault(
        "Permissions-Policy", "camera=(), microphone=(), geolocation=()"
    )
    response.headers.setdefault(
        "Content-Security-Policy",
        # KaTeX emits a few inline style attributes for precise math layout;
        # scripts remain strictly same-origin and user HTML is always escaped.
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
        "font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; "
        "frame-ancestors 'none'",
    )
    return response


@app.get("/")
def index() -> Response:
    return render_template("index.html")


@app.get("/api/health")
def health() -> Response:
    settings = get_settings()
    response = jsonify(
        {
            "status": "ok",
            "configured": settings.is_configured,
            "model": settings.model_label,
        }
    )
    response.headers["Cache-Control"] = "no-store"
    return response


@app.post("/api/chat")
def chat() -> Response:
    settings = get_settings()
    if not request.is_json:
        return _json_error(415, "unsupported_media_type", "请使用 JSON 格式发送消息。")

    if not settings.is_configured:
        return _json_error(
            503,
            "not_configured",
            "学习助手尚未完成后端配置，请为服务端设置 DASHSCOPE_API_KEY。",
        )

    client_key = request.remote_addr or "unknown"
    allowed, retry_after = limiter.check(
        client_key, settings.rate_limit, settings.rate_window
    )
    if not allowed:
        return _json_error(
            429,
            "rate_limited",
            "提问得有点快，稍等几秒再继续吧。",
            retry_after=retry_after,
        )

    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return _json_error(400, "invalid_request", "请求内容格式不正确。")

    message = payload.get("message")
    if not isinstance(message, str) or not message.strip():
        return _json_error(400, "empty_message", "先输入你想问的问题吧。")
    message = message.strip()
    if len(message) > settings.max_message_chars:
        return _json_error(
            400,
            "message_too_long",
            f"这个问题有点长，请控制在 {settings.max_message_chars} 字以内。",
        )

    session_id = payload.get("session_id")
    if session_id is not None:
        if not isinstance(session_id, str) or not SESSION_ID_PATTERN.fullmatch(session_id):
            return _json_error(400, "invalid_session", "会话标识无效，请开启新对话后重试。")

    upstream_input: dict[str, str] = {"prompt": message}
    if session_id:
        upstream_input["session_id"] = session_id
    upstream_payload = {
        "input": upstream_input,
        "parameters": {"incremental_output": True},
        "debug": {},
    }
    upstream_headers = {
        "Authorization": f"Bearer {settings.api_key}",
        "Content-Type": "application/json",
        "Accept": "text/event-stream",
        "X-DashScope-SSE": "enable",
    }

    try:
        upstream_response = requests.post(
            settings.completion_url,
            headers=upstream_headers,
            json=upstream_payload,
            stream=True,
            timeout=(settings.connect_timeout, settings.read_timeout),
        )
    except requests.exceptions.Timeout:
        logger.warning("Connecting to Bailian timed out")
        return _json_error(504, "upstream_timeout", "连接百炼超时，请稍后重试。")
    except requests.exceptions.RequestException:
        logger.exception("Unable to reach Bailian")
        return _json_error(502, "upstream_unreachable", "暂时无法连接百炼服务，请稍后重试。")

    fallback_request_id = _clean_request_id(
        upstream_response.headers.get("x-request-id")
        or upstream_response.headers.get("request-id")
    )

    if upstream_response.status_code != 200:
        code, detail, request_id = _upstream_error_payload(upstream_response)
        upstream_response.close()
        logger.warning(
            "Bailian rejected request http=%s code=%s request_id=%s",
            upstream_response.status_code,
            code,
            request_id,
        )
        status, public_code, message = _friendly_upstream_error(
            upstream_response.status_code, code, detail
        )
        return _json_error(status, public_code, message, request_id=request_id)

    response = Response(
        stream_with_context(_relay_upstream(upstream_response, fallback_request_id)),
        content_type="text/event-stream; charset=utf-8",
    )
    response.headers["Cache-Control"] = "no-cache, no-store, no-transform"
    response.headers["X-Accel-Buffering"] = "no"
    return response


@app.errorhandler(413)
def request_too_large(_: Exception) -> Response:
    if request.path.startswith("/api/"):
        return _json_error(413, "payload_too_large", "请求内容过大。")
    return Response("Payload Too Large", status=413, mimetype="text/plain")


@app.errorhandler(404)
def not_found(_: Exception) -> Response:
    if request.path.startswith("/api/"):
        return _json_error(404, "not_found", "接口不存在。")
    return Response("Not Found", status=404, mimetype="text/plain")


@app.errorhandler(405)
def method_not_allowed(_: Exception) -> Response:
    if request.path.startswith("/api/"):
        return _json_error(405, "method_not_allowed", "该接口不支持此请求方法。")
    return Response("Method Not Allowed", status=405, mimetype="text/plain")


if __name__ == "__main__":
    port = int(os.getenv("PORT", "5000"))
    app.run(host="0.0.0.0", port=port, debug=False, threaded=True)
