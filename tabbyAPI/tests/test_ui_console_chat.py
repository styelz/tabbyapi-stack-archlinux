import asyncio
import unittest
from types import SimpleNamespace
from unittest import mock

from images import chat as images_chat
from ui.chat import completion_request_from_payload
from ui.manager import sanitize_chat_payload
from common.phrase_switch import (
    handle_if_requested,
    image_job_done_text,
    image_ready_response,
    is_help_request,
    is_list_request,
    is_restart_request,
    missing_profile_reply,
    requested_profile,
)
from endpoints.OAI.types.chat_completion import ChatCompletionMessage, ChatCompletionRequest


class ConsoleImageChatTests(unittest.TestCase):
    def test_handle_accepts_console_flag(self):
        self.assertIn("console", images_chat.handle.__code__.co_varnames)

    def test_console_generate_skips_file_tools(self):
        async def go():
            data = ChatCompletionRequest(
                messages=[
                    ChatCompletionMessage(role="user", content="draw a picture of a red cube")
                ]
            )
            plan = mock.Mock(
                action="generate",
                items=[{"prompt": "red cube", "output_path": "images/a.png"}],
            )
            started = mock.Mock(id="job-ui")
            with (
                mock.patch.object(
                    images_chat, "classify_image_turn", new=mock.AsyncMock(return_value=plan)
                ),
                mock.patch.object(images_chat, "active_mcp_image_job", return_value=None),
                mock.patch.object(
                    images_chat, "_start_mixed_job", new=mock.AsyncMock(return_value=started)
                ) as start,
                mock.patch.object(images_chat, "_write_site_code", new=mock.AsyncMock()) as write,
                mock.patch.object(
                    images_chat, "_hold_then_reply", new=mock.AsyncMock(return_value="held")
                ) as hold,
            ):
                result = await images_chat.handle(
                    data, api_base="http://x", llm_ready=True, console=True, chat_id="conv-1"
                )
            write.assert_not_called()
            start.assert_awaited()
            hold.assert_awaited()
            self.assertTrue(hold.await_args.kwargs.get("console"))
            self.assertFalse(hold.await_args.kwargs.get("mixed"))
            self.assertEqual(start.await_args.kwargs.get("chat_id"), "conv-1")
            self.assertEqual(result, "held")

        asyncio.run(go())


class ConsoleImageReplyTests(unittest.TestCase):
    def _job(self, **kwargs):
        url = kwargs.pop(
            "url",
            "https://gpu.example/v1/images/generated-20260824-060727-122943.png",
        )
        defaults = dict(
            id="748b6eef-f8ac-4529-a6b3-be3c7ffd1730",
            error="",
            restore=True,
            wait_text=(
                "About 3 minutes to render (Flux), then about 65 seconds "
                "to reload the coding model."
            ),
            items=[],
            url=url,
        )
        defaults.update(kwargs)
        url = defaults.pop("url")
        job = SimpleNamespace(**defaults)
        return job, url

    def test_console_reply_hides_job_jargon(self):
        data = ChatCompletionRequest(
            messages=[ChatCompletionMessage(role="user", content="create an image of c3po and r2d2")]
        )
        job, url = self._job()
        with mock.patch.object(
            images_chat, "living_download_pairs", return_value=[(url, "images/generated.png")]
        ), mock.patch("common.gpu_mode.flux_checkpoint_ready", return_value=True):
            response = images_chat._url_response(
                data, job, "https://gpu.example/v1", console=True
            )
        text = response.choices[0].message.content
        self.assertNotIn("tabby-image-job:", text)
        self.assertNotIn(job.id, text)
        self.assertNotIn("image(s) from this turn", text)
        self.assertNotIn("Another picture:", text)
        self.assertNotIn("This picture:", text)
        self.assertIn("Here's the picture", text)
        self.assertIn("![](/v1/images/generated-20260824-060727-122943.png)", text)
        self.assertEqual(text.count("generated-20260824-060727-122943.png"), 1)
        self.assertNotIn(url, text)
        self.assertNotIn("to render", text)
        self.assertNotIn("to reload the coding model", text)
        self.assertNotIn(job.wait_text, text)
        self.assertIn("Rendered with Flux", text)
        self.assertIn("It's also in Gallery", text)

    def test_ide_reply_still_stamps_job(self):
        data = ChatCompletionRequest(
            messages=[ChatCompletionMessage(role="user", content="generate an image of a cube")]
        )
        job, url = self._job()
        with mock.patch.object(
            images_chat, "living_download_pairs", return_value=[(url, "images/generated.png")]
        ):
            response = images_chat._url_response(
                data, job, "https://gpu.example/v1", console=False
            )
        text = response.choices[0].message.content
        self.assertIn("tabby-image-job:", text)
        self.assertIn(job.id, text)
        self.assertNotIn("Another picture:", text)
        self.assertNotIn("This picture:", text)

    def test_image_ready_text_is_not_doubled(self):
        data = ChatCompletionRequest(
            messages=[ChatCompletionMessage(role="user", content="a red cube")]
        )
        with mock.patch("common.gpu_mode.flux_checkpoint_ready", return_value=True):
            text = image_ready_response(
                data, "generated-x.png", api_base="http://x"
            ).choices[0].message.content
        self.assertNotIn("Another picture:", text)
        self.assertNotIn("This picture:", text)
        self.assertNotIn("to render", text)
        self.assertNotIn("to reload the coding model", text)
        self.assertIn("Rendered with Flux", text)
        self.assertEqual(text.count("Rendered with"), 1)

    def test_done_text_names_backend_and_elapsed(self):
        qwen = image_job_done_text(
            "qwen-image: a logo that says Cafe",
            restore=True,
            elapsed_s=238,
        )
        self.assertIn("Rendered with Qwen-Image in 3m 58s", qwen)
        self.assertIn("The coding model is loaded again", qwen)
        self.assertNotIn("to render", qwen)
        with mock.patch("common.gpu_mode.flux_checkpoint_ready", return_value=True):
            flux = image_job_done_text("a red cube", restore=False, elapsed_s=12)
            mixed = image_job_done_text(
                prompts=["a forest at dusk", "qwen-image: SALE poster"],
                restore=True,
            )
        self.assertIn("Rendered with Flux in 12s", flux)
        self.assertNotIn("coding model", flux)
        self.assertIn("Rendered 2 pictures in one Comfy session", mixed)
        self.assertIn("Flux", mixed)
        self.assertIn("Qwen-Image", mixed)

    def test_done_text_falls_back_to_qwen_when_flux_is_missing(self):
        with mock.patch("common.gpu_mode.flux_checkpoint_ready", return_value=False):
            text = image_job_done_text(
                prompts=["a forest at dusk", "qwen-image: SALE poster"],
                restore=True,
            )
        self.assertIn("Rendered 2 pictures in one Comfy session", text)
        self.assertIn("Qwen-Image", text)
        self.assertNotIn("Flux", text)

    def test_job_progress_line(self):
        job = SimpleNamespace(
            phase="starting_comfy", status="running", count=1, current_index=0
        )
        self.assertEqual(images_chat.job_progress_line(job), "Starting Comfy")
        job.phase = "generating"
        self.assertEqual(images_chat.job_progress_line(job), "Rendering in Comfy")
        job.phase = "restoring_llm"
        self.assertEqual(images_chat.job_progress_line(job), "Reloading the coding model")
        job.phase = "writing_code"
        self.assertEqual(images_chat.job_progress_line(job), "Writing the page")

    def test_console_inflight_hold_is_not_mixed(self):
        async def go():
            data = ChatCompletionRequest(
                messages=[
                    ChatCompletionMessage(role="user", content="draw a cube"),
                    ChatCompletionMessage(
                        role="assistant", content="tabby-image-job: job-ui"
                    ),
                    ChatCompletionMessage(role="user", content="still going?"),
                ]
            )
            job = SimpleNamespace(
                id="job-ui",
                status="running",
                items=[SimpleNamespace(output_path="images/logo.png")],
            )
            with (
                mock.patch.object(images_chat, "job_id_from_history", return_value="job-ui"),
                mock.patch.object(images_chat, "get_mcp_image_job", return_value=job),
                mock.patch.object(
                    images_chat, "_hold_then_reply", new=mock.AsyncMock(return_value="held")
                ) as hold,
            ):
                result = await images_chat.handle(
                    data, api_base="http://x", llm_ready=True, console=True
                )
            self.assertEqual(result, "held")
            self.assertTrue(hold.await_args.kwargs.get("console"))
            self.assertFalse(hold.await_args.kwargs.get("mixed"))

        asyncio.run(go())

    def test_remove_border_starts_img2img_job(self):
        import tempfile
        from pathlib import Path

        from PIL import Image
        from common.phrase_switch import border_edit_prompt, wants_border_trim

        self.assertTrue(wants_border_trim("remove the white border from this image"))
        self.assertFalse(wants_border_trim("remove the border-radius on the button"))
        self.assertIn("no white border", border_edit_prompt("remove the white border"))

        canvas = Image.new("RGB", (80, 80), "white")
        source = Path(tempfile.gettempdir()) / "source-trim-test.png"
        canvas.save(source, format="PNG")

        async def go():
            data = ChatCompletionRequest(
                messages=[
                    ChatCompletionMessage(
                        role="user",
                        content="remove the white border from this image",
                    )
                ],
                stream=False,
            )
            started = mock.Mock(id="job-img2img")
            with (
                mock.patch.object(
                    images_chat, "_start_prompt_job", new=mock.AsyncMock(return_value=started)
                ) as start,
                mock.patch.object(
                    images_chat, "_hold_then_reply", new=mock.AsyncMock(return_value="held")
                ) as hold,
                mock.patch.object(
                    images_chat, "classify_image_turn", new=mock.AsyncMock()
                ) as classify,
            ):
                result = await images_chat.handle(
                    data,
                    api_base="http://x",
                    source_image=source,
                    llm_ready=True,
                    console=True,
                    chat_id="conv-1",
                )
            classify.assert_not_called()
            start.assert_awaited()
            kwargs = start.await_args.kwargs
            self.assertEqual(Path(kwargs.get("source_image")), source)
            self.assertEqual(kwargs.get("denoise"), 0.85)
            self.assertEqual(kwargs.get("chat_id"), "conv-1")
            self.assertIn("no white border", start.await_args.args[0])
            hold.assert_awaited()
            self.assertTrue(hold.await_args.kwargs.get("console"))
            self.assertEqual(result, "held")

        asyncio.run(go())


class ConsoleChatRequestTests(unittest.TestCase):
    def test_missing_temperature_uses_default(self):
        payload = sanitize_chat_payload({"messages": [{"role": "user", "content": "hello?"}]})
        self.assertNotIn("temperature", payload)
        self.assertNotIn("top_p", payload)
        self.assertNotIn("min_p", payload)
        req = completion_request_from_payload(payload)
        self.assertIsNotNone(req.temperature)
        self.assertGreater(req.temperature, 0)

    def test_sampler_keys_are_forwarded(self):
        payload = sanitize_chat_payload({
            "messages": [{"role": "user", "content": "hello?"}],
            "temperature": 0.2,
            "top_p": 0.9,
            "min_p": 0.05,
            "frequency_penalty": 0.1,
            "presence_penalty": 0.2,
            "max_tokens": 128,
        })
        self.assertEqual(payload["temperature"], 0.2)
        self.assertEqual(payload["top_p"], 0.9)
        self.assertEqual(payload["min_p"], 0.05)
        req = completion_request_from_payload(payload)
        self.assertEqual(req.temperature, 0.2)
        self.assertEqual(req.top_p, 0.9)
        self.assertEqual(req.max_tokens, 128)

    def test_ui_chat_requests_include_usage(self):
        payload = sanitize_chat_payload({"messages": [{"role": "user", "content": "hello?"}]})
        req = completion_request_from_payload(payload)
        self.assertTrue(req.stream_options)
        self.assertTrue(req.stream_options.include_usage)

    def test_explicit_null_temperature_is_coerced(self):
        req = ChatCompletionRequest(
            messages=[ChatCompletionMessage(role="user", content="hello?")],
            temperature=None,
        )
        self.assertIsNotNone(req.temperature)


class SlashCommandTests(unittest.TestCase):
    def _req(self, text):
        return ChatCompletionRequest(messages=[ChatCompletionMessage(role="user", content=text)])

    def test_slash_help_list_restart(self):
        self.assertTrue(is_help_request(self._req("/help")))
        self.assertTrue(is_list_request(self._req("/list models")))
        self.assertTrue(is_restart_request(self._req("/restart")))

    def test_slash_profile_aliases(self):
        self.assertEqual(requested_profile(self._req("/comfy")), "comfy")
        self.assertEqual(requested_profile(self._req("/llm")), "llm")
        self.assertEqual(requested_profile(self._req("/switch to comfy")), "comfy")

    def test_missing_profile_reply_skips_comfy(self):
        self.assertIsNone(missing_profile_reply("comfy"))
        self.assertIsNone(missing_profile_reply("llm"))

    def test_switch_to_missing_profile_does_not_start_load(self):
        with mock.patch("select_model.folder_for_choice", return_value=None):
            self.assertIn("not installed", missing_profile_reply("qwen36") or "")
            with mock.patch("common.phrase_switch.start_switch") as start:
                result = handle_if_requested(self._req("switch to qwen36"))
        start.assert_not_called()
        text = result.choices[0].message.content
        self.assertIn("not installed", text)
        self.assertIn("Models page", text)

    def test_website_save_image_assets_does_not_return_a_paste(self):
        ask = (
            "DESIGN AND BUILD a complete multi-page website.\n"
            "Use ONLY:\n"
            "- PHP 8+\n"
            "/index.php\n"
            "GENERATE THE IMAGES AND SAVE THEM TO THE PROJECT.\n"
            "3. Generate and save image assets where supported."
        )
        self.assertIsNone(handle_if_requested(self._req(ask)))

    def test_slash_php_path_is_not_an_unknown_model(self):
        self.assertIsNone(handle_if_requested(self._req("/index.php")))

    def test_save_this_image_still_returns_the_paste_url(self):
        with mock.patch(
            "common.phrase_switch.pasted_download_text",
            return_value="The pasted image is on this API host",
        ):
            result = handle_if_requested(self._req("save this image"))
        self.assertIsNotNone(result)
        self.assertIn("pasted image", result.choices[0].message.content)

    def test_console_chat_uses_dropdown_switch_path(self):
        from pathlib import Path

        src = Path(__file__).resolve().parents[1] / "ui" / "chat.py"
        text = src.read_text(encoding="utf-8")
        self.assertIn("apply_gpu_mode", text)
        self.assertIn("missing_profile_reply", text)
        self.assertNotIn("start_switch(name)", text)


class ConsolePhraseSwitchTests(unittest.IsolatedAsyncioTestCase):
    async def _run(self, text):
        from ui.chat import _run_console_work

        data = ChatCompletionRequest(
            messages=[ChatCompletionMessage(role="user", content=text)],
            stream=False,
        )
        handler = mock.Mock()
        handler.poll = mock.AsyncMock()
        return await _run_console_work(
            mock.Mock(),
            data,
            "pbp",
            "c1",
            False,
            [],
            "http://x",
            handler,
        )

    async def test_phrase_switch_uses_apply_gpu_mode(self):
        apply = mock.AsyncMock()
        with (
            mock.patch("ui.chat.requested_profile", return_value="gemma"),
            mock.patch("ui.chat.missing_profile_reply", return_value=None),
            mock.patch("ui.router.apply_gpu_mode", apply),
            mock.patch("ui.chat.switch_reply_text", return_value="Switching to gemma."),
        ):
            result = await self._run("switch to gemma")
        apply.assert_awaited_once_with("gemma")
        self.assertIn("Switching to gemma", result.choices[0].message.content)

    async def test_missing_profile_skips_apply_gpu_mode(self):
        apply = mock.AsyncMock()
        with (
            mock.patch("ui.chat.requested_profile", return_value="qwen36"),
            mock.patch("ui.chat.missing_profile_reply", return_value="qwen36 is not installed."),
            mock.patch("ui.router.apply_gpu_mode", apply),
        ):
            result = await self._run("switch to qwen36")
        apply.assert_not_called()
        self.assertIn("not installed", result.choices[0].message.content)


class UnpumpedAssistantTextTests(unittest.TestCase):
    def test_job_mark_and_hint_after_live_stream(self):
        from ui.chat import _unpumped_assistant_text

        extra = _unpumped_assistant_text(
            "writing the page",
            "tabby-image-job: abc-123\nwriting the page\nPoint img src at images/logo.png.",
        )
        self.assertIn("tabby-image-job: abc-123", extra)
        self.assertIn("Point img src at images/logo.png.", extra)
        self.assertNotIn("writing the page\nwriting the page", extra)

    def test_no_repeat_when_content_already_streamed(self):
        from ui.chat import _unpumped_assistant_text

        extra = _unpumped_assistant_text("hello", "hello")
        self.assertEqual(extra.strip(), "")


class PumpConsoleResultTests(unittest.IsolatedAsyncioTestCase):
    async def test_live_stream_pumps_tool_calls_without_repeating_body(self):
        from endpoints.OAI.types.chat_completion import (
            ChatCompletionMessage,
            ChatCompletionRequest,
            ChatCompletionRespChoice,
            ChatCompletionResponse,
        )
        from endpoints.OAI.types.tools import Tool, ToolCall
        from ui.chat import _pump_console_result
        from ui.flight import ConsoleFlight, reset_for_tests

        reset_for_tests()
        flight = ConsoleFlight("u", "c1", "code", "Create a landing page")
        flight.streamed_live = True
        flight.assembled = "writing the page"
        data = ChatCompletionRequest(
            messages=[ChatCompletionMessage(role="user", content="Create a landing page")],
            stream=True,
        )
        result = ChatCompletionResponse(
            model="gpt-4o",
            choices=[
                ChatCompletionRespChoice(
                    finish_reason="tool_calls",
                    message=ChatCompletionMessage(
                        role="assistant",
                        content=(
                            "tabby-image-job: abc-123\nwriting the page\n"
                            "Point img src at images/logo.png."
                        ),
                        tool_calls=[
                            ToolCall(
                                function=Tool(
                                    name="Write",
                                    arguments=(
                                        '{"path":"index.html","contents":"<html></html>"}'
                                    ),
                                )
                            )
                        ],
                    ),
                )
            ],
        )
        await _pump_console_result(flight, result, data)
        blob = b"".join(flight.chunks).decode()
        self.assertIn("tool_calls", blob)
        self.assertIn("index.html", blob)
        self.assertIn("Point img src", blob)
        self.assertIn("tabby-image-job: abc-123", blob)
        self.assertNotIn(
            '"content": "tabby-image-job: abc-123\\nwriting the page\\nPoint img src',
            blob,
        )


class ConsoleChatNotReadyTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        from ui.occupancy import reset_for_tests

        reset_for_tests()

    def tearDown(self):
        from ui.occupancy import reset_for_tests

        reset_for_tests()

    def _body(self):
        return {
            "messages": [{"role": "user", "content": "hello"}],
            "stream": False,
        }

    def test_source_uses_loading_helper_not_status_error(self):
        from pathlib import Path
        import ui.chat as ui_chat
        import endpoints.OAI.utils.pipeline as pipeline

        chat_src = Path(ui_chat.__file__).read_text(encoding="utf-8")
        pipe_src = Path(pipeline.__file__).read_text(encoding="utf-8")
        self.assertIn("run_chat_completion_turn", chat_src)
        self.assertIn("llm_not_ready_response", pipe_src)
        self.assertNotIn("The coding model is not loaded", chat_src)
        self.assertNotIn("The coding model is not loaded", pipe_src)

    async def test_chat_while_loading_says_still_loading(self):
        from fastapi import HTTPException
        from ui.chat import run_console_chat

        handler = mock.Mock()
        handler.poll = mock.AsyncMock()
        request = mock.Mock()
        with (
            mock.patch("ui.chat.model") as mdl,
            mock.patch("endpoints.OAI.utils.pipeline.model") as pipe_mdl,
            mock.patch("ui.chat.handle_if_requested", return_value=None),
            mock.patch(
                "endpoints.OAI.utils.pipeline.handle_image_chat",
                new=mock.AsyncMock(return_value=None),
            ),
            mock.patch("ui.chat.gpu_is_comfy", return_value=False),
            mock.patch("endpoints.OAI.utils.pipeline.gpu_is_comfy", return_value=False),
            mock.patch("ui.chat.public_api_base", return_value="http://x"),
            mock.patch("ui.chat.DisconnectHandler", return_value=handler),
            mock.patch("common.phrase_switch.switch_in_progress", return_value=True),
            mock.patch("common.phrase_switch.switch_lock_name", return_value="qwen"),
            mock.patch(
                "common.phrase_switch.wait_hint", return_value="Wait about 65 seconds"
            ),
        ):
            mdl.container = None
            pipe_mdl.container = None
            result = await run_console_chat(request, self._body())
        self.assertNotIsInstance(result, HTTPException)
        text = result.choices[0].message.content
        self.assertIn("still loading", text.lower())
        self.assertNotIn("not loaded", text.lower())
        self.assertNotIn("Status", text)

    async def test_chat_when_idle_unloaded_is_not_loaded_copy(self):
        from ui.chat import run_console_chat

        handler = mock.Mock()
        handler.poll = mock.AsyncMock()
        request = mock.Mock()
        with (
            mock.patch("ui.chat.model") as mdl,
            mock.patch("endpoints.OAI.utils.pipeline.model") as pipe_mdl,
            mock.patch("ui.chat.handle_if_requested", return_value=None),
            mock.patch(
                "endpoints.OAI.utils.pipeline.handle_image_chat",
                new=mock.AsyncMock(return_value=None),
            ),
            mock.patch("ui.chat.gpu_is_comfy", return_value=False),
            mock.patch("endpoints.OAI.utils.pipeline.gpu_is_comfy", return_value=False),
            mock.patch("ui.chat.public_api_base", return_value="http://x"),
            mock.patch("ui.chat.DisconnectHandler", return_value=handler),
            mock.patch("common.phrase_switch.switch_in_progress", return_value=False),
            mock.patch("images.jobs.active_mcp_image_job", return_value=None),
        ):
            mdl.container = None
            pipe_mdl.container = None
            result = await run_console_chat(request, self._body())
        text = result.choices[0].message.content
        self.assertIn("not loaded", text.lower())


class ConsoleResumeAfterRestartTests(unittest.IsolatedAsyncioTestCase):
    async def test_resume_without_a_live_flight_ends_the_stream(self):
        from ui.chat import run_console_chat
        from ui.flight import reset_for_tests

        reset_for_tests()
        request = mock.Mock()
        result = await run_console_chat(
            request,
            {"resume": True, "conversation_id": "t1", "stream": True},
            username="u",
        )
        chunks = []
        async for item in result.body_iterator:
            if isinstance(item, (bytes, bytearray)):
                chunks.append(bytes(item))
            else:
                chunks.append(str(item).encode("utf-8"))
        blob = b"".join(chunks)
        self.assertIn(b"[DONE]", blob)
        reset_for_tests()
