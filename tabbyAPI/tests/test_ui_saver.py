import importlib.util
import os
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from fastapi import HTTPException

from common import live_decode
from ui import saver


def _load_kiosk():
    path = Path(__file__).resolve().parents[1] / "deploy/arch/tabby-saver.py"
    spec = importlib.util.spec_from_file_location("tabby_saver_kiosk", path)
    module = importlib.util.module_from_spec(spec)
    assert spec is not None and spec.loader is not None
    spec.loader.exec_module(module)
    return module


def _request(host: str | None, forwarded: str | None = None):
    client = None if host is None else SimpleNamespace(host=host)
    headers = {}
    if forwarded is not None:
        headers["x-forwarded-for"] = forwarded
    return SimpleNamespace(client=client, headers=headers)


class _FakeScreen:
    def __init__(self) -> None:
        self.blits: list[tuple] = []

    def get_size(self) -> tuple[int, int]:
        return (1280, 720)

    def blit(self, *args: object) -> None:
        self.blits.append(args)


class _FakeFont:
    def size(self, text: str) -> tuple[int, int]:
        return (len(text) * 8, 16)

    def render(self, text: str, _aa: bool, _color: object) -> str:
        return text


class _PropFont:
    """Uneven glyph widths so a recentered clock would visibly jump."""

    def size(self, text: str) -> tuple[int, int]:
        return (sum(4 if ch in "1: " else 9 for ch in text), 16)

    def render(self, text: str, _aa: bool, _color: object) -> str:
        return text


def _last_xy(blits: list, text: str) -> tuple[int, int] | None:
    pos = None
    for args in blits:
        if args and args[0] == text:
            pos = args[1]
    return pos


class SaverLoopbackTests(unittest.TestCase):
    def test_loopback_peers_allowed(self):
        for host in ("127.0.0.1", "::1", "localhost", "::ffff:127.0.0.1"):
            self.assertTrue(saver.peer_is_loopback(_request(host)), host)

    def test_lan_peer_rejected(self):
        self.assertFalse(saver.peer_is_loopback(_request("192.168.1.20")))
        self.assertFalse(saver.peer_is_loopback(_request("10.0.0.8")))

    def test_local_proxy_with_public_forwarded_rejected(self):
        self.assertFalse(saver.peer_is_loopback(_request("127.0.0.1", "203.0.113.9")))

    def test_missing_client_rejected(self):
        self.assertFalse(saver.peer_is_loopback(_request(None)))

    def test_require_loopback_raises(self):
        with self.assertRaises(HTTPException) as caught:
            saver.require_loopback(_request("8.8.8.8"))
        self.assertEqual(caught.exception.status_code, 403)


class SaverSanitizeTests(unittest.IsolatedAsyncioTestCase):
    def test_strips_prompts_users_and_job_text(self):
        raw = {
            "ok": True,
            "gpu_mode": "llm",
            "profile": "qwen",
            "busy": True,
            "switching": False,
            "restarting": False,
            "tokens": 12,
            "stage": "decode",
            "waiters": 2,
            "elapsed_s": 9,
            "user": "alice",
            "api_base": "https://example.invalid/v1",
            "job": {"prompt": "secret image prompt", "phase": "rendering"},
            "gpu": {
                "name": "RTX 4070 Ti",
                "memory_used_mib": 7100,
                "memory_total_mib": 12282,
                "utilization_pct": 82,
                "temperature_c": 64,
            },
            "host": {"cpu_pct": 12.3, "ram_pct": 40.0, "load1": 1.1},
            "stack_queue": {
                "busy": True,
                "kind": "chat",
                "occupant": "alice",
                "prompt": "how do I hack",
                "chat_id": "abc123",
                "hint": "alice is chatting.",
            },
        }
        payload = saver.sanitize_status(raw)
        blob = repr(payload)
        self.assertNotIn("alice", blob)
        self.assertNotIn("secret", blob)
        self.assertNotIn("abc123", blob)
        self.assertNotIn("example.invalid", blob)
        self.assertEqual(payload["gpu_mode"], "llm")
        self.assertEqual(payload["profile"], "qwen")
        self.assertTrue(payload["busy"])
        self.assertEqual(payload["kind"], "chat")
        self.assertEqual(payload["gpu"]["utilization_pct"], 82)
        self.assertEqual(payload["gpu"]["vram_pct"], 58)
        self.assertEqual(payload["gpu"]["temperature_c"], 64)
        self.assertEqual(payload["host"]["cpu_pct"], 12.3)
        self.assertEqual(payload["host"]["ram_pct"], 40.0)
        self.assertNotIn("load1", payload["host"])
        self.assertEqual(payload["tokens"], 12)
        self.assertEqual(payload["stage"], "decode")
        self.assertEqual(payload["waiters"], 2)
        self.assertEqual(payload["elapsed_s"], 9)
        self.assertEqual(payload["steps"], 0)
        self.assertEqual(payload["run_elapsed_s"], 0)
        self.assertEqual(payload["avg_tok_s"], 0.0)
        self.assertFalse(payload["run_open"])
        self.assertIsNone(payload["typical_s"])
        self.assertEqual(payload["image_n"], None)
        self.assertEqual(payload["image_of"], None)
        self.assertEqual(payload["image_file"], "")
        self.assertEqual(payload["image_what"], "how do I hack")
        for key in ("occupant", "prompt", "chat_id", "user", "hint", "job", "stack_queue"):
            self.assertNotIn(key, payload)

    def test_unknown_kind_dropped(self):
        payload = saver.sanitize_status(
            {
                "gpu_mode": "llm",
                "stack_queue": {"kind": "admin-shell", "busy": True, "prompt": "nope"},
            }
        )
        self.assertIsNone(payload["kind"])
        self.assertTrue(payload["busy"])
        self.assertEqual(payload["stage"], "idle")
        self.assertEqual(payload["tokens"], 0)

    def test_idle_defaults(self):
        payload = saver.sanitize_status({})
        self.assertTrue(payload["ok"])
        self.assertFalse(payload["busy"])
        self.assertFalse(payload["switching"])
        self.assertFalse(payload["recovering"])
        self.assertIsNone(payload["kind"])
        self.assertIsNone(payload["gpu"]["vram_pct"])
        self.assertIsNone(payload["host"]["cpu_pct"])
        self.assertIsNone(payload["host"]["ram_pct"])
        self.assertEqual(payload["stage"], "idle")
        self.assertEqual(payload["tokens"], 0)
        self.assertEqual(payload["waiters"], 0)
        self.assertIsNone(payload["image_n"])
        self.assertEqual(payload["image_file"], "")
        self.assertEqual(payload["image_what"], "")
        self.assertIsNone(payload["typical_s"])

    def test_typical_s_only_while_switching(self):
        idle = saver.sanitize_status({"gpu_mode": "llm", "stage": "decode"})
        self.assertIsNone(idle["typical_s"])
        payload = saver.sanitize_status(
            {
                "gpu_mode": "llm",
                "switching": True,
                "stage": "switch",
                "typical_s": 66,
            }
        )
        self.assertEqual(payload["typical_s"], 66)

    def test_typical_s_uses_profile_when_no_lock_name(self):
        times = {
            "qwen": {"ready_s": 60},
            "qwen35": {"ready_s": 150},
            "comfy": {"ready_s": 30},
            "llm": {"ready_s": 64},
        }
        with mock.patch(
            "common.switch_times.load_switch_times", return_value=times
        ):
            # Phrase switch: the lock names the profile.
            self.assertEqual(saver._typical_switch_s("qwen35", True, False, "switch"), 150)
            # /v1/model/load straight from the API (bench, CLI): no lock, but
            # config.yml already points at the profile being loaded.
            self.assertEqual(
                saver._typical_switch_s("", False, False, "switch", profile="qwen35", switch_target="llm"),
                150,
            )
            self.assertEqual(
                saver._typical_switch_s("", True, False, "switch", profile="qwen", switch_target="comfy"),
                30,
            )
            # Nothing known: generic LLM restore time.
            self.assertEqual(saver._typical_switch_s("", True, False, "switch"), 64)
            self.assertEqual(saver._typical_switch_s("qwen35", True, True, "switch"), 64)
            self.assertIsNone(saver._typical_switch_s("qwen35", False, False, "decode"))

    def test_unknown_stage_becomes_idle(self):
        payload = saver.sanitize_status({"stage": "secret-thoughts", "tokens": -3})
        self.assertEqual(payload["stage"], "idle")
        self.assertEqual(payload["tokens"], 0)

    def test_recover_stage_is_kept(self):
        payload = saver.sanitize_status(
            {
                "recovering": True,
                "stage": "recover",
                "image_what": "GPU ran out of memory. Resetting the generator.",
            }
        )
        self.assertTrue(payload["recovering"])
        self.assertEqual(payload["stage"], "recover")
        self.assertIn("GPU ran out of memory", payload["image_what"])

    def test_queue_live_without_busy_flag_is_still_busy(self):
        payload = saver.sanitize_status(
            {"gpu_mode": "llm", "stack_queue": {"busy": False, "live": True, "kind": "chat"}}
        )
        self.assertTrue(payload["busy"])
        self.assertEqual(payload["kind"], "chat")

    async def test_saver_state_uses_empty_username(self):
        snap = mock.Mock(
            return_value={"busy": False, "kind": "gpu", "occupant": "bob", "live": False}
        )
        with (
            mock.patch("ui.occupancy.snapshot", snap),
            mock.patch("ui.manager.stack_status", new=mock.AsyncMock()) as status,
            mock.patch("ui.manager.cached_nvidia_stats", return_value={}),
            mock.patch("ui.manager.ensure_gpu_cache"),
            mock.patch("common.live_decode.snapshot", return_value={"tokens": 0, "stage": "idle"}),
            mock.patch("images.jobs.active_mcp_image_job", return_value=None),
            mock.patch("ui.flight.iter_live_flights", return_value=[]),
            mock.patch("common.phrase_switch.switch_lock_held", return_value=True),
            mock.patch("common.phrase_switch.switch_lock_name", return_value="comfy"),
            mock.patch("common.gpu_mode.read_mode", return_value={"mode": "comfy"}),
            mock.patch("images.jobs.loaded_tabby_name", return_value=None),
            mock.patch("common.phrase_switch.profile_alias_for_model", return_value=None),
            mock.patch("common.phrase_switch.last_llm_profile_name", return_value=""),
            mock.patch("select_model.last_profile", return_value="flux"),
        ):
            payload = await saver.saver_state()
        snap.assert_called_once_with("")
        status.assert_not_called()
        self.assertEqual(payload["kind"], "gpu")
        self.assertTrue(payload["switching"])
        self.assertEqual(payload["stage"], "switch")
        self.assertEqual(payload["switch_target"], "comfy")
        self.assertEqual(payload["profile"], "flux")
        from common.switch_times import ready_seconds

        self.assertEqual(payload["typical_s"], ready_seconds("comfy"))
        self.assertIsNone(payload["gpu"]["utilization_pct"])
        self.assertIn("host", payload)
        self.assertNotIn("bob", repr(payload))

    async def test_saver_state_busy_from_generate_post_before_occupancy(self):
        snap = mock.Mock(return_value={"busy": False, "kind": None, "live": False})
        with (
            mock.patch("ui.occupancy.snapshot", snap),
            mock.patch("ui.manager.cached_nvidia_stats", return_value={}),
            mock.patch("ui.manager.ensure_gpu_cache"),
            mock.patch("common.live_decode.snapshot", return_value={"tokens": 0, "stage": "prefill"}),
            mock.patch("images.jobs.active_mcp_image_job", return_value=None),
            mock.patch("ui.flight.iter_live_flights", return_value=[]),
            mock.patch("common.phrase_switch.switch_lock_held", return_value=False),
            mock.patch("common.phrase_switch.switch_lock_name", return_value=""),
            mock.patch("common.gpu_mode.read_mode", return_value={"mode": "llm"}),
            mock.patch("images.jobs.loaded_tabby_name", return_value="Qwen"),
            mock.patch("common.phrase_switch.profile_alias_for_model", return_value="qwen"),
            mock.patch("common.phrase_switch.last_llm_profile_name", return_value="qwen"),
            mock.patch("select_model.last_profile", return_value="qwen"),
        ):
            payload = await saver.saver_state()
        self.assertTrue(payload["busy"])
        self.assertEqual(payload["stage"], "prefill")
        self.assertEqual(payload["kind"], "chat")

    async def test_saver_state_includes_cpu_pct(self):
        snap = mock.Mock(return_value={"busy": False, "kind": None, "live": False})
        with (
            mock.patch("ui.occupancy.snapshot", snap),
            mock.patch("ui.manager.cached_nvidia_stats", return_value={}),
            mock.patch("ui.manager.ensure_gpu_cache"),
            mock.patch(
                "ui.manager._host_live",
                return_value={"cpu_pct": 22.5, "ram_pct": 40.0, "load1": 1.1},
            ),
            mock.patch("common.live_decode.snapshot", return_value={"tokens": 0, "stage": "idle"}),
            mock.patch("images.jobs.active_mcp_image_job", return_value=None),
            mock.patch("ui.flight.iter_live_flights", return_value=[]),
            mock.patch("common.phrase_switch.switch_lock_held", return_value=False),
            mock.patch("common.phrase_switch.switch_lock_name", return_value=""),
            mock.patch("common.gpu_mode.read_mode", return_value={"mode": "llm"}),
            mock.patch("images.jobs.loaded_tabby_name", return_value="Qwen"),
            mock.patch("common.phrase_switch.profile_alias_for_model", return_value="qwen"),
            mock.patch("common.phrase_switch.last_llm_profile_name", return_value="qwen"),
            mock.patch("select_model.last_profile", return_value="qwen"),
        ):
            payload = await saver.saver_state()
        self.assertEqual(payload["host"]["cpu_pct"], 22.5)
        self.assertEqual(payload["host"]["ram_pct"], 40.0)
        self.assertNotIn("load1", payload["host"])

    async def test_saver_state_llama_mode_uses_llama_profile(self):
        snap = mock.Mock(return_value={"busy": False, "kind": None, "live": False})
        with (
            mock.patch("ui.occupancy.snapshot", snap),
            mock.patch("ui.manager.cached_nvidia_stats", return_value={}),
            mock.patch("ui.manager.ensure_gpu_cache"),
            mock.patch("common.live_decode.snapshot", return_value={"tokens": 0, "stage": "idle"}),
            mock.patch("common.llama_live.snapshot", return_value={"busy": False, "tokens": 0, "stage": "idle"}),
            mock.patch("images.jobs.active_mcp_image_job", return_value=None),
            mock.patch("ui.flight.iter_live_flights", return_value=[]),
            mock.patch("common.phrase_switch.switch_lock_held", return_value=False),
            mock.patch("common.phrase_switch.switch_lock_name", return_value=""),
            mock.patch("common.gpu_mode.read_mode", return_value={"mode": "llama", "profile": "dsc67b"}),
            mock.patch("common.gpu_mode.llama_up", return_value=True),
            mock.patch("common.phrase_switch.llama_up", return_value=True),
            mock.patch("common.gpu_mode.comfy_up", return_value=False),
            mock.patch("images.jobs.loaded_tabby_name", return_value=None),
            mock.patch("common.phrase_switch.profile_alias_for_model", return_value=None),
            mock.patch("common.phrase_switch.last_llm_profile_name", return_value="dsc13"),
            mock.patch("select_model.last_llama_profile", return_value="dsc67b"),
            mock.patch("select_model.last_profile", return_value="dsc67b"),
        ):
            payload = await saver.saver_state()
        self.assertEqual(payload["gpu_mode"], "llama")
        self.assertEqual(payload["profile"], "dsc67b")

    async def test_saver_state_llama_slots_fill_token_hud(self):
        snap = mock.Mock(return_value={"busy": True, "kind": "code", "live": True})
        slots = {"busy": True, "tokens": 3546, "run_tokens": 3546, "stage": "decode"}
        with (
            mock.patch("ui.occupancy.snapshot", snap),
            mock.patch("ui.manager.cached_nvidia_stats", return_value={}),
            mock.patch("ui.manager.ensure_gpu_cache"),
            mock.patch("common.live_decode.snapshot", return_value={"tokens": 0, "stage": "prefill"}),
            mock.patch("common.llama_live.snapshot", return_value=slots),
            mock.patch("images.jobs.active_mcp_image_job", return_value=None),
            mock.patch("ui.flight.iter_live_flights", return_value=[]),
            mock.patch("common.phrase_switch.switch_lock_held", return_value=False),
            mock.patch("common.phrase_switch.switch_lock_name", return_value=""),
            mock.patch("common.gpu_mode.read_mode", return_value={"mode": "llama", "profile": "llama"}),
            mock.patch("common.gpu_mode.llama_up", return_value=True),
            mock.patch("common.phrase_switch.llama_up", return_value=True),
            mock.patch("common.gpu_mode.comfy_up", return_value=False),
            mock.patch("images.jobs.loaded_tabby_name", return_value=None),
            mock.patch("common.phrase_switch.profile_alias_for_model", return_value=None),
            mock.patch("common.phrase_switch.last_llm_profile_name", return_value="llama"),
            mock.patch("select_model.last_llama_profile", return_value="llama"),
            mock.patch("select_model.last_profile", return_value="llama"),
        ):
            payload = await saver.saver_state()
        self.assertEqual(payload["gpu_mode"], "llama")
        self.assertEqual(payload["stage"], "decode")
        self.assertEqual(payload["tokens"], 3546)
        self.assertEqual(payload["run_tokens"], 3546)

    async def test_saver_state_unloaded_llama_is_idle(self):
        snap = mock.Mock(return_value={"busy": False, "kind": None, "live": False})
        serving = {
            "gpu_mode": "idle",
            "tabby_model": None,
            "llama_up": False,
            "comfy_up": False,
            "loaded": False,
            "mode_file": {"mode": "llama", "profile": "dsc67b"},
        }
        with (
            mock.patch("ui.occupancy.snapshot", snap),
            mock.patch("ui.manager.cached_nvidia_stats", return_value={}),
            mock.patch("ui.manager.ensure_gpu_cache"),
            mock.patch("common.live_decode.snapshot", return_value={"tokens": 0, "stage": "idle"}),
            mock.patch("images.jobs.active_mcp_image_job", return_value=None),
            mock.patch("ui.flight.iter_live_flights", return_value=[]),
            mock.patch("common.phrase_switch.switch_lock_held", return_value=False),
            mock.patch("common.phrase_switch.switch_lock_name", return_value=""),
            mock.patch("common.phrase_switch.gpu_serving_fields", return_value=serving),
            mock.patch("select_model.last_llama_profile", return_value="dsc67b"),
            mock.patch("select_model.last_profile", return_value="dsc67b"),
        ):
            payload = await saver.saver_state()
        self.assertEqual(payload["gpu_mode"], "idle")
        self.assertEqual(payload["profile"], "dsc67b")


class SaverKioskSceneTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.kiosk = _load_kiosk()

    def test_high_gpu_util_alone_is_still_idle(self):
        scene = self.kiosk.scene_from_state(
            {
                "gpu_mode": "llm",
                "profile": "qwen",
                "busy": False,
                "kind": None,
                "gpu": {"utilization_pct": 41, "vram_pct": 70, "temperature_c": 55},
            },
            True,
        )
        self.assertEqual(scene["phase"], "idle")
        self.assertEqual(scene["palette"], "idle")
        self.assertFalse(scene["live"])

    def test_wall_clock_includes_seconds(self):
        stamp = time.mktime((2026, 9, 5, 14, 20, 7, 0, 0, -1))
        clock, date = self.kiosk.wall_clock_parts(stamp)
        self.assertEqual(clock, "14:20:07")
        self.assertIn("Sep", date)

    def test_hud_caption_sentence_cases_status_words(self):
        cap = self.kiosk.hud_caption
        self.assertEqual(cap("thinking"), "Thinking")
        self.assertEqual(cap("settling"), "Settling")
        self.assertEqual(cap("loading llm"), "Loading LLM")
        self.assertEqual(cap("cpu"), "CPU")
        self.assertEqual(cap("restarting api"), "Restarting API")
        self.assertEqual(cap("resetting generator"), "Resetting generator")
        self.assertEqual(cap("waiting for api"), "Waiting for API")
        self.assertEqual(cap("using tools"), "Using tools")
        self.assertEqual(cap("in use"), "In use")
        self.assertEqual(
            cap("the API is coming up after a reboot or restart. last model is qwen."),
            "The API is coming up after a reboot or restart. Last model is qwen.",
        )
        self.assertEqual(
            cap("tabbyapi is stopped. send restart from Status or in chat."),
            "TabbyAPI is stopped. Send restart from Status or in chat.",
        )

    def test_overlay_live_file_makes_idle_http_live(self):
        idle = {"gpu_mode": "llm", "profile": "qwen", "busy": False, "stage": "idle"}
        live = {"busy": True, "stage": "prefill", "tokens": 0}
        merged = self.kiosk.overlay_saver_live(idle, live)
        scene = self.kiosk.scene_from_state(merged, True)
        self.assertTrue(scene["live"])
        self.assertEqual(scene["phase"], "thinking")
        self.assertEqual(scene["palette"], "chat")

    def test_fresh_idle_http_ignores_stale_sidecar(self):
        idle = {"gpu_mode": "llm", "profile": "qwen", "busy": False, "stage": "idle"}
        live = {"busy": True, "stage": "prefill", "tokens": 0}
        merged = self.kiosk.overlay_saver_live(idle, live, trust_idle_http=True)
        scene = self.kiosk.scene_from_state(merged, True)
        self.assertFalse(scene["live"])
        self.assertEqual(scene["phase"], "idle")

    def test_overlay_live_file_without_http_payload(self):
        merged = self.kiosk.overlay_saver_live(None, {"busy": True, "stage": "prefill"})
        scene = self.kiosk.scene_from_state(merged, True)
        self.assertTrue(scene["live"])
        self.assertEqual(scene["phase"], "thinking")

    def test_overlay_ignores_sidecar_during_restart(self):
        restarting = {
            "gpu_mode": "llm",
            "busy": True,
            "restarting": True,
            "stage": "switch",
            "profile": "qwen",
        }
        live = {"busy": True, "stage": "prefill", "tokens": 0}
        merged = self.kiosk.overlay_saver_live(restarting, live)
        scene = self.kiosk.scene_from_state(merged, True)
        self.assertEqual(scene["phase"], "restarting api")
        self.assertEqual(merged["stage"], "switch")

    def test_dead_sidecar_file_is_ignored(self):
        import json
        import os
        import tempfile

        kiosk = self.kiosk
        previous = kiosk._LIVE_PATH
        with tempfile.TemporaryDirectory() as raw:
            path = Path(raw) / "saver-live.json"
            path.write_text('{"busy":true,"stage":"prefill"}', encoding="utf-8")
            kiosk._LIVE_PATH = path
            try:
                self.assertIsNone(kiosk.read_saver_live())
                self.assertFalse(path.is_file())
                path.write_text(
                    json.dumps({"busy": True, "stage": "prefill", "pid": 999999999}),
                    encoding="utf-8",
                )
                self.assertIsNone(kiosk.read_saver_live())
                path.write_text(
                    json.dumps(
                        {"busy": True, "stage": "prefill", "pid": os.getpid()}
                    ),
                    encoding="utf-8",
                )
                live = kiosk.read_saver_live()
                self.assertIsNotNone(live)
                self.assertTrue(live["busy"])
            finally:
                kiosk._LIVE_PATH = previous

    def test_kind_without_a_job_is_idle(self):
        scene = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "kind": "chat", "busy": False},
            True,
        )
        self.assertEqual(scene["phase"], "idle")
        self.assertFalse(scene["live"])

    def test_idle_uses_idle_palette_but_keeps_moving(self):
        scene = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "profile": "qwen", "busy": False, "gpu": {"utilization_pct": 3}},
            True,
        )
        self.assertEqual(scene["phase"], "idle")
        self.assertEqual(scene["palette"], "idle")
        self.assertFalse(scene["live"])
        self.assertGreaterEqual(scene["speed"], 0.30)
        self.assertLess(scene["speed"], 0.55)
        self.assertGreaterEqual(scene["intensity"], 0.46)

    def test_idle_palette_is_visibly_navy(self):
        idle = self.kiosk.PALETTES["idle"]
        peak = idle[-1]
        mid = idle[128]
        self.assertGreater(peak[2], 110)
        self.assertGreater(sum(peak), 280)
        self.assertGreater(sum(mid), sum(self.kiosk.BG) + 50)
        self.assertGreater(peak[2], peak[0])

    def test_idle_sleeper_glow_is_visible(self):
        color = self.kiosk._sleep_add_color(1.0)
        self.assertGreater(sum(color), 300)
        self.assertGreater(color[2], color[0])

    def test_idle_sleeper_tint_matches_navy_field(self):
        peak = self.kiosk.PALETTES["idle"][-1]
        tint = self.kiosk._sleep_tint_for(0, 0, 0.0)
        self.assertGreater(tint[2], tint[0])
        self.assertGreater(peak[2], peak[0])
        self.assertGreater(tint[2], peak[2])
        shifted = self.kiosk._sleep_tint_for(0, 0, 0.5)
        self.assertGreater(abs(shifted[0] - tint[0]), 30)

    def test_idle_sleeper_kinds_are_solid(self):
        kinds = self.kiosk._SLEEP_KINDS
        self.assertGreaterEqual(len(kinds), 10)
        self.assertEqual(len(set(kinds)), len(kinds))
        extra = {"cylinder", "cone", "hexprism", "triprism", "pyramid", "star", "cross"}
        self.assertTrue(extra <= set(kinds))
        for kind in kinds:
            # Torus is a ring: the origin is the hole, so sample the tube.
            ix, iy, iz = (0.58, 0.0, 0.0) if kind == "torus" else (0.0, 0.0, 0.0)
            self.assertLess(self.kiosk._sleep_sdf(kind, ix, iy, iz), 0.0, kind)
            self.assertGreater(self.kiosk._sleep_sdf(kind, 4.0, 0.0, 0.0), 1.0, kind)

    def test_idle_field_hue_holds_then_blends(self):
        seed = 17
        a = self.kiosk.idle_field_hue(0.0, seed)
        self.assertEqual(a, self.kiosk.idle_field_hue(120.0, seed))
        self.assertEqual(a, self.kiosk.idle_field_hue(260.0, seed))
        blended = self.kiosk.idle_field_hue(280.0, seed)
        nxt = self.kiosk.idle_field_hue(300.0, seed)
        self.assertNotAlmostEqual(a, nxt, places=3)
        self.assertGreater(abs(blended - a), 0.02)
        self.assertGreater(abs(blended - nxt), 0.02)
        self.assertAlmostEqual(self.kiosk.lerp_hue(0.9, 0.1, 0.5), 0.0, places=6)

    def test_idle_sleepers_fade_and_hold_place(self):
        idle = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "profile": "qwen", "busy": False},
            True,
        )
        idle["cycle"] = "idle"
        idle["overlay"] = 0.0
        idle["live"] = False
        first = second = []
        for st in (4.0, 8.0, 12.0, 18.0, 22.0):
            idle["st"] = st
            first = self.kiosk.idle_sleeper_items(idle, 480, 270)
            if first:
                idle["st"] = st + 0.4
                second = self.kiosk.idle_sleeper_items(idle, 480, 270)
                break
        self.assertTrue(first)
        self.assertLessEqual(len(first), 3)
        kinds = {item["kind"] for item in first}
        self.assertTrue(kinds <= set(self.kiosk._SLEEP_KINDS))
        by_seed = {item["seed"]: item for item in second}
        held = False
        for item in first:
            other = by_seed.get(item["seed"])
            if other is None:
                continue
            held = True
            self.assertLess(abs(item["fx"] - other["fx"]), 0.01)
            self.assertLess(abs(item["fy"] - other["fy"]), 0.01)
            self.assertGreater(item["size"], 60)
        self.assertTrue(held)
        env = self.kiosk.idle_sleeper_envelope
        self.assertEqual(env(-0.01), 0.0)
        self.assertEqual(env(0.97), 0.0)
        self.assertLess(env(0.02), 0.08)
        self.assertGreater(env(0.24), 0.85)
        self.assertGreater(env(0.40), env(0.04))
        self.assertGreater(env(0.40), env(0.80))
        fading = None
        for step in range(200):
            idle["st"] = step * 0.2
            for item in self.kiosk.idle_sleeper_items(idle, 1920, 1080):
                if 0.04 <= float(item["amt"]) <= 0.40:
                    fading = item
                    break
            if fading:
                break
        self.assertIsNotNone(fading)

    def test_idle_sleepers_vary_in_size_and_overlap(self):
        idle = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "profile": "qwen", "busy": False},
            True,
        )
        idle["cycle"] = "idle"
        idle["overlay"] = 0.0
        idle["live"] = False
        counts = []
        sizes: list[int] = []
        pair = None
        for step in range(80):
            idle["st"] = step * 0.7
            items = self.kiosk.idle_sleeper_items(idle, 1920, 1080)
            self.assertLessEqual(len(items), 3)
            counts.append(len(items))
            sizes.extend(int(item["size"]) for item in items)
            if len(items) >= 2 and pair is None:
                pair = items
        self.assertTrue(any(n >= 3 for n in counts))
        self.assertGreaterEqual(sum(1 for n in counts if n >= 2) / max(1, len(counts)), 0.7)
        self.assertNotIn(4, counts)
        self.assertTrue(sizes)
        self.assertGreater(max(sizes), min(sizes) * 1.35)
        self.assertGreater(max(sizes), 280)
        self.assertLess(min(sizes), 200)
        self.assertTrue(pair)
        dx = pair[0]["fx"] - pair[1]["fx"]
        dy = pair[0]["fy"] - pair[1]["fy"]
        self.assertGreater(dx * dx + dy * dy, self.kiosk._SLEEP_MIN_SEP ** 2)

    def test_idle_sleepers_spin_on_random_axes(self):
        rates = [self.kiosk._sleep_spin_rates(0, cycle) for cycle in range(24)]
        yaw_signs = {1 if y > 0 else -1 for y, _p, _r in rates}
        pitch_signs = {1 if p > 0 else -1 for _y, p, _r in rates}
        roll_signs = {1 if r > 0 else -1 for _y, _p, r in rates}
        self.assertGreater(len(yaw_signs), 1)
        self.assertGreater(len(pitch_signs), 1)
        self.assertGreater(len(roll_signs), 1)
        self.assertGreater(len(set(rates)), 8)
        other = [self.kiosk._sleep_spin_rates(1, cycle) for cycle in range(8)]
        self.assertTrue(any(a != b for a, b in zip(rates, other)))

    def test_idle_sleeper_pose_tumbles_all_axes(self):
        idle = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "profile": "qwen", "busy": False},
            True,
        )
        idle["cycle"] = "idle"
        idle["overlay"] = 0.0
        idle["live"] = False
        first = second = []
        for st in (4.0, 8.0, 12.0, 18.0, 22.0):
            idle["st"] = st
            first = self.kiosk.idle_sleeper_items(idle, 480, 270)
            if not first:
                continue
            idle["st"] = st + 3.0
            second = self.kiosk.idle_sleeper_items(idle, 480, 270)
            by_seed = {item["seed"]: item for item in second}
            held = [item for item in first if item["seed"] in by_seed]
            if held:
                a, b = held[0], by_seed[held[0]["seed"]]
                self.assertNotAlmostEqual(a["yaw"], b["yaw"], places=3)
                self.assertNotAlmostEqual(a["pitch"], b["pitch"], places=3)
                self.assertNotAlmostEqual(a["roll"], b["roll"], places=3)
                return
        self.fail("no sleeper stayed visible long enough to tumble")

    def test_idle_rt_sphere_is_lit(self):
        rgb = self.kiosk._sleep_rt_rgb(
            "sphere", 32, 32, 0.35, 0.2, 1.0, (80, 100, 160)
        )
        self.assertEqual(len(rgb), 32 * 32 * 3)
        mid = (16 * 32 + 16) * 3
        self.assertGreater(sum(rgb[mid : mid + 3]), sum(rgb[0:3]))
        self.assertGreater(sum(rgb[mid : mid + 3]), 12)

    def test_hud_idle_shows_clock_and_profile(self):
        idle = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "profile": "qwen", "busy": False},
            True,
        )
        idle["clock"] = "14:20:07"
        idle["date"] = "Sat 5 Sep"
        idle["idle_fact"] = "this box is a RTX 4070 Ti 12 GB"
        hot = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "kind": "chat", "busy": True, "profile": "qwen"},
            True,
        )
        idle_screen = _FakeScreen()
        hot_screen = _FakeScreen()
        font = _FakeFont()
        self.kiosk.draw_hud(idle_screen, font, font, idle)
        self.kiosk.draw_hud(hot_screen, font, font, hot)
        idle_text = " ".join(str(item) for item in idle_screen.blits)
        hot_text = " ".join(str(item) for item in hot_screen.blits)
        self.assertGreater(len(idle_screen.blits), 0)
        self.assertIn("qwen", idle_text)
        self.assertIn("14:20:07", idle_text)
        self.assertIn("Sat 5 Sep", idle_text)
        self.assertIn("This box is a RTX 4070 Ti 12 GB", idle_text)
        self.assertNotIn("This Box Is A", idle_text)
        self.assertNotIn("thinking", idle_text)
        self.assertGreater(len(hot_screen.blits), 0)
        self.assertIn("Thinking", hot_text)

    def test_hud_clock_and_stats_keep_anchor(self):
        font = _PropFont()
        idle_narrow = self.kiosk.scene_from_state(
            {
                "gpu_mode": "llm",
                "profile": "qwen",
                "busy": False,
                "gpu": {"utilization_pct": 3, "vram_pct": 5, "temperature_c": 41},
            },
            True,
        )
        idle_wide = self.kiosk.scene_from_state(
            {
                "gpu_mode": "llm",
                "profile": "qwen",
                "busy": False,
                "gpu": {"utilization_pct": 99, "vram_pct": 100, "temperature_c": 99},
            },
            True,
        )
        idle_narrow["clock"] = "11:11:11"
        idle_narrow["date"] = "Sat  5 Sep"
        idle_wide["clock"] = "08:08:08"
        idle_wide["date"] = "Sat 15 Sep"
        a = _FakeScreen()
        b = _FakeScreen()
        self.kiosk.draw_hud(a, font, font, idle_narrow)
        self.kiosk.draw_hud(b, font, font, idle_wide)
        self.assertEqual(_last_xy(a.blits, "11:11:11"), _last_xy(b.blits, "08:08:08"))
        self.assertEqual(_last_xy(a.blits, "Sat  5 Sep"), _last_xy(b.blits, "Sat 15 Sep"))
        self.assertEqual(_last_xy(a.blits, "VRAM   5%    41°C"), _last_xy(b.blits, "VRAM 100%    99°C"))
        hot_n = self.kiosk.scene_from_state(
            {
                "gpu_mode": "llm",
                "kind": "chat",
                "busy": True,
                "profile": "qwen",
                "gpu": {"utilization_pct": 3, "vram_pct": 5, "temperature_c": 41},
            },
            True,
        )
        hot_w = self.kiosk.scene_from_state(
            {
                "gpu_mode": "llm",
                "kind": "chat",
                "busy": True,
                "profile": "qwen",
                "gpu": {"utilization_pct": 99, "vram_pct": 100, "temperature_c": 99},
            },
            True,
        )
        hot_n["clock"] = "11:11:11"
        hot_w["clock"] = "08:08:08"
        ha = _FakeScreen()
        hb = _FakeScreen()
        self.kiosk.draw_hud(ha, font, font, hot_n)
        self.kiosk.draw_hud(hb, font, font, hot_w)
        self.assertEqual(_last_xy(ha.blits, "11:11:11"), _last_xy(hb.blits, "08:08:08"))
        self.assertEqual(
            _last_xy(ha.blits, "GPU   3%   VRAM   5%    41°C"),
            _last_xy(hb.blits, "GPU  99%   VRAM 100%    99°C"),
        )

    def test_hud_shows_cpu_usage(self):
        idle = self.kiosk.scene_from_state(
            {
                "gpu_mode": "llm",
                "profile": "qwen",
                "busy": False,
                "gpu": {"utilization_pct": 3, "vram_pct": 70, "temperature_c": 41},
                "host": {"cpu_pct": 28.4, "ram_pct": 41.2},
            },
            True,
        )
        idle["clock"] = "14:20:07"
        idle["date"] = "Sat 5 Sep"
        idle_screen = _FakeScreen()
        self.kiosk.draw_hud(idle_screen, _FakeFont(), _FakeFont(), idle)
        idle_text = " ".join(str(item) for item in idle_screen.blits)
        self.assertIn("CPU  28%   RAM  41%   VRAM  70%    41°C", idle_text)
        hot = self.kiosk.scene_from_state(
            {
                "gpu_mode": "llm",
                "kind": "chat",
                "busy": True,
                "profile": "qwen",
                "gpu": {"utilization_pct": 62, "vram_pct": 70, "temperature_c": 61},
                "host": {"cpu_pct": 28.4, "ram_pct": 41.2},
            },
            True,
        )
        hot_screen = _FakeScreen()
        self.kiosk.draw_hud(hot_screen, _FakeFont(), _FakeFont(), hot)
        hot_text = " ".join(str(item) for item in hot_screen.blits)
        self.assertIn("CPU  28%   RAM  41%   GPU  62%   VRAM  70%    61°C", hot_text)
        self.assertTrue(hot["has_cpu"])
        self.assertTrue(hot["has_ram"])
        self.assertAlmostEqual(hot["cpu"], 28.4)
        self.assertAlmostEqual(hot["ram"], 41.2)
        cpu_only = self.kiosk.scene_from_state(
            {
                "gpu_mode": "llm",
                "kind": "chat",
                "busy": True,
                "profile": "qwen",
                "host": {"cpu_pct": 7, "ram_pct": 12},
            },
            True,
        )
        cpu_screen = _FakeScreen()
        self.kiosk.draw_hud(cpu_screen, _FakeFont(), _FakeFont(), cpu_only)
        cpu_text = " ".join(str(item) for item in cpu_screen.blits)
        self.assertIn("CPU   7%   RAM  12%", cpu_text)
        self.assertNotIn("GPU 0%", cpu_text)
        self.assertNotIn("VRAM 0%", cpu_text)

    def test_hud_cpu_keeps_anchor(self):
        font = _PropFont()
        idle_narrow = self.kiosk.scene_from_state(
            {
                "gpu_mode": "llm",
                "profile": "qwen",
                "busy": False,
                "gpu": {"utilization_pct": 3, "vram_pct": 5, "temperature_c": 41},
                "host": {"cpu_pct": 3},
            },
            True,
        )
        idle_wide = self.kiosk.scene_from_state(
            {
                "gpu_mode": "llm",
                "profile": "qwen",
                "busy": False,
                "gpu": {"utilization_pct": 99, "vram_pct": 100, "temperature_c": 99},
                "host": {"cpu_pct": 99},
            },
            True,
        )
        idle_narrow["clock"] = "11:11:11"
        idle_wide["clock"] = "08:08:08"
        a = _FakeScreen()
        b = _FakeScreen()
        self.kiosk.draw_hud(a, font, font, idle_narrow)
        self.kiosk.draw_hud(b, font, font, idle_wide)
        self.assertEqual(
            _last_xy(a.blits, "CPU   3%   VRAM   5%    41°C"),
            _last_xy(b.blits, "CPU  99%   VRAM 100%    99°C"),
        )
        hot_n = self.kiosk.scene_from_state(
            {
                "gpu_mode": "llm",
                "kind": "chat",
                "busy": True,
                "profile": "qwen",
                "gpu": {"utilization_pct": 3, "vram_pct": 5, "temperature_c": 41},
                "host": {"cpu_pct": 3},
            },
            True,
        )
        hot_w = self.kiosk.scene_from_state(
            {
                "gpu_mode": "llm",
                "kind": "chat",
                "busy": True,
                "profile": "qwen",
                "gpu": {"utilization_pct": 99, "vram_pct": 100, "temperature_c": 99},
                "host": {"cpu_pct": 99},
            },
            True,
        )
        ha = _FakeScreen()
        hb = _FakeScreen()
        self.kiosk.draw_hud(ha, font, font, hot_n)
        self.kiosk.draw_hud(hb, font, font, hot_w)
        self.assertEqual(
            _last_xy(ha.blits, "CPU   3%   GPU   3%   VRAM   5%    41°C"),
            _last_xy(hb.blits, "CPU  99%   GPU  99%   VRAM 100%    99°C"),
        )

    def test_idle_hud_alpha_holds_then_fades(self):
        alpha = self.kiosk.idle_hud_alpha
        self.assertEqual(alpha(0.0), 1.0)
        self.assertEqual(alpha(299.0), 1.0)
        self.assertAlmostEqual(alpha(306.0), 0.5)
        self.assertEqual(alpha(312.0), 0.0)
        self.assertEqual(alpha(400.0), 0.0)
        self.assertEqual(alpha(0.0, hold_s=0), 0.0)
        self.assertEqual(alpha(12.0, hold_s=0), 0.0)
        self.assertEqual(alpha(5.0, hold_s=60), 1.0)
        self.assertEqual(alpha(72.0, hold_s=60), 0.0)

    def test_hud_idle_hidden_after_fade_draws_nothing(self):
        idle = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "profile": "qwen", "busy": False},
            True,
        )
        idle["clock"] = "14:20:07"
        idle["date"] = "Sat 5 Sep"
        idle["idle_fact"] = "this box is a RTX 4070 Ti 12 GB"
        idle["hud_alpha"] = 0.0
        screen = _FakeScreen()
        font = _FakeFont()
        self.kiosk.draw_hud(screen, font, font, idle)
        self.assertEqual(len(screen.blits), 0)

    def test_hud_mid_fade_still_draws_clock(self):
        idle = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "profile": "qwen", "busy": False},
            True,
        )
        idle["clock"] = "14:20:07"
        idle["date"] = "Sat 5 Sep"
        idle["hud_alpha"] = 0.5
        screen = _FakeScreen()
        self.kiosk.draw_hud(screen, _FakeFont(), _FakeFont(), idle)
        text = " ".join(str(item) for item in screen.blits)
        self.assertIn("14:20:07", text)

    def test_wake_idle_hud_restores_alpha(self):
        follow = self.kiosk.SceneFollow()
        idle = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "profile": "qwen", "busy": False},
            True,
        )
        shown = follow.tick(idle, 0.04, 10.0)
        self.assertEqual(shown["hud_alpha"], 1.0)
        hidden = follow.tick(idle, 0.04, 10.0 + 320.0)
        self.assertEqual(hidden["hud_alpha"], 0.0)
        follow.wake_idle_hud(10.0 + 320.0)
        woken = follow.tick(idle, 0.04, 10.0 + 320.04)
        self.assertEqual(woken["hud_alpha"], 1.0)

    def test_hud_timeout_zero_stays_hidden(self):
        follow = self.kiosk.SceneFollow(hud_hold_s=0)
        idle = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "profile": "qwen", "busy": False},
            True,
        )
        shown = follow.tick(idle, 0.04, 10.0)
        self.assertEqual(shown["hud_alpha"], 0.0)
        follow.wake_idle_hud(10.0)
        woken = follow.tick(idle, 0.04, 10.04)
        self.assertEqual(woken["hud_alpha"], 0.0)

    def test_hud_only_when_live(self):
        idle = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "profile": "qwen", "busy": False},
            True,
        )
        hot = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "kind": "chat", "busy": True, "profile": "qwen"},
            True,
        )
        idle_screen = _FakeScreen()
        hot_screen = _FakeScreen()
        font = _FakeFont()
        self.kiosk.draw_hud(idle_screen, font, font, idle)
        self.kiosk.draw_hud(hot_screen, font, font, hot)
        self.assertGreater(len(idle_screen.blits), 0)
        self.assertGreater(len(hot_screen.blits), 0)

    def test_neurons_only_fire_when_live(self):
        idle = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "profile": "qwen", "busy": False},
            True,
        )
        hot = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "kind": "chat", "busy": True, "profile": "qwen"},
            True,
        )
        self.assertIsNone(self.kiosk.neuron_overlay_state(idle))
        rest = self.kiosk.idle_mind_state(idle)
        self.assertIsNotNone(rest)
        overlay = self.kiosk.neuron_overlay_state(hot)
        assert overlay is not None
        self.assertGreater(len(overlay["nodes"]), 20)
        self.assertGreater(len(overlay["edges"]), 20)
        self.assertGreater(len(overlay["pulses"]), 10)
        self.assertGreater(sum(overlay["fires"]), 0.5)
        xs = [p[0] for p in overlay["nodes"]]
        ys = [p[1] for p in overlay["nodes"]]
        self.assertLess(min(xs), 0.05)
        self.assertGreater(max(xs), 0.95)
        self.assertLess(min(ys), 0.05)
        self.assertGreater(max(ys), 0.95)
        ring, head = self.kiosk.neuron_draw_sizes(1.0, 1.0, 1080)
        self.assertLessEqual(ring, 16)
        self.assertLessEqual(head, 8)
        self.assertGreaterEqual(ring, 3)
        fading = dict(hot)
        fading["live"] = False
        fading["overlay"] = 0.4
        self.assertIsNotNone(self.kiosk.neuron_overlay_state(fading))
        gone = dict(hot)
        gone["live"] = False
        gone["overlay"] = 0.0
        self.assertIsNone(self.kiosk.neuron_overlay_state(gone))
        boot = dict(hot)
        boot["cycle"] = "boot"
        boot["cycle_t"] = 0.0
        boot["overlay"] = 0.08
        boot_state = self.kiosk.neuron_overlay_state(boot)
        self.assertIsNotNone(boot_state)
        halt = dict(hot)
        halt["live"] = False
        halt["cycle"] = "halt"
        halt["cycle_t"] = 0.2
        halt["overlay"] = 0.7
        self.assertIsNotNone(self.kiosk.neuron_overlay_state(halt))

    def test_idle_mind_rests_when_quiet(self):
        idle = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "profile": "qwen", "busy": False},
            True,
        )
        idle["st"] = 8.0
        rest = self.kiosk.idle_mind_state(idle)
        assert rest is not None
        self.assertTrue(rest["rest"])
        self.assertGreater(len(rest["nodes"]), 20)
        self.assertGreater(len(rest["edges"]), 20)
        self.assertGreater(len(rest["pulses"]), 4)
        self.assertLess(len(rest["pulses"]), len(self.kiosk.NEURON_EDGES))
        self.assertGreater(sum(rest["fires"]), 0.5)
        self.assertLess(max(rest["fires"]), 0.85)
        idle["st"] = 8.4
        later = self.kiosk.idle_mind_state(idle)
        assert later is not None
        self.assertNotEqual(later["pulses"][0][1], rest["pulses"][0][1])
        hot = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "kind": "chat", "busy": True, "profile": "qwen"},
            True,
        )
        self.assertIsNone(self.kiosk.idle_mind_state(hot))
        self.assertTrue(self.kiosk.idle_rest_scene(idle))
        self.assertFalse(self.kiosk.idle_rest_scene(hot))
        pts = self.kiosk._orbit_points(100.0, 80.0, 40.0, 20.0, 0.3, 16)
        self.assertEqual(len(pts), 16)
        self.assertEqual(len({pts[0], pts[4]}), 2)

    def test_neuron_pulses_travel_one_way(self):
        hot = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "kind": "chat", "busy": True, "profile": "qwen"},
            True,
        )
        hot["st"] = 1.0
        first = self.kiosk.neuron_overlay_state(hot)
        hot["st"] = 1.05
        second = self.kiosk.neuron_overlay_state(hot)
        assert first is not None and second is not None
        u0 = first["pulses"][0][1]
        u1 = second["pulses"][0][1]
        self.assertNotEqual(u0, u1)

    def test_chat_busy_is_thinking_and_hot(self):
        scene = self.kiosk.scene_from_state(
            {
                "gpu_mode": "llm",
                "kind": "chat",
                "busy": True,
                "gpu": {"utilization_pct": 0, "vram_pct": 70, "temperature_c": 48},
            },
            True,
        )
        self.assertEqual(scene["phase"], "thinking")
        self.assertEqual(scene["palette"], "chat")
        self.assertTrue(scene["live"])
        self.assertGreaterEqual(scene["intensity"], 0.50)
        self.assertGreater(scene["speed"], 0.5)

    def test_code_occupancy_while_decoding_is_thinking(self):
        scene = self.kiosk.scene_from_state(
            {
                "gpu_mode": "llm",
                "kind": "code",
                "busy": True,
                "stage": "decode",
                "gpu": {"utilization_pct": 0, "vram_pct": 70, "temperature_c": 48},
            },
            True,
        )
        self.assertEqual(scene["phase"], "thinking")
        self.assertEqual(scene["palette"], "chat")
        tools = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "kind": "code", "busy": True, "stage": "tool"},
            True,
        )
        self.assertEqual(tools["phase"], "using tools")

    def test_prefill_stage_is_live_without_busy_flag(self):
        scene = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "stage": "prefill", "busy": False, "kind": "chat"},
            True,
        )
        self.assertTrue(scene["live"])
        self.assertEqual(scene["phase"], "thinking")
        self.assertEqual(scene["palette"], "chat")

    def test_comfy_and_switch_palettes(self):
        image = self.kiosk.scene_from_state(
            {"gpu_mode": "comfy", "kind": "image", "busy": True}, True
        )
        switch = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "switching": True, "kind": "gpu"}, True
        )
        waiting = self.kiosk.scene_from_state(None, False, unit_state="unknown")
        self.assertEqual(image["palette"], "image")
        self.assertEqual(switch["palette"], "switch")
        self.assertEqual(waiting["phase"], "waiting for api")
        self.assertEqual(waiting["palette"], "down")
        self.assertTrue(waiting["live"])
        self.assertIn("reboot", waiting["note"])
        self.assertIn("/health", waiting["note"])
        self.assertTrue(
            "wait about" in waiting["note"] or "qwen35" in waiting["note"]
        )

    def test_recovering_from_oom_is_live_hud(self):
        scene = self.kiosk.scene_from_state(
            {
                "gpu_mode": "llm",
                "profile": "qwen35",
                "recovering": True,
                "stage": "recover",
                "image_what": "GPU ran out of memory. Resetting the generator.",
            },
            True,
        )
        self.assertEqual(scene["phase"], "resetting generator")
        self.assertEqual(scene["palette"], "switch")
        self.assertTrue(scene["live"])
        self.assertEqual(
            scene["image_what"],
            "GPU ran out of memory. Resetting the generator.",
        )
        self.assertFalse(self.kiosk.idle_hud_quiet(scene))
        screen = _FakeScreen()
        scene = dict(scene)
        scene["clock"] = "02:07:02"
        scene["connected"] = True
        scene["has_gpu"] = True
        scene["vram"] = 96
        scene["temp"] = 35
        scene["util"] = 40
        self.kiosk.draw_hud(screen, _FakeFont(), _FakeFont(), scene)
        text = " ".join(str(item) for item in screen.blits)
        self.assertIn("Resetting generator", text)
        self.assertIn("GPU ran out of memory", text)

    def test_waiting_hud_mentions_reboot_ready_time(self):
        waiting = self.kiosk.scene_from_state(None, False, unit_state="unknown")
        waiting = dict(waiting)
        waiting["clock"] = "14:20:07"
        waiting["date"] = "Sat 5 Sep"
        screen = _FakeScreen()
        self.kiosk.draw_hud(screen, _FakeFont(), _FakeFont(), waiting)
        text = " ".join(str(item) for item in screen.blits)
        self.assertIn("Waiting for API", text)
        self.assertIn("reboot", text)
        self.assertIn("/health", text)
        self.assertNotIn("Coming Up", text)
        self.assertNotIn("Waiting For", text)

    def test_waiting_note_names_last_profile_and_service(self):
        scene = self.kiosk.scene_from_state(
            {"profile": "qwen35"},
            False,
            unit_state="active",
        )
        self.assertEqual(scene["phase"], "restarting api")
        self.assertIn("qwen35", scene["note"])
        wait = self.kiosk.format_wait_s(self.kiosk.wait_s_for("qwen35"))
        self.assertTrue(wait)
        self.assertIn(f"wait about {wait}", scene["note"])
        self.assertIn("process is running", scene["note"])

    def test_cold_boot_note_when_service_is_loading(self):
        scene = self.kiosk.scene_from_state(None, False, unit_state="active")
        self.assertEqual(scene["phase"], "waiting for api")
        self.assertFalse(scene["connected"])
        self.assertIn("reboot", scene["note"])
        self.assertIn("copying weights", scene["note"])
        self.assertIn("/health is still down", scene["note"])
        self.assertNotIn("service is up", scene["note"])

    def test_failed_service_note(self):
        scene = self.kiosk.scene_from_state(None, False, unit_state="failed")
        self.assertIn("failed", scene["note"])
        self.assertIn("Logs", scene["note"])

    def test_loading_llm_note_explains_wait(self):
        scene = self.kiosk.scene_from_state(
            {
                "gpu_mode": "llm",
                "profile": "qwen35",
                "busy": True,
                "switching": True,
                "stage": "switch",
                "switch_target": "llm",
            },
            True,
            unit_state="unknown",
        )
        self.assertEqual(scene["phase"], "loading llm")
        self.assertIn("qwen35", scene["note"])
        self.assertIn("gpt-4o", scene["note"])
        self.assertIn("wait about", scene["note"])

    def test_thinking_note_mentions_queue(self):
        scene = self.kiosk.scene_from_state(
            {
                "gpu_mode": "llm",
                "kind": "chat",
                "busy": True,
                "stage": "decode",
                "waiters": 2,
            },
            True,
        )
        self.assertIn("answering", scene["note"])
        self.assertIn("2 more waiting", scene["note"])

    def test_disconnect_after_live_is_restarting_api(self):
        scene = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "kind": "chat", "busy": True, "profile": "qwen"},
            False,
            unit_state="unknown",
        )
        self.assertEqual(scene["phase"], "restarting api")
        self.assertEqual(scene["palette"], "down")
        self.assertTrue(scene["live"])
        self.assertIn("health", scene["note"])
        self.assertIn("reloading", scene["note"])

    def test_restarting_flag_uses_down_palette(self):
        scene = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "restarting": True, "busy": True},
            True,
            unit_state="unknown",
        )
        self.assertEqual(scene["phase"], "restarting api")
        self.assertEqual(scene["palette"], "down")
        self.assertIn("reloading", scene["note"])
        self.assertIn("wait about", scene["note"])

    def test_saver_url_joins_origin(self):
        self.assertEqual(
            self.kiosk.saver_url("http://127.0.0.1:5000/"),
            "http://127.0.0.1:5000/v1/ui/saver/state",
        )
        self.assertEqual(
            self.kiosk.origin_peer("http://127.0.0.1:5000/v1/ui/saver/state"),
            ("127.0.0.1", 5000),
        )

    def test_ingest_timeout_keeps_last_but_closed_port_is_down(self):
        bus = self.kiosk.StateBus()
        live = {"gpu_mode": "llm", "busy": True, "kind": "chat", "stage": "decode"}
        bus.ingest(live, True)
        self.assertTrue(bus.snapshot()[1])
        bus.ingest(None, True)
        data, ok = bus.snapshot()
        self.assertTrue(ok)
        self.assertEqual(data["stage"], "decode")
        bus.ingest(None, False)
        data, ok = bus.snapshot()
        self.assertFalse(ok)
        self.assertEqual(data["stage"], "decode")

    def test_poll_marks_down_when_port_closes_during_restart(self):
        bus = self.kiosk.StateBus()
        bus.ingest(
            {
                "gpu_mode": "llm",
                "busy": True,
                "kind": "chat",
                "stage": "decode",
                "profile": "qwen",
            },
            True,
        )
        with (
            mock.patch.object(self.kiosk, "tcp_up", return_value=False),
            mock.patch.object(self.kiosk, "fetch_state", return_value=None),
            mock.patch.object(self.kiosk, "read_saver_live", return_value=None),
        ):
            bus.poll_once(
                "http://127.0.0.1:5000/v1/ui/saver/state",
                1.0,
                last_http=0.0,
                now=10.0,
            )
        data, ok = bus.snapshot()
        self.assertFalse(ok)
        self.assertEqual(data["profile"], "qwen")
        scene = self.kiosk.scene_from_state(data, ok, unit_state="activating")
        self.assertFalse(scene["connected"])
        self.assertEqual(scene["phase"], "restarting api")
        self.assertEqual(scene["palette"], "down")
        screen = _FakeScreen()
        self.kiosk.draw_hud(screen, _FakeFont(), _FakeFont(), scene)
        text = " ".join(str(item) for item in screen.blits)
        self.assertIn("API down", text)
        self.assertIn("Restarting API", text)

    def test_poll_ignores_leftover_sidecar_when_port_is_down(self):
        bus = self.kiosk.StateBus()
        bus.ingest(
            {"gpu_mode": "llm", "busy": False, "stage": "idle", "profile": "qwen"},
            True,
        )
        leftover = {"busy": True, "stage": "prefill", "pid": os.getpid()}
        with (
            mock.patch.object(self.kiosk, "tcp_up", return_value=False),
            mock.patch.object(self.kiosk, "fetch_state", return_value=None),
            mock.patch.object(self.kiosk, "read_saver_live", return_value=leftover),
        ):
            bus.poll_once(
                "http://127.0.0.1:5000/v1/ui/saver/state",
                1.0,
                last_http=0.0,
                now=10.0,
            )
        data, ok = bus.snapshot()
        self.assertFalse(ok)
        scene = self.kiosk.scene_from_state(data, ok)
        self.assertFalse(scene["connected"])
        self.assertEqual(scene["phase"], "restarting api")

    def test_poll_between_gaps_does_not_revive_a_down_api(self):
        bus = self.kiosk.StateBus()
        bus.ingest({"gpu_mode": "llm", "busy": True, "stage": "decode"}, True)
        bus.ingest(None, False)
        leftover = {"busy": True, "stage": "prefill", "pid": os.getpid()}
        with (
            mock.patch.object(self.kiosk, "tcp_up") as tcp,
            mock.patch.object(self.kiosk, "fetch_state") as fetch,
            mock.patch.object(self.kiosk, "read_saver_live", return_value=leftover),
        ):
            bus.poll_once(
                "http://127.0.0.1:5000/v1/ui/saver/state",
                1.0,
                last_http=9.95,
                now=10.0,
            )
        self.assertFalse(bus.snapshot()[1])
        tcp.assert_not_called()
        fetch.assert_not_called()
        scene = self.kiosk.scene_from_state(*bus.snapshot())
        self.assertEqual(scene["phase"], "restarting api")

    def test_poll_timeout_with_open_port_keeps_last_generate(self):
        bus = self.kiosk.StateBus()
        bus.ingest(
            {"gpu_mode": "llm", "busy": True, "kind": "chat", "stage": "decode"},
            True,
        )
        with (
            mock.patch.object(self.kiosk, "tcp_up", return_value=True),
            mock.patch.object(self.kiosk, "fetch_state", return_value=None),
            mock.patch.object(self.kiosk, "read_saver_live", return_value=None),
        ):
            bus.poll_once(
                "http://127.0.0.1:5000/v1/ui/saver/state",
                1.0,
                last_http=0.0,
                now=10.0,
            )
        data, ok = bus.snapshot()
        self.assertTrue(ok)
        self.assertEqual(data["stage"], "decode")
        scene = self.kiosk.scene_from_state(data, ok)
        self.assertTrue(scene["connected"])
        self.assertEqual(scene["phase"], "thinking")

    def test_leftover_busy_cache_is_not_treated_as_connected(self):
        scene = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "busy": True, "stage": "decode", "profile": "qwen"},
            False,
            unit_state="active",
        )
        self.assertFalse(scene["connected"])
        self.assertEqual(scene["phase"], "restarting api")
        self.assertEqual(scene["palette"], "down")
        self.assertNotIn("service is up", scene["note"])

    def test_http_poll_defaults_to_five_seconds(self):
        busy = self.kiosk.http_poll_gap(busy=True)
        idle = self.kiosk.http_poll_gap(busy=False)
        self.assertAlmostEqual(busy, 5.0)
        self.assertAlmostEqual(idle, 5.0)
        self.assertAlmostEqual(self.kiosk.http_poll_gap(busy=True, idle_s=10.0, busy_s=5.0), 5.0)
        self.assertTrue(self.kiosk.state_is_busy({"busy": True}))
        self.assertTrue(self.kiosk.state_is_busy(None, {"stage": "decode"}))
        self.assertFalse(self.kiosk.state_is_busy({"busy": False, "stage": "idle"}))

    def test_follow_keeps_plasma_phase_when_speed_jumps(self):
        follow = self.kiosk.SceneFollow()
        idle = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "busy": False, "gpu": {"utilization_pct": 2}},
            True,
        )
        hot = self.kiosk.scene_from_state(
            {
                "gpu_mode": "llm",
                "kind": "chat",
                "busy": True,
                "gpu": {"utilization_pct": 90},
            },
            True,
        )
        a = follow.tick(idle, 0.04, 10.0)
        b = follow.tick(hot, 0.04, 10.04)
        self.assertGreaterEqual(b["st"], a["st"])
        self.assertLess(b["st"] - a["st"], 0.05)
        self.assertLess(abs(b["intensity"] - a["intensity"]), 0.08)
        self.assertEqual(b["cycle"], "boot")
        self.assertEqual(b["phase"], "stirring")
        self.assertGreaterEqual(b["overlay"], 0.85)
        self.assertIsNotNone(self.kiosk.neuron_overlay_state(b))

    def test_follow_holds_live_through_a_brief_idle_poll(self):
        follow = self.kiosk.SceneFollow()
        hot = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "kind": "chat", "busy": True, "gpu": {"utilization_pct": 80}},
            True,
        )
        idle = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "busy": False, "gpu": {"utilization_pct": 0}},
            True,
        )
        follow.tick(hot, 0.04, 1.0)
        held = follow.tick(idle, 0.04, 1.5)
        self.assertTrue(held["live"])
        later = follow.tick(idle, 0.04, 8.0)
        self.assertFalse(later["live"])
        self.assertIn(later["cycle"], ("halt", "idle"))

    def test_follow_reaches_hot_intensity_while_thinking(self):
        follow = self.kiosk.SceneFollow()
        hot = self.kiosk.scene_from_state(
            {
                "gpu_mode": "llm",
                "kind": "chat",
                "busy": True,
                "gpu": {"utilization_pct": 5},
            },
            True,
        )
        scene = None
        for step in range(40):
            scene = follow.tick(hot, 0.04, 1.0 + step * 0.04)
        self.assertEqual(scene["phase"], "thinking")
        self.assertGreater(scene["intensity"], 0.48)
        self.assertGreater(scene["weights"]["chat"], 0.8)

    def test_resume_on_idle_or_logout(self):
        resume = self.kiosk.should_resume_saver
        self.assertFalse(
            resume(
                now=10.0,
                last_input=9.0,
                idle_s=120.0,
                logout_idle_s=10.0,
                logged_in=False,
            )
        )
        self.assertTrue(
            resume(
                now=20.0,
                last_input=9.0,
                idle_s=120.0,
                logout_idle_s=10.0,
                logged_in=False,
            )
        )
        self.assertFalse(
            resume(
                now=11.0,
                last_input=10.5,
                idle_s=120.0,
                logout_idle_s=10.0,
                logged_in=False,
            )
        )
        self.assertFalse(
            resume(
                now=11.0,
                last_input=10.5,
                idle_s=120.0,
                logout_idle_s=10.0,
                logged_in=True,
            )
        )
        self.assertTrue(
            resume(
                now=140.0,
                last_input=10.5,
                idle_s=120.0,
                logout_idle_s=10.0,
                logged_in=True,
            )
        )

    def test_resume_on_boot_skips_idle_and_logout_wait(self):
        resume = self.kiosk.should_resume_saver
        wait = self.kiosk.idle_wait_s
        self.assertEqual(
            wait(idle_s=120.0, logout_idle_s=10.0, logged_in=False, boot=True),
            0.0,
        )
        self.assertEqual(
            wait(idle_s=120.0, logout_idle_s=10.0, logged_in=True, boot=True),
            0.0,
        )
        self.assertEqual(
            wait(idle_s=120.0, logout_idle_s=10.0, logged_in=False),
            10.0,
        )
        self.assertTrue(
            resume(
                now=10.0,
                last_input=10.0,
                idle_s=120.0,
                logout_idle_s=10.0,
                logged_in=False,
                boot=True,
            )
        )
        self.assertTrue(
            resume(
                now=10.0,
                last_input=9.9,
                idle_s=120.0,
                logout_idle_s=5.0,
                logged_in=True,
                boot=True,
            )
        )
        self.assertFalse(
            resume(
                now=10.0,
                last_input=10.0,
                idle_s=120.0,
                logout_idle_s=10.0,
                logged_in=False,
                boot=False,
            )
        )

    def test_saver_unit_starts_without_network_or_getty_wait(self):
        text = (
            Path(__file__).resolve().parents[1] / "deploy/arch/tabby-saver.service"
        ).read_text(encoding="utf-8")
        self.assertNotIn("network-online.target", text)
        self.assertNotIn("getty@", text)
        self.assertIn("plymouth-quit.service", text)
        self.assertIn("systemd-user-sessions.service", text)
        self.assertIn("KillMode=mixed", text)
        self.assertIn("TimeoutStopSec=15", text)
        self.assertIn("PAMName=login", text)
        hook = (
            Path(__file__).resolve().parents[1]
            / "deploy/arch/tabby-saver-x11-setup.sh"
        ).read_text(encoding="utf-8")
        conf = (
            Path(__file__).resolve().parents[1]
            / "deploy/arch/tabby-saver-lightdm.conf"
        ).read_text(encoding="utf-8")
        self.assertIn("xhost", hook)
        self.assertIn("display-setup-script=__TABBY_DIR__", conf)
        self.assertNotIn("pbptech", hook)
        self.assertNotIn("192.168.", hook)

    def test_follow_fades_neuron_overlay(self):
        follow = self.kiosk.SceneFollow()
        hot = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "kind": "chat", "busy": True},
            True,
        )
        idle = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "busy": False},
            True,
        )
        now = 10.0
        scene = follow.tick(hot, 0.04, now)
        for _step in range(80):
            now += 0.04
            scene = follow.tick(hot, 0.04, now)
        self.assertGreater(scene["overlay"], 0.9)
        after = now
        for _step in range(20):
            after += 0.04
            scene = follow.tick(idle, 0.04, after)
        self.assertEqual(scene["cycle"], "halt")
        self.assertEqual(scene["phase"], "settling")
        after += 6.0
        scene = follow.tick(idle, 0.04, after)
        for _step in range(90):
            after += 0.04
            scene = follow.tick(idle, 0.04, after)
        self.assertLess(scene["overlay"], 0.05)
        self.assertEqual(scene["cycle"], "idle")

    def test_login_from_ps_ignores_getty(self):
        self.assertFalse(self.kiosk.login_from_ps("agetty\nlogin\n"))
        self.assertTrue(self.kiosk.login_from_ps("agetty\nbash\n"))

    def test_loginctl_session_ttys_old_and_new(self):
        old = "2 1000 pbp seat0 tty1\n3 1000 pbp - -\n"
        self.assertEqual(self.kiosk.loginctl_session_ttys(old), ["tty1"])
        new = (
            " 1 1000 pbp -     759    manager -    no  -\n"
            "61 1000 pbp seat0 641993 user    tty8 yes 34min ago\n"
            "63 1000 pbp seat0 41283  user    tty2 no   -\n"
        )
        self.assertEqual(self.kiosk.loginctl_session_ttys(new), ["tty8", "tty2"])
        self.assertEqual(
            self.kiosk.who_session_ttys(
                "pbp      tty2         Sep 21 07:29\n"
                "pbp      sshd         2026-09-21 05:06 (192.168.1.139)\n"
            ),
            ["tty2"],
        )
        self.assertTrue(self.kiosk.is_virtual_console("tty2"))
        self.assertTrue(self.kiosk.is_virtual_console("/dev/tty12"))
        self.assertFalse(self.kiosk.is_virtual_console("pts/0"))
        self.assertFalse(self.kiosk.is_virtual_console("sshd"))

    def test_console_logged_in_any_local_vt(self):
        def output(cmd, **_kwargs):
            if cmd[:1] == ["loginctl"] or (cmd and cmd[0] == "loginctl"):
                return "63 1000 pbp seat0 41283  user    tty2 no   -\n"
            raise FileNotFoundError(cmd)

        with mock.patch.object(self.kiosk.subprocess, "check_output", side_effect=output):
            self.assertTrue(self.kiosk.console_logged_in("tty1", saver_tty="tty8"))

    def test_console_logged_in_ignores_saver_tty(self):
        def output(cmd, **_kwargs):
            if cmd and cmd[0] == "loginctl":
                return "61 1000 pbp seat0 641993 user    tty8 yes 34min ago\n"
            if cmd and cmd[0] == "who":
                return "pbp      tty8         Sep 21 06:58\n"
            if cmd and cmd[0] == "ps":
                return "agetty\n"
            raise FileNotFoundError(cmd)

        with mock.patch.object(self.kiosk.subprocess, "check_output", side_effect=output):
            self.assertFalse(self.kiosk.console_logged_in("tty1", saver_tty="tty8"))

    def test_console_logged_in_ps_other_vt(self):
        def output(cmd, **_kwargs):
            if cmd and cmd[0] == "ps" and "tty2" in cmd:
                return "bash\n"
            if cmd and cmd[0] == "ps":
                return "agetty\n"
            raise FileNotFoundError(cmd)

        with mock.patch.object(self.kiosk.subprocess, "check_output", side_effect=output):
            self.assertTrue(self.kiosk.console_logged_in("tty1", saver_tty="tty8"))

    def test_console_ttys_include_display_manager_vt(self):
        names = self.kiosk._console_ttys_to_check("tty1", "tty8")
        self.assertIn("tty1", names)
        self.assertIn("tty7", names)
        self.assertNotIn("tty8", names)

    def test_graphic_comm_detects_lightdm_and_xorg(self):
        is_g = self.kiosk.is_graphic_comm
        self.assertTrue(is_g("lightdm"))
        self.assertTrue(is_g("lightdm-gtk-gre"))
        self.assertTrue(is_g("Xorg"))
        self.assertTrue(is_g("gdm-x-session"))
        self.assertTrue(is_g("sddm-greeter"))
        self.assertFalse(is_g("agetty"))
        self.assertFalse(is_g("python"))
        self.assertFalse(is_g(""))

    def test_graphical_console_present_lightdm_proc(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            proc = root / "proc"
            (proc / "1").mkdir(parents=True)
            (proc / "1" / "comm").write_text("systemd\n", encoding="utf-8")
            (proc / "80").mkdir()
            (proc / "80" / "comm").write_text("lightdm\n", encoding="utf-8")
            missing = str(root / "missing")
            self.assertTrue(
                self.kiosk.graphical_console_present(
                    proc_dir=str(proc),
                    x11_dir=missing,
                )
            )
            (proc / "80" / "comm").write_text("bash\n", encoding="utf-8")
            self.assertFalse(
                self.kiosk.graphical_console_present(
                    proc_dir=str(proc),
                    x11_dir=missing,
                )
            )

    def test_graphical_console_present_x11_socket_not_idle_run_dir(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            x11 = root / "X11"
            x11.mkdir()
            (x11 / "X0").touch()
            missing_proc = str(root / "proc")
            self.assertTrue(
                self.kiosk.graphical_console_present(
                    proc_dir=missing_proc,
                    x11_dir=str(x11),
                )
            )
            (x11 / "X0").unlink()
            (root / "lightdm").mkdir()
            self.assertFalse(
                self.kiosk.graphical_console_present(
                    proc_dir=missing_proc,
                    x11_dir=str(x11),
                )
            )

    def test_restore_vt_leaves_lightdm_alone(self):
        restore = self.kiosk.restore_vt_after_field
        self.assertIsNone(
            restore(graphical=True, previous_nr=7, user_nr=1, saver_nr=8)
        )
        self.assertEqual(
            restore(graphical=False, previous_nr=7, user_nr=1, saver_nr=8),
            7,
        )
        self.assertEqual(
            restore(graphical=False, previous_nr=8, user_nr=1, saver_nr=8),
            1,
        )
        self.assertEqual(
            restore(graphical=False, previous_nr=1, user_nr=1, saver_nr=8),
            1,
        )

    def test_overlay_only_when_graphical_vt_is_foreground(self):
        wants = self.kiosk.console_wants_overlay
        self.assertFalse(
            wants(graphical=False, foreground_nr=1, graphical_vts={7})
        )
        self.assertFalse(
            wants(graphical=True, foreground_nr=1, graphical_vts={7})
        )
        self.assertTrue(
            wants(graphical=True, foreground_nr=7, graphical_vts={7})
        )
        self.assertFalse(
            wants(graphical=True, foreground_nr=1, graphical_vts=set())
        )
        self.assertTrue(
            wants(graphical=True, foreground_nr=7, graphical_vts=set())
        )
        vts = self.kiosk.graphical_session_vts
        self.assertEqual(
            vts("tty7     Xorg\ntty1     agetty\ntty7     lightdm\n"),
            {7},
        )

    def test_unpack_vt_active(self):
        self.assertEqual(self.kiosk.unpack_vt_active(b"\x07\x00\x00\x00\x00\x00"), 7)
        self.assertEqual(self.kiosk.unpack_vt_active(b"\x01\x00\x00\x00\x00\x00"), 1)

    def test_resume_graphical_uses_idle_timeout(self):
        resume = self.kiosk.should_resume_saver
        self.assertFalse(
            resume(
                now=10.0,
                last_input=10.0,
                idle_s=120.0,
                logout_idle_s=5.0,
                logged_in=False,
                boot=True,
                graphical=True,
            )
        )
        self.assertFalse(
            resume(
                now=100.0,
                last_input=10.0,
                idle_s=120.0,
                logout_idle_s=5.0,
                logged_in=False,
                graphical=True,
            )
        )
        self.assertTrue(
            resume(
                now=140.0,
                last_input=10.0,
                idle_s=120.0,
                logout_idle_s=5.0,
                logged_in=False,
                boot=True,
                graphical=True,
            )
        )

    def test_x11_overlay_env_from_socket(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            x11 = root / "X11"
            x11.mkdir()
            (x11 / "X0").touch()
            home = root / "home"
            home.mkdir()
            auth = home / ".Xauthority"
            auth.write_bytes(b"\0")
            with mock.patch.dict(os.environ, {}, clear=False):
                os.environ.pop("XAUTHORITY", None)
                env = self.kiosk.x11_overlay_env(x11_dir=str(x11), home=str(home))
                self.assertEqual(env["DISPLAY"], ":0")
                self.assertEqual(env["XAUTHORITY"], str(auth))
                auth.unlink()
                env = self.kiosk.x11_overlay_env(x11_dir=str(x11), home=str(home))
                self.assertEqual(env["DISPLAY"], ":0")
                self.assertNotIn("XAUTHORITY", env)
                self.assertIsNone(
                    self.kiosk.x11_overlay_env(
                        x11_dir=str(root / "missing"), home=str(home)
                    )
                )

    def test_tty_nr_and_evdev(self):
        self.assertEqual(self.kiosk.tty_nr("tty8"), 8)
        self.assertEqual(self.kiosk.tty_nr("/dev/tty1"), 1)
        self.assertTrue(self.kiosk.evdev_is_activity(self.kiosk.EV_KEY))
        self.assertTrue(self.kiosk.evdev_is_activity(self.kiosk.EV_REL))
        self.assertFalse(self.kiosk.evdev_is_activity(self.kiosk.EV_ABS))
        self.assertFalse(self.kiosk.evdev_is_activity(0))
        self.assertTrue(self.kiosk.evdev_keep_device("Logitech Wireless Mouse"))
        self.assertTrue(self.kiosk.evdev_keep_device("Logitech Wireless Keyboard PID:4023"))
        self.assertFalse(self.kiosk.evdev_keep_device("Mad Catz Saitek Pro Flight X-56 Rhino Stick"))
        self.assertFalse(self.kiosk.evdev_keep_device("Mad Catz Saitek Pro Flight X-56 Rhino Throttle"))
        self.assertFalse(self.kiosk.evdev_keep_device("HDA NVidia HDMI/DP,pcm=3"))

    def test_kiosk_key_dismisses_window_esc_quits(self):
        pygame = SimpleNamespace(
            QUIT=256,
            KEYDOWN=768,
            KEYUP=769,
            MOUSEMOTION=1024,
            K_ESCAPE=27,
            K_q=113,
        )
        key = SimpleNamespace(type=768, key=97)
        esc = SimpleNamespace(type=768, key=27)
        mouse = SimpleNamespace(type=1024, key=0)
        self.assertEqual(self.kiosk.is_dismiss_event(key, pygame, False), "dismiss")
        self.assertIsNone(self.kiosk.is_dismiss_event(mouse, pygame, False))
        self.assertEqual(self.kiosk.is_dismiss_event(esc, pygame, True), "quit")
        self.assertIsNone(self.kiosk.is_dismiss_event(key, pygame, True))

    def test_sigterm_sets_stop_flag_so_systemd_can_restart(self):
        import signal

        old_term = signal.getsignal(signal.SIGTERM)
        old_int = signal.getsignal(signal.SIGINT)
        self.kiosk._STOP.clear()
        try:
            self.kiosk.install_stop_signals()
            self.assertFalse(self.kiosk.stop_requested())
            self.kiosk.request_stop(signal.SIGTERM, None)
            self.assertTrue(self.kiosk.stop_requested())
        finally:
            signal.signal(signal.SIGTERM, old_term)
            signal.signal(signal.SIGINT, old_int)
            self.kiosk._STOP.clear()
        src = Path(__file__).resolve().parents[1] / "deploy/arch/tabby-saver.py"
        text = src.read_text(encoding="utf-8")
        self.assertIn("install_stop_signals()", text)
        self.assertIn("if stop_requested():", text)
        self.assertIn("_STOP.wait(0.25)", text)

    def test_field_input_peeks_mouse_only_when_idle_hud_hidden(self):
        pygame = SimpleNamespace(
            QUIT=256,
            KEYDOWN=768,
            KEYUP=769,
            MOUSEMOTION=1024,
            MOUSEBUTTONDOWN=1025,
            K_ESCAPE=27,
            K_q=113,
        )
        key = SimpleNamespace(type=768, key=97)
        mouse = SimpleNamespace(type=1024, key=0)
        click = SimpleNamespace(type=1025, key=0)
        action = self.kiosk.field_input_action
        self.assertEqual(
            action(mouse, pygame, False, idle_quiet=True, hud_alpha=1.0),
            "peek",
        )
        self.assertEqual(
            action(mouse, pygame, False, idle_quiet=True, hud_alpha=0.5),
            "peek",
        )
        self.assertEqual(
            action(mouse, pygame, False, idle_quiet=True, hud_alpha=0.0),
            "peek",
        )
        self.assertEqual(
            action(key, pygame, False, idle_quiet=True, hud_alpha=0.0),
            "dismiss",
        )
        self.assertEqual(
            action(click, pygame, False, idle_quiet=True, hud_alpha=0.0),
            "dismiss",
        )
        self.assertEqual(
            action(mouse, pygame, False, idle_quiet=True, hud_alpha=0.0, hud_hold_s=0),
            "dismiss",
        )

    def test_peek_grace_covers_one_second_of_motion(self):
        self.assertEqual(self.kiosk.apply_peek_grace(0.0, 10.0), 11.0)
        self.assertEqual(self.kiosk.apply_peek_grace(20.0, 10.0), 20.0)

    def test_kiosk_sdl_env_overrides_kmsdrm(self):
        with mock.patch.dict(
            os.environ,
            {"SDL_VIDEODRIVER": "kmsdrm", "DISPLAY": ":0", "WAYLAND_DISPLAY": "wayland-0"},
            clear=False,
        ):
            self.kiosk.prepare_kiosk_sdl_env()
            self.assertEqual(os.environ["SDL_VIDEODRIVER"], "dummy")
            self.assertEqual(os.environ["SDL_RENDER_DRIVER"], "software")
            self.assertNotIn("DISPLAY", os.environ)
            self.assertNotIn("WAYLAND_DISPLAY", os.environ)

    def test_overlay_sdl_env_uses_x11(self):
        with mock.patch.dict(
            os.environ,
            {"SDL_VIDEODRIVER": "dummy", "WAYLAND_DISPLAY": "wayland-0"},
            clear=False,
        ):
            self.kiosk.prepare_overlay_sdl_env(":0", "/tmp/xauth")
            self.assertEqual(os.environ["SDL_VIDEODRIVER"], "x11")
            self.assertEqual(os.environ["SDL_RENDER_DRIVER"], "software")
            self.assertEqual(os.environ["DISPLAY"], ":0")
            self.assertEqual(os.environ["XAUTHORITY"], "/tmp/xauth")
            self.assertNotIn("WAYLAND_DISPLAY", os.environ)

    def test_compose_size_caps_4k(self):
        self.assertEqual(self.kiosk.compose_size(3840, 2160), (1280, 720))
        self.assertEqual(self.kiosk.compose_size(1920, 1080), (1280, 720))
        self.assertEqual(self.kiosk.compose_size(1280, 720), (1280, 720))
        self.assertEqual(self.kiosk.compose_size(800, 480), (800, 480))
        self.assertEqual(self.kiosk.compose_size(3840, 2160, 8192), (3840, 2160))

    def test_high_quality_when_console_is_not_nvidia(self):
        with tempfile.TemporaryDirectory() as tmp:
            intel = Path(tmp) / "fb0"
            intel.mkdir()
            (intel / "name").write_text("i915drmfb\n", encoding="ascii")
            nvidia = Path(tmp) / "fb1"
            nvidia.mkdir()
            (nvidia / "name").write_text("nvidia-drmdrmfb\n", encoding="ascii")
            with mock.patch.dict(os.environ, {"TABBY_SAVER_QUALITY": "auto"}, clear=False):
                self.assertTrue(self.kiosk.saver_high_quality(fb_sys=str(intel)))
                self.assertFalse(self.kiosk.saver_high_quality(fb_sys=str(nvidia)))
                self.assertEqual(
                    self.kiosk.compose_max_edge(
                        high_quality=self.kiosk.saver_high_quality(fb_sys=str(intel))
                    ),
                    8192,
                )
            with mock.patch.dict(os.environ, {"TABBY_SAVER_QUALITY": "low"}, clear=False):
                self.assertFalse(self.kiosk.saver_high_quality(fb_sys=str(intel)))
            with mock.patch.dict(os.environ, {"TABBY_SAVER_QUALITY": "high"}, clear=False):
                self.assertTrue(self.kiosk.saver_high_quality(fb_sys=str(nvidia)))

    def test_drm_card_for_fb_matches_console_device(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            intel = root / "pci-intel"
            nvidia = root / "pci-nvidia"
            intel.mkdir()
            nvidia.mkdir()
            fb = root / "fb0"
            fb.mkdir()
            (fb / "device").symlink_to(intel)
            drm = root / "drm"
            (drm / "card0").mkdir(parents=True)
            (drm / "card1").mkdir()
            (drm / "card0" / "device").symlink_to(nvidia)
            (drm / "card1" / "device").symlink_to(intel)
            dri = root / "dri"
            dri.mkdir()
            (dri / "card0").write_text("", encoding="ascii")
            (dri / "card1").write_text("", encoding="ascii")
            self.assertEqual(
                self.kiosk.drm_card_for_fb(str(fb), str(drm), str(dri)),
                str(dri / "card1"),
            )

    def test_fb0_geometry_from_sysfs(self):
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            (base / "virtual_size").write_text("3840,2160\n")
            (base / "stride").write_text("15360\n")
            (base / "bits_per_pixel").write_text("32\n")
            self.assertEqual(
                self.kiosk.read_fb0_geometry(str(base)),
                (3840, 2160, 15360, 32),
            )

    def _fake_fb(self, mmap, width: int, height: int, stride: int):
        fb = self.kiosk.CpuFramebuffer.__new__(self.kiosk.CpuFramebuffer)
        fb.width, fb.height, fb.stride, fb.bpp = width, height, stride, 32
        fb.fd = -1
        fb.mem = mmap.mmap(-1, stride * height)
        fb.mem[:] = b"\xee" * (stride * height)
        fb.masks = self.kiosk.XRGB_MASKS
        fb._staging = fb._rows = None
        fb._pad_cleared = False
        fb.display_scale = False
        fb._vsync_ok = True
        fb._drm_state = None
        return fb

    def test_present_surface_scales_into_xrgb_fb_rows(self):
        try:
            import mmap

            import numpy as np
            import pygame
        except ImportError:
            self.skipTest("pygame/numpy")
        os.environ["SDL_VIDEODRIVER"] = "dummy"
        pygame.init()
        try:
            pygame.display.set_mode((1, 1))
            # (compose h, stride): 2 -> integer row repeat; 3 -> full scale path.
            for ch, stride in ((2, 32), (2, 48), (3, 48)):
                fb = self._fake_fb(mmap, 8, 4, stride)
                screen = pygame.Surface((4, ch), 0, 32, fb.masks)
                screen.fill((10, 20, 30))
                fb.present_surface(pygame, screen)
                rows = np.frombuffer(fb.mem, dtype=np.uint8).reshape(4, stride)
                # B, G, R in memory; the nearest upsample fills every pixel.
                self.assertEqual(list(rows[0, 0:3]), [30, 20, 10], (ch, stride))
                self.assertEqual(list(rows[3, 28:31]), [30, 20, 10], (ch, stride))
                # Row padding past the pixels is zeroed, not left as garbage.
                self.assertTrue((rows[:, 32:] == 0).all(), (ch, stride))
                screen.fill((1, 2, 3))
                fb.present_surface(pygame, screen)
                self.assertEqual(list(rows[0, 0:3]), [3, 2, 1], (ch, stride))
                self.assertEqual(list(rows[3, 28:31]), [3, 2, 1], (ch, stride))
                del rows
                fb.close()
                self.assertTrue(fb.mem.closed, (ch, stride))
        finally:
            pygame.quit()

    def test_present_surface_display_scale_writes_compose_window_only(self):
        try:
            import mmap

            import numpy as np
            import pygame
        except ImportError:
            self.skipTest("pygame/numpy")
        os.environ["SDL_VIDEODRIVER"] = "dummy"
        pygame.init()
        try:
            pygame.display.set_mode((1, 1))
            fb = self._fake_fb(mmap, 8, 4, 32)
            fb.display_scale = True
            screen = pygame.Surface((4, 2), 0, 32, fb.masks)
            screen.fill((10, 20, 30))
            fb.present_surface(pygame, screen)
            rows = np.frombuffer(fb.mem, dtype=np.uint8).reshape(4, 32)
            self.assertEqual(list(rows[0, 0:3]), [30, 20, 10])
            self.assertEqual(list(rows[1, 12:15]), [30, 20, 10])
            # Right of the compose window and rows below it stay untouched.
            self.assertEqual(list(rows[0, 16:19]), [0xEE, 0xEE, 0xEE])
            self.assertEqual(list(rows[2, 0:3]), [0xEE, 0xEE, 0xEE])
            del rows
            fb.close()
        finally:
            pygame.quit()

    def test_wait_vblank_skips_bad_fd(self):
        fb = self.kiosk.CpuFramebuffer.__new__(self.kiosk.CpuFramebuffer)
        fb.fd = -1
        fb._vsync_ok = True
        self.assertFalse(fb.wait_vblank())
        self.assertTrue(fb._vsync_ok)

    def test_display_scale_wanted_defaults_on(self):
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("TABBY_SAVER_DISPLAY_SCALE", None)
            self.assertTrue(self.kiosk.display_scale_wanted())
        with mock.patch.dict(os.environ, {"TABBY_SAVER_DISPLAY_SCALE": "0"}):
            self.assertFalse(self.kiosk.display_scale_wanted())

    def test_drm_scale_skips_when_already_1to1(self):
        self.assertIsNone(self.kiosk.try_drm_display_scale(1280, 720, 1280, 720))
        self.assertIsNone(self.kiosk.try_drm_display_scale(3840, 2160, 32, 18))

    def test_kiosk_does_not_allocate_cuda_or_gl(self):
        src = (
            Path(__file__).resolve().parents[1] / "deploy/arch/tabby-saver.py"
        ).read_text(encoding="utf-8")
        self.assertNotIn("CreateDumb", src)
        self.assertNotIn("cudaMalloc", src)
        self.assertNotIn("eglCreate", src)
        self.assertNotIn("SDL_VIDEODRIVER\"] = \"kmsdrm\"", src)
        self.assertIn("SDL_VIDEODRIVER\"] = \"dummy\"", src)

    def test_vt_control_paths_try_own_tty_before_root_only_consoles(self):
        self.assertEqual(
            self.kiosk.vt_control_paths("tty8"),
            ["/dev/tty8", "/dev/tty0", "/dev/console"],
        )
        self.assertEqual(
            self.kiosk.vt_control_paths("/dev/tty0"), ["/dev/tty0", "/dev/console"]
        )
        self.assertEqual(self.kiosk.vt_control_paths(""), ["/dev/tty0", "/dev/console"])

    def test_sleep_cache_key_quantises_slow_rotation(self):
        key = self.kiosk.sleep_cache_key
        q = self.kiosk._SLEEP_ANGLE_Q
        base = {
            "kind": "torus",
            "yaw": 100 * q,
            "pitch": 12 * q,
            "roll": 7 * q,
            "tint": (56, 84, 132),
            "size": 344,
        }
        self.assertEqual(key(base), key(dict(base, yaw=base["yaw"] + q * 0.4)))
        self.assertNotEqual(key(base), key(dict(base, yaw=base["yaw"] + q * 1.4)))
        self.assertNotEqual(key(base), key(dict(base, roll=base["roll"] + q * 1.4)))
        self.assertNotEqual(key(base), key(dict(base, kind="box")))
        self.assertNotEqual(key(base), key(dict(base, size=220)))
        self.assertLess(q, 0.008)

    def test_close_display_drops_cached_solids(self):
        kiosk = self.kiosk
        kiosk._SLEEP_CACHE[("sphere", 0, 0, (1, 2, 3), 160)] = b"\0" * 3
        kiosk._SLEEP_SURF_CACHE[(("sphere", 0, 0, (1, 2, 3), 160), 32)] = object()
        kiosk._HUD_LAYER_CACHE[(1, "12:00:00", (1, 2, 3))] = object()
        kiosk._FIELD_PAINT["cur"] = {"w": 8, "h": 8}
        kiosk._close_display(None, None)
        self.assertEqual(kiosk._SLEEP_CACHE, {})
        self.assertEqual(kiosk._SLEEP_SURF_CACHE, {})
        self.assertEqual(kiosk._HUD_LAYER_CACHE, {})
        self.assertEqual(kiosk._FIELD_PAINT, {})

    def test_sleep_fade_is_linear_and_shift_ramp_is_cached(self):
        kiosk = self.kiosk
        faded = kiosk._sleep_fade_rgb(bytes([200, 100, 0]), 0.5)
        self.assertEqual(list(faded), [100, 50, 0])
        self.assertEqual(kiosk._sleep_fade_rgb(bytes([9, 9, 9]), 1.0), bytes([9, 9, 9]))
        ramp = kiosk.PALETTES["chat"]
        first = kiosk._shift_ramp(ramp, 0.25)
        self.assertIs(kiosk._shift_ramp(ramp, 0.25 + 1e-5), first)
        self.assertIsNot(kiosk._shift_ramp(ramp, 0.26), first)
        self.assertEqual(first, [kiosk._shift_color(c, 0.25) for c in ramp])
        self.assertIs(kiosk._shift_ramp(ramp, 0.0), ramp)

    def test_watch_field_action_peeks_motion_when_hud_hidden(self):
        action = self.kiosk.watch_field_action
        self.assertEqual(action("motion", idle_quiet=True, hud_alpha=1.0), "peek")
        self.assertEqual(action("motion", idle_quiet=True, hud_alpha=0.0), "peek")
        self.assertEqual(action("key", idle_quiet=True, hud_alpha=0.0), "dismiss")
        self.assertIsNone(action("other"))

    def test_parse_args_idle_default_is_two_minutes(self):
        args = self.kiosk.parse_args([])
        self.assertEqual(args.idle, 120.0)
        self.assertEqual(args.logout_idle, 5.0)
        self.assertEqual(args.hud_idle, 300.0)
        self.assertEqual(args.poll, 1.0)
        self.assertEqual(args.fps, 60)
        self.assertEqual(args.width, 480)
        self.assertEqual(args.height, 270)
        args = self.kiosk.parse_args(
            ["--idle", "120", "--logout-idle", "10", "--user-tty", "tty1", "--saver-tty", "tty8"]
        )
        self.assertEqual(args.idle, 120.0)
        self.assertEqual(args.logout_idle, 10.0)
        self.assertEqual(args.user_tty, "tty1")
        self.assertEqual(args.saver_tty, "tty8")

    def test_draw_field_reuses_xrgb_surface(self):
        try:
            import pygame
        except ImportError:
            self.skipTest("pygame")
        os.environ["SDL_VIDEODRIVER"] = "dummy"
        pygame.init()
        try:
            pygame.display.set_mode((1, 1))
            idle = self.kiosk.scene_from_state(
                {"gpu_mode": "llm", "profile": "qwen", "busy": False},
                True,
            )
            first = self.kiosk.draw_field(64, 36, idle)
            second = self.kiosk.draw_field(64, 36, idle)
            self.assertEqual(first.get_size(), (64, 36))
            self.assertIs(first, second)
        finally:
            self.kiosk._clear_field_paint()
            pygame.quit()

    def test_paint_fps_idles_higher_than_live(self):
        fps = self.kiosk.paint_fps
        self.assertEqual(fps(24, live=False), 24)
        self.assertEqual(fps(24, live=True), 8)
        self.assertEqual(fps(30, live=False), 30)
        self.assertEqual(fps(30, live=True), self.kiosk.BUSY_FPS)
        self.assertEqual(fps(60, live=False), self.kiosk.IDLE_FPS_SOFT)
        self.assertEqual(fps(60, live=False, present_cheap=True), 60)
        self.assertEqual(fps(60, live=True, present_cheap=True), self.kiosk.BUSY_FPS)
        self.assertLess(fps(24, live=True), fps(24, live=False))
        self.assertEqual(fps(8, live=False), 8)
        self.assertEqual(fps(8, live=True), 8)

    def test_field_paint_size_fills_compose_when_idle(self):
        size = self.kiosk.field_paint_size
        self.assertEqual(size(480, 270, live=True, compose=(1280, 720)), (480, 270))
        self.assertEqual(size(480, 270, live=False, compose=(1280, 720)), (1280, 720))
        self.assertEqual(size(480, 270, live=False), (480, 270))
        self.assertEqual(size(960, 540, live=False, compose=(800, 480)), (960, 540))
        self.assertEqual(
            size(1280, 720, live=False, compose=(3840, 2160), idle_max_edge=1920),
            (1920, 1080),
        )

    def test_scene_is_live_follows_overlay(self):
        idle = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "profile": "qwen", "busy": False},
            True,
        )
        hot = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "kind": "chat", "busy": True, "profile": "qwen"},
            True,
        )
        self.assertFalse(self.kiosk.scene_is_live(idle))
        self.assertTrue(self.kiosk.scene_is_live(hot))
        idle["overlay"] = 0.2
        self.assertTrue(self.kiosk.scene_is_live(idle))
        self.assertFalse(self.kiosk.scene_is_live(None))

    def test_apply_paint_priority_skips_unchanged(self):
        with mock.patch.object(self.kiosk.os, "sched_setscheduler") as set_sched:
            self.assertTrue(self.kiosk.apply_paint_priority(True, None))
            self.assertTrue(self.kiosk.apply_paint_priority(True, True))
            self.assertFalse(self.kiosk.apply_paint_priority(False, True))
            self.assertEqual(set_sched.call_count, 2)
            policies = [call.args[1] for call in set_sched.call_args_list]
            self.assertEqual(policies[0], self.kiosk.os.SCHED_BATCH)
            self.assertEqual(policies[1], self.kiosk.os.SCHED_OTHER)

    def test_hud_omits_zeros_when_gpu_cache_miss(self):
        hot = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "kind": "chat", "busy": True, "profile": "qwen"},
            True,
        )
        self.assertFalse(hot["has_gpu"])
        screen = _FakeScreen()
        self.kiosk.draw_hud(screen, _FakeFont(), _FakeFont(), hot)
        text = " ".join(str(item) for item in screen.blits)
        self.assertNotIn("GPU 0%", text)
        self.assertNotIn("VRAM 0%", text)
        self.assertNotIn("CPU 0%", text)
        self.assertNotIn("RAM 0%", text)
        self.assertIn("Thinking", text)

    def test_hud_type_is_large_with_a_halo(self):
        large, small, info = self.kiosk.hud_font_sizes(1080)
        self.assertGreaterEqual(large, 60)
        self.assertGreaterEqual(small, 26)
        self.assertGreaterEqual(info, 20)
        self.assertGreater(large, small)
        self.assertGreater(small, info)
        halo = self.kiosk.hud_halo_offsets()
        self.assertGreaterEqual(len(halo), 8)
        self.assertNotIn((0, 0), halo)
        self.assertEqual(self.kiosk.HUD_HALO_RADIUS, 1)
        self.assertTrue(all(max(abs(dx), abs(dy)) <= 1 for dx, dy in halo))
        hot = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "kind": "chat", "busy": True, "profile": "qwen"},
            True,
        )
        screen = _FakeScreen()
        self.kiosk.draw_hud(screen, _FakeFont(), _FakeFont(), hot)
        phase_blits = sum(1 for item in screen.blits if item and item[0] == "Thinking")
        self.assertGreaterEqual(phase_blits, 9)

    def test_hud_shows_image_file_and_what(self):
        scene = self.kiosk.scene_from_state(
            {
                "gpu_mode": "comfy",
                "kind": "image",
                "busy": True,
                "image_file": "images/logo.png",
                "image_what": "a cafe logo",
                "image_n": 1,
                "image_of": 2,
            },
            True,
        )
        screen = _FakeScreen()
        self.kiosk.draw_hud(screen, _FakeFont(), _FakeFont(), scene)
        text = " ".join(str(item) for item in screen.blits)
        self.assertIn("images/logo.png", text)
        self.assertIn("a cafe logo", text)
        self.assertIn("1/2", text)

    def test_hud_shows_chat_prompt(self):
        scene = self.kiosk.scene_from_state(
            {
                "gpu_mode": "llm",
                "kind": "chat",
                "busy": True,
                "profile": "qwen",
                "stage": "decode",
                "image_what": "explain the occupancy queue",
            },
            True,
        )
        screen = _FakeScreen()
        self.kiosk.draw_hud(screen, _FakeFont(), _FakeFont(), scene)
        text = " ".join(str(item) for item in screen.blits)
        self.assertIn("explain the occupancy queue", text)
        self.assertIn("Thinking", text)

    def test_hud_hides_leftover_prompt_when_idle(self):
        scene = self.kiosk.scene_from_state(
            {
                "gpu_mode": "llama",
                "kind": "code",
                "busy": False,
                "profile": "qwen4-bart",
                "stage": "idle",
                "image_file": "clip.mp4",
                "image_what": "a short cinematic clip of leftover irc",
            },
            True,
        )
        screen = _FakeScreen()
        self.kiosk.draw_hud(screen, _FakeFont(), _FakeFont(), scene)
        text = " ".join(str(item) for item in screen.blits)
        self.assertNotIn("clip.mp4", text)
        self.assertNotIn("leftover irc", text)

    def test_hud_wraps_long_task(self):
        class WideFont(_FakeFont):
            def size(self, text: str) -> tuple[int, int]:
                return (len(text) * 20, 16)

        lines = self.kiosk._hud_wrap(
            WideFont(),
            "one two three four five six seven eight nine ten",
            80,
            4,
        )
        self.assertGreaterEqual(len(lines), 2)
        self.assertLessEqual(len(lines), 4)

    def test_hud_restarting_shows_clock_and_api_down(self):
        scene = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "profile": "qwen", "busy": True},
            False,
            unit_state="inactive",
        )
        scene["runtime"] = "0:08"
        screen = _FakeScreen()
        self.kiosk.draw_hud(screen, _FakeFont(), _FakeFont(), scene)
        text = " ".join(str(item) for item in screen.blits)
        self.assertIn("Restarting API", text)
        self.assertIn("0:08", text)
        self.assertIn("API down", text)
        self.assertIn("stopped", text)
        self.assertIn("Status", text)
        self.assertIn("qwen", text)
        self.assertNotIn("Is Stopped", text)

    def test_hud_shows_waiters_and_toks(self):
        scene = self.kiosk.scene_from_state(
            {
                "gpu_mode": "llm",
                "kind": "chat",
                "busy": True,
                "profile": "qwen",
                "stage": "decode",
                "tokens": 1842,
                "waiters": 2,
            },
            True,
        )
        scene["token_rate"] = 12.0
        screen = _FakeScreen()
        self.kiosk.draw_hud(screen, _FakeFont(), _FakeFont(), scene)
        text = " ".join(str(item) for item in screen.blits)
        self.assertIn("1842 tok", text)
        self.assertIn("12/s", text)
        self.assertIn("2 waiting", text)

    def test_tok_line_shows_run_total_and_step(self):
        self.assertEqual(self.kiosk.tok_hud_line(1842, 1842, 12.0), "1842 tok   12/s")
        self.assertEqual(
            self.kiosk.tok_hud_line(1962, 120, 42.0),
            "1962 tok   42/s   step 120",
        )
        self.assertEqual(
            self.kiosk.tok_hud_line(1962, 120, 42.0, 31.0),
            "1962 tok   42/s   avg 31/s   step 120",
        )
        self.assertEqual(self.kiosk.fmt_run_clock(84, 8), "1:24  step 0:08")
        self.assertEqual(self.kiosk.fmt_run_clock(8, 8), "0:08")
        self.assertEqual(
            self.kiosk.fmt_run_clock(84, 8, 20, 3),
            "1:24  think 0:20  step 0:08  3 steps",
        )
        self.assertEqual(self.kiosk.fmt_run_clock(8, 8, 8, 1), "0:08  1 step")

    def test_hud_shows_typical_switch(self):
        scene = self.kiosk.scene_from_state(
            {
                "gpu_mode": "llm",
                "profile": "qwen",
                "busy": True,
                "switching": True,
                "stage": "switch",
                "switch_target": "llm",
                "typical_s": 66,
                "elapsed_s": 42,
            },
            True,
        )
        scene["runtime"] = "0:42"
        screen = _FakeScreen()
        self.kiosk.draw_hud(screen, _FakeFont(), _FakeFont(), scene)
        text = " ".join(str(item) for item in screen.blits)
        self.assertIn("Loading LLM", text)
        self.assertIn("0:42", text)
        self.assertIn("~1:06 typical", text)

    def test_idle_times_follow_live_switch_times_file(self):
        import json
        import os
        import tempfile

        kiosk = self.kiosk
        with tempfile.TemporaryDirectory() as raw:
            path = Path(raw) / "switch_times.json"
            path.write_text(json.dumps({"qwen": {"ready_s": 66}}), encoding="utf-8")
            kiosk._IDLE_TIMES = None
            kiosk._IDLE_TIMES_STAMP = None
            kiosk._IDLE_TIMES_CHECKED = 0.0
            try:
                first = kiosk.load_idle_times(path, now=100.0)
                self.assertEqual(first["qwen"]["ready_s"], 66)
                # A live load blended a new typical into the file.
                path.write_text(json.dumps({"qwen": {"ready_s": 70.5}}), encoding="utf-8")
                os.utime(path, ns=(path.stat().st_atime_ns, path.stat().st_mtime_ns + 2_000_000_000))
                # Within the recheck window the cached copy is served.
                self.assertEqual(kiosk.load_idle_times(path, now=101.0)["qwen"]["ready_s"], 66)
                # After it, the change is picked up without a saver restart.
                self.assertEqual(kiosk.load_idle_times(path, now=110.0)["qwen"]["ready_s"], 70.5)
                # Live loads write the untracked overlay next to it; it wins.
                local = path.with_name("switch_times.local.json")
                local.write_text(json.dumps({"qwen": {"ready_s": 68.2}}), encoding="utf-8")
                merged = kiosk.load_idle_times(path, now=120.0)
                self.assertEqual(merged["qwen"]["ready_s"], 68.2)
                self.assertIn("qwen warm switch ~68s", kiosk.idle_fact_lines(merged, 5.0))
            finally:
                kiosk._IDLE_TIMES = None
                kiosk._IDLE_TIMES_STAMP = None
                kiosk._IDLE_TIMES_CHECKED = 0.0

    def test_idle_facts_from_switch_times(self):
        facts = self.kiosk.idle_fact_lines(
            {
                "gpu": "RTX 4070 Ti 12 GB",
                "qwen": {"ready_s": 66},
                "comfy": {"flux_s": 202, "qwen_image_s": 230},
            },
            125.0,
        )
        self.assertIn("this box is a RTX 4070 Ti 12 GB", facts)
        self.assertIn("qwen warm switch ~66s", facts)
        self.assertIn("flux first picture ~3 min", facts)
        self.assertIn("asleep  2m", facts)
        llama_facts = self.kiosk.idle_fact_lines(
            {"gpu": "RTX 4070 Ti 12 GB"},
            5.0,
            profile="biggguf",
            mode="llama",
        )
        self.assertTrue(any("llama.cpp" in item for item in llama_facts))
        self.assertTrue(any("cpu offload" in item for item in llama_facts))
        self.assertEqual(
            self.kiosk.pick_idle_fact(["a", "b", "c"], 0.0),
            "a",
        )
        self.assertEqual(self.kiosk.pick_idle_fact(["a", "b", "c"], 45.0), "b")

    def test_idle_tod_hue_dusk_is_warm(self):
        self.assertLess(self.kiosk.idle_tod_hue(18.5), 0.0)
        self.assertGreater(self.kiosk.idle_tod_hue(1.0), 0.0)
        self.assertEqual(self.kiosk.idle_tod_hue(12.0), 0.0)

    def test_follow_idle_hue_changes_every_five_minutes(self):
        follow = self.kiosk.SceneFollow()
        idle = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "busy": False, "profile": "qwen"},
            True,
        )
        first = follow.tick(idle, 0.04, 10.0)
        later = follow.tick(idle, 0.04, 22.0)
        self.assertAlmostEqual(first["idle_hue"], later["idle_hue"], places=6)
        changed = follow.tick(idle, 0.04, 10.0 + 301.0)
        self.assertGreater(abs(changed["idle_hue"] - first["idle_hue"]), 0.01)

    def test_follow_prefers_occupancy_elapsed(self):
        follow = self.kiosk.SceneFollow()
        hot = self.kiosk.scene_from_state(
            {
                "gpu_mode": "llm",
                "kind": "chat",
                "busy": True,
                "elapsed_s": 40,
            },
            True,
        )
        scene = follow.tick(hot, 0.04, 10.0)
        for _step in range(40):
            scene = follow.tick(hot, 0.04, 10.0 + 0.04 * (_step + 1))
        self.assertEqual(scene["phase"], "thinking")
        self.assertTrue(str(scene["runtime"]).startswith("0:40"))

    def test_follow_keeps_run_clock_across_tool_steps(self):
        follow = self.kiosk.SceneFollow()
        think = self.kiosk.scene_from_state(
            {
                "gpu_mode": "llm",
                "kind": "chat",
                "busy": True,
                "stage": "decode",
                "tokens": 40,
            },
            True,
        )
        now = 10.0
        scene = follow.tick(think, 0.04, now)
        while scene["phase"] != "thinking":
            now += 0.04
            scene = follow.tick(think, 0.04, now)
            self.assertLess(now, 20.0)
        think_t0 = now
        while now - think_t0 < 1.6:
            now += 0.04
            scene = follow.tick(think, 0.04, now)
        tools = self.kiosk.scene_from_state(
            {
                "gpu_mode": "llm",
                "kind": "chat",
                "busy": True,
                "stage": "tool",
                "tokens": 0,
                "run_tokens": 40,
            },
            True,
        )
        scene = follow.tick(tools, 0.04, now + 0.04)
        self.assertEqual(scene["phase"], "using tools")
        self.assertGreaterEqual(scene["runtime_s"], 1.5)
        self.assertNotIn("step", scene["runtime"].split("  ")[0])
        self.assertRegex(scene["runtime"], r"^\d+:\d{2}")
        think2 = self.kiosk.scene_from_state(
            {
                "gpu_mode": "llm",
                "kind": "chat",
                "busy": True,
                "stage": "decode",
                "tokens": 12,
                "run_tokens": 52,
            },
            True,
        )
        later = now + 2.0
        scene = follow.tick(think2, 0.04, later)
        for _step in range(40):
            later += 0.04
            scene = follow.tick(think2, 0.04, later)
        self.assertEqual(scene["phase"], "thinking")
        self.assertGreaterEqual(scene["runtime_s"], 3.0)
        self.assertIn("step", scene["runtime"])
        self.assertGreaterEqual(scene["run_tokens"], 52)

    def test_follow_keeps_full_run_across_long_tool_gap(self):
        follow = self.kiosk.SceneFollow()
        think = self.kiosk.scene_from_state(
            {
                "gpu_mode": "llm",
                "kind": "code",
                "busy": True,
                "stage": "decode",
                "tokens": 40,
                "run_tokens": 40,
                "steps": 1,
                "run_elapsed_s": 20,
                "run_open": True,
                "elapsed_s": 20,
            },
            True,
        )
        now = 10.0
        scene = follow.tick(think, 0.04, now)
        while scene["phase"] != "thinking":
            now += 0.04
            scene = follow.tick(think, 0.04, now)
            self.assertLess(now, 20.0)
        idle = self.kiosk.scene_from_state(
            {
                "gpu_mode": "llm",
                "busy": False,
                "profile": "qwen",
                "steps": 1,
                "run_tokens": 40,
                "run_elapsed_s": 40,
                "run_open": True,
            },
            True,
        )
        for _step in range(500):
            now += 0.04
            scene = follow.tick(idle, 0.04, now)
        think2 = self.kiosk.scene_from_state(
            {
                "gpu_mode": "llm",
                "kind": "code",
                "busy": True,
                "stage": "decode",
                "tokens": 12,
                "run_tokens": 52,
                "steps": 2,
                "run_elapsed_s": 43,
                "step_elapsed_s": 2,
                "avg_tok_s": 1.2,
                "run_open": True,
                "elapsed_s": 2,
            },
            True,
        )
        for _step in range(80):
            now += 0.04
            scene = follow.tick(think2, 0.04, now)
        self.assertEqual(scene["phase"], "thinking")
        self.assertGreaterEqual(scene["runtime_s"], 40.0)
        self.assertIn("2 steps", scene["runtime"])
        self.assertGreaterEqual(scene["run_tokens"], 52)
        self.assertGreaterEqual(scene["avg_tok_s"], 1.0)

    def test_follow_snaps_to_down_when_api_drops(self):
        follow = self.kiosk.SceneFollow()
        hot = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "kind": "chat", "busy": True},
            True,
        )
        follow.tick(hot, 0.04, 1.0)
        gone = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "kind": "chat", "busy": True, "profile": "qwen"},
            False,
        )
        scene = follow.tick(gone, 0.04, 1.5)
        self.assertEqual(scene["phase"], "restarting api")
        self.assertEqual(scene["palette"], "down")
        self.assertEqual(scene["weights"]["down"], 1.0)

    def test_follow_restart_clock_advances_despite_stale_elapsed(self):
        follow = self.kiosk.SceneFollow()
        gone = self.kiosk.scene_from_state(
            {
                "gpu_mode": "llm",
                "busy": True,
                "profile": "qwen",
                "elapsed_s": 1,
                "typical_s": 75,
            },
            False,
        )
        self.assertEqual(gone["elapsed_s"], 0)
        now = 10.0
        scene = follow.tick(gone, 0.04, now)
        waiting = self.kiosk.scene_from_state(None, False)
        for _step in range(80):
            now += 0.04
            # Phase may flip waiting/restarting; the clock must keep moving.
            target = waiting if _step % 11 == 0 else gone
            scene = follow.tick(target, 0.04, now)
        self.assertIn(scene["phase"], {"restarting api", "waiting for api"})
        self.assertGreaterEqual(scene["runtime_s"], 3.0)
        self.assertEqual(scene["runtime"], "0:03")
        self.assertNotEqual(scene["runtime"], "0:01")

    def test_follow_runtime_advances_on_a_task(self):
        follow = self.kiosk.SceneFollow()
        hot = self.kiosk.scene_from_state(
            {"gpu_mode": "llm", "kind": "chat", "busy": True},
            True,
        )
        now = 10.0
        scene = follow.tick(hot, 0.04, now)
        for _step in range(50):
            now += 0.04
            scene = follow.tick(hot, 0.04, now)
        self.assertEqual(scene["phase"], "thinking")
        self.assertGreater(scene["runtime_s"], 0.4)
        self.assertRegex(scene["runtime"], r"^\d+:\d{2}")

    def test_fmt_runtime(self):
        self.assertEqual(self.kiosk._fmt_runtime(0), "0:00")
        self.assertEqual(self.kiosk._fmt_runtime(75), "1:15")
        self.assertEqual(self.kiosk._fmt_runtime(3661), "1:01:01")

    def test_decode_token_ticks_raise_fire(self):
        quiet = self.kiosk.scene_from_state(
            {
                "gpu_mode": "llm",
                "kind": "chat",
                "busy": True,
                "stage": "decode",
                "tokens": 0,
            },
            True,
        )
        quiet["st"] = 1.0
        quiet["token_rate"] = 0.0
        quiet["tokens"] = 0
        quiet["stage"] = "decode"
        loud = dict(quiet)
        loud["tokens"] = 48
        loud["token_rate"] = 24.0
        a = self.kiosk.neuron_overlay_state(quiet)
        b = self.kiosk.neuron_overlay_state(loud)
        assert a is not None and b is not None
        self.assertGreater(sum(b["fires"]), sum(a["fires"]))

    def test_image_restore_is_loading_llm(self):
        scene = self.kiosk.scene_from_state(
            {
                "gpu_mode": "comfy",
                "kind": "image",
                "busy": True,
                "switching": True,
                "stage": "switch",
                "switch_target": "llm",
            },
            True,
        )
        self.assertEqual(scene["phase"], "loading llm")
        self.assertEqual(scene["palette"], "switch")


class SaverComposeTests(unittest.TestCase):
    def test_decode_snapshot_wins_for_chat(self):
        weather = saver._compose_weather(
            switching=False,
            restarting=False,
            queue={"busy": True, "kind": "chat", "waiters": 1, "elapsed_s": 4},
            decode={"tokens": 20, "stage": "decode"},
            job=None,
            flights=[],
        )
        self.assertEqual(weather["stage"], "decode")
        self.assertEqual(weather["tokens"], 20)
        self.assertEqual(weather["run_tokens"], 20)
        self.assertEqual(weather["waiters"], 1)
        self.assertEqual(weather["elapsed_s"], 4)

    def test_decode_prefill_without_occupancy_is_still_thinking(self):
        weather = saver._compose_weather(
            switching=False,
            restarting=False,
            queue={"busy": False, "kind": None},
            decode={"tokens": 0, "stage": "prefill"},
            job=None,
            flights=[],
        )
        self.assertEqual(weather["stage"], "prefill")
        self.assertEqual(weather["kind"], "chat")

    def test_flight_chars_when_decode_idle(self):
        flight = SimpleNamespace(
            done=False, assembled="hello world", reasoning="", kind="chat", steps=[]
        )
        weather = saver._compose_weather(
            switching=False,
            restarting=False,
            queue={"busy": True, "kind": "chat"},
            decode={"tokens": 0, "stage": "idle"},
            job=None,
            flights=[flight],
        )
        self.assertEqual(weather["stage"], "decode")
        self.assertEqual(weather["tokens"], len("hello world"))
        self.assertEqual(weather["image_what"], "")

    def test_chat_prompt_from_queue_and_flight(self):
        from_queue = saver._compose_weather(
            switching=False,
            restarting=False,
            queue={"busy": True, "kind": "chat", "prompt": "explain the occupancy queue"},
            decode={"tokens": 4, "stage": "decode"},
            job=None,
            flights=[],
        )
        self.assertEqual(from_queue["image_what"], "explain the occupancy queue")
        flight = SimpleNamespace(
            done=False,
            assembled="x",
            reasoning="",
            kind="chat",
            steps=[],
            prompt="rewrite the screensaver hud",
        )
        from_flight = saver._compose_weather(
            switching=False,
            restarting=False,
            queue={"busy": True, "kind": "code"},
            decode={"tokens": 0, "stage": "idle"},
            job=None,
            flights=[flight],
        )
        self.assertEqual(from_flight["image_what"], "rewrite the screensaver hud")

    def test_tool_step_without_result(self):
        flight = SimpleNamespace(
            done=False,
            assembled="x",
            reasoning="",
            kind="code",
            steps=[{"type": "tool", "name": "Read"}],
        )
        weather = saver._compose_weather(
            switching=False,
            restarting=False,
            queue={"busy": True, "kind": "code"},
            decode={"tokens": 0, "stage": "idle"},
            job=None,
            flights=[flight],
        )
        self.assertEqual(weather["stage"], "tool")
        self.assertEqual(weather["tokens"], 1)

    def test_image_job_progress(self):
        item = SimpleNamespace(prompt="qwen-image: a cafe logo", output_path="images/logo.png")
        job = SimpleNamespace(
            status="running",
            phase="generating",
            count=3,
            current_index=1,
            items=[item, item, item],
        )
        weather = saver._compose_weather(
            switching=False,
            restarting=False,
            queue={"busy": True, "kind": "image"},
            decode={"tokens": 0, "stage": "idle"},
            job=job,
            flights=[],
        )
        self.assertEqual(weather["stage"], "image")
        self.assertEqual(weather["image_n"], 2)
        self.assertEqual(weather["image_of"], 3)
        self.assertEqual(weather["image_file"], "images/logo.png")
        self.assertEqual(weather["image_what"], "qwen-image: a cafe logo")

    def test_idle_coding_job_hides_leftover_prompt(self):
        item = SimpleNamespace(
            prompt="a short cinematic clip of leftover irc",
            output_path="videos/clip.mp4",
        )
        job = SimpleNamespace(
            status="coding",
            phase="writing_code",
            count=1,
            current_index=0,
            items=[item],
        )
        weather = saver._compose_weather(
            switching=False,
            restarting=False,
            queue={"busy": False, "kind": None},
            decode={"tokens": 0, "stage": "idle"},
            job=job,
            flights=[],
        )
        self.assertEqual(weather["stage"], "idle")
        self.assertIsNone(weather["kind"])
        self.assertIsNone(weather["image_n"])
        self.assertEqual(weather["image_file"], "")
        self.assertEqual(weather["image_what"], "")

    def test_live_coding_job_keeps_prompt(self):
        item = SimpleNamespace(
            prompt="a short cinematic clip of a harbor",
            output_path="videos/clip.mp4",
        )
        job = SimpleNamespace(
            status="coding",
            phase="writing_code",
            count=1,
            current_index=0,
            items=[item],
        )
        weather = saver._compose_weather(
            switching=False,
            restarting=False,
            queue={"busy": True, "kind": "code"},
            decode={"tokens": 8, "stage": "decode"},
            job=job,
            flights=[],
        )
        self.assertEqual(weather["stage"], "decode")
        self.assertEqual(weather["kind"], "code")
        self.assertEqual(weather["image_file"], "clip.mp4")
        self.assertEqual(weather["image_what"], "a short cinematic clip of a harbor")


class LiveDecodeTests(unittest.TestCase):
    def setUp(self):
        live_decode.reset_for_tests()

    def tearDown(self):
        live_decode.reset_for_tests()

    def test_prefill_then_decode_then_clear(self):
        live_decode.note_prefill("a")
        self.assertEqual(live_decode.snapshot()["stage"], "prefill")
        live_decode.note_decode("a", 7)
        snap = live_decode.snapshot()
        self.assertEqual(snap["busy"], True)
        self.assertEqual(snap["tokens"], 7)
        self.assertEqual(snap["run_tokens"], 7)
        self.assertEqual(snap["stage"], "decode")
        self.assertEqual(snap["steps"], 1)
        self.assertTrue(snap["run_open"])
        live_decode.clear("b")
        self.assertEqual(live_decode.snapshot()["tokens"], 7)
        live_decode.clear("a")
        self.assertEqual(live_decode.snapshot()["stage"], "idle")
        self.assertEqual(live_decode.snapshot()["tokens"], 0)

    def test_live_decode_run_tokens_span_tool_steps(self):
        live_decode.reset_for_tests()
        live_decode.note_prefill("a")
        live_decode.note_decode("a", 40)
        live_decode.clear("a")
        live_decode.note_prefill("b")
        self.assertEqual(live_decode.snapshot()["tokens"], 0)
        self.assertEqual(live_decode.snapshot()["run_tokens"], 40)
        live_decode.note_decode("b", 15)
        self.assertEqual(live_decode.snapshot()["tokens"], 15)
        self.assertEqual(live_decode.snapshot()["run_tokens"], 55)
        self.assertEqual(live_decode.snapshot()["steps"], 2)
        live_decode.reset_for_tests()

    def test_tool_followup_keeps_run_across_long_gap(self):
        live_decode.reset_for_tests()
        live_decode.note_chat_turn({"messages": [{"role": "user", "content": "fix it"}]})
        live_decode.note_prefill("a")
        live_decode.note_decode("a", 40)
        live_decode.clear("a")
        started = live_decode.snapshot()["run_elapsed_s"]
        live_decode._last_active = time.monotonic() - 30.0
        live_decode.note_chat_turn(
            {
                "messages": [
                    {"role": "user", "content": "fix it"},
                    {"role": "assistant", "content": "", "tool_calls": [{"id": "1"}]},
                    {"role": "tool", "content": "ok"},
                ]
            }
        )
        live_decode.note_prefill("b")
        snap = live_decode.snapshot()
        self.assertEqual(snap["tokens"], 0)
        self.assertEqual(snap["run_tokens"], 40)
        self.assertEqual(snap["steps"], 2)
        self.assertTrue(snap["run_open"])
        self.assertGreaterEqual(snap["run_elapsed_s"], started)
        live_decode.note_decode("b", 15)
        self.assertEqual(live_decode.snapshot()["run_tokens"], 55)
        live_decode.reset_for_tests()

    def test_new_user_turn_starts_a_fresh_run(self):
        live_decode.reset_for_tests()
        live_decode.note_chat_turn({"messages": [{"role": "user", "content": "one"}]})
        live_decode.note_prefill("a")
        live_decode.note_decode("a", 12)
        live_decode.clear("a")
        live_decode.note_chat_turn({"messages": [{"role": "user", "content": "two"}]})
        live_decode.note_prefill("b")
        snap = live_decode.snapshot()
        self.assertEqual(snap["run_tokens"], 0)
        self.assertEqual(snap["steps"], 1)
        live_decode.reset_for_tests()

    def test_classify_side_generate_does_not_reset_run(self):
        live_decode.reset_for_tests()
        live_decode.note_chat_turn({"messages": [{"role": "user", "content": "build"}]})
        live_decode.note_prefill("a")
        live_decode.note_decode("a", 9)
        live_decode.clear("a")
        live_decode.note_chat_turn(
            {
                "json_schema": {"type": "object"},
                "messages": [
                    {"role": "system", "content": "plan"},
                    {"role": "user", "content": "build"},
                ],
            }
        )
        live_decode.note_prefill("classify")
        live_decode.clear("classify")
        snap = live_decode.snapshot()
        self.assertEqual(snap["run_tokens"], 9)
        self.assertEqual(snap["steps"], 1)
        live_decode.reset_for_tests()

    def test_generate_post_paths(self):
        self.assertTrue(live_decode.is_generate_post("POST", "/v1/chat/completions"))
        self.assertTrue(live_decode.is_generate_post("POST", "/v1/completions"))
        self.assertTrue(live_decode.is_generate_post("POST", "/v1/ui/chat"))
        self.assertFalse(live_decode.is_generate_post("GET", "/v1/chat/completions"))
        self.assertFalse(live_decode.is_generate_post("POST", "/v1/ui/saver/state"))
        self.assertFalse(live_decode.is_generate_post("POST", "/v1/models"))

    def test_http_hold_shows_prefill_before_generate(self):
        live_decode.hold("http:1")
        self.assertEqual(live_decode.snapshot()["stage"], "prefill")
        live_decode.note_prefill("job")
        live_decode.clear("job")
        self.assertEqual(live_decode.snapshot()["stage"], "prefill")
        live_decode.release("http:1")
        self.assertEqual(live_decode.snapshot()["stage"], "idle")

    def test_overlay_live_file_marks_idle_http_busy(self):
        idle = {"busy": False, "stage": "idle", "kind": None, "profile": "qwen"}
        live = {"busy": True, "stage": "prefill", "tokens": 0}
        out = live_decode.overlay_live_file(idle, live)
        self.assertTrue(out["busy"])
        self.assertEqual(out["stage"], "prefill")
        self.assertEqual(out["kind"], "chat")
        self.assertEqual(out["profile"], "qwen")
        trusted = live_decode.overlay_live_file(idle, live, trust_idle_http=True)
        self.assertFalse(trusted["busy"])
        self.assertEqual(trusted["stage"], "idle")

    def test_idle_persist_removes_sidecar(self):
        live_decode.hold("http:1")
        self.assertTrue(live_decode.LIVE_PATH.is_file())
        live_decode.release("http:1")
        self.assertFalse(live_decode.LIVE_PATH.is_file())
        self.assertIsNone(live_decode.read_live_file())

    def test_hold_writes_live_sidecar(self):
        live_decode.hold("http:1")
        data = live_decode.read_live_file()
        self.assertIsNotNone(data)
        self.assertTrue(data["busy"])
        self.assertEqual(data["stage"], "prefill")
        self.assertEqual(data["pid"], os.getpid())

    def test_stale_sidecar_without_live_pid_is_dropped(self):
        import json
        import tempfile

        with tempfile.TemporaryDirectory() as raw:
            path = Path(raw) / "saver-live.json"
            path.write_text(
                json.dumps({"busy": True, "stage": "prefill"}),
                encoding="utf-8",
            )
            self.assertIsNone(live_decode.read_live_file(path))
            self.assertFalse(path.is_file())
            switching = {
                "busy": True,
                "switching": True,
                "stage": "switch",
                "profile": "qwen",
            }
            out = live_decode.overlay_live_file(
                switching, {"busy": True, "stage": "prefill"}
            )
            self.assertEqual(out["stage"], "switch")
            self.assertTrue(out["switching"])
