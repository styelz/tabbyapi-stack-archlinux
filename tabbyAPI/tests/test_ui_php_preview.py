"""PHP Code preview helpers."""

from __future__ import annotations

import unittest
from unittest import mock

from ui import php_preview


class PhpPreviewHelperTests(unittest.TestCase):
    def test_looks_like_html(self):
        self.assertTrue(php_preview.looks_like_html("text/html; charset=UTF-8", b"hi"))
        self.assertTrue(php_preview.looks_like_html("", b"<!DOCTYPE html><html></html>"))
        self.assertFalse(php_preview.looks_like_html("application/json", b'{"ok":true}'))

    def test_preview_prefix_strips_the_requested_file(self):
        self.assertEqual(
            php_preview.preview_prefix("/v1/ui/code/u/c/tok/index.php", "index.php"),
            "/v1/ui/code/u/c/tok",
        )

    def test_rewrite_location_keeps_preview_token(self):
        prefix = "/v1/ui/code/u/c/tok"
        backend = "http://172.17.0.9:8765"
        self.assertEqual(
            php_preview.rewrite_location("/login.php", prefix=prefix, backend=backend),
            f"{prefix}/login.php",
        )
        self.assertEqual(
            php_preview.rewrite_location(
                "http://172.17.0.9:8765/next.php?x=1",
                prefix=prefix,
                backend=backend,
            ),
            f"{prefix}/next.php?x=1",
        )
        self.assertEqual(
            php_preview.rewrite_location(
                "https://example.com/out", prefix=prefix, backend=backend
            ),
            "https://example.com/out",
        )

    def test_rewrite_cookie_path_stays_on_preview(self):
        prefix = "/v1/ui/code/u/c/tok"
        out = php_preview.rewrite_cookie_path("sid=abc; Path=/", prefix)
        self.assertIn(f"Path={prefix}/", out)
        self.assertIn("sid=abc", out)

    def test_install_php_runs_apt_as_root_without_sudo(self):
        with mock.patch("ui.php_preview.codebox.run_shell") as ran:
            ran.side_effect = [(0, ""), (0, "")]
            php_preview._install_php("u", "c")
        command = ran.call_args_list[0].args[2]
        self.assertNotIn("sudo", command)
        self.assertIn("apt-get install", command)
        self.assertIn("php-cli", command)
        self.assertTrue(ran.call_args_list[0].kwargs.get("as_root"))
        self.assertEqual(ran.call_args_list[1].args[2], "command -v php >/dev/null")
        self.assertFalse(ran.call_args_list[1].kwargs.get("as_root"))


if __name__ == "__main__":
    unittest.main()
