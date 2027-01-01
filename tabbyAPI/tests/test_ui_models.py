import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from ui import models as ui_models
from ui.models import (
    JOB_DONE_TTL_SEC,
    ModelPaths,
    ModelsError,
    cancel_download,
    delete_model,
    hf_folder_name,
    inspect_repo,
    is_gguf_only,
    revision_vram_fit,
    job_is_visible,
    job_state,
    library_state,
    matches_format,
    maybe_write_hf_profile,
    names_local_path,
    normalize_alias,
    parse_repo_id,
    profile_slug,
    public_job,
    recover_stale_job,
    sanitize_folder_name,
    search_models,
    parse_seq_len,
    set_profile_alias,
    set_profile_context,
    set_profile_vision,
    parse_vision,
    start_download,
    write_job,
)
from common.model_labels import pretty_model_label


DISK_OK = {
    "free_bytes": 80 * 1024**3,
    "total_bytes": 100 * 1024**3,
    "used_bytes": 20 * 1024**3,
}


def _paths(root: Path) -> ModelPaths:
    models_dir = root / "models"
    profiles = root / "model_profiles"
    comfy = root / "ComfyUI"
    models_dir.mkdir()
    profiles.mkdir()
    (comfy / "models" / "checkpoints").mkdir(parents=True)
    return ModelPaths(
        root=root,
        models_dir=models_dir,
        profiles_dir=profiles,
        catalog_path=Path(__file__).resolve().parents[1] / "deploy" / "arch" / "models.json",
        job_path=profiles / "download_job.json",
        comfy_dir=comfy,
    )


def _llm_folder(models_dir: Path, name: str, *, seq: int = 8192) -> Path:
    folder = models_dir / name
    folder.mkdir()
    (folder / "config.json").write_text(
        json.dumps({"max_position_embeddings": seq, "model_type": "qwen2"}),
        encoding="utf-8",
    )
    (folder / "model.safetensors").write_bytes(b"weights")
    return folder


class FakeModel:
    def __init__(self, repo_id, tags=None, downloads=0, likes=0, gated=False):
        self.id = repo_id
        self.tags = tags or []
        self.downloads = downloads
        self.likes = likes
        self.gated = gated
        self.private = False
        self.pipeline_tag = "text-generation"
        self.last_modified = None
        self.siblings = []


class FakeApi:
    def __init__(self, models=None, refs=None, info=None, sizes=None):
        self.models = models or []
        self.refs = refs
        self.info = info
        self.sizes = sizes or {}
        self.list_calls = []

    def list_models(self, **kwargs):
        self.list_calls.append(kwargs)
        models = list(self.models)
        fmt = kwargs.get("filter")
        if fmt:
            models = [
                model
                for model in models
                if matches_format(model.id, model.tags, str(fmt))
            ]
        return models

    def model_info(self, repo_id, revision=None, files_metadata=False):
        if files_metadata:
            size, files = self.sizes.get((repo_id, revision or "main"), (100, 1))
            siblings = [
                SimpleNamespace(rfilename=f"file-{i}.safetensors", size=size // max(files, 1))
                for i in range(files)
            ]
            return SimpleNamespace(
                id=repo_id,
                siblings=siblings,
                tags=["exl3"],
                gated=False,
                private=False,
            )
        if self.info is not None:
            return self.info
        for model in self.models:
            if model.id == repo_id:
                return model
        return FakeModel(repo_id, tags=["exl3"])

    def list_repo_refs(self, repo_id):
        names = self.refs or ["main", "4.00bpw", "3.00bpw"]
        return SimpleNamespace(branches=[SimpleNamespace(name=name) for name in names])


class ParseAndFilterTests(unittest.TestCase):
    def test_parse_repo_id_from_url_and_slug(self):
        self.assertEqual(parse_repo_id("turboderp/Qwen3.5-9B-exl3"), "turboderp/Qwen3.5-9B-exl3")
        self.assertEqual(
            parse_repo_id("https://huggingface.co/turboderp/Qwen3.5-9B-exl3"),
            "turboderp/Qwen3.5-9B-exl3",
        )
        self.assertEqual(
            parse_repo_id("https://www.modelscope.cn/models/Qwen/Qwen3-0.6B-GGUF"),
            "Qwen/Qwen3-0.6B-GGUF",
        )
        self.assertIsNone(parse_repo_id("just words"))
        self.assertIsNone(parse_repo_id("org/repo/extra"))

    def test_sanitize_rejects_traversal(self):
        for bad in ("..", "../x", "a/b", "a\\b", "x\0y"):
            with self.subTest(bad=bad):
                with self.assertRaises(ModelsError):
                    sanitize_folder_name(bad)

    def test_hf_folder_name_appends_revision(self):
        self.assertEqual(
            hf_folder_name("turboderp/Qwen3.5-9B-exl3", "4.00bpw"),
            "Qwen3.5-9B-exl3-4.00bpw",
        )
        self.assertEqual(hf_folder_name("org/MyModel", "main"), "MyModel")

    def test_search_filter_keeps_exl3_drops_gguf(self):
        self.assertTrue(matches_format("org/foo-exl3", ["text-generation"], "exl3"))
        self.assertFalse(matches_format("org/foo-exl2", ["exl2"], "exl3"))
        self.assertTrue(is_gguf_only("org/foo-gguf", ["gguf"]))
        self.assertFalse(is_gguf_only("org/foo-exl3", ["exl3", "gguf"]))
        self.assertTrue(matches_format("org/foo-gguf", ["gguf"], "gguf"))

    def test_search_gguf_format_keeps_gguf_drops_exl3(self):
        api = FakeApi(
            [
                FakeModel("org/keep-gguf", ["gguf"], downloads=9),
                FakeModel("org/skip-exl3", ["exl3"], downloads=99),
            ]
        )
        payload = search_models("qwen", "gguf", hf_api=api)
        ids = [row["id"] for row in payload["results"]]
        self.assertEqual(ids, ["org/keep-gguf"])
        self.assertTrue(payload["results"][0]["compatible"])
        self.assertEqual(api.list_calls[0].get("filter"), "gguf")

    def test_revision_vram_fit_gguf_offload_still_fits(self):
        over = revision_vram_fit(22 * 1024**3, 12288, offload=True)
        self.assertTrue(over["fits"])
        self.assertIn("CPU offload", over["vram_badge"])

    def test_search_models_filters_and_caps(self):
        api = FakeApi(
            [
                FakeModel("org/keep-exl3", ["exl3"], downloads=9),
                FakeModel("org/skip-gguf", ["gguf"], downloads=99),
                FakeModel("org/skip-exl2", ["exl2"], downloads=8),
            ]
        )
        payload = search_models("qwen", "exl3", hf_api=api)
        ids = [row["id"] for row in payload["results"]]
        self.assertEqual(ids, ["org/keep-exl3"])
        self.assertTrue(payload["results"][0]["compatible"])
        self.assertEqual(api.list_calls[0].get("filter"), "exl3")
        self.assertNotIn("direction", api.list_calls[0])

    def test_search_exact_repo_even_if_gguf(self):
        api = FakeApi([FakeModel("someone/llama-gguf", ["gguf"])])
        payload = search_models("someone/llama-gguf", "exl3", hf_api=api)
        self.assertEqual(len(payload["results"]), 1)
        self.assertFalse(payload["results"][0]["compatible"])

    def test_inspect_repo_lists_quant_revisions(self):
        api = FakeApi(
            info=FakeModel("turboderp/Qwen3.5-9B-exl3", ["exl3"]),
            refs=["main", "4.00bpw", "docs"],
            sizes={
                ("turboderp/Qwen3.5-9B-exl3", "main"): (10, 1),
                ("turboderp/Qwen3.5-9B-exl3", "4.00bpw"): (20, 2),
            },
        )
        payload = inspect_repo(
            "turboderp/Qwen3.5-9B-exl3",
            hf_api=api,
            gpu={"vram_mib": 12288, "label": "RTX 4070 Ti 12 GB"},
        )
        names = [row["name"] for row in payload["revisions"]]
        self.assertIn("4.00bpw", names)
        self.assertIn("main", names)
        self.assertNotIn("docs", names)
        self.assertTrue(payload["compatible"])
        self.assertEqual(payload["vram_gb"], 12)
        self.assertEqual(payload["suggested_pretty"], "Qwen3.5-9B")

    def test_revision_vram_fit_uses_file_size(self):
        over = revision_vram_fit(22 * 1024**3, 12288)
        self.assertFalse(over["fits"])
        self.assertEqual(over["vram_badge"], "won't fit 12 GB")
        ok = revision_vram_fit(9 * 1024**3, 12288)
        self.assertTrue(ok["fits"])
        self.assertEqual(ok["vram_badge"], "")
        self.assertIsNone(revision_vram_fit(None, 12288)["fits"])
        self.assertIsNone(revision_vram_fit(22 * 1024**3, 0)["fits"])

    def test_inspect_repo_flags_revision_over_vram(self):
        repo = "malaiwah/Qwen3.8-27B-EXL3-K5K6-hydrated"
        api = FakeApi(
            info=FakeModel(repo, ["exl3"]),
            refs=["main", "2.00bpw"],
            sizes={
                (repo, "main"): (22 * 1024**3, 3),
                (repo, "2.00bpw"): (9 * 1024**3, 1),
            },
        )
        payload = inspect_repo(
            repo,
            hf_api=api,
            gpu={"vram_mib": 12288, "label": "RTX 4070 Ti 12 GB"},
        )
        by_name = {row["name"]: row for row in payload["revisions"]}
        self.assertEqual(payload["vram_gb"], 12)
        self.assertFalse(by_name["main"]["fits"])
        self.assertEqual(by_name["main"]["vram_badge"], "won't fit 12 GB")
        self.assertTrue(by_name["2.00bpw"]["fits"])
        self.assertEqual(by_name["2.00bpw"]["vram_badge"], "")


class LibraryAndDeleteTests(unittest.TestCase):
    def setUp(self):
        ui_models._CANCEL.clear()
        ui_models._THREAD = None
        ui_models._ACTIVE_PATHS = None

    def test_library_lists_llm_and_catalog_status(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            _llm_folder(paths.models_dir, "Qwen3.5-9B-exl3-4.00bpw")
            (paths.profiles_dir / "qwen.yml").write_text(
                "pretty: Qwen 9B\nmodel:\n  model_name: Qwen3.5-9B-exl3-4.00bpw\n",
                encoding="utf-8",
            )
            data = library_state(paths, loaded="Qwen3.5-9B-exl3-4.00bpw")
            self.assertEqual(len(data["llms"]), 1)
            self.assertEqual(data["llms"][0]["profile"], "qwen")
            self.assertTrue(data["llms"][0]["loaded"])
            qwen = next(row for row in data["catalog"] if row["id"] == "qwen")
            self.assertTrue(qwen["installed"])
            embed = next(row for row in data["catalog"] if row["id"] == "embed")
            self.assertEqual(embed["kind"], "embed")
            flux = next(row for row in data["catalog"] if row["id"] == "flux")
            self.assertFalse(flux["installed"])
            self.assertEqual(flux["kind"], "image")
            audio = next(row for row in data["catalog"] if row["id"] == "stable-audio")
            self.assertEqual(audio["kind"], "audio")
            wan = next(row for row in data["catalog"] if row["id"] == "wan")
            self.assertEqual(wan["kind"], "video")
            self.assertFalse(any(row["id"] == "stable-audio" for row in data["audio"]))
            self.assertFalse(any(row["id"] == "wan" for row in data["video"]))
            self.assertIn("free_bytes", data["disk"])
            self.assertIsNone(data["llms"][0]["max_seq_len"])

    def test_library_marks_llama_gguf_folder_loaded(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            folder = paths.models_dir / "Qwen4-35B-A3B-OBLITERATED-Looped-Q4_K_M-GGUF"
            folder.mkdir()
            (folder / "model.gguf").write_bytes(b"gguf")
            (paths.profiles_dir / "qwen4.yml").write_text(
                "pretty: Qwen4\nmodel:\n  backend: llamacpp\n"
                "  model_name: Qwen4-35B-A3B-OBLITERATED-Looped-Q4_K_M-GGUF\n",
                encoding="utf-8",
            )
            gguf = folder / "model.gguf"
            data = library_state(paths, loaded=str(gguf))
            self.assertTrue(data["llms"][0]["loaded"])
            self.assertEqual(data["llms"][0]["profile"], "qwen4")

    def test_loaded_folder_uses_llama_runtime_when_tabby_is_unloaded(self):
        runtime = {
            "model": "/models/Qwen4-35B-A3B-OBLITERATED-Looped-Q4_K_M-GGUF/shard.gguf",
            "profile": "qwen4",
        }
        with mock.patch("images.jobs.loaded_tabby_name", return_value=None), mock.patch(
            "common.llama_runtime.llama_up", return_value=True
        ), mock.patch("common.llama_runtime.read_llama_runtime", return_value=runtime), mock.patch.object(
            ui_models, "MODELS_DIR", Path("/models")
        ):
            self.assertEqual(
                ui_models._loaded_folder(),
                "Qwen4-35B-A3B-OBLITERATED-Looped-Q4_K_M-GGUF",
            )

    def test_loaded_folder_ignores_sidecar_llama_dummy_id(self):
        runtime = {
            "model": "/models/Qwen4-35B-A3B-OBLITERATED-Looped-Q4_K_M-GGUF/shard.gguf",
            "profile": "qwen4",
        }
        with mock.patch("images.jobs.loaded_tabby_name", return_value="gpt-4o"), mock.patch(
            "common.llama_runtime.llama_up", return_value=True
        ), mock.patch("common.llama_runtime.read_llama_runtime", return_value=runtime), mock.patch.object(
            ui_models, "MODELS_DIR", Path("/models")
        ):
            self.assertEqual(
                ui_models._loaded_folder(),
                "Qwen4-35B-A3B-OBLITERATED-Looped-Q4_K_M-GGUF",
            )

    def test_delete_refuses_loaded_llama_folder(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            folder = paths.models_dir / "Qwen4-GGUF"
            folder.mkdir()
            (folder / "model.gguf").write_bytes(b"gguf")
            with self.assertRaises(ModelsError) as caught:
                delete_model(
                    {"kind": "llm", "id": "Qwen4-GGUF"},
                    paths=paths,
                    loaded=str(folder / "model.gguf"),
                )
            self.assertEqual(caught.exception.status, 409)

    def test_library_includes_profile_context(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            _llm_folder(paths.models_dir, "Qwen3.5-9B-exl3-4.00bpw")
            (paths.profiles_dir / "qwen.yml").write_text(
                "pretty: Qwen 9B\nmodel:\n  model_name: Qwen3.5-9B-exl3-4.00bpw\n"
                "  max_seq_len: 32768\n  cache_size: 32768\n",
                encoding="utf-8",
            )
            data = library_state(paths, loaded="")
            self.assertEqual(data["llms"][0]["max_seq_len"], 32768)
            self.assertIsNone(data["llms"][0]["vision"])
            self.assertIn(32768, data["context_choices"])
            self.assertEqual(data["context_choices"][0], 8192)
            self.assertEqual(data["context_choices"][-1], 524288)

    def test_set_profile_context_writes_exl_and_gguf(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            _llm_folder(paths.models_dir, "Qwen3.5-9B-exl3-4.00bpw")
            (paths.profiles_dir / "qwen.yml").write_text(
                "pretty: Qwen 9B\nmodel:\n  model_name: Qwen3.5-9B-exl3-4.00bpw\n"
                "  max_seq_len: 8192\n  cache_size: 8192\n",
                encoding="utf-8",
            )
            (root / "config.yml").write_text(
                "model:\n  model_name: Qwen3.5-9B-exl3-4.00bpw\n  max_seq_len: 8192\n",
                encoding="utf-8",
            )
            (paths.profiles_dir / "last.json").write_text(
                '{"profile": "qwen"}\n', encoding="utf-8"
            )
            folder = paths.models_dir / "Some-20B"
            folder.mkdir()
            (folder / "weights.gguf").write_bytes(b"gguf")
            (paths.profiles_dir / "biggguf.yml").write_text(
                "pretty: Some 20B\nmodel:\n  backend: llamacpp\n"
                "  model_name: Some-20B\n  max_seq_len: 8192\n",
                encoding="utf-8",
            )
            with mock.patch.object(ui_models, "_reset_profile_map_cache"):
                exl = set_profile_context(
                    {"folder": "Qwen3.5-9B-exl3-4.00bpw", "max_seq_len": 32768},
                    paths=paths,
                )
                gguf = set_profile_context(
                    {"folder": "Some-20B", "max_seq_len": 65536},
                    paths=paths,
                )
            self.assertEqual(exl["max_seq_len"], 32768)
            self.assertEqual(exl["alias"], "qwen")
            saved = (paths.profiles_dir / "qwen.yml").read_text(encoding="utf-8")
            self.assertIn("max_seq_len: 32768", saved)
            self.assertIn("cache_size: 32768", saved)
            cfg = (root / "config.yml").read_text(encoding="utf-8")
            self.assertIn("max_seq_len: 32768", cfg)
            self.assertEqual(gguf["max_seq_len"], 65536)
            gguf_yml = (paths.profiles_dir / "biggguf.yml").read_text(encoding="utf-8")
            self.assertIn("max_seq_len: 65536", gguf_yml)
            self.assertNotIn("cache_size:", gguf_yml)

    def test_library_includes_profile_vision(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            _llm_folder(paths.models_dir, "GLM-4.1V-9B")
            (paths.profiles_dir / "glm.yml").write_text(
                "pretty: GLM (vision off on 12 GB)\nmodel:\n"
                "  model_name: GLM-4.1V-9B\n  vision: false\n",
                encoding="utf-8",
            )
            data = library_state(paths, loaded="")
            self.assertIs(data["llms"][0]["vision"], False)

    def test_set_profile_vision_writes_profile_and_config(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            _llm_folder(paths.models_dir, "GLM-4.1V-9B")
            (paths.profiles_dir / "glm.yml").write_text(
                "pretty: GLM (vision off on 12 GB)\nmodel:\n"
                "  model_name: GLM-4.1V-9B\n  vision: false\n",
                encoding="utf-8",
            )
            (root / "config.yml").write_text(
                "model:\n  model_name: GLM-4.1V-9B\n  vision: false\n",
                encoding="utf-8",
            )
            (paths.profiles_dir / "last.json").write_text(
                '{"profile": "glm"}\n', encoding="utf-8"
            )
            with mock.patch.object(ui_models, "_reset_profile_map_cache"), mock.patch(
                "common.switch_times.gpu_label", return_value="12 GB"
            ), mock.patch(
                "common.switch_times.detect_gpu", return_value={"vram_mib": 12288}
            ):
                enabled = set_profile_vision(
                    {"folder": "GLM-4.1V-9B", "vision": True},
                    paths=paths,
                )
                on_yml = (paths.profiles_dir / "glm.yml").read_text(encoding="utf-8")
                on_cfg = (root / "config.yml").read_text(encoding="utf-8")
                on_settings = (paths.profiles_dir / "settings_model.yml").read_text(
                    encoding="utf-8"
                )
                disabled = set_profile_vision(
                    {"folder": "GLM-4.1V-9B", "vision": "off"},
                    paths=paths,
                )
            self.assertTrue(enabled["vision"])
            self.assertEqual(enabled["alias"], "glm")
            self.assertIn("vision: true", on_yml)
            self.assertIn("vision_offload: true", on_yml)
            self.assertNotIn("vision off", on_yml.split("pretty:", 1)[-1].split("\n", 1)[0])
            self.assertIn("vision: true", on_cfg)
            self.assertIn("vision: true", on_settings)
            self.assertFalse(disabled["vision"])
            saved = (paths.profiles_dir / "glm.yml").read_text(encoding="utf-8")
            self.assertIn("vision: false", saved)
            self.assertIn("vision off on 12 GB", saved)

    def test_parse_seq_len_rejects_bad_values(self):
        self.assertEqual(parse_seq_len(32768), 32768)
        with self.assertRaises(ui_models.ModelsError):
            parse_seq_len(100)
        with self.assertRaises(ui_models.ModelsError):
            parse_seq_len(300)
        with self.assertRaises(ui_models.ModelsError):
            parse_seq_len(300000)
        self.assertTrue(parse_vision("on"))
        self.assertFalse(parse_vision("off"))
        with self.assertRaises(ui_models.ModelsError):
            parse_vision("maybe")

    def test_library_lists_incomplete_cache_only_folder(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            folder = paths.models_dir / "Qwen4-35B-A3B-OBLITERATED-Q4_K_M-GGUF"
            cache = folder / ".cache" / "huggingface" / "download"
            cache.mkdir(parents=True)
            (folder / "README.md").write_text("partial", encoding="utf-8")
            (cache / "weights.gguf.incomplete").write_bytes(b"x" * 4096)
            data = library_state(paths, loaded="")
            row = next(item for item in data["llms"] if item["id"] == folder.name)
            self.assertTrue(row["partial"])
            self.assertFalse(row["installed"])
            self.assertGreaterEqual(row["size_bytes"], 4096)
            delete_model({"kind": "llm", "id": folder.name}, paths=paths, loaded="")
            self.assertFalse(folder.exists())

    def test_library_sweep_clears_cache_after_finished_download(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            folder = _llm_folder(paths.models_dir, "Finished-exl3")
            cache = folder / ".cache" / "huggingface" / "download"
            cache.mkdir(parents=True)
            (cache / "model.safetensors.metadata").write_text("ok", encoding="utf-8")
            leftover = cache / "old-hash.incomplete"
            leftover.write_bytes(b"stale")
            data = library_state(paths, loaded="")
            row = next(item for item in data["llms"] if item["id"] == folder.name)
            self.assertTrue(row["installed"])
            self.assertFalse((folder / ".cache").exists())
            self.assertFalse(leftover.exists())

    def test_library_keeps_partial_exl3_shards(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            folder = paths.models_dir / "Partial-exl3"
            folder.mkdir()
            (folder / "config.json").write_text("{}", encoding="utf-8")
            (folder / "model-00001-of-00002.safetensors").write_bytes(b"shard")
            cache = folder / ".cache" / "huggingface" / "download"
            cache.mkdir(parents=True)
            partial = cache / "model-00002-of-00002.safetensors.incomplete"
            partial.write_bytes(b"partial")
            data = library_state(paths, loaded="")
            row = next(item for item in data["llms"] if item["id"] == folder.name)
            self.assertTrue(row["partial"])
            self.assertTrue(partial.is_file())

    def test_library_lists_gguf_folder_without_config(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            folder = paths.models_dir / "Some-20B-Q4_K_M"
            folder.mkdir()
            (folder / "Some-20B-Q4_K_M.gguf").write_bytes(b"gguf")
            (paths.profiles_dir / "biggguf.yml").write_text(
                "pretty: Some 20B GGUF\nmodel:\n  backend: llamacpp\n  model_name: Some-20B-Q4_K_M\n",
                encoding="utf-8",
            )
            data = library_state(paths, loaded="")
            ids = [row["id"] for row in data["llms"]]
            self.assertIn("Some-20B-Q4_K_M", ids)
            row = next(item for item in data["llms"] if item["id"] == "Some-20B-Q4_K_M")
            self.assertEqual(row["profile"], "biggguf")

    def test_library_matches_gguf_profile_stored_as_filename(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            folder = paths.models_dir / "Qwen3.8-27B-Uncensored-IQ4-XS-MTP-16GB-VRAM-GGUF"
            folder.mkdir()
            gguf = folder / "Qwen3.8-27B-Uncensored-IQ4_XS-459W.gguf"
            gguf.write_bytes(b"gguf")
            (paths.profiles_dir / "uncens.yml").write_text(
                "pretty: Qwen3.8-27B Uncensored\nlocal: true\nmodel:\n"
                "  backend: llamacpp\n"
                "  model_name: Qwen3.8-27B-Uncensored-IQ4_XS-459W.gguf\n",
                encoding="utf-8",
            )
            data = library_state(paths, loaded="")
            row = next(item for item in data["llms"] if item["id"] == folder.name)
            self.assertEqual(row["profile"], "uncens")
            self.assertEqual(row["pretty"], "Qwen3.8-27B Uncensored")

    def test_library_pretty_strips_junk_folder_names(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            folder = paths.models_dir / "Qwen3.8-27B-Uncensored-IQ4-XS-MTP-16GB-VRAM-GGUF"
            folder.mkdir()
            (folder / "weights.gguf").write_bytes(b"gguf")
            data = library_state(paths, loaded="")
            row = next(item for item in data["llms"] if item["id"] == folder.name)
            self.assertEqual(row["pretty"], "Qwen3.8-27B-Uncensored")
            self.assertIsNone(row["profile"])

    def test_library_size_uses_one_gguf_when_repo_has_many_quants(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            folder = paths.models_dir / "deepseek-coder-1.3b-instruct-GGUF"
            folder.mkdir()
            (folder / "Q4_K_M.gguf").write_bytes(b"x" * 80)
            (folder / "Q8_0.gguf").write_bytes(b"x" * 200)
            (folder / "Q2_K.gguf").write_bytes(b"x" * 40)
            data = library_state(paths, loaded="")
            row = next(item for item in data["llms"] if item["id"] == folder.name)
            self.assertEqual(row["size_bytes"], 320)

    def test_alias_taken_by_gguf_file_is_same_folder(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            folder = paths.models_dir / "Qwen3.8-Uncensored"
            folder.mkdir()
            (folder / "weights.gguf").write_bytes(b"gguf")
            (paths.profiles_dir / "qwen36.yml").write_text(
                "pretty: Qwen3.6-27B - hard coding, 2.00bpw\n"
                "model:\n  model_name: Qwen3.6-27B-exl3-2.00bpw\n",
                encoding="utf-8",
            )
            _llm_folder(paths.models_dir, "Qwen3.6-27B-exl3-2.00bpw")
            with self.assertRaises(ModelsError) as caught:
                maybe_write_hf_profile(
                    folder.name,
                    repo_id="Bucoid/Qwen3.8-27B-Uncensored-IQ4-XS-MTP-16GB-VRAM-GGUF",
                    alias="qwen36",
                    paths=paths,
                )
            self.assertIn("already used by", str(caught.exception))
            self.assertIn("Qwen3.6-27B", str(caught.exception))
            self.assertNotIn(".gguf", str(caught.exception))
            shipped = (paths.profiles_dir / "qwen36.yml").read_text(encoding="utf-8")
            self.assertIn("Qwen3.6-27B-exl3-2.00bpw", shipped)
            self.assertNotIn("local: true", shipped)

    def test_gguf_filename_profile_can_keep_its_alias(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            folder = paths.models_dir / "Some-20B"
            folder.mkdir()
            (folder / "weights.gguf").write_bytes(b"gguf")
            (paths.profiles_dir / "biggguf.yml").write_text(
                "pretty: Some 20B\nlocal: true\nmodel:\n"
                "  backend: llamacpp\n  model_name: weights.gguf\n",
                encoding="utf-8",
            )
            alias = maybe_write_hf_profile(
                folder.name, alias="biggguf", pretty="Some 20B", paths=paths
            )
            self.assertEqual(alias, "biggguf")

    def test_set_profile_alias_collapses_duplicate_gguf_profiles(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            folder = paths.models_dir / "Qwen3.8-27B-Uncensored-IQ4-XS-MTP-16GB-VRAM-GGUF"
            folder.mkdir()
            (folder / "Qwen3.8-27B-Uncensored-IQ4_XS_4BPW.gguf").write_bytes(b"gguf")
            (paths.profiles_dir / "hf-qwen3-8-27b-uncensored-iq4-xs-mtp-16gb-v.yml").write_text(
                "pretty: Qwen3.8-27B Uncensored\nlocal: true\nmodel:\n"
                "  backend: llamacpp\n"
                "  model_name: Qwen3.8-27B-Uncensored-IQ4_XS_4BPW.gguf\n",
                encoding="utf-8",
            )
            (paths.profiles_dir / "qwen38g.yml").write_text(
                "pretty: Qwen3.8-27B-Uncensored\nlocal: true\nmodel:\n"
                "  backend: llamacpp\n"
                "  model_name: Qwen3.8-27B-Uncensored-IQ4_XS_4BPW.gguf\n",
                encoding="utf-8",
            )
            renamed = set_profile_alias(
                {
                    "folder": folder.name,
                    "alias": "qwen38guff",
                    "pretty": "Qwen3.8-27B Uncensored",
                },
                paths=paths,
            )
            self.assertEqual(renamed["alias"], "qwen38guff")
            stems = sorted(path.stem for path in paths.profiles_dir.glob("*.yml"))
            self.assertEqual(stems, ["qwen38guff"])
            data = library_state(paths, loaded="")
            row = next(item for item in data["llms"] if item["id"] == folder.name)
            self.assertEqual(row["profile"], "qwen38guff")

    def test_delete_removes_every_local_profile_for_gguf_folder(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            folder = paths.models_dir / "Qwen3.8-Uncensored"
            folder.mkdir()
            (folder / "weights.gguf").write_bytes(b"gguf")
            (paths.profiles_dir / "hf-qwen3-8-uncensored.yml").write_text(
                "pretty: Uncensored\nlocal: true\nmodel:\n"
                "  backend: llamacpp\n  model_name: weights.gguf\n",
                encoding="utf-8",
            )
            (paths.profiles_dir / "qwen38g.yml").write_text(
                "pretty: Uncensored\nlocal: true\nmodel:\n"
                "  backend: llamacpp\n  model_name: Qwen3.8-Uncensored\n",
                encoding="utf-8",
            )
            result = delete_model(
                {"kind": "llm", "id": folder.name}, paths=paths, loaded=""
            )
            self.assertTrue(result["ok"])
            self.assertFalse(any(paths.profiles_dir.glob("*.yml")))

    def test_gguf_profile_defaults_use_llamacpp(self):
        with tempfile.TemporaryDirectory() as raw:
            folder = Path(raw) / "Some-20B"
            folder.mkdir()
            (folder / "model.gguf").write_bytes(b"gguf")
            data = ui_models.profile_defaults_from_config(folder)
            self.assertEqual(data["model"]["backend"], "llamacpp")
            self.assertEqual(data["model"]["n_gpu_layers"], -1)
            self.assertEqual(data["model"]["model_name"], folder.name)
            self.assertNotIn("chat_template", data["model"])
            self.assertEqual(data["model"]["max_seq_len"], 32768)

    def test_gguf_profile_defaults_keep_configured_ctx_for_heavy_weights(self):
        with tempfile.TemporaryDirectory() as raw:
            folder = Path(raw) / "Qwen3.8-27B-Uncensored-IQ4-XS-MTP-16GB-VRAM-GGUF"
            folder.mkdir()
            (folder / "weights.gguf").write_bytes(b"gguf")
            with mock.patch("common.llama_runtime.gguf_weight_bytes", return_value=13 * 1024**3):
                data = ui_models.profile_defaults_from_config(folder)
            self.assertEqual(data["model"]["max_seq_len"], 32768)

    def test_gguf_coder_base_sets_deepseek_template(self):
        with tempfile.TemporaryDirectory() as raw:
            folder = Path(raw) / "deepseek-coder-6.7b-base-GGUF"
            folder.mkdir()
            (folder / "model.gguf").write_bytes(b"gguf")
            data = ui_models.profile_defaults_from_config(folder)
            self.assertEqual(data["model"]["backend"], "llamacpp")
            self.assertEqual(data["model"]["chat_template"], "deepseek")

    def test_delete_refuses_loaded_and_removes_hf_profile(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            _llm_folder(paths.models_dir, "Custom-exl3-4.00bpw")
            alias = maybe_write_hf_profile(
                "Custom-exl3-4.00bpw",
                repo_id="org/Custom-exl3",
                revision="4.00bpw",
                paths=paths,
            )
            self.assertTrue((paths.profiles_dir / f"{alias}.yml").is_file())
            with self.assertRaises(ModelsError) as caught:
                delete_model(
                    {"kind": "llm", "id": "Custom-exl3-4.00bpw"},
                    paths=paths,
                    loaded="Custom-exl3-4.00bpw",
                )
            self.assertEqual(caught.exception.status, 409)
            delete_model(
                {"kind": "llm", "id": "Custom-exl3-4.00bpw"},
                paths=paths,
                loaded="other",
            )
            self.assertFalse((paths.models_dir / "Custom-exl3-4.00bpw").exists())
            self.assertFalse((paths.profiles_dir / f"{alias}.yml").exists())

    def test_delete_does_not_remove_shipped_profile(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            _llm_folder(paths.models_dir, "Qwen3.5-9B-exl3-4.00bpw")
            shipped = paths.profiles_dir / "qwen.yml"
            shipped.write_text(
                "pretty: Qwen\nmodel:\n  model_name: Qwen3.5-9B-exl3-4.00bpw\n",
                encoding="utf-8",
            )
            delete_model(
                {"kind": "llm", "id": "Qwen3.5-9B-exl3-4.00bpw"},
                paths=paths,
                loaded="",
            )
            self.assertTrue(shipped.is_file())

    def _install_comfy_pick(self, paths: ModelPaths, pick_id: str) -> list[Path]:
        catalog = json.loads(paths.catalog_path.read_text(encoding="utf-8"))
        pick = next(row for row in catalog["picks"] if row["id"] == pick_id)
        fm = ui_models.fetch_models_mod()
        written = []
        for item_id in pick["items"]:
            item = catalog["items"][item_id]
            dest = fm.dest_path(item, paths.root, paths.comfy_dir)
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(b"weights")
            written.append(dest)
        return written

    def test_delete_image_unlinks_optional_catalog_file(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            flux_files = self._install_comfy_pick(paths, "flux")
            self._install_comfy_pick(paths, "qwen-image")
            with mock.patch.object(ui_models, "_detect_vram_mib", return_value=12288):
                result = delete_model({"kind": "image", "id": "flux"}, paths=paths, loaded="")
            self.assertTrue(result["ok"])
            self.assertFalse(flux_files[0].exists())

    def test_required_comfy_image_cannot_be_deleted(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            qwen_files = self._install_comfy_pick(paths, "qwen-image")
            flux_files = self._install_comfy_pick(paths, "flux")
            with mock.patch.object(ui_models, "_detect_vram_mib", return_value=12288):
                data = library_state(paths, loaded="")
                qwen = next(row for row in data["catalog"] if row["id"] == "qwen-image")
                flux = next(row for row in data["catalog"] if row["id"] == "flux")
                self.assertTrue(qwen["required"])
                self.assertFalse(qwen["deletable"])
                self.assertFalse(flux["required"])
                self.assertTrue(flux["deletable"])
                with self.assertRaises(ModelsError) as caught:
                    delete_model({"kind": "image", "id": "qwen-image"}, paths=paths, loaded="")
            self.assertEqual(caught.exception.status, 409)
            self.assertTrue(all(path.exists() for path in qwen_files))
            self.assertTrue(flux_files[0].exists())

    def test_last_comfy_image_cannot_be_deleted(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            flux_files = self._install_comfy_pick(paths, "flux")
            with mock.patch.object(ui_models, "_detect_vram_mib", return_value=12288):
                flux = next(
                    row for row in library_state(paths, loaded="")["catalog"] if row["id"] == "flux"
                )
                self.assertTrue(flux["required"])
                with self.assertRaises(ModelsError) as caught:
                    delete_model({"kind": "image", "id": "flux"}, paths=paths, loaded="")
            self.assertEqual(caught.exception.status, 409)
            self.assertTrue(flux_files[0].exists())

    def test_optional_audio_pack_can_be_deleted(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            self._install_comfy_pick(paths, "qwen-image")
            audio_files = self._install_comfy_pick(paths, "stable-audio")
            with mock.patch.object(ui_models, "_detect_vram_mib", return_value=12288):
                audio = next(
                    row
                    for row in library_state(paths, loaded="")["catalog"]
                    if row["id"] == "stable-audio"
                )
                self.assertFalse(audio["required"])
                result = delete_model(
                    {"kind": "audio", "id": "stable-audio"}, paths=paths, loaded=""
                )
            self.assertTrue(result["ok"])
            self.assertFalse(any(path.exists() for path in audio_files))

    def test_small_gpu_requires_flux(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            self._install_comfy_pick(paths, "flux")
            self._install_comfy_pick(paths, "qwen-image")
            with mock.patch.object(ui_models, "_detect_vram_mib", return_value=8192):
                rows = {row["id"]: row for row in ui_models.catalog_pick_rows(paths)}
            self.assertTrue(rows["flux"]["required"])
            self.assertFalse(rows["qwen-image"]["required"])

    def test_profile_slug_collision_increments(self):
        self.assertEqual(profile_slug("Qwen3.5-9B-exl3-4.00bpw"), "qwen3-5-9b-exl3-4-00bpw")
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            _llm_folder(paths.models_dir, "Foo-exl3")
            (paths.profiles_dir / "hf-foo-exl3.yml").write_text(
                "pretty: other\nmodel:\n  model_name: Other\n",
                encoding="utf-8",
            )
            alias = maybe_write_hf_profile("Foo-exl3", paths=paths)
            self.assertEqual(alias, "hf-foo-exl3-2")
            saved = (paths.profiles_dir / "hf-foo-exl3-2.yml").read_text(encoding="utf-8")
            self.assertIn("local: true", saved)

    def test_normalize_alias_accepts_qwen38(self):
        self.assertEqual(normalize_alias("Qwen38"), "qwen38")
        self.assertEqual(normalize_alias("qwen-38.yml"), "qwen-38")
        self.assertEqual(normalize_alias("qwen"), "qwen")
        self.assertEqual(normalize_alias("ds.16"), "ds.16")
        for bad in (
            "q",
            "1qwen",
            "qwen 38",
            "qwen_38",
            "comfy",
            "help",
            "ds..16",
            "audio",
            "video",
            "sfx",
            "music",
            "wan",
            "settings_model",
        ):
            with self.subTest(bad=bad):
                with self.assertRaises(ModelsError):
                    normalize_alias(bad)

    def test_profile_map_skips_settings_model(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            (paths.profiles_dir / "qwen.yml").write_text(
                "pretty: Qwen\nmodel:\n  model_name: Qwen3.5-9B-exl3-4.00bpw\n",
                encoding="utf-8",
            )
            (paths.profiles_dir / "settings_model.yml").write_text(
                "vision: false\n", encoding="utf-8"
            )
            mapping = ui_models._profile_map(paths.profiles_dir, models_dir=paths.models_dir)
            self.assertIn("qwen", mapping)
            self.assertNotIn("settings_model", mapping)

    def test_custom_alias_profile_and_rename(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            _llm_folder(paths.models_dir, "Qwen3.8-27B-exl3-4.00bpw")
            alias = maybe_write_hf_profile(
                "Qwen3.8-27B-exl3-4.00bpw",
                repo_id="org/Qwen3.8-27B-exl3",
                revision="4.00bpw",
                alias="qwen38",
                paths=paths,
            )
            self.assertEqual(alias, "qwen38")
            self.assertTrue((paths.profiles_dir / "qwen38.yml").is_file())
            data = library_state(paths, loaded="")
            self.assertEqual(data["llms"][0]["profile"], "qwen38")
            self.assertTrue(data["llms"][0]["local_profile"])
            (paths.profiles_dir / "last.json").write_text(
                json.dumps({"profile": "qwen38"}), encoding="utf-8"
            )
            (paths.profiles_dir / "gpu_mode.json").write_text(
                json.dumps({"mode": "llm", "profile": "qwen38"}), encoding="utf-8"
            )
            (paths.profiles_dir / "switch_times.local.json").write_text(
                json.dumps({"qwen38": {"ready_s": 90}}), encoding="utf-8"
            )
            renamed = set_profile_alias(
                {"folder": "Qwen3.8-27B-exl3-4.00bpw", "alias": "qwen-big"},
                paths=paths,
            )
            self.assertEqual(renamed["alias"], "qwen-big")
            self.assertFalse((paths.profiles_dir / "qwen38.yml").exists())
            self.assertTrue((paths.profiles_dir / "qwen-big.yml").is_file())
            last = json.loads((paths.profiles_dir / "last.json").read_text(encoding="utf-8"))
            gpu = json.loads((paths.profiles_dir / "gpu_mode.json").read_text(encoding="utf-8"))
            times = json.loads(
                (paths.profiles_dir / "switch_times.local.json").read_text(encoding="utf-8")
            )
            self.assertEqual(last["profile"], "qwen-big")
            self.assertEqual(gpu["profile"], "qwen-big")
            self.assertIn("qwen-big", times)
            self.assertNotIn("qwen38", times)
            delete_model(
                {"kind": "llm", "id": "Qwen3.8-27B-exl3-4.00bpw"},
                paths=paths,
                loaded="",
            )
            self.assertFalse((paths.profiles_dir / "qwen-big.yml").exists())

    def test_rename_shipped_profile_keeps_yaml_and_sets_pretty(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            _llm_folder(paths.models_dir, "Qwen3.5-9B-exl3-4.00bpw")
            (paths.profiles_dir / "qwen.yml").write_text(
                "pretty: Qwen\nmodel:\n  model_name: Qwen3.5-9B-exl3-4.00bpw\n",
                encoding="utf-8",
            )
            renamed = set_profile_alias(
                {
                    "folder": "Qwen3.5-9B-exl3-4.00bpw",
                    "alias": "daily",
                    "pretty": "Daily 9B",
                },
                paths=paths,
            )
            self.assertEqual(renamed["alias"], "daily")
            self.assertTrue((paths.profiles_dir / "qwen.yml").is_file())
            self.assertTrue((paths.profiles_dir / "daily.yml").is_file())
            saved = (paths.profiles_dir / "daily.yml").read_text(encoding="utf-8")
            self.assertIn("local: true", saved)
            self.assertIn("Daily 9B", saved)

    def test_shipped_pretty_uses_overlay(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            _llm_folder(paths.models_dir, "Qwen3.5-9B-exl3-4.00bpw")
            (paths.profiles_dir / "qwen.yml").write_text(
                "pretty: Qwen\nmodel:\n  model_name: Qwen3.5-9B-exl3-4.00bpw\n",
                encoding="utf-8",
            )
            set_profile_alias(
                {
                    "folder": "Qwen3.5-9B-exl3-4.00bpw",
                    "alias": "qwen",
                    "pretty": "Daily coding",
                },
                paths=paths,
            )
            shipped = (paths.profiles_dir / "qwen.yml").read_text(encoding="utf-8")
            self.assertIn("pretty: Qwen\n", shipped)
            overlay = json.loads(names_local_path(paths.profiles_dir).read_text(encoding="utf-8"))
            self.assertEqual(overlay["qwen"]["pretty"], "Daily coding")
            data = library_state(paths, loaded="")
            self.assertEqual(data["llms"][0]["pretty"], "Daily coding")

    def test_hf_profile_pretty_is_cleaned(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            _llm_folder(paths.models_dir, "Qwen3.8-27B-exl3-4.00bpw")
            alias = maybe_write_hf_profile(
                "Qwen3.8-27B-exl3-4.00bpw",
                repo_id="turboderp/Qwen3.8-27B-exl3",
                revision="SC_3.00bpw_H4_V4",
                alias="qwen38",
                paths=paths,
            )
            self.assertEqual(alias, "qwen38")
            saved = (paths.profiles_dir / "qwen38.yml").read_text(encoding="utf-8")
            self.assertIn("pretty: Qwen3.8-27B\n", saved)
            self.assertNotIn("turboderp/", saved)


class PrettyModelLabelTests(unittest.TestCase):
    def test_strips_hf_org_quant_and_vision_note(self):
        self.assertEqual(
            pretty_model_label(
                "turboderp/Qwen3.8-27B-exl3 SC_3.00bpw_H4_V4 "
                "(vision off on RTX 4070 Ti 12 GB)"
            ),
            "Qwen3.8-27B",
        )
        self.assertEqual(
            pretty_model_label("lmstudio-community/deepseek-coder-6.7B-kexer-GGUF main"),
            "deepseek-coder-6.7B-kexer",
        )
        self.assertEqual(
            pretty_model_label("TheBloke/deepseek-coder-1.3b-instruct-GGUF main"),
            "deepseek-coder-1.3b-instruct",
        )
        self.assertEqual(
            pretty_model_label("Bucoid/Qwen3.8-27B-Uncensored-IQ4-XS-MTP-16GB-VRAM-GGUF"),
            "Qwen3.8-27B-Uncensored",
        )
        self.assertEqual(
            pretty_model_label("Qwen3.6-27B - hard coding, 2.00bpw"),
            "Qwen3.6-27B - hard coding",
        )
        self.assertEqual(
            pretty_model_label("Gemma 4 26B-A4B - stronger general, 2.10bpw"),
            "Gemma 4 26B-A4B - stronger general",
        )
        self.assertEqual(pretty_model_label("Daily coding"), "Daily coding")


class JobStateTests(unittest.TestCase):
    def setUp(self):
        ui_models._CANCEL.clear()
        ui_models._THREAD = None
        ui_models._ACTIVE_PATHS = None

    def test_busy_job_returns_409(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            write_job({"id": "1", "status": "running", "dests": []}, paths)
            alive = mock.Mock()
            alive.is_alive.return_value = True
            with mock.patch.object(ui_models, "_THREAD", alive):
                with self.assertRaises(ModelsError) as caught:
                    start_download({"kind": "catalog", "pick_id": "flux"}, paths=paths, spawn=False)
            self.assertEqual(caught.exception.status, 409)

    def test_catalog_already_installed_409(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            dest = paths.comfy_dir / "models" / "checkpoints" / "flux1-schnell-fp8.safetensors"
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(b"flux")
            with self.assertRaises(ModelsError) as caught:
                start_download({"kind": "catalog", "pick_id": "flux"}, paths=paths, spawn=False)
            self.assertEqual(caught.exception.status, 409)

    def test_start_hf_job_without_spawn(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            api = FakeApi(sizes={("org/My-exl3", "4.00bpw"): (50, 1)})
            with mock.patch.object(ui_models, "disk_usage_for", return_value=DISK_OK):
                payload = start_download(
                    {
                        "kind": "hf",
                        "repo_id": "org/My-exl3",
                        "revision": "4.00bpw",
                        "size_bytes": 50,
                    },
                    paths=paths,
                    spawn=False,
                    hf_api=api,
                )
            job = payload["job"]
            self.assertEqual(job["status"], "queued")
            self.assertEqual(job["folder"], "My-exl3-4.00bpw")
            self.assertIsNone(job["alias"])
            self.assertTrue(job["dests"][0].endswith("My-exl3-4.00bpw"))

    def test_start_gguf_job_selects_one_quant(self):
        class GgufApi:
            def model_info(self, repo_id, revision=None, files_metadata=False):
                siblings = [
                    SimpleNamespace(rfilename="README.md", size=10),
                    SimpleNamespace(rfilename="model.Q2_K.gguf", size=20),
                    SimpleNamespace(rfilename="model.Q4_K_M.gguf", size=40),
                    SimpleNamespace(rfilename="model.Q8_0.gguf", size=80),
                ]
                return SimpleNamespace(
                    id=repo_id,
                    siblings=siblings,
                    tags=["gguf"],
                    gated=False,
                    private=False,
                )

        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            with mock.patch.object(ui_models, "disk_usage_for", return_value=DISK_OK):
                payload = start_download(
                    {
                        "kind": "hf",
                        "repo_id": "org/Deep-GGUF",
                        "revision": "main",
                        "format": "gguf",
                        "size_bytes": 150,
                    },
                    paths=paths,
                    spawn=False,
                    hf_api=GgufApi(),
                )
            job = payload["job"]
            self.assertEqual(job["files"], ["README.md", "model.Q4_K_M.gguf"])
            self.assertEqual(job["bytes_total"], 50)

    def test_start_hf_job_stores_alias(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            with mock.patch.object(ui_models, "disk_usage_for", return_value=DISK_OK):
                payload = start_download(
                    {
                        "kind": "hf",
                        "repo_id": "org/My-exl3",
                        "revision": "4.00bpw",
                        "size_bytes": 50,
                        "alias": "qwen38",
                    },
                    paths=paths,
                    spawn=False,
                )
            self.assertEqual(payload["job"]["alias"], "qwen38")

    def test_run_hf_job_writes_profile(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            with mock.patch.object(ui_models, "disk_usage_for", return_value=DISK_OK):
                payload = start_download(
                    {
                        "kind": "hf",
                        "repo_id": "org/My-exl3",
                        "revision": "main",
                        "size_bytes": 10,
                    },
                    paths=paths,
                    spawn=False,
                )
            job = payload["job"]

            def fake_download(item, dest, tqdm_class=None):
                dest.mkdir(parents=True, exist_ok=True)
                (dest / "config.json").write_text("{}", encoding="utf-8")
                (dest / "model.safetensors").write_bytes(b"w")

            fm = ui_models.fetch_models_mod()
            ui_models._ACTIVE_PATHS = paths
            with mock.patch.object(fm, "download_item", side_effect=fake_download):
                ui_models._run_job(job["id"])
            finished = ui_models.read_job(paths)
            self.assertEqual(finished["status"], "done")
            self.assertTrue((paths.models_dir / "My-exl3" / "config.json").is_file())
            self.assertTrue((paths.profiles_dir / "hf-my-exl3.yml").is_file())
            self.assertIn(
                "local: true",
                (paths.profiles_dir / "hf-my-exl3.yml").read_text(encoding="utf-8"),
            )

    def test_run_hf_job_uses_custom_alias(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            with mock.patch.object(ui_models, "disk_usage_for", return_value=DISK_OK):
                payload = start_download(
                    {
                        "kind": "hf",
                        "repo_id": "org/My-exl3",
                        "revision": "main",
                        "size_bytes": 10,
                        "alias": "qwen38",
                    },
                    paths=paths,
                    spawn=False,
                )
            job = payload["job"]

            def fake_download(item, dest, tqdm_class=None):
                dest.mkdir(parents=True, exist_ok=True)
                (dest / "config.json").write_text("{}", encoding="utf-8")
                (dest / "model.safetensors").write_bytes(b"w")

            fm = ui_models.fetch_models_mod()
            ui_models._ACTIVE_PATHS = paths
            with mock.patch.object(fm, "download_item", side_effect=fake_download):
                ui_models._run_job(job["id"])
            finished = ui_models.read_job(paths)
            self.assertEqual(finished["status"], "done")
            self.assertEqual(finished["profile"], "qwen38")
            self.assertTrue((paths.profiles_dir / "qwen38.yml").is_file())
            self.assertFalse((paths.profiles_dir / "hf-my-exl3.yml").exists())

    def test_cancel_sets_event(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            write_job({"id": "1", "status": "running"}, paths)
            cancel_download(paths)
            self.assertTrue(ui_models._CANCEL.is_set())
            self.assertEqual(ui_models.read_job(paths)["status"], "cancelling")

    def test_finished_job_drops_off_after_ttl(self):
        from datetime import datetime, timedelta, timezone

        now = datetime(2026, 9, 11, 2, 30, tzinfo=timezone.utc)
        fresh = {
            "id": "1",
            "status": "done",
            "message": "Download finished",
            "updated_at": (now - timedelta(seconds=20)).strftime("%Y-%m-%dT%H:%M:%SZ"),
        }
        stale = {
            "id": "2",
            "status": "done",
            "message": "Download finished",
            "updated_at": (now - timedelta(seconds=JOB_DONE_TTL_SEC + 5)).strftime(
                "%Y-%m-%dT%H:%M:%SZ"
            ),
        }
        running = {"id": "3", "status": "running", "updated_at": "2020-01-01T00:00:00Z"}
        self.assertTrue(job_is_visible(fresh, now))
        self.assertFalse(job_is_visible(stale, now))
        self.assertTrue(job_is_visible(running, now))
        self.assertIsNone(public_job(stale, now))
        self.assertEqual(public_job(fresh, now)["id"], "1")
        self.assertIsNone(public_job({"status": "done"}, now))

    def test_library_omits_old_finished_job(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            stale = {
                "id": "old",
                "status": "done",
                "message": "Download finished",
                "updated_at": "2020-01-01T00:00:00Z",
            }
            paths.job_path.write_text(json.dumps(stale, indent=2) + "\n", encoding="utf-8")
            empty = {
                "llms": [],
                "images": [],
                "catalog": [],
                "disk": DISK_OK,
            }
            with mock.patch.object(ui_models, "library_llms", return_value=[]):
                with mock.patch.object(ui_models, "library_images", return_value=[]):
                    with mock.patch.object(ui_models, "catalog_pick_rows", return_value=[]):
                        data = library_state(paths, loaded="")
                        payload = job_state(paths)
            self.assertIsNone(data["job"])
            self.assertIsNone(payload["job"])
            self.assertEqual(data.get("ok"), True)

    def test_library_keeps_fresh_finished_job(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            write_job({"id": "new", "status": "done", "message": "Download finished"}, paths)
            with mock.patch.object(ui_models, "library_llms", return_value=[]):
                with mock.patch.object(ui_models, "library_images", return_value=[]):
                    with mock.patch.object(ui_models, "catalog_pick_rows", return_value=[]):
                        data = library_state(paths, loaded="")
                        payload = job_state(paths)
            self.assertEqual(data["job"]["status"], "done")
            self.assertEqual(payload["job"]["id"], "new")

    def test_recover_stale_running_job(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            write_job({"id": "1", "status": "running"}, paths)
            job = recover_stale_job(paths)
            self.assertEqual(job["status"], "error")

    def test_delete_refuses_active_download_dest(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            folder = _llm_folder(paths.models_dir, "Downloading")
            write_job({"id": "1", "status": "running", "dests": [str(folder)]}, paths)
            alive = mock.Mock()
            alive.is_alive.return_value = True
            with mock.patch.object(ui_models, "_THREAD", alive):
                with self.assertRaises(ModelsError) as caught:
                    delete_model({"kind": "llm", "id": "Downloading"}, paths=paths, loaded="")
            self.assertEqual(caught.exception.status, 409)


class ModelsJsTests(unittest.TestCase):
    def test_library_has_context_field(self):
        src = Path(__file__).resolve().parents[1] / "ui" / "static" / "models.js"
        text = src.read_text(encoding="utf-8")
        self.assertIn("function contextField", text)
        self.assertIn("models/context", text)
        self.assertIn("data-ctx-folder", text)
        self.assertIn("<select", text)
        self.assertIn("context_choices", text)
        self.assertIn("function contextLabel", text)
        self.assertIn("function visionField", text)
        self.assertIn("models/vision", text)
        self.assertIn("data-vision-folder", text)
        self.assertIn("data-reload", text)
        self.assertIn("Reload", text)
        self.assertIn("TabbyUI.switchGpu", text)
        self.assertIn("is-switching", text)
        self.assertIn('force: true', text)
        self.assertIn('class="models-lib"', text)
        self.assertIn("models-row", text)
        self.assertIn("Unload this model before deleting it", text)
        self.assertIn('groupHeader("ComfyUI")', text)
        self.assertIn("Required", text)
        self.assertNotIn('<table class="models-table data-table">', text)


class DownloadByteProgressTests(unittest.TestCase):
    def test_folder_bytes_include_partial_files(self):
        with tempfile.TemporaryDirectory() as raw:
            folder = Path(raw) / "Qwen-GGUF"
            folder.mkdir()
            (folder / "config.json").write_bytes(b"{}")
            cache = folder / ".cache" / "huggingface" / "download"
            cache.mkdir(parents=True)
            (cache / "model.gguf.incomplete").write_bytes(b"x" * 1500)
            self.assertEqual(ui_models.path_download_bytes(folder), 1502)

    def test_running_percent_follows_bytes_not_file_count(self):
        # Two of three files would look like 66%, but 8 GiB of 32 GiB is 25%.
        gib = 1024 * 1024 * 1024
        self.assertEqual(ui_models.byte_percent(8 * gib, 32 * gib), 25)
        self.assertEqual(ui_models.byte_percent(32 * gib, 32 * gib), 99)
        self.assertEqual(ui_models.byte_percent(32 * gib, 32 * gib, finished=True), 100)

    def test_publish_byte_progress_uses_folder_size(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            paths = _paths(root)
            folder = paths.models_dir / "Big-GGUF"
            folder.mkdir(parents=True)
            (folder / "shard.incomplete").write_bytes(b"y" * 4000)
            write_job(
                {
                    "id": "job-bytes",
                    "status": "running",
                    "kind": "hf",
                    "folder": "Big-GGUF",
                    "dests": [str(folder)],
                    "bytes_done": 2,
                    "bytes_total": 10000,
                    "percent": 66,
                },
                paths,
            )
            job = ui_models.publish_byte_progress(paths)
            self.assertEqual(job["bytes_done"], 4000)
            self.assertEqual(job["bytes_total"], 10000)
            self.assertEqual(job["percent"], 40)


if __name__ == "__main__":
    unittest.main()
