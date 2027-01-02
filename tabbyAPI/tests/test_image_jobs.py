import json
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

from endpoints.core.image_jobs import generate_images_job, loaded_tabby_name


class ImageJobsTests(unittest.IsolatedAsyncioTestCase):
    async def test_generate_restores_llm_after_handoff(self):
        png = Path("/tmp/generated-1.png")
        with (
            mock.patch("images.jobs.loaded_tabby_name", return_value="qwen"),
            mock.patch("images.jobs.last_profile", return_value="qwen"),
            mock.patch("images.jobs.ensure_comfy", new=mock.AsyncMock()) as ensure,
            mock.patch("images.jobs.reload_last_llm", new=mock.AsyncMock()) as reload,
            mock.patch("images.jobs.generate_image", return_value=b"\x89PNG"),
            mock.patch("images.jobs.save_generated_image", return_value=png),
        ):
            saved = await generate_images_job("a red cube", restore=True)
        self.assertEqual(saved, [png])
        ensure.assert_awaited_once()
        reload.assert_awaited_once_with("qwen")

    async def test_generate_stays_on_comfy_when_not_restoring(self):
        png = Path("/tmp/generated-2.png")
        with (
            mock.patch("images.jobs.loaded_tabby_name", return_value=None),
            mock.patch("images.jobs.last_profile", return_value="qwen"),
            mock.patch("images.jobs.ensure_comfy", new=mock.AsyncMock()) as ensure,
            mock.patch("images.jobs.reload_last_llm", new=mock.AsyncMock()) as reload,
            mock.patch("images.jobs.generate_image", return_value=b"\x89PNG"),
            mock.patch("images.jobs.save_generated_image", return_value=png),
        ):
            saved = await generate_images_job("a red cube", restore=False)
        self.assertEqual(saved, [png])
        ensure.assert_awaited_once()
        reload.assert_not_awaited()

    async def test_ensure_comfy_stops_llama_first(self):
        from images.jobs import ensure_comfy

        order = []

        def stop_llama(*_a, **_k):
            order.append("llama")

        def start_comfy(*_a, **_k):
            order.append("comfy")

        with (
            mock.patch("sidecar.settings.is_sidecar_process", return_value=False),
            mock.patch("images.jobs.comfy_up", side_effect=[False, False, True]),
            mock.patch("images.jobs.loaded_tabby_name", return_value=None),
            mock.patch("images.jobs.llama_up", return_value=True),
            mock.patch("images.jobs.stop_llama", stop_llama),
            mock.patch("images.jobs.start_comfy_if_needed", start_comfy),
            mock.patch("images.jobs.write_mode"),
            mock.patch("common.phrase_switch.set_switch_lock"),
            mock.patch("common.phrase_switch.clear_switch_lock"),
            mock.patch("common.switch_times.record_ready"),
        ):
            await ensure_comfy()
        self.assertEqual(order, ["llama", "comfy"])

    async def test_generate_items_restore_once(self):
        png = Path("/tmp/generated-3.png")
        with (
            mock.patch("images.jobs.loaded_tabby_name", return_value="qwen"),
            mock.patch("images.jobs.last_profile", return_value="qwen"),
            mock.patch("images.jobs.ensure_comfy", new=mock.AsyncMock()) as ensure,
            mock.patch("images.jobs.reload_last_llm", new=mock.AsyncMock()) as reload,
            mock.patch("images.jobs.generate_image", return_value=b"\x89PNG"),
            mock.patch("images.jobs.save_generated_image", return_value=png),
        ):
            saved = await generate_images_job(
                items=[
                    {"prompt": "qwen-image: logo", "size": "1024x1024"},
                    {"prompt": "a cafe interior"},
                    {"prompt": "latte art"},
                ],
                restore=True,
            )
        self.assertEqual(saved, [png, png, png])
        ensure.assert_awaited_once()
        reload.assert_awaited_once_with("qwen")

    def test_loaded_name_requires_a_ready_container(self):
        with mock.patch("images.jobs.model") as model_mod:
            model_mod.container = None
            with mock.patch("sidecar.settings.is_sidecar_process", return_value=False):
                self.assertIsNone(loaded_tabby_name())

    def test_loaded_name_uses_backend_when_sidecar(self):
        with mock.patch("sidecar.settings.is_sidecar_process", return_value=True):
            with mock.patch("sidecar.model_status.loaded_model_id", return_value="Qwen3.5-9B"):
                self.assertEqual(loaded_tabby_name(), "Qwen3.5-9B")

    def test_batch_wait_adds_renders_not_extra_llm_reloads(self):
        from common.phrase_switch import image_job_wait_seconds

        one = image_job_wait_seconds("a red cube", restore=True, count=1)
        three = image_job_wait_seconds(
            prompts=["a red cube", "a blue cube", "a green cube"], restore=True
        )
        self.assertGreater(three, one)
        self.assertLess(three, one * 3)

    def test_job_json_includes_paths_and_urls(self):
        from endpoints.core.image_jobs import McpImageItem, McpImageJob, mcp_job_to_dict

        job = McpImageJob(
            id="job-json",
            items=[
                McpImageItem(
                    prompt="logo",
                    output_path="images/logo.png",
                    urls=["https://gpu.example/v1/images/a.png"],
                    status="done",
                )
            ],
            restore=True,
            api_base="https://gpu.example/v1",
            wait_text="about 4 minutes",
            wait_s=240,
            status="done",
            phase="done",
            urls=["https://gpu.example/v1/images/a.png"],
        )
        payload = mcp_job_to_dict(job)
        self.assertEqual(payload["id"], "job-json")
        self.assertEqual(payload["items"][0]["output_path"], "images/logo.png")
        self.assertEqual(payload["urls"][0], "https://gpu.example/v1/images/a.png")
        self.assertFalse(payload["client_saved"])

    async def test_finished_job_survives_a_restart(self):
        from endpoints.core.image_jobs import (
            McpImageItem,
            McpImageJob,
            _persist_jobs,
            get_mcp_image_job,
            reset_mcp_image_jobs_for_tests,
        )

        with tempfile.TemporaryDirectory() as raw:
            with mock.patch("common.gpu_mode.GENERATED_DIR", Path(raw)):
                await reset_mcp_image_jobs_for_tests()
                job = McpImageJob(
                    id="job-restart-done",
                    items=[
                        McpImageItem(
                            prompt="qwen-image: logo",
                            output_path="images/logo.png",
                            urls=["https://gpu.example/v1/images/a.png"],
                            status="done",
                        )
                    ],
                    restore=True,
                    api_base="https://gpu.example/v1",
                    wait_text="about 4 minutes",
                    wait_s=240,
                    status="done",
                    phase="done",
                    urls=["https://gpu.example/v1/images/a.png"],
                    client_saved=False,
                )
                from endpoints.core.image_jobs import _MCP_JOBS, _MCP_ORDER

                _MCP_JOBS[job.id] = job
                _MCP_ORDER.append(job.id)
                _persist_jobs()

                # Simulate the process restarting: RAM state is gone, disk isn't.
                await reset_mcp_image_jobs_for_tests()
                recovered = get_mcp_image_job("job-restart-done")
                self.assertIsNotNone(recovered)
                self.assertEqual(recovered.status, "done")
                self.assertEqual(recovered.urls, ["https://gpu.example/v1/images/a.png"])
                self.assertFalse(recovered.client_saved)
                await reset_mcp_image_jobs_for_tests()

    async def test_finished_job_keeps_client_saved_across_restart(self):
        from endpoints.core.image_jobs import (
            McpImageItem,
            McpImageJob,
            _persist_jobs,
            get_mcp_image_job,
            reset_mcp_image_jobs_for_tests,
        )

        with tempfile.TemporaryDirectory() as raw:
            with mock.patch("common.gpu_mode.GENERATED_DIR", Path(raw)):
                await reset_mcp_image_jobs_for_tests()
                job = McpImageJob(
                    id="job-restart-saved",
                    items=[
                        McpImageItem(
                            prompt="qwen-image: logo",
                            output_path="images/logo.png",
                            urls=["https://gpu.example/v1/images/a.png"],
                            status="done",
                        )
                    ],
                    restore=True,
                    api_base="https://gpu.example/v1",
                    wait_text="about 4 minutes",
                    wait_s=240,
                    status="done",
                    phase="done",
                    urls=["https://gpu.example/v1/images/a.png"],
                    client_saved=True,
                )
                from endpoints.core.image_jobs import _MCP_JOBS, _MCP_ORDER

                _MCP_JOBS[job.id] = job
                _MCP_ORDER.append(job.id)
                _persist_jobs()
                await reset_mcp_image_jobs_for_tests()
                recovered = get_mcp_image_job("job-restart-saved")
                self.assertIsNotNone(recovered)
                self.assertEqual(recovered.status, "done")
                self.assertTrue(recovered.client_saved)
                await reset_mcp_image_jobs_for_tests()

    async def test_interrupted_job_keeps_finished_items_and_resumes(self):
        from endpoints.core.image_jobs import (
            McpImageItem,
            McpImageJob,
            _persist_jobs,
            active_mcp_image_job,
            get_mcp_image_job,
            reset_mcp_image_jobs_for_tests,
        )

        with tempfile.TemporaryDirectory() as raw:
            with mock.patch("common.gpu_mode.GENERATED_DIR", Path(raw)):
                await reset_mcp_image_jobs_for_tests()
                job = McpImageJob(
                    id="job-restart-partial",
                    items=[
                        McpImageItem(
                            prompt="qwen-image: logo",
                            output_path="images/logo.png",
                            urls=["https://gpu.example/v1/images/a.png"],
                            status="done",
                        ),
                        McpImageItem(
                            prompt="a cafe interior",
                            output_path="images/hero.png",
                            status="queued",
                        ),
                    ],
                    restore=True,
                    api_base="https://gpu.example/v1",
                    wait_text="about 4 minutes",
                    wait_s=240,
                    status="running",
                    phase="generating",
                    urls=["https://gpu.example/v1/images/a.png"],
                )
                from endpoints.core.image_jobs import _MCP_JOBS, _MCP_ORDER

                _MCP_JOBS[job.id] = job
                _MCP_ORDER.append(job.id)
                _persist_jobs()

                await reset_mcp_image_jobs_for_tests()
                active = active_mcp_image_job()
                self.assertIsNotNone(active)
                self.assertEqual(active.id, "job-restart-partial")
                recovered = get_mcp_image_job("job-restart-partial")
                self.assertEqual(recovered.status, "queued")
                self.assertEqual(recovered.error, "")
                self.assertEqual(recovered.urls, ["https://gpu.example/v1/images/a.png"])
                self.assertEqual(recovered.items[0].status, "done")
                self.assertEqual(recovered.items[1].status, "queued")
                disk = json.loads((Path(raw) / "mcp_jobs.json").read_text(encoding="utf-8"))
                self.assertEqual(disk[-1]["status"], "queued")
                self.assertEqual(disk[-1]["items"][1]["status"], "queued")
                await reset_mcp_image_jobs_for_tests()

    async def test_coding_job_is_abandoned_on_restart(self):
        from endpoints.core.image_jobs import (
            McpImageItem,
            McpImageJob,
            _persist_jobs,
            active_mcp_image_job,
            get_mcp_image_job,
            reset_mcp_image_jobs_for_tests,
        )

        with tempfile.TemporaryDirectory() as raw:
            with mock.patch("common.gpu_mode.GENERATED_DIR", Path(raw)):
                await reset_mcp_image_jobs_for_tests()
                job = McpImageJob(
                    id="job-coding",
                    items=[
                        McpImageItem(
                            prompt="qwen-image: logo",
                            output_path="images/logo.png",
                        )
                    ],
                    restore=True,
                    api_base="https://gpu.example/v1",
                    wait_text="",
                    wait_s=0,
                    status="coding",
                    phase="writing_code",
                    code_turns=2,
                )
                from endpoints.core.image_jobs import _MCP_JOBS, _MCP_ORDER

                _MCP_JOBS[job.id] = job
                _MCP_ORDER.append(job.id)
                _persist_jobs()
                await reset_mcp_image_jobs_for_tests()
                recovered = get_mcp_image_job("job-coding")
                self.assertEqual(recovered.status, "error")
                self.assertIn("restarted", (recovered.error or "").lower())
                self.assertIsNone(active_mcp_image_job())
                await reset_mcp_image_jobs_for_tests()

    async def test_stale_idle_coding_job_is_abandoned(self):
        from common import live_decode
        from endpoints.core.image_jobs import (
            CODING_IDLE_ABANDON_REASON,
            McpImageItem,
            McpImageJob,
            STALE_JOB_S,
            active_mcp_image_job,
            reset_mcp_image_jobs_for_tests,
        )

        live_decode.reset_for_tests()
        with tempfile.TemporaryDirectory() as raw:
            with mock.patch("common.gpu_mode.GENERATED_DIR", Path(raw)):
                await reset_mcp_image_jobs_for_tests()
                job = McpImageJob(
                    id="job-coding-idle",
                    items=[
                        McpImageItem(
                            prompt="a short cinematic clip of leftover irc",
                            output_path="videos/clip.mp4",
                            modality="video",
                        )
                    ],
                    restore=True,
                    api_base="https://gpu.example/v1",
                    wait_text="",
                    wait_s=0,
                    status="coding",
                    phase="writing_code",
                    started_at=time.time() - STALE_JOB_S - 5,
                )
                from endpoints.core.image_jobs import _MCP_JOBS, _MCP_ORDER

                _MCP_JOBS[job.id] = job
                _MCP_ORDER.append(job.id)
                self.assertIsNone(active_mcp_image_job())
                self.assertEqual(job.status, "error")
                self.assertEqual(job.error, CODING_IDLE_ABANDON_REASON)
                await reset_mcp_image_jobs_for_tests()

    async def test_fresh_coding_job_stays_while_waiting_for_writes(self):
        from common import live_decode
        from endpoints.core.image_jobs import (
            McpImageItem,
            McpImageJob,
            active_mcp_image_job,
            reset_mcp_image_jobs_for_tests,
        )

        live_decode.reset_for_tests()
        with tempfile.TemporaryDirectory() as raw:
            with mock.patch("common.gpu_mode.GENERATED_DIR", Path(raw)):
                await reset_mcp_image_jobs_for_tests()
                job = McpImageJob(
                    id="job-coding-fresh",
                    items=[
                        McpImageItem(
                            prompt="logo",
                            output_path="images/logo.png",
                        )
                    ],
                    restore=True,
                    api_base="https://gpu.example/v1",
                    wait_text="",
                    wait_s=0,
                    status="coding",
                    phase="writing_code",
                    started_at=time.time(),
                )
                from endpoints.core.image_jobs import _MCP_JOBS, _MCP_ORDER

                _MCP_JOBS[job.id] = job
                _MCP_ORDER.append(job.id)
                active = active_mcp_image_job()
                self.assertIsNotNone(active)
                self.assertEqual(active.id, "job-coding-fresh")
                self.assertEqual(job.status, "coding")
                await reset_mcp_image_jobs_for_tests()

    async def test_stale_coding_job_kept_while_generate_is_live(self):
        from common import live_decode
        from endpoints.core.image_jobs import (
            McpImageItem,
            McpImageJob,
            STALE_JOB_S,
            active_mcp_image_job,
            reset_mcp_image_jobs_for_tests,
        )

        live_decode.reset_for_tests()
        live_decode.note_prefill("live-coding")
        try:
            with tempfile.TemporaryDirectory() as raw:
                with mock.patch("common.gpu_mode.GENERATED_DIR", Path(raw)):
                    await reset_mcp_image_jobs_for_tests()
                    job = McpImageJob(
                        id="job-coding-live",
                        items=[
                            McpImageItem(
                                prompt="logo",
                                output_path="images/logo.png",
                            )
                        ],
                        restore=True,
                        api_base="https://gpu.example/v1",
                        wait_text="",
                        wait_s=0,
                        status="coding",
                        phase="writing_code",
                        started_at=time.time() - STALE_JOB_S - 5,
                    )
                    from endpoints.core.image_jobs import _MCP_JOBS, _MCP_ORDER

                    _MCP_JOBS[job.id] = job
                    _MCP_ORDER.append(job.id)
                    active = active_mcp_image_job()
                    self.assertIsNotNone(active)
                    self.assertEqual(active.id, "job-coding-live")
                    self.assertEqual(job.status, "coding")
                    await reset_mcp_image_jobs_for_tests()
        finally:
            live_decode.reset_for_tests()

    async def test_foreign_coding_job_is_abandoned_for_a_new_chat(self):
        from endpoints.core.image_jobs import (
            CODING_ABANDON_REASON,
            McpImageItem,
            McpImageJob,
            abandon_foreign_coding_job,
            active_mcp_image_job,
            reset_mcp_image_jobs_for_tests,
            start_mcp_image_job,
        )

        with tempfile.TemporaryDirectory() as raw:
            with mock.patch("common.gpu_mode.GENERATED_DIR", Path(raw)):
                await reset_mcp_image_jobs_for_tests()
                leftover = McpImageJob(
                    id="844cd0b4-0704-45bf-8b07-9d18d18fa950",
                    items=[
                        McpImageItem(
                            prompt="logo",
                            output_path="images/logo.png",
                        )
                    ],
                    restore=True,
                    api_base="https://gpu.example/v1",
                    wait_text="",
                    wait_s=0,
                    status="coding",
                    phase="writing_code",
                    code_turns=1,
                )
                from endpoints.core.image_jobs import _MCP_JOBS, _MCP_ORDER

                _MCP_JOBS[leftover.id] = leftover
                _MCP_ORDER.append(leftover.id)
                self.assertTrue(
                    abandon_foreign_coding_job(
                        leftover, owner="pbp", chat_id="ws-fresh"
                    )
                )
                self.assertEqual(leftover.status, "error")
                self.assertIn("another chat", leftover.error)
                self.assertIsNone(active_mcp_image_job())
                self.assertFalse(
                    abandon_foreign_coding_job(
                        leftover, owner="pbp", chat_id="ws-fresh"
                    )
                )

                same = McpImageJob(
                    id="same-ws",
                    items=[
                        McpImageItem(
                            prompt="header",
                            output_path="images/header.png",
                        )
                    ],
                    restore=True,
                    api_base="https://gpu.example/v1",
                    wait_text="",
                    wait_s=0,
                    status="coding",
                    phase="writing_code",
                    owner="pbp",
                    chat_id="ws-fresh",
                )
                self.assertFalse(
                    abandon_foreign_coding_job(
                        same, owner="pbp", chat_id="ws-fresh"
                    )
                )
                self.assertEqual(same.status, "coding")

                ghost = McpImageJob(
                    id="ghost-coding",
                    items=[
                        McpImageItem(
                            prompt="logo",
                            output_path="images/logo.png",
                        )
                    ],
                    restore=True,
                    api_base="https://gpu.example/v1",
                    wait_text="",
                    wait_s=0,
                    status="coding",
                    phase="writing_code",
                )
                _MCP_JOBS[ghost.id] = ghost
                _MCP_ORDER.append(ghost.id)
                with (
                    mock.patch(
                        "images.jobs.launch_mcp_image_job", new=mock.AsyncMock()
                    ) as launch,
                    mock.patch(
                        "images.jobs.restore_llm_profile", return_value="qwen"
                    ),
                    mock.patch("images.jobs.refresh_job_wait"),
                ):
                    job, kind = await start_mcp_image_job(
                        seed=None,
                        restore=True,
                        api_base="https://gpu.example/v1",
                        items=[{"prompt": "logo", "output_path": "images/logo.png"}],
                        owner="pbp",
                        chat_id="ws-fresh",
                    )
                self.assertEqual(kind, "started")
                self.assertNotEqual(job.id, ghost.id)
                self.assertEqual(ghost.status, "error")
                self.assertEqual(ghost.error, CODING_ABANDON_REASON)
                launch.assert_awaited()
                await reset_mcp_image_jobs_for_tests()

    async def test_persisted_error_job_clears_unfinished_items(self):
        from endpoints.core.image_jobs import (
            McpImageItem,
            McpImageJob,
            _MCP_JOBS,
            _MCP_ORDER,
            _persist_jobs,
            get_mcp_image_job,
            reset_mcp_image_jobs_for_tests,
        )

        with tempfile.TemporaryDirectory() as raw:
            with mock.patch("common.gpu_mode.GENERATED_DIR", Path(raw)):
                await reset_mcp_image_jobs_for_tests()
                job = McpImageJob(
                    id="job-error-leftover-items",
                    items=[
                        McpImageItem(
                            prompt="hero",
                            output_path="images/hero.png",
                            status="done",
                            urls=["https://gpu.example/v1/images/a.png"],
                        ),
                        McpImageItem(
                            prompt="logo",
                            output_path="images/logo.png",
                            status="running",
                        ),
                    ],
                    restore=True,
                    api_base="https://gpu.example/v1",
                    wait_text="",
                    wait_s=0,
                    status="error",
                    phase="error",
                    error="Image job was cancelled",
                    urls=["https://gpu.example/v1/images/a.png"],
                )
                _MCP_JOBS[job.id] = job
                _MCP_ORDER.append(job.id)
                _persist_jobs()
                await reset_mcp_image_jobs_for_tests()
                recovered = get_mcp_image_job("job-error-leftover-items")
                self.assertEqual(recovered.status, "error")
                self.assertEqual(recovered.items[0].status, "done")
                self.assertEqual(recovered.items[1].status, "error")
                await reset_mcp_image_jobs_for_tests()

    async def test_get_job_merges_jobs_written_by_another_process(self):
        from endpoints.core.image_jobs import (
            JOBS_PERSIST_NAME,
            get_mcp_image_job,
            reset_mcp_image_jobs_for_tests,
        )

        payload = [
            {
                "id": "from-other-process",
                "items": [
                    {
                        "prompt": "hero",
                        "output_path": "images/hero.png",
                        "status": "queued",
                        "urls": [],
                        "error": "",
                        "modality": "image",
                    }
                ],
                "restore": True,
                "restore_name": "qwen",
                "api_base": "http://127.0.0.1:5001/v1",
                "wait_text": "",
                "wait_s": 0,
                "status": "coding",
                "phase": "writing_code",
                "urls": [],
                "error": "",
                "started_at": time.time(),
                "current_index": 0,
                "client_saved": False,
                "code_turns": 1,
                "owner": "",
                "chat_id": "",
            }
        ]
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            with mock.patch("common.gpu_mode.GENERATED_DIR", root):
                await reset_mcp_image_jobs_for_tests()
                self.assertIsNone(get_mcp_image_job("from-other-process"))
                (root / JOBS_PERSIST_NAME).write_text(json.dumps(payload))
                found = get_mcp_image_job("from-other-process")
                self.assertIsNotNone(found)
                self.assertEqual(found.status, "coding")
                self.assertEqual(found.items[0].output_path, "images/hero.png")
                await reset_mcp_image_jobs_for_tests()

    async def test_restart_abandon_error_resumes_unfinished_items(self):
        from endpoints.core.image_jobs import (
            McpImageItem,
            McpImageJob,
            RESTART_ABANDON_REASON,
            _MCP_JOBS,
            _MCP_ORDER,
            _persist_jobs,
            get_mcp_image_job,
            reset_mcp_image_jobs_for_tests,
        )

        with tempfile.TemporaryDirectory() as raw:
            with mock.patch("common.gpu_mode.GENERATED_DIR", Path(raw)):
                await reset_mcp_image_jobs_for_tests()
                job = McpImageJob(
                    id="job-restart-abandon-partial",
                    items=[
                        McpImageItem(
                            prompt="logo",
                            output_path="images/logo.png",
                            status="done",
                            urls=["https://gpu.example/v1/images/a.png"],
                        ),
                        McpImageItem(
                            prompt="hero",
                            output_path="images/hero.png",
                            status="error",
                            error=RESTART_ABANDON_REASON,
                        ),
                    ],
                    restore=True,
                    api_base="https://gpu.example/v1",
                    wait_text="",
                    wait_s=0,
                    status="error",
                    phase="error",
                    error=f"{RESTART_ABANDON_REASON} 1/2 image(s) already rendered — those URLs are still below.",
                    urls=["https://gpu.example/v1/images/a.png"],
                )
                _MCP_JOBS[job.id] = job
                _MCP_ORDER.append(job.id)
                _persist_jobs()
                await reset_mcp_image_jobs_for_tests()
                recovered = get_mcp_image_job("job-restart-abandon-partial")
                self.assertEqual(recovered.status, "queued")
                self.assertEqual(recovered.items[0].status, "done")
                self.assertEqual(recovered.items[1].status, "queued")
                self.assertEqual(recovered.error, "")
                await reset_mcp_image_jobs_for_tests()

    async def test_abandon_inflight_jobs_clears_running_and_disk(self):
        from endpoints.core.image_jobs import (
            McpImageItem,
            McpImageJob,
            _MCP_JOBS,
            _MCP_ORDER,
            abandon_inflight_jobs,
            active_mcp_image_job,
            reset_mcp_image_jobs_for_tests,
        )

        with tempfile.TemporaryDirectory() as raw:
            with mock.patch("common.gpu_mode.GENERATED_DIR", Path(raw)):
                await reset_mcp_image_jobs_for_tests()
                job = McpImageJob(
                    id="job-abandon-now",
                    items=[
                        McpImageItem(
                            prompt="scene",
                            output_path="images/hero.png",
                            status="running",
                        ),
                        McpImageItem(
                            prompt="logo",
                            output_path="images/logo.png",
                            status="queued",
                        ),
                    ],
                    restore=True,
                    api_base="https://gpu.example/v1",
                    wait_text="",
                    wait_s=0,
                    status="running",
                    phase="generating",
                )
                _MCP_JOBS[job.id] = job
                _MCP_ORDER.append(job.id)
                cleared = abandon_inflight_jobs("TabbyAPI is restarting.")
                self.assertEqual(cleared, 1)
                self.assertIsNone(active_mcp_image_job())
                self.assertEqual(job.status, "error")
                self.assertEqual(job.items[0].status, "error")
                self.assertEqual(job.items[1].status, "error")
                disk = json.loads((Path(raw) / "mcp_jobs.json").read_text(encoding="utf-8"))
                self.assertEqual(disk[-1]["status"], "error")
                self.assertEqual(disk[-1]["items"][1]["status"], "error")
                await reset_mcp_image_jobs_for_tests()

    async def test_abandon_inflight_jobs_cancels_worker(self):
        import asyncio

        from endpoints.core.image_jobs import (
            McpImageItem,
            McpImageJob,
            abandon_inflight_jobs,
            reset_mcp_image_jobs_for_tests,
        )
        import images.jobs as jobs

        with tempfile.TemporaryDirectory() as raw:
            with mock.patch("common.gpu_mode.GENERATED_DIR", Path(raw)):
                await reset_mcp_image_jobs_for_tests()
                job = McpImageJob(
                    id="job-cancel-worker",
                    items=[McpImageItem(prompt="scene", output_path="images/generated.png")],
                    restore=True,
                    api_base="https://gpu.example/v1",
                    wait_text="",
                    wait_s=0,
                    status="running",
                    phase="generating",
                )
                jobs._MCP_JOBS[job.id] = job
                jobs._MCP_ORDER.append(job.id)

                async def sleeper():
                    await asyncio.sleep(60)

                task = asyncio.get_running_loop().create_task(sleeper())
                jobs._MCP_TASK = task
                jobs._MCP_JOB_ID = job.id
                cleared = abandon_inflight_jobs("TabbyAPI is restarting.")
                self.assertEqual(cleared, 1)
                self.assertIsNone(jobs._MCP_TASK)
                self.assertIsNone(jobs._MCP_JOB_ID)
                await asyncio.sleep(0)
                self.assertTrue(task.cancelled() or task.done())
                await reset_mcp_image_jobs_for_tests()

    async def test_get_job_requeues_orphan_running_status(self):
        from endpoints.core.image_jobs import (
            McpImageItem,
            McpImageJob,
            _MCP_JOBS,
            _MCP_ORDER,
            get_mcp_image_job,
            reset_mcp_image_jobs_for_tests,
        )

        with tempfile.TemporaryDirectory() as raw:
            with mock.patch("common.gpu_mode.GENERATED_DIR", Path(raw)):
                await reset_mcp_image_jobs_for_tests()
                job = McpImageJob(
                    id="job-orphan-get",
                    items=[McpImageItem(prompt="scene", output_path="images/generated.png")],
                    restore=True,
                    api_base="https://gpu.example/v1",
                    wait_text="",
                    wait_s=0,
                    status="running",
                    phase="generating",
                )
                _MCP_JOBS[job.id] = job
                _MCP_ORDER.append(job.id)
                recovered = get_mcp_image_job("job-orphan-get")
                self.assertEqual(recovered.status, "queued")
                await reset_mcp_image_jobs_for_tests()

    async def test_running_job_with_no_worker_stays_active(self):
        from endpoints.core.image_jobs import (
            McpImageItem,
            McpImageJob,
            _MCP_JOBS,
            _MCP_ORDER,
            active_mcp_image_job,
            reset_mcp_image_jobs_for_tests,
        )

        with tempfile.TemporaryDirectory() as raw:
            with mock.patch("common.gpu_mode.GENERATED_DIR", Path(raw)):
                await reset_mcp_image_jobs_for_tests()
                job = McpImageJob(
                    id="job-orphan",
                    items=[McpImageItem(prompt="scene", output_path="images/generated.png")],
                    restore=True,
                    api_base="https://gpu.example/v1",
                    wait_text="",
                    wait_s=0,
                    status="running",
                    phase="generating",
                )
                _MCP_JOBS[job.id] = job
                _MCP_ORDER.append(job.id)
                active = active_mcp_image_job()
                self.assertIsNotNone(active)
                self.assertEqual(active.id, "job-orphan")
                self.assertEqual(job.status, "queued")
                await reset_mcp_image_jobs_for_tests()

    def test_new_items_uniquify_paths(self):
        from endpoints.core.image_jobs import _new_items

        items = _new_items(
            items=[
                {"prompt": "qwen-image: cafe logo", "output_path": "images/logo.png"},
                {"prompt": "hero banner", "output_path": "images/header.png"},
                {"prompt": "a red cube"},
                {"prompt": "a blue cube"},
            ]
        )
        self.assertEqual(items[0].output_path, "images/logo.png")
        self.assertEqual(items[1].output_path, "images/header.png")
        self.assertEqual(items[2].output_path, "images/generated.png")
        self.assertEqual(items[3].output_path, "images/generated-2.png")
        self.assertTrue(items[0].prompt.lower().startswith("qwen-image:"))
        self.assertFalse(items[1].prompt.lower().startswith("qwen-image:"))
        self.assertEqual(items[1].size, "1536x768")

    def test_new_items_keep_explicit_size(self):
        from endpoints.core.image_jobs import _new_items

        items = _new_items(
            items=[
                {
                    "prompt": "a red cube",
                    "output_path": "images/cube.png",
                    "size": "1536x768",
                }
            ]
        )
        self.assertEqual(items[0].size, "1536x768")

    def test_new_items_keep_source_image(self):
        from endpoints.core.image_jobs import _new_items

        items = _new_items(
            items=[
                {
                    "prompt": "same scene, no border",
                    "output_path": "images/generated.png",
                    "source_image": "/tmp/star.png",
                    "denoise": 0.85,
                }
            ]
        )
        self.assertEqual(items[0].source_image, "/tmp/star.png")
        self.assertEqual(items[0].denoise, 0.85)

    async def test_resume_skips_stale_leftover_job(self):
        from endpoints.core.image_jobs import (
            McpImageItem,
            McpImageJob,
            _MCP_JOBS,
            _MCP_ORDER,
            reset_mcp_image_jobs_for_tests,
            resume_persisted_jobs,
        )

        with tempfile.TemporaryDirectory() as raw:
            with mock.patch("common.gpu_mode.GENERATED_DIR", Path(raw)):
                await reset_mcp_image_jobs_for_tests()
                job = McpImageJob(
                    id="job-stale",
                    items=[McpImageItem(prompt="logo", output_path="images/logo.png")],
                    restore=True,
                    api_base="https://gpu.example/v1",
                    wait_text="",
                    wait_s=0,
                    status="queued",
                    phase="queued",
                    started_at=time.time() - 3 * 60 * 60,
                )
                _MCP_JOBS[job.id] = job
                _MCP_ORDER.append(job.id)
                with mock.patch(
                    "images.jobs.launch_mcp_image_job", new=mock.AsyncMock()
                ) as launch:
                    resumed = await resume_persisted_jobs()
                self.assertEqual(resumed, 0)
                self.assertEqual(job.status, "error")
                launch.assert_not_awaited()
                await reset_mcp_image_jobs_for_tests()

    async def test_resume_launches_recent_job(self):
        from endpoints.core.image_jobs import (
            McpImageItem,
            McpImageJob,
            _MCP_JOBS,
            _MCP_ORDER,
            reset_mcp_image_jobs_for_tests,
            resume_persisted_jobs,
        )

        with tempfile.TemporaryDirectory() as raw:
            with mock.patch("common.gpu_mode.GENERATED_DIR", Path(raw)):
                await reset_mcp_image_jobs_for_tests()
                job = McpImageJob(
                    id="job-fresh",
                    items=[McpImageItem(prompt="logo", output_path="images/logo.png")],
                    restore=True,
                    api_base="https://gpu.example/v1",
                    wait_text="",
                    wait_s=0,
                    status="queued",
                    phase="queued",
                    started_at=time.time() - 30,
                )
                _MCP_JOBS[job.id] = job
                _MCP_ORDER.append(job.id)
                with mock.patch(
                    "images.jobs.launch_mcp_image_job", new=mock.AsyncMock()
                ) as launch:
                    resumed = await resume_persisted_jobs()
                self.assertEqual(resumed, 1)
                launch.assert_awaited()
                await reset_mcp_image_jobs_for_tests()

    async def test_mixed_chat_removed_from_phrase_switch(self):
        import common.phrase_switch as ps

        self.assertFalse(hasattr(ps, "ensure_mixed_image_job"))


class CopyJobWorkspaceTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        folder = Path(self.tmp.name)
        from ui import chats, workspace

        chats.set_chats_dir(folder / "chats")
        workspace.set_workspaces_dir(folder / "ws")

    def tearDown(self):
        from ui import chats, workspace

        chats.set_chats_dir(None)
        workspace.set_workspaces_dir(None)
        self.tmp.cleanup()

    def test_copy_job_skips_chat_mode_conversation(self):
        from types import SimpleNamespace

        from images.jobs import copy_job_to_workspace
        from ui import chats

        chats.save_store(
            "u",
            {
                "chats": [
                    {
                        "id": "c1",
                        "mode": "chat",
                        "title": "Harbor",
                        "messages": [{"role": "user", "content": "harbor"}],
                    }
                ]
            },
        )
        job = SimpleNamespace(
            owner="u",
            chat_id="c1",
            status="done",
            workspace_files=[],
            workspace_copied=False,
        )
        with mock.patch("ui.workspace.copy_job_pngs", return_value=["images/a.png"]) as copy:
            copied = copy_job_to_workspace(job)
        copy.assert_not_called()
        self.assertEqual(copied, [])
        self.assertFalse(job.workspace_copied)

    def test_copy_job_copies_into_code_workspace(self):
        from types import SimpleNamespace

        from images.jobs import copy_job_to_workspace
        from ui import chats

        chats.save_store(
            "u",
            {
                "chats": [
                    {
                        "id": "w1",
                        "mode": "code",
                        "title": "Cafe",
                        "messages": [{"role": "user", "content": "logo"}],
                    }
                ]
            },
        )
        job = SimpleNamespace(
            owner="u",
            chat_id="w1",
            status="done",
            workspace_files=[],
            workspace_copied=False,
        )
        with mock.patch("ui.workspace.copy_job_pngs", return_value=["images/logo.png"]) as copy:
            copied = copy_job_to_workspace(job)
        copy.assert_called_once_with("u", "w1", job)
        self.assertEqual(copied, ["images/logo.png"])
        self.assertTrue(job.workspace_copied)

    def test_copy_job_uses_the_workspace_root_for_a_nested_chat(self):
        from types import SimpleNamespace

        from images.jobs import copy_job_to_workspace
        from ui import chats

        chats.save_store(
            "u",
            {
                "chats": [
                    {
                        "id": "root",
                        "mode": "code",
                        "title": "Workspace",
                        "messages": [{"role": "user", "content": "page"}],
                    },
                    {
                        "id": "nested",
                        "mode": "code",
                        "parentId": "root",
                        "title": "Thread",
                        "messages": [{"role": "user", "content": "forest"}],
                    },
                ]
            },
        )
        job = SimpleNamespace(
            owner="u",
            chat_id="nested",
            status="done",
            workspace_files=[],
            workspace_copied=False,
        )
        with mock.patch("ui.workspace.copy_job_pngs", return_value=["images/header.webp"]) as copy:
            copied = copy_job_to_workspace(job)
        copy.assert_called_once_with("u", "root", job)
        self.assertEqual(copied, ["images/header.webp"])

    async def test_restart_does_not_recopy_a_finished_workspace_job(self):
        from images.jobs import (
            McpImageItem,
            McpImageJob,
            _MCP_JOBS,
            _MCP_ORDER,
            _persist_jobs,
            reset_mcp_image_jobs_for_tests,
            resume_persisted_jobs,
        )

        with tempfile.TemporaryDirectory() as raw:
            with mock.patch("common.gpu_mode.GENERATED_DIR", Path(raw)):
                await reset_mcp_image_jobs_for_tests()
                job = McpImageJob(
                    id="job-copied",
                    items=[
                        McpImageItem(
                            prompt="a forest",
                            output_path="images/header.png",
                            urls=["https://gpu.example/v1/images/forest.png"],
                            status="done",
                        )
                    ],
                    restore=True,
                    api_base="https://gpu.example/v1",
                    wait_text="",
                    wait_s=0,
                    status="done",
                    phase="done",
                    urls=["https://gpu.example/v1/images/forest.png"],
                    owner="u",
                    chat_id="root",
                    workspace_copied=True,
                    workspace_files=["images/header.webp"],
                )
                _MCP_JOBS[job.id] = job
                _MCP_ORDER.append(job.id)
                _persist_jobs()
                await reset_mcp_image_jobs_for_tests()
                with mock.patch("ui.workspace.copy_job_pngs") as copy:
                    await resume_persisted_jobs()
                copy.assert_not_called()
                await reset_mcp_image_jobs_for_tests()

    async def test_legacy_done_job_is_not_recopied_on_boot(self):
        import json

        from images.jobs import (
            JOBS_PERSIST_NAME,
            McpImageItem,
            McpImageJob,
            _MCP_JOBS,
            _MCP_ORDER,
            _persist_jobs,
            get_mcp_image_job,
            reset_mcp_image_jobs_for_tests,
            resume_persisted_jobs,
        )

        with tempfile.TemporaryDirectory() as raw:
            with mock.patch("common.gpu_mode.GENERATED_DIR", Path(raw)):
                await reset_mcp_image_jobs_for_tests()
                job = McpImageJob(
                    id="job-legacy",
                    items=[
                        McpImageItem(
                            prompt="calm horizon",
                            output_path="images/header.png",
                            urls=["https://gpu.example/v1/images/plain.png"],
                            status="done",
                        )
                    ],
                    restore=True,
                    api_base="https://gpu.example/v1",
                    wait_text="",
                    wait_s=0,
                    status="done",
                    phase="done",
                    urls=["https://gpu.example/v1/images/plain.png"],
                    owner="u",
                    chat_id="root",
                )
                _MCP_JOBS[job.id] = job
                _MCP_ORDER.append(job.id)
                _persist_jobs()
                path = Path(raw) / JOBS_PERSIST_NAME
                rows = json.loads(path.read_text(encoding="utf-8"))
                for row in rows:
                    row.pop("workspace_copied", None)
                    row.pop("workspace_files", None)
                path.write_text(json.dumps(rows), encoding="utf-8")
                await reset_mcp_image_jobs_for_tests()
                recovered = get_mcp_image_job("job-legacy")
                self.assertTrue(recovered.workspace_copied)
                with mock.patch("ui.workspace.copy_job_pngs") as copy:
                    await resume_persisted_jobs()
                copy.assert_not_called()
                await reset_mcp_image_jobs_for_tests()

    async def test_restart_applies_the_newer_replacement_last(self):
        from images.jobs import (
            McpImageItem,
            McpImageJob,
            _MCP_JOBS,
            _MCP_ORDER,
            _persist_jobs,
            reset_mcp_image_jobs_for_tests,
            resume_persisted_jobs,
        )
        from ui import chats

        chats.save_store(
            "u",
            {
                "chats": [
                    {
                        "id": "root",
                        "mode": "code",
                        "title": "Workspace",
                        "messages": [{"role": "user", "content": "page"}],
                    }
                ]
            },
        )

        def job(job_id, started, url):
            return McpImageJob(
                id=job_id,
                items=[
                    McpImageItem(
                        prompt="header",
                        output_path="images/header.png",
                        urls=[url],
                        status="done",
                    )
                ],
                restore=False,
                api_base="https://gpu.example/v1",
                wait_text="",
                wait_s=0,
                status="done",
                phase="done",
                urls=[url],
                started_at=started,
                owner="u",
                chat_id="root",
                workspace_copied=False,
            )

        with tempfile.TemporaryDirectory() as raw:
            with mock.patch("common.gpu_mode.GENERATED_DIR", Path(raw)):
                await reset_mcp_image_jobs_for_tests()
                newer = job("newer", 200, "https://gpu.example/v1/images/forest.png")
                older = job("older", 100, "https://gpu.example/v1/images/plain.png")
                for item in (newer, older):
                    _MCP_JOBS[item.id] = item
                    _MCP_ORDER.append(item.id)
                _persist_jobs()
                await reset_mcp_image_jobs_for_tests()
                with mock.patch("ui.workspace.copy_job_pngs", return_value=["images/header.webp"]) as copy:
                    await resume_persisted_jobs()
                self.assertEqual([call.args[2].id for call in copy.call_args_list], ["older", "newer"])
                await reset_mcp_image_jobs_for_tests()

    def test_code_reply_names_the_webp_that_landed(self):
        from images.chat import _console_ready_text

        job = mock.Mock()
        job.modality = "image"
        pairs = [("http://127.0.0.1:5000/v1/images/generated-1.png", "images/header.png")]
        with mock.patch("images.chat.living_download_pairs", return_value=pairs):
            with mock.patch(
                "common.gpu_mode.chat_media_href",
                return_value="/v1/images/generated-1.png",
            ):
                with mock.patch(
                    "common.phrase_switch.image_job_done_text",
                    return_value="Rendered.",
                ):
                    text = _console_ready_text(
                        job, None, code=True, extra_files=["images/header.webp"]
                    )
        self.assertIn("![images/header.webp](/v1/images/generated-1.png)", text)
        self.assertNotIn("images/header.png", text)
        self.assertIn("images/header.webp", text)

    async def _run_code_batch(self, items, generate_image):
        from endpoints.core.image_jobs import (
            McpImageJob,
            _run_mcp_image_job,
            reset_mcp_image_jobs_for_tests,
        )

        saved = {"n": 0}

        def save_png(raw, owner=None):
            saved["n"] += 1
            path = Path(self._batch_dir.name) / f"generated-{saved['n']}.png"
            path.write_bytes(raw or b"\x89PNG")
            return path

        job = McpImageJob(
            id="job-code-batch",
            items=items,
            restore=True,
            api_base="https://gpu.example/v1",
            wait_text="",
            wait_s=0,
        )
        with (
            mock.patch("images.jobs.loaded_tabby_name", return_value="qwen"),
            mock.patch("images.jobs.last_profile", return_value="qwen"),
            mock.patch("images.jobs.ensure_comfy", new=mock.AsyncMock()),
            mock.patch("images.jobs.reload_last_llm", new=mock.AsyncMock()) as reload,
            mock.patch("images.jobs.comfy_up", return_value=True),
            mock.patch("images.jobs.generate_image", side_effect=generate_image),
            mock.patch("images.jobs.save_generated_image", side_effect=save_png),
            mock.patch(
                "common.gpu_mode.public_image_url",
                side_effect=lambda name, api_base=None, bust=False: (
                    f"https://gpu.example/v1/images/{name}"
                ),
            ),
        ):
            await _run_mcp_image_job(job, 0)
        reload.assert_awaited()
        await reset_mcp_image_jobs_for_tests()
        return job

    async def test_failed_dest_does_not_skip_remaining_images(self):
        from endpoints.core.image_jobs import McpImageItem, reset_mcp_image_jobs_for_tests

        self._batch_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self._batch_dir.cleanup)
        with mock.patch("common.gpu_mode.GENERATED_DIR", Path(self._batch_dir.name)):
            await reset_mcp_image_jobs_for_tests()
            calls = []

            def generate_image(prompt, *_args, **_kwargs):
                calls.append(prompt)
                if "whale-anatomy" in prompt or "wireframe" in prompt:
                    raise RuntimeError("ComfyUI finished but produced no media")
                return b"\x89PNG"

            job = await self._run_code_batch(
                [
                    McpImageItem(
                        prompt="qwen-image: bio lab interior",
                        output_path="technology/bio-lab.png",
                    ),
                    McpImageItem(
                        prompt=(
                            "qwen-image: whale anatomy diagram with wireframe "
                            "overlay of internal organs"
                        ),
                        output_path="technology/whale-anatomy.png",
                    ),
                    McpImageItem(
                        prompt="qwen-image: portrait of Dr Elyse Voss",
                        output_path="team/dr-elyse-voss.png",
                    ),
                    McpImageItem(
                        prompt="qwen-image: gallery still of the aurora lounge",
                        output_path="gallery/aurora-1.png",
                    ),
                ],
                generate_image,
            )
        self.assertEqual(len(calls), 4)
        self.assertEqual(job.items[0].status, "done")
        self.assertEqual(job.items[1].status, "error")
        self.assertIn("produced no media", job.items[1].error)
        self.assertEqual(job.items[2].status, "done")
        self.assertEqual(job.items[3].status, "done")
        self.assertEqual(job.status, "done")
        self.assertEqual(len(job.urls), 3)
        self.assertIn("technology/whale-anatomy.png", job.error)

    async def test_empty_dest_is_recorded_and_later_dests_still_run(self):
        from endpoints.core.image_jobs import McpImageItem, reset_mcp_image_jobs_for_tests

        self._batch_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self._batch_dir.cleanup)
        with mock.patch("common.gpu_mode.GENERATED_DIR", Path(self._batch_dir.name)):
            await reset_mcp_image_jobs_for_tests()
            calls = []

            async def empty_then_ok(specs, **_kwargs):
                prompt = specs[0]["prompt"]
                calls.append(prompt)
                if "whale-anatomy" in specs[0].get("prompt", "") or len(calls) == 2:
                    return []
                path = Path(self._batch_dir.name) / f"generated-{len(calls)}.png"
                path.write_bytes(b"\x89PNG")
                return [path]

            from endpoints.core.image_jobs import (
                McpImageJob,
                _run_mcp_image_job,
            )

            job = McpImageJob(
                id="job-empty-dest",
                items=[
                    McpImageItem(
                        prompt="qwen-image: bio lab interior",
                        output_path="technology/bio-lab.png",
                    ),
                    McpImageItem(
                        prompt="qwen-image: whale anatomy",
                        output_path="technology/whale-anatomy.png",
                    ),
                    McpImageItem(
                        prompt="qwen-image: portrait of Dr Elyse Voss",
                        output_path="team/dr-elyse-voss.png",
                    ),
                ],
                restore=False,
                api_base="https://gpu.example/v1",
                wait_text="",
                wait_s=0,
            )
            with (
                mock.patch("images.jobs.loaded_tabby_name", return_value=None),
                mock.patch("images.jobs.ensure_comfy", new=mock.AsyncMock()),
                mock.patch("images.jobs.reload_last_llm", new=mock.AsyncMock()),
                mock.patch("images.jobs.comfy_up", return_value=True),
                mock.patch("images.jobs._render_specs", new=empty_then_ok),
                mock.patch(
                    "common.gpu_mode.public_image_url",
                    side_effect=lambda name, api_base=None, bust=False: (
                        f"https://gpu.example/v1/images/{name}"
                    ),
                ),
            ):
                await _run_mcp_image_job(job, 0)
            await reset_mcp_image_jobs_for_tests()
        self.assertEqual(len(calls), 3)
        self.assertEqual(job.items[1].status, "error")
        self.assertIn("produced no media", job.items[1].error)
        self.assertEqual(job.items[0].status, "done")
        self.assertEqual(job.items[2].status, "done")
        self.assertEqual(job.status, "done")

    async def test_flux_dest_does_not_skip_later_qwen_dests(self):
        from endpoints.core.image_jobs import (
            McpImageItem,
            _new_items,
            reset_mcp_image_jobs_for_tests,
        )

        parsed = _new_items(
            items=[
                {
                    "prompt": "qwen-image: bio lab interior",
                    "output_path": "technology/bio-lab.png",
                },
                {
                    "prompt": "a fox asleep under maple trees",
                    "output_path": "images/fox.png",
                },
                {
                    "prompt": (
                        "qwen-image: whale anatomy diagram with wireframe "
                        "overlay of internal organs"
                    ),
                    "output_path": "technology/whale-anatomy.png",
                },
                {
                    "prompt": "qwen-image: portrait of Dr Elyse Voss",
                    "output_path": "team/dr-elyse-voss.png",
                },
            ]
        )
        self.assertTrue(parsed[0].prompt.lower().startswith("qwen-image:"))
        self.assertFalse(parsed[1].prompt.lower().startswith("qwen-image:"))
        self.assertTrue(parsed[2].prompt.lower().startswith("qwen-image:"))
        self.assertIn("wireframe", parsed[2].prompt.lower())

        self._batch_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self._batch_dir.cleanup)
        with mock.patch("common.gpu_mode.GENERATED_DIR", Path(self._batch_dir.name)):
            await reset_mcp_image_jobs_for_tests()
            calls = []

            def generate_image(prompt, *_args, **_kwargs):
                calls.append(prompt)
                return b"\x89PNG"

            job = await self._run_code_batch(parsed, generate_image)
        self.assertEqual(
            calls,
            [item.prompt for item in parsed],
        )
        self.assertTrue(all(item.status == "done" for item in job.items))
        self.assertEqual(job.status, "done")
        self.assertEqual(len(job.urls), 4)

    def test_code_handoff_keeps_qwen_prefix_on_wireframe_dest(self):
        from common.gpu_mode import wants_qwen_image
        from endpoints.core.image_jobs import _new_items

        items = _new_items(
            items=[
                {
                    "prompt": (
                        "qwen-image: whale anatomy diagram with wireframe "
                        "overlay of internal organs"
                    ),
                    "output_path": "technology/whale-anatomy.png",
                }
            ]
        )
        self.assertTrue(items[0].prompt.lower().startswith("qwen-image:"))
        self.assertTrue(wants_qwen_image(items[0].prompt))

    async def test_reload_waits_until_flux_dest_finishes(self):
        import asyncio

        from endpoints.core.image_jobs import (
            McpImageItem,
            McpImageJob,
            _run_mcp_image_job,
            reset_mcp_image_jobs_for_tests,
        )

        self._batch_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self._batch_dir.cleanup)
        started = __import__("threading").Event()
        release = __import__("threading").Event()
        reload_during_render = {"value": False}

        def generate_image(prompt, *_args, **_kwargs):
            if "fox" in prompt:
                started.set()
                release.wait(5)
            return b"\x89PNG"

        saved = {"n": 0}

        def save_png(raw, owner=None):
            saved["n"] += 1
            path = Path(self._batch_dir.name) / f"generated-{saved['n']}.png"
            path.write_bytes(raw or b"\x89PNG")
            return path

        async def reload_llm(*_args, **_kwargs):
            if not release.is_set():
                reload_during_render["value"] = True

        job = McpImageJob(
            id="job-flux-wait",
            items=[
                McpImageItem(
                    prompt="a fox asleep under maple trees",
                    output_path="images/fox.png",
                ),
                McpImageItem(
                    prompt="qwen-image: portrait of Dr Elyse Voss",
                    output_path="team/dr-elyse-voss.png",
                ),
            ],
            restore=True,
            api_base="https://gpu.example/v1",
            wait_text="",
            wait_s=0,
        )
        with mock.patch("common.gpu_mode.GENERATED_DIR", Path(self._batch_dir.name)):
            await reset_mcp_image_jobs_for_tests()
            with (
                mock.patch("images.jobs.loaded_tabby_name", return_value="qwen"),
                mock.patch("images.jobs.last_profile", return_value="qwen"),
                mock.patch("images.jobs.ensure_comfy", new=mock.AsyncMock()),
                mock.patch("images.jobs.reload_last_llm", new=reload_llm),
                mock.patch("images.jobs.comfy_up", return_value=True),
                mock.patch("images.jobs.generate_image", side_effect=generate_image),
                mock.patch("images.jobs.save_generated_image", side_effect=save_png),
                mock.patch(
                    "common.gpu_mode.public_image_url",
                    side_effect=lambda name, api_base=None, bust=False: (
                        f"https://gpu.example/v1/images/{name}"
                    ),
                ),
            ):
                task = asyncio.create_task(_run_mcp_image_job(job, 0))
                self.assertTrue(await asyncio.to_thread(started.wait, 2))
                await asyncio.sleep(0.05)
                self.assertFalse(task.done())
                self.assertFalse(reload_during_render["value"])
                self.assertEqual(job.items[0].status, "running")
                self.assertEqual(job.items[1].status, "queued")
                release.set()
                await task
            await reset_mcp_image_jobs_for_tests()
        self.assertFalse(reload_during_render["value"])
        self.assertEqual(job.items[0].status, "done")
        self.assertEqual(job.items[1].status, "done")
        self.assertEqual(job.status, "done")

    async def test_from_job_restore_waits_for_comfy_idle(self):
        from endpoints.core.image_jobs import reload_last_llm

        order = []

        def note_idle(*_args, **_kwargs):
            order.append("idle")

        def note_stop(*_args, **_kwargs):
            order.append("stop")

        with (
            mock.patch("images.jobs.wait_out_generating_image_jobs", new=mock.AsyncMock()),
            mock.patch("images.jobs.available_profiles", return_value=["qwen"]),
            mock.patch("images.jobs.last_profile", return_value="qwen"),
            mock.patch("images.jobs.profile_backend", return_value="llamacpp"),
            mock.patch("images.jobs.comfy_up", return_value=True),
            mock.patch("images.jobs.wait_for_comfy_idle", side_effect=note_idle) as idle,
            mock.patch("images.jobs.stop_comfy", side_effect=note_stop) as stop,
            mock.patch("images.jobs.wait_gpu_vram_drain"),
            mock.patch("images.jobs.write_mode"),
            mock.patch("images.jobs._start_llama_profile", new=mock.AsyncMock()),
            mock.patch("images.jobs.llama_up", return_value=True),
            mock.patch("common.phrase_switch.set_switch_lock"),
            mock.patch("common.phrase_switch.clear_switch_lock"),
            mock.patch("common.switch_times.record_ready"),
            mock.patch("sidecar.settings.is_sidecar_process", return_value=False),
        ):
            await reload_last_llm("qwen", from_job=True)
        idle.assert_called_once()
        stop.assert_called_once()
        self.assertEqual(order, ["idle", "stop"])


if __name__ == "__main__":
    unittest.main()
