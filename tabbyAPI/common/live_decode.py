"""In-process decode weather for the TTY kiosk. Numbers only — never text."""

from __future__ import annotations

import json
import os
import threading
import time
from pathlib import Path
from typing import Any

_lock = threading.Lock()
_holders: set[str] = set()
_request_id: str | None = None
_tokens: int = 0
_run_tokens: int = 0
_run_started: float = 0.0
_step_started: float = 0.0
_steps: int = 0
_last_active: float = 0.0
_continue_run: bool | None = None
_side_generate: bool = False
_stage: str = "idle"
_last_write = 0.0
LIVE_PATH = Path(__file__).resolve().parents[1] / "saver-live.json"
_RUN_GAP_S = 12.0


def _message_role(item: Any) -> str:
    if isinstance(item, dict):
        return str(item.get("role") or "").strip().lower()
    return str(getattr(item, "role", "") or "").strip().lower()


def messages_continue_run(messages: Any) -> bool:
    """True when this generate is a tool-result follow-up in the same chat."""
    if not isinstance(messages, list):
        return False
    for item in reversed(messages):
        role = _message_role(item)
        if role in {"", "system", "developer"}:
            continue
        return role in {"tool", "function"}
    return False


def is_side_generate(data: Any) -> bool:
    """Classify / mixed-plan JSON calls are not a chat step."""
    schema = None
    messages: Any = None
    if isinstance(data, dict):
        schema = data.get("json_schema")
        messages = data.get("messages")
    else:
        schema = getattr(data, "json_schema", None)
        messages = getattr(data, "messages", None)
    if not schema:
        return False
    return isinstance(messages, list) and len(messages) <= 2


def note_turn(*, continue_run: bool) -> None:
    """Mark whether the next prefill continues this chat or starts a new run."""
    global _continue_run
    with _lock:
        _continue_run = bool(continue_run)


def note_chat_turn(data: Any) -> None:
    """Record a real chat generate. Side classify calls leave the run alone."""
    global _side_generate
    if is_side_generate(data):
        with _lock:
            _side_generate = True
        return
    messages = data.get("messages") if isinstance(data, dict) else getattr(data, "messages", None)
    note_turn(continue_run=messages_continue_run(messages))


def arm_chat_turn(data: Any, request_id: str, *, prefill: bool = True) -> None:
    """Sidecar/UI entry: mark the turn, and start a step when this process owns prefill."""
    note_chat_turn(data)
    if prefill:
        note_prefill(request_id)


def is_generate_post(method: str, path: str) -> bool:
    """True for Chat Completions / completions / console chat POSTs."""
    if str(method or "").upper() != "POST":
        return False
    text = (path or "").split("?", 1)[0].rstrip("/") or "/"
    if text.endswith("/v1/ui/chat"):
        return True
    if text.endswith("/chat/completions"):
        return True
    if text.endswith("/v1/completions") or text == "/completions":
        return True
    return False


def _idle_locked() -> None:
    global _request_id, _tokens, _stage, _run_tokens
    if _tokens > 0:
        _run_tokens += _tokens
    _request_id = None
    _tokens = 0
    _stage = "idle"


def _start_run_locked(now: float) -> None:
    global _run_tokens, _run_started, _step_started, _steps, _tokens
    _run_tokens = 0
    _run_started = now
    _step_started = now
    _steps = 0
    _tokens = 0


def _touch_run_locked(now: float, *, new_step: bool) -> None:
    """Keep one token/time total across tool-call generates in the same run."""
    global _run_tokens, _run_started, _step_started, _steps, _tokens, _last_active
    global _continue_run
    continue_flag = _continue_run
    if new_step:
        _continue_run = None
    if continue_flag is False:
        if new_step or _run_started <= 0.0:
            _start_run_locked(now)
    elif continue_flag is True:
        if _run_started <= 0.0:
            _start_run_locked(now)
        elif new_step and _tokens > 0:
            _run_tokens += _tokens
            _tokens = 0
        if new_step:
            _step_started = now
    elif _run_started > 0.0 and _last_active > 0.0 and (now - _last_active) > _RUN_GAP_S:
        _start_run_locked(now)
    elif _run_started <= 0.0:
        _start_run_locked(now)
    elif new_step and _tokens > 0:
        _run_tokens += _tokens
        _tokens = 0
        _step_started = now
    elif new_step:
        _step_started = now
    if new_step:
        _steps += 1
        if _step_started <= 0.0:
            _step_started = now
    _last_active = now


def _run_elapsed_locked(now: float) -> float:
    if _run_started <= 0.0:
        return 0.0
    return max(0.0, now - _run_started)


def _step_elapsed_locked(now: float) -> float:
    if _step_started <= 0.0:
        return 0.0
    return max(0.0, now - _step_started)


def _snapshot_locked() -> dict[str, Any]:
    stage = str(_stage)
    if stage == "idle" and _holders:
        stage = "prefill"
    busy = bool(_holders) or stage != "idle"
    step = int(_tokens)
    run_tokens = int(_run_tokens) + step
    now = time.monotonic()
    run_elapsed = _run_elapsed_locked(now)
    avg = (run_tokens / run_elapsed) if run_elapsed >= 0.5 and run_tokens > 0 else 0.0
    return {
        "busy": busy,
        "tokens": step,
        "run_tokens": run_tokens,
        "stage": stage,
        "steps": int(_steps),
        "run_elapsed_s": int(run_elapsed),
        "step_elapsed_s": int(_step_elapsed_locked(now)),
        "avg_tok_s": round(avg, 2),
        "run_open": _run_started > 0.0,
    }


def _persist_locked(*, force: bool = False) -> None:
    """Sidecar for the kiosk when GET /saver/state is queued behind a generate."""
    global _last_write
    now = time.monotonic()
    if not force and _stage == "decode" and now - _last_write < 0.25:
        return
    _last_write = now
    payload = _snapshot_locked()
    payload["pid"] = os.getpid()
    path = LIVE_PATH
    if not payload.get("busy") and str(payload.get("stage") or "idle") == "idle":
        for victim in (path, path.with_name(path.name + ".tmp")):
            try:
                victim.unlink()
            except OSError:
                pass
        return
    try:
        tmp = path.with_name(path.name + ".tmp")
        tmp.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
        tmp.replace(path)
    except OSError:
        pass


def hold(key: str, *, stage: str = "prefill") -> None:
    """Mark an in-flight generate POST or GPU job. Does not wait on the model."""
    token = str(key or "").strip()
    if not token:
        return
    want = str(stage or "prefill").strip().lower()
    if want not in {"prefill", "decode"}:
        want = "prefill"
    with _lock:
        global _stage
        _holders.add(token)
        if want == "decode":
            _stage = "decode"
        elif _stage != "decode":
            _stage = "prefill"
        _persist_locked(force=True)


def release(key: str) -> None:
    token = str(key or "").strip()
    with _lock:
        if token:
            _holders.discard(token)
        if _holders:
            _persist_locked(force=True)
            return
        _idle_locked()
        _persist_locked(force=True)


def note_prefill(request_id: str) -> None:
    rid = str(request_id or "").strip()
    if not rid:
        return
    side = rid.startswith("mixed-plan-")
    with _lock:
        global _request_id, _tokens, _stage, _side_generate
        if _side_generate:
            side = True
            _side_generate = False
        if not side:
            _touch_run_locked(time.monotonic(), new_step=True)
        _holders.add(rid)
        _request_id = rid
        _tokens = 0
        _stage = "prefill"
        _persist_locked(force=True)


def note_decode(request_id: str, tokens: int) -> None:
    rid = str(request_id or "").strip()
    if not rid:
        return
    try:
        count = int(tokens)
    except (TypeError, ValueError):
        count = 0
    if count < 0:
        count = 0
    with _lock:
        global _request_id, _tokens, _stage
        if _request_id and _request_id != rid:
            return
        if not rid.startswith("mixed-plan-") and not _side_generate:
            _touch_run_locked(time.monotonic(), new_step=False)
        _holders.add(rid)
        _request_id = rid
        _tokens = count
        _stage = "decode"
        _persist_locked()


def clear(request_id: str | None = None) -> None:
    rid = str(request_id or "").strip()
    with _lock:
        global _request_id, _tokens, _stage
        if rid:
            _holders.discard(rid)
            if _request_id and _request_id != rid:
                if _holders:
                    _persist_locked(force=True)
                    return
                _persist_locked(force=True)
                return
        else:
            _holders.clear()
        if _holders:
            _persist_locked(force=True)
            return
        _idle_locked()
        _persist_locked(force=True)


def snapshot() -> dict[str, Any]:
    with _lock:
        return _snapshot_locked()


def read_live_file(path: Path | None = None) -> dict[str, Any] | None:
    """Kiosk-side read. None when the API has not written a file."""
    target = path or LIVE_PATH
    try:
        raw = target.read_text(encoding="utf-8")
        data = json.loads(raw)
    except (OSError, json.JSONDecodeError, UnicodeError, TypeError, ValueError):
        return None
    if not isinstance(data, dict):
        return None
    if not live_file_is_current(data):
        try:
            target.unlink()
        except OSError:
            pass
        return None
    return data


def _pid_alive(pid: Any) -> bool:
    try:
        number = int(pid)
    except (TypeError, ValueError):
        return False
    if number <= 0:
        return False
    try:
        os.kill(number, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False
    return True


def live_file_is_current(live: dict[str, Any] | None) -> bool:
    """False for a leftover sidecar whose API process is gone or unknown."""
    if not live or not live.get("busy"):
        return False
    return _pid_alive(live.get("pid"))


def overlay_live_file(
    payload: dict[str, Any] | None,
    live: dict[str, Any] | None,
    *,
    trust_idle_http: bool = False,
) -> dict[str, Any] | None:
    """Prefer the sidecar when a prompt is in flight and HTTP is stale or hung.

    A leftover saver-live.json from a killed generate must not override a
    fresh idle /saver/state poll, and must not look like a prompt while the
    API is only restarting or loading a model.
    """
    if not live or not live.get("busy"):
        return payload
    # In-memory test dicts omit pid. A file from a dead API must not win.
    if live.get("pid") is not None and not _pid_alive(live.get("pid")):
        return payload
    if trust_idle_http and _http_status_idle(payload):
        return payload
    if payload and (
        payload.get("switching")
        or payload.get("restarting")
        or payload.get("recovering")
        or str(payload.get("stage") or "").strip().lower() == "switch"
    ):
        return payload
    out = dict(payload or {})
    out["busy"] = True
    stage = str(live.get("stage") or "prefill").strip().lower()
    if stage in {"prefill", "decode", "tool"}:
        out["stage"] = stage
    if not out.get("kind"):
        out["kind"] = "chat"
    try:
        tokens = int(live.get("tokens") or 0)
    except (TypeError, ValueError):
        tokens = 0
    if tokens > 0:
        out["tokens"] = tokens
    try:
        run_tokens = int(live.get("run_tokens") or 0)
    except (TypeError, ValueError):
        run_tokens = 0
    if run_tokens > 0:
        out["run_tokens"] = run_tokens
    try:
        steps = int(live.get("steps") or 0)
    except (TypeError, ValueError):
        steps = 0
    if steps > 0:
        out["steps"] = steps
    try:
        run_elapsed = int(live.get("run_elapsed_s") or 0)
    except (TypeError, ValueError):
        run_elapsed = 0
    if run_elapsed > 0:
        out["run_elapsed_s"] = run_elapsed
    try:
        step_elapsed = int(live.get("step_elapsed_s") or 0)
    except (TypeError, ValueError):
        step_elapsed = 0
    if step_elapsed > 0:
        out["step_elapsed_s"] = step_elapsed
    try:
        avg = float(live.get("avg_tok_s") or 0.0)
    except (TypeError, ValueError):
        avg = 0.0
    if avg > 0.0:
        out["avg_tok_s"] = avg
    if live.get("run_open"):
        out["run_open"] = True
    return out


def _http_status_idle(payload: dict[str, Any] | None) -> bool:
    if not isinstance(payload, dict) or not payload:
        return False
    if payload.get("busy") or payload.get("switching") or payload.get("restarting"):
        return False
    if payload.get("recovering"):
        return False
    stage = str(payload.get("stage") or "idle").strip().lower()
    return stage in ("", "idle")


def reset_for_tests() -> None:
    global _run_tokens, _run_started, _step_started, _steps, _last_active, _continue_run
    global _side_generate
    with _lock:
        _holders.clear()
        _run_tokens = 0
        _run_started = 0.0
        _step_started = 0.0
        _steps = 0
        _last_active = 0.0
        _continue_run = None
        _side_generate = False
        _idle_locked()
    try:
        LIVE_PATH.unlink(missing_ok=True)
    except TypeError:
        try:
            LIVE_PATH.unlink()
        except OSError:
            pass
    except OSError:
        pass
