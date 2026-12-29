"""后端配置：百炼应用 ID 与 API Key 只在服务端读取，绝不下发到浏览器。"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlparse

from dotenv import load_dotenv


# 优先读取项目根目录的 .env；线上部署时由平台注入同名环境变量即可。
load_dotenv(Path(__file__).resolve().with_name(".env"))


DEFAULT_APP_ID = "9755beddfa9242bfae886289f43bcf2b"
DEFAULT_API_BASE = "https://dashscope.aliyuncs.com"
DEFAULT_MODEL_LABEL = "Qwen3.8-Flash"


def _positive_int(name: str, default: int) -> int:
    try:
        value = int(os.getenv(name, str(default)))
    except ValueError:
        return default
    return value if value > 0 else default


@dataclass(frozen=True)
class Settings:
    app_id: str
    api_key: str = field(repr=False)
    api_base: str
    model_label: str
    max_message_chars: int
    connect_timeout: float
    read_timeout: float
    rate_limit: int
    rate_window: int

    @property
    def is_configured(self) -> bool:
        return bool(self.api_key and self.app_id and self.api_base)

    @property
    def completion_url(self) -> str:
        return f"{self.api_base}/api/v1/apps/{self.app_id}/completion"


def _valid_api_base(value: str) -> str:
    value = value.strip().rstrip("/")
    parsed = urlparse(value)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        return DEFAULT_API_BASE
    return value


def get_settings() -> Settings:
    """每次请求读取环境，便于测试，也便于部署后无需改代码切换配置。"""

    try:
        connect_timeout = max(1.0, float(os.getenv("UPSTREAM_CONNECT_TIMEOUT", "10")))
    except ValueError:
        connect_timeout = 10.0
    try:
        read_timeout = max(5.0, float(os.getenv("UPSTREAM_READ_TIMEOUT", "180")))
    except ValueError:
        read_timeout = 180.0

    return Settings(
        app_id=os.getenv("BAILIAN_APP_ID", DEFAULT_APP_ID).strip(),
        api_key=os.getenv("DASHSCOPE_API_KEY", "").strip(),
        api_base=_valid_api_base(os.getenv("DASHSCOPE_API_BASE", DEFAULT_API_BASE)),
        model_label=os.getenv("BAILIAN_MODEL_LABEL", DEFAULT_MODEL_LABEL).strip()
        or DEFAULT_MODEL_LABEL,
        max_message_chars=_positive_int("MAX_MESSAGE_CHARS", 4000),
        connect_timeout=connect_timeout,
        read_timeout=read_timeout,
        rate_limit=_positive_int("CHAT_RATE_LIMIT", 20),
        rate_window=_positive_int("CHAT_RATE_WINDOW", 60),
    )
