"""Forward HTTP and SSE to the localhost Tabby backend."""

from __future__ import annotations

from typing import Any, Callable, Iterable, Optional

import httpx
from fastapi import Request
from fastapi.responses import JSONResponse, Response, StreamingResponse

from sidecar.backend_key import ensure_backend_key
from sidecar.settings import backend_url

_HOP = {
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailers",
    "transfer-encoding",
    "upgrade",
    "host",
    "content-length",
}

_CLIENTS: dict[str, httpx.AsyncClient] = {}
_DEFAULT_CLIENT: Optional[httpx.AsyncClient] = None
GENERATE_ONLY_HEADER = "x-tabby-generate-only"
CODE_READONLY_HEADER = "x-tabby-code-readonly"


def get_client(base: Optional[str] = None) -> httpx.AsyncClient:
    global _DEFAULT_CLIENT
    url = (base or backend_url()).rstrip("/")
    if base is None:
        if _DEFAULT_CLIENT is None:
            _DEFAULT_CLIENT = httpx.AsyncClient(
                base_url=url,
                timeout=httpx.Timeout(None),
            )
        return _DEFAULT_CLIENT
    client = _CLIENTS.get(url)
    if client is None:
        client = httpx.AsyncClient(base_url=url, timeout=httpx.Timeout(None))
        _CLIENTS[url] = client
    return client


def reset_client() -> None:
    global _DEFAULT_CLIENT, _CLIENTS
    _DEFAULT_CLIENT = None
    _CLIENTS = {}


def set_client(client: Optional[httpx.AsyncClient]) -> None:
    global _DEFAULT_CLIENT
    _DEFAULT_CLIENT = client


def backend_unreachable_response(request: Request) -> JSONResponse:
    """503 instead of a 500 traceback while Tabby is still binding."""
    path = request.url.path.rstrip("/")
    if path.endswith("health"):
        return JSONResponse(
            {"status": "starting", "issues": ["TabbyAPI is still starting"]},
            status_code=503,
        )
    return JSONResponse({"detail": "TabbyAPI is still starting"}, status_code=503)


def _outgoing_headers(request: Request, extra: Optional[dict[str, str]] = None) -> dict[str, str]:
    key = ensure_backend_key()
    headers: dict[str, str] = {}
    for name, value in request.headers.items():
        if name.lower() in _HOP:
            continue
        if name.lower() in ("authorization", "x-api-key", "x-admin-key"):
            continue
        headers[name] = value
    headers["authorization"] = f"Bearer {key}"
    headers["x-api-key"] = key
    if extra:
        headers.update(extra)
    return headers


async def forward(
    request: Request,
    *,
    path: Optional[str] = None,
    body: Optional[bytes] = None,
    client: Optional[httpx.AsyncClient] = None,
    extra_headers: Optional[dict[str, str]] = None,
) -> Response:
    """Replay the request at the backend, swapping in the internal key."""
    http = client or get_client()
    target = path if path is not None else request.url.path
    if request.url.query:
        target = f"{target}?{request.url.query}"
    payload = body if body is not None else await request.body()
    headers = _outgoing_headers(request, extra_headers)
    req = http.build_request(
        request.method,
        target,
        headers=headers,
        content=payload if payload else None,
    )
    try:
        backend = await http.send(req, stream=True)
    except (httpx.ConnectError, httpx.ConnectTimeout):
        return backend_unreachable_response(request)
    excluded = {"content-encoding", "content-length", "transfer-encoding", "connection"}
    out_headers = {
        name: value
        for name, value in backend.headers.items()
        if name.lower() not in excluded
    }

    async def chunks() -> Iterable[bytes]:
        try:
            async for chunk in backend.aiter_raw():
                yield chunk
        finally:
            await backend.aclose()

    return StreamingResponse(
        chunks(),
        status_code=backend.status_code,
        headers=out_headers,
        media_type=backend.headers.get("content-type"),
    )


def llm_forward_client() -> tuple[bool, Optional[httpx.AsyncClient]]:
    """True plus a llama-server client when GGUF owns the GPU."""
    from sidecar.settings import chat_backend_url, llama_url

    target = chat_backend_url()
    llama = False
    try:
        from common.phrase_switch import gpu_is_llama

        llama = gpu_is_llama()
    except Exception:
        llama = target.rstrip("/") == llama_url().rstrip("/")
    if not llama:
        return False, None
    return True, get_client(llama_url())


def _rewrite_llama_stream(result: StreamingResponse) -> StreamingResponse:
    from sidecar.llama_adapter import note_llama_sse_line, rewrite_sse_line

    upstream = result.body_iterator
    request_id = f"llama:{id(result)}"
    try:
        from common.live_decode import note_prefill

        note_prefill(request_id)
    except Exception:
        pass

    async def _rewrite():
        in_think = False
        state: dict = {}
        tokens = 0
        try:
            async for chunk in upstream:
                text = (
                    chunk.decode("utf-8", "replace")
                    if isinstance(chunk, bytes)
                    else str(chunk)
                )
                out_parts = []
                for line in text.splitlines(keepends=True):
                    if line.startswith("data:"):
                        rewritten, in_think = rewrite_sse_line(
                            line.rstrip("\n"), in_think=in_think, state=state
                        )
                        if not rewritten:
                            continue
                        tokens = note_llama_sse_line(rewritten, request_id, tokens)
                        out_parts.append(
                            rewritten + ("\n" if line.endswith("\n") else "")
                        )
                    else:
                        out_parts.append(line)
                yield "".join(out_parts).encode("utf-8")
        finally:
            try:
                from common.live_decode import clear as clear_decode

                clear_decode(request_id)
            except Exception:
                pass
            closer = getattr(upstream, "aclose", None)
            if closer is not None:
                await closer()

    return StreamingResponse(
        _rewrite(),
        status_code=result.status_code,
        headers=dict(result.headers),
        media_type=result.media_type,
    )


def _is_http_request(request: Optional[Request]) -> bool:
    """True for a Starlette/FastAPI request. Console flights pass a stand-in."""
    return request is not None and getattr(request, "url", None) is not None


async def forward_llm_chat(
    payload: dict,
    *,
    request: Optional[Request] = None,
    forward_fn: Optional[Callable[..., Any]] = None,
    generate_only: bool = False,
    allow_readonly: bool = False,
) -> Response:
    """POST /v1/chat/completions at Tabby, or llama-server when GGUF is loaded."""
    import json

    from sidecar.llama_adapter import adapt_chat_payload

    llama, llama_client = llm_forward_client()
    body = (
        adapt_chat_payload(payload, allow_readonly=allow_readonly)
        if llama
        else dict(payload or {})
    )
    raw = json.dumps(body).encode("utf-8")
    client = llama_client if llama else None
    extra = None
    if generate_only and not llama:
        extra = {GENERATE_ONLY_HEADER: "1"}
        if allow_readonly:
            extra[CODE_READONLY_HEADER] = "1"
    if _is_http_request(request):
        send = forward_fn or forward
        send_kwargs = {
            "path": "/v1/chat/completions",
            "body": raw,
            "client": client,
        }
        if extra and send is forward:
            send_kwargs["extra_headers"] = extra
        result = await send(request, **send_kwargs)
    else:
        chat_kwargs = {"client": client}
        if generate_only and not llama:
            chat_kwargs["generate_only"] = True
            if allow_readonly:
                chat_kwargs["allow_readonly"] = True
        result = await forward_chat(raw, **chat_kwargs)
    if llama:
        try:
            from common.live_decode import note_chat_turn

            note_chat_turn(payload)
        except Exception:
            pass
        if isinstance(result, StreamingResponse):
            return _rewrite_llama_stream(result)
    return result


async def forward_chat(
    body: bytes,
    *,
    client: Optional[httpx.AsyncClient] = None,
    generate_only: bool = False,
    allow_readonly: bool = False,
) -> Response:
    """POST /v1/chat/completions at Tabby. Console jobs have no inbound FastAPI Request."""
    http = client or get_client()
    key = ensure_backend_key()
    headers = {
        "authorization": f"Bearer {key}",
        "x-api-key": key,
        "content-type": "application/json",
        "accept": "text/event-stream",
    }
    if generate_only:
        headers[GENERATE_ONLY_HEADER] = "1"
        if allow_readonly:
            headers[CODE_READONLY_HEADER] = "1"
    req = http.build_request(
        "POST",
        "/v1/chat/completions",
        headers=headers,
        content=body,
    )
    backend = await http.send(req, stream=True)
    excluded = {"content-encoding", "content-length", "transfer-encoding", "connection"}
    out_headers = {
        name: value
        for name, value in backend.headers.items()
        if name.lower() not in excluded
    }

    async def chunks() -> Iterable[bytes]:
        try:
            async for chunk in backend.aiter_raw():
                yield chunk
        finally:
            await backend.aclose()

    return StreamingResponse(
        chunks(),
        status_code=backend.status_code,
        headers=out_headers,
        media_type=backend.headers.get("content-type"),
    )


def _generate_headers(*, stream: bool) -> dict[str, str]:
    key = ensure_backend_key()
    return {
        "authorization": f"Bearer {key}",
        "x-api-key": key,
        GENERATE_ONLY_HEADER: "1",
        "content-type": "application/json",
        "accept": "text/event-stream" if stream else "application/json",
    }


async def generate_chat(
    payload: dict,
    *,
    client: Optional[httpx.AsyncClient] = None,
) -> dict:
    """Non-streaming completion on Tabby or llama-server, skipping public image intercepts."""
    from sidecar.llama_adapter import adapt_chat_payload, cut_completion_stops

    llama = False
    if client is None:
        llama, llama_client = llm_forward_client()
        if llama:
            client = llama_client
    http = client or get_client()
    body = adapt_chat_payload(payload) if llama else dict(payload or {})
    try:
        from common.safe_mode import apply_safe_mode_payload

        body = apply_safe_mode_payload(body)
    except Exception:
        pass
    body["stream"] = False
    response = await http.post(
        "/v1/chat/completions",
        headers=_generate_headers(stream=False),
        json=body,
    )
    response.raise_for_status()
    data = response.json()
    if not isinstance(data, dict):
        raise RuntimeError("Backend chat completion returned a non-object.")
    if llama:
        data = cut_completion_stops(data)
    try:
        from common.safe_mode import safe_mode_on, strip_tool_calls_from_payload

        if safe_mode_on():
            data = strip_tool_calls_from_payload(data)
    except Exception:
        pass
    return data


async def generate_chat_stream(
    payload: dict,
    *,
    client: Optional[httpx.AsyncClient] = None,
):
    """Streaming completion on Tabby or llama-server, skipping public image intercepts."""
    from sidecar.llama_adapter import adapt_chat_payload, rewrite_sse_line

    llama = False
    if client is None:
        llama, llama_client = llm_forward_client()
        if llama:
            client = llama_client
    http = client or get_client()
    body = adapt_chat_payload(payload) if llama else dict(payload or {})
    try:
        from common.safe_mode import apply_safe_mode_payload

        body = apply_safe_mode_payload(body)
    except Exception:
        pass
    body["stream"] = True
    req = http.build_request(
        "POST",
        "/v1/chat/completions",
        headers=_generate_headers(stream=True),
        json=body,
    )
    backend = await http.send(req, stream=True)
    in_think = False
    state: dict = {}
    try:
        async for line in backend.aiter_lines():
            if llama and line.startswith("data:"):
                line, in_think = rewrite_sse_line(line, in_think=in_think, state=state)
                if not line:
                    continue
            try:
                from common.safe_mode import safe_mode_on, strip_sse_json_line

                if safe_mode_on() and str(line).startswith("data:"):
                    line = strip_sse_json_line(line)
            except Exception:
                pass
            yield line
    finally:
        await backend.aclose()
