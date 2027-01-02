"""Chat Completions at the edge: phrase-switch, queue, images, then proxy."""

from __future__ import annotations

from typing import Any, Awaitable, Callable, Optional

from fastapi import Request
from sse_starlette import EventSourceResponse
from fastapi.responses import StreamingResponse

from sidecar.paths import ensure_import_path

ensure_import_path()

from common.agent_loop import inject_loop_break, inject_zero_change_hint
from common.gpu_mode import public_api_base
from common.networking import DisconnectHandler
from common.pasted_images import latest_turn_image, materialize_pasted_images
from common.phrase_switch import (
    comfy_idle_response,
    gpu_is_comfy,
    handle_if_requested,
    inject_clipboard_save_hint,
    is_restart_request,
    last_role,
    last_user_text,
    requested_profile,
    restart_reply_text,
    should_yield_comfy_to_llm,
    start_restart,
    start_switch,
    switch_reply_text,
    text_response,
    tools_without_format_response,
    yield_comfy_to_llm_response,
)
from endpoints.OAI.types.chat_completion import ChatCompletionRequest
from sidecar import proxy as proxy_mod
from sidecar.model_status import llm_is_ready


async def handle_chat_completion(
    request: Request,
    raw: Optional[dict[str, Any]] = None,
    *,
    proxy_fn: Optional[Callable[..., Awaitable[Any]]] = None,
    image_handler: Optional[Callable[..., Awaitable[Any]]] = None,
    skip_occupancy: bool = False,
) -> Any:
    """Public /v1/chat/completions path. Does not generate inside this process."""
    body = raw if raw is not None else await request.json()
    data = ChatCompletionRequest.model_validate(body)
    api_base = public_api_base(request)
    materialize_pasted_images(data)
    early = handle_if_requested(data, api_base=api_base, defer_switch=True)
    if early is not None:
        return early
    from common.safe_mode import apply_safe_mode_request, wrap_safe_mode_result

    apply_safe_mode_request(data, allow_readonly=False)
    switching = is_restart_request(data) or bool(requested_profile(data))
    if not switching:
        inject_clipboard_save_hint(data, api_base=api_base)
        inject_zero_change_hint(data)
        inject_loop_break(data)

    source_image = latest_turn_image(data)
    disconnect_handler = DisconnectHandler(request, "/v1/chat/completions")
    from ui.occupancy import StackGate, stream_and_release

    gate = StackGate(
        str(getattr(data, "user", None) or "api"),
        kind="chat",
        prompt=last_user_text(data),
    )
    handed_off = False
    try:
        if not skip_occupancy:
            await gate.wait_until_acquired(disconnect_handler)
        if is_restart_request(data):
            if not start_restart():
                return text_response(
                    data,
                    "Restart is not available on this host. Send help for the chat phrases.",
                )
            return text_response(data, restart_reply_text())
        name = requested_profile(data)
        if name:
            start_switch(name)
            return text_response(data, switch_reply_text(name))

        handler = image_handler
        if handler is None:
            from images.chat import handle as handle_image_chat

            handler = handle_image_chat
        image_response = await handler(
            data,
            api_base,
            source_image=source_image,
            llm_ready=llm_is_ready(),
            gpu_is_comfy=gpu_is_comfy(),
            disconnect_handler=disconnect_handler,
        )
        if image_response is not None:
            return image_response
        if not llm_is_ready():
            tool_followup = last_role(data) in ("tool", "function")
            if not gpu_is_comfy():
                if not tool_followup:
                    from common.phrase_switch import llm_not_ready_response

                    return await llm_not_ready_response(data)
            elif should_yield_comfy_to_llm(data):
                return await yield_comfy_to_llm_response(data)
            else:
                return await comfy_idle_response(data, api_base=api_base)
        refused = tools_without_format_response(data)
        if refused is not None:
            return refused

        payload = data.model_dump(mode="json", exclude_none=True)
        try:
            from common.live_decode import arm_chat_turn
            from common.phrase_switch import gpu_is_llama

            arm_chat_turn(
                data,
                f"edge:{id(request)}",
                prefill=not gpu_is_llama(),
            )
        except Exception:
            pass
        result = await proxy_mod.forward_llm_chat(
            payload, request=request, forward_fn=proxy_fn
        )
        result = wrap_safe_mode_result(result)
        if isinstance(result, EventSourceResponse):
            handed_off = True
            return EventSourceResponse(
                stream_and_release(gate, result, adopt=True),
                ping=result.ping if hasattr(result, "ping") else 15,
                sep="\n",
            )
        if isinstance(result, StreamingResponse) and not skip_occupancy:
            handed_off = True
            return StreamingResponse(
                stream_and_release(gate, result, adopt=True),
                status_code=result.status_code,
                headers=dict(result.headers),
                media_type=result.media_type,
            )
        return result
    finally:
        if not skip_occupancy and not handed_off:
            await gate.release()
