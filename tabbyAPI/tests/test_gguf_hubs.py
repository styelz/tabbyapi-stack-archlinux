"""Split GGUF completeness, llama crash-loop stop, and hub file listing."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from common.gguf_files import (
    first_gguf_shard_path,
    folder_gguf_report,
    gguf_file_rows,
    incomplete_gguf_message,
    missing_gguf_shards,
    parse_gguf_shard,
    resolve_mmproj_file,
    select_gguf_download_paths,
    select_local_gguf_weight,
)
from ui.models import inspect_repo, search_models
from ui.modelscope import search_modelscope


class GgufShardTests(unittest.TestCase):
    def test_parse_split_name(self):
        self.assertEqual(
            parse_gguf_shard("Qwen4-Q3_K-00001-of-00002.gguf"),
            ("Qwen4-Q3_K", 1, 2),
        )
        self.assertIsNone(parse_gguf_shard("model.gguf"))

    def test_missing_second_shard(self):
        missing = missing_gguf_shards(["Qwen4-Q3_K-00001-of-00002.gguf"])
        self.assertEqual(missing, ["Qwen4-Q3_K-00002-of-00002.gguf"])

    def test_complete_split_folder(self):
        with tempfile.TemporaryDirectory() as raw:
            folder = Path(raw)
            (folder / "m-00001-of-00002.gguf").write_bytes(b"a")
            (folder / "m-00002-of-00002.gguf").write_bytes(b"b")
            report = folder_gguf_report(folder)
            self.assertTrue(report["complete"])
            self.assertEqual(report["missing_shards"], [])

    def test_select_local_weight_uses_first_shard_even_when_later_is_larger(self):
        with tempfile.TemporaryDirectory() as raw:
            folder = Path(raw)
            first = folder / "Qwen4-Q4_K_M-00001-of-00003.gguf"
            second = folder / "Qwen4-Q4_K_M-00002-of-00003.gguf"
            third = folder / "Qwen4-Q4_K_M-00003-of-00003.gguf"
            mmproj = folder / "mmproj-Qwen4-Q8_0.gguf"
            first.write_bytes(b"meta")
            second.write_bytes(b"x" * 80)
            third.write_bytes(b"y" * 20)
            mmproj.write_bytes(b"clip")
            picked = select_local_gguf_weight(folder.glob("*.gguf"), hint=folder.name)
            self.assertEqual(picked, first)
            self.assertEqual(first_gguf_shard_path(second), first)
            self.assertEqual(
                resolve_mmproj_file(first, mmproj.name),
                str(mmproj.resolve()),
            )

    def test_incomplete_folder_message(self):
        with tempfile.TemporaryDirectory() as raw:
            folder = Path(raw) / "Qwen4-GGUF"
            folder.mkdir()
            (folder / "Qwen4-00001-of-00002.gguf").write_bytes(b"a")
            text = incomplete_gguf_message(folder)
            self.assertIn("00002-of-00002", text)
            self.assertFalse(folder_gguf_report(folder)["complete"])

    def test_file_rows_include_hub_url_and_shard(self):
        rows = gguf_file_rows(
            [{"path": "pack/Q4-00001-of-00002.gguf", "size": 10}],
            repo_id="org/repo",
            revision="main",
            source="hf",
        )
        self.assertEqual(rows[0]["shard_index"], 1)
        self.assertIn("huggingface.co/org/repo/resolve/main/", rows[0]["url"])

    def test_select_one_quant_from_multi_quant_repo(self):
        files = [
            {"path": "README.md", "size": 10},
            {"path": "model.Q2_K.gguf", "size": 20},
            {"path": "model.Q4_K_M.gguf", "size": 40},
            {"path": "model.Q8_0.gguf", "size": 80},
            {"path": "mmproj-f16.gguf", "size": 5},
        ]
        chosen = select_gguf_download_paths(files, hint="org/model-GGUF main")
        self.assertEqual(
            chosen,
            ["README.md", "mmproj-f16.gguf", "model.Q4_K_M.gguf"],
        )
        hinted = select_gguf_download_paths(
            files, hint="org/model-Q8_0-GGUF"
        )
        self.assertIn("model.Q8_0.gguf", hinted)
        self.assertNotIn("model.Q4_K_M.gguf", hinted)
        picked = select_gguf_download_paths(
            files, requested=["model.Q2_K.gguf"]
        )
        self.assertIn("model.Q2_K.gguf", picked)
        self.assertNotIn("model.Q8_0.gguf", picked)

    def test_select_keeps_split_shards_together(self):
        files = [
            {"path": "Qwen-Q4_K_M-00001-of-00002.gguf", "size": 10},
            {"path": "Qwen-Q4_K_M-00002-of-00002.gguf", "size": 10},
            {"path": "Qwen-Q8_0-00001-of-00002.gguf", "size": 20},
            {"path": "Qwen-Q8_0-00002-of-00002.gguf", "size": 20},
        ]
        chosen = select_gguf_download_paths(
            files, requested=["Qwen-Q4_K_M-00001-of-00002.gguf"]
        )
        self.assertEqual(
            chosen,
            [
                "Qwen-Q4_K_M-00001-of-00002.gguf",
                "Qwen-Q4_K_M-00002-of-00002.gguf",
            ],
        )


class FakeSibling:
    def __init__(self, name, size):
        self.rfilename = name
        self.size = size


class FakeApi:
    def __init__(self):
        self.list_calls = []

    def list_models(self, **kwargs):
        self.list_calls.append(kwargs)
        return [
            SimpleNamespace(
                id="Qwen/Qwen3-8B-GGUF",
                tags=["gguf"],
                likes=1,
                downloads=9,
                last_modified="",
                pipeline_tag="",
                gated=False,
                private=False,
            )
        ]

    def model_info(self, repo_id, revision=None, files_metadata=False):
        siblings = [
            FakeSibling("Qwen4-00001-of-00002.gguf", 16),
            FakeSibling("README.md", 2),
        ]
        return SimpleNamespace(
            id=repo_id,
            siblings=siblings,
            tags=["gguf"],
            gated=False,
            private=False,
        )

    def list_repo_refs(self, repo_id):
        return SimpleNamespace(branches=[SimpleNamespace(name="main")])


class HubInspectTests(unittest.TestCase):
    def test_inspect_lists_gguf_files_and_missing_shard(self):
        payload = inspect_repo(
            "Nolondil/Qwen4-GGUF",
            hf_api=FakeApi(),
            gpu={"vram_mib": 12288},
        )
        rev = payload["revisions"][0]
        names = [row["name"] for row in rev["gguf_files"]]
        self.assertIn("Qwen4-00001-of-00002.gguf", names)
        self.assertEqual(rev["missing_shards"], ["Qwen4-00002-of-00002.gguf"])
        self.assertTrue(payload["hub_url"].startswith("https://huggingface.co/"))

    def test_alibaba_search_sets_qwen_author(self):
        api = FakeApi()
        payload = search_models("instruct", "gguf", hf_api=api, source="alibaba")
        self.assertEqual(payload["source"], "alibaba")
        self.assertEqual(api.list_calls[0].get("author"), "Qwen")
        self.assertEqual(payload["results"][0]["source"], "alibaba")

    def test_modelscope_search_maps_openapi_rows(self):
        def fetch(url):
            self.assertIn("modelscope.cn/openapi/v1/models", url)
            return {
                "data": {
                    "models": [
                        {
                            "id": "Qwen/Qwen3-0.6B-GGUF",
                            "downloads": 3,
                            "likes": 1,
                            "tags": ["library:gguf"],
                        }
                    ]
                }
            }

        rows = search_modelscope("Qwen", fetch=fetch)
        self.assertEqual(rows[0]["id"], "Qwen/Qwen3-0.6B-GGUF")
        payload = search_models("Qwen", "gguf", source="modelscope", modelscope_fetch=fetch)
        self.assertEqual(payload["source"], "modelscope")
        self.assertTrue(payload["results"][0]["compatible"])


class LlamaStartGuardTests(unittest.TestCase):
    def test_start_refuses_missing_shard_and_stops_unit(self):
        from common import llama_runtime

        with tempfile.TemporaryDirectory() as raw:
            folder = Path(raw)
            first = folder / "m-00001-of-00002.gguf"
            first.write_bytes(b"gguf")
            with mock.patch.object(llama_runtime, "stop_llama") as stop:
                with self.assertRaises(SystemExit) as caught:
                    llama_runtime.start_llama_if_needed(first)
            self.assertIn("00002-of-00002", str(caught.exception))
            stop.assert_called()

    def test_start_rewrites_later_shard_to_first(self):
        from common import llama_runtime

        with tempfile.TemporaryDirectory() as raw:
            folder = Path(raw)
            first = folder / "m-00001-of-00002.gguf"
            second = folder / "m-00002-of-00002.gguf"
            first.write_bytes(b"aa")
            second.write_bytes(b"bbbb")
            with (
                mock.patch.object(llama_runtime, "llama_up", return_value=True),
                mock.patch.object(llama_runtime, "llama_launch_matches", return_value=True),
                mock.patch.object(llama_runtime, "read_llama_runtime", return_value={}),
                mock.patch.object(
                    llama_runtime, "write_llama_runtime", return_value={}
                ) as write,
            ):
                llama_runtime.start_llama_if_needed(second)
            write.assert_called()
            self.assertEqual(write.call_args.args[0], first)

    def test_systemd_failure_stops_restart_loop(self):
        from common import llama_runtime

        with tempfile.TemporaryDirectory() as raw:
            gguf = Path(raw) / "model.gguf"
            gguf.write_bytes(b"gguf")
            with (
                mock.patch.object(llama_runtime, "llama_up", return_value=False),
                mock.patch.object(llama_runtime, "llama_pids", return_value=[]),
                mock.patch.object(llama_runtime, "start_llama_via_systemd", return_value=True),
                mock.patch.object(llama_runtime, "_wait_llama_healthy", return_value=False),
                mock.patch.object(llama_runtime, "stop_llama") as stop,
                mock.patch.object(llama_runtime, "write_llama_runtime", return_value={}),
                mock.patch.object(llama_runtime, "read_llama_runtime", return_value={}),
            ):
                with self.assertRaises(SystemExit):
                    llama_runtime.start_llama_if_needed(gguf, timeout=1)
            stop.assert_called()
