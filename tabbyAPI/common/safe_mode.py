"""Request-time Safe Mode policy: chat-only, no model-initiated tools."""

from __future__ import annotations

import json
from typing import Any, AsyncIterator

SAFE_MODE_AGENT_DETAIL = {
    "safe_mode": True,
    "message": (
        "Safe Mode is on for this model. Chat only. "
        "Model-initiated tools and Code Agent actions are disabled. "
        "Ask and Plan can still read the project."
    ),
}
SAFE_MODE_TOOL_REFUSE = (
    "Safe Mode is on for this model. Chat only. "
    "Model-initiated tools and Code Agent actions are disabled."
)
_READONLY_KINDS = frozenset(
    ("read", "list", "grep", "glob", "inspect", "screenshot", "search_chats")
)
_TOOL_KEYS = ("tools", "functions", "tool_choice", "parallel_tool_calls")
CODE_READONLY_HEADER = "x-tabby-code-readonly"


def safe_mode_on() -> bool:
    """Read the serving profile at call time. Do not cache across requests."""
    from common.phrase_switch import profile_safe_mode

    return profile_safe_mode()


def _tool_name(spec: Any) -> str:
    if spec is None:
        return ""
    if isinstance(spec, dict):
        func = spec.get("function") if isinstance(spec.get("function"), dict) else spec
        return str((func or {}).get("name") or spec.get("name") or "")
    func = getattr(spec, "function", None)
    if func is not None:
        return str(getattr(func, "name", "") or "")
    return str(getattr(spec, "name", "") or "")


def _kind_for_name(name: str) -> str:
    try:
        from ui.code_agent import _kind

        return _kind(name)
    except Exception:
        key = str(name or "").strip().lower().replace("-", "_")
        aliases = {
            "read": "read",
            "readfile": "read",
            "list": "list",
            "listdir": "list",
            "grep": "grep",
            "glob": "glob",
            "inspect": "inspect",
            "inspectmedia": "inspect",
            "screenshot": "screenshot",
            "searchchats": "search_chats",
            "search_chats": "search_chats",
        }
        return aliases.get(key, "")


def request_tools_are_readonly(data: Any) -> bool:
    """True when every advertised tool is an Ask/Plan read-only kind."""
    tools = list(getattr(data, "tools", None) or [])
    functions = list(getattr(data, "functions", None) or [])
    specs = tools or functions
    if not specs:
        return False
    for spec in specs:
        if _kind_for_name(_tool_name(spec)) not in _READONLY_KINDS:
            return False
    return True


def payload_tools_are_readonly(payload: dict | None) -> bool:
    body = payload or {}
    tools = list(body.get("tools") or [])
    functions = list(body.get("functions") or [])
    specs = tools or functions
    if not specs:
        return False
    for spec in specs:
        if _kind_for_name(_tool_name(spec)) not in _READONLY_KINDS:
            return False
    return True


def keep_readonly_tools(*, console: bool = False, code: bool = False, agent: str = "") -> bool:
    """Ask/Plan read-only tools stay only on the Code UI path."""
    kind = str(agent or "").strip().lower()
    return bool(console and code and kind in ("ask", "plan"))


def _backend_key() -> str:
    import os

    env_key = str(os.environ.get("TABBY_BACKEND_KEY") or "").strip()
    if env_key:
        return env_key
    try:
        from sidecar.backend_key import ensure_backend_key

        return str(ensure_backend_key() or "").strip()
    except Exception:
        return ""


def request_token(request: Any) -> str:
    if request is None:
        return ""
    headers = getattr(request, "headers", None) or {}
    xkey = str(headers.get("x-api-key") or "").strip()
    if xkey:
        return xkey
    auth = str(headers.get("authorization") or "").strip()
    if auth.lower().startswith("bearer "):
        return auth[7:].strip()
    return auth


def code_ui_readonly_request(request: Any) -> bool:
    """True only for an internal Code UI Ask/Plan forward, not a public editor."""
    if request is None:
        return False
    headers = getattr(request, "headers", None) or {}
    if str(headers.get(CODE_READONLY_HEADER) or "").strip() != "1":
        return False
    expected = _backend_key()
    token = request_token(request)
    return bool(expected and token and token == expected)


def apply_safe_mode_request(data: Any, *, allow_readonly: bool = False) -> bool:
    """Strip tools on a ChatCompletionRequest. Returns True when Safe Mode applied."""
    if not safe_mode_on():
        return False
    if allow_readonly and request_tools_are_readonly(data):
        return False
    data.tools = None
    data.functions = None
    data.tool_choice = "none"
    if hasattr(data, "parallel_tool_calls"):
        data.parallel_tool_calls = False
    return True


def apply_safe_mode_payload(payload: dict, *, allow_readonly: bool = False) -> dict:
    """Strip tools on a JSON chat payload. llama-server is not the policy point."""
    body = dict(payload or {})
    if not safe_mode_on():
        return body
    if allow_readonly and payload_tools_are_readonly(body):
        return body
    for key in _TOOL_KEYS:
        body.pop(key, None)
    body["tool_choice"] = "none"
    return body


def parser_allows_tools(params: Any) -> bool:
    """False when Safe Mode should not treat model tags as executable calls."""
    if not safe_mode_on():
        return True
    if getattr(params, "tool_choice", None) == "none":
        return False
    return request_tools_are_readonly(params)


def _strip_choice_dict(choice: dict) -> None:
    if not isinstance(choice, dict):
        return
    delta = choice.get("delta")
    if isinstance(delta, dict):
        delta.pop("tool_calls", None)
        delta.pop("function_call", None)
    message = choice.get("message")
    if isinstance(message, dict):
        message.pop("tool_calls", None)
        message.pop("function_call", None)
    if choice.get("finish_reason") == "tool_calls":
        choice["finish_reason"] = "stop"


def strip_tool_calls_from_payload(data: Any) -> Any:
    if not isinstance(data, dict):
        return data
    choices = data.get("choices")
    if isinstance(choices, list):
        for choice in choices:
            if isinstance(choice, dict):
                _strip_choice_dict(choice)
    return data


def strip_tool_calls_from_response(response: Any) -> Any:
    choices = getattr(response, "choices", None)
    if not choices:
        return response
    for choice in choices:
        message = getattr(choice, "message", None)
        if message is not None:
            if getattr(message, "tool_calls", None):
                message.tool_calls = None
            if getattr(message, "function_call", None):
                message.function_call = None
        delta = getattr(choice, "delta", None)
        if delta is not None and getattr(delta, "tool_calls", None):
            delta.tool_calls = None
        if getattr(choice, "finish_reason", None) == "tool_calls":
            choice.finish_reason = "stop"
    return response


def strip_sse_json_line(line: str) -> str:
    raw = line.strip()
    if not raw.startswith("data:"):
        return line
    data = raw[5:].strip()
    if not data or data == "[DONE]":
        return line
    try:
        event = json.loads(data)
    except ValueError:
        return line
    if not isinstance(event, dict):
        return line
    strip_tool_calls_from_payload(event)
    prefix = "data: "
    rewritten = prefix + json.dumps(event, ensure_ascii=False)
    if line.endswith("\n"):
        rewritten += "\n"
    return rewritten


def strip_sse_chunk_text(text: str) -> str:
    stripped = text.strip()
    if stripped == "[DONE]":
        return text
    if stripped.startswith("data:"):
        return strip_sse_json_line(text if text.endswith("\n") else stripped)
    try:
        event = json.loads(stripped)
    except ValueError:
        return text
    if isinstance(event, dict):
        strip_tool_calls_from_payload(event)
        return json.dumps(event, ensure_ascii=False)
    return text


async def strip_safe_mode_sse(stream: AsyncIterator[Any]) -> AsyncIterator[Any]:
    async for chunk in stream:
        if isinstance(chunk, bytes):
            text = chunk.decode("utf-8", "replace")
            yield strip_sse_chunk_text(text).encode("utf-8")
            continue
        if not isinstance(chunk, str):
            yield chunk
            continue
        if chunk == "[DONE]":
            yield chunk
            continue
        yield strip_sse_chunk_text(chunk)


async def strip_safe_mode_byte_stream(stream) -> AsyncIterator[bytes]:
    buf = ""
    async for chunk in stream:
        text = chunk.decode("utf-8", "replace") if isinstance(chunk, bytes) else str(chunk)
        buf += text
        if "\n" not in buf and not buf.lstrip().startswith("{"):
            continue
        if buf.lstrip().startswith("data:") or "\ndata:" in buf or buf.lstrip().startswith(":"):
            lines = buf.splitlines(keepends=True)
            if lines and not lines[-1].endswith("\n"):
                buf = lines.pop()
            else:
                buf = ""
            out = []
            for line in lines:
                if line.startswith("data:"):
                    rewritten = strip_sse_json_line(line.rstrip("\n"))
                    out.append(rewritten + ("\n" if line.endswith("\n") else ""))
                else:
                    out.append(line)
            if out:
                yield "".join(out).encode("utf-8")
            continue
        # Non-stream JSON body: wait until the iterator ends.
    leftover = buf.strip()
    if leftover:
        yield strip_sse_chunk_text(leftover).encode("utf-8")


def wrap_safe_mode_result(result: Any, *, allow_readonly: bool = False) -> Any:
    """Drop model tool_calls from stream and non-stream chat results."""
    if not safe_mode_on():
        return result
    if allow_readonly:
        return result
    if result is None:
        return result
    if isinstance(result, dict):
        return strip_tool_calls_from_payload(result)
    if getattr(result, "choices", None) is not None:
        return strip_tool_calls_from_response(result)

    body_iterator = getattr(result, "body_iterator", None)
    if body_iterator is None:
        return result

    media = str(getattr(result, "media_type", "") or "")
    headers = getattr(result, "headers", None) or {}
    content_type = str(headers.get("content-type") or media)

    try:
        from sse_starlette import EventSourceResponse
        from fastapi.responses import StreamingResponse
    except Exception:
        EventSourceResponse = tuple()  # type: ignore
        StreamingResponse = tuple()  # type: ignore

    if EventSourceResponse and isinstance(result, EventSourceResponse):
        result.body_iterator = strip_safe_mode_sse(body_iterator)
        return result

    if StreamingResponse and isinstance(result, StreamingResponse):
        result.body_iterator = strip_safe_mode_byte_stream(body_iterator)
        return result

    if "text/event-stream" in content_type or "json" in content_type:
        result.body_iterator = strip_safe_mode_byte_stream(body_iterator)
    return result


def safe_mode_blocks_tool(name: str) -> bool:
    if not safe_mode_on():
        return False
    return _kind_for_name(name) not in _READONLY_KINDS
