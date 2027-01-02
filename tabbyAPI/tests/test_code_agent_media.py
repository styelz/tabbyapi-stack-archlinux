"""Code-mode generate/inspect tools and jail-facing Shell args."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from ui import code_agent
from ui import codebox
from ui import workspace


class CodeToolSpecTests(unittest.TestCase):
    def test_agent_includes_media_and_shell(self):
        names = [spec.function.name for spec in code_agent.code_tool_specs("agent")]
        for name in (
            "Shell",
            "InspectMedia",
            "GenerateImage",
            "GenerateAudio",
            "GenerateVideo",
            "SearchChats",
        ):
            self.assertIn(name, names)

    def test_ask_is_readonly_plus_inspect(self):
        names = [spec.function.name for spec in code_agent.code_tool_specs("ask")]
        self.assertEqual(
            set(names),
            {"Read", "List", "Grep", "Glob", "InspectMedia", "SearchChats"},
        )
        plan = [spec.function.name for spec in code_agent.code_tool_specs("plan")]
        self.assertIn("SearchChats", plan)
        self.assertNotIn("Write", plan)

    def test_screenshot_preview_only_when_vision(self):
        off = [spec.function.name for spec in code_agent.code_tool_specs("agent")]
        self.assertNotIn("ScreenshotPreview", off)
        on = [spec.function.name for spec in code_agent.code_tool_specs("agent", vision=True)]
        self.assertIn("ScreenshotPreview", on)
        ask = [spec.function.name for spec in code_agent.code_tool_specs("ask", vision=True)]
        self.assertIn("ScreenshotPreview", ask)
        self.assertNotIn("Write", ask)

    def test_vision_hint_only_when_enabled(self):
        blank = code_agent.code_system_for("alice", "c1", "agent")
        self.assertNotIn("ScreenshotPreview", blank)
        hinted = code_agent.code_system_for("alice", "c1", "agent", vision=True)
        self.assertIn("ScreenshotPreview", hinted)
        self.assertIn("in-UI preview browser", hinted)

    def test_prompts_mention_audio_video_and_installs(self):
        self.assertIn("GenerateAudio", code_agent.CODE_SYSTEM)
        self.assertIn("videos/clip.mp4", code_agent.PLAN_SYSTEM)
        self.assertIn("audio/track.wav", code_agent.PLAN_SYSTEM)
        self.assertIn("sudo apt-get install", code_agent.CODE_SYSTEM)
        self.assertIn("/work/.venv", code_agent.CODE_SYSTEM)
        self.assertIn("markdown fence", code_agent.CODE_SYSTEM)
        self.assertIn("dump whole files in chat", code_agent.CODE_SYSTEM)
        self.assertIn("SearchChats", code_agent.CODE_SYSTEM)
        self.assertIn("SearchChats", code_agent.ASK_SYSTEM)
        self.assertIn("SearchChats", code_agent.PLAN_SYSTEM)
        self.assertIn("extra chats share the", code_agent.CODE_SYSTEM)

    def test_generate_video_exposes_source_image(self):
        specs = {
            spec.function.name: spec.function.parameters
            for spec in code_agent.code_tool_specs("agent")
        }
        props = specs["GenerateVideo"]["properties"]
        self.assertIn("source_image", props)

    def test_search_chats_kind_does_not_collide_with_grep(self):
        self.assertEqual(code_agent._kind("SearchChats"), "search_chats")
        self.assertEqual(code_agent._kind("search_chats"), "search_chats")
        self.assertEqual(code_agent._kind("Grep"), "grep")
        self.assertEqual(code_agent._kind("search"), "grep")


class GenerateToolTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        workspace.set_workspaces_dir(Path(self._tmp.name))

    def tearDown(self):
        workspace.set_workspaces_dir(None)
        self._tmp.cleanup()

    def test_ask_refuses_generate(self):
        label, result, change = code_agent.execute_tool(
            "alice",
            "c1",
            "GenerateImage",
            {"prompt": "a harbor at dusk", "output_path": "images/hero.png"},
            agent="ask",
        )
        self.assertEqual(label, "Tool error")
        self.assertIn("read-only", result)
        self.assertEqual(change, {})

    def test_screenshot_preview_is_readonly_client_capture(self):
        label, result, change = code_agent.execute_tool(
            "alice",
            "c1",
            "ScreenshotPreview",
            {"path": "index.html"},
            agent="ask",
        )
        self.assertEqual(label, "Screenshot preview")
        self.assertIn("preview browser", result)
        self.assertEqual(change, {})

    def test_generate_image_binds_this_chat(self):
        job = mock.Mock()
        job.items = [mock.Mock(output_path="images/logo.png")]
        with mock.patch("images.jobs.active_mcp_image_job", return_value=None):
            with mock.patch(
                "images.jobs.queue_code_media_job",
                return_value=(job, "coding"),
            ) as queued:
                label, result, change = code_agent.execute_tool(
                    "alice",
                    "c1",
                    "GenerateImage",
                    {"prompt": "qwen-image: Cafe logo", "output_path": "images/logo.png"},
                    agent="agent",
                )
        queued.assert_called_once()
        kwargs = queued.call_args.kwargs
        self.assertEqual(kwargs["owner"], "alice")
        self.assertEqual(kwargs["chat_id"], "c1")
        self.assertEqual(kwargs["items"][0]["output_path"], "images/logo.png")
        self.assertTrue(kwargs["items"][0]["prompt"].lower().startswith("qwen-image"))
        self.assertEqual(label, "Queuing media")
        self.assertIn("Queued images/logo.png", result)
        self.assertNotIn("Dest paths:", result)
        self.assertNotIn("Added to this chat's GPU job", result)
        self.assertEqual(change["kind"], "generate")
        self.assertIn("images/logo.png", change["images"])
        self.assertEqual(change["added"], "images/logo.png")

    def test_generate_does_not_attach_other_chat(self):
        from images import jobs

        other = jobs.McpImageJob(
            id="other",
            items=[jobs.McpImageItem(prompt="x", output_path="images/a.png")],
            restore=True,
            api_base="",
            wait_text="",
            wait_s=0,
            status="coding",
            owner="alice",
            chat_id="other-chat",
        )
        with mock.patch.object(jobs, "active_mcp_image_job", return_value=other):
            with mock.patch.object(jobs, "abandon_foreign_coding_job", return_value=False):
                job, status = jobs.queue_code_media_job(
                    owner="alice",
                    chat_id="this-chat",
                    items=[{"prompt": "a tree", "output_path": "images/tree.png"}],
                )
        self.assertEqual(status, "busy")
        self.assertEqual(job.id, "other")

    def test_generate_appends_to_same_chat_coding_job(self):
        from images import jobs

        existing = jobs.McpImageJob(
            id="same",
            items=[jobs.McpImageItem(prompt="hero", output_path="images/hero.png")],
            restore=True,
            api_base="",
            wait_text="",
            wait_s=0,
            status="coding",
            phase="writing_code",
            owner="alice",
            chat_id="this-chat",
        )
        with mock.patch.object(jobs, "active_mcp_image_job", return_value=existing):
            with mock.patch.object(jobs, "abandon_foreign_coding_job", return_value=False):
                with mock.patch.object(jobs, "refresh_job_wait"):
                    with mock.patch.object(jobs, "_signal"):
                        job, status = jobs.queue_code_media_job(
                            owner="alice",
                            chat_id="this-chat",
                            items=[{"prompt": "a logo", "output_path": "images/logo.png"}],
                        )
        self.assertEqual(status, "appended")
        self.assertEqual(job.id, "same")
        self.assertEqual(len(job.items), 2)
        self.assertEqual(job.items[1].output_path, "images/logo.png")

    def test_generate_appends_to_same_chat_running_job(self):
        from images import jobs

        existing = jobs.McpImageJob(
            id="same",
            items=[jobs.McpImageItem(prompt="hero", output_path="images/hero.png")],
            restore=True,
            api_base="",
            wait_text="",
            wait_s=0,
            status="running",
            phase="generating",
            owner="alice",
            chat_id="this-chat",
        )
        with mock.patch.object(jobs, "active_mcp_image_job", return_value=existing):
            with mock.patch.object(jobs, "abandon_foreign_coding_job", return_value=False):
                with mock.patch.object(jobs, "refresh_job_wait"):
                    with mock.patch.object(jobs, "_signal"):
                        job, status = jobs.queue_code_media_job(
                            owner="alice",
                            chat_id="this-chat",
                            items=[{"prompt": "a logo", "output_path": "images/logo.png"}],
                        )
        self.assertEqual(status, "appended")
        self.assertEqual(len(job.items), 2)

    def test_generate_appends_to_nested_workspace_job(self):
        from images import jobs

        existing = jobs.McpImageJob(
            id="ws",
            items=[jobs.McpImageItem(prompt="hero", output_path="images/hero.png")],
            restore=True,
            api_base="",
            wait_text="",
            wait_s=0,
            status="coding",
            phase="writing_code",
            owner="alice",
            chat_id="workspace-root",
        )
        with mock.patch.object(jobs, "active_mcp_image_job", return_value=existing):
            with mock.patch.object(jobs, "abandon_foreign_coding_job", return_value=False):
                with mock.patch.object(jobs, "_same_code_workspace", return_value=True):
                    with mock.patch.object(jobs, "refresh_job_wait"):
                        with mock.patch.object(jobs, "_signal"):
                            job, status = jobs.queue_code_media_job(
                                owner="alice",
                                chat_id="nested-build",
                                items=[
                                    {"prompt": "a logo", "output_path": "images/logo.png"}
                                ],
                            )
        self.assertEqual(status, "appended")
        self.assertEqual(job.id, "ws")

    def test_generate_skips_dest_already_on_job(self):
        from images import jobs

        existing = jobs.McpImageJob(
            id="same",
            items=[jobs.McpImageItem(prompt="hero", output_path="images/hero.png")],
            restore=True,
            api_base="",
            wait_text="",
            wait_s=0,
            status="running",
            phase="generating",
            owner="alice",
            chat_id="this-chat",
        )
        with mock.patch.object(jobs, "active_mcp_image_job", return_value=existing):
            with mock.patch.object(jobs, "abandon_foreign_coding_job", return_value=False):
                job, status = jobs.queue_code_media_job(
                    owner="alice",
                    chat_id="this-chat",
                    items=[{"prompt": "hero again", "output_path": "images/hero.png"}],
                )
        self.assertEqual(status, "already")
        self.assertEqual(len(job.items), 1)

    def test_generate_append_result_names_only_the_new_dest(self):
        existing = mock.Mock()
        existing.owner = "alice"
        existing.chat_id = "c1"
        existing.items = [mock.Mock(output_path="images/hero.png")]
        job = mock.Mock()
        job.items = [
            mock.Mock(output_path="images/hero.png"),
            mock.Mock(output_path="images/logo.png"),
        ]
        with mock.patch("images.jobs.active_mcp_image_job", return_value=existing):
            with mock.patch(
                "images.jobs.queue_code_media_job",
                return_value=(job, "appended"),
            ):
                label, result, change = code_agent.execute_tool(
                    "alice",
                    "c1",
                    "GenerateImage",
                    {"prompt": "a cafe logo", "output_path": "images/logo.png"},
                    agent="agent",
                )
        self.assertEqual(label, "Queuing media")
        self.assertIn("Queued images/logo.png", result)
        self.assertIn("2 dests on this chat's GPU job", result)
        self.assertNotIn("images/hero.png", result)
        self.assertNotIn("Added to this chat's GPU job", result)
        self.assertNotIn("Dest paths:", result)
        self.assertEqual(change["added"], "images/logo.png")
        self.assertEqual(change["dests"], "images/hero.png,images/logo.png")

    def test_generate_already_queued_says_so(self):
        job = mock.Mock()
        job.owner = "alice"
        job.chat_id = "c1"
        job.items = [mock.Mock(output_path="images/hero.png")]
        with mock.patch("images.jobs.active_mcp_image_job", return_value=job):
            with mock.patch(
                "images.jobs.queue_code_media_job",
                return_value=(job, "already"),
            ):
                label, result, change = code_agent.execute_tool(
                    "alice",
                    "c1",
                    "GenerateImage",
                    {"prompt": "hero again", "output_path": "images/hero.png"},
                    agent="agent",
                )
        self.assertEqual(label, "Queuing media")
        self.assertIn("images/hero.png is already queued", result)
        self.assertIn("Write or wire the page", result)
        self.assertNotIn("Queued images/hero.png", result)
        self.assertNotIn("Added to this chat's GPU job", result)
        self.assertEqual(change["already"], "images/hero.png")
        self.assertNotIn("added", change)

    def test_code_batch_cap_allows_more_than_twelve(self):
        from images import jobs

        items = [
            jobs.McpImageItem(prompt=f"p{i}", output_path=f"images/i{i}.png")
            for i in range(12)
        ]
        existing = jobs.McpImageJob(
            id="same",
            items=items,
            restore=True,
            api_base="",
            wait_text="",
            wait_s=0,
            status="coding",
            phase="writing_code",
            owner="alice",
            chat_id="this-chat",
        )
        with mock.patch.object(jobs, "active_mcp_image_job", return_value=existing):
            with mock.patch.object(jobs, "abandon_foreign_coding_job", return_value=False):
                with mock.patch.object(jobs, "refresh_job_wait"):
                    with mock.patch.object(jobs, "_signal"):
                        job, status = jobs.queue_code_media_job(
                            owner="alice",
                            chat_id="this-chat",
                            items=[{"prompt": "more", "output_path": "images/extra.png"}],
                        )
        self.assertEqual(status, "appended")
        self.assertEqual(len(job.items), 13)

    def test_generate_busy_does_not_note_foreign_dests(self):
        job = mock.Mock()
        job.items = [mock.Mock(output_path="images/other.png")]
        with mock.patch("images.jobs.active_mcp_image_job", return_value=None):
            with mock.patch(
                "images.jobs.queue_code_media_job",
                return_value=(job, "busy"),
            ):
                label, result, change = code_agent.execute_tool(
                    "alice",
                    "c1",
                    "GenerateImage",
                    {"prompt": "a tree", "output_path": "images/tree.png"},
                    agent="agent",
                )
        self.assertEqual(label, "Tool error")
        self.assertIn("busy", result.lower())
        self.assertEqual(change, {})

    def test_generate_video_resolves_workspace_still(self):
        try:
            from PIL import Image
        except ImportError:
            self.skipTest("pillow is not installed")
        root = workspace.workspace_root("alice", "c1", create=True, box=False)
        dest = root / "images" / "hero.webp"
        dest.parent.mkdir(parents=True, exist_ok=True)
        Image.new("RGB", (64, 32), (20, 30, 40)).save(dest, "WEBP")
        captured: dict = {}

        def fake_queue(**kwargs):
            captured.update(kwargs)
            job = mock.Mock()
            job.items = [mock.Mock(output_path="videos/clip.mp4")]
            return job, "coding"

        with mock.patch("images.jobs.active_mcp_image_job", return_value=None):
            with mock.patch("images.jobs.queue_code_media_job", side_effect=fake_queue):
                label, result, change = code_agent.execute_tool(
                    "alice",
                    "c1",
                    "GenerateVideo",
                    {
                        "prompt": "gentle camera pan",
                        "output_path": "videos/clip.mp4",
                        "source_image": "images/hero.png",
                    },
                    agent="agent",
                )
        self.assertEqual(label, "Queuing media")
        self.assertEqual(change["kind"], "generate")
        source = Path(captured["items"][0]["source_image"])
        self.assertTrue(source.is_file())
        self.assertEqual(source.resolve(), dest.resolve())
        self.assertEqual(captured["items"][0]["modality"], "i2v")

    def test_generate_video_missing_source_is_error(self):
        with mock.patch("images.jobs.queue_code_media_job") as queued:
            label, result, change = code_agent.execute_tool(
                "alice",
                "c1",
                "GenerateVideo",
                {"prompt": "gentle pan", "source_image": "images/missing.png"},
                agent="agent",
            )
        queued.assert_not_called()
        self.assertEqual(label, "Tool error")
        self.assertIn("not a project image", result)
        self.assertEqual(change, {})


class WireJobDestsTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        workspace.set_workspaces_dir(Path(self._tmp.name))
        workspace.workspace_root("alice", "c1", create=True, box=False)

    def tearDown(self):
        workspace.set_workspaces_dir(None)
        self._tmp.cleanup()

    def test_wire_does_not_point_img_or_hero_at_mp4(self):
        workspace.write_text(
            "alice",
            "c1",
            "index.html",
            '<img src="assets/clip.png"><img src="assets/hero.png">',
        )
        workspace.write_text("alice", "c1", "styles.css", ".hero {\n  color: red;\n}")
        workspace._wire_job_dests(
            "alice",
            "c1",
            ["images/hero.png", "videos/clip.mp4", "videos/hero.mp4", "audio/track.wav"],
        )
        html = workspace.read_text("alice", "c1", "index.html")
        css = workspace.read_text("alice", "c1", "styles.css")
        blob = html + css
        self.assertIn("assets/clip.png", html)
        self.assertIn("assets/hero.png", html)
        self.assertNotIn("videos/clip.mp4", blob)
        self.assertNotIn("videos/hero.mp4", blob)
        self.assertNotIn("audio/track.wav", blob)


class InspectAndShellTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        workspace.set_workspaces_dir(Path(self._tmp.name))
        workspace.workspace_root("alice", "c1", create=True, box=False)

    def tearDown(self):
        workspace.set_workspaces_dir(None)
        self._tmp.cleanup()

    def test_inspect_media_parses_ffprobe(self):
        dest = workspace.write_text("alice", "c1", "videos/clip.mp4", "not-really-mp4")
        self.assertEqual(dest, "videos/clip.mp4")
        payload = {
            "format": {"duration": "3.2", "format_name": "mov,mp4,m4a"},
            "streams": [
                {"codec_type": "video", "codec_name": "h264", "width": 640, "height": 640}
            ],
        }
        with mock.patch.object(code_agent, "_host_ffprobe", return_value=None):
            with mock.patch("ui.codebox.run_shell", return_value=(0, json.dumps(payload))):
                label, result, change = code_agent.execute_tool(
                    "alice", "c1", "InspectMedia", {"path": "videos/clip.mp4"}
                )
        self.assertIn("Inspecting", label)
        self.assertIn("640x640", result)
        self.assertIn("3.2", result)
        self.assertEqual(change, {})

    def test_inspect_media_reads_stills_without_ffprobe(self):
        try:
            from PIL import Image
        except ImportError:
            self.skipTest("pillow is not installed")

        root = workspace.workspace_root("alice", "c1", create=False)
        dest = root / "images" / "hero.webp"
        dest.parent.mkdir(parents=True, exist_ok=True)
        Image.new("RGB", (64, 32), (20, 30, 40)).save(dest, "WEBP")
        with mock.patch("ui.codebox.run_shell") as ran:
            label, result, change = code_agent.execute_tool(
                "alice", "c1", "InspectMedia", {"path": "images/hero.webp"}
            )
        ran.assert_not_called()
        self.assertIn("Inspecting", label)
        self.assertIn("64x32", result)
        self.assertIn("webp", result.lower())
        self.assertEqual(change, {})

    def test_inspect_media_installs_ffmpeg_when_ffprobe_missing(self):
        workspace.write_text("alice", "c1", "videos/clip.mp4", "not-really-mp4")
        payload = {
            "format": {"duration": "3.2", "format_name": "mov,mp4,m4a"},
            "streams": [
                {"codec_type": "video", "codec_name": "h264", "width": 640, "height": 640}
            ],
        }
        calls: list[str] = []

        def fake_shell(_user, _chat, command, timeout=None):
            calls.append(command)
            if "apt-get" in command:
                return 0, "installed"
            if any("apt-get" in item for item in calls[:-1]):
                return 0, json.dumps(payload)
            return 127, "bash: line 1: ffprobe: command not found"

        with mock.patch.object(code_agent, "_host_ffprobe", return_value=None):
            with mock.patch("ui.codebox.run_shell", side_effect=fake_shell):
                label, result, change = code_agent.execute_tool(
                    "alice", "c1", "InspectMedia", {"path": "videos/clip.mp4"}
                )
        self.assertIn("Inspecting", label)
        self.assertIn("640x640", result)
        self.assertTrue(any("apt-get" in command and "ffmpeg" in command for command in calls))
        self.assertEqual(change, {})

    def test_shell_missing_command_hints_apt_install(self):
        with mock.patch(
            "ui.codebox.run_shell",
            return_value=(127, "bash: line 1: jq: command not found"),
        ):
            label, result, change = code_agent.execute_tool(
                "alice",
                "c1",
                "Shell",
                {"command": "jq ."},
                agent="agent",
            )
        self.assertEqual(label, "Running command")
        self.assertIn("command not found", result)
        self.assertIn("sudo apt-get install", result)
        self.assertEqual(change["kind"], "shell")

    def test_shell_passes_timeout_and_records_change(self):
        with mock.patch("ui.codebox.run_shell", return_value=(0, "ok")) as ran:
            label, result, change = code_agent.execute_tool(
                "alice",
                "c1",
                "Shell",
                {"command": "python3 -c 'print(1)'", "timeout": 90},
                agent="agent",
            )
        ran.assert_called_once()
        self.assertEqual(ran.call_args.kwargs.get("timeout"), 90.0)
        self.assertEqual(label, "Running command")
        self.assertEqual(change["kind"], "shell")
        self.assertIn("PATH=", " ".join(codebox._sandbox_env_pairs("alice")))
        self.assertIn("/work/.venv/bin", codebox.WORK_PATH)


class JsonFileWriteTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        workspace.set_workspaces_dir(Path(self._tmp.name))

    def tearDown(self):
        workspace.set_workspaces_dir(None)
        self._tmp.cleanup()

    def test_write_of_parsed_object_uses_double_quotes(self):
        label, result, change = code_agent.execute_tool(
            "alice",
            "c1",
            "Write",
            {
                "path": "package.json",
                "contents": {
                    "name": "bearstead",
                    "private": True,
                    "scripts": {"build": "node build.js"},
                },
            },
            agent="agent",
        )
        self.assertIn("Writing", label)
        self.assertIn("Wrote", result)
        text = workspace.read_text("alice", "c1", "package.json")
        self.assertIn('"name": "bearstead"', text)
        self.assertIn('"private": true', text)
        self.assertNotIn("True", text)
        self.assertNotIn("'", text)
        self.assertEqual(change["kind"], "write")

    def test_strreplace_of_parsed_object_uses_double_quotes(self):
        workspace.write_text(
            "alice",
            "c1",
            "package.json",
            "{'name': 'bearstead', 'private': True}\n",
        )
        label, result, change = code_agent.execute_tool(
            "alice",
            "c1",
            "StrReplace",
            {
                "path": "package.json",
                "old_string": "{'name': 'bearstead', 'private': True}",
                "new_string": {"name": "bearstead", "private": True},
            },
            agent="agent",
        )
        self.assertIn("Editing", label)
        text = workspace.read_text("alice", "c1", "package.json")
        self.assertIn('"name": "bearstead"', text)
        self.assertIn('"private": true', text)
        self.assertNotIn("True", text)
        self.assertEqual(change["kind"], "edit")
        self.assertIn("Updated", result)


if __name__ == "__main__":
    unittest.main()
