"""Map Tabby-shaped chat payloads onto llama-server's OpenAI dialect."""

from __future__ import annotations

import json
import re
import time
from typing import Any, Optional
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

EXL_ONLY_KEYS = {
    "xtc_probability",
    "xtc_threshold",
    "adaptive_p",
    "dry_multiplier",
    "dry_base",
    "dry_allowed_length",
    "dry_range",
    "dry_sequence_breakers",
    "repetition_decay",
    "adaptive_target",
    "adaptive_decay",
    "token_healing",
    "banned_strings",
    "loop_detect_window",
    "cache_mode",
    "cache_size",
    "chunk_size",
    "draft_model",
    "response_prefix",
    "continue_final_message",
    "add_generation_prompt",
    "template_vars",
    "template_vars_force",
    "json_schema",
    "regex_pattern",
    "grammar_string",
}

# GGUFs without a native chat template get llama.cpp's ChatML wrapper, but
# many (DeepSeek Coder/Kexer, base models) do not have <|im_end|> as EOS, so
# they keep emitting a fake conversation unless these strings halt decoding.
DEFAULT_STOPS = (
    "<|im_end|>",
    "<|im_start|>",
    "<|endoftext|>",
    "<|eot_id|>",
    "<|eom_id|>",
    "<｜end▁of▁sentence｜>",
    "<|fim_start|>",
    "<|fim_middle|>",
    "<|fim_end|>",
    "<|fim_prefix|>",
    "<|fim_suffix|>",
    "<|fim_hole|>",
    "<|fim_begin|>",
    "<fim_prefix>",
    "<fim_suffix>",
    "<fim_middle>",
    # DeepSeek Coder / Kexer often close a turn with this vocab token.
    "^^",
)

TOOL_PAYLOAD_KEYS = ("tools", "functions", "tool_choice", "parallel_tool_calls")
NO_TOOLS_SYSTEM = (
    "You are a helpful assistant in the TabbyAPI Stack console. "
    "Reply in this conversation only. You cannot call tools or write project files. "
    "Put any code in markdown fences."
)
SIMPLE_CHAT_SYSTEM = (
    "You are a helpful assistant. Reply to the user's last message in plain language."
)
_TOOLISH_SYSTEM = re.compile(
    r"file tools|Use the file tools|tool_calls|Grep, Glob, Write",
    re.I,
)
_HEAVY_CONSOLE_SYSTEM = re.compile(
    r"TabbyAPI Stack(?: web)? console|UI will show PNGs|regenerates a new PNG",
    re.I,
)
DEEPSEEK_STOPS = (
    "### Instruction:",
    "### Response:",
    "<|EOT|>",
    "^^",
)
VICUNA_STOPS = (
    "\nUSER:",
    "\nASSISTANT:",
)

_CAPS_CACHE: tuple[str, dict[str, Any], float] | None = None
_CAPS_TTL_S = 30.0


def _truthy_logprobs(value: Any) -> bool:
    if value is True:
        return True
    try:
        return int(value) > 0
    except (TypeError, ValueError):
        return False


def llama_chat_caps() -> dict[str, Any]:
    """Cached llama-server /props: tool support and the real EOS token."""
    global _CAPS_CACHE
    try:
        from common.llama_runtime import llama_url, read_llama_runtime

        target = llama_url()
        model = str(read_llama_runtime().get("model") or "")
    except Exception:
        return {}
    key = f"{target}|{model}"
    now = time.monotonic()
    if _CAPS_CACHE and _CAPS_CACHE[0] == key and now - _CAPS_CACHE[2] < _CAPS_TTL_S:
        return dict(_CAPS_CACHE[1])
    try:
        req = Request(str(target).rstrip("/") + "/props", method="GET")
        with urlopen(req, timeout=1) as resp:
            payload = json.loads(resp.read().decode("utf-8") or "{}")
    except (URLError, HTTPError, TimeoutError, OSError, json.JSONDecodeError, ValueError):
        return {}
    if not isinstance(payload, dict):
        return {}
    caps = payload.get("chat_template_caps")
    if not isinstance(caps, dict):
        caps = {}
    info: dict[str, Any] = {
        "eos_token": str(payload.get("eos_token") or "").strip(),
        "bos_token": str(payload.get("bos_token") or "").strip(),
        "chat_template": str(payload.get("chat_template") or ""),
    }
    if "supports_tools" in caps or "supports_tool_calls" in caps:
        info["supports_tools"] = bool(
            caps.get("supports_tools") or caps.get("supports_tool_calls")
        )
    _CAPS_CACHE = (key, info, now)
    return dict(info)


def reset_llama_caps_cache() -> None:
    global _CAPS_CACHE
    _CAPS_CACHE = None


def _runtime_blob() -> str:
    try:
        from common.llama_runtime import read_llama_runtime

        data = read_llama_runtime() or {}
    except Exception:
        return ""
    return f"{data.get('model') or ''} {data.get('profile') or ''}"


def _guessed_template(blob: str = "") -> str:
    try:
        from common.llama_runtime import guess_llama_chat_template

        return guess_llama_chat_template(blob or _runtime_blob())
    except Exception:
        return ""


def _chatml_mismatch(caps: dict[str, Any] | None) -> bool:
    """True when llama.cpp wrapped a non-ChatML tokenizer in ChatML."""
    info = caps or {}
    tmpl = str(info.get("chat_template") or "")
    eos = str(info.get("eos_token") or "").strip()
    chatml = (
        "<|im_start|>" in tmpl
        or "<|im_end|>" in tmpl
        or tmpl.strip().lower() == "chatml"
    )
    if not chatml or not eos:
        return False
    return eos not in {"<|im_end|>", "<|im_start|>"}


def _needs_simple_prompt(caps: dict[str, Any] | None, blob: str = "") -> bool:
    try:
        from common.llama_runtime import is_gguf_base_name
    except Exception:
        is_gguf_base_name = lambda *parts: False  # noqa: E731
    name = blob or _runtime_blob()
    guessed = _guessed_template(name)
    if guessed in {"deepseek", "vicuna"}:
        return True
    if is_gguf_base_name(name):
        return True
    return _chatml_mismatch(caps)


def _family_stops(caps: dict[str, Any] | None, blob: str = "") -> list[str]:
    tmpl = str((caps or {}).get("chat_template") or "").lower()
    guessed = _guessed_template(blob)
    extra: list[str] = []
    if guessed == "deepseek" or "### instruction" in tmpl or "<|eot|>" in tmpl:
        extra.extend(DEEPSEEK_STOPS)
    if guessed == "vicuna" or "vicuna" in tmpl:
        extra.extend(VICUNA_STOPS)
    return extra


def _simplify_system(body: dict[str, Any]) -> None:
    messages = body.get("messages")
    if not isinstance(messages, list):
        return
    for item in messages:
        if not isinstance(item, dict) or str(item.get("role") or "") != "system":
            continue
        text = str(item.get("content") or "")
        if _HEAVY_CONSOLE_SYSTEM.search(text) or _TOOLISH_SYSTEM.search(text):
            item["content"] = SIMPLE_CHAT_SYSTEM


def _as_bool(value: Any) -> Optional[bool]:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)) and value in (0, 1):
        return bool(value)
    text = str(value or "").strip().lower()
    if text in {"1", "true", "yes", "on"}:
        return True
    if text in {"0", "false", "no", "off"}:
        return False
    return None


def _chat_template_kwargs(payload: dict[str, Any]) -> dict[str, Any]:
    """Map Tabby template_vars onto llama-server's chat_template_kwargs."""
    kwargs: dict[str, Any] = {}
    for source in (payload.get("chat_template_kwargs"), payload.get("template_vars")):
        if isinstance(source, dict):
            kwargs.update(source)
    for key in ("enable_thinking", "reasoning_effort"):
        if key in payload and payload[key] is not None:
            kwargs[key] = payload[key]
    thinking = kwargs.get("enable_thinking")
    if thinking is not None and not isinstance(thinking, bool):
        coerced = _as_bool(thinking)
        if coerced is not None:
            kwargs["enable_thinking"] = coerced
    return kwargs


def _apply_thinking_kwargs(body: dict[str, Any], payload: dict[str, Any]) -> None:
    kwargs = _chat_template_kwargs(payload)
    has_tools = bool(body.get("tools") or body.get("functions"))
    # Qwen GGUFs think by default. With tools advertised they often think,
    # hit EOS, and never emit tool_calls — Code then settles as an empty reply.
    if has_tools and "enable_thinking" not in kwargs:
        kwargs["enable_thinking"] = False
    if kwargs:
        body["chat_template_kwargs"] = kwargs


def _stop_list(value: Any) -> list[str]:
    if value is None or value is False:
        return []
    if isinstance(value, str):
        return [value] if value else []
    if isinstance(value, (list, tuple)):
        return [str(item) for item in value if str(item)]
    return []


def _merge_stops(body: dict[str, Any], extra: tuple[str, ...] | list[str] = ()) -> None:
    seen: list[str] = []
    for item in (*_stop_list(body.get("stop")), *DEFAULT_STOPS, *extra):
        if item and item not in seen:
            seen.append(item)
    body["stop"] = seen


def cut_at_stop(text: str) -> tuple[str, bool]:
    """Trim leaked ChatML / FIM / DeepSeek end markers. Returns (text, hit_a_stop)."""
    if not text:
        return text, False
    cut = len(text)
    hit = False
    for marker in (*DEFAULT_STOPS, *DEEPSEEK_STOPS, *VICUNA_STOPS):
        idx = text.find(marker)
        if 0 <= idx < cut:
            cut = idx
            hit = True
    trimmed = text[:cut]
    if hit:
        trimmed = trimmed.rstrip()
    return trimmed, hit


def cut_completion_stops(data: dict[str, Any]) -> dict[str, Any]:
    choices = data.get("choices")
    if not isinstance(choices, list):
        return data
    for choice in choices:
        if not isinstance(choice, dict):
            continue
        msg = choice.get("message")
        if isinstance(msg, dict) and isinstance(msg.get("content"), str):
            text, _ = cut_at_stop(msg["content"])
            msg["content"] = text
        delta = choice.get("delta")
        if isinstance(delta, dict) and isinstance(delta.get("content"), str):
            text, _ = cut_at_stop(delta["content"])
            delta["content"] = text
    return data


def _strip_tools(body: dict[str, Any]) -> None:
    had_tools = any(key in body for key in TOOL_PAYLOAD_KEYS)
    for key in TOOL_PAYLOAD_KEYS:
        body.pop(key, None)
    messages = body.get("messages")
    if not isinstance(messages, list):
        return
    out: list[dict[str, Any]] = []
    for raw in messages:
        if not isinstance(raw, dict):
            continue
        role = str(raw.get("role") or "user")
        item = {key: value for key, value in raw.items() if key != "tool_calls"}
        if role == "tool":
            content = item.get("content") or ""
            if isinstance(content, list):
                parts = []
                for part in content:
                    if isinstance(part, dict):
                        parts.append(str(part.get("text") or ""))
                    else:
                        parts.append(str(part))
                content = "\n".join(part for part in parts if part)
            out.append({"role": "user", "content": f"Tool result:\n{content}"})
            continue
        if role == "system" and had_tools and _TOOLISH_SYSTEM.search(str(item.get("content") or "")):
            item["content"] = NO_TOOLS_SYSTEM
        out.append(item)
    body["messages"] = out


def adapt_chat_payload(
    payload: dict[str, Any],
    *,
    caps: Optional[dict[str, Any]] = None,
    allow_readonly: bool = False,
) -> dict[str, Any]:
    body = dict(payload or {})
    body["model"] = "gpt-4o"
    for key in list(body):
        if key in EXL_ONLY_KEYS:
            body.pop(key, None)
    # llama.cpp 400s on top_logprobs unless logprobs is true, including 0.
    if not _truthy_logprobs(body.get("logprobs")):
        body.pop("logprobs", None)
        body.pop("top_logprobs", None)
    elif not _truthy_logprobs(body.get("top_logprobs")):
        body.pop("top_logprobs", None)
    grammar = payload.get("grammar_string") if payload else None
    schema = payload.get("json_schema") if payload else None
    if schema and not body.get("response_format"):
        body["response_format"] = {"type": "json_schema", "json_schema": {"schema": schema}}
    if grammar:
        body["grammar"] = grammar
    info = caps if caps is not None else llama_chat_caps()
    extra_stops: list[str] = []
    eos = str((info or {}).get("eos_token") or "").strip()
    if eos:
        extra_stops.append(eos)
    blob = _runtime_blob()
    extra_stops.extend(_family_stops(info, blob))
    _merge_stops(body, extra_stops)
    safe_mode = False
    try:
        from common.phrase_switch import profile_safe_mode

        safe_mode = profile_safe_mode()
    except Exception:
        safe_mode = False
    keep_readonly = False
    if safe_mode and allow_readonly:
        try:
            from common.safe_mode import payload_tools_are_readonly

            keep_readonly = payload_tools_are_readonly(payload)
        except Exception:
            keep_readonly = False
    if (safe_mode and not keep_readonly) or (info or {}).get("supports_tools") is False:
        _strip_tools(body)
        if safe_mode and not keep_readonly:
            body["tool_choice"] = "none"
    if _needs_simple_prompt(info, blob):
        _simplify_system(body)
    _apply_thinking_kwargs(body, payload or {})
    # Prefill streams nothing by default, so llama-server only notices a
    # closed client when HTTP poll times out. Progress events keep that
    # poll awake and let UI Stop cancel mid-prompt.
    if body.get("stream"):
        body["return_progress"] = True
    return body


def _delta_reasoning_from_think(text: str, in_think: bool) -> tuple[str, str, bool]:
    """Split a streamed fragment into reasoning vs content via <think> tags."""
    if not text:
        return "", "", in_think
    reasoning = ""
    content = ""
    rest = text
    while rest:
        if in_think:
            end = rest.find("</think>")
            if end < 0:
                reasoning += rest
                return reasoning, content, True
            reasoning += rest[:end]
            rest = rest[end + len("</think>") :]
            in_think = False
            continue
        start = rest.find("<think>")
        if start < 0:
            content += rest
            return reasoning, content, False
        content += rest[:start]
        rest = rest[start + len("<think>") :]
        in_think = True
    return reasoning, content, in_think


def _progress_int(raw: Any) -> int:
    try:
        return max(0, int(raw or 0))
    except (TypeError, ValueError):
        return 0


def prompt_progress_fields(event: dict[str, Any]) -> dict[str, int] | None:
    """Sanitized llama.cpp prefill counters for the console wait row."""
    progress = event.get("prompt_progress") if isinstance(event, dict) else None
    if not isinstance(progress, dict):
        return None
    total = _progress_int(progress.get("total"))
    if total <= 0:
        return None
    return {
        "total": total,
        "cache": _progress_int(progress.get("cache")),
        "processed": _progress_int(progress.get("processed")),
        "time_ms": _progress_int(progress.get("time_ms")),
    }


def prompt_progress_usage(event: dict[str, Any]) -> dict[str, int] | None:
    """Prompt-window usage from a llama.cpp prefill progress event."""
    fields = prompt_progress_fields(event)
    if not fields:
        return None
    total = fields["total"]
    return {
        "prompt_tokens": total,
        "completion_tokens": 0,
        "total_tokens": total,
    }


def _sse_has_text(event: dict[str, Any]) -> bool:
    choices = event.get("choices")
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        return False
    choice = choices[0]
    for blob in (choice.get("delta"), choice.get("message")):
        if not isinstance(blob, dict):
            continue
        if blob.get("content") or blob.get("reasoning_content") or blob.get("tool_calls"):
            return True
        if blob.get("text"):
            return True
    return False


def rewrite_sse_line(
    line: str,
    *,
    in_think: bool,
    state: Optional[dict[str, Any]] = None,
) -> tuple[str, bool]:
    raw = line.strip()
    if not raw.startswith("data:"):
        return line, in_think
    data = raw[5:].strip()
    if not data or data == "[DONE]":
        return line, in_think
    try:
        event = json.loads(data)
    except ValueError:
        return line, in_think
    if not isinstance(event, dict):
        return line, in_think
    if event.get("prompt_progress") and not _sse_has_text(event):
        usage = prompt_progress_usage(event)
        progress = prompt_progress_fields(event)
        if not usage or not progress:
            return "", in_think
        # Keep the chat context chip on this request's prompt size while
        # llama.cpp is still prefilling, and keep processed/total so the
        # console can show the wait. Empty role/content deltas stay hidden.
        payload = {
            "id": event.get("id") or "",
            "object": event.get("object") or "chat.completion.chunk",
            "choices": [{"index": 0, "delta": {}, "finish_reason": None}],
            "usage": usage,
            "prompt_progress": progress,
        }
        return "data: " + json.dumps(payload), in_think
    choices = event.get("choices")
    if not isinstance(choices, list) or not choices:
        return line, in_think
    choice = choices[0] if isinstance(choices[0], dict) else None
    if not choice:
        return line, in_think
    delta = choice.get("delta") if isinstance(choice.get("delta"), dict) else None
    if not delta:
        return line, in_think
    if state and state.get("stopped"):
        delta["content"] = ""
        if "reasoning_content" in delta:
            delta["reasoning_content"] = ""
        choices[0]["delta"] = delta
        event["choices"] = choices
        return "data: " + json.dumps(event), in_think
    reasoning = str(delta.get("reasoning_content") or "")
    content = str(delta.get("content") or "")
    if not reasoning and not content:
        return line, in_think
    if content:
        tagged_r, content, in_think = _delta_reasoning_from_think(content, in_think)
        reasoning += tagged_r
    if reasoning:
        reasoning, _hit_r = cut_at_stop(reasoning)
    if content:
        content, hit_c = cut_at_stop(content)
    else:
        hit_c = False
    # A stop inside an open think/reasoning span must not blank a later answer
    # or tool call. Only a stop in visible content freezes the stream.
    if hit_c:
        in_think = False
        if state is not None:
            state["stopped"] = True
    if reasoning:
        delta["reasoning_content"] = reasoning
    elif "reasoning_content" in delta:
        delta["reasoning_content"] = ""
    if content or "content" in delta:
        delta["content"] = content
    choices[0]["delta"] = delta
    event["choices"] = choices
    return "data: " + json.dumps(event), in_think


def completion_tokens_from_sse_line(line: str, prev: int) -> int:
    """Best token count from one llama.cpp SSE data line."""
    raw = (line or "").strip()
    if not raw.startswith("data:"):
        return prev
    data = raw[5:].strip()
    if not data or data == "[DONE]":
        return prev
    try:
        event = json.loads(data)
    except ValueError:
        return prev
    if not isinstance(event, dict):
        return prev
    usage = event.get("usage")
    if isinstance(usage, dict) and usage.get("completion_tokens") is not None:
        try:
            return max(prev, int(usage.get("completion_tokens") or 0))
        except (TypeError, ValueError):
            pass
    timings = event.get("timings")
    if isinstance(timings, dict) and timings.get("predicted_n") is not None:
        try:
            return max(prev, int(timings.get("predicted_n") or 0))
        except (TypeError, ValueError):
            pass
    choices = event.get("choices")
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        return prev
    choice = choices[0]
    delta = choice.get("delta") if isinstance(choice.get("delta"), dict) else {}
    message = choice.get("message") if isinstance(choice.get("message"), dict) else {}
    has_out = False
    for blob in (delta, message):
        if not blob:
            continue
        if blob.get("content") or blob.get("reasoning_content") or blob.get("tool_calls"):
            has_out = True
            break
    if has_out:
        return prev + 1
    return prev


def note_llama_sse_line(line: str, request_id: str, tokens: int) -> int:
    """Push llama SSE progress into the kiosk live_decode counters."""
    nxt = completion_tokens_from_sse_line(line, tokens)
    if nxt == tokens:
        return tokens
    try:
        from common.live_decode import note_decode

        note_decode(request_id, nxt)
    except Exception:
        pass
    return nxt
