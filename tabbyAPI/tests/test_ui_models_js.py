"""Models page download banner. Keep in sync with ui/static/models.js."""

from __future__ import annotations

import unittest
from pathlib import Path

MODELS_JS = Path(__file__).resolve().parents[1] / "ui" / "static" / "models.js"


class ModelsJobBannerTests(unittest.TestCase):
    def setUp(self):
        self.src = MODELS_JS.read_text(encoding="utf-8")

    def test_stale_finished_jobs_are_not_painted(self):
        self.assertIn("function shouldPaintJob(job)", self.src)
        self.assertIn("function jobIsFresh(job)", self.src)
        self.assertIn("JOB_DONE_TTL_MS = 90 * 1000", self.src)
        self.assertIn("tabby-models-dismissed-job", self.src)
        self.assertIn("Dismiss", self.src)
        self.assertIn('dataset.action === "dismiss"', self.src)
        self.assertIn("function dismissPaintedJob()", self.src)
        self.assertNotIn('showOk(data.job.message || "Download finished")', self.src)
        self.assertNotIn('showOk(job.message || "Download finished")', self.src)

    def test_search_repo_opens_in_clicked_hit(self):
        self.assertNotIn('id="models-repo"', self.src)
        self.assertIn("function findHit(repoId)", self.src)
        self.assertIn("paintRepo(data, target)", self.src)
        self.assertIn("class=\"models-hit-toggle\"", self.src)
        self.assertIn("data-repo-close", self.src)
        self.assertNotIn('id="models-repo-close"', self.src)

    def test_download_and_library_expose_short_names(self):
        self.assertIn('id="models-hf-alias"', self.src)
        self.assertIn('id="models-hf-pretty"', self.src)
        self.assertIn("Display name", self.src)
        self.assertIn("Short name", self.src)
        self.assertIn("models/alias", self.src)
        self.assertIn("data-alias", self.src)
        self.assertIn("data-pretty", self.src)
        self.assertIn("class=\"models-kind\"", self.src)
        self.assertIn("class=\"models-lib\"", self.src)
        self.assertIn("models-row", self.src)
        self.assertIn("data-format=\"gguf\"", self.src)
        self.assertIn(">GGUF</button>", self.src)
        self.assertIn("data-source=\"alibaba\"", self.src)
        self.assertIn("data-source=\"modelscope\"", self.src)
        self.assertIn("Alibaba Qwen", self.src)
        self.assertIn("rev.gguf_files", self.src)
        self.assertIn("data-file", self.src)
        self.assertIn("downloads one quant", self.src)
        self.assertIn("files: file ? [file] : null", self.src)
        self.assertIn("missing_shards", self.src)
        self.assertIn("promptModal", self.src)
        self.assertIn("alias: hfAlias || null", self.src)
        self.assertIn("pretty: hfPretty || null", self.src)
        self.assertNotIn("row.local_profile)", self.src)
        self.assertNotIn("switch to ${TabbyUI.escapeHtml(row.profile)}", self.src)
        app = Path(__file__).resolve().parents[1] / "ui" / "static" / "app.js"
        app_src = app.read_text(encoding="utf-8")
        self.assertIn("startsWith(\"hf-\")", app_src)
        self.assertIn("TabbyUI.switchGpu = switchGpu", app_src)
        self.assertIn("const force = Boolean(opts && opts.force)", app_src)
        self.assertIn("currentGpuMode(data) === token && !force", app_src)

    def test_busy_jobs_still_show_byte_progress(self):
        paint = self.src.split("function paintJob(job)")[1].split("function libraryRows")[0]
        self.assertIn("if (jobBusy(job))", paint)
        self.assertIn("job.bytes_total", paint)
        self.assertIn("job.bytes_done", paint)
        self.assertIn("formatBytes", paint)
        self.assertIn("done * 100", paint)
        self.assertIn('jobCancel.textContent = busy ? "Cancel" : "Dismiss"', paint)
        self.assertIn("setInterval(pollJob, 1000)", self.src)

    def test_comfy_models_have_their_own_group(self):
        paint = self.src.split("function paintLibrary(data)")[1].split("function paintResults")[0]
        self.assertIn('groupHeader("ComfyUI")', paint)
        self.assertIn('groupHeader("Installed")', paint)
        self.assertIn('groupHeader("Available to download")', paint)
        self.assertIn("comfyKind", paint)
        self.assertIn("Required", self.src)
        self.assertIn("row.required", self.src)
        self.assertIn("if (del.disabled) return;", self.src)
